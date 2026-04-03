require('dotenv').config();
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const webpush = require('web-push');
const crypto = require('crypto');
const path = require('path');
const MERCHANTS = require('./merchants');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- Supabase ---
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
  console.error('ERROR: SUPABASE_URL and SUPABASE_SERVICE_KEY must be set in .env');
  console.error('Copy .env.example to .env and fill in your Supabase credentials.');
  process.exit(1);
}
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// --- Web Push ---
if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    `mailto:${process.env.VAPID_EMAIL || 'admin@loyaltycard.app'}`,
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
}

// ─── Routes ───────────────────────────────────────────────────────────────────

// Health check
app.get('/health', (_req, res) => res.json({ ok: true }));

// Merchant config (public, safe subset)
app.get('/merchant/:id', (req, res) => {
  const m = MERCHANTS[req.params.id];
  if (!m) return res.status(404).json({ error: 'Merchant not found' });
  res.json(m);
});

// Expose VAPID public key for SW subscription
app.get('/vapid-public-key', (_req, res) => {
  res.json({ key: process.env.VAPID_PUBLIC_KEY || null });
});

// Create a new user
app.post('/create-user', async (req, res) => {
  const { merchant_id } = req.body;
  if (!merchant_id) return res.status(400).json({ error: 'merchant_id required' });
  if (!MERCHANTS[merchant_id]) return res.status(400).json({ error: 'Unknown merchant' });

  const user_id = crypto.randomUUID();

  const { data, error } = await supabase
    .from('users')
    .insert({ id: user_id, merchant_id, points: 0 })
    .select()
    .single();

  if (error) return res.status(500).json({ error: error.message });
  res.json({ user_id: data.id, points: data.points, merchant_id: data.merchant_id });
});

// Get user info
app.get('/user/:id', async (req, res) => {
  const { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('id', req.params.id)
    .single();

  if (error || !data) return res.status(404).json({ error: 'User not found' });
  res.json(data);
});

// Add a stamp (anti-abuse: 1 per 30 min per user)
app.post('/add-point', async (req, res) => {
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id required' });

  // Anti-abuse check
  const windowStart = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const { data: recent } = await supabase
    .from('transactions')
    .select('id')
    .eq('user_id', user_id)
    .gte('timestamp', windowStart)
    .gt('points_added', 0)
    .limit(1);

  if (recent && recent.length > 0) {
    return res.status(429).json({ error: 'Too soon — wait 30 minutes between stamps.' });
  }

  // Fetch current user
  const { data: user, error: userErr } = await supabase
    .from('users')
    .select('*')
    .eq('id', user_id)
    .single();

  if (userErr || !user) return res.status(404).json({ error: 'User not found' });

  const newPoints = user.points + 1;

  await supabase.from('users').update({ points: newPoints }).eq('id', user_id);
  await supabase.from('transactions').insert({ user_id, points_added: 1 });

  // Push notification
  const merchant = MERCHANTS[user.merchant_id];
  const stampsNeeded = merchant?.stampsNeeded ?? 10;
  const remaining = stampsNeeded - newPoints;

  if (remaining > 0 && remaining <= 3) {
    await sendPushToUser(user_id, {
      title: merchant?.name ?? 'Loyalty Card',
      body: `You're ${remaining} stamp${remaining === 1 ? '' : 's'} away from a free ${merchant?.rewardIcon ?? '🎁'}`,
    });
  } else if (remaining <= 0) {
    await sendPushToUser(user_id, {
      title: 'You earned a reward! 🎉',
      body: `Claim your free ${merchant?.reward ?? 'reward'} next visit.`,
    });
  }

  res.json({ points: newPoints });
});

// Redeem reward (resets points by stampsNeeded)
app.post('/redeem', async (req, res) => {
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id required' });

  const { data: user } = await supabase
    .from('users')
    .select('*')
    .eq('id', user_id)
    .single();

  if (!user) return res.status(404).json({ error: 'User not found' });

  const merchant = MERCHANTS[user.merchant_id];
  const stampsNeeded = merchant?.stampsNeeded ?? 10;

  if (user.points < stampsNeeded) {
    return res.status(400).json({ error: `Need ${stampsNeeded} stamps to redeem` });
  }

  const newPoints = user.points - stampsNeeded;
  await supabase.from('users').update({ points: newPoints }).eq('id', user_id);
  await supabase.from('transactions').insert({ user_id, points_added: -stampsNeeded });

  res.json({ points: newPoints, message: 'Reward redeemed!' });
});

// Save push subscription
app.post('/subscribe', async (req, res) => {
  const { user_id, subscription } = req.body;
  if (!user_id || !subscription) return res.status(400).json({ error: 'Missing data' });

  await supabase
    .from('push_subscriptions')
    .upsert({ user_id, subscription }, { onConflict: 'user_id' });

  res.json({ ok: true });
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function sendPushToUser(user_id, { title, body }) {
  if (!process.env.VAPID_PUBLIC_KEY) return;

  const { data: subs } = await supabase
    .from('push_subscriptions')
    .select('subscription')
    .eq('user_id', user_id);

  if (!subs || subs.length === 0) return;

  const payload = JSON.stringify({ title, body });

  for (const row of subs) {
    try {
      await webpush.sendNotification(row.subscription, payload);
    } catch (err) {
      // Subscription expired or invalid — clean it up
      if (err.statusCode === 410 || err.statusCode === 404) {
        await supabase
          .from('push_subscriptions')
          .delete()
          .eq('user_id', user_id);
      }
    }
  }
}

// ─── Start ────────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Loyalty Card server running on http://localhost:${PORT}`);
  console.log(`Customer URL: http://localhost:${PORT}/?merchant=cafe1`);
  console.log(`Admin URL:    http://localhost:${PORT}/admin.html`);
});

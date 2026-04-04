require('dotenv').config();
const express = require('express');
const Database = require('better-sqlite3');
const webpush = require('web-push');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const MERCHANTS = require('./merchants');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ─── SQLite setup ─────────────────────────────────────────────────────────────
const db = new Database(path.join(__dirname, 'loyalty.db'));
db.pragma('journal_mode = WAL');  // better concurrent read performance

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id          TEXT PRIMARY KEY,
    points      INTEGER NOT NULL DEFAULT 0,
    merchant_id TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id),
    points_added INTEGER NOT NULL,
    timestamp    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    user_id      TEXT PRIMARY KEY REFERENCES users(id),
    subscription TEXT NOT NULL,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_tx_user_time ON transactions(user_id, timestamp DESC);
`);

// ─── VAPID auto-setup ─────────────────────────────────────────────────────────
function ensureVapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) return;

  console.log('Generating VAPID keys for Web Push…');
  const keys = webpush.generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = keys.publicKey;
  process.env.VAPID_PRIVATE_KEY = keys.privateKey;

  // Persist to .env so they survive restarts
  const envPath = path.join(__dirname, '.env');
  const entry = `\nVAPID_PUBLIC_KEY=${keys.publicKey}\nVAPID_PRIVATE_KEY=${keys.privateKey}\n`;
  try {
    fs.appendFileSync(envPath, entry, 'utf8');
    console.log('VAPID keys saved to .env');
  } catch {
    console.log('Could not write .env — VAPID keys are session-only this run.');
  }
}

ensureVapidKeys();

webpush.setVapidDetails(
  `mailto:${process.env.VAPID_EMAIL || 'admin@loyaltycard.app'}`,
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);

// ─── Prepared statements ──────────────────────────────────────────────────────
const stmts = {
  insertUser:     db.prepare('INSERT INTO users (id, points, merchant_id) VALUES (?, 0, ?)'),
  getUser:        db.prepare('SELECT * FROM users WHERE id = ?'),
  searchUser:     db.prepare("SELECT * FROM users WHERE UPPER(REPLACE(id,'-','')) LIKE UPPER(?) LIMIT 10"),
  updatePoints:   db.prepare('UPDATE users SET points = ? WHERE id = ?'),
  recentTx:       db.prepare("SELECT id FROM transactions WHERE user_id = ? AND points_added > 0 AND timestamp >= datetime('now', '-30 minutes') LIMIT 1"),
  insertTx:       db.prepare('INSERT INTO transactions (id, user_id, points_added) VALUES (?, ?, ?)'),
  upsertSub:      db.prepare('INSERT INTO push_subscriptions (user_id, subscription) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET subscription = excluded.subscription'),
  getSub:         db.prepare('SELECT subscription FROM push_subscriptions WHERE user_id = ?'),
  deleteSub:      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?'),
};

// ─── Routes ───────────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => res.json({ ok: true }));

// Merchant config
app.get('/merchant/:id', (req, res) => {
  const m = MERCHANTS[req.params.id];
  if (!m) return res.status(404).json({ error: 'Merchant not found' });
  res.json(m);
});

// VAPID public key for push subscription
app.get('/vapid-public-key', (_req, res) => {
  res.json({ key: process.env.VAPID_PUBLIC_KEY });
});

// Create a new loyalty card user
app.post('/create-user', (req, res) => {
  const { merchant_id } = req.body;
  if (!merchant_id) return res.status(400).json({ error: 'merchant_id required' });
  if (!MERCHANTS[merchant_id]) return res.status(400).json({ error: 'Unknown merchant' });

  const user_id = crypto.randomUUID();
  stmts.insertUser.run(user_id, merchant_id);
  res.json({ user_id, points: 0, merchant_id });
});

// Get user by full UUID
app.get('/user/:id', (req, res) => {
  const user = stmts.getUser.get(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(user);
});

// Search users by short ID prefix (for admin barcode scan / manual entry)
app.get('/search-user', (req, res) => {
  const q = (req.query.q || '').replace(/[^a-fA-F0-9]/g, '');
  if (q.length < 4) return res.status(400).json({ error: 'Query too short (min 4 hex chars)' });
  const users = stmts.searchUser.all(q + '%');
  res.json(users);
});

// Add a stamp — anti-abuse: 1 per user per 30 min
app.post('/add-point', (req, res) => {
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id required' });

  const user = stmts.getUser.get(user_id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const recent = stmts.recentTx.get(user_id);
  if (recent) return res.status(429).json({ error: 'Too soon — wait 30 minutes between stamps.' });

  const newPoints = user.points + 1;
  stmts.updatePoints.run(newPoints, user_id);
  stmts.insertTx.run(crypto.randomUUID(), user_id, 1);

  // Push notification (fire-and-forget — don't block response)
  const merchant = MERCHANTS[user.merchant_id];
  const stampsNeeded = merchant?.stampsNeeded ?? 10;
  const remaining = stampsNeeded - (newPoints % stampsNeeded || stampsNeeded);
  if (remaining <= 3 && remaining > 0) {
    sendPush(user_id, {
      title: merchant?.name ?? 'Loyalty Card',
      body: `You're ${remaining} stamp${remaining === 1 ? '' : 's'} away from a free ${merchant?.rewardIcon ?? '🎁'}`,
    });
  } else if (newPoints % stampsNeeded === 0) {
    sendPush(user_id, {
      title: 'You earned a reward! 🎉',
      body: `Claim your free ${merchant?.reward ?? 'reward'} next visit.`,
    });
  }

  res.json({ points: newPoints });
});

// Redeem reward — deducts one full cycle of stamps
app.post('/redeem', (req, res) => {
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id required' });

  const user = stmts.getUser.get(user_id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const merchant = MERCHANTS[user.merchant_id];
  const stampsNeeded = merchant?.stampsNeeded ?? 10;
  if (user.points < stampsNeeded) {
    return res.status(400).json({ error: `Need ${stampsNeeded} stamps to redeem` });
  }

  const newPoints = user.points - stampsNeeded;
  stmts.updatePoints.run(newPoints, user_id);
  stmts.insertTx.run(crypto.randomUUID(), user_id, -stampsNeeded);

  res.json({ points: newPoints });
});

// Save push subscription
app.post('/subscribe', (req, res) => {
  const { user_id, subscription } = req.body;
  if (!user_id || !subscription) return res.status(400).json({ error: 'Missing data' });

  // Verify user exists before storing subscription
  const user = stmts.getUser.get(user_id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  stmts.upsertSub.run(user_id, JSON.stringify(subscription));
  res.json({ ok: true });
});

// ─── Push helper ──────────────────────────────────────────────────────────────
async function sendPush(user_id, { title, body }) {
  const row = stmts.getSub.get(user_id);
  if (!row) return;

  try {
    const sub = JSON.parse(row.subscription);
    await webpush.sendNotification(sub, JSON.stringify({ title, body }));
  } catch (err) {
    if (err.statusCode === 410 || err.statusCode === 404) {
      stmts.deleteSub.run(user_id);
    }
  }
}

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\nLoyalty Card running → http://localhost:${PORT}`);
  console.log(`  Customer: http://localhost:${PORT}/?merchant=cafe1`);
  console.log(`  Admin:    http://localhost:${PORT}/admin.html\n`);
});

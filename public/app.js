/* ─── Config ──────────────────────────────────────────────── */
const STAMP_ICONS = {
  coffee: '☕',
  pizza:  '🍕',
  tea:    '🍵',
  cake:   '🎂',
};
const POLL_INTERVAL_MS = 10_000; // refresh stamp count every 10 s

/* ─── State ───────────────────────────────────────────────── */
let state = {
  userId: null,
  merchantId: null,
  merchant: null,
  points: 0,
};
let pollTimer = null;

/* ─── Init ────────────────────────────────────────────────── */
async function init() {
  const params = new URLSearchParams(window.location.search);
  state.merchantId = params.get('merchant') || 'cafe1';

  // Load merchant config
  try {
    const res = await fetch(`/merchant/${state.merchantId}`);
    if (!res.ok) { showError('Unknown merchant. Check your QR code.'); return; }
    state.merchant = await res.json();
    applyBrandColors(state.merchant);
  } catch {
    showError('Could not connect to server.'); return;
  }

  // Load or create user
  state.userId = localStorage.getItem(`loyalty_uid_${state.merchantId}`);
  if (state.userId) {
    const ok = await loadUser();
    if (!ok) {
      localStorage.removeItem(`loyalty_uid_${state.merchantId}`);
      state.userId = null;
    }
  }
  if (!state.userId) await createUser();

  renderCard();
  startPolling();
  registerServiceWorker();
  setupPushNotifications();
}

/* ─── API ─────────────────────────────────────────────────── */
async function createUser() {
  const res = await fetch('/create-user', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ merchant_id: state.merchantId }),
  });
  const data = await res.json();
  state.userId = data.user_id;
  state.points = data.points;
  localStorage.setItem(`loyalty_uid_${state.merchantId}`, state.userId);
}

async function loadUser() {
  try {
    const res = await fetch(`/user/${state.userId}`);
    if (!res.ok) return false;
    const data = await res.json();
    state.points = data.points;
    return true;
  } catch { return false; }
}

/* ─── Live Polling ────────────────────────────────────────── */
function startPolling() {
  pollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/user/${state.userId}`);
      if (!res.ok) return;
      const data = await res.json();

      if (data.points !== state.points) {
        const prev = state.points;
        state.points = data.points;
        renderCard(data.points > prev, prev); // animate new stamps
        if (data.points > prev) showToast(`+${data.points - prev} stamp${data.points - prev > 1 ? 's' : ''} added! ☕`);
      }
    } catch { /* network blip — ignore */ }
  }, POLL_INTERVAL_MS);
}

// Pause polling when tab is hidden, resume when visible
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearInterval(pollTimer);
  } else {
    // Immediate refresh on tab focus, then resume interval
    loadUser().then(() => renderCard());
    startPolling();
  }
});

/* ─── Render ──────────────────────────────────────────────── */
function renderCard(animateNewStamps = false, prevPoints = 0) {
  const m = state.merchant;
  const total = m.stampsNeeded;
  const cyclePoints = state.points % total || (state.points > 0 && state.points % total === 0 ? total : 0);
  const displayPoints = Math.min(cyclePoints, total);
  const pct = Math.round((displayPoints / total) * 100);
  const icon = STAMP_ICONS[m.icon] || '⭐';
  const rewardsEarned = Math.floor(state.points / total);

  const prevCycle = prevPoints % total || (prevPoints > 0 && prevPoints % total === 0 ? total : 0);

  const html = `
    <div class="card">
      <div class="card-header">
        <div class="merchant-logo">${icon}</div>
        <div>
          <div class="merchant-name">${escHtml(m.name)}</div>
          <div class="merchant-tagline">Collect ${total} stamps · Get ${escHtml(m.reward)}</div>
        </div>
      </div>

      <div class="card-stamps">
        <div class="stamps-grid" id="stamps-grid">
          ${buildStampsHtml(displayPoints, total, icon, animateNewStamps, prevCycle)}
        </div>
      </div>

      <div class="card-progress">
        <div class="progress-count">${displayPoints}<span style="font-size:16px;font-weight:500;color:var(--text-secondary)"> / ${total}</span></div>
        <div class="progress-label">stamps collected</div>
        <div class="progress-bar-wrap">
          <div class="progress-bar-fill" style="width:${pct}%"></div>
        </div>
      </div>

      <div class="card-meta">
        <div>
          <div class="meta-label">Card holder</div>
          <div class="meta-value" style="font-size:13px;color:var(--text-secondary);font-family:monospace;font-weight:500">${state.userId.slice(0, 8).toUpperCase()}</div>
        </div>
        <div style="text-align:right">
          <div class="meta-label">Available rewards</div>
          <div class="meta-value" style="${rewardsEarned > 0 ? 'color:#34C759' : ''}">${rewardsEarned} reward${rewardsEarned !== 1 ? 's' : ''}</div>
        </div>
      </div>

      <div class="card-barcode">
        <svg id="barcode"></svg>
        <div class="barcode-hint">Show to staff · ${state.userId.slice(0, 8).toUpperCase()}</div>
      </div>
    </div>
  `;

  document.getElementById('card-mount').innerHTML = html;
  drawBarcode();
}

function buildStampsHtml(points, total, icon, animateNew, prevPoints) {
  let html = '';
  for (let i = 0; i < total; i++) {
    if (i === total - 1) {
      // Last slot = reward stamp
      const unlocked = points >= total;
      html += `<div class="stamp reward-stamp${unlocked ? ' unlocked' : ''}">FREE<br>${icon}</div>`;
    } else {
      const filled = i < points;
      const justFilled = animateNew && i >= prevPoints && i < points;
      html += `<div class="stamp${filled ? ' filled' : ''}${justFilled ? ' just-filled' : ''}">
        <span class="stamp-icon">${filled ? icon : ''}</span>
      </div>`;
    }
  }
  return html;
}

function drawBarcode() {
  const el = document.getElementById('barcode');
  if (!el || typeof JsBarcode === 'undefined') return;
  const val = state.userId.replace(/-/g, '').slice(0, 16).toUpperCase();
  try {
    JsBarcode(el, val, {
      format: 'CODE128',
      width: 2,
      height: 60,
      displayValue: false,
      margin: 0,
      lineColor: '#1C1C1E',
    });
  } catch { el.style.display = 'none'; }
}

function applyBrandColors(merchant) {
  document.documentElement.style.setProperty('--brand', merchant.color);
  document.documentElement.style.setProperty('--bg', merchant.bgColor);
  document.querySelector('#theme-meta').setAttribute('content', merchant.color);
  document.title = `${merchant.name} · Loyalty Card`;
}

/* ─── Push Notifications ──────────────────────────────────── */
async function setupPushNotifications() {
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return;

  if (Notification.permission === 'granted') {
    // Already granted — silently subscribe in the background
    await subscribeToPush();
    return;
  }

  if (Notification.permission === 'denied') return;

  // Show prompt banner after 2 s
  setTimeout(() => {
    const banner = document.getElementById('notif-banner');
    if (banner) banner.classList.remove('hidden');
  }, 2000);

  document.getElementById('btn-enable-notif').addEventListener('click', async () => {
    document.getElementById('notif-banner').classList.add('hidden');
    await subscribeToPush();
  });
}

async function subscribeToPush() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const { key } = await fetch('/vapid-public-key').then(r => r.json());
    if (!key) return;

    const existing = await reg.pushManager.getSubscription();
    const sub = existing ?? await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key),
    });

    await fetch('/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: state.userId, subscription: sub }),
    });

    if (!existing) showToast('Notifications enabled ✓');
  } catch (err) {
    console.warn('Push subscription failed:', err);
  }
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('/sw.js');
  } catch (err) {
    console.warn('SW registration failed:', err);
  }
}

/* ─── Helpers ─────────────────────────────────────────────── */
function showToast(msg, duration = 2800) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), duration);
}

function showError(msg) {
  document.getElementById('card-mount').innerHTML =
    `<div class="loading-state">${escHtml(msg)}</div>`;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

/* ─── Boot ────────────────────────────────────────────────── */
init().catch(err => {
  console.error(err);
  showError('Something went wrong. Please refresh.');
});

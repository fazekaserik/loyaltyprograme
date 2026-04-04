/* ─── State ───────────────────────────────────────────────── */
let currentUser = null;
let currentMerchant = null;

/* ─── Elements ────────────────────────────────────────────── */
const inputUid     = document.getElementById('input-uid');
const btnLookup    = document.getElementById('btn-lookup');
const lookupResult = document.getElementById('lookup-result');
const actionsCard  = document.getElementById('actions-card');
const btnAddStamp  = document.getElementById('btn-add-stamp');
const btnRedeem    = document.getElementById('btn-redeem');
const actionResult = document.getElementById('action-result');

/* ─── Lookup ──────────────────────────────────────────────── */
btnLookup.addEventListener('click', lookupUser);
inputUid.addEventListener('keydown', e => { if (e.key === 'Enter') lookupUser(); });

async function lookupUser() {
  const raw = inputUid.value.trim().toUpperCase().replace(/[^A-F0-9\-]/g, '');
  if (raw.length < 4) {
    lookupResult.innerHTML = '<div class="error-msg">Enter at least 4 characters of the customer ID.</div>';
    return;
  }

  btnLookup.disabled = true;
  btnLookup.textContent = 'Looking up…';
  lookupResult.innerHTML = '';
  actionsCard.style.display = 'none';

  try {
    // Try exact UUID first (full 36-char UUID)
    if (raw.length === 36 || raw.length === 32) {
      const id = raw.length === 32 ? formatUuid(raw) : raw;
      const res = await fetch(`/user/${id}`);
      if (res.ok) {
        return await loadAndRender(await res.json());
      }
    }

    // Fall back to prefix search (short ID from barcode/card)
    const stripped = raw.replace(/-/g, '');
    const res = await fetch(`/search-user?q=${encodeURIComponent(stripped)}`);
    if (!res.ok) {
      const err = await res.json();
      lookupResult.innerHTML = `<div class="error-msg">${escHtml(err.error)}</div>`;
      return;
    }

    const users = await res.json();
    if (users.length === 0) {
      lookupResult.innerHTML = '<div class="error-msg">No customer found. Check the ID.</div>';
      return;
    }
    if (users.length === 1) {
      return await loadAndRender(users[0]);
    }

    // Multiple matches — show a picker
    renderPicker(users);
  } catch {
    lookupResult.innerHTML = '<div class="error-msg">Connection error. Is the server running?</div>';
  } finally {
    btnLookup.disabled = false;
    btnLookup.textContent = 'Look up';
  }
}

function renderPicker(users) {
  const items = users.map(u => `
    <div class="picker-item" data-id="${escHtml(u.id)}" style="cursor:pointer;padding:10px 14px;border-radius:8px;margin-bottom:6px;background:#F2F2F7;">
      <strong style="font-family:monospace">${escHtml(u.id.slice(0, 8).toUpperCase())}</strong>
      <span style="color:#8E8E93;margin-left:8px">${escHtml(MERCHANTS_CACHE[u.merchant_id]?.name ?? u.merchant_id)} · ${u.points} stamps</span>
    </div>
  `).join('');

  lookupResult.innerHTML = `
    <div style="margin-top:12px;font-size:13px;color:#8E8E93;margin-bottom:8px">Multiple matches — tap to select:</div>
    ${items}
  `;

  lookupResult.querySelectorAll('.picker-item').forEach(el => {
    el.addEventListener('click', async () => {
      const user = users.find(u => u.id === el.dataset.id);
      await loadAndRender(user);
    });
  });
}

const MERCHANTS_CACHE = {};

async function loadAndRender(user) {
  currentUser = user;
  if (!MERCHANTS_CACHE[user.merchant_id]) {
    const mRes = await fetch(`/merchant/${user.merchant_id}`);
    MERCHANTS_CACHE[user.merchant_id] = mRes.ok ? await mRes.json() : { name: user.merchant_id, stampsNeeded: 10 };
  }
  currentMerchant = MERCHANTS_CACHE[user.merchant_id];
  renderUserInfo();
  actionsCard.style.display = 'block';
  actionResult.innerHTML = '';
}

/* ─── Render user info ────────────────────────────────────── */
function renderUserInfo() {
  const m = currentMerchant;
  const stampsNeeded = m.stampsNeeded;
  const totalPoints = currentUser.points;
  const cycleProgress = totalPoints % stampsNeeded;   // stamps in current cycle
  const rewardsReady = Math.floor(totalPoints / stampsNeeded);

  lookupResult.innerHTML = `
    <div class="user-info" style="margin-top:16px">
      <div style="margin-bottom:6px">
        <span style="font-size:12px;text-transform:uppercase;letter-spacing:.6px;color:#8E8E93;font-weight:600">Merchant</span><br>
        <strong style="font-size:15px">${escHtml(m.name)}</strong>
      </div>
      <div style="margin-bottom:6px">
        <span style="font-size:12px;text-transform:uppercase;letter-spacing:.6px;color:#8E8E93;font-weight:600">Current cycle</span><br>
        <strong style="font-size:24px">${cycleProgress}</strong>
        <span style="color:#8E8E93"> / ${stampsNeeded} stamps</span>
      </div>
      ${rewardsReady > 0 ? `<div class="reward-ready">🎁 ${rewardsReady} reward${rewardsReady > 1 ? 's' : ''} ready to redeem</div>` : ''}
      <div style="font-size:11px;color:#8E8E93;margin-top:8px;font-family:monospace">${currentUser.id}</div>
    </div>
  `;

  btnRedeem.disabled = totalPoints < stampsNeeded;
}

/* ─── Add Stamp ───────────────────────────────────────────── */
btnAddStamp.addEventListener('click', async () => {
  if (!currentUser) return;
  btnAddStamp.disabled = true;
  btnAddStamp.textContent = 'Adding…';
  actionResult.innerHTML = '';

  try {
    const res = await fetch('/add-point', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: currentUser.id }),
    });
    const data = await res.json();

    if (!res.ok) {
      actionResult.innerHTML = `<div class="error-msg">${escHtml(data.error)}</div>`;
      return;
    }

    currentUser.points = data.points;
    renderUserInfo();
    showToast('Stamp added ✓');
  } catch {
    actionResult.innerHTML = '<div class="error-msg">Connection error.</div>';
  } finally {
    btnAddStamp.disabled = false;
    btnAddStamp.textContent = '＋ Add Stamp';
  }
});

/* ─── Redeem ──────────────────────────────────────────────── */
btnRedeem.addEventListener('click', async () => {
  if (!currentUser) return;
  const m = currentMerchant;
  if (!confirm(`Redeem 1 reward for this customer?\n\nThis deducts ${m.stampsNeeded} stamps.`)) return;

  btnRedeem.disabled = true;
  btnRedeem.textContent = 'Redeeming…';

  try {
    const res = await fetch('/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: currentUser.id }),
    });
    const data = await res.json();

    if (!res.ok) {
      actionResult.innerHTML = `<div class="error-msg">${escHtml(data.error)}</div>`;
      return;
    }

    currentUser.points = data.points;
    renderUserInfo();
    showToast('Reward redeemed! 🎉');
  } catch {
    actionResult.innerHTML = '<div class="error-msg">Connection error.</div>';
  } finally {
    btnRedeem.textContent = 'Redeem Reward 🎁';
    btnRedeem.disabled = currentUser.points < currentMerchant.stampsNeeded;
  }
});

/* ─── Helpers ─────────────────────────────────────────────── */
function formatUuid(hex) {
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2500);
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

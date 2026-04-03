/* ─── State ───────────────────────────────────────────────── */
let currentUser = null;
let currentMerchant = null;

/* ─── Elements ────────────────────────────────────────────── */
const inputUid       = document.getElementById('input-uid');
const btnLookup      = document.getElementById('btn-lookup');
const lookupResult   = document.getElementById('lookup-result');
const actionsCard    = document.getElementById('actions-card');
const btnAddStamp    = document.getElementById('btn-add-stamp');
const btnRedeem      = document.getElementById('btn-redeem');
const actionResult   = document.getElementById('action-result');

/* ─── Lookup ──────────────────────────────────────────────── */
btnLookup.addEventListener('click', lookupUser);
inputUid.addEventListener('keydown', e => { if (e.key === 'Enter') lookupUser(); });

async function lookupUser() {
  const raw = inputUid.value.trim();
  if (!raw) return;

  // Accept short IDs (first 8 chars) or full UUIDs
  const uid = raw.length === 8 ? await resolveShortId(raw) : raw;
  if (!uid) {
    lookupResult.innerHTML = '<div class="error-msg">User not found.</div>';
    actionsCard.style.display = 'none';
    return;
  }

  btnLookup.disabled = true;
  btnLookup.textContent = 'Looking up…';

  try {
    const res = await fetch(`/user/${uid}`);
    if (!res.ok) {
      lookupResult.innerHTML = '<div class="error-msg">User not found. Check the ID.</div>';
      actionsCard.style.display = 'none';
      return;
    }
    currentUser = await res.json();
    currentMerchant = await fetch(`/merchant/${currentUser.merchant_id}`).then(r => r.json());
    renderUserInfo();
    actionsCard.style.display = 'block';
    actionResult.innerHTML = '';
  } catch {
    lookupResult.innerHTML = '<div class="error-msg">Connection error.</div>';
  } finally {
    btnLookup.disabled = false;
    btnLookup.textContent = 'Look up';
  }
}

async function resolveShortId(short) {
  // Short ID is first 8 chars of UUID without dashes, uppercased
  // We can't reverse-lookup easily without a full search, so just return null
  // and let the user enter the full ID. In production you'd add a search endpoint.
  return null;
}

function renderUserInfo() {
  const m = currentMerchant;
  const stampsNeeded = m.stampsNeeded;
  const points = currentUser.points % stampsNeeded || (currentUser.points >= stampsNeeded ? stampsNeeded : currentUser.points);
  const rewards = Math.floor(currentUser.points / stampsNeeded);
  const remaining = stampsNeeded - (currentUser.points % stampsNeeded === 0 && currentUser.points > 0 ? stampsNeeded : currentUser.points % stampsNeeded);

  lookupResult.innerHTML = `
    <div class="user-info" style="margin-top:16px">
      <div><strong style="font-size:14px;color:#8E8E93">Merchant</strong> ${escHtml(m.name)}</div>
      <div>
        <strong>${currentUser.points % stampsNeeded === 0 && currentUser.points > 0 ? stampsNeeded : currentUser.points % stampsNeeded} / ${stampsNeeded}</strong> stamps
        ${rewards > 0 ? `<span class="reward-ready"> · ${rewards} reward${rewards > 1 ? 's' : ''} ready!</span>` : ''}
      </div>
      <div style="font-size:12px;color:#8E8E93;margin-top:4px">ID: ${currentUser.id}</div>
    </div>
  `;

  btnRedeem.disabled = currentUser.points < stampsNeeded;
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
    btnRedeem.disabled = currentUser.points < currentMerchant.stampsNeeded;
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
  if (!confirm(`Redeem reward for this customer?\n\nThis will deduct ${currentMerchant.stampsNeeded} stamps.`)) return;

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

/* ---------- account: sign-in, history, 15-day pass (only active on the hosted site) ---------- */
const ACC = { cfg: null, sb: null, user: null, pass: null, docId: null, ready: null, pending: null };
const SB_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js';
const RZP_URL = 'https://checkout.razorpay.com/v1/checkout.js';
const loadScript = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('We couldn’t load ' + new URL(src).hostname + '. Check your connection and try again.')); document.head.appendChild(s); });
const fmtDate = (d) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const fmtWhen = (d) => { const t = new Date(d), now = new Date(); return t.toDateString() === now.toDateString() ? t.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : fmtDate(d); };
const passActive = () => !!(ACC.pass && new Date(ACC.pass.valid_until) > new Date());
const pilot = () => !(ACC.cfg && ACC.cfg.paymentsEnabled);
const gated = () => !!(ACC.cfg && ACC.cfg.supabaseUrl && !pilot());
async function accInit() {
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  try { const r = await fetch('/api/config', { cache: 'no-store' }); if (!r.ok) return; ACC.cfg = await r.json(); } catch (e) { return; }
  if (!ACC.cfg || !ACC.cfg.supabaseUrl || !ACC.cfg.supabaseAnonKey) { ACC.cfg = null; return; }
  $('#bAcct').hidden = false; accButton();
  { const br = document.querySelector('.brand'); if (br) { br.style.cursor = 'pointer'; br.title = 'Home'; br.onclick = () => { location.href = '/'; }; } }
  try { await loadScript(SB_URL); } catch (e) { toast(e.message); return; }
  ACC.sb = window.supabase.createClient(ACC.cfg.supabaseUrl, ACC.cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  const { data } = await ACC.sb.auth.getSession(); ACC.user = data.session ? data.session.user : null;
  ACC.sb.auth.onAuthStateChange((ev, session) => { ACC.user = session ? session.user : null; if (ev === 'SIGNED_IN' && S.lib && !ACC.docId) logOpen(S.name, S.bytes).catch(() => { }); if (ev === 'SIGNED_IN' || ev === 'SIGNED_OUT') { refreshPass().then(() => { accButton(); renderRecent(); }); } if (ev === 'PASSWORD_RECOVERY') newPasswordDialog(); });
  await refreshPass(); accButton(); renderRecent();
  if (new URLSearchParams(location.search).get('signup') && !ACC.user) authDialog('signup');
  else if (new URLSearchParams(location.search).get('login') && !ACC.user) authDialog('login');
  else if (new URLSearchParams(location.search).get('buy')) buyPass();
}
async function refreshPass() {
  ACC.pass = null; if (!ACC.sb || !ACC.user) return;
  const { data, error } = await ACC.sb.from('passes').select('valid_until, created_at').order('valid_until', { ascending: false }).limit(1);
  if (!error && data && data[0]) ACC.pass = data[0];
}
function accButton() {
  const b = $('#bAcct'); if (!b || !ACC.cfg) return;
  if (!ACC.user) { b.innerHTML = 'Log in'; b.className = 'btn'; b.title = 'Log in or create an account'; return; }
  const ini = (ACC.user.email || '?')[0].toUpperCase();
  b.className = 'btn acct-btn'; b.title = ACC.user.email;
  b.innerHTML = `<span class="avatar">${esc(ini)}</span>${pilot() ? '<span class="pill ok">Free pilot</span>' : `<span class="pill ${passActive() ? 'ok' : ''}">${passActive() ? 'Pass active' : 'No pass'}</span>`}`;
}
function accMenu(btn) {
  if (!ACC.user) return authDialog('login');
  openMenu(btn, [
    { label: ACC.user.email, disabled: true },
    pilot() ? { label: 'Free during the pilot', disabled: true } : { label: passActive() ? `Pass until ${fmtDate(ACC.pass.valid_until)}` : 'Buy a 15-day pass for ₹30', act: () => passActive() ? passDialog() : buyPass() },
    { label: 'Your documents', act: historyDialog }, '-',
    { label: 'Log out', act: async () => { await ACC.sb.auth.signOut(); toast('You’re logged out.'); } },
  ]);
}
function authDialog(mode = 'login', why) {
  if (!ACC.sb) { toast('Accounts are still loading. Try again in a moment.'); return; }
  const signup = mode === 'signup';
  const f = modal({ title: signup ? 'Create your account' : 'Log in', ok: signup ? 'Create account' : 'Log in', body: `${why ? `<p class="sub">${esc(why)}</p>` : ''}
    <label class="fld"><span>Email</span><input name="email" type="email" autocomplete="email" required></label>
    <label class="fld"><span>Password</span><input name="pw" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" minlength="8" required>${signup ? '<small class="hint">At least 8 characters</small>' : ''}</label>
    <p class="sub swap">${signup ? 'Already have an account? <a href="#" data-sw="login">Log in</a>' : 'New here? <a href="#" data-sw="signup">Create an account</a> · <a href="#" data-sw="reset">Forgot password?</a>'}</p>`,
    onOk: async (form) => {
      const email = val(form, 'email').trim(), pw = val(form, 'pw');
      if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Enter a valid email address.');
      if (pw.length < 8) throw new Error('Use a password with at least 8 characters.');
      if (signup) {
        const { data, error } = await ACC.sb.auth.signUp({ email, password: pw, options: { emailRedirectTo: location.origin + '/app/' } });
        if (error) throw new Error(error.message);
        if (!data.session) { setTimeout(() => modal({ title: 'Check your email', ok: 'OK', onOk: () => true, body: `<p class="sub">We sent a confirmation link to <b>${esc(email)}</b>. Open it to finish creating your account, then come back here.</p>` }), 0); return; }
        toast('Your account is ready.');
      } else {
        const { error } = await ACC.sb.auth.signInWithPassword({ email, password: pw });
        if (error) throw new Error(/invalid/i.test(error.message) ? 'That email and password don’t match. Try again or reset your password.' : error.message);
        toast('You’re logged in.');
      }
      if (ACC.pending) { const p = ACC.pending; ACC.pending = null; setTimeout(p, 300); }
    } });
  f.querySelectorAll('[data-sw]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); const m = a.dataset.sw; if (m === 'reset') resetDialog(val(f, 'email')); else authDialog(m, why); }));
}
function resetDialog(email) {
  modal({ title: 'Reset your password', ok: 'Send reset link', body: `<label class="fld"><span>Email</span><input name="email" type="email" value="${esc(email || '')}" required></label>`,
    onOk: async (f) => { const { error } = await ACC.sb.auth.resetPasswordForEmail(val(f, 'email').trim(), { redirectTo: location.origin + '/app/' }); if (error) throw new Error(error.message); toast('If that email has an account, a reset link is on its way.', 6000); } });
}
function newPasswordDialog() {
  modal({ title: 'Choose a new password', ok: 'Save password', body: '<label class="fld"><span>New password</span><input name="pw" type="password" minlength="8" autocomplete="new-password" required></label>',
    onOk: async (f) => { const pw = val(f, 'pw'); if (pw.length < 8) throw new Error('Use at least 8 characters.'); const { error } = await ACC.sb.auth.updateUser({ password: pw }); if (error) throw new Error(error.message); toast('Password saved.'); } });
}
function passDialog() {
  const left = Math.max(0, Math.ceil((new Date(ACC.pass.valid_until) - new Date()) / 86400000));
  modal({ title: 'Your pass', ok: 'Add 15 more days', body: `<div class="passcard"><span class="pill ok">Active</span><p class="big">${pl(left, 'day')} left</p><p class="sub">Valid until ${fmtDate(ACC.pass.valid_until)}. Every feature and unlimited downloads until then.</p></div><p class="sub">Buying again adds 15 days on top of what you have left.</p>`,
    onOk: () => { setTimeout(buyPass, 0); return true; } });
}
function paywall(retry) {
  ACC.pending = retry;
  modal({ title: 'Download with a 15-day pass', ok: 'Pay ₹30', body: `<div class="paywall"><p class="price"><b>₹30</b><span>for 15 days</span></p><p class="sub">Less than a plate of veg biryani. Unlimited downloads and every feature: editing, forms, OCR, Word and image export, passwords and page tools.</p>
    <ul class="ticks"><li>One-time payment, no auto-renewal</li><li>UPI, cards, net banking and wallets</li><li>Your PDFs stay on your device</li></ul></div>`,
    onOk: () => { setTimeout(buyPass, 0); return true; } });
}
async function apiCall(path, body) {
  const { data } = await ACC.sb.auth.getSession(); const token = data.session && data.session.access_token;
  const r = await fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(body || {}) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Something went wrong on our side. Try again in a minute.'); return j;
}
async function buyPass() {
  if (pilot()) { toast('Everything is free during the pilot, so there’s nothing to pay for yet.'); return; }
  if (!ACC.sb) { toast('Accounts are still loading. Try again in a moment.'); return; }
  if (!ACC.user) { const p = ACC.pending; ACC.pending = () => { ACC.pending = p; buyPass(); }; return authDialog('signup', 'Create an account so your pass is saved to it. It takes a few seconds.'); }
  busy(true); $('#busy').textContent = 'Starting payment…';
  try {
    if (!window.Razorpay) await loadScript(RZP_URL);
    const o = await apiCall('create-order');
    busy(false);
    await new Promise((resolve) => {
      const rz = new window.Razorpay({
        key: o.keyId, order_id: o.orderId, amount: o.amount, currency: o.currency, name: 'PDF editor', description: '15-day pass',
        prefill: { email: ACC.user.email }, theme: { color: '#18181b' },
        handler: async (resp) => {
          busy(true); $('#busy').textContent = 'Confirming payment…';
          try { await apiCall('verify-payment', resp); await refreshPass(); accButton(); toast(`Payment received. Your pass runs until ${fmtDate(ACC.pass.valid_until)}.`, 6000); const p = ACC.pending; ACC.pending = null; if (p) setTimeout(p, 300); }
          catch (e) { toast(e.message + ' If money left your account, the pass will appear within a few minutes.', 9000); }
          finally { busy(false); $('#busy').textContent = 'Saving…'; resolve(); }
        },
        modal: { ondismiss: () => resolve() },
      });
      rz.on('payment.failed', (r) => toast('The payment didn’t go through: ' + ((r.error && r.error.description) || 'please try again') + '.', 7000));
      rz.open();
    });
  } catch (e) { busy(false); toast(e.message, 7000); }
  finally { $('#busy').textContent = 'Saving…'; }
}
/* history: names, page counts and dates only; the file itself can be kept on this device */
const IDB = { db: null };
function idb() {
  if (IDB.db) return Promise.resolve(IDB.db);
  return new Promise((res, rej) => { try { const r = indexedDB.open('pdf-editor', 1); r.onupgradeneeded = () => r.result.createObjectStore('files'); r.onsuccess = () => res((IDB.db = r.result)); r.onerror = () => rej(r.error); } catch (e) { rej(e); } });
}
async function idbPut(k, v) { try { const db = await idb(); await new Promise((res, rej) => { const t = db.transaction('files', 'readwrite'); t.objectStore('files').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); } catch (e) { } }
async function idbGet(k) { try { const db = await idb(); return await new Promise((res) => { const r = db.transaction('files').objectStore('files').get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); }); } catch (e) { return null; } }
async function idbKeys() { try { const db = await idb(); return await new Promise((res) => { const r = db.transaction('files').objectStore('files').getAllKeys(); r.onsuccess = () => res(r.result || []); r.onerror = () => res([]); }); } catch (e) { return []; } }
async function idbDel(k) { try { const db = await idb(); db.transaction('files', 'readwrite').objectStore('files').delete(k); } catch (e) { } }
const keepLocal = () => { try { return localStorage.getItem('pe.keep') !== 'off'; } catch (e) { return true; } };
async function logOpen(name, bytes) {
  ACC.docId = null; if (!ACC.sb || !ACC.user) return;
  const row = { user_id: ACC.user.id, name, pages: S.lib ? S.lib.getPageCount() : null, size_bytes: bytes ? bytes.length : null };
  const { data, error } = await ACC.sb.from('documents').insert(row).select('id').single();
  if (error) { console.warn('history', error.message); return; }
  ACC.docId = data.id;
  if (keepLocal() && bytes && bytes.length < 60e6) { await idbPut(data.id, bytes); pruneLocal(); }
}
async function logSave(filename, kind) {
  if (!ACC.sb || !ACC.user || !ACC.docId) return;
  await ACC.sb.from('documents').update({ last_action: kind, downloaded_at: new Date().toISOString(), pages: S.lib ? S.lib.getPageCount() : null, updated_at: new Date().toISOString() }).eq('id', ACC.docId);
  if (keepLocal() && kind === 'pdf' && S.bytes) idbPut(ACC.docId, S.bytes);
}
async function pruneLocal() { const ks = await idbKeys(); if (ks.length <= 12) return; const { data } = await ACC.sb.from('documents').select('id').order('created_at', { ascending: false }).limit(12); const keep = new Set((data || []).map((r) => r.id)); ks.filter((k) => !keep.has(k)).forEach(idbDel); }
async function fetchHistory(limit) {
  const { data, error } = await ACC.sb.from('documents').select('id, name, pages, size_bytes, last_action, created_at, updated_at, downloaded_at').order('updated_at', { ascending: false }).limit(limit);
  if (error) throw new Error(error.message); return data || [];
}
async function reopen(id, name) {
  const bytes = await idbGet(id);
  if (!bytes) { toast('This file isn’t saved on this device. Open it from your computer instead.'); return; }
  closeModalIfOpen(); busy(true); const ok = await openBytes(new Uint8Array(bytes), name); busy(false);
  if (ok) { ACC.docId = id; ACC.sb.from('documents').update({ updated_at: new Date().toISOString() }).eq('id', id); }
}
function closeModalIfOpen() { const m = $('#modal'); m.hidden = true; m.innerHTML = ''; }
const histRow = (r, local) => `<button type="button" class="hrow" data-id="${r.id}" data-name="${esc(r.name)}"${local ? '' : ' data-off="1"'}><svg viewBox="0 0 24 24"><path d="M14 3H6v18h12V7z"/><path d="M14 3v4h4"/></svg><span class="hn">${esc(r.name)}</span><span class="hm">${r.pages ? pl(r.pages, 'page') + ' · ' : ''}${fmtWhen(r.updated_at || r.created_at)}${r.downloaded_at ? ' · downloaded' : ''}${local ? '' : ' · not on this device'}</span></button>`;
async function renderRecent() {
  const box = $('#recent'); if (!box) return;
  if (!ACC.sb || !ACC.user) { box.hidden = true; box.innerHTML = ''; return; }
  try {
    const rows = await fetchHistory(6); const local = new Set(await idbKeys());
    if (!rows.length) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `<div class="rhead"><span>Recent documents</span><a href="#" id="allDocs">See all</a></div>${rows.map((r) => histRow(r, local.has(r.id))).join('')}`;
    box.querySelectorAll('.hrow').forEach((b) => (b.onclick = () => b.dataset.off ? $('#fOpen').click() : reopen(b.dataset.id, b.dataset.name)));
    $('#allDocs').onclick = (e) => { e.preventDefault(); historyDialog(); };
  } catch (e) { box.hidden = true; }
}
async function historyDialog() {
  let rows = []; try { rows = await fetchHistory(100); } catch (e) { toast(e.message); return; }
  const local = new Set(await idbKeys());
  const f = modal({ title: 'Your documents', ok: 'Close', wide: true, onOk: () => true, body: `${rows.length ? `<div class="hist">${rows.map((r) => histRow(r, local.has(r.id))).join('')}</div>` : '<p class="sub">Documents you open while logged in show up here.</p>'}
    <label class="chk"><input type="checkbox" name="keep"${keepLocal() ? ' checked' : ''}> Keep copies of my last 12 files on this device so I can reopen them</label>
    <p class="sub">We save only names, page counts and dates to your account. The files themselves never leave your device.</p>
    ${rows.length ? '<div class="acts2"><button type="button" class="btn danger" id="hClear">Clear history</button></div>' : ''}` });
  f.querySelectorAll('.hrow').forEach((b) => (b.onclick = () => b.dataset.off ? (closeModalIfOpen(), $('#fOpen').click()) : reopen(b.dataset.id, b.dataset.name)));
  f.elements.keep.onchange = (e) => { try { localStorage.setItem('pe.keep', e.target.checked ? '' : 'off'); } catch (x) { } if (!e.target.checked) idbKeys().then((ks) => ks.forEach(idbDel)); };
  const c = f.querySelector('#hClear'); if (c) c.onclick = async () => { await ACC.sb.from('documents').delete().eq('user_id', ACC.user.id); (await idbKeys()).forEach(idbDel); closeModalIfOpen(); renderRecent(); toast('History cleared.'); };
}

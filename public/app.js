'use strict';
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let services = [];
let config = { name: '', currency: 'KSh', timeZone: 'Africa/Nairobi', whatsapp: '' };
try { config = { ...config, ...JSON.parse(localStorage.getItem('pinnacle_brand') || '{}') }; } catch {} // last seen name, logo and colours, so the app opens in them
let user = null;
let toastTimer;
let replyTarget = null;

function setAppMode(mode) {
  // mode: 'app' | 'website'
  document.body.classList.remove('mode-app', 'mode-website');
  document.body.classList.add(mode === 'website' ? 'mode-website' : 'mode-app');
  try { sessionStorage.setItem('pinnacle_mode', mode === 'website' ? 'website' : 'app'); } catch {}
}

async function api(url, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  const r = await fetch(url, { ...opts, headers, credentials: 'same-origin' });
  let data = {};
  try { data = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error(data.error || `Request failed (${r.status})`), { code: data.code || '' });
  return data;
}

function toast(s) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = s;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

function feedback(el, msg, isError = false) {
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('error', !!isError && !!msg);
  el.classList.toggle('ok', !isError && !!msg);
}

function money(n) {
  return `${Number(n) < 0 ? '- ' : ''}${config.currency || 'KSh'} ${Math.abs(Number(n)).toLocaleString('en-KE')}`;
}

function niceDate(d) {
  const t = new Date(String(d).slice(0, 10) + 'T00:00:00Z');
  return Number.isNaN(t.getTime()) ? String(d) : t.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function todayLocal() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: config.timeZone || 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const o = Object.fromEntries(p.map(x => [x.type, x.value]));
  return `${o.year}-${o.month}-${o.day}`;
}

// ---- Recovery code kept on this device (clients only, never the owner or staff) ----
const SAVED_KEY = 'pinnacle_saved';
function loginKeyOf(v) {
  v = String(v || '').trim().toLowerCase();
  if (v.includes('@')) return v;
  let n = v.replace(/\D/g, '').replace(/^00/, '');
  if (/^2540[17]\d{8}$/.test(n)) n = '254' + n.slice(4);
  if (/^0[17]\d{8}$/.test(n)) n = '254' + n.slice(1);
  if (/^[17]\d{8}$/.test(n)) n = '254' + n;
  return n;
}
function savedAll() { try { return JSON.parse(localStorage.getItem(SAVED_KEY)) || []; } catch { return []; } }
function writeSaved(list) { try { localStorage.setItem(SAVED_KEY, JSON.stringify(list.slice(0, 5))); } catch {} }
function findSaved(login) { const k = loginKeyOf(login); return k ? savedAll().find(x => x.keys.includes(k)) : null; }
function savedCode(login) { return findSaved(login)?.code || ''; }
function removeSaved(login) { const k = loginKeyOf(login); writeSaved(savedAll().filter(x => !x.keys.includes(k))); }
function rememberCode(code) {
  if (!user || !code) return;
  const rest = savedAll().filter(x => x.id !== user.id);
  if (user.role !== 'client') return writeSaved(rest);
  writeSaved([{ id: user.id, login: user.phone || user.email, keys: [loginKeyOf(user.phone), loginKeyOf(user.email)].filter(Boolean), code }, ...rest]);
}
async function keepCode() {
  if (!user) return;
  try { rememberCode((await api('/api/recovery-code')).recoveryCode); } catch {}
  try { await navigator.storage?.persist?.(); } catch {} // ask the browser not to clear it
}
function fillSavedCode(login) {
  const f = $('#resetForm');
  const code = savedCode(login);
  if (code) f.code.value = code;
  $('#foundCode').classList.toggle('hidden', !code);
  $('#forgetDevice').classList.toggle('hidden', !code);
}
function openReset(login) {
  const f = $('#resetForm');
  const who = login || savedAll()[0]?.login || '';
  f.reset();
  feedback($('#resetFeedback'), '');
  f.login.value = who;
  openAuth('reset');
  fillSavedCode(who);
}
function showCode(code, mustSave) {
  $('#myCode').textContent = code;
  $('#codeSavedNote').textContent = (user?.role === 'client' ? 'It is saved on this device. Also take' : 'Take') + " a screenshot, in case you lose or change your phone. Don't share it with anyone.";
  $('#codeCheck').checked = false;
  $('#codeCheckRow').classList.toggle('hidden', !mustSave);
  $('#codeNew').classList.toggle('hidden', mustSave);
  $('#codeDone').disabled = mustSave;
  $('#codeDone').textContent = mustSave ? 'Continue' : 'Close';
  $('#codeModal').classList.remove('hidden');
}
async function signedIn(d) {
  await checkAuth(); // who this is, with everything the owner switched on
  // If the internet dropped just now, go on with what we know. The rest follows with the next check.
  if (!user) user = { id: d.id, email: d.email || '', phone: d.phone || '', role: d.role, fullName: d.fullName || '', avatarUrl: '', serves: false, can: [], no: [] };
  closeAuth();
  $('#recoverHint')?.classList.add('hidden');
  setAppMode('app');
  openDash();
  if (d.recoveryCode) rememberCode(d.recoveryCode);
  keepCode();
}

async function checkAuth() {
  try {
    const d = await api('/api/me');
    if (d.authenticated) {
      user = { id: d.id, email: d.email || '', phone: d.phone || '', role: d.role, fullName: d.fullName || '', avatarUrl: d.avatarUrl || '', serves: !!d.serves, can: d.can || [], no: d.no || [] };
      keepCode();
    } else {
      user = null;
    }
  } catch {
    user = null;
  }
}

function renderServiceCards() {
  const grid = $('#serviceGrid');
  const q = ($('#serviceSearch')?.value || '').trim().toLowerCase();
  const category = $('#serviceCategoryFilter')?.value || '';
  const visible = services.filter(s =>
    (!category || (s.category || 'Other') === category) &&
    (!q || `${s.name} ${s.category || ''} ${s.description || ''}`.toLowerCase().includes(q))
  );
  grid.innerHTML = visible.length
    ? visible.map(s => `
      <article class="service-card">
        <div class="service-icon">${ic(categoryIcon(s.category), 26)}</div>
        <small class="service-category">${esc(s.category || 'Beauty services')}</small>
        <h3>${esc(s.name)}</h3>
        <p>${esc(s.description || '')}</p>
        <div class="service-bottom">
          <div>
            <div class="service-price">${Number(s.price) === 0 ? 'Consultation' : money(s.price)}</div>
            <div class="service-duration">About ${duration(s.duration)}</div>
          </div>
          <button class="service-book" data-book-service="${esc(s.id)}">Book</button>
        </div>
      </article>`).join('')
    : `<div class="empty-state">No services match that search.</div>`;
}

function renderServices() {
  const categories = [...new Set(services.map(s => s.category || 'Other'))].sort();
  const filter = $('#serviceCategoryFilter');
  if (filter) {
    const old = filter.value;
    filter.innerHTML = '<option value="">All categories</option>' + categories.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    if (categories.includes(old)) filter.value = old;
  }
  renderServiceCards();

  const select = $('#bookingService');
  const oldVal = select.value;
  const groups = new Map();
  services.forEach(s => {
    const cat = s.category || 'Other';
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(s);
  });
  select.disabled = !services.length;
  let html = '<option value="">Select a service…</option>';
  for (const [cat, list] of groups) {
    html += `<optgroup label="${esc(cat)}">`;
    list.forEach(s => {
      html += `<option value="${esc(s.id)}">${esc(s.name)}, ${Number(s.price) === 0 ? 'Consultation' : money(s.price)} (${s.duration} min)</option>`;
    });
    html += '</optgroup>';
  }
  select.innerHTML = html;
  if (oldVal) select.value = oldVal;
}

async function loadSlots() {
  const date = $('#bookingForm [name=date]').value;
  const service = $('#bookingService').value;
  const timeSelect = $('#bookingTime');
  if (!date || !service) {
    timeSelect.innerHTML = '<option value="">Select date & service first</option>';
    return;
  }
  timeSelect.innerHTML = '<option value="">Loading…</option>';
  try {
    const d = await api(`/api/availability?date=${encodeURIComponent(date)}&service=${encodeURIComponent(service)}`);
    if (d.closed) {
      timeSelect.innerHTML = '<option value="">We are closed that day</option>';
      return;
    }
    if (!d.slots?.length) {
      timeSelect.innerHTML = '<option value="">No slots available</option>';
      return;
    }
    timeSelect.innerHTML = '<option value="">Choose a time</option>' + d.slots.map(t => `<option value="${t}">${t}</option>`).join('');
  } catch (e) {
    timeSelect.innerHTML = `<option value="">${esc(e.message)}</option>`;
  }
}

async function submitBooking(e) {
  e.preventDefault();
  const form = e.target;
  const fb = $('#bookingFeedback');
  feedback(fb, '');
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;
  try {
    const body = {
      name: form.name.value.trim(),
      phone: form.phone.value.trim(),
      service: form.service.value,
      date: form.date.value,
      time: form.time.value,
      notes: form.notes.value.trim()
    };
    const d = await api('/api/bookings', { method: 'POST', body: JSON.stringify(body) });
    form.reset();
    prefillBooking();
    $('#bookingTime').innerHTML = '<option value="">Select date & service first</option>';
    showSuccess(d);
  } catch (err) {
    feedback(fb, err.message, true);
  } finally {
    btn.disabled = false;
  }
}

function prefillBooking() {
  const f = $('#bookingForm');
  if (!f || !user || user.role === 'admin') return;
  if (!f.name.value) f.name.value = user.fullName || '';
  if (!f.phone.value) f.phone.value = user.phone || '';
}

// Owner gives a one-time code to someone who forgot their password

function visitorKey() {
  try {
    let k = localStorage.getItem('pinnacle_vk');
    if (!k) {
      k = 'v_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
      localStorage.setItem('pinnacle_vk', k);
    }
    return k;
  } catch { return 'anon'; }
}

async function uploadFormFile(url, file, extra = {}) {
  const fd = new FormData();
  fd.append('file', file);
  Object.entries(extra).forEach(([k, v]) => fd.append(k, v == null ? '' : String(v)));
  const r = await fetch(url, { method: 'POST', body: fd, credentials: 'same-origin' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Upload failed');
  return data;
}

function logoInitials(name) {
  const parts = String(name || 'P').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'P';
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function bindEvents() {
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-auth]'), t = e.target.closest('#dashTabs [data-tab], #bottomNav [data-tab]');
    if (a) switchAuthTab(a.dataset.auth);
    if (t && user) goTab(t.dataset.tab);
    if (!e.target.closest('#dashSidebar, #bottomNav')) $('#dashSidebar').classList.remove('nav-open');
  });
  // Install button (phone and computer)
  let installEvent = null;
  const installBtn = $('#installBtn');
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isApple = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (isApple && !installed) installBtn?.classList.remove('hidden');
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; installBtn?.classList.remove('hidden'); });
  window.addEventListener('appinstalled', () => installBtn?.classList.add('hidden'));
  installBtn?.addEventListener('click', async () => {
    if (installEvent) { installEvent.prompt(); await installEvent.userChoice; installEvent = null; installBtn.classList.add('hidden'); }
    else toast('On iPhone: tap Share, then Add to Home Screen');
  });
  $('#appHomeTerms')?.addEventListener('click', () => $('#termsModal')?.classList.remove('hidden'));
  $('#termsClose')?.addEventListener('click', () => $('#termsModal')?.classList.add('hidden'));
  $('#termsOk')?.addEventListener('click', () => $('#termsModal')?.classList.add('hidden'));

  $('#backToDash').addEventListener('click', () => { setAppMode('app'); openDash(); });
  $('#dashSeeSite').addEventListener('click', goToWebsite);
  $('#dashProfileCard').addEventListener('click', () => goTab('profile'));
  $('#sheetClose').addEventListener('click', closeSheet);
  $('#successClose').addEventListener('click', () => $('#successModal').classList.add('hidden'));
  $('#successDone').addEventListener('click', () => $('#successModal').classList.add('hidden'));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeSheet(); $('#successModal').classList.add('hidden'); $('#termsModal').classList.add('hidden'); } });
  $$('.eye').forEach(b => b.addEventListener('click', () => {
    const i = b.parentNode.querySelector('input'), show = i.type === 'password';
    i.type = show ? 'text' : 'password'; b.textContent = show ? 'Hide' : 'Show';
  }));
  $('#forgotBtn')?.addEventListener('click', () => openReset($('#loginForm').login.value.trim()));
  $('#haveCodeBtn')?.addEventListener('click', () => {
    openReset($('#forgotForm').login.value.trim());
  });
  $('#noCodeBtn')?.addEventListener('click', () => { $('#forgotForm').login.value = $('#resetForm').login.value; feedback($('#forgotFeedback'), ''); switchAuthTab('forgot'); });

  $('#loginForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const fb = $('#loginFeedback');
    const hint = $('#recoverHint');
    feedback(fb, '');
    hint.classList.add('hidden');
    const login = e.target.login.value.trim();
    try {
      const d = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ login, password: e.target.password.value }) });
      e.target.reset();
      await signedIn(d);
    } catch (err) {
      feedback(fb, err.message, true);
      hint.textContent = savedCode(login)
        ? 'Forgot your password? Your recovery code is saved on this device. Tap here.'
        : 'Forgot your password? Tap here to use your recovery code.';
      hint.classList.remove('hidden');
    }
  });

  $('#signupForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const fb = $('#signupFeedback');
    feedback(fb, '');
    try {
      const d = await api('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({
          fullName: e.target.fullName.value,
          email: e.target.email.value,
          phone: e.target.phone.value,
          password: e.target.password.value,
          friend: config.friends ? e.target.friend.value : ''
        })
      });
      e.target.reset();
      friendLink.clear();
      await signedIn(d);
      showCode(d.recoveryCode, true);
    } catch (err) { feedback(fb, err.message, true); }
  });

  $('#forgotForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const fb = $('#forgotFeedback');
    feedback(fb, '');
    try {
      const d = await api('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ login: e.target.login.value }) });
      feedback(fb, d.message, false);
      const wa = $('#forgotWhatsapp');
      if (wa && d.whatsapp) { wa.href = d.whatsapp; wa.classList.remove('hidden'); }
    } catch (err) { feedback(fb, err.message, true); }
  });

  $('#resetForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const fb = $('#resetFeedback');
    feedback(fb, '');
    try {
      const d = await api('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ login: e.target.login.value, code: e.target.code.value, password: e.target.password.value })
      });
      e.target.reset();
      await signedIn(d);
      if (d.newCode) showCode(d.recoveryCode, true);
      toast('New password saved');
    } catch (err) { feedback(fb, err.message, true); }
  });
  $('#recoverHint')?.addEventListener('click', () => openReset($('#loginForm').login.value.trim()));
  $('#resetForm').login.addEventListener('change', e => fillSavedCode(e.target.value));
  $('#forgetDevice')?.addEventListener('click', () => {
    removeSaved($('#resetForm').login.value);
    $('#resetForm').reset();
    fillSavedCode('');
    toast('Removed from this device');
  });

  $('#codeCheck')?.addEventListener('change', e => { $('#codeDone').disabled = !e.target.checked; });
  $('#codeDone')?.addEventListener('click', () => $('#codeModal').classList.add('hidden'));
  $('#codeCopy')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#myCode').textContent); toast('Copied'); }
    catch { toast('Hold your finger on the code to copy it'); }
  });
  $('#codeDownload')?.addEventListener('click', () => {
    const text = `${config.name}\r\nRecovery code: ${$('#myCode').textContent}\r\nLogin: ${user?.phone || user?.email || ''}\r\nWebsite: ${location.origin}\r\nKeep this private.\r\n`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = 'recovery-code.txt';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  $('#codeNew')?.addEventListener('click', async () => {
    if (!confirm('Make a new recovery code? The old one will stop working.')) return;
    try {
      const d = await api('/api/recovery-code/new', { method: 'POST' });
      rememberCode(d.recoveryCode);
      showCode(d.recoveryCode, true);
    } catch (e) { toast(e.message); }
  });

  $('#bookingForm')?.addEventListener('submit', submitBooking);
  $('#bookingService')?.addEventListener('change', loadSlots);
  $('#bookingForm [name=date]')?.addEventListener('change', loadSlots);
  $('#serviceSearch')?.addEventListener('input', renderServiceCards);
  $('#serviceCategoryFilter')?.addEventListener('change', renderServiceCards);

  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-book-service]');
    if (btn) {
      $('#bookingService').value = btn.dataset.bookService;
      loadSlots();
      location.hash = '#booking';
    }
  });

  $('#year').textContent = new Date().getFullYear();
}

function mediaAbsUrl(url) {
  if (!url) return '';
  if (/^https?:\/\//i.test(url) || url.startsWith('data:')) return url;
  if (url.startsWith('/')) return location.origin + url;
  return location.origin + '/' + url.replace(/^\.\//, '');
}

// ---- Opening page: log in, create account, forgot password ----
function openAuth(tab = 'login') { setAppMode('app'); switchAuthTab(tab); }
function closeAuth() {}
function switchAuthTab(tab) {
  ['login', 'signup', 'forgot', 'reset'].forEach(t => $(`#${t}Form`).classList.toggle('hidden', t !== tab));
  window.scrollTo(0, 0);
}
function goToWebsite() {
  if (!user) return openAuth('login'); // an account is needed to go further
  closeDash();
  setAppMode('website');
  window.scrollTo(0, 0);
}
function showSuccess(d, line) {
  $('#successMsg').textContent = `${line ? line + ' ' : ''}We will confirm your booking in the app.`;
  const wa = d.contactOptions?.whatsapp;
  $('#contactActions').innerHTML = wa ? `<a class="btn btn-soft" href="${esc(wa)}" target="_blank" rel="noopener">Tell us on WhatsApp too</a>` : '';
  $('#successModal').classList.remove('hidden');
}
async function loadPublic() {
  const [svc, cfg] = await Promise.all([api('/api/services'), api('/api/config')]);
  services = svc;
  config = { ...config, ...cfg };
  applyBranding();
  $('#friendRow').classList.toggle('hidden', !config.friends);
  $('#signupForm [name=friend]').value = friendLink.get();
  if (friendLink.here && config.friends && !user) switchAuthTab('signup');
  renderServices();
  loadGalleryPublic();
  loadReviewsPublic();
  const d = $('#bookingForm [name=date]');
  d.min = d.value = todayLocal();
}

function closeMediaLightbox() {
  const lb = $('#mediaLightbox');
  if (!lb) return;
  const v = lb.querySelector('video');
  if (v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch {} }
  lb.classList.add('hidden');
  document.body.style.overflow = '';
}

function openMediaLightbox(url, isVideo, title) {
  let lb = $('#mediaLightbox');
  if (!lb) {
    lb = document.createElement('div');
    lb.id = 'mediaLightbox';
    lb.className = 'media-lightbox hidden';
    lb.innerHTML = `
      <button type="button" class="lb-close" aria-label="Close">×</button>
      <div class="lb-inner"></div>`;
    document.body.appendChild(lb);
    lb.querySelector('.lb-close').addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      closeMediaLightbox();
    });
    lb.addEventListener('click', e => {
      if (e.target === lb) closeMediaLightbox();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') closeMediaLightbox();
    });
  }
  const src = mediaAbsUrl(url);
  const inner = lb.querySelector('.lb-inner');
  if (!src || src.includes('/uploads/')) {
    inner.innerHTML = `<div class="lb-error">
      <p><strong>This file is no longer available</strong></p>
      <p>It was lost after a server update. Delete it in Gallery and upload it again.</p>
    </div>`;
  } else if (isVideo) {
    inner.innerHTML = `
      <video controls playsinline webkit-playsinline preload="auto" src="${esc(src)}"></video>
`;
    const video = inner.querySelector('video');
    video.addEventListener('error', () => {
      inner.innerHTML = `<div class="lb-error"><p>Could not load this video. Delete it and upload again.</p></div>`;
    });
    const tryPlay = () => { const p = video.play(); if (p && p.catch) p.catch(() => {}); };
    video.addEventListener('loadeddata', tryPlay, { once: true });
    setTimeout(tryPlay, 150);
  } else {
    inner.innerHTML = `<img src="${esc(src)}" alt="${esc(title || 'Photo')}" onerror="this.parentNode.innerHTML='<div class=lb-error><p>Photo missing. Delete and re-upload.</p></div>'" />`;
  }
  lb.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function commentAuthorName() {
  if (!user) return '';
  const n = String(user.fullName || '').trim();
  if (n) return n;
  const e = String(user.email || '').trim();
  return e;
}

function bindGalleryCardActions(root) {
  root.querySelectorAll('[data-open-media]').forEach(el => {
    const open = e => {
      e.preventDefault();
      e.stopPropagation();
      openMediaLightbox(el.getAttribute('data-open-media'), el.getAttribute('data-media-type') === 'video', el.getAttribute('data-title') || '');
    };
    el.addEventListener('click', open);
  });
  root.querySelectorAll('.gal-like').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.preventDefault();
      e.stopPropagation();
      const n = btn.querySelector('.like-n'), was = Number(n?.textContent) || 0, had = btn.classList.contains('liked');
      if (!had) { btn.classList.add('liked'); if (n) n.textContent = was + 1; }
      try {
        const d = await api(`/api/gallery/${encodeURIComponent(btn.dataset.id)}/like`, { method: 'POST', body: JSON.stringify({ visitorKey: visitorKey() }) });
        if (n) n.textContent = d.likes;
      } catch (err) { if (!had) btn.classList.remove('liked'); if (n) n.textContent = was; toast(err.message); }
    });
  });
  root.querySelectorAll('.gal-comment-btn').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.preventDefault();
      e.stopPropagation();
      const id = btn.dataset.id;
      const box = root.querySelector('#gc-' + id) || document.getElementById('gc-' + id);
      if (!box) return;
      box.classList.toggle('hidden');
      if (box.classList.contains('hidden')) return;
      box.innerHTML = '<div class="loading">Loading…</div>';
      try {
        const comments = await api(`/api/gallery/${encodeURIComponent(id)}/comments`);
        const autoName = commentAuthorName();
        const nameField = autoName
          ? `<p class="gc-as">Commenting as <strong>${esc(autoName)}</strong></p>
             <input type="hidden" name="authorName" value="${esc(autoName)}">`
          : `<input name="authorName" placeholder="Your name (optional)" maxlength="60">`;
        box.innerHTML = `
          <div class="gc-list">${comments.length ? comments.map(c => `
            <div class="gc-item"><strong>${esc(c.author_name)}</strong> ${esc(c.body)}
            <div class="meta">${new Date(c.created_at).toLocaleString()}</div></div>`).join('') : '<p class="muted">No comments yet. Be the first.</p>'}
          </div>
          <form class="gc-form" data-id="${esc(id)}">
            ${nameField}
            <input name="body" placeholder="Write a comment…" required maxlength="500" autocomplete="off">
            <button type="submit" class="btn">Post comment</button>
          </form>`;
        box.querySelector('.gc-form')?.addEventListener('submit', async ev => {
          ev.preventDefault();
          const f = ev.target;
          const name = commentAuthorName()
            || (f.authorName && f.authorName.value ? String(f.authorName.value).trim() : '')
            || 'Guest';
          try {
            await api(`/api/gallery/${encodeURIComponent(id)}/comments`, {
              method: 'POST',
              body: JSON.stringify({
                authorName: name,
                body: f.body.value,
                visitorKey: visitorKey()
              })
            });
            f.body.value = '';
            toast('Comment posted');
            // refresh list
            box.classList.add('hidden');
            btn.click();
          } catch (err) { toast(err.message); }
        });
      } catch (err) { box.innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
    });
  });
  root.querySelectorAll('[data-del]').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.preventDefault();
      e.stopPropagation();
      if (!confirm('Delete this gallery item permanently?')) return;
      try {
        await api(`/api/admin/gallery/${encodeURIComponent(btn.dataset.del)}`, { method: 'DELETE' });
        toast('Deleted');
        if (typeof loadDashTab === 'function') loadDashTab('gallery');
        loadGalleryPublic();
      } catch (err) { toast(err.message); }
    });
  });
}

function galleryCardHtml(g, { admin = false } = {}) {
  const isVideo = g.media_type === 'video';
  const src = g.image_url || '';
  const title = g.title || (isVideo ? 'Video' : 'Photo');
  // #t=0.1 helps some browsers show a video frame as thumbnail
  const thumbSrc = isVideo ? (src + (src.includes('#') ? '' : '#t=0.1')) : src;
  return `
    <article class="gallery-card gallery-item" data-id="${esc(g.id)}">
      ${admin ? `<button type="button" class="gal-delete-corner" data-del="${esc(g.id)}" title="Delete">Delete</button>` : ''}
      <button type="button" class="gal-media" data-open-media="${esc(src)}" data-media-type="${isVideo ? 'video' : 'image'}" data-title="${esc(title)}">
        ${isVideo
          ? `<video src="${esc(thumbSrc)}" muted playsinline preload="metadata"></video><span class="gal-play">Play</span>`
          : `<img src="${esc(src)}" alt="${esc(title)}" loading="lazy">`}
      </button>
      <div class="cap">
        <strong>${esc(title)}</strong>
        <p>${esc(g.caption || '')}</p>
        <div class="gal-actions">
          <button type="button" class="gal-btn gal-like" data-id="${esc(g.id)}"><span aria-hidden="true">♥</span> <span class="like-n">${g.likes || 0}</span></button>
          <button type="button" class="gal-btn gal-comment-btn" data-id="${esc(g.id)}">Comment</button>
          <a class="gal-btn" href="${esc(src)}" download target="_blank" rel="noopener">Save</a>
        </div>
        <div class="gal-comments hidden" id="gc-${esc(g.id)}"></div>
      </div>
    </article>`;
}

async function loadGalleryPublic() {
  const grid = $('#galleryGrid');
  if (!grid) return;
  try {
    const rows = await api('/api/gallery');
    if (!rows.length) {
      grid.innerHTML = '<div class="empty-state">Gallery photos and videos coming soon.</div>';
      return;
    }
    grid.innerHTML = rows.map(g => galleryCardHtml(g, { admin: false })).join('');
    bindGalleryCardActions(grid);
  } catch {
    grid.innerHTML = '<div class="empty-state">Gallery unavailable.</div>';
  }
}

async function loadReviewsPublic() {
  const grid = $('#reviewsGrid');
  if (!grid) return;
  try {
    const rows = await api('/api/reviews');
    grid.innerHTML = rows.length
      ? rows.map(r => `<article class="review">${stars(r.rating)}<p>${esc(r.comment || 'Great experience.')}</p><strong>${esc(r.customer_name)}</strong></article>`).join('')
      : '<div class="empty-state">Be the first to leave a review after your visit.</div>';
  } catch {
    grid.innerHTML = '<div class="empty-state">Reviews unavailable.</div>';
  }
}

// ---- Start ----
applyBranding();
bindEvents();
setAppMode('app');
if (doorKey.get()) $$('[data-join]').forEach(x => x.classList.remove('hidden'));
checkAuth()
  .then(loadPublic)
  .then(() => { if (user) openDash(); })
  .then(() => { checkUnread(); setInterval(checkUnread, 10000); })
  .catch(e => { toast(e.message || 'Could not reach the server. Please try again.'); if (user) openDash(); })
  .finally(() => { document.body.classList.remove('booting'); });

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
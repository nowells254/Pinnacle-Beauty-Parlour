'use strict';
// ---------------------------------------------------------------------------
// PAGES: menus and every screen after login
// ---------------------------------------------------------------------------

const NAV = {
  admin: [
    ['Every day', [['overview', 'Home', 'home'], ['bookings', 'Bookings', 'calendar'], ['clients', 'Clients', 'person'], ['messages', 'Messages', 'chat']]],
    ['Your business', [['services', 'Services', 'list'], ['staff', 'Staff', 'people'], ['gallery', 'Gallery', 'image'], ['reviews', 'Reviews', 'star']]],
    ['Set up', [['settings', 'Settings', 'sliders'], ['profile', 'My profile', 'key']]]
  ],
  client: [
    ['', [['home', 'Home', 'home'], ['book', 'Book', 'plus'], ['mybookings', 'Bookings', 'calendar'], ['messages', 'Messages', 'chat']]],
    ['', [['gallery', 'Our work', 'image'], ['review', 'Reviews', 'star'], ['profile', 'Profile', 'person']]]
  ],
  staff: [
    ['', [['home', 'Home', 'home'], ['book', 'Book', 'plus'], ['mybookings', 'Bookings', 'calendar'], ['messages', 'Messages', 'chat'], ['profile', 'Profile', 'person']]]
  ]
};
const BOTTOM = {
  admin: ['overview', 'bookings', 'clients', 'messages', 'more'],
  client: ['home', 'book', 'mybookings', 'messages', 'profile'],
  staff: ['home', 'book', 'mybookings', 'messages', 'profile']
};
const TITLES = {
  bookings: 'Bookings', clients: 'Clients', messages: 'Messages', services: 'Services', staff: 'Staff', gallery: 'Gallery', reviews: 'Reviews',
  settings: 'Settings', profile: 'My profile', book: 'Book a service', mybookings: 'My bookings', review: 'Reviews'
};
let currentTab = '';
let tabRun = 0;
const badge = tab => tab === 'messages' || tab === 'bookings' ? `<b class="badge hidden" data-badge="${tab}"></b>` : '';

function renderDashTabs() {
  const groups = NAV[user.role] || NAV.client;
  $('#dashTabs').innerHTML = groups.map(([title, items]) => `<div class="nav-group">${title ? `<p>${title}</p>` : ''}${items.map(([t, label, icon]) =>
    `<button type="button" class="dash-tab" data-tab="${t}">${ic(icon)}<span>${label}</span>${badge(t)}</button>`).join('')}</div>`).join('');
  const all = groups.flatMap(g => g[1]);
  $('#bottomNav').innerHTML = (BOTTOM[user.role] || BOTTOM.client).map(t => {
    const [, label, icon] = all.find(x => x[0] === t) || [t, 'More', 'more'];
    return `<button type="button" data-tab="${t}">${ic(icon, 23)}<span>${label}</span>${badge(t)}</button>`;
  }).join('');
}
function markTab(tab) {
  const inBar = (BOTTOM[user.role] || BOTTOM.client).includes(tab);
  $$('#dashTabs [data-tab], #bottomNav [data-tab]').forEach(b => {
    const on = b.dataset.tab === tab || (b.dataset.tab === 'more' && !inBar);
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
}
function goTab(tab, push = true) {
  if (tab === 'more') { $('#dashSidebar').classList.toggle('nav-open'); return; }
  $('#dashSidebar').classList.remove('nav-open');
  if (push && tab !== currentTab) history.pushState({ tab }, '');
  loadDashTab(tab);
}

async function loadDashTab(tab) {
  if (tab !== 'messages' || currentTab !== 'messages') stopMsgPoll();
  if (currentTab === 'settings') applyTheme(config); // drop colours that were tried but not saved
  currentTab = tab;
  const run = ++tabRun;
  const host = document.createElement('div');
  const wrap = $('#dashContent');
  const pages = {
    overview: renderOverview, bookings: renderAdminBookings, clients: renderClients, services: renderAdminServices, staff: renderStaff, reviews: renderAdminReviews,
    settings: renderSettings, messages: renderMessages, profile: renderProfile, home: renderClientHome, book: renderBook, mybookings: renderMyBookings,
    review: renderClientReview, gallery: user.role === 'admin' ? renderAdminGallery : renderClientGallery
  };
  markTab(tab);
  host.className = 'page page-' + tab + (['gallery', 'reviews', 'review'].includes(tab) ? ' z-special' : '');
  wrap.classList.toggle('flush', tab === 'messages');
  $('#dashHead').classList.toggle('hidden', ['overview', 'home', 'messages'].includes(tab));
  $('#dashTitle').textContent = TITLES[tab] || '';
  $('#dashTools').innerHTML = '';
  host.innerHTML = '<div class="loading">Loading</div>';
  wrap.replaceChildren(host);
  wrap.scrollTop = 0;
  try { await pages[tab](host); }
  catch (e) { if (run === tabRun) host.innerHTML = `<div class="empty">${esc(e.message)} <button type="button" class="btn btn-soft" data-goto="${esc(tab)}">Try again</button></div>`; }
}

function openDash() {
  if (!user) return openAuth('login');
  $('#dashModal').classList.remove('hidden');
  $('#dashModal').classList.toggle('z-dash', user.role !== 'client');
  document.body.classList.add('dash-open');
  $('#dashSeeSite').classList.toggle('hidden', user.role !== 'admin');
  renderDashTabs();
  setUserAvatarUI();
  const first = user.role === 'admin' ? 'overview' : 'home';
  history.replaceState({ tab: first }, '');
  goTab(first, false);
  checkUnread();
  api('/api/profile').then(p => {
    if (!user) return;
    Object.assign(user, { fullName: p.full_name || user.fullName, avatarUrl: p.avatar_url || '', email: p.email || '', phone: p.phone || '' });
    prefillBooking();
    setUserAvatarUI();
  }).catch(() => {});
}
function closeDash() {
  stopMsgPoll();
  $('#dashModal').classList.add('hidden');
  document.body.classList.remove('dash-open');
}
function setUserAvatarUI() {
  if (!user) return;
  const name = user.fullName || user.phone || user.email || 'Account';
  $('#dashAvatar').innerHTML = avatarHtml(name, user.avatarUrl, 42);
  $('#dashSideName').textContent = name;
  $('#dashSideRole').textContent = { admin: 'Owner', staff: 'Staff', client: 'Client' }[user.role] || '';
}
window.addEventListener('popstate', e => {
  if (!user || $('#dashModal').classList.contains('hidden')) return;
  if (currentTab === 'messages' && renderMessages.isOpen?.() && e.state?.tab === 'messages' && !e.state.peer) return renderMessages.closePeer();
  goTab(e.state?.tab || (user.role === 'admin' ? 'overview' : 'home'), false);
});

// ---- Small shared pieces ----
const STATUS = { Requested: 'To confirm', Confirmed: 'Confirmed', Completed: 'Completed', Cancelled: 'Cancelled' };
const pill = s => `<span class="pill pill-${esc(s)}">${STATUS[s] || esc(s)}</span>`;
const hhmm = t => String(t).slice(0, 5);
const firstName = n => String(n || '').trim().split(/\s+/)[0] || '';
function shortDay(d) {
  const x = new Date(String(d).slice(0, 10) + 'T00:00:00Z');
  return { n: x.getUTCDate(), m: x.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }), w: x.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }) };
}
function addDays(day, n) { const x = new Date(day + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function dayWord(d) {
  const t = todayLocal();
  d = String(d).slice(0, 10);
  if (d === t) return 'Today';
  if (d === addDays(t, 1)) return 'Tomorrow';
  const s = shortDay(d);
  return `${s.w} ${s.n} ${s.m}`;
}
function duration(min) {
  min = Number(min);
  if (min < 60) return `${min} minutes`;
  const h = Math.floor(min / 60), m = min % 60;
  return `${h} hour${h > 1 ? 's' : ''}${m ? ` ${m} min` : ''}`;
}
const priceText = p => Number(p) === 0 ? 'Free' : money(p);
function greeting() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: config.timeZone }).format(new Date()));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}
function moreMenu(name, items) {
  return `<details class="more"><summary aria-label="More for ${esc(name)}">More</summary><div class="more-list">${items.filter(Boolean).join('')}</div></details>`;
}
document.addEventListener('click', e => {
  $$('details.more[open]').forEach(d => { if (!d.contains(e.target) || e.target.closest('.more-list')) d.open = false; });
  const go = e.target.closest('[data-goto]');
  if (go && user) goTab(go.dataset.goto);
});
function openSheet(title, html) {
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = html;
  $('#sheet').classList.remove('hidden');
  return $('#sheetBody');
}
function closeSheet() { $('#sheet').classList.add('hidden'); }
function stars(n) { return `<span class="stars" role="img" aria-label="${n} out of 5 stars">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>`; }

// Changes a booking and tells the owner what happened
async function setBooking(id, status) {
  const out = await api(`/api/admin/bookings/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) });
  toast(out.clientNotified ? `${STATUS[status]}. The client was told in the app.` : `${STATUS[status]}. Use WhatsApp to tell the client.`);
}
function setBookingBadge(rows) {
  const n = rows.filter(b => b.status === 'Requested').length;
  $$('[data-badge=bookings]').forEach(b => { b.textContent = n; b.classList.toggle('hidden', !n); });
}

// ================= OWNER =================
async function renderOverview(host) {
  const [st, all, chats, gal] = await Promise.all([api('/api/admin/stats'), api('/api/admin/bookings'), api('/api/messages/conversations'), api('/api/admin/gallery')]);
  setBookingBadge(all);
  const ask = all.filter(b => b.status === 'Requested').reverse();
  const today = all.filter(b => String(b.appointment_date).slice(0, 10) === st.date && b.status !== 'Cancelled').reverse();
  const next = all.filter(b => b.status === 'Confirmed' && String(b.appointment_date).slice(0, 10) > st.date).reverse().slice(0, 4);
  const unread = chats.filter(c => c.unread);
  const todo = [
    !config.whatsapp && ['Add your WhatsApp number', 'So clients can reach you after booking', 'settings'],
    !gal.length && ['Add photos of your work', 'Clients choose with their eyes', 'gallery'],
    (!user.fullName || user.fullName === 'Salon Owner') && ['Put your own name', 'Clients see it when you reply', 'profile'],
    !st.staff && ['Add your workers', 'Choose the services each one offers', 'staff']
  ].filter(Boolean);
  const s = shortDay(st.date);
  host.innerHTML = `
    <header class="hello"><div><h1>${greeting()}${user.fullName && user.fullName !== 'Salon Owner' ? ', ' + esc(firstName(user.fullName)) : ''}</h1><p>${s.w} ${s.n} ${s.m} ${st.date.slice(0, 4)}</p></div></header>
    <section class="strip" aria-label="In numbers">
      <button type="button" data-goto="bookings"><span>To confirm</span><strong>${st.pending}</strong></button>
      <button type="button" data-goto="bookings"><span>Appointments today</span><strong>${today.length}</strong></button>
      <button type="button" data-goto="messages"><span>New messages</span><strong>${st.unreadMessages}</strong></button>
      <button type="button" data-goto="clients"><span>Clients</span><strong>${st.clients}</strong></button>
    </section>
    <div class="two">
      <section class="card">
        <h2>Today</h2>
        ${today.length ? `<ol class="day-list">${today.map(b => `<li><time>${hhmm(b.appointment_time)}</time><div><strong>${esc(b.customer_name)}</strong><span>${esc(b.service_name)}, ${duration(b.duration)}</span></div>${pill(b.status)}</li>`).join('')}</ol>` : '<p class="quiet">No appointments today.</p>'}
        ${next.length ? `<h3>Coming up</h3><ol class="day-list">${next.map(b => `<li><time>${hhmm(b.appointment_time)}</time><div><strong>${esc(b.customer_name)}</strong><span>${esc(b.service_name)}, ${esc(dayWord(b.appointment_date))}</span></div></li>`).join('')}</ol>` : ''}
        <button type="button" class="btn btn-soft" data-goto="bookings">See all bookings</button>
      </section>
      <div class="stack">
        <section class="card z-special tint">
          <h2>Needs your answer</h2>
          ${ask.length ? ask.slice(0, 4).map(b => `<div class="ask"><div><strong>${esc(b.customer_name)}</strong><span>${esc(b.service_name)}, ${esc(dayWord(b.appointment_date))} at ${hhmm(b.appointment_time)}</span></div>
            <div class="row"><button type="button" class="btn btn-main" data-set="Confirmed" data-id="${esc(b.id)}">Confirm</button><button type="button" class="btn btn-line" data-set="Cancelled" data-id="${esc(b.id)}">Decline</button></div></div>`).join('') + (ask.length > 4 ? `<button type="button" class="btn btn-soft" data-goto="bookings">${ask.length - 4} more to confirm</button>` : '') : '<p class="quiet">Nothing is waiting for you.</p>'}
        </section>
        ${unread.length ? `<section class="card"><h2>New messages</h2>${unread.slice(0, 3).map(c => `<button type="button" class="mini-chat" data-chat="${esc(c.userId)}" data-name="${esc(c.name)}" data-ava="${esc(c.avatarUrl)}">${avatarHtml(c.name, c.avatarUrl, 40)}<span><strong>${esc(c.name)}</strong><span>${esc(c.lastMessage)}</span></span><b class="badge">${c.unread}</b></button>`).join('')}</section>` : ''}
        ${todo.length ? `<section class="card"><h2>Finish setting up</h2>${todo.map(t => `<button type="button" class="todo" data-goto="${t[2]}"><span><strong>${t[0]}</strong><span>${t[1]}</span></span>${ic('back')}</button>`).join('')}</section>` : ''}
      </div>
    </div>`;
  host.addEventListener('click', async e => {
    const b = e.target.closest('[data-set]'), c = e.target.closest('[data-chat]');
    if (c) { replyTarget = { id: c.dataset.chat, name: c.dataset.name, avatarUrl: c.dataset.ava }; return goTab('messages'); }
    if (!b) return;
    if (b.dataset.set === 'Cancelled' && !confirm('Decline this booking?')) return;
    b.disabled = true;
    try { await setBooking(b.dataset.id, b.dataset.set); loadDashTab('overview'); } catch (err) { b.disabled = false; toast(err.message); }
  });
}

let bookingFilter = '';
async function renderAdminBookings(host) {
  const rows = await api('/api/admin/bookings');
  setBookingBadge(rows);
  const t = todayLocal(), d = b => String(b.appointment_date).slice(0, 10), live = b => ['Requested', 'Confirmed'].includes(b.status);
  const sets = {
    ask: ['To confirm', rows.filter(b => b.status === 'Requested').reverse()],
    today: ['Today', rows.filter(b => d(b) === t && b.status !== 'Cancelled').reverse()],
    next: ['Coming up', rows.filter(b => d(b) > t && live(b)).reverse()],
    past: ['Past', rows.filter(b => d(b) < t || !live(b))],
    all: ['All', rows]
  };
  if (!sets[bookingFilter]) bookingFilter = sets.ask[1].length ? 'ask' : sets.today[1].length ? 'today' : 'next';
  $('#dashTools').innerHTML = `<a class="btn btn-line" href="/api/admin/bookings/export" download>Download list</a>`;
  host.innerHTML = `
    <div class="tools"><label class="find">${ic('search', 19)}<input id="bkFind" type="search" placeholder="Search a name, phone or service" aria-label="Search bookings"></label></div>
    <div class="chips" id="bkChips">${Object.entries(sets).map(([k, [label, list]]) => `<button type="button" data-f="${k}">${label} <b>${list.length}</b></button>`).join('')}</div>
    <div id="bkList" class="card rows"></div>`;
  const draw = () => {
    const q = $('#bkFind').value.trim().toLowerCase();
    const list = (q ? rows : sets[bookingFilter][1]).filter(b => !q || `${b.customer_name} ${b.phone} ${b.service_name} ${b.id}`.toLowerCase().includes(q));
    $$('#bkChips button').forEach(b => b.setAttribute('aria-pressed', !q && b.dataset.f === bookingFilter));
    $('#bkList').innerHTML = list.length ? list.map(b => {
      const s = shortDay(b.appointment_date);
      const main = b.status === 'Requested' ? ['Confirmed', 'Confirm'] : b.status === 'Confirmed' ? ['Completed', 'Complete'] : null;
      return `<article class="bk">
        <div class="date"><span>${s.m}</span><strong>${s.n}</strong></div>
        <div class="bk-main"><strong>${esc(b.customer_name)}</strong><span>${esc(b.service_name)}, ${priceText(b.price)}</span><span>${esc(dayWord(b.appointment_date))} at ${hhmm(b.appointment_time)}, ${esc(b.phone)}</span>${b.notes ? `<em>${esc(b.notes)}</em>` : ''}</div>
        ${pill(b.status)}
        <div class="bk-act">${main ? `<button type="button" class="btn btn-main" data-set="${main[0]}" data-id="${esc(b.id)}">${main[1]}</button>` : ''}
        ${moreMenu(b.customer_name, [
          `<a href="${esc(b.client_whatsapp)}" target="_blank" rel="noopener">WhatsApp</a>`,
          `<a href="tel:${esc(b.phone)}">Call</a>`,
          b.user_id && `<button type="button" data-chat="${esc(b.user_id)}" data-name="${esc(b.customer_name)}">Chat in the app</button>`,
          live(b) && `<button type="button" data-set="Cancelled" data-id="${esc(b.id)}">Cancel booking</button>`,
          `<button type="button" class="bad" data-del="${esc(b.id)}">Delete for ever</button>`
        ])}</div>
      </article>`;
    }).join('') : `<div class="empty">${q ? 'Nothing matches that search.' : 'No bookings here.'}</div>`;
  };
  draw();
  $('#bkFind').addEventListener('input', draw);
  $('#bkChips').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (b) { bookingFilter = b.dataset.f; $('#bkFind').value = ''; draw(); } });
  $('#bkList').addEventListener('click', async e => {
    const set = e.target.closest('[data-set]'), del = e.target.closest('[data-del]'), chat = e.target.closest('[data-chat]');
    if (chat) { replyTarget = { id: chat.dataset.chat, name: chat.dataset.name }; return goTab('messages'); }
    if (set?.dataset.set === 'Cancelled' && !confirm('Cancel this booking?')) return;
    if (del && !confirm('Delete this booking for ever? This cannot be undone.')) return;
    if (!set && !del) return;
    (set || del).disabled = true;
    try {
      if (set) await setBooking(set.dataset.id, set.dataset.set);
      else { await api(`/api/admin/bookings/${encodeURIComponent(del.dataset.del)}`, { method: 'DELETE' }); toast('Booking deleted'); }
      loadDashTab('bookings');
    } catch (err) { (set || del).disabled = false; toast(err.message); }
  });
}

async function renderClients(host) {
  const rows = await api('/api/admin/clients');
  host.innerHTML = `
    <div class="tools"><label class="find">${ic('search', 19)}<input id="clFind" type="search" placeholder="Search a name or phone" aria-label="Search clients"></label></div>
    <div id="resetCodeBox" class="code-box hidden"></div>
    <div id="clList" class="card rows"></div>`;
  const draw = () => {
    const q = $('#clFind').value.trim().toLowerCase();
    const list = rows.filter(c => !q || `${c.full_name} ${c.phone} ${c.email || ''}`.toLowerCase().includes(q));
    $('#clList').innerHTML = list.length ? list.map(c => `<article class="cl">
      ${avatarHtml(c.full_name || c.phone, c.avatar_url, 46)}
      <div class="bk-main"><strong>${esc(c.full_name || 'No name')}</strong><span>${esc(c.phone || c.email || '')}</span></div>
      <div class="cl-num"><strong>${c.visits}</strong><span>visit${c.visits === 1 ? '' : 's'}</span></div>
      <div class="cl-num wide"><strong>${money(c.spent)}</strong><span>${c.last_visit ? 'last on ' + esc(shortDay(c.last_visit).n + ' ' + shortDay(c.last_visit).m) : 'no visit yet'}</span></div>
      <div class="bk-act"><button type="button" class="btn btn-soft" data-chat="${esc(c.id)}" data-name="${esc(c.full_name || c.phone)}" data-ava="${esc(c.avatar_url || '')}">Chat</button>
      ${moreMenu(c.full_name, [c.whatsapp && `<a href="${esc(c.whatsapp)}" target="_blank" rel="noopener">WhatsApp</a>`, c.phone && `<a href="tel:${esc(c.phone)}">Call</a>`, `<button type="button" data-reset-code="${esc(c.id)}" data-name="${esc(c.full_name || c.phone || c.email)}">Reset password</button>`])}</div>
    </article>`).join('') : `<div class="empty">${rows.length ? 'Nobody matches that search.' : 'No clients yet. Share your app link with them.'}</div>`;
    bindResetCodeButtons(host);
  };
  draw();
  $('#clFind').addEventListener('input', draw);
  $('#clList').addEventListener('click', e => {
    const c = e.target.closest('[data-chat]');
    if (c) { replyTarget = { id: c.dataset.chat, name: c.dataset.name, avatarUrl: c.dataset.ava }; goTab('messages'); }
  });
}

// Owner gives a one-time code to someone who forgot their password
function bindResetCodeButtons(host) {
  host.querySelectorAll('[data-reset-code]').forEach(btn => btn.addEventListener('click', async () => {
    if (!confirm(`Create a password reset code for ${btn.dataset.name}?\n\nFirst make sure it is really them, for example by calling their phone number.`)) return;
    try {
      const d = await api(`/api/admin/users/${encodeURIComponent(btn.dataset.resetCode)}/reset-code`, { method: 'POST' });
      const box = host.querySelector('#resetCodeBox');
      box.innerHTML = `<strong>Reset code for ${esc(d.name || d.email || d.phone)}: <span class="reset-code">${esc(d.code)}</span></strong>
        <p>Give this code only to them. It works once, for ${d.hours} hours. They open Forgot password and type it in the Recovery code box.</p>`;
      box.classList.remove('hidden');
      box.scrollIntoView({ block: 'center' });
    } catch (e) { toast(e.message); }
  }));
}

let serviceCat = '';
async function renderAdminServices(host) {
  const rows = await api('/api/admin/services');
  const cats = [...new Set(rows.map(s => s.category || 'Other'))].sort();
  if (!cats.includes(serviceCat)) serviceCat = '';
  $('#dashTools').innerHTML = '<button type="button" class="btn btn-main" id="addSvc">Add a service</button>';
  host.innerHTML = `
    <div class="tools"><label class="find">${ic('search', 19)}<input id="svFind" type="search" placeholder="Search services" aria-label="Search services"></label></div>
    <div class="chips" id="svChips"><button type="button" data-c="">All <b>${rows.length}</b></button>${cats.map(c => `<button type="button" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <div id="svList"></div>`;
  const draw = () => {
    const q = $('#svFind').value.trim().toLowerCase();
    $$('#svChips button').forEach(b => b.setAttribute('aria-pressed', b.dataset.c === serviceCat));
    const list = rows.filter(s => (!serviceCat || s.category === serviceCat) && (!q || `${s.name} ${s.category}`.toLowerCase().includes(q)));
    $('#svList').innerHTML = cats.filter(c => list.some(s => s.category === c)).map(c => `<section class="card rows sv-group"><h2>${ic(categoryIcon(c))}${esc(c)}</h2>${list.filter(s => s.category === c).map(s => `
      <article class="sv ${s.active ? '' : 'off'}"><div class="bk-main"><strong>${esc(s.name)}</strong><span>${duration(s.duration)}${s.active ? '' : ', hidden from clients'}</span></div><strong class="price">${priceText(s.price)}</strong>
      <button type="button" class="btn btn-soft" data-edit="${esc(s.id)}">Edit</button></article>`).join('')}</section>`).join('') || '<div class="empty">Nothing matches that search.</div>';
  };
  draw();
  $('#svFind').addEventListener('input', draw);
  $('#svChips').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) { serviceCat = b.dataset.c; draw(); } });
  const edit = s => {
    const box = openSheet(s ? 'Edit service' : 'Add a service', `<form class="form" id="svForm">
      <label>Name<input name="name" required minlength="2" maxlength="100" value="${esc(s?.name || '')}"></label>
      <label>Group<input name="category" required maxlength="60" list="svCats" value="${esc(s?.category || serviceCat)}"><datalist id="svCats">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist></label>
      <div class="pair"><label>Price (${esc(config.currency)})<input name="price" type="number" inputmode="numeric" min="0" step="1" required value="${s?.price ?? ''}"></label>
      <label>Minutes it takes<input name="duration" type="number" inputmode="numeric" min="5" max="600" required value="${s?.duration ?? 30}"></label></div>
      <label>Short description<textarea name="description" rows="2" maxlength="300">${esc(s?.description || '')}</textarea></label>
      ${s ? `<label class="tickbox"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> Clients can see and book it</label>` : ''}
      <button type="submit" class="btn btn-main big">Save</button></form>`);
    box.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target, body = { name: f.name.value.trim(), category: f.category.value.trim(), price: Number(f.price.value), duration: Number(f.duration.value), description: f.description.value.trim() };
      if (s) body.active = f.active.checked;
      try {
        await api('/api/admin/services' + (s ? '/' + encodeURIComponent(s.id) : ''), { method: s ? 'PATCH' : 'POST', body: JSON.stringify(body) });
        closeSheet();
        toast('Service saved');
        services = await api('/api/services');
        renderServices();
        loadDashTab('services');
      } catch (err) { toast(err.message); }
    });
  };
  $('#addSvc').addEventListener('click', () => edit(null));
  $('#svList').addEventListener('click', e => { const b = e.target.closest('[data-edit]'); if (b) edit(rows.find(s => s.id === b.dataset.edit)); });
}

async function renderStaff(host) {
  const data = await api('/api/admin/staff');
  const { people = [], categories = [], services: svc = [] } = data;
  $('#dashTools').innerHTML = '<button type="button" class="btn btn-main" id="addStaff">Add a worker</button>';
  host.innerHTML = `<div id="resetCodeBox" class="code-box hidden"></div>
    <div class="card rows">${people.map(p => {
      const names = String(p.staff_services || '').split(',').filter(Boolean).map(id => svc.find(x => x.id === id)?.name).filter(Boolean);
      const does = [...String(p.staff_categories || '').split(',').filter(Boolean), ...names];
      return `<article class="cl">${avatarHtml(p.full_name || p.phone || p.email, '', 46)}<div class="bk-main"><strong>${esc(p.full_name || 'No name')}</strong><span>${esc(p.phone || p.email || '')}</span><span>${p.role === 'admin' ? 'Owner access, sees everything' : does.length ? esc(does.join(', ')) : 'No services chosen yet'}</span></div>
      <div class="bk-act">${p.id === user.id ? '<span class="quiet">You</span>' : `<button type="button" class="btn btn-soft" data-edit="${esc(p.id)}">Edit</button>${moreMenu(p.full_name, [`<button type="button" data-reset-code="${esc(p.id)}" data-name="${esc(p.full_name || p.phone || p.email)}">Reset password</button>`, `<button type="button" class="bad" data-demote="${esc(p.id)}">Remove from staff</button>`])}`}</div></article>`;
    }).join('')}</div>
    <p class="quiet">A worker must first create an account in the app. Then add them here with their phone number.</p>`;
  const edit = p => {
    const c0 = String(p?.staff_categories || '').split(','), s0 = String(p?.staff_services || '').split(',');
    const box = openSheet(p ? 'Edit worker' : 'Add a worker', `<form class="form">
      <label>Phone number or email they signed up with<input name="who" required value="${esc(p?.phone || p?.email || '')}" ${p ? 'readonly' : ''} placeholder="07XX XXX XXX"></label>
      <label>What can they open?<select name="role"><option value="staff">Worker</option><option value="admin" ${p?.role === 'admin' ? 'selected' : ''}>Owner access, sees and changes everything</option></select></label>
      <fieldset><legend>Service groups they offer</legend><div class="checks">${categories.map(c => `<label><input type="checkbox" name="cat" value="${esc(c)}" ${c0.includes(c) ? 'checked' : ''}><span>${esc(c)}</span></label>`).join('')}</div></fieldset>
      <details class="fold" ${s0.some(Boolean) ? 'open' : ''}><summary>Or choose single services</summary>${categories.map(c => `<p>${esc(c)}</p><div class="checks">${svc.filter(x => x.category === c).map(x => `<label><input type="checkbox" name="svc" value="${esc(x.id)}" ${s0.includes(x.id) ? 'checked' : ''}><span>${esc(x.name)}</span></label>`).join('')}</div>`).join('')}</details>
      <button type="submit" class="btn btn-main big">Save</button></form>`);
    box.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target, on = n => [...f.querySelectorAll(`[name=${n}]:checked`)].map(x => x.value);
      if (f.role.value === 'admin' && p?.role !== 'admin' && !confirm('Owner access lets this person see all clients and change everything. Continue?')) return;
      try {
        await api('/api/admin/staff/assign', { method: 'POST', body: JSON.stringify({ email: f.who.value, role: f.role.value, categories: on('cat'), services: on('svc') }) });
        closeSheet(); toast('Worker saved'); loadDashTab('staff');
      } catch (err) { toast(err.message); }
    });
  };
  $('#addStaff').addEventListener('click', () => edit(null));
  bindResetCodeButtons(host);
  host.addEventListener('click', async e => {
    const ed = e.target.closest('[data-edit]'), de = e.target.closest('[data-demote]');
    if (ed) edit(people.find(p => p.id === ed.dataset.edit));
    if (de && confirm('Remove this person from staff? They become a client again.')) {
      try { await api('/api/admin/staff/demote', { method: 'POST', body: JSON.stringify({ userId: de.dataset.demote }) }); toast('Removed from staff'); loadDashTab('staff'); } catch (err) { toast(err.message); }
    }
  });
}

async function renderAdminGallery(host) {
  const rows = await api('/api/admin/gallery');
  $('#dashTools').innerHTML = '<button type="button" class="btn btn-main" id="addGal">Add a photo or video</button>';
  host.innerHTML = `<div class="gallery-grid">${rows.length ? rows.map(g => galleryCardHtml(g, { admin: true })).join('') : '<div class="empty">No photos yet. Good photos of your work bring clients back.</div>'}</div>`;
  bindGalleryCardActions(host);
  $('#addGal').addEventListener('click', () => {
    const box = openSheet('Add a photo or video', `<form class="form"><label>Photo or video, up to 25 MB<input type="file" name="media" accept="image/*,video/*" required></label>
      <label>Name of the style<input name="title" maxlength="100"></label><label>Short note<input name="caption" maxlength="300"></label><button type="submit" class="btn btn-main big">Add it</button></form>`);
    box.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target, b = f.querySelector('[type=submit]');
      b.disabled = true; b.textContent = 'Sending';
      try {
        await uploadFormFile('/api/admin/gallery/upload', f.media.files[0], { title: f.title.value, caption: f.caption.value });
        closeSheet(); toast('Added to your gallery'); loadDashTab('gallery'); loadGalleryPublic();
      } catch (err) { b.disabled = false; b.textContent = 'Add it'; toast(err.message); }
    });
  });
}

async function renderAdminReviews(host) {
  const rows = await api('/api/admin/reviews');
  const wait = rows.filter(r => !r.approved), live = rows.filter(r => r.approved);
  const card = r => `<article class="review">${stars(r.rating)}<p>${esc(r.comment || 'No comment written.')}</p><div class="row"><strong>${esc(r.customer_name)}</strong><button type="button" class="btn ${r.approved ? 'btn-line' : 'btn-main'}" data-review="${esc(r.id)}" data-to="${r.approved ? 'false' : 'true'}">${r.approved ? 'Hide' : 'Show to clients'}</button></div></article>`;
  host.innerHTML = rows.length ? `${wait.length ? `<h2>Waiting for you</h2><div class="reviews-grid">${wait.map(card).join('')}</div>` : ''}${live.length ? `<h2>Clients can see these</h2><div class="reviews-grid">${live.map(card).join('')}</div>` : ''}` : '<div class="empty">No reviews yet. Clients can review after you mark their visit Complete.</div>';
  host.addEventListener('click', async e => {
    const b = e.target.closest('[data-review]');
    if (!b) return;
    try { await api(`/api/admin/reviews/${encodeURIComponent(b.dataset.review)}`, { method: 'PATCH', body: JSON.stringify({ approved: b.dataset.to === 'true' }) }); loadDashTab('reviews'); loadReviewsPublic(); } catch (err) { toast(err.message); }
  });
}

async function renderSettings(host) {
  const s = await api('/api/admin/settings');
  const draft = { name: s.salon_name, businessType: s.business_type, tagline: s.tagline, themeClient: s.theme_client || 'emerald', themeDash: s.theme_dash || 'navy', themeSpecial: s.theme_special || 'plum', logoUrl: config.logoUrl };
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], closed = String(s.closed_days || '').split(',');
  const zone = (key, title, note) => `<div class="zone"><div><strong>${title}</strong><span>${note}</span></div><div class="swatches" data-zone="${key}">${Object.entries(PALETTES).map(([k, p]) => `<button type="button" data-v="${k}" aria-label="${p.label}" title="${p.label}" style="--c:${p.p};--d:${p.gold}"></button>`).join('')}<label class="own" title="My own colour"><input type="color" aria-label="My own colour for ${title.toLowerCase()}"><span>Own</span></label></div></div>`;
  host.innerHTML = `
    <form id="settingsForm" class="settings">
      <div class="stack">
        <section class="card form"><h2>Your business</h2>
          <label>Business name<input name="salon_name" required minlength="2" maxlength="60" value="${esc(s.salon_name || '')}"></label>
          <div><span class="lab">Type of business</span><div class="chips" id="kinds">${Object.entries(KINDS).map(([k, v]) => `<button type="button" data-k="${k}">${v.label === 'Services' ? 'Other' : v.label}</button>`).join('')}</div></div>
          <label>Type, in your own words<input name="business_type" maxlength="40" value="${esc(s.business_type || '')}"></label>
          <label>Short line under the name<input name="tagline" maxlength="90" value="${esc(s.tagline || '')}"></label>
          <label>WhatsApp number, starting with 254<input name="whatsapp" inputmode="tel" value="${esc(s.whatsapp || '')}" placeholder="2547XXXXXXXX"></label>
        </section>
        <section class="card form"><h2>Colours</h2>
          ${zone('themeClient', 'Opening and client pages', 'What every client sees')}${zone('themeDash', 'Your dashboard', 'What you and your workers see')}${zone('themeSpecial', 'Special places', 'Gallery, reviews and things waiting for you')}
        </section>
        <section class="card form"><h2>Opening hours</h2>
          <div class="pair"><label>Open at<input name="opening_time" type="time" required value="${esc(s.opening_time || '09:00')}"></label><label>Close at<input name="closing_time" type="time" required value="${esc(s.closing_time || '18:00')}"></label></div>
          <label>Offer a new time every<select name="slot_interval">${[...new Set([15, 30, 45, 60, Number(s.slot_interval) || 30])].sort((a, b) => a - b).map(n => `<option value="${n}" ${Number(s.slot_interval) === n ? 'selected' : ''}>${n} minutes</option>`).join('')}</select></label>
          <fieldset><legend>Days you are closed</legend><div class="checks">${days.map((d, i) => `<label><input type="checkbox" name="closed" value="${i}" ${closed.includes(String(i)) ? 'checked' : ''}><span>${d}</span></label>`).join('')}</div></fieldset>
        </section>
      </div>
      <aside class="card look"><h2>Your logo</h2><div id="lookBig"></div>
        <p class="quiet">Your business name is inside the logo and changes as you type.</p>
        <label class="btn btn-soft filebtn">Use my own logo picture<input type="file" id="logoFile" accept="image/*"></label>
        <button type="button" class="btn btn-line hidden" id="logoOff">Go back to the drawn logo</button>
        <button type="submit" class="btn btn-main big">Save changes</button>
      </aside>
    </form>`;
  const f = $('#settingsForm');
  let logoFile = null, dropLogo = false;
  const draw = () => {
    const pal = paletteOf(draft.themeClient, 'emerald');
    $('#lookBig').setAttribute('style', themeVars(pal));
    $('#lookBig').innerHTML = `<div class="phone"><div class="phone-top">${logoHtml(150, false, draft)}<span>${esc(draft.tagline || '')}</span></div><div class="phone-low"><b>Log in</b><i>Create account</i></div></div>`;
    $$('#kinds button').forEach(b => b.setAttribute('aria-pressed', b.dataset.k === kindOf(draft.businessType)));
    host.querySelectorAll('.swatches').forEach(z => {
      const v = draft[z.dataset.zone];
      z.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === v));
      const own = z.querySelector('.own');
      own.classList.toggle('on', !PALETTES[v]);
      if (!PALETTES[v]) { own.querySelector('input').value = v; own.style.setProperty('--c', paletteOf(v).p); }
    });
    applyTheme(draft);
    $('#logoOff').classList.toggle('hidden', !draft.logoUrl);
  };
  draw();
  f.addEventListener('input', e => {
    if (e.target.name === 'salon_name') draft.name = e.target.value;
    if (e.target.name === 'business_type') draft.businessType = e.target.value;
    if (e.target.name === 'tagline') draft.tagline = e.target.value;
    if (e.target.type === 'color') draft[e.target.closest('.swatches').dataset.zone] = e.target.value;
    draw();
  });
  f.addEventListener('click', e => {
    const k = e.target.closest('[data-k]'), sw = e.target.closest('[data-v]');
    if (k) {
      const v = KINDS[k.dataset.k];
      if (!draft.tagline || Object.values(KINDS).some(x => x.tagline === draft.tagline)) f.tagline.value = draft.tagline = v.tagline;
      f.business_type.value = draft.businessType = v.label;
      draw();
    }
    if (sw) { draft[sw.parentNode.dataset.zone] = sw.dataset.v; draw(); }
  });
  $('#logoFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try { logoFile = await toPng(URL.createObjectURL(file), 512); dropLogo = false; draft.logoUrl = URL.createObjectURL(logoFile); draw(); } catch (err) { toast(err.message); }
  });
  $('#logoOff').addEventListener('click', () => { logoFile = null; dropLogo = true; draft.logoUrl = ''; draw(); });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const b = f.querySelector('[type=submit]');
    b.disabled = true; b.textContent = 'Saving';
    try {
      const body = { theme_client: draft.themeClient, theme_dash: draft.themeDash, theme_special: draft.themeSpecial, closed_days: [...f.querySelectorAll('[name=closed]:checked')].map(x => x.value).join(',') };
      ['salon_name', 'business_type', 'tagline', 'whatsapp', 'opening_time', 'closing_time', 'slot_interval'].forEach(k => { body[k] = f[k].value.trim(); });
      await api('/api/admin/settings', { method: 'PATCH', body: JSON.stringify(body) });
      if (logoFile) await uploadFormFile('/api/admin/brand/logo', logoFile);
      else if (dropLogo) await api('/api/admin/brand/logo', { method: 'DELETE' });
      config = { ...config, ...(await api('/api/config')) };
      applyBranding();
      await saveAppIcons();
      toast('Saved. The whole app has changed.');
      loadDashTab('settings');
    } catch (err) { b.disabled = false; b.textContent = 'Save changes'; toast(err.message); }
  });
}
// ================= CLIENT =================
async function renderClientHome(host) {
  const [mine, reviewable] = await Promise.all([api('/api/my/bookings'), api('/api/my/reviewable')]);
  const t = todayLocal();
  const next = mine.filter(b => ['Requested', 'Confirmed'].includes(b.status) && String(b.appointment_date).slice(0, 10) >= t).pop();
  const cats = [...new Set(services.map(s => s.category || 'Other'))];
  const wa = String(config.whatsapp || '').replace(/\D/g, '');
  const closed = String(config.closedDays || '').split(',').includes(String(new Date(t + 'T00:00:00Z').getUTCDay()));
  host.innerHTML = `
    <header class="hello client"><span>${logoHtml(74, false)}</span><div><h1>${greeting()}${user.fullName ? ', ' + esc(firstName(user.fullName)) : ''}</h1><p>${esc(config.name)}</p></div></header>
    <section class="hero-card">${next ? `<div class="row"><span>Your next ${KINDS[kindOf(config.businessType)].visit}</span><b>${next.status === 'Confirmed' ? 'Confirmed' : 'Waiting for our answer'}</b></div><h2>${esc(next.service_name)}</h2><p>${esc(dayWord(next.appointment_date))} at ${hhmm(next.appointment_time)}</p>
      <div class="row"><button type="button" class="btn btn-white" data-goto="book">Book another</button><button type="button" class="btn btn-ghost" data-goto="mybookings">See details</button></div>`
      : `<h2>${esc(config.tagline || KINDS[kindOf(config.businessType)].tagline)}</h2><p>Choose a service and a time that suits you.</p><div class="row"><button type="button" class="btn btn-white" data-goto="book">Book a service</button></div>`}</section>
    <section><h2>What would you like?</h2><div class="cats">${cats.slice(0, 8).map(c => `<button type="button" data-cat="${esc(c)}"><span>${ic(categoryIcon(c), 27)}</span>${esc(c)}</button>`).join('')}</div>${cats.length > 8 ? '<button type="button" class="btn btn-soft" data-goto="book">See all services</button>' : ''}</section>
    ${reviewable.length ? `<section class="card z-special tint rate"><div><h2>How was your ${esc(reviewable[0].service_name.toLowerCase())}?</h2><p>Your review helps other people choose.</p></div><button type="button" class="btn btn-main" data-goto="review">Leave a review</button></section>` : ''}
    <section class="z-special hidden" id="homeWork"><h2>Our work</h2><div class="work"></div></section>
    <section class="card info"><h2>Visit us</h2><p>${ic('clock')}<span>${closed ? 'Closed today' : 'Open today'}${closed ? '' : `, ${esc(config.openingTime)} to ${esc(config.closingTime)}`}</span></p>
      <div class="row"><button type="button" class="btn btn-soft" data-goto="messages">Chat with us</button>${wa ? `<a class="btn btn-line" href="tel:+${wa}">Call us</a>` : ''}</div></section>`;
  host.querySelector('.cats').addEventListener('click', e => { const b = e.target.closest('[data-cat]'); if (b) { bookCat = b.dataset.cat; goTab('book'); } });
  api('/api/gallery').then(g => {
    const pics = g.filter(x => x.media_type !== 'video').slice(0, 6), box = $('#homeWork');
    if (!pics.length || !box) return;
    box.classList.remove('hidden');
    box.querySelector('.work').innerHTML = pics.map(x => `<button type="button" data-goto="gallery"><img loading="lazy" src="${esc(x.image_url)}" alt="${esc(x.title || 'Our work')}"></button>`).join('');
  }).catch(() => {});
}

let bookCat = '';
async function renderBook(host) {
  const cats = [...new Set(services.map(s => s.category || 'Other'))];
  if (!cats.includes(bookCat)) bookCat = cats[0] || '';
  host.innerHTML = `
    <div class="tools"><label class="find">${ic('search', 19)}<input id="boFind" type="search" placeholder="Search ${services.length} services" aria-label="Search services"></label></div>
    <div class="chips scroll" id="boChips">${cats.map(c => `<button type="button" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <div id="boList" class="pick-list"></div>`;
  const draw = () => {
    const q = $('#boFind').value.trim().toLowerCase();
    $$('#boChips button').forEach(b => b.setAttribute('aria-pressed', !q && b.dataset.c === bookCat));
    const list = services.filter(s => q ? `${s.name} ${s.category} ${s.description}`.toLowerCase().includes(q) : (s.category || 'Other') === bookCat);
    $('#boList').innerHTML = list.map(s => `<button type="button" class="pick" data-s="${esc(s.id)}"><span class="pick-ic">${ic(categoryIcon(s.category), 25)}</span><span class="bk-main"><strong>${esc(s.name)}</strong><span>${esc(s.description || '')}</span><span>About ${duration(s.duration)}</span></span><strong class="price">${priceText(s.price)}</strong></button>`).join('') || '<div class="empty">Nothing matches that search.</div>';
  };
  draw();
  $('#boChips').querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  $('#boFind').addEventListener('input', draw);
  $('#boChips').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) { bookCat = b.dataset.c; $('#boFind').value = ''; draw(); } });
  $('#boList').addEventListener('click', e => { const b = e.target.closest('[data-s]'); if (b) bookSheet(services.find(s => s.id === b.dataset.s)); });
}
function bookSheet(s) {
  const t = todayLocal(), closed = String(config.closedDays || '').split(',').filter(Boolean).map(Number);
  const open = Array.from({ length: 21 }, (_, i) => addDays(t, i)).filter(d => !closed.includes(new Date(d + 'T00:00:00Z').getUTCDay()));
  let day = '', time = '', run = 0;
  const box = openSheet('Choose a time', `<form class="form book-form"><div class="chosen"><strong>${esc(s.name)}</strong><span>${priceText(s.price)}, about ${duration(s.duration)}</span></div>
    <div><span class="lab">Day</span><div class="days">${open.map(d => { const x = shortDay(d); return `<button type="button" data-d="${d}"><span>${d === t ? 'Today' : x.w.slice(0, 3)}</span><strong>${x.n}</strong><span>${x.m}</span></button>`; }).join('')}</div></div>
    <div><span class="lab">Time</span><div class="times" id="boTimes" aria-live="polite"></div></div>
    <div class="pair"><label>Your name<input name="who" required minlength="2" maxlength="100" value="${esc(user.fullName || '')}"></label><label>Phone number<input name="tel" type="tel" required value="${esc(user.phone || '')}"></label></div>
    <label>Notes, if any<textarea name="notes" rows="2" maxlength="500" placeholder="${esc(KINDS[kindOf(config.businessType)].notes)}"></textarea></label>
    <div class="feedback" id="boFb" aria-live="polite"></div><button type="submit" class="btn btn-main big">Book</button><p class="quiet">Pay when you come. We will confirm your booking.</p></form>`);
  const f = box.querySelector('form'), go = f.querySelector('[type=submit]');
  const label = () => { go.textContent = day && time ? `Book ${dayWord(day)} at ${time}` : 'Choose a time first'; };
  const pickDay = async d => {
    day = d; time = ''; label();
    const mine = ++run;
    box.querySelectorAll('[data-d]').forEach(b => b.setAttribute('aria-pressed', b.dataset.d === d));
    $('#boTimes').innerHTML = '<span class="quiet">Looking for free times</span>';
    try {
      const r = await api(`/api/availability?date=${d}&service=${encodeURIComponent(s.id)}`);
      if (mine !== run || !$('#boTimes')) return;
      $('#boTimes').innerHTML = r.slots?.length ? r.slots.map(x => `<button type="button" data-t="${x}">${x}</button>`).join('') : `<span class="quiet">${r.closed ? 'We are closed that day.' : 'No free time that day. Try another day.'}</span>`;
    } catch (e) { $('#boTimes').textContent = e.message; }
  };
  f.addEventListener('click', e => {
    const d = e.target.closest('[data-d]'), x = e.target.closest('[data-t]');
    if (d) pickDay(d.dataset.d);
    if (x) { time = x.dataset.t; box.querySelectorAll('[data-t]').forEach(b => b.setAttribute('aria-pressed', b === x)); feedback($('#boFb'), ''); label(); }
  });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    if (!day || !time) return feedback($('#boFb'), 'Choose a day and a time.', true);
    go.disabled = true;
    try {
      const d = await api('/api/bookings', { method: 'POST', body: JSON.stringify({ name: f.who.value.trim(), phone: f.tel.value.trim(), service: s.id, date: day, time, notes: f.notes.value.trim() }) });
      closeSheet(); goTab('mybookings'); showSuccess(d, `${s.name}, ${dayWord(day)} at ${time}.`);
    } catch (err) { feedback($('#boFb'), err.message, true); if (/time/i.test(err.message)) pickDay(day); }
    finally { go.disabled = false; }
  });
  label();
  if (open[0]) pickDay(open[0]);
}

async function renderMyBookings(host) {
  const rows = await api('/api/my/bookings');
  const t = todayLocal(), isNext = b => ['Requested', 'Confirmed'].includes(b.status) && String(b.appointment_date).slice(0, 10) >= t;
  const next = rows.filter(isNext).reverse(), past = rows.filter(b => !isNext(b));
  const card = b => { const s = shortDay(b.appointment_date); return `<article class="mine-card ${isNext(b) ? '' : 'past'}"><div class="date"><span>${s.m}</span><strong>${s.n}</strong></div><div class="bk-main"><strong>${esc(b.service_name)}</strong><span>${esc(dayWord(b.appointment_date))} at ${hhmm(b.appointment_time)}</span><span>${priceText(b.price)}</span>${pill(b.status).replace('To confirm', 'Waiting for our answer')}</div>${isNext(b) ? `<button type="button" class="btn btn-line" data-cancel="${esc(b.id)}">Cancel</button>` : ''}</article>`; };
  host.innerHTML = rows.length ? `${next.length ? `<h2>Coming up</h2>${next.map(card).join('')}` : ''}${past.length ? `<h2>Past</h2>${past.map(card).join('')}` : ''}<button type="button" class="btn btn-main big" data-goto="book">Book a service</button>`
    : '<div class="empty">You have no bookings yet.<button type="button" class="btn btn-main" data-goto="book">Book a service</button></div>';
  host.addEventListener('click', async e => {
    const b = e.target.closest('[data-cancel]');
    if (!b || !confirm('Cancel this booking?')) return;
    try { await api(`/api/my/bookings/${encodeURIComponent(b.dataset.cancel)}/cancel`, { method: 'PATCH' }); toast('Booking cancelled'); loadDashTab('mybookings'); } catch (err) { toast(err.message); }
  });
}

async function renderClientGallery(host) {
  const rows = await api('/api/gallery');
  $('#dashTitle').textContent = 'Our work';
  host.innerHTML = `<div class="gallery-grid">${rows.map(g => galleryCardHtml(g)).join('') || '<div class="empty">Photos of our work are coming soon.</div>'}</div>`;
  bindGalleryCardActions(host);
}

async function renderClientReview(host) {
  const [visits, live] = await Promise.all([api('/api/my/reviewable'), api('/api/reviews')]);
  host.innerHTML = `${visits.length ? `<form id="reviewForm" class="card form"><h2>How was your visit?</h2>
      <label>Which visit?<select name="bookingId">${visits.map(v => `<option value="${esc(v.id)}">${esc(v.service_name)}, ${esc(niceDate(v.appointment_date))}</option>`).join('')}</select></label>
      <fieldset class="rating"><legend>Your stars</legend><div>${[5, 4, 3, 2, 1].map(n => `<input type="radio" name="rating" id="st${n}" value="${n}" required><label for="st${n}"><span class="sr">${n} star${n > 1 ? 's' : ''}</span>★</label>`).join('')}</div></fieldset>
      <label>What would you tell others?<textarea name="comment" rows="3" maxlength="500"></textarea></label>
      <button type="submit" class="btn btn-main big">Send review</button></form>` : ''}
    ${live.length ? `<h2>What clients say</h2><div class="reviews-grid">${live.map(r => `<article class="review">${stars(r.rating)}<p>${esc(r.comment || 'Great experience.')}</p><strong>${esc(r.customer_name)}</strong></article>`).join('')}</div>` : visits.length ? '' : '<div class="empty">No reviews yet. You can leave one after your visit.</div>'}`;
  $('#reviewForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    const d = new FormData(e.target);
    try { const r = await api('/api/reviews', { method: 'POST', body: JSON.stringify({ bookingId: d.get('bookingId'), rating: Number(d.get('rating')), comment: d.get('comment') }) }); toast(r.message || 'Thank you!'); loadDashTab('review'); } catch (err) { toast(err.message); }
  });
}

// ================= PROFILE (everyone) =================
async function renderProfile(host) {
  const p = await api('/api/profile');
  host.innerHTML = `<div class="two even"><form class="card form" id="profileForm"><div class="me">${avatarHtml(p.full_name || p.phone || 'U', p.avatar_url, 84)}<div><label class="btn btn-soft filebtn">Change photo<input type="file" id="avatarFile" accept="image/*"></label>${p.avatar_url ? '<button type="button" class="btn btn-line" id="clearAvatar">Remove</button>' : ''}</div></div>
      <label>Full name<input name="fullName" required value="${esc(p.full_name || '')}"></label><label>Phone number<input name="phone" type="tel" value="${esc(p.phone || '')}"></label><label>Email, if you have one<input name="email" type="email" value="${esc(p.email || '')}"></label>
      <button type="submit" class="btn btn-main big">Save</button></form>
    <div class="stack"><section class="card"><h2>Recovery code</h2><p class="quiet">It lets you make a new password if you forget yours.</p><button type="button" class="btn btn-soft" id="dashCode">Show my recovery code</button></section>
      <form class="card form" id="passForm"><h2>Change password</h2><label>Current password<input name="currentPassword" type="password" required autocomplete="current-password"></label><label>New password<input name="newPassword" type="password" required minlength="8" autocomplete="new-password"></label><button type="submit" class="btn btn-soft">Change password</button></form>
      <section class="card"><h2>This device</h2><p class="quiet">You stay logged in until you sign out.</p><button type="button" class="btn btn-line" id="logoutBtn">${ic('out', 19)}Sign out</button></section></div></div>`;
  const patch = async body => {
    const u = await api('/api/profile', { method: 'PATCH', body: JSON.stringify(body) });
    Object.assign(user, { email: u.email || '', phone: u.phone || '', fullName: u.full_name, avatarUrl: u.avatar_url || '' });
    setUserAvatarUI(); keepCode();
  };
  $('#profileForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { await patch(Object.fromEntries(['fullName', 'phone', 'email'].map(k => [k, e.target[k].value]))); toast('Profile saved'); } catch (err) { toast(err.message); }
  });
  $('#passForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    try { await patch({ currentPassword: f.currentPassword.value, newPassword: f.newPassword.value }); f.reset(); toast('Password changed'); } catch (err) { toast(err.message); }
  });
  $('#avatarFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try { const u = await uploadFormFile('/api/profile/avatar', file); user.avatarUrl = u.avatar_url || ''; setUserAvatarUI(); toast('Photo changed'); loadDashTab('profile'); } catch (err) { toast(err.message); }
  });
  $('#clearAvatar')?.addEventListener('click', async () => { try { await patch({ removeAvatar: true }); toast('Photo removed'); loadDashTab('profile'); } catch (err) { toast(err.message); } });
  $('#dashCode').addEventListener('click', async () => { try { showCode((await api('/api/recovery-code')).recoveryCode, false); } catch (e) { toast(e.message); } });
  $('#logoutBtn').addEventListener('click', signOut);
}
async function signOut() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  user = null; unreadSeen = null;
  closeDash();
  setAppMode('app');
  switchAuthTab('login');
  $('#bookingForm').reset();
  history.replaceState({}, '');
  window.scrollTo(0, 0);
  toast('Signed out');
}

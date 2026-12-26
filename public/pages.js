'use strict';
// ---------------------------------------------------------------------------
// PAGES: menus and every screen after login
// ---------------------------------------------------------------------------

const NAV = {
  admin: [
    ['Every day', [['overview', 'Home', 'home'], ['bookings', 'Bookings', 'calendar'], ['queue', 'Queue', 'queue'], ['clients', 'Clients', 'person'], ['messages', 'Messages', 'chat']]],
    ['Your business', [['money', 'Money', 'coins'], ['shop', 'Shop', 'bag'], ['services', 'Services', 'list'], ['offers', 'Offers and news', 'tag'], ['staff', 'Staff', 'people'], ['gallery', 'Gallery', 'image'], ['reviews', 'Reviews', 'star']]],
    ['Set up', [['settings', 'Settings', 'sliders'], ['profile', 'My profile', 'key']]]
  ],
  client: [
    ['', [['home', 'Home', 'home'], ['book', 'Book', 'plus', 'book'], ['mybookings', 'Bookings', 'calendar'], ['messages', 'Messages', 'chat']]],
    ['', [['news', 'Offers and news', 'tag', 'news'], ['gallery', 'Our work', 'image', 'gallery'], ['review', 'Reviews', 'star', 'reviews'], ['profile', 'Profile', 'person']]]
  ],
  staff: [
    ['', [['work', 'My work', 'check'], ['orders', 'Bookings', 'calendar'], ['messages', 'Messages', 'chat'], ['shop', 'Shop', 'bag', 'shop'], ['news', 'Offers and news', 'tag', 'news'], ['profile', 'Profile', 'person']]],
    ['For yourself', [['book', 'Book a service', 'plus', 'book'], ['mybookings', 'My own bookings', 'calendar']]]
  ],
  reception: [
    ['', [['queue', 'Queue', 'queue', 'queue'], ['bookings', 'Bookings', 'calendar', 'bookings'], ['money', 'Payments', 'coins', 'pay money expenses report'], ['shop', 'Shop', 'bag', 'shop'], ['messages', 'Messages', 'chat'], ['clients', 'Clients', 'person', 'clients comeback'], ['services', 'Services', 'list', 'services'], ['offers', 'Write offers', 'tag', 'offers'], ['gallery', 'Gallery', 'image', 'pictures'], ['reviews', 'Reviews', 'star', 'answer'], ['news', 'Offers and news', 'tag', 'news'], ['profile', 'Profile', 'person']]]
  ]
};
const BOTTOM = {
  admin: ['overview', 'bookings', 'queue', 'messages', 'more'],
  reception: ['queue', 'bookings', 'money', 'messages', 'more'],
  client: ['home', 'book', 'mybookings', 'messages', 'profile'],
  staff: ['work', 'orders', 'messages', 'profile', 'more']
};
const TITLES = {
  shop: 'Shop', money: 'Money', queue: 'Queue today', work: 'My work', orders: 'Bookings', join: 'Join the queue', bookings: 'Bookings', clients: 'Clients', messages: 'Messages', services: 'Services', staff: 'Staff', gallery: 'Gallery', reviews: 'Reviews',
  settings: 'Settings', profile: 'My profile', book: 'Book a service', mybookings: 'My bookings', review: 'Reviews', offers: 'Offers and news', news: 'Offers and news'
};
let currentTab = '';
let tabRun = 0;
const badge = tab => ['messages', 'bookings', 'orders', 'news', 'money'].includes(tab) ? `<b class="badge hidden" data-badge="${tab}"></b>` : '';

// An owner who also serves clients gets the worker pages too
const navOf = () => user.role === 'admin' && user.serves ? [NAV.admin[0], ['Your own clients', [['work', 'My work', 'check'], ['orders', 'Take clients', 'plus']]], ...NAV.admin.slice(1)] : user.role === 'admin' ? NAV.admin : (NAV[user.role] || NAV.client).map(([t, l]) => [t, l.filter(x => !x[3] || x[3].split(' ').some(can))]);
function renderDashTabs() {
  document.body.dataset.no = (user.no || []).join(' '); // the style sheet hides the buttons that are switched off
  const groups = navOf();
  $('#dashTabs').innerHTML = groups.map(([title, items]) => `<div class="nav-group">${title ? `<p>${title}</p>` : ''}${items.map(([t, label, icon]) =>
    `<button type="button" class="dash-tab" data-tab="${t}">${ic(icon)}<span>${t === 'money' && (can('money') || can('expenses') || can('report')) ? 'Money' : label}</span>${badge(t)}</button>`).join('')}</div>`).join('');
  const all = groups.flatMap(g => g[1]);
  $('#bottomNav').innerHTML = (BOTTOM[user.role] || BOTTOM.client).filter(t => t === 'more' || all.some(x => x[0] === t)).map(t => {
    const [, long, icon] = all.find(x => x[0] === t) || [t, 'More', 'more'], label = t === 'news' ? 'News' : long;
    return `<button type="button" data-tab="${t}">${ic(icon, 23)}<span>${label}</span>${badge(t)}</button>`;
  }).join('');
}
function markTab(tab) {
  const bar = BOTTOM[user.role] || BOTTOM.client, inBar = bar.includes(tab);
  $$('#dashTabs [data-tab], #bottomNav [data-tab]').forEach(b => {
    const on = b.dataset.tab === tab || (b.closest('#bottomNav') && !inBar && b.dataset.tab === (bar.includes('more') ? 'more' : 'home'));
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
  if (tab !== 'join' && !canOpen(tab)) tab = homeTab();
  if (tab !== 'messages' || currentTab !== 'messages') stopMsgPoll();
  if (currentTab === 'settings') applyTheme(config); // drop colours that were tried but not saved
  currentTab = tab;
  const run = ++tabRun;
  const host = document.createElement('div');
  const wrap = $('#dashContent');
  const pages = {
    overview: renderOverview, bookings: renderAdminBookings, clients: renderClients, services: renderAdminServices, staff: renderStaff, reviews: renderAdminReviews,
    settings: renderSettings, messages: renderMessages, profile: renderProfile, home: renderClientHome, book: renderBook, mybookings: renderMyBookings,
    review: renderClientReview, offers: renderAdminPosts, news: renderNews, queue: renderQueue, work: renderWork, orders: renderOrders, shop: renderShop, money: renderMoney, join: renderJoin, gallery: can('pictures') ? renderAdminGallery : renderClientGallery
  };
  markTab(tab);
  host.className = 'page page-' + tab + (['gallery', 'reviews', 'review', 'offers', 'news'].includes(tab) ? ' z-special' : '');
  wrap.classList.toggle('flush', tab === 'messages');
  $('#dashHead').classList.toggle('hidden', ['overview', 'home', 'messages', 'work'].includes(tab));
  $('#dashTitle').textContent = tab === 'money' && !can('money') && !can('expenses') && !can('report') ? 'Payments' : TITLES[tab] || '';
  $('#dashTools').innerHTML = '';
  host.innerHTML = LOADING;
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
  const asked = new URLSearchParams(location.search).get('tab');
  const first = asked && canOpen(asked) ? asked : user.role === 'client' && doorKey.get() ? 'join' : homeTab();
  history.replaceState({ tab: first }, '', '/');
  goTab(first, false);
  checkUnread();
  Alerts.renew().catch(() => {});
  if (user.role === 'admin' && config.iconStyle !== '2') saveAppIcons().catch(() => {}); // draw the newer icon once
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
  $('#dashSideRole').textContent = { admin: 'Owner', staff: 'Worker', reception: 'Receptionist', client: 'Client' }[user.role] || '';
}
window.addEventListener('popstate', e => {
  if (!user || $('#dashModal').classList.contains('hidden')) return;
  if (currentTab === 'messages' && renderMessages.isOpen?.() && e.state?.tab === 'messages' && !e.state.peer) return renderMessages.closePeer();
  goTab(e.state?.tab || homeTab(), false);
});

// ---- Small shared pieces ----
const STATUS = { Requested: 'To confirm', Confirmed: 'Confirmed', Completed: 'Completed', Cancelled: 'Cancelled', Missed: 'Did not come' };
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
const priceNow = s => s.offer_price ?? s.price;
const priceHtml = s => s.offer_price == null ? priceText(s.price) : `<s><span class="sr">Normal price </span>${priceText(s.price)}</s> <span class="now">${priceText(s.offer_price)}</span>`;
const untilText = d => { const w = dayWord(d); return w === 'Today' ? 'Ends today' : w === 'Tomorrow' ? 'Ends tomorrow' : `Until ${w}`; };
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
  $('#sheet').classList.toggle('z-dash', !!user && user.role !== 'client');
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
  toast(out.clientNotified ? `${STATUS[status]}. The client was told in the app.` : `${STATUS[status]}.${out.already ? '' : ' Use WhatsApp to tell the client.'}`);
}
function setBookingBadge(rows) {
  const n = rows.filter(b => b.status === 'Requested').length;
  $$('[data-badge=bookings]').forEach(b => { b.textContent = n; b.classList.toggle('hidden', !n); });
}

// ================= OWNER =================
async function renderOverview(host) {
  const [st, all, chats, gal, line] = await Promise.all([api('/api/admin/stats'), api('/api/admin/bookings'), api('/api/messages/conversations'), api('/api/admin/gallery'), api('/api/desk/queue')]);
  setBookingBadge(all);
  const ask = all.filter(b => b.status === 'Requested').reverse();
  const today = all.filter(b => String(b.appointment_date).slice(0, 10) === st.date && !['Cancelled', 'Missed'].includes(b.status)).reverse();
  const atWork = line.team.filter(w => w.onDuty);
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
    <section class="tiles five" aria-label="In numbers">
      ${tile('calendar', today.length, today.length === 1 ? 'appointment today' : 'appointments today', 'main', 'bookings')}
      ${tile('bell', st.pending, st.pending === 1 ? 'needs your answer' : 'need your answer', st.pending ? 'rose' : 'plain', 'bookings')}
      ${tile('queue', line.waiting.length, 'waiting now', 'blue', 'queue')}
      ${tile('chat', st.unreadMessages, st.unreadMessages === 1 ? 'new message' : 'new messages', 'green', 'messages')}
      ${tile('coins', '<i class="wait"></i>', 'money today', 'gold tile-full', 'money', 'id="moneyTile"')}
    </section>
    <div class="alert-slot"></div>
    <div class="two">
      <section class="card">
        <h2>Today</h2>
        ${line.team.length ? `<p class="quiet at-work">At work now: ${atWork.length ? atWork.map(w => esc(w.name) + (w.job ? `, with ${esc(w.job.client)} for ${timer(w.job.since, w.job.plan)}` : ', free')).join('. ') : 'nobody has tapped "I am here" yet'}</p>` : ''}
        ${today.length ? `<ol class="day-list">${today.map(b => `<li><time>${hhmm(b.appointment_time)}</time><div><strong>${esc(b.customer_name)}</strong><span>${esc(b.service_name)}, ${duration(b.duration)}</span></div>${pill(b.status)}</li>`).join('')}</ol>` : '<p class="quiet">No appointments today.</p>'}
        ${next.length ? `<h3>Coming up</h3><ol class="day-list">${next.map(b => `<li><time>${hhmm(b.appointment_time)}</time><div><strong>${esc(b.customer_name)}</strong><span>${esc(b.service_name)}, ${esc(dayWord(b.appointment_date))}</span></div></li>`).join('')}</ol>` : ''}
        <button type="button" class="btn btn-soft" data-goto="bookings">See all bookings</button>
      </section>
      <div class="stack">
        <div id="backSlot"></div><div id="moneySlot"></div><div id="shopSlot"></div>
        ${ask.length ? `<section class="card z-special tint">
          <h2>Needs your answer</h2>
          ${ask.slice(0, 4).map(b => `<div class="ask"><div><strong>${esc(b.customer_name)}</strong><span>${esc(b.service_name)}, ${esc(dayWord(b.appointment_date))} at ${hhmm(b.appointment_time)}</span></div>
            <div class="row"><button type="button" class="btn btn-main" data-set="Confirmed" data-id="${esc(b.id)}">Confirm</button><button type="button" class="btn btn-line" data-set="Cancelled" data-id="${esc(b.id)}">Decline</button></div></div>`).join('') + (ask.length > 4 ? `<button type="button" class="btn btn-soft" data-goto="bookings">${ask.length - 4} more to confirm</button>` : '')}
        </section>` : ''}
        ${unread.length ? `<section class="card"><h2>New messages</h2>${unread.slice(0, 3).map(c => `<button type="button" class="mini-chat" data-chat="${esc(c.userId)}" data-name="${esc(c.name)}" data-ava="${esc(c.avatarUrl)}">${avatarHtml(c.name, c.avatarUrl, 40)}<span><strong>${esc(c.name)}</strong><span>${esc(c.lastMessage)}</span></span><b class="badge">${c.unread}</b></button>`).join('')}</section>` : ''}
        ${todo.length ? `<section class="card"><h2>Finish setting up</h2>${todo.map(t => `<button type="button" class="todo" data-goto="${t[2]}"><span><strong>${t[0]}</strong><span>${t[1]}</span></span>${ic('back')}</button>`).join('')}</section>` : ''}
      </div>
    </div>`;
  moneyCard($('#moneySlot')).catch(() => {});
  shopCard($('#shopSlot')).catch(() => {});
  backupCard($('#backSlot')).catch(() => {});
  alertCard(host.querySelector('.alert-slot'), 'Know about new bookings and messages, even when the app is closed.');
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
  const [rows, { team }] = await Promise.all([api('/api/admin/bookings'), api('/api/desk/queue')]), owner = user.role === 'admin';
  setBookingBadge(rows);
  const t = todayLocal(), d = b => String(b.appointment_date).slice(0, 10), live = b => ['Requested', 'Confirmed'].includes(b.status);
  const sets = {
    ask: ['To confirm', rows.filter(b => b.status === 'Requested').reverse()],
    today: ['Today', rows.filter(b => d(b) === t && !['Cancelled', 'Missed'].includes(b.status)).reverse()],
    next: ['Coming up', rows.filter(b => d(b) > t && live(b)).reverse()],
    past: ['Past', rows.filter(b => d(b) < t || !live(b))],
    all: ['All', rows]
  };
  if (!sets[bookingFilter]) bookingFilter = sets.ask[1].length ? 'ask' : sets.today[1].length ? 'today' : 'next';
  const passed = b => d(b) < t || (d(b) === t && hhmm(b.appointment_time) <= new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: config.timeZone }).format(new Date()));
  // A worker with a client at that time can't be chosen
  const busyFor = (w, b) => { const [a, z] = span(b); return rows.some(x => x.id !== b.id && live(x) && x.worker_id === w.id && d(x) === d(b) && span(x)[0] < z && a < span(x)[1]) || (d(b) === t && w.spans.some(([m, n]) => m < z && a < n && !(b.worker_id === w.id))); };
  // Who does the work: a small list on every booking that is still open
  const whoPick = b => !live(b) ? (b.worker_name ? `<span>With ${esc(b.worker_name)}</span>` : '') : b.queue_state === 'serving' ? `<span>With ${esc(b.worker_name || 'a worker')} now</span>` : !team.length ? '' : !can('assign') ? (b.worker_name ? `<span>With ${esc(b.worker_name)}</span>` : '') : `<label class="give"><span>${b.worker_asked ? 'Asked for' : 'Worker'}</span><select data-give="${esc(b.id)}"><option value="">No one yet</option>${team.map(w => `<option value="${esc(w.id)}" ${w.id === b.worker_id ? 'selected' : ''} ${w.id !== b.worker_id && busyFor(w, b) ? 'disabled' : ''}>${esc(w.name)}${w.id !== b.worker_id && busyFor(w, b) ? ', busy then' : ''}</option>`).join('')}${b.worker_id && !team.some(w => w.id === b.worker_id) ? `<option value="${esc(b.worker_id)}" selected>${esc(b.worker_name || 'Old worker')}</option>` : ''}</select></label>`;
  if (owner) $('#dashTools').innerHTML = `<a class="btn btn-line" href="/api/admin/bookings/export" download>Download list</a>`;
  host.innerHTML = `
    <div class="tools"><label class="find">${ic('search', 19)}<input id="bkFind" type="search" placeholder="Search a name, phone or service" aria-label="Search bookings"></label></div>
    <div class="chips" id="bkChips">${Object.entries(sets).map(([k, [label, list]]) => `<button type="button" data-f="${k}">${label} <b>${list.length}</b></button>`).join('')}</div>
    <div id="bkList" class="card rows"></div>`;
  // Several clients may choose the same time, so say so before the owner confirms
  const span = b => { const [h, m] = hhmm(b.appointment_time).split(':').map(Number); return [h * 60 + m, h * 60 + m + Number(b.duration)]; };
  const together = b => {
    if (!live(b) || d(b) < t) return '';
    const [a, z] = span(b), n = rows.filter(x => x.id !== b.id && live(x) && d(x) === d(b) && span(x)[0] < z && a < span(x)[1]).length;
    return n ? `<span class="same">${n} more client${n > 1 ? 's' : ''} at this time</span>` : '';
  };
  const draw = () => {
    const q = $('#bkFind').value.trim().toLowerCase();
    const list = (q ? rows : sets[bookingFilter][1]).filter(b => !q || `${b.customer_name} ${b.phone} ${b.service_name} ${b.id}`.toLowerCase().includes(q));
    $$('#bkChips button').forEach(b => b.setAttribute('aria-pressed', !q && b.dataset.f === bookingFilter));
    $('#bkList').innerHTML = list.length ? list.map(b => {
      const s = shortDay(b.appointment_date);
      const topay = b.price > b.paid && (live(b) || (b.status === 'Completed' && b.counted)), main = b.status === 'Requested' ? ['Confirmed', 'Confirm'] : b.status === 'Confirmed' && owner && passed(b) && !topay && !b.queue_state ? ['Completed', 'Complete'] : null, payNow = topay && !main && (b.status === 'Completed' || passed(b));
      return `<article class="bk">
        <div class="date"><span>${s.m}</span><strong>${s.n}</strong></div>
        <div class="bk-main"><strong>${esc(b.customer_name)}</strong><span>${esc(b.service_name)}, ${priceText(b.price)}${b.reward_off ? ` (reward, ${money(b.reward_off)} off)` : b.full_price != null ? ` (offer, normally ${priceText(b.full_price)})` : ''}${b.paid ? `. Paid ${money(b.paid)}` : ''}</span><span>${esc(dayWord(b.appointment_date))} at ${hhmm(b.appointment_time)}${b.phone ? `, ${esc(b.phone)}` : ''}${b.walk_in ? ', walk-in' : ''}</span>${b.missed_before && live(b) ? `<span class="same">Did not come ${b.missed_before} time${b.missed_before > 1 ? 's' : ''} before</span>` : ''}${b.outside_hours && live(b) ? '<span class="same">Outside your opening hours</span>' : ''}${together(b)}${whoPick(b)}${b.notes ? `<em>${esc(b.notes)}</em>` : ''}</div>
        ${pill(b.status)}
        <div class="bk-act">${main ? `<button type="button" class="btn btn-main" data-set="${main[0]}" data-id="${esc(b.id)}">${main[1]}</button>` : ''}
        ${payNow ? `<button type="button" class="btn btn-main" data-topay="${esc(b.id)}">Confirm payment</button>` : ''}${moreMenu(b.customer_name, [
          topay && !payNow && `<button type="button" data-topay="${esc(b.id)}">Confirm payment</button>`,
          b.phone && `<a href="${esc(b.client_whatsapp)}" target="_blank" rel="noopener">WhatsApp</a>`,
          b.phone && `<a href="tel:${esc(b.phone)}">Call</a>`,
          live(b) && !b.queue_state && `<button type="button" data-move="${esc(b.id)}">Change the time</button>`,
          b.status === 'Confirmed' && !b.queue_state && passed(b) && `<button type="button" data-set="Missed" data-id="${esc(b.id)}">Did not come</button>`,
          b.status === 'Missed' && `<button type="button" data-set="Confirmed" data-id="${esc(b.id)}">They did come</button>`,
          owner && b.user_id && `<button type="button" data-chat="${esc(b.user_id)}" data-name="${esc(b.customer_name)}">Chat in the app</button>`,
          live(b) && `<button type="button" data-set="Cancelled" data-id="${esc(b.id)}">Cancel booking</button>`,
          owner && `<button type="button" class="bad" data-del="${esc(b.id)}">Delete for ever</button>`
        ])}</div>
      </article>`;
    }).join('') : (q ? emptyBox('search', 'Nothing found', 'Try another name, phone or service.') : emptyBox('calendar', 'No bookings here', 'New bookings show here by themselves.'));
  };
  draw();
  $('#bkFind').addEventListener('input', draw);
  $('#bkChips').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (b) { bookingFilter = b.dataset.f; $('#bkFind').value = ''; draw(); } });
  $('#bkList').addEventListener('change', async e => {
    const s = e.target.closest('[data-give]');
    if (!s) return;
    const b = rows.find(x => x.id === s.dataset.give);
    try {
      const o = await api(`/api/admin/bookings/${encodeURIComponent(b.id)}/worker`, { method: 'PATCH', body: JSON.stringify({ worker: s.value }) });
      b.worker_id = s.value || null; b.worker_name = team.find(w => w.id === s.value)?.name || '';
      toast(s.value ? `Given to ${b.worker_name}.${o.clientNotified ? ' The client was told.' : ''}` : 'No worker now');
    } catch (err) { s.value = b.worker_id || ''; toast(err.message); }
  });
  $('#bkList').addEventListener('click', async e => {
    const mv = e.target.closest('[data-move]'), tp = e.target.closest('[data-topay]');
    if (tp) return paySheet(rows.find(x => x.id === tp.dataset.topay), () => loadDashTab('bookings'));
    if (mv) { const b = rows.find(x => x.id === mv.dataset.move); return bookSheet({ id: b.service_id, name: `${b.customer_name}: ${b.service_name}`, price: b.price, duration: b.duration }, b); }
    const set = e.target.closest('[data-set]'), del = e.target.closest('[data-del]'), chat = e.target.closest('[data-chat]');
    if (chat) { replyTarget = { id: chat.dataset.chat, name: chat.dataset.name }; return goTab('messages'); }
    if (set?.dataset.set === 'Cancelled' && !confirm('Cancel this booking?')) return;
    if (set?.dataset.set === 'Missed' && !confirm('Mark that this client did not come?')) return;
    if (del && !confirm('Delete this booking for ever? This cannot be undone.')) return;
    if (!set && !del) return;
    (set || del).disabled = true;
    try {
      if (set) await setBooking(set.dataset.id, set.dataset.set);
      if (del) { await api(`/api/admin/bookings/${encodeURIComponent(del.dataset.del)}`, { method: 'DELETE' }); toast('Booking deleted'); }
      loadDashTab('bookings');
    } catch (err) { (set || del).disabled = false; toast(err.message); }
  });
}

async function renderClientList(host) {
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
      <div class="bk-main"><strong>${esc(c.full_name || 'No name')}</strong><span>${esc(c.phone || c.email || '')}</span>${c.missed ? `<span class="same">Did not come ${c.missed} time${c.missed > 1 ? 's' : ''}</span>` : ''}</div>
      <div class="cl-num"><strong>${c.visits}</strong><span>visit${c.visits === 1 ? '' : 's'}</span></div>
      <div class="cl-num wide"><strong>${money(c.spent)}</strong><span>${c.last_visit ? 'last on ' + esc(shortDay(c.last_visit).n + ' ' + shortDay(c.last_visit).m) : 'no visit yet'}</span></div>
      <div class="bk-act">${can('cards') ? `<button type="button" class="btn btn-soft" data-card="client=${esc(c.id)}">Card</button>` : ''}${user.role === 'admin' ? `<button type="button" class="btn btn-soft" data-chat="${esc(c.id)}" data-name="${esc(c.full_name || c.phone)}" data-ava="${esc(c.avatar_url || '')}">Chat</button>` : ''}
      ${user.role !== 'admin' && !c.whatsapp ? '' : moreMenu(c.full_name, [c.whatsapp && `<a href="${esc(c.whatsapp)}" target="_blank" rel="noopener">WhatsApp</a>`, c.whatsapp && `<a href="tel:${esc(c.phone)}">Call</a>`, user.role === 'admin' && `<button type="button" data-reset-code="${esc(c.id)}" data-name="${esc(c.full_name || c.phone || c.email)}">Reset password</button>`])}</div>
    </article>`).join('') : rows.length ? emptyBox('search', 'Nobody found', 'Try another name or phone number.') : emptyBox('people', 'No clients yet', 'Share your app link with them. Everyone who creates an account shows here.');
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
    $('#svList').innerHTML = cats.filter(c => list.some(s => s.category === c)).map(c => `<section class="card rows sv-group"><h2>${groupPhoto(c) ? `<img class="group-pic" src="${esc(groupPhoto(c))}" alt="">` : ic(categoryIcon(c))}<span>${esc(c)}</span>${can('pictures') ? `<button type="button" class="btn btn-line" data-photo="${esc(c)}">${groupPhoto(c) ? 'Change photo' : 'Add photo'}</button>` : ''}</h2>${list.filter(s => s.category === c).map(s => `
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
      <label>Clients come back after how many weeks? 0 for no message<input name="again" type="number" inputmode="numeric" min="0" max="52" step="1" required value="${Math.round((s?.return_days || 0) / 7)}"></label>
      <label>Short description<textarea name="description" rows="2" maxlength="300">${esc(s?.description || '')}</textarea></label>
      ${s ? `<label class="tickbox"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> Clients can see and book it</label>` : ''}
      <button type="submit" class="btn btn-main big">Save</button></form>`);
    box.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target, body = { name: f.name.value.trim(), category: f.category.value.trim(), price: Number(f.price.value), duration: Number(f.duration.value), description: f.description.value.trim() };
      if (Number(f.again.value) !== Math.round((s?.return_days || 0) / 7)) body.return_days = Number(f.again.value) * 7;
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
  $('#svList').addEventListener('click', e => { const p = e.target.closest('[data-photo]'); if (p) return groupPhotoSheet(p.dataset.photo, draw); const b = e.target.closest('[data-edit]'); if (b) edit(rows.find(s => s.id === b.dataset.edit)); });
}

async function renderStaff(host) {
  const data = await api('/api/admin/staff');
  const { people = [], categories = [], services: svc = [] } = data;
  $('#dashTools').innerHTML = '<button type="button" class="btn btn-line" id="wrOpen">Worker report</button><button type="button" class="btn btn-line" id="addDesk">Add a receptionist</button><button type="button" class="btn btn-main" id="addStaff">Add a worker</button>';
  $('#wrOpen').addEventListener('click', () => { moneyView = 'report'; goTab('money'); });
  host.innerHTML = `<div id="resetCodeBox" class="code-box hidden"></div>
    <div class="card rows">${people.map(p => {
      const names = String(p.staff_services || '').split(',').filter(Boolean).map(id => svc.find(x => x.id === id)?.name).filter(Boolean);
      const does = [...String(p.staff_categories || '').split(',').filter(Boolean), ...names];
      return `<article class="cl">${avatarHtml(p.full_name || p.phone || p.email, '', 46)}<div class="bk-main"><strong>${esc(p.full_name || 'No name')}</strong><span>${esc(p.phone || p.email || '')}</span><span>${p.role === 'admin' ? 'Owner access, sees everything' : p.role === 'reception' ? 'Receptionist' : ''}${p.role === 'admin' && does.length ? '. Also does ' : ''}${p.role !== 'reception' && does.length ? esc(does.join(', ')) : p.role === 'staff' ? 'No services chosen yet' : ''}</span>${p.role === 'staff' || (p.role === 'admin' && does.length) ? `<span class="${p.on_duty ? 'on-duty' : ''}">${p.on_duty ? 'At work now' : 'Not at work'}</span>` : ''}</div>
      <div class="bk-act">${p.id === user.id ? `<span class="quiet">You</span><button type="button" class="btn btn-soft" data-edit="${esc(p.id)}">My services</button>` : `<button type="button" class="btn btn-soft" data-edit="${esc(p.id)}">Edit</button>${moreMenu(p.full_name, [`<button type="button" data-reset-code="${esc(p.id)}" data-name="${esc(p.full_name || p.phone || p.email)}">Reset password</button>`, `<button type="button" class="bad" data-demote="${esc(p.id)}">Remove from staff</button>`])}`}</div></article>`;
    }).join('')}</div>
    <p class="quiet">A worker or receptionist must first create an account in the app. Then add them here with their phone number. Set their commission and salary under Money, Worker pay.</p>`;
  const edit = (p, role = p?.role) => {
    const c0 = String(p?.staff_categories || '').split(',').map(x => x.trim()), s0 = String(p?.staff_services || '').split(',').map(x => x.trim()), me = p?.id === user.id;
    const box = openSheet(me ? 'Services you do yourself' : p ? 'Edit' : role === 'reception' ? 'Add a receptionist' : 'Add a worker', `<form class="form">
      <label>Phone number or email they signed up with<input name="who" required value="${esc(p?.phone || p?.email || '')}" ${p ? 'readonly' : ''} placeholder="07XX XXX XXX"></label>
      <label class="${me ? 'hidden' : ''}">What can they open?<select name="role"><option value="staff">Worker, sees only their own work</option><option value="reception" ${role === 'reception' ? 'selected' : ''}>Receptionist, handles bookings, payments and the queue</option><option value="admin" ${p?.role === 'admin' ? 'selected' : ''}>Owner access, sees and changes everything</option></select></label>
      <p class="quiet desk-note">A receptionist handles bookings, payments and the shop. Only workers serve clients.</p>
      <div class="does"><fieldset><legend>${me ? 'Service groups' : 'Service groups they offer'}</legend><div class="checks">${categories.map(c => `<label><input type="checkbox" name="cat" value="${esc(c)}" ${c0.includes(c) ? 'checked' : ''}><span>${esc(c)}</span></label>`).join('')}</div></fieldset>
      <details class="fold" ${s0.some(Boolean) ? 'open' : ''}><summary>Or choose single services</summary>${categories.map(c => `<p>${esc(c)}</p><div class="checks">${svc.filter(x => x.category === c).map(x => `<label><input type="checkbox" name="svc" value="${esc(x.id)}" ${s0.includes(x.id) ? 'checked' : ''}><span>${esc(x.name)}</span></label>`).join('')}</div>`).join('')}</details></div>
      <button type="submit" class="btn btn-main big">Save</button></form>`);
    box.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const f = e.target, on = n => [...f.querySelectorAll(`[name=${n}]:checked`)].map(x => x.value);
      if (f.role.value === 'admin' && p?.role !== 'admin' && !confirm('Owner access lets this person see all clients and change everything. Continue?')) return;
      try {
        await api('/api/admin/staff/assign', { method: 'POST', body: JSON.stringify({ email: f.who.value, role: f.role.value, categories: on('cat'), services: on('svc') }) });
        closeSheet(); toast('Saved'); loadDashTab('staff');
      } catch (err) { toast(err.message); }
    });
  };
  $('#addStaff').addEventListener('click', () => edit(null));
  $('#addDesk').addEventListener('click', () => edit(null, 'reception'));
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
  host.innerHTML = `<div class="gallery-grid">${rows.length ? rows.map(g => galleryCardHtml(g, { admin: true })).join('') : emptyBox('image', 'No photos yet', 'Clients choose with their eyes. Start with 10 good photos of your work.')}</div>`;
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
  host.innerHTML = rows.length ? `${wait.length ? `<h2>Waiting for you</h2><div class="reviews-grid">${wait.map(card).join('')}</div>` : ''}${live.length ? `<h2>Clients can see these</h2><div class="reviews-grid">${live.map(card).join('')}</div>` : ''}` : emptyBox('star', 'No reviews yet', 'Clients can write one after their visit is finished.');
  host.addEventListener('click', async e => {
    const b = e.target.closest('[data-review]');
    if (!b) return;
    try { await api(`/api/admin/reviews/${encodeURIComponent(b.dataset.review)}`, { method: 'PATCH', body: JSON.stringify({ approved: b.dataset.to === 'true' }) }); loadDashTab('reviews'); loadReviewsPublic(); } catch (err) { toast(err.message); }
  });
}

// Single days such as Christmas. They are saved at once, without the big Save button.
async function offDays(box) {
  const rows = await api('/api/admin/closed-dates');
  const t = todayLocal();
  box.innerHTML = `<span class="lab">Single days you are closed</span>${rows.length ? `<ul class="off-list">${rows.map(r => `<li><span><strong>${esc(dayWord(r.day))}</strong>${r.note ? ` ${esc(r.note)}` : ''}</span><button type="button" class="btn btn-line" data-open="${esc(r.day)}">Remove</button></li>`).join('')}</ul>` : '<p class="quiet">For example Christmas Day.</p>'}
    <div class="off-add"><label>From<input type="date" id="offFrom" min="${t}"></label><label>To, if more days<input type="date" id="offTo" min="${t}"></label><label>Reason<input id="offNote" maxlength="60" placeholder="Christmas Day"></label><button type="button" class="btn btn-soft" id="offAdd">Close these days</button></div>`;
  $('#offAdd').addEventListener('click', async () => {
    try {
      const d = await api('/api/admin/closed-dates', { method: 'POST', body: JSON.stringify({ from: $('#offFrom').value, to: $('#offTo').value, note: $('#offNote').value.trim() }) });
      toast(d.booked ? `Closed. ${d.booked} booking${d.booked > 1 ? 's are' : ' is'} already on those days. Please move or cancel them.` : 'Closed on those days');
      offDays(box); config = { ...config, ...(await api('/api/config')) };
    } catch (e) { toast(e.message); }
  });
  box.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', async () => {
    try { await api('/api/admin/closed-dates/' + b.dataset.open, { method: 'DELETE' }); toast('Open again on that day'); offDays(box); } catch (e) { toast(e.message); }
  }));
}
async function renderBusiness(host) {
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
          <label>How many clients can come at the same time?<select name="clients_at_once"><option value="0">No limit</option>${[...new Set([1, 2, 3, 4, 5, 6, 8, 10, 15, 20, Number(s.clients_at_once) || 1])].sort((a, b) => a - b).map(n => `<option value="${n}" ${Number(s.clients_at_once) === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          <p class="quiet">With no limit, clients can always choose a time and you confirm each booking. With a number, a time disappears when it is full.</p>
          <label class="tickbox"><input type="checkbox" name="book_any_time" ${s.book_any_time === '0' ? '' : 'checked'}> Clients can ask for any time, even when you are closed</label>
          <fieldset><legend>Days you are closed</legend><div class="checks">${days.map((d, i) => `<label><input type="checkbox" name="closed" value="${i}" ${closed.includes(String(i)) ? 'checked' : ''}><span>${d}</span></label>`).join('')}</div></fieldset>
          <div id="offDays"></div>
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
  offDays($('#offDays')).catch(e => toast(e.message));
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
      ['salon_name', 'business_type', 'tagline', 'whatsapp', 'opening_time', 'closing_time', 'slot_interval', 'clients_at_once'].forEach(k => { body[k] = f[k].value.trim(); });
      body.book_any_time = f.book_any_time.checked ? '1' : '0';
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
  const [mine, reviewable, posts, list] = await Promise.all([api('/api/my/bookings'), off('reviews') ? [] : api('/api/my/reviewable'), off('news') ? [] : api('/api/posts'), api('/api/services')]);
  services = list;
  const lead = posts.find(p => p.kind === 'offer') || posts.find(p => !p.seen);
  const t = todayLocal();
  const next = mine.filter(b => ['Requested', 'Confirmed'].includes(b.status) && !b.queue_state && String(b.appointment_date).slice(0, 10) >= t).pop();
  const groups = serviceGroups(services), last = mine.find(b => b.status === 'Completed' && services.some(s => s.id === b.service_id)), soon = mine.filter(b => ['Requested', 'Confirmed'].includes(b.status) && String(b.appointment_date).slice(0, 10) >= t).length, offers = posts.filter(p => p.kind === 'offer').length;
  const wa = String(config.whatsapp || '').replace(/\D/g, '');
  const closed = (config.closedDates || []).includes(t) || String(config.closedDays || '').split(',').includes(String(new Date(t + 'T00:00:00Z').getUTCDay()));
  host.innerHTML = `
    <header class="hello client"><span>${logoHtml(74, false)}</span><div><h1>${greeting()}${user.fullName ? ', ' + esc(firstName(user.fullName)) : ''}</h1><p>${esc(config.name)}</p></div><button type="button" class="bell" data-goto="news" aria-label="Offers and news">${ic('bell', 24)}${badge('news')}</button></header>
    <div id="queueSlot"></div><div class="alert-slot"></div>
    <section class="hero-card">${next ? `<div class="row"><span>Your next ${KINDS[kindOf(config.businessType)].visit}</span><b>${next.status === 'Confirmed' ? 'Confirmed' : 'Waiting for our answer'}</b></div><h2>${esc(next.service_name)}</h2><p>${esc(dayWord(next.appointment_date))} at ${hhmm(next.appointment_time)}</p>
      <div class="row"><button type="button" class="btn btn-white" data-goto="book">Book another</button><button type="button" class="btn btn-ghost" data-goto="mybookings">See details</button></div>`
      : `<h2>${esc(config.tagline || KINDS[kindOf(config.businessType)].tagline)}</h2><p>Choose a service and a time that suits you.</p><div class="row"><button type="button" class="btn btn-white" data-goto="book">Book a service</button></div>`}</section>
    <section><h2>What would you like?</h2><div class="bubs six">${groups.slice(0, 8).map((g, i) => bubble(g, i, `data-cat="${esc(g.name)}"`)).join('')}</div>${groups.length > 6 ? '<button type="button" class="btn btn-soft see-all" data-all>See all services</button>' : ''}</section>
    <section class="tiles" aria-label="Quick ways">${last ? tile('braids', 'Book again', esc(last.service_name), 'gold', '', `data-again="${esc(last.service_id)}"`) : ''}${tile('calendar', soon, soon === 1 ? 'booking coming up' : 'bookings coming up', 'soft', 'mybookings')}${off('gallery') ? '' : tile('image', 'Our work', 'See photos and ideas', 'rose', 'gallery')}${off('news') ? '' : tile('tag', offers ? `${offers} offer${offers > 1 ? 's' : ''}` : 'News', offers ? 'running now' : 'and advice for you', 'blue', 'news')}</section>
    <div id="rewardSlot"></div>
    ${lead ? `<section class="z-special home-offer">${postCard(lead)}${posts.length > 1 ? `<button type="button" class="btn btn-soft" data-goto="news">See all offers and news</button>` : ''}</section>` : ''}
    ${reviewable.length ? `<section class="card z-special tint rate"><div><h2>How was your ${esc(reviewable[0].service_name.toLowerCase())}?</h2><p>Your review helps other people choose.</p></div><button type="button" class="btn btn-main" data-goto="review">Leave a review</button></section>` : ''}
    <section class="z-special hidden" id="homeWork"><h2>Our work</h2><div class="work"></div></section>
    <section class="card info"><h2>Visit us</h2><p>${ic('clock')}<span>${closed ? 'Closed today' : 'Open today'}${closed ? '' : `, ${esc(config.openingTime)} to ${esc(config.closingTime)}`}</span></p>
      <div class="row"><button type="button" class="btn btn-soft" data-goto="messages">Chat with us</button>${wa ? `<a class="btn btn-line" href="tel:+${wa}">Call us</a>` : ''}</div></section>`;
  if (lead) bindPosts(host, [lead]);
  queueCard($('#queueSlot')).catch(() => {});
  if (!off('rewards')) rewardsCard($('#rewardSlot')).catch(() => {});
  alertCard(host.querySelector('.alert-slot'), 'Know when we confirm your booking, and get a reminder before you come.');
  host.addEventListener('click', e => { const b = e.target.closest('[data-cat], [data-all]'); if (b) { bookCat = b.dataset.cat || ''; goTab('book'); } });
  if (!off('gallery')) api('/api/gallery').then(g => {
    const pics = g.filter(x => x.media_type !== 'video').slice(0, 6), box = $('#homeWork');
    if (!pics.length || !box) return;
    box.classList.remove('hidden');
    box.querySelector('.work').innerHTML = pics.map(x => `<button type="button" data-goto="gallery"><img loading="lazy" src="${esc(x.image_url)}" alt="${esc(x.title || 'Our work')}"></button>`).join('');
  }).catch(() => {});
}

let bookCat = '';
async function renderBook(host) {
  services = await api('/api/services');
  const card = s => `<button type="button" class="pick" data-s="${esc(s.id)}"><span class="bk-main"><strong>${esc(s.name)}</strong><span>${esc(s.description || '')}</span><span>About ${duration(s.duration)}</span>${s.offer_price != null ? `<span class="tagline">Offer. ${esc(untilText(s.offer_ends))}</span>` : ''}</span><strong class="price">${priceHtml(s)}</strong></button>`;
  host.innerHTML = `<p class="quiet lead">Tap a bubble to see the services and prices.</p>
    <div class="tools"><label class="find">${ic('search', 19)}<input id="boFind" type="search" placeholder="Search ${services.length} services" aria-label="Search services"></label></div>
    <div id="boBubs"></div><div id="boList" class="pick-list"></div>`;
  bubbleGrid($('#boBubs'), serviceGroups(services), { open: bookCat, label: 'Groups of services', onOpen: g => { bookCat = g; }, html: g => `<div class="pick-list">${services.filter(s => (s.category || 'Other') === g).map(card).join('')}</div>` });
  if (bookCat) host.querySelector('.bub[aria-expanded=true]')?.scrollIntoView({ block: 'start' });
  $('#boFind').addEventListener('input', () => {
    const q = $('#boFind').value.trim().toLowerCase(), list = q ? services.filter(s => `${s.name} ${s.category} ${s.description}`.toLowerCase().includes(q)) : [];
    $('#boBubs').classList.toggle('hidden', !!q);
    $('#boList').innerHTML = list.map(card).join('') || (q ? emptyBox('search', 'Nothing found', 'Try another word, for example braids or nails.') : '');
  });
  host.addEventListener('click', e => { const b = e.target.closest('[data-s]'); if (b) bookSheet(services.find(s => s.id === b.dataset.s)); });
}
// With `move`, the same sheet changes the time of a booking that exists
function bookSheet(s, move = null) {
  let days = [], day = '', time = '', open = '', workers = [], busy = [], worker = '';
  const about = () => move ? `Now ${dayWord(move.appointment_date).replace(/^T/, 't')} at ${hhmm(move.appointment_time)}` : `${priceHtml(s)}, about ${duration(s.duration)}${s.offer_price != null ? `. Offer price. ${esc(untilText(s.offer_ends))}` : ''}`;
  const box = openSheet(move ? 'Change the time' : 'Choose a time', `<form class="form book-form"><div class="chosen"><strong>${esc(s.name)}</strong><span id="boPrice">${about()}</span></div>
    <div id="boWho" class="hidden"></div>
    <div><span class="lab">Day</span><div class="days" id="boDays"></div></div>
    <div><span class="lab" id="boTimeLab">Time</span><p class="quiet" id="boNote" aria-live="polite">Looking for free times</p><div id="boTimes"></div><p class="quiet busy-note" id="boBusy" aria-live="polite"></p></div>
    ${move ? '' : `<div class="pair"><label>Your name<input name="who" required minlength="2" maxlength="100" value="${esc(user.fullName || '')}"></label><label>Phone number<input name="tel" type="tel" required value="${esc(user.phone || '')}"></label></div>
    <label>Notes, if any<textarea name="notes" rows="2" maxlength="500" placeholder="${esc(KINDS[kindOf(config.businessType)].notes)}"></textarea></label>`}
    ${move ? '' : '<div id="boReward"></div><div id="boPay"></div>'}<div class="feedback" id="boFb" aria-live="polite"></div><button type="submit" class="btn btn-main big">Book</button><p class="quiet">${!move ? 'We will confirm your booking.' : isDesk() ? 'The client is told in the app.' : 'We will confirm the new time.'}</p></form>`);
  const f = box.querySelector('form'), go = f.querySelector('[type=submit]'), here = () => f.isConnected;
  const label = () => { go.textContent = day && time ? `${move ? 'Move to' : 'Book'} ${dayWord(day)} at ${time}` : 'Choose a time'; busyNote(); };
  const name = () => workers.find(w => w.id === worker)?.name || '';
  const mins = v => { const [h, m] = v.split(':').map(Number); return h * 60 + m; };
  const isBusy = (w, d, v) => busy.some(b => b.worker === w && b.date === d && mins(v) < b.to && b.from < mins(v) + Number(s.duration));
  const allTimes = () => { const x = days.find(a => a.date === day); return x ? [...x.slots, ...(x.extra || [])] : []; };
  // Only workers who are free then can be chosen
  const isFree = w => !day || (time ? !isBusy(w.id, day, time) : allTimes().some(v => !isBusy(w.id, day, v)));
  const busyNote = () => {
    const off = move ? [] : workers.filter(w => !isFree(w)).map(w => w.name);
    $('#boBusy').textContent = off.length ? `${off.join(', ')} ${off.length === 1 ? 'is' : 'are'} busy with another client ${time ? 'at this time' : dayWord(day) === 'Today' ? 'now' : 'on this day'}.` : '';
  };
  const drawWho = () => {
    const el = $('#boWho'), can = workers.filter(isFree);
    if (!move && worker && !can.some(w => w.id === worker)) worker = '';
    el.classList.toggle('hidden', !workers.length);
    if (workers.length) el.innerHTML = `<span class="lab">Who should serve you?</span><div class="chips scroll">${[{ id: '', name: 'Anyone' }, ...can].map(w => `<button type="button" data-w="${esc(w.id)}" aria-pressed="${w.id === worker}">${esc(w.name)}${w.onDuty ? ' <i class="live-dot" title="At work now"></i>' : ''}</button>`).join('')}</div>`;
  };
  const pickDay = d => {
    day = d; time = ''; drawWho(); label();
    const all = days.find(a => a.date === d), open1 = l => (l || []).filter(v => !worker || !isBusy(worker, d, v)), x = { ...all, slots: open1(all.slots), extra: open1(all.extra) };
    f.querySelectorAll('[data-d]').forEach(b => b.setAttribute('aria-pressed', b.dataset.d === d));
    const w = dayWord(d);
    $('#boTimeLab').textContent = w === 'Today' ? 'Time today' : w === 'Tomorrow' ? 'Time tomorrow' : `Time on ${w}`;
    const block = (title, l) => l.length ? `${title ? `<p class="times-lab">${title}</p>` : ''}<div class="times">${l.map(v => `<button type="button" data-t="${v}">${v}</button>`).join('')}</div>` : '';
    const more = x.extra || [];
    $('#boTimes').innerHTML = x.closed ? `<p class="quiet">${x.note ? `We are closed on this day: ${esc(x.note)}.` : 'We are usually closed on this day.'} Ask for a time and we will tell you if we can serve you.</p>${block('', more)}`
      : block(more.length && x.slots.length ? 'When we are open' : '', x.slots) + (more.length ? `<p class="quiet">${x.slots.length ? 'You can also ask for a time' : 'The times left today are'} outside our usual hours. We will tell you if we can serve you.</p>` : '') + block('Before we open', more.filter(v => v < open)) + block('Later in the day', more.filter(v => v >= open));
  };
  // Opens on the first day that really has a free time, never on an empty one
  const load = async keep => {
    try {
      const r = await api(`/api/availability/days?${move ? `booking=${encodeURIComponent(move.id)}` : `service=${encodeURIComponent(s.id)}`}`);
      if (!here()) return;
      workers = r.workers || []; busy = r.busy || [];
      if (move) worker = r.mine || '';
      else if (!workers.some(w => w.id === worker)) worker = '';
      days = r.days; open = r.openingTime;
      const any = d => d.slots.length + (d.extra || []).length;
      const first = days.find(d => d.slots.length) || days.find(any);
      $('#boDays').innerHTML = days.filter(d => !d.closed || any(d)).map(d => { const x = shortDay(d.date); return `<button type="button" data-d="${d.date}" ${any(d) ? '' : 'disabled'}><span>${d.date === r.today ? 'Today' : x.w.slice(0, 3)}</span><strong>${x.n}</strong><span>${any(d) ? x.m : d.date === r.today ? 'No time' : 'Full'}</span></button>`; }).join('');
      const note = $('#boNote');
      if (!first) { note.textContent = 'There is no free time in the next 30 days. Please send us a message.'; $('#boTimes').innerHTML = ''; return; }
      const t0 = days[0];
      note.textContent = t0.slots.length || first === t0 ? '' : `${t0.closed ? 'We are closed today.' : 'There is no time left in our usual hours today.'} The next open day is ${dayWord(first.date) === 'Tomorrow' ? 'tomorrow' : dayWord(first.date)}.${any(t0) ? ' You can still tap Today to ask for a late time.' : ''}`;
      const kept = keep && days.find(d => d.date === keep);
      pickDay(kept && any(kept) ? keep : first.date);
      f.querySelector('[data-d][aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } catch (e) {
      if (!here()) return;
      $('#boNote').innerHTML = `${esc(e.message)} <button type="button" class="link" id="boAgain">Try again</button>`;
    }
  };
  f.addEventListener('click', e => {
    const d = e.target.closest('[data-d]'), x = e.target.closest('[data-t]'), w = e.target.closest('[data-w]');
    if (w) { const was = time; worker = w.dataset.w; pickDay(day); if (was) f.querySelector(`[data-t="${was}"]`)?.click(); }
    if (e.target.id === 'boAgain') load();
    if (d) { $('#boNote').textContent = ''; pickDay(d.dataset.d); }
    if (x) { time = x.dataset.t; drawWho(); f.querySelectorAll('[data-t]').forEach(b => b.setAttribute('aria-pressed', b === x)); feedback($('#boFb'), ''); label(); }
  });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    if (!day || !time) { feedback($('#boFb'), 'Choose a day and a time first.', true); $('#boDays').scrollIntoView({ block: 'center' }); return; }
    go.disabled = true;
    try {
      if (move) {
        const o = await api(`/api/${isDesk() ? 'admin' : 'my'}/bookings/${encodeURIComponent(move.id)}/move`, { method: 'PATCH', body: JSON.stringify({ date: day, time }) });
        closeSheet(); toast(isDesk() ? `Moved. ${o.clientNotified ? 'The client was told in the app.' : 'Call the client to tell them.'}` : 'Time changed. We will confirm it.');
        return loadDashTab(currentTab);
      }
      const d = await api('/api/bookings', { method: 'POST', body: JSON.stringify({ name: f.who.value.trim(), phone: f.tel.value.trim(), service: s.id, date: day, time, worker, price: priceNow(s), reward: f.reward?.value || '', notes: f.notes.value.trim() }) });
      closeSheet(); goTab('mybookings'); const dep = f.payhow?.value === 'now' && d.booking;
      showSuccess(d, `${s.name}, ${dayWord(day)} at ${time}${worker ? `, with ${name()}` : ''}.${d.booking?.outside_hours ? ' This is outside our usual hours, so please wait for our answer before you come.' : ''}`);
      if (dep) { $('#successModal').classList.add('hidden'); toast('Booked. Now pay your deposit.'); clientPay({ ...d.booking, status: 'Requested', payments: [], paid: 0 }); }
    } catch (err) {
      if (err.code === 'price') {
        services = await api('/api/services').catch(() => services);
        const fresh = services.find(x => x.id === s.id);
        if (fresh) { Object.assign(s, { offer_price: undefined, offer_ends: undefined }, fresh); $('#boPrice').innerHTML = about(); label(); }
      }
      if (err.code === 'reward') await loadRewards();
      if (err.code === 'time' || err.code === 'worker') await load(day);
      feedback($('#boFb'), err.message, true);
    } finally { go.disabled = false; }
  });
  label();
  load();
  // Rewards the client can use now
  let gifts = [];
  const afterGift = () => { const g = gifts.find(x => x.id === f.reward?.value), p = priceNow(s); return g ? p - Math.min(p, g.pct ? Math.floor(p * g.pct / 100) : g.amount) : p; };
  const loadRewards = async () => {
    gifts = (await api('/api/my/rewards').catch(() => ({ list: [] }))).list;
    const el = $('#boReward');
    if (!el || !here()) return;
    el.innerHTML = gifts.length ? `<label>Use a reward?<select name="reward">${gifts.map(g => `<option value="${esc(g.id)}">${esc(g.worth)}, ${esc(g.why.toLowerCase())}</option>`).join('')}<option value="">Not this time</option></select></label><p class="pay-sum" id="boAfter" aria-live="polite"></p>` : '';
    drawGift();
  };
  const drawGift = () => { const el = $('#boAfter'); if (el) el.textContent = `You pay ${money(afterGift())}`; drawPay(); };
  f.addEventListener('change', e => { if (e.target.name === 'reward') drawGift(); });
  if (!move && user.role === 'client' && !off('rewards')) loadRewards();
  let paysNow = false;
  if (!move && user.role !== 'admin' && !off('payapp')) loadWays().then(() => { paysNow = true; drawPay(); });
  function drawPay() {
    const dep = paysNow && depositOf(afterGift()), el = $('#boPay');
    if (!el || !here()) return;
    if (!dep || !phoneWays().length) { el.innerHTML = ''; return; }
    el.innerHTML = `<fieldset><legend>How will you pay?</legend><div class="checks"><label><input type="radio" name="payhow" value="salon" checked><span>At the salon</span></label><label><input type="radio" name="payhow" value="now"><span>Deposit of ${money(dep)} now, by M-Pesa</span></label></div></fieldset>`;
  }
}

// ================= OFFERS AND NEWS =================
function postCard(p, tools = '') {
  const deal = p.kind === 'offer' && p.offer_price != null && p.service_name, book = deal && p.service_active;
  return `<article class="post" data-post="${esc(p.id)}">${p.image_url ? `<img loading="lazy" src="${esc(p.image_url)}" alt="">` : ''}<div class="post-in">
    <p class="post-top"><b>${p.kind === 'offer' ? 'Offer' : 'News'}</b><span>${p.ends_on && p.kind === 'offer' ? esc(untilText(p.ends_on)) : esc(dayWord(p.starts_on))}</span></p>
    <h3>${esc(p.title)}</h3>${p.body ? `<p class="post-body">${esc(p.body)}</p>` : ''}
    ${deal ? `<p class="deal"><span>${esc(p.service_name)}</span> <strong>${priceHtml({ price: p.service_price, offer_price: p.offer_price })}</strong></p>` : ''}
    ${tools || (book ? `<button type="button" class="btn btn-main" data-offer="${esc(p.service_id)}">Book now</button>` : p.kind === 'offer' ? '<button type="button" class="btn btn-main" data-goto="book">Choose a service</button>' : '')}</div></article>`;
}
function bindPosts(host, shown) {
  host.addEventListener('click', e => {
    const b = e.target.closest('[data-offer]'), s = b && services.find(x => x.id === b.dataset.offer);
    if (s) bookSheet(s); else if (b) toast('That service is not available now.');
  });
  const fresh = shown.filter(p => !p.seen).map(p => p.id);
  if (fresh.length) api('/api/posts/seen', { method: 'POST', body: JSON.stringify({ ids: fresh }) }).then(checkUnread).catch(() => {});
}
async function renderNews(host) {
  const [posts, list] = await Promise.all([api('/api/posts'), api('/api/services')]);
  services = list;
  const part = (kind, title) => { const l = posts.filter(p => p.kind === kind); return l.length ? `<h2>${title}</h2><div class="posts">${l.map(p => postCard(p)).join('')}</div>` : ''; };
  host.innerHTML = part('offer', 'Offers for you') + part('news', 'News') || emptyBox('tag', 'No offers today', 'When we have a new offer or good advice, you see it here first.', '<button type="button" class="btn btn-main" data-goto="book">Book a service</button>');
  bindPosts(host, posts);
}
// Makes a phone photo small enough to load fast
async function shrinkPhoto(file, max = 1400) {
  const img = new Image(), url = URL.createObjectURL(file);
  try {
    img.src = url;
    await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error()), 'image/jpeg', .85));
  } catch { throw new Error('That photo could not be opened. Try another one.'); }
  finally { URL.revokeObjectURL(url); }
}
async function renderAdminPosts(host) {
  const [{ today, clients, posts }, svc] = await Promise.all([api('/api/admin/posts'), api('/api/admin/services')]);
  $('#dashTools').innerHTML = '<button type="button" class="btn btn-main" id="addPost">New offer or news</button>';
  const say = p => ({ live: 'Clients can see it now', waiting: `Starts ${dayWord(p.starts_on) === 'Tomorrow' ? 'tomorrow' : dayWord(p.starts_on)}`, ended: `Ended ${shortDay(p.ends_on || p.starts_on).n} ${shortDay(p.ends_on || p.starts_on).m}`, stopped: 'You stopped it' })[p.state];
  const card = p => postCard(p, `<p class="post-nums"><strong>${esc(say(p))}</strong><span>Seen by ${p.seen_by} of ${clients} client${clients === 1 ? '' : 's'}${p.kind === 'offer' && p.service_id ? `, ${p.booked} booked` : ''}</span></p>
    <div class="row"><button type="button" class="btn btn-soft" data-edit="${esc(p.id)}">Edit</button>${moreMenu(p.title, [p.state === 'ended' ? '' : `<button type="button" data-show="${esc(p.id)}" data-to="${p.state === 'stopped'}">${p.state === 'stopped' ? 'Show it again' : 'Stop showing it'}</button>`, `<button type="button" class="bad" data-del="${esc(p.id)}">Delete for ever</button>`])}</div>`);
  const part = (states, title) => { const l = posts.filter(p => states.includes(p.state)); return l.length ? `<h2>${title}</h2><div class="posts">${l.map(card).join('')}</div>` : ''; };
  host.innerHTML = part(['live'], 'Showing now') + part(['waiting'], 'Starting later') + part(['stopped', 'ended'], 'Finished') || emptyBox('tag', 'Nothing here yet', 'Write an offer, some advice or an announcement, and every client sees it in the app.');
  const groups = [...new Set(svc.map(s => s.category || 'Other'))].sort();
  const edit = p => {
    const box = openSheet(p ? 'Edit' : 'New offer or news', `<form class="form" id="postForm">
      <fieldset><legend>What is it?</legend><div class="checks"><label><input type="radio" name="kind" value="offer" ${p?.kind === 'news' ? '' : 'checked'}><span>Offer</span></label><label><input type="radio" name="kind" value="news" ${p?.kind === 'news' ? 'checked' : ''}><span>News or advice</span></label></div></fieldset>
      <label>Title<input name="title" required minlength="3" maxlength="80" value="${esc(p?.title || '')}" placeholder="Holiday braids offer"></label>
      <label>Message<textarea name="body" rows="3" maxlength="1000">${esc(p?.body || '')}</textarea></label>
      <div class="only-offer pair"><label>Service<select name="service_id"><option value="">Any service, no special price</option>${groups.map(c => `<optgroup label="${esc(c)}">${svc.filter(s => (s.active || s.id === p?.service_id) && (s.category || 'Other') === c).map(s => `<option value="${esc(s.id)}" ${p?.service_id === s.id ? 'selected' : ''}>${esc(s.name)}, ${priceText(s.price)}</option>`).join('')}</optgroup>`).join('')}</select></label>
        <label class="only-price">Offer price (${esc(config.currency)})<input name="offer_price" type="number" inputmode="numeric" min="0" step="1" value="${p?.offer_price ?? ''}"></label></div>
      <p class="quiet only-price" id="dealNote"></p>
      <div class="pair"><label>First day<input name="starts_on" type="date" required value="${esc(p?.starts_on || today)}"></label><label><span id="endLab">Last day</span><input name="ends_on" type="date" value="${esc(p ? p.ends_on || '' : addDays(today, 7))}"></label></div>
      <label>Photo, if you want one<input type="file" name="photo" accept="image/*"></label>
      ${p?.image_url ? '<label class="tickbox"><input type="checkbox" name="no_image"> Remove the photo it has now</label>' : ''}
      ${p ? '' : '<label class="tickbox"><input type="checkbox" name="alert" checked> Send an alert to clients who turned alerts on</label>'}
      <div class="feedback" id="postFb" aria-live="polite"></div>
      <button type="submit" class="btn btn-main big">${p ? 'Save' : 'Put it in the app'}</button></form>`);
    const f = box.querySelector('form'), hide = (q, on) => f.querySelectorAll(q).forEach(x => x.classList.toggle('hidden', on));
    const draw = () => {
      const offer = f.kind.value === 'offer', s = svc.find(x => x.id === f.service_id.value), n = Number(f.offer_price.value);
      hide('.only-offer', !offer); hide('.only-price', !offer || !s);
      f.ends_on.required = offer; $('#endLab').textContent = offer ? 'Last day' : 'Last day, if any'; f.ends_on.min = f.starts_on.value;
      f.offer_price.required = offer && !!s;
      if (s) $('#dealNote').textContent = f.offer_price.value === '' ? `The normal price is ${priceText(s.price)}.` : n < s.price ? `Clients save ${money(s.price - n)}. The normal price is ${priceText(s.price)}.` : `Write a price lower than ${priceText(s.price)}.`;
    };
    f.addEventListener('input', () => { feedback($('#postFb'), ''); draw(); });
    f.addEventListener('change', e => { if (e.target.name === 'kind' && !p) f.ends_on.value = e.target.value === 'offer' ? addDays(f.starts_on.value || today, 7) : ''; draw(); });
    draw();
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const b = f.querySelector('[type=submit]'), was = b.textContent;
      b.disabled = true; b.textContent = 'Saving';
      try {
        const fd = new FormData();
        ['kind', 'title', 'body', 'service_id', 'offer_price', 'starts_on', 'ends_on'].forEach(k => fd.append(k, f[k].value));
        if (f.alert?.checked) fd.append('alert', '1');
        if (f.no_image?.checked) fd.append('no_image', '1');
        if (f.photo.files[0]) fd.append('file', await shrinkPhoto(f.photo.files[0]), 'photo.jpg');
        const r = await fetch('/api/admin/posts' + (p ? '/' + encodeURIComponent(p.id) : ''), { method: 'POST', body: fd, credentials: 'same-origin' });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || 'It was not saved. Try again.');
        closeSheet(); toast(f.starts_on.value > today ? `Saved. It starts ${dayWord(f.starts_on.value)}.` : 'Saved. Clients can see it now.'); loadDashTab('offers');
      } catch (err) { feedback($('#postFb'), err.message, true); b.disabled = false; b.textContent = was; }
    });
  };
  $('#addPost').addEventListener('click', () => edit(null));
  host.addEventListener('click', async e => {
    const ed = e.target.closest('[data-edit]'), sh = e.target.closest('[data-show]'), de = e.target.closest('[data-del]');
    if (ed) return edit(posts.find(p => p.id === ed.dataset.edit));
    if (!sh && !de) return;
    if (de && !confirm('Delete this for ever? Clients who already booked keep their price.')) return;
    try {
      if (sh) await api(`/api/admin/posts/${encodeURIComponent(sh.dataset.show)}`, { method: 'PATCH', body: JSON.stringify({ active: sh.dataset.to === 'true' }) });
      else await api(`/api/admin/posts/${encodeURIComponent(de.dataset.del)}`, { method: 'DELETE' });
      toast(de ? 'Deleted' : sh.dataset.to === 'true' ? 'Clients can see it again' : 'Stopped. Clients no longer see it.'); loadDashTab('offers');
    } catch (err) { toast(err.message); }
  });
}

async function renderMyBookings(host) {
  const [rows] = await Promise.all([api('/api/my/bookings'), loadWays()]);
  const t = todayLocal(), isNext = b => ['Requested', 'Confirmed'].includes(b.status) && String(b.appointment_date).slice(0, 10) >= t;
  const next = rows.filter(isNext).reverse(), past = rows.filter(b => !isNext(b));
  const canPay = b => phoneWays().length && (['Requested', 'Confirmed'].includes(b.status) || (b.status === 'Completed' && b.counted)) && b.price > b.payments.filter(p => p.status !== 'cancelled').reduce((n, p) => n + p.amount, 0);
  const card = b => { const s = shortDay(b.appointment_date); return `<article class="mine-card ${isNext(b) ? '' : 'past'}"><div class="date"><span>${s.m}</span><strong>${s.n}</strong></div><div class="bk-main"><strong>${esc(b.service_name)}</strong><span>${esc(dayWord(b.appointment_date))} at ${hhmm(b.appointment_time)}</span><span>${priceHtml(b.full_price != null ? { price: b.full_price, offer_price: b.price } : b)}</span>${b.worker_name ? `<span>With ${esc(b.worker_name)}</span>` : ''}${payInfo(b)}${pill(b.status).replace('To confirm', 'Waiting for our answer').replace('Did not come', 'Missed')}</div>${isNext(b) && !b.queue_state ? `<div class="mine-act"><button type="button" class="btn btn-soft" data-move="${esc(b.id)}">Change time</button><button type="button" class="btn btn-line" data-cancel="${esc(b.id)}">Cancel</button></div>` : ''}${canPay(b) || b.payments.some(p => p.receipt) ? `<div class="mine-act pays">${canPay(b) ? `<button type="button" class="btn btn-main" data-pay="${esc(b.id)}">Pay now</button>` : ''}${b.payments.filter(p => p.receipt).map(p => `<button type="button" class="btn btn-soft" data-receipt="${esc(p.id)}">Receipt ${esc(p.receipt)}</button>`).join('')}</div>` : ''}</article>`; };
  host.innerHTML = rows.length ? `${next.length ? `<h2>Coming up</h2>${next.map(card).join('')}` : ''}${past.length ? `<h2>Past</h2>${past.map(card).join('')}` : ''}<button type="button" class="btn btn-main big" data-goto="book">Book a service</button>`
    : emptyBox('calendar', 'No bookings yet', 'Choose a service and a time that suits you.', '<button type="button" class="btn btn-main" data-goto="book">Book a service</button>');
  host.addEventListener('click', async e => {
    const py = e.target.closest('[data-pay]'), rc = e.target.closest('[data-receipt]');
    if (py) return clientPay(rows.find(r => r.id === py.dataset.pay));
    if (rc) return receiptSheet(rc.dataset.receipt);
    const b = e.target.closest('[data-cancel]'), mv = e.target.closest('[data-move]');
    if (mv) { const x = rows.find(r => r.id === mv.dataset.move); return bookSheet({ id: '', name: x.service_name, price: x.price, duration: x.duration }, x); }
    if (!b || !confirm('Cancel this booking?')) return;
    try { await api(`/api/my/bookings/${encodeURIComponent(b.dataset.cancel)}/cancel`, { method: 'PATCH' }); toast('Booking cancelled'); loadDashTab('mybookings'); } catch (err) { toast(err.message); }
  });
}

async function renderClientGallery(host) {
  const rows = await api('/api/gallery');
  $('#dashTitle').textContent = 'Our work';
  host.innerHTML = `<div class="gallery-grid">${rows.map(g => galleryCardHtml(g)).join('') || emptyBox('image', 'Our best work is coming here', 'Soon you will find ideas for your next look.', '<button type="button" class="btn btn-main" data-goto="book">See our services</button>')}</div>`;
  bindGalleryCardActions(host);
}

async function renderClientReview(host) {
  const [visits, live] = await Promise.all([api('/api/my/reviewable'), api('/api/reviews')]);
  host.innerHTML = `${visits.length ? `<form id="reviewForm" class="card form"><h2>How was your visit?</h2>
      <label>Which visit?<select name="bookingId">${visits.map(v => `<option value="${esc(v.id)}">${esc(v.service_name)}, ${esc(niceDate(v.appointment_date))}</option>`).join('')}</select></label>
      <fieldset class="rating"><legend>Your stars</legend><div>${[5, 4, 3, 2, 1].map(n => `<input type="radio" name="rating" id="st${n}" value="${n}" required><label for="st${n}"><span class="sr">${n} star${n > 1 ? 's' : ''}</span>★</label>`).join('')}</div></fieldset>
      <label>What would you tell others?<textarea name="comment" rows="3" maxlength="500"></textarea></label>
      <button type="submit" class="btn btn-main big">Send review</button></form>` : ''}
    ${live.length ? `<h2>What clients say</h2><div class="reviews-grid">${live.map(r => `<article class="review">${stars(r.rating)}<p>${esc(r.comment || 'Great experience.')}</p><strong>${esc(r.customer_name)}</strong></article>`).join('')}</div>` : visits.length ? '' : emptyBox('star', 'Be the first to review', 'After your visit you can tell others how it was.', '<button type="button" class="btn btn-main" data-goto="book">Book a service</button>')}`;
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
    <div class="stack"><div id="cardSlot" class="stack"></div><section class="card"><h2>Recovery code</h2><p class="quiet">It lets you make a new password if you forget yours.</p><button type="button" class="btn btn-soft" id="dashCode">Show my recovery code</button></section>
      <form class="card form" id="passForm"><h2>Change password</h2><label>Current password<input name="currentPassword" type="password" required autocomplete="current-password"></label><label>New password<input name="newPassword" type="password" required minlength="8" autocomplete="new-password"></label><button type="submit" class="btn btn-soft">Change password</button></form>
      <section class="card" id="alertBox"></section>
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
  alertSettings($('#alertBox'));
  if (user.role === 'client' && !off('mycard')) myCard($('#cardSlot')).catch(() => {});
}
async function signOut() {
  await Alerts.off().catch(() => {}); // the next person on this device must not see these alerts
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  user = null; unreadSeen = pendingSeen = null;
  closeDash();
  setAppMode('app');
  switchAuthTab('login');
  $('#bookingForm').reset();
  history.replaceState({}, '');
  window.scrollTo(0, 0);
  toast('Signed out');
}

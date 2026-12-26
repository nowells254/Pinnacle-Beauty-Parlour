'use strict';
// ---------------------------------------------------------------------------
// DESK: the queue, walk-ins, a worker's own page, the poster and alerts
// ---------------------------------------------------------------------------

const isDesk = () => !!user && ['admin', 'reception'].includes(user.role);
// What the owner switched on for this person. off() is for things everybody has in their own account.
const can = key => !!user && (user.role === 'admin' || (user.can || []).includes(key));
const off = key => !!user && (user.no || []).includes(key);
const homeTab = () => { const t = { admin: 'overview', reception: 'queue', staff: 'work' }[user?.role] || 'home'; return canOpen(t) ? t : navOf().flatMap(g => g[1])[0][0]; };
const agoText = t => { const m = Math.max(0, Math.round((Date.now() - new Date(t)) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const doesIt = (w, s) => w.cats.includes(s.category) || w.svcs.includes(s.id);

// Loads again every few seconds, but never while the person is choosing something
function keepFresh(host, every, load) {
  const id = setInterval(() => {
    if (!host.isConnected) return clearInterval(id);
    if (document.hidden || host.querySelector('details[open]') || host.contains(document.activeElement) && document.activeElement.matches('select, input')) return;
    load().catch(() => {});
  }, every);
}

// ---- A clock that runs on every screen from the moment the worker taps Start until they tap Finished ----
let clockGap = 0; // how much this device's clock differs from the salon's
const spell = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
const timerText = el => {
  const s = Math.max(0, Math.floor((Date.now() + clockGap - Number(el.dataset.since)) / 1000)), p = n => String(n).padStart(2, '0'), over = Math.floor(s / 60) - Number(el.dataset.plan);
  el.classList.toggle('late', over >= 1);
  return `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}${over >= 1 ? `, ${spell(over)} over` : ''}`;
};
const timer = (since, plan) => `<b class="timer" data-since="${new Date(since).getTime()}" data-plan="${Number(plan) || 0}">0:00:00</b>`;
const runTimers = () => $$('.timer[data-since]').forEach(el => { const t = timerText(el); if (el.textContent !== t) el.textContent = t; });
setInterval(runTimers, 1000);
new MutationObserver(runTimers).observe(document.body, { childList: true, subtree: true });
const setClock = d => { if (d.now) clockGap = d.now - Date.now(); };
const took = b => b.served_at && (b.work_done_at || b.finished_at) ? Math.max(0, Math.round((new Date(b.work_done_at || b.finished_at) - new Date(b.served_at)) / 60000)) : null;
const tookText = b => { const m = took(b); return m === null ? '' : `Took ${spell(m)}, planned ${spell(Number(b.duration))}`; };
const freeNow = (w, minutes, mins) => !w.with.length && !w.spans.some(([a, z]) => a < mins + minutes && mins < z);

// ================= THE QUEUE (owner and receptionist) =================
async function renderQueue(host) {
  let q = null, sig = '';
  services = await api('/api/services');
  $('#dashTools').innerHTML = `${user.role === 'admin' ? '<button type="button" class="btn btn-line" id="doorPoster">Door poster</button>' : ''}<button type="button" class="btn btn-main" id="addWalk">Add a walk-in</button>`;
  $('#doorPoster')?.addEventListener('click', openPoster);
  const line = (b, i, act, sub) => `<article class="bk q" data-id="${esc(b.id)}">
      <div class="date">${i === '' ? `<strong class="q-time">${hhmm(b.appointment_time)}</strong>` : `<strong>${i}</strong>`}</div>
      <div class="bk-main"><strong>${esc(b.customer_name)}</strong><span>${esc(b.service_name)}, ${duration(b.duration)}</span><span>${sub}</span>${allergyTag(b)}${b.notes ? `<em>${esc(b.notes)}</em>` : ''}</div>
      <div class="bk-act">${act}</div></article>`;
  const kind = b => b.walk_in ? 'Walk-in' : `Booked for ${hhmm(b.appointment_time)}`;
  const withWho = b => b.worker_name ? `, ${b.worker_asked ? 'asked for' : 'with'} ${esc(b.worker_name)}` : '';
  const step = (s, label, cls = 'btn-main') => `<button type="button" class="btn ${cls}" data-step="${s}">${label}</button>`;
  const item = (s, label, bad) => `<button type="button" ${bad ? 'class="bad"' : ''} data-step="${s}">${label}</button>`;
  const step2 = (s, label) => item(s, label);
  // The desk only confirms the payment. Starting and finishing belong to the worker.
  const due = b => b.price > b.paid && can('pay') ? (b.sent ? '<button type="button" class="btn btn-main" data-goto="money">Check payment</button>' : '<button type="button" class="btn btn-main" data-topay>Confirm payment</button>') : '';
  const contact = b => [cardBtn(b), b.phone && `<a href="tel:${esc(b.phone)}">Call</a>`];
  const draw = () => {
    const part = (title, list, empty, row) => `<section class="card rows"><h2>${title} <b class="count">${list.length}</b></h2>${list.map(row).join('') || `<p class="quiet">${empty}</p>`}</section>`;
    host.innerHTML = `<section class="tiles still" aria-label="In numbers">${tile('queue', q.waiting.length, 'in the queue', 'main', '', 'disabled')}${tile('chair', q.serving.length, 'being served', 'blue', '', 'disabled')}${tile('people', q.team.filter(w => w.onDuty && !w.job).length, 'free workers', 'green', '', 'disabled')}${tile('check', q.done.length, 'finished today', 'gold', '', 'disabled')}</section><div class="two queue"><div class="stack">
      ${q.asks.length ? part('Bookings to confirm', q.asks, '', b => line(b, '', step('yes', 'Confirm') + moreMenu(b.customer_name, [step2('arrive', 'Confirm, already here'), ...contact(b), item('no', 'Cancel booking', true)]), `For today${withWho(b)}`)) : ''}
      ${part('Being served', q.serving, 'Nobody is being served now.', b => line(b, '', due(b) + moreMenu(b.customer_name, [item('back', 'Started by mistake'), user.role === 'admin' && b.price <= b.paid && item('finish', 'Finish for the worker'), ...contact(b)]), `${b.worker_name ? `With ${esc(b.worker_name)}` : 'No worker chosen'}. ${b.work_done_at ? `Work done. ${tookText(b)}` : `Working for ${timer(b.served_at, b.duration)}, planned ${duration(b.duration)}`}. ${b.price > b.paid ? `<b class="same">${b.sent ? 'Payment sent, please check it' : 'Payment not confirmed'}: ${money(b.sent || b.price - b.paid)}</b>` : 'Paid'}`))}
      ${part('In the queue', q.waiting, 'Nobody is in the queue.', (b, i) => line(b, b.no, (b.here ? (b.worker_id ? '' : step('give', 'Choose a worker', 'btn-soft')) : step('arrive', 'Arrived', 'btn-soft')) + moreMenu(b.customer_name, [(!b.here || b.worker_id) && item('give', b.worker_id ? 'Change the worker' : 'Choose a worker'), i > 0 && item('up', 'Move up'), i < q.waiting.length - 1 && item('down', 'Move down'), ...contact(b), b.here && !b.walk_in && item('back', 'Not here yet'), b.here && item('left', 'Left without service', true), !b.here && hhmm(b.appointment_time) <= clockNow(q.mins) && item('missed', 'Did not come', true)]), `${kind(b)}${b.worker_name ? withWho(b) : ', no worker yet'}. ${b.here ? `Here, waiting ${agoText(b.arrived_at)}` : 'Not here yet'}`))}
      ${part('Finished today', q.done, 'Nobody yet.', b => line(b, '', b.price > b.paid ? '<button type="button" class="btn btn-main" data-topay>Confirm payment</button>' : '', `${b.worker_name ? `By ${esc(b.worker_name)}, f` : 'F'}inished at ${clockTime(b.finished_at)}. ${tookText(b) ? tookText(b) + '. ' : ''}${b.price > b.paid ? `Left to pay: ${money(b.price - b.paid)}` : 'Paid'}`))}
          ${q.coming.length ? `<section class="card rows"><h2>Queue for the next days <b class="count">${q.coming.length}</b></h2>${q.coming.slice(0, 40).map(b => line(b, b.no, '', `${dayWord(b.appointment_date)} at ${hhmm(b.appointment_time)}${b.worker_name ? withWho(b) : ', no worker yet'}`)).join('')}</section>` : ''}</div><section class="card"><h2>Workers</h2>${q.team.length ? q.team.map(w => `<div class="duty">${avatarHtml(w.name, w.avatarUrl, 40)}<span class="bk-main"><strong>${esc(w.name)}</strong>${w.job ? `<span>With ${esc(w.job.client)}: ${esc(w.job.service)}</span><span>${timer(w.job.since, w.job.plan)} of ${duration(w.job.plan)}</span>` : `<span>${w.onDuty ? 'At work, free' : 'Not at work'}</span>`}</span><button type="button" class="switch" role="switch" aria-checked="${w.onDuty}" aria-label="${esc(w.name)} is at work" data-duty="${esc(w.id)}"><i></i></button></div>`).join('') : `<p class="quiet">No workers yet.${user.role === 'admin' ? ' Add them under Staff.' : ''}</p>`}</section></div>`;
  };
  const load = async () => {
    const d = await api('/api/desk/queue'), s = JSON.stringify({ ...d, now: 0, mins: Math.floor(d.mins / 2), team: d.team.map(w => ({ ...w, spans: 0 })) });
    setClock(d);
    if (s === sig || !host.isConnected) return;
    q = d; sig = s; draw();
  };
  await load();
  keepFresh(host, 6000, load);

  const whoSheet = b => {
    const svc = services.find(s => s.id === b.service_id) || { id: b.service_id, category: '' };
    const good = q.team.filter(w => doesIt(w, svc)), others = q.team.filter(w => !good.includes(w));
    const ok = w => b.worker_id === w.id || (b.here ? freeNow(w, Number(b.duration), q.mins) : !w.spans.some(([x, z]) => { const [h, m] = hhmm(b.appointment_time).split(':').map(Number); return x < h * 60 + m + Number(b.duration) && h * 60 + m < z; }));
    const opt = w => `<label class="who"><input type="radio" name="w" value="${esc(w.id)}" ${b.worker_id === w.id ? 'checked' : ''} ${ok(w) ? '' : 'disabled'}><span><strong>${esc(w.name)}</strong> <small>${w.job ? `With ${esc(w.job.client)} now` : !ok(w) ? 'Has another client then' : w.onDuty ? 'At work, free' : 'Not at work'}</small></span></label>`;
    const sort = l => [...l].sort((x, y) => (ok(y) - ok(x)) || (y.onDuty - x.onDuty));
    const box = openSheet(`Who should serve ${firstName(b.customer_name)}?`, `<form class="form">${b.worker_asked ? `<p class="quiet">${esc(firstName(b.customer_name))} asked for ${esc(b.worker_name || 'a worker who has left')}.</p>` : ''}
      ${good.length ? `<div class="whos">${sort(good).map(opt).join('')}</div>` : ''}${others.length ? `<details class="fold" ${good.length ? '' : 'open'}><summary>Other workers</summary><div class="whos">${sort(others).map(opt).join('')}</div></details>` : ''}
      <label class="who"><input type="radio" name="w" value="" ${b.worker_id ? '' : 'checked'}><span><strong>Anyone</strong> <small>The next free worker takes them</small></span></label>
      <p class="quiet">The worker taps Start in their own app.</p><button type="submit" class="btn btn-main big">Save</button></form>`);
    box.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      const v = e.target.querySelector('[name=w]:checked')?.value || '';
      try { await api(`/api/admin/bookings/${encodeURIComponent(b.id)}/worker`, { method: 'PATCH', body: JSON.stringify({ worker: v }) }); closeSheet(); toast(v ? 'The worker was told' : 'Open for any worker'); } catch (err) { toast(err.message); }
      load().catch(() => {});
    });
  };
  const go = async (b, s, more = {}) => {
    try {
      const state = { missed: 'Missed', yes: 'Confirmed', no: 'Cancelled' }[s];
      if (state) await api(`/api/admin/bookings/${encodeURIComponent(b.id)}`, { method: 'PATCH', body: JSON.stringify({ status: state }) });
      else await api(`/api/desk/queue/${encodeURIComponent(b.id)}`, { method: 'PATCH', body: JSON.stringify({ step: s, ...more }) });
      const n = firstName(b.customer_name);
      toast({ yes: `Confirmed. ${n} is in the queue.`, no: 'Booking cancelled', arrive: `${n} is in the queue`, finish: `${n} is finished`, left: `${n} was taken out of the queue`, missed: `${n} did not come` }[s] || 'Changed');
    } catch (e) { toast(e.message); }
    checkUnread();
    await load().catch(() => {});
  };
  host.addEventListener('click', async e => {
    const tp = e.target.closest('[data-topay]');
    if (tp) return paySheet([...q.serving, ...q.done].find(x => x.id === tp.closest('[data-id]').dataset.id), load);
    const st = e.target.closest('[data-step]'), du = e.target.closest('[data-duty]');
    if (du) {
      const w = q.team.find(x => x.id === du.dataset.duty);
      du.disabled = true;
      try { await api(`/api/desk/team/${encodeURIComponent(w.id)}/duty`, { method: 'PATCH', body: JSON.stringify({ on: !w.onDuty }) }); } catch (err) { toast(err.message); }
      return load();
    }
    if (!st) return;
    const id = st.closest('[data-id]').dataset.id, b = [...q.asks, ...q.waiting, ...q.serving].find(x => x.id === id), s = st.dataset.step;
    if (s === 'give') return whoSheet(b);
    if (s === 'finish' && !confirm('Finish this service for the worker? The clock stops now.')) return;
    if (s === 'left' && !confirm(`Take ${b.customer_name} out of the queue?`)) return;
    if (s === 'no' && !confirm(`Cancel the booking of ${b.customer_name}?`)) return;
    if (s === 'missed' && !confirm(`Mark that ${b.customer_name} did not come?`)) return;
    st.disabled = true;
    go(b, s);
  });
  $('#addWalk').addEventListener('click', () => walkSheet(() => q.team, load));
}
const clockNow = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const serviceOptions = (list, chosen = '') => [...new Set(list.map(s => s.category || 'Other'))].map(c => `<optgroup label="${esc(c)}">${list.filter(s => (s.category || 'Other') === c).map(s => `<option value="${esc(s.id)}" ${s.id === chosen ? 'selected' : ''}>${esc(s.name)}, ${priceText(priceNow(s))}</option>`).join('')}</optgroup>`).join('');

const clockMins = () => { const [h, m] = clockTime(new Date()).split(':').map(Number); return h * 60 + m; };
function walkSheet(team, done) {
  const box = openSheet('Add a walk-in', `<form class="form">
    <label>Name<input name="who" required minlength="2" maxlength="100" autocomplete="off"></label>
    <label>Service<select name="service" required><option value="">Choose a service</option>${serviceOptions(services)}</select></label>
    <label>Worker<select name="worker"><option value="">Anyone</option></select></label>
    <label>Phone number. Leave it empty if they have none<input name="tel" type="tel" maxlength="20" autocomplete="off" placeholder="07XX XXX XXX"></label>
    <div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Put in the queue</button></form>`);
  const f = box.querySelector('form');
  f.service.addEventListener('change', () => {
    const s = services.find(x => x.id === f.service.value);
    f.worker.innerHTML = '<option value="">Anyone</option>' + (s ? team().filter(w => doesIt(w, s) && freeNow(w, Number(s.duration), clockMins())).map(w => `<option value="${esc(w.id)}">${esc(w.name)}, ${w.onDuty ? 'at work' : 'not at work'}</option>`).join('') : '');
  });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const b = f.querySelector('[type=submit]');
    b.disabled = true;
    try {
      const d = await api('/api/desk/walkins', { method: 'POST', body: JSON.stringify({ name: f.who.value.trim(), service: f.service.value, worker: f.worker.value, phone: f.tel.value.trim() }) });
      closeSheet(); toast(d.linked ? 'In the queue. They also see their place in the app.' : 'In the queue'); done();
    } catch (err) { feedback(f.querySelector('.feedback'), err.message, true); b.disabled = false; }
  });
  f.who.focus();
}

// ================= A WORKER'S OWN PAGE =================
async function renderWork(host) {
  let sig = '';
  const tel = b => b.phone ? `<span><a href="tel:${esc(b.phone)}">Call ${esc(localPhone(b.phone))}</a></span>` : '';
  const row = (b, act, sub) => `<li><time>${hhmm(b.appointment_time)}</time><div><strong>${esc(b.customer_name)}</strong><span>${esc(b.service_name)}, ${duration(b.duration)}</span><span>${sub}</span>${allergyTag(b)}${b.notes ? `<span>Note: ${esc(b.notes)}</span>` : ''}${tel(b)}${b.card && can('cards') ? `<span><button type="button" class="link" data-card="booking=${esc(b.id)}">Client card</button></span>` : ''}</div>${act}</li>`;
  const load = async () => {
    const w = await api('/api/my/work'), s = JSON.stringify({ ...w, now: 0 }) + Math.floor(Date.now() / 60000);
    setClock(w);
    if (s === sig || !host.isConnected) return;
    sig = s;
    const part = (title, list) => list.length ? `<section class="card"><h2>${title}</h2><ol class="day-list">${list.join('')}</ol></section>` : '';
    const working = w.serving.some(b => !b.work_done_at), now = part('With you now', w.serving.map(b => row(b, b.work_done_at ? '' : `<button type="button" class="btn btn-main" data-step="finish" data-id="${esc(b.id)}">Finished</button>`, b.work_done_at ? `You are done. ${tookText(b)}. The desk is confirming the payment.` : `${timer(b.served_at, b.duration)} of ${duration(b.duration)}` + (b.paid ? '. Paid' : ''))))
      + part('Your next clients', w.waiting.map(b => row(b, working ? '' : `<button type="button" class="btn ${b.here ? 'btn-main' : 'btn-soft'}" data-step="serve" data-id="${esc(b.id)}">Start</button>`, `Number ${b.no}. ${b.here ? `Here, waiting ${agoText(b.arrived_at)}` : 'Not here yet'}`)))
      + part('Coming up', w.next.map(b => row(b, '', dayWord(b.appointment_date))))
      + part('Finished today', w.done.map(b => row(b, '', tookText(b) || 'Done')));
    host.innerHTML = `<header class="hello"><div><h1>${greeting()}${user.fullName ? ', ' + esc(firstName(user.fullName)) : ''}</h1><p>${w.onDuty ? 'You are at work' : 'You are not at work'}</p></div></header>
      <button type="button" class="btn big ${w.onDuty ? 'btn-line' : 'btn-main'}" data-on="${!w.onDuty}">${w.onDuty ? 'I have left' : 'I am here'}</button>
      <div class="alert-slot"></div><section class="tiles still" aria-label="In numbers">${tile('person', w.serving.length + w.waiting.length, w.serving.length + w.waiting.length === 1 ? 'client for you now' : 'clients for you now', 'main', '', 'disabled')}${tile('check', w.done.length, 'finished today', 'gold', '', 'disabled')}</section>${now || emptyBox('chair', 'You have no client yet', off('take') ? 'The desk will give you one.' : 'Open Bookings and take the first one.')}<button type="button" class="btn btn-soft big" data-goto="orders">Open Bookings <b class="badge hidden" data-badge="orders"></b></button><div id="earnSlot"></div><div id="resSlot"></div>`;
    earnCard(host.querySelector('#earnSlot')).catch(() => {});
    if (!off('results')) resultsCard(host.querySelector('#resSlot')).catch(() => {});
    alertCard(host.querySelector('.alert-slot'), 'Know when a client is waiting for you, even when the app is closed.');
    checkUnread();
  };
  await load();
  keepFresh(host, 6000, load);
  host.addEventListener('click', async e => {
    const on = e.target.closest('[data-on]'), st = e.target.closest('[data-step]');
    if (!on && !st) return;
    (on || st).disabled = true;
    try {
      if (on) { await api('/api/my/duty', { method: 'PATCH', body: JSON.stringify({ on: on.dataset.on === 'true' }) }); toast(on.dataset.on === 'true' ? 'Welcome. You are at work.' : 'You are not at work now.'); }
      else {
        const o = await api(`/api/my/work/${encodeURIComponent(st.dataset.id)}`, { method: 'PATCH', body: JSON.stringify({ step: st.dataset.step }) });
        if (st.dataset.step === 'finish') toast(o.waitingPay ? 'Well done. The desk will confirm the payment.' : 'Well done. This client is finished.');
      }
    } catch (err) { toast(err.message); }
    sig = ''; load().catch(() => {});
  });
}

// ================= BOOKINGS A WORKER CAN TAKE =================
async function renderOrders(host) {
  let sig = '';
  const fresh = new Set(); // stays marked as new until the page is left
  const load = async () => {
    const o = await api('/api/my/orders'), all = [...o.free, ...o.mine, ...o.coming];
    if (!host.isConnected) return;
    const news = all.filter(b => b.isNew).map(b => b.id);
    news.forEach(id => fresh.add(id));
    // Looking at this page is what clears the number
    if (news.length && !document.hidden) api('/api/my/orders/seen', { method: 'POST', body: JSON.stringify({ ids: news }) }).then(checkUnread).catch(() => {});
    const s = JSON.stringify([o.onDuty, o.busy, o.hold, o.take, all.map(b => ({ ...b, isNew: 0 }))]) + Math.floor(Date.now() / 60000);
    if (s === sig) return;
    sig = s;
    const row = (b, act, day) => `<article class="bk q ${b.id === o.take ? 'take' : ''}" data-id="${esc(b.id)}"><div class="date"><strong>${b.no}</strong></div>
      <div class="bk-main"><strong>${esc(b.customer_name)}${fresh.has(b.id) ? ' <span class="pill new">New</span>' : ''}</strong><span>${esc(b.service_name)}, ${duration(b.duration)}</span><span>${day ? `${dayWord(b.appointment_date)} at ${hhmm(b.appointment_time)}` : `${b.walk_in ? 'Walk-in' : `Booked for ${hhmm(b.appointment_time)}`}. ${b.here ? `Here, waiting ${agoText(b.arrived_at)}` : 'Not here yet'}`}${b.asked && (b.mine || !day) ? '. Asked for you' : ''}</span>${b.notes ? `<em>${esc(b.notes)}</em>` : ''}</div><div class="bk-act">${act}</div></article>`;
    const part = (t, list, empty) => list.length || empty ? `<section class="card rows"><h2>${t} <b class="count">${list.length}</b></h2>${list.join('') || `<p class="quiet">${empty}</p>`}</section>` : '';
    const say = off('take') ? 'The desk gives you your clients. They show here.' : !o.onDuty ? 'Tap "I am here" to take clients.' : o.busy ? `You are with ${esc(o.busy)}. Finish first, then take the next client.` : o.hold ? `You already have ${esc(o.hold)}. Serve them first, or give them back.` : o.take ? 'You are free. Take the first client.' : o.free.length ? 'You already have clients at these times.' : 'You are free. A new booking will ring here.';
    host.innerHTML = `<section class="card take-say"><p>${say}</p>${o.onDuty ? '' : '<button type="button" class="btn btn-main" data-here>I am here</button>'}</section><div class="alert-slot"></div>
      ${off('take') ? '' : part('Clients to take', o.free.map(b => row(b, b.id === o.take ? '<button type="button" class="btn btn-main" data-take>Take this client</button>' : b.clash && !o.busy && !o.hold ? '<span class="quiet">You are booked then</span>' : '')), 'Nobody needs a worker now.')}
      ${part('Your clients today', o.mine.map(b => row(b, `<button type="button" class="btn btn-soft" data-goto="work">Open</button>${b.asked ? '' : '<button type="button" class="link" data-free>Give back</button>'}`)))}
      ${part('Next days', o.coming.map(b => row(b, b.mine ? '<span class="quiet">Yours</span>' : '', true)))}`;
    alertCard(host.querySelector('.alert-slot'), 'Your phone rings for new bookings, even when the app is closed.');
  };
  await load();
  keepFresh(host, 5000, load);
  host.addEventListener('click', async e => {
    const id = e.target.closest('[data-id]')?.dataset.id, here = e.target.closest('[data-here]'), take = e.target.closest('[data-take]'), free = e.target.closest('[data-free]'), b = here || take || free;
    if (!b || (free && !confirm('Give this client back to the other workers?'))) return;
    b.disabled = true;
    try {
      if (here) await api('/api/my/duty', { method: 'PATCH', body: JSON.stringify({ on: true }) });
      else await api(`/api/my/orders/${encodeURIComponent(id)}/${take ? 'take' : 'release'}`, { method: 'POST' });
      toast(here ? 'Welcome. You are at work.' : take ? 'This client is yours. Tap Start under My work when you begin.' : 'Given back');
      if (take) return goTab('work');
    } catch (err) { toast(err.message); }
    sig = ''; load().catch(() => {});
  });
}

// ================= THE CLIENT IN THE QUEUE =================
const doorKey = {
  get() { try { return sessionStorage.getItem('pinnacle_door') || ''; } catch { return this.mem || ''; } },
  set(v) { this.mem = v; try { v ? sessionStorage.setItem('pinnacle_door', v) : sessionStorage.removeItem('pinnacle_door'); } catch {} }
};
(() => {
  const u = new URL(location.href), q = u.searchParams.get('q');
  if (!q) return;
  doorKey.set(q);
  history.replaceState({}, '', '/');
})();

async function queueCard(slot) {
  let sig = null;
  const load = async () => {
    const q = await api('/api/my/queue'), s = JSON.stringify(q);
    if (s === sig || !slot.isConnected) return;
    const was = sig; sig = s;
    slot.innerHTML = !q ? '' : `<section class="hero-card in-queue"><div class="row"><span>${esc(q.service)}${q.worker ? ` with ${esc(q.worker)}` : ''}</span><b>${q.state === 'serving' ? 'Now' : 'In the queue'}</b></div>
      <h2>${q.state === 'serving' ? 'It is your turn' : !q.today ? `Number ${q.no} for ${dayWord(q.day).replace(/^(Today|Tomorrow)$/, x => x.toLowerCase())}` : q.before === 0 ? 'You are next' : `${q.before} ${q.before === 1 ? 'person' : 'people'} before you`}</h2>
      <p>${q.state === 'serving' ? 'Please come in.' : !q.today ? `Your time is ${q.time}. Your place can change when others book.` : q.state === 'booked' ? `You are number ${q.no} in the queue today. Your time is ${q.time}. Please tell the desk when you arrive.` : q.early ? `You came early. Your time is ${q.early}, and you go first then.` : 'Please stay close. We will call you.'}</p>
      ${q.state === 'waiting' ? '<div class="row"><button type="button" class="btn btn-ghost" data-leave>Leave the queue</button></div>' : ''}</section>`;
    if (was && q && q.today && (q.state === 'serving' || q.before === 0)) Sound.received();
  };
  await load();
  keepFresh(slot, 7000, load);
  slot.addEventListener('click', async e => {
    if (!e.target.closest('[data-leave]') || !confirm('Leave the queue? You lose your place.')) return;
    try { await api('/api/my/queue/leave', { method: 'POST' }); toast('You left the queue'); } catch (err) { toast(err.message); }
    load();
  });
}
async function renderJoin(host) {
  const code = doorKey.get();
  if (!code) { host.innerHTML = '<div class="empty">To join the queue, scan the poster at our door with your phone camera.</div>'; return; }
  const [c, list] = await Promise.all([api('/api/queue/check', { method: 'POST', body: JSON.stringify({ code }) }), api('/api/services')]);
  services = list;
  if (c.inQueue) { doorKey.set(''); return goTab('home'); }
  host.innerHTML = `${c.booked.map(b => `<section class="card"><h2>You have a booking today</h2><p>${esc(b.service)} at ${esc(b.time)}</p><button type="button" class="btn btn-main big" data-here="${esc(b.id)}">I am here</button></section>`).join('')}
    <form class="card form" id="joinForm"><h2>${c.booked.length ? 'Or join for something else' : 'Join the queue'}</h2>
      <label>Service<select name="service" required><option value="">Choose a service</option>${serviceOptions(services)}</select></label>
      <label>Worker<select name="worker"><option value="">Anyone</option></select></label>
      <div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Join the queue</button></form>`;
  const f = $('#joinForm');
  f.service.addEventListener('change', async () => {
    f.worker.innerHTML = '<option value="">Anyone</option>';
    const id = f.service.value;
    if (!id) return;
    const d = await api('/api/availability/days?service=' + encodeURIComponent(id)).catch(() => ({ workers: [] }));
    if (f.service.value === id) { const n = clockMins(), len = Number(services.find(x => x.id === id)?.duration || 30); f.worker.innerHTML += d.workers.filter(w => w.onDuty && !d.busy.some(b => b.worker === w.id && b.date === d.today && b.from < n + len && n < b.to)).map(w => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join(''); }
  });
  const join = async (body, b) => {
    b.disabled = true;
    try { await api('/api/queue/join', { method: 'POST', body: JSON.stringify({ code, ...body }) }); doorKey.set(''); toast('You are in the queue'); goTab('home'); }
    catch (err) { b.disabled = false; feedback(f.querySelector('.feedback'), err.message, true); }
  };
  f.addEventListener('submit', e => { e.preventDefault(); join({ service: f.service.value, worker: f.worker.value }, f.querySelector('[type=submit]')); });
  host.addEventListener('click', e => { const b = e.target.closest('[data-here]'); if (b) join({ booking: b.dataset.here }, b); });
}

// ================= THE POSTER FOR THE DOOR =================
async function openPoster() {
  let d;
  try { d = await api('/api/admin/door'); } catch (e) { return toast(e.message); }
  $('#poster')?.remove();
  document.body.insertAdjacentHTML('beforeend', `<div id="poster"><div class="poster-bar"><button type="button" class="btn btn-main" data-p="print">Print</button><button type="button" class="btn btn-line" data-p="new">Make a new code</button><button type="button" class="btn btn-line" data-p="close">Close</button></div>
    <div class="sheet-a4"><div class="poster-logo">${logoHtml(210, false)}</div><h1>Welcome to ${esc(config.name)}</h1><p class="big-line">Scan to join the queue</p>
      <svg class="qr" viewBox="-3 -3 ${d.size + 6} ${d.size + 6}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect x="-3" y="-3" width="${d.size + 6}" height="${d.size + 6}" fill="#fff"/><path d="${d.path}" fill="#000"/></svg>
      <ol><li>Open your phone camera and point it at the code</li><li>Create your account, or log in</li><li>Choose your service and see your place</li></ol>
      <p class="poster-foot">Book from home: ${esc(d.site)}</p></div></div>`);
  document.body.classList.add('postering');
  $('#poster').addEventListener('click', async e => {
    const p = e.target.closest('[data-p]')?.dataset.p;
    if (p === 'print') window.print();
    if (p === 'close') { $('#poster').remove(); document.body.classList.remove('postering'); }
    if (p === 'new' && confirm('Make a new code? Posters you already printed will stop working.')) {
      try { await api('/api/admin/door/new', { method: 'POST' }); await openPoster(); toast('New code. Print the poster again.'); } catch (err) { toast(err.message); }
    }
  });
}

// ================= ALERTS =================
const Alerts = {
  can: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
  apple: /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  key() { const s = config.pushKey || '', b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)); return Uint8Array.from(b, c => c.charCodeAt(0)); },
  async sub() { const r = this.can && await navigator.serviceWorker.getRegistration(); return r ? r.pushManager.getSubscription() : null; },
  async on() {
    if (await Notification.requestPermission() !== 'granted') throw new Error('Alerts are blocked. Allow notifications for this app in your browser or phone settings, then try again.');
    await navigator.serviceWorker.register('/sw.js');
    const reg = await navigator.serviceWorker.ready, key = this.key();
    let s = await reg.pushManager.getSubscription();
    // An old subscription made with another key never works again
    if (s && s.options?.applicationServerKey && String(new Uint8Array(s.options.applicationServerKey)) !== String(key)) { await s.unsubscribe(); s = null; }
    s = s || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await api('/api/push', { method: 'POST', body: JSON.stringify({ subscription: s }) });
  },
  async off() {
    const s = await this.sub();
    if (!s) return;
    await api('/api/push/off', { method: 'POST', body: JSON.stringify({ endpoint: s.endpoint }) }).catch(() => {});
    await s.unsubscribe().catch(() => {});
  },
  // Every visit makes sure the salon still knows this device, and for the right person
  async renew() { if (this.can && Notification.permission === 'granted' && await this.sub()) await this.on(); }
};
const alertsLater = { get() { try { return Number(localStorage.getItem('pinnacle_alert_later')) > Date.now(); } catch { return false; } }, set() { try { localStorage.setItem('pinnacle_alert_later', Date.now() + 7 * 864e5); } catch {} } };
async function alertCard(slot, why) {
  if (!slot || alertsLater.get()) return;
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!Alerts.can) {
    if (!Alerts.apple || installed) return;
    slot.innerHTML = `<section class="card alert-card"><div><strong>Get alerts on your iPhone</strong><span>Tap Share, then Add to Home Screen. Open the app from there and turn alerts on.</span></div><button type="button" class="btn btn-line" data-al="later">Not now</button></section>`;
  } else {
    if (Notification.permission === 'denied' || await Alerts.sub().catch(() => null)) return;
    slot.innerHTML = `<section class="card alert-card"><div><strong>Turn on alerts</strong><span>${esc(why)}</span></div><div class="row"><button type="button" class="btn btn-main" data-al="on">Turn on</button><button type="button" class="btn btn-line" data-al="later">Not now</button></div></section>`;
  }
  slot.addEventListener('click', async e => {
    const b = e.target.closest('[data-al]');
    if (!b) return;
    if (b.dataset.al === 'later') { alertsLater.set(); slot.innerHTML = ''; return; }
    b.disabled = true;
    try { await Alerts.on(); slot.innerHTML = ''; toast('Alerts are on'); } catch (err) { b.disabled = false; toast(err.message); }
  });
}
// The switch in My profile
async function alertSettings(box) {
  const draw = async () => {
    const on = Alerts.can && Notification.permission === 'granted' && !!(await Alerts.sub().catch(() => null));
    box.innerHTML = `<h2>Alerts</h2>${!Alerts.can ? `<p class="quiet">${Alerts.apple ? 'On iPhone, first tap Share, then Add to Home Screen. Open the app from there and come back to this page.' : 'This browser cannot show alerts. Try Chrome.'}</p>`
      : `<p class="quiet">${on ? 'Alerts are on for this device, also when the app is closed.' : Notification.permission === 'denied' ? 'Alerts are blocked. Allow notifications for this app in your browser or phone settings, then come back.' : 'Hear about your bookings and messages when the app is closed.'}</p>
      <div class="row"><button type="button" class="btn ${on ? 'btn-line' : 'btn-main'}" data-al="${on ? 'off' : 'on'}">${on ? 'Turn off' : 'Turn on'}</button>${on ? '<button type="button" class="btn btn-soft" data-al="test">Send me a test</button>' : ''}</div>`}`;
  };
  await draw();
  box.addEventListener('click', async e => {
    const b = e.target.closest('[data-al]');
    if (!b) return;
    b.disabled = true;
    try {
      if (b.dataset.al === 'test') { const d = await api('/api/push/test', { method: 'POST' }); toast(d.sent ? 'Sent. It should arrive in a few seconds.' : 'It could not be sent. Turn alerts off and on again.'); b.disabled = false; return; }
      await Alerts[b.dataset.al](); toast(b.dataset.al === 'on' ? 'Alerts are on' : 'Alerts are off');
    } catch (err) { toast(err.message); }
    draw();
  });
}
// A tapped alert opens the right page
const canOpen = tab => navOf().some(g => g[1].some(x => x[0] === tab));
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
  if (!user) return;
  if (e.data?.open !== undefined) { if (canOpen(e.data.open)) goTab(e.data.open); }
  if (e.data?.note) { if (e.data.note.tab !== 'messages') { ['orders', 'queue', 'bookings', 'work'].includes(e.data.note.tab) ? Sound.order() : Sound.received(); toast(`${e.data.note.title}. ${e.data.note.body}`); } checkUnread(); }
});

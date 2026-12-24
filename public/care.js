'use strict';
// ---------------------------------------------------------------------------
// CARE PAGES: client cards, time to come back, rewards and friends, worker report
// ---------------------------------------------------------------------------
const dateLong = d => { const s = shortDay(d); return `${s.n} ${s.m} ${String(d).slice(0, 4)}`; };
const sendForm = async (url, f) => { const r = await fetch(url, { method: 'POST', body: f, credentials: 'same-origin' }), x = await r.json().catch(() => ({})); if (!r.ok) throw new Error(x.error || 'This did not work. Please try again.'); return x; };
// Phone photos are big. This makes them small enough and takes the location out of the file.
async function smallPhoto(file) {
  const u = URL.createObjectURL(file);
  try {
    const i = await new Promise((ok, no) => { const x = new Image(); x.onload = () => ok(x); x.onerror = () => no(new Error('This photo can\'t be opened. Choose another one.')); x.src = u; });
    const k = Math.min(1, 1280 / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(i.naturalWidth * k); c.height = Math.round(i.naturalHeight * k); c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
    return await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('This photo can\'t be used.')), 'image/jpeg', .84));
  } finally { URL.revokeObjectURL(u); }
}
const allergyTag = b => b.allergy ? `<span class="allergy">Allergy: ${esc(b.allergy)}</span>` : '';
const cardBtn = b => b.card && can('cards') ? `<button type="button" data-card="booking=${esc(b.id)}">Client card</button>` : '';
document.addEventListener('click', e => {
  const c = e.target.closest('[data-card]'), a = e.target.closest('[data-again]');
  if (c) cardSheet(c.dataset.card);
  if (a) bookAgain(a.dataset.again);
});
async function bookAgain(id) {
  goTab('book');
  services = await api('/api/services').catch(() => services);
  const s = services.find(x => x.id === id);
  if (s) bookSheet(s);
}
const cardFields = c => `<label>Allergies, or what to avoid<input name="allergies" maxlength="300" value="${esc(c.allergies)}" placeholder="For example ammonia, latex"></label>
  <div class="pair"><label>Hair type<input name="hair" maxlength="300" value="${esc(c.hair)}" placeholder="4C, long, coloured"></label><label>Skin and nails<input name="skin" maxlength="300" value="${esc(c.skin)}" placeholder="Dry, sensitive"></label></div>
  <label>Likes<input name="likes" maxlength="300" value="${esc(c.likes)}" placeholder="Not too tight, quiet, tea"></label>`;
const cardBody = f => ({ allergies: f.allergies.value, hair: f.hair.value, skin: f.skin.value, likes: f.likes.value });

// ---- The card, for the team ----
async function cardSheet(who) {
  const box = openSheet('Client card', '<div class="loading">Loading</div>'), body = x => JSON.stringify({ ...Object.fromEntries(new URLSearchParams(who)), ...x });
  let c;
  const load = async () => {
    c = await api('/api/cards?' + who);
    if (!box.isConnected) return;
    $('#sheetTitle').textContent = c.name || 'Client card';
    const live = c.rewards.filter(r => !r.used && !r.gone), done = c.visits.filter(v => v.status === 'Completed');
    box.innerHTML = `${c.allergies ? `<p class="allergy big">Allergy: ${esc(c.allergies)}</p>` : ''}
      ${!c.keep ? '<div class="empty">This person gave no phone number, so the app can\'t keep a card.</div>' : `
      ${c.other ? `<div class="chosen"><strong>There is an older card for this phone number</strong><span>It is from visits before this account. Join them if it is the same person.</span><button type="button" class="btn btn-soft" data-k="join">Join the cards</button></div>` : ''}
      <form class="form" id="cdForm">${cardFields(c)}${c.updated?.by ? `<p class="quiet">Last changed by ${esc(c.updated.by)}, ${whenLong(c.updated.at)}</p>` : ''}<button type="submit" class="btn btn-main">Save</button></form>
      <h3>Notes for the team</h3><form class="form" id="cdNote"><label>Colours and products used, or what to remember<textarea name="body" rows="2" maxlength="1000" required></textarea></label><button type="submit" class="btn btn-soft">Add note</button></form>
      ${c.notes.map(n => `<article class="cd-note" data-id="${esc(n.id)}"><p>${esc(n.body)}</p><small>${esc(n.by_name)}, ${whenLong(n.created_at)}${n.mine ? ' <button type="button" class="link" data-k="note">Remove</button>' : ''}</small></article>`).join('')}
      <h3>Before and after</h3><div class="row wrap"><label class="btn btn-soft filebtn">Before photo<input type="file" accept="image/*" data-photo="before"></label><label class="btn btn-soft filebtn">After photo<input type="file" accept="image/*" data-photo="after"></label></div>
      <label class="tickbox"><input type="checkbox" id="cdShown" checked> The client may see new photos in their app</label><p class="quiet">Ask the client before you take a photo.</p>
      <div class="cd-photos">${c.photos.map(p => `<figure data-id="${esc(p.id)}"><button type="button" data-k="see" data-u="${esc(p.url)}"><img loading="lazy" src="${esc(p.url)}" alt="${p.kind === 'before' ? 'Before' : 'After'}, ${whenLong(p.at)}"></button><figcaption>${p.kind === 'before' ? 'Before' : 'After'}, ${dateLong(String(p.at))}${p.shown ? '' : ', team only'}${p.mine ? ' <button type="button" class="link" data-k="photo">Remove</button>' : ''}</figcaption></figure>`).join('')}</div>`}
      ${live.length || c.owner ? `<h3>Rewards</h3>${live.map(r => `<div class="duty" data-id="${esc(r.id)}"><span class="bk-main"><strong>${esc(r.worth)}</strong><span>${esc(r.why)}${r.until ? `, until ${dateLong(r.until)}` : ''}</span></span>${c.owner ? '<button type="button" class="btn btn-line" data-k="unreward">Take back</button>' : ''}</div>`).join('') || '<p class="quiet">No reward waiting.</p>'}${c.owner ? '<button type="button" class="btn btn-soft" data-k="gift">Give a reward</button>' : ''}` : ''}
      <h3>Visits <b class="count">${done.length}</b></h3>${c.visits.length ? `<dl class="sums">${c.visits.map(v => `<div><dt>${esc(v.service_name)}<small>${dateLong(v.appointment_date)}${v.status === 'Missed' ? ', did not come' : v.worker ? `, with ${esc(v.worker)}` : ''}</small></dt><dd>${v.price != null && v.status !== 'Missed' ? money(v.price) : ''}</dd></div>`).join('')}</dl>` : '<p class="quiet">No visit yet.</p>'}`;
  };
  try { await load(); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
  const act = async (fn, say) => { try { await fn(); toast(say); await load(); } catch (e) { toast(e.message); } };
  box.onsubmit = e => {
    e.preventDefault();
    if (e.target.id === 'cdForm') act(() => api('/api/cards', { method: 'PUT', body: body(cardBody(e.target)) }), 'Card saved');
    if (e.target.id === 'cdNote') act(() => api('/api/cards/notes', { method: 'POST', body: body({ body: e.target.body.value }) }), 'Note added');
  };
  box.onchange = async e => {
    const k = e.target.dataset.photo, file = e.target.files?.[0];
    if (!k || !file) return;
    toast('Sending the photo');
    act(async () => { const f = new FormData(); for (const [a, b] of new URLSearchParams(who)) f.append(a, b); f.append('kind', k); f.append('shown', $('#cdShown').checked ? '1' : '0'); f.append('file', await smallPhoto(file), 'photo.jpg'); await sendForm('/api/cards/photos', f); }, 'Photo added');
  };
  box.onclick = e => {
    const b = e.target.closest('[data-k]'), k = b?.dataset.k, id = b?.closest('[data-id]')?.dataset.id;
    if (k === 'see') openMediaLightbox(b.dataset.u, false, c.name);
    if (k === 'join' && confirm('Is this the same person? The two cards become one.')) act(() => api('/api/cards/join', { method: 'POST', body: body({}) }), 'Cards joined');
    if (k === 'note' && confirm('Remove this note?')) act(() => api('/api/cards/notes/' + encodeURIComponent(id), { method: 'DELETE' }), 'Removed');
    if (k === 'photo' && confirm('Remove this photo?')) act(() => api('/api/cards/photos/' + encodeURIComponent(id), { method: 'DELETE' }), 'Removed');
    if (k === 'unreward' && confirm('Take this reward back?')) act(() => api(`/api/admin/rewards/${encodeURIComponent(id)}/cancel`, { method: 'POST' }), 'Taken back');
    if (k === 'gift') giftForm(c.owner, c.name, who);
  };
}
function giftForm(id, name, who) {
  const f = openSheet(`Give ${firstName(name)} a reward`, `<form class="form"><div class="pair"><label>How much<input name="value" type="number" inputmode="numeric" min="1" step="1" required value="10"></label><label>Kind<select name="kind"><option value="pct">Percent off</option><option value="amount">${esc(config.currency)} off</option></select></label></div><label>Days until it ends, 0 for never<input name="days" type="number" inputmode="numeric" min="0" max="1000" value="90" required></label><label>Why, the client sees this<input name="note" maxlength="80" placeholder="Happy birthday"></label><div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Give it</button></form>`).querySelector('form');
  onSave(f, async () => { await send('/api/admin/rewards', { user: id, value: Number(f.value.value), kind: f.kind.value, days: Number(f.days.value), note: f.note.value }); toast('Given. The client was told.'); cardSheet(who); });
}

// ---- The client's own card, in their profile ----
async function myCard(slot) {
  const c = await api('/api/my/card');
  if (!slot.isConnected) return;
  slot.innerHTML = `<form class="card form"><h2>About you</h2><p class="quiet">Our team sees this, so everybody can look after you well.</p>${cardFields(c)}<button type="submit" class="btn btn-soft">Save</button></form>
    <section class="card"><div class="duty"><span class="bk-main"><strong>Tell me when it is time to come back</strong><span>A message some weeks after your visit</span></span><button type="button" class="switch" role="switch" aria-checked="${c.remind}" aria-label="Tell me when it is time to come back" id="mcRemind"><i></i></button></div></section>
    ${c.photos.length ? `<section class="card"><h2>Your photos</h2><div class="cd-photos">${c.photos.map(p => `<figure><button type="button" data-u="${esc(p.url)}"><img loading="lazy" src="${esc(p.url)}" alt="${p.kind === 'before' ? 'Before' : 'After'}"></button><figcaption>${p.kind === 'before' ? 'Before' : 'After'}, ${dateLong(String(p.at))}</figcaption></figure>`).join('')}</div></section>` : ''}`;
  slot.querySelector('form').addEventListener('submit', async e => { e.preventDefault(); try { await api('/api/my/card', { method: 'PUT', body: JSON.stringify(cardBody(e.target)) }); toast('Saved. Thank you.'); } catch (x) { toast(x.message); } });
  $('#mcRemind').addEventListener('click', async e => { const b = e.currentTarget, on = b.getAttribute('aria-checked') !== 'true'; try { await api('/api/my/remind', { method: 'PATCH', body: JSON.stringify({ on }) }); b.setAttribute('aria-checked', on); toast('Saved'); } catch (x) { toast(x.message); } });
  slot.addEventListener('click', e => { const b = e.target.closest('[data-u]'); if (b) openMediaLightbox(b.dataset.u, false, ''); });
}

// ---- Clients page: the list, and who should come back ----
let clientView = 'list';
async function renderClients(host) {
  const views = { ...(can('clients') ? { list: ['Clients', renderClientList] } : {}), ...(can('comeback') ? { back: ['Time to come back', viewComeback] } : {}) };
  if (!views[clientView]) clientView = Object.keys(views)[0];
  host.innerHTML = `${Object.keys(views).length > 1 ? `<div class="chips" id="cvChips">${Object.entries(views).map(([k, v]) => `<button type="button" data-cv="${k}">${v[0]}</button>`).join('')}</div>` : ''}<div class="st"></div>`;
  const show = async k => {
    clientView = k;
    host.querySelectorAll('[data-cv]').forEach(b => b.setAttribute('aria-pressed', b.dataset.cv === k));
    const box = document.createElement('div'); box.className = 'st'; box.innerHTML = '<div class="loading">Loading</div>';
    host.querySelector('.st').replaceWith(box);
    try { await views[k][1](box); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  };
  $('#cvChips')?.addEventListener('click', e => { const b = e.target.closest('[data-cv]'); if (b) show(b.dataset.cv); });
  await show(clientView);
}
async function viewComeback(box) {
  const load = async () => {
    const d = await api('/api/desk/comeback');
    if (!box.isConnected) return;
    const row = (b, act) => `<article class="bk" data-id="${esc(b.id)}"><div class="bk-main"><strong>${esc(b.name)}</strong><span>${esc(b.service)}, last visit ${dateLong(b.last)}</span><span>${b.told ? `<span class="on-duty">${b.told.how === 'app' ? 'Told in the app' : 'Told on WhatsApp'}, ${whenLong(b.told.at)}</span>` : b.off ? 'Asked for no messages' : b.account && d.on ? 'The app tells them by itself' : `Time since ${dateLong(b.due)}`}</span></div><div class="bk-act">${act}</div></article>`;
    box.innerHTML = `<section class="card"><p>${d.on ? 'Clients with an account get a message with a Book button by itself, between 09:00 and 19:00. You can write to the others on WhatsApp.' : 'The messages are switched off. You can switch them on under Settings, Rewards and reminders.'}</p></section>
      <section class="card rows"><h2>Time to come back <b class="count">${d.due.length}</b></h2>${d.due.map(b => row(b, `${b.whatsapp ? `<a class="btn btn-main" href="${esc(b.whatsapp)}" target="_blank" rel="noopener" data-w>WhatsApp</a>` : ''}<button type="button" class="btn btn-line" data-skip>Skip</button>`)).join('') || '<p class="quiet">Nobody now. Clients show here some weeks after their visit, if they have not booked again.</p>'}</section>
      ${d.soon.length ? `<section class="card rows"><h2>In the next 7 days <b class="count">${d.soon.length}</b></h2>${d.soon.map(b => row({ ...b, told: null }, '')).join('')}</section>` : ''}`;
  };
  await load();
  box.addEventListener('click', async e => {
    const w = e.target.closest('[data-w]'), s = e.target.closest('[data-skip]');
    if (!w && !s) return;
    try { await api('/api/desk/comeback/' + encodeURIComponent((w || s).closest('[data-id]').dataset.id), { method: 'POST', body: JSON.stringify({ how: s ? 'skip' : 'whatsapp' }) }); } catch (x) { toast(x.message); }
    load().catch(() => {});
  });
}

// ---- Rewards on the client's home ----
async function rewardsCard(slot) {
  const d = await api('/api/my/rewards');
  if (!slot.isConnected || !(d.list.length || d.visits || d.friend)) return;
  const v = d.visits, f = d.friend;
  slot.innerHTML = `<section class="card rw"><h2>Your rewards</h2>${d.list.map(r => `<div class="rw-one"><strong>${esc(r.worth)}</strong><span>${esc(r.why)}${r.until ? `. Until ${dateLong(r.until)}` : ''}</span></div>`).join('')}${d.list.length ? '<button type="button" class="btn btn-main" data-goto="book">Book and use it</button>' : ''}
    ${v ? `<div class="rw-dots" role="img" aria-label="${v.done} of ${v.every} visits">${Array.from({ length: v.every }, (_, i) => `<i class="${i < v.done ? 'on' : ''}"></i>`).join('')}</div><p>${v.every - v.done === 1 ? 'One more visit' : `${v.every - v.done} more visits`} until you get <b>${esc(v.worth)}</b>.</p>` : ''}
    ${f ? `<div class="rw-friend"><h3>Bring a friend</h3><p>${f.welcome ? `Your friend gets ${esc(f.welcome)} their first visit. ` : ''}You get ${esc(f.worth)} after they came.${f.came ? ` ${f.came} friend${f.came > 1 ? 's' : ''} came already.` : ''}</p><p class="rw-code">${esc(f.code)}</p><button type="button" class="btn btn-soft" id="rwShare">Share your link</button></div>` : ''}</section>`;
  $('#rwShare')?.addEventListener('click', async () => {
    const text = `Come with me to ${config.name}!${f.welcome ? ` With my link you get ${f.welcome} your first visit.` : ''}`;
    if (navigator.share) return navigator.share({ title: config.name, text, url: f.link }).catch(() => {});
    try { await navigator.clipboard.writeText(`${text} ${f.link}`); toast('Copied. Paste it in WhatsApp.'); } catch { window.prompt('Copy your link', f.link); }
  });
}
// A friend's link is remembered until the account is made
const friendLink = (() => { const c = new URL(location.href).searchParams.get('f'); try { if (c) localStorage.setItem('friendCode', c.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20)); return { get: () => localStorage.getItem('friendCode') || '', clear: () => localStorage.removeItem('friendCode'), here: !!c }; } catch { return { get: () => c || '', clear() {}, here: !!c }; } })();

// ---- Settings: rewards and reminders ----
async function renderCare(box) {
  const d = await api('/api/admin/care'), sw = (n, on, label, note) => `<div class="duty"><span class="bk-main"><strong>${label}</strong><span>${note}</span></span><button type="button" class="switch" role="switch" aria-checked="${on}" aria-label="${label}" data-n="${n}"><i></i></button></div>`;
  const kind = (n, v) => `<select name="${n}"><option value="pct" ${v === 'pct' ? 'selected' : ''}>percent off</option><option value="amount" ${v === 'amount' ? 'selected' : ''}>${esc(config.currency)} off</option></select>`, num = (n, v, min, label) => `<label>${label}<input name="${n}" type="number" inputmode="numeric" min="${min}" step="1" required value="${v}"></label>`;
  box.innerHTML = `<form class="stack"><section class="card form"><h2>Time to come back</h2>${sw('comeback', d.comeback.on, 'Send the message', 'To clients with an account who have no new booking')}<label>Message<textarea name="text" rows="4" maxlength="500" required>${esc(d.comeback.text)}</textarea></label><p class="quiet">The app fills in {name}, {service} and {ago}. After how many weeks is set in each service, under Services.</p></section>
    <section class="card form"><h2>Reward for coming often</h2>${sw('visits', d.visits.on, 'Give this reward', 'It goes to the client by itself after the visit')}${num('every', d.visits.every, 2, 'After how many visits')}<div class="pair">${num('vvalue', d.visits.value, 1, 'Reward')}<label>Kind${kind('vkind', d.visits.kind)}</label></div>${num('vdays', d.visits.days, 0, 'Days to use it, 0 for no end')}</section>
    <section class="card form"><h2>Bring a friend</h2>${sw('friend', d.friend.on, 'Give this reward', 'After the friend has come and paid')}<div class="pair">${num('fvalue', d.friend.value, 1, 'For the client who invites')}${num('fwelcome', d.friend.welcome, 0, 'For the new friend, 0 for nothing')}</div><label>Kind${kind('fkind', d.friend.kind)}</label>${num('fdays', d.friend.days, 0, 'Days to use it, 0 for no end')}</section>
    <section class="card"><h2>So far</h2><dl class="sums"><div><dt>Come-back messages sent</dt><dd>${d.stats.told}</dd></div><div><dt>Rewards given</dt><dd>${d.stats.given}</dd></div><div><dt>Rewards used</dt><dd>${d.stats.used}</dd></div><div><dt>Friends who came</dt><dd>${d.stats.friends}</dd></div><div><dt>Total taken off prices</dt><dd>${money(d.stats.off)}</dd></div></dl><p class="quiet">A reward lowers the price of the visit, so the commission is counted from the lower price.</p></section>
    <div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Save</button></form>`;
  const f = box.querySelector('form'), on = n => f.querySelector(`[data-n="${n}"]`).getAttribute('aria-checked') === 'true', n = k => Number(f[k].value);
  f.addEventListener('click', e => { const s = e.target.closest('.switch'); if (s) s.setAttribute('aria-checked', s.getAttribute('aria-checked') !== 'true'); });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api('/api/admin/care', { method: 'PUT', body: JSON.stringify({ comeback: { on: on('comeback'), text: f.text.value }, visits: { on: on('visits'), every: n('every'), kind: f.vkind.value, value: n('vvalue'), days: n('vdays') }, friend: { on: on('friend'), kind: f.fkind.value, value: n('fvalue'), welcome: n('fwelcome'), days: n('fdays') } }) });
      feedback(f.querySelector('.feedback'), ''); toast('Saved');
    } catch (x) { feedback(f.querySelector('.feedback'), x.message, true); }
  });
}

// ---- Worker report ----
let reportAt = { kind: 'month', at: '' };
async function viewReport(box) {
  const today = todayLocal();
  if (!reportAt.at) reportAt.at = today;
  const step = n => { const a = reportAt.at; if (reportAt.kind !== 'month') return addDays(a, n * (reportAt.kind === 'week' ? 7 : 1)); const [y, m] = a.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
  const min = m => m === null ? '-' : spell(m);
  const load = async () => {
    const r = await api(`/api/admin/report?kind=${reportAt.kind}&at=${reportAt.at}`);
    if (!box.isConnected) return;
    const monthly = r.kind === 'month', name = r.kind === 'day' ? niceDay(r.from) : r.kind === 'week' ? `${niceDay(r.from)} to ${niceDay(r.to)}` : new Date(r.from + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    box.innerHTML = `<div class="period"><div class="chips">${[['day', 'Day'], ['week', 'Week'], ['month', 'Month']].map(([k, n]) => `<button type="button" data-kind="${k}" aria-pressed="${k === reportAt.kind}">${n}</button>`).join('')}</div>
        <div class="period-at"><button type="button" class="round" data-step="-1" aria-label="Before">${ic('back')}</button><input type="${monthly ? 'month' : 'date'}" id="wrAt" aria-label="Choose" value="${monthly ? r.from.slice(0, 7) : reportAt.at}" max="${monthly ? today.slice(0, 7) : today}"><button type="button" class="round next" data-step="1" aria-label="Next" ${step(1) > today ? 'disabled' : ''}>${ic('back')}</button></div>
        <a class="btn btn-main" href="/api/admin/report/file?kind=${r.kind}&at=${r.from}" download>Download PDF</a></div>
      <h2 class="period-name">${esc(name)}</h2>
      ${r.workers.length ? r.workers.map(w => `<section class="card wr"><div class="row"><h2>${esc(w.name)}</h2>${w.stars !== null ? `<span class="wr-star">${ic('star', 18)} ${w.stars} of 5, ${w.reviews} review${w.reviews === 1 ? '' : 's'}</span>` : ''}</div>
        <div class="strip"><div><span>Clients</span><strong>${w.clients}</strong>${w.asked ? `<small>${w.asked} asked for them</small>` : ''}</div><div><span>Average time</span><strong>${min(w.avg)}</strong>${w.plan !== null ? `<small>planned ${min(w.plan)}</small>` : ''}</div><div class="${w.late ? 'loss' : ''}"><span>Late</span><strong>${w.late}</strong><small>of ${w.timed} timed</small></div><div><span>Money brought in</span><strong>${money(w.money)}</strong><small>commission ${money(w.commission)}${w.tips ? `, tips ${money(w.tips)}` : ''}</small></div></div>
        ${w.services.length ? `<div class="tbl"><table class="bk-table"><thead><tr><th>Service</th><th class="n">Times</th><th class="n">Average</th><th class="n">Planned</th><th class="n">Late</th></tr></thead><tbody>${w.services.map(s => `<tr><td>${esc(s.name)}</td><td class="n">${s.times}</td><td class="n">${min(s.avg)}</td><td class="n">${min(s.plan)}</td><td class="n">${s.late || ''}</td></tr>`).join('')}</tbody></table></div>` : ''}</section>`).join('') : '<div class="empty">No finished work here yet.</div>'}
      <p class="quiet">Late means more than ${r.late} minutes over the planned time. The time runs from Start to Finished.</p>`;
    box.onclick = e => { const k = e.target.closest('[data-kind]'), s = e.target.closest('[data-step]'); if (k) { reportAt.kind = k.dataset.kind; load(); } if (s) { reportAt.at = step(Number(s.dataset.step)); if (reportAt.at > today) reportAt.at = today; load(); } };
    $('#wrAt').addEventListener('change', e => { if (e.target.value) { reportAt.at = e.target.value.length === 7 ? e.target.value + '-01' : e.target.value; load(); } });
  };
  await load();
}
// The worker's own month, without money
async function resultsCard(slot) {
  const w = await api('/api/my/results');
  if (!slot.isConnected || !w || !w.clients) return;
  slot.innerHTML = `<section class="card"><h2>Your month</h2><dl class="sums"><div><dt>Clients</dt><dd>${w.clients}</dd></div>${w.timed ? `<div><dt>Finished on time</dt><dd>${w.timed - w.late} of ${w.timed}</dd></div>` : ''}${w.stars !== null ? `<div><dt>Rating<small>${w.reviews} review${w.reviews === 1 ? '' : 's'}</small></dt><dd>${w.stars} of 5</dd></div>` : ''}</dl></section>`;
}

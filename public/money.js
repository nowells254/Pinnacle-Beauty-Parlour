'use strict';
// ---------------------------------------------------------------------------
// MONEY PAGES: the record, payments, expenses, worker pay, months, ways to pay
// ---------------------------------------------------------------------------
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2, 12));
const send = (url, body, method = 'POST') => api(url, { method, body: JSON.stringify(body) });
const niceDay = d => { const s = shortDay(d); return `${s.w} ${s.n} ${s.m} ${String(d).slice(0, 4)}`; };
const askWhy = what => { const r = prompt(`${what}\n\nWrite the reason:`); return r === null ? null : r.trim(); };
const minus = n => n ? '- ' + money(n) : money(0);
// Saves a form once, even when somebody taps twice
function onSave(form, work) {
  const key = newKey(), b = form.querySelector('[type=submit]'), word = b.textContent;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (b.disabled) return;
    b.disabled = true; b.textContent = 'Saving';
    try { await work(key); } catch (err) { feedback(form.querySelector('.feedback'), err.message, true); }
    if (b.isConnected) { b.disabled = false; b.textContent = word; }
  });
}
const wayPick = (ways, first) => `<div class="checks way-pick">${ways.map((w, i) => `<label><input type="radio" name="method" value="${esc(w.id)}" ${first ? first === w.id ? 'checked' : '' : i ? '' : 'checked'}><span>${esc(w.label)}</span></label>`).join('')}</div>`;

// ---- Taking a payment at the desk ----
async function paySheet(b, done) {
  let d;
  let gifts = [];
  try { [d, gifts] = await Promise.all([api('/api/desk/money'), b.status === 'Completed' || b.finished_at ? [] : api(`/api/desk/bookings/${encodeURIComponent(b.id)}/rewards`).catch(() => [])]); } catch (e) { return toast(e.message); }
  const left = b.price - b.paid, owner = user.role === 'admin';
  const box = openSheet('Confirm payment', `<form class="form"><div class="chosen"><strong>${esc(b.customer_name)}: ${esc(b.service_name)}</strong><span>Price ${money(b.price)}${b.paid ? `, already paid ${money(b.paid)}` : ''}</span><span>Left to pay: <b>${money(left)}</b></span></div>
    ${gifts.map(g => `<div class="duty gift"><span class="bk-main"><strong>This client has a reward: ${esc(g.worth)}</strong><span>${esc(g.why)}</span></span><button type="button" class="btn btn-main" data-gift="${esc(g.id)}">Use it, - ${money(g.off)}</button></div>`).join('')}
    <div class="${owner ? 'pair' : ''}">${owner ? `<label>Amount paid (${esc(config.currency)})<input name="amount" type="number" inputmode="numeric" min="0" step="1" max="${left}" value="${left}"></label>` : `<input name="amount" type="hidden" value="${left}">`}
    <label>Tip for the worker, if any<input name="tip" type="number" inputmode="numeric" min="0" step="1" placeholder="0"></label></div>
    <fieldset><legend>How did they pay?</legend>${wayPick(d.ways)}</fieldset>
    <label class="code-row">M-Pesa code from the SMS<input name="code" autocomplete="off" autocapitalize="characters" maxlength="14" placeholder="TLO4XY12AB"></label>
    ${owner ? `<label>Day it was paid<input name="day" type="date" value="${d.today}" max="${d.today}"></label>` : ''}
    <p class="pay-sum" aria-live="polite"></p><div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Confirm payment</button>
    ${owner ? '<button type="button" class="link" data-price>The price is different</button>' : ''}</form>`);
  const f = box.querySelector('form');
  const draw = () => {
    const w = d.ways.find(x => x.id === f.method.value), sum = Number(f.amount.value || 0) + Number(f.tip.value || 0), rest = left - Number(f.amount.value || 0);
    f.querySelector('.code-row').classList.toggle('hidden', !w || w.id === 'cash');
    f.querySelector('.pay-sum').textContent = `Total received: ${money(sum)}.${rest > 0 ? ` ${money(rest)} will still be left to pay.` : ''}`;
  };
  f.addEventListener('input', draw); draw();
  onSave(f, async key => {
    const body = { key, booking: b.id, amount: Number(f.amount.value || 0), tip: Number(f.tip.value || 0), method: f.method.value, code: f.code.value, day: f.day?.value };
    let r;
    try { r = await send('/api/desk/payments', body); } catch (e) {
      if (e.code !== 'same-code' || !confirm(`${e.message}\n\nDid one M-Pesa payment pay for both?`)) throw e;
      r = await send('/api/desk/payments', { ...body, again: true });
    }
    closeSheet(); toast(r.finished ? `Paid and completed. Receipt ${r.receipt}.` : `Paid. Receipt ${r.receipt}.`); done?.(); checkUnread(); receiptSheet(r.id);
  });
  f.querySelector('[data-price]')?.addEventListener('click', () => visitSheet(b, done, true));
  f.addEventListener('click', async e => {
    const g = e.target.closest('[data-gift]');
    if (!g) return;
    g.disabled = true;
    try {
      const r = await send(`/api/desk/bookings/${encodeURIComponent(b.id)}/reward`, { reward: g.dataset.gift });
      done?.();
      if (r.finished || r.price <= r.paid) { closeSheet(); return toast(r.finished ? 'Reward used. Nothing is left to pay, the visit is finished.' : 'Reward used. Nothing is left to pay.'); }
      toast('Reward used'); paySheet({ ...b, price: r.price, paid: r.paid }, done);
    } catch (x) { toast(x.message); g.disabled = false; }
  });
}

// ---- The client pays from the app ----
let payWays = null;
const loadWays = async () => { payWays = await api('/api/pay-ways').catch(() => payWays || { ways: [], deposit: 0 }); return payWays; };
const phoneWays = () => (payWays?.ways || []).filter(w => w.mpesa);
const depositOf = price => payWays?.deposit ? Math.ceil(price * payWays.deposit / 100) : 0;
async function clientPay(b, onlyDeposit) {
  await loadWays();
  const ways = phoneWays(), waiting = (b.payments || []).filter(p => p.status === 'waiting').reduce((n, p) => n + p.amount, 0), left = b.price - (b.paid || 0) - waiting, dep = Math.min(depositOf(b.price), left);
  if (!ways.length) return toast('Please pay at the salon.');
  const showDep = dep > 0 && dep < left && !b.paid && !waiting && b.status !== 'Completed';
  const steps = w => ({ till: ['Lipa na M-Pesa', 'Buy Goods and Services', `Till number: ${w.number}`], paybill: ['Lipa na M-Pesa', 'Pay Bill', `Business number: ${w.number}`, `Account number: ${w.account}`], send: ['Send Money', `Phone number: ${w.number}`], pochi: ['Lipa na M-Pesa', 'Pochi la Biashara', `Phone number: ${w.number}`] })[w.id];
  const box = openSheet('Pay by M-Pesa', `<form class="form"><div class="chosen"><strong>${esc(b.service_name)}</strong><span>Left to pay: ${money(left)}</span></div>
    <fieldset><legend>How much?</legend><div class="checks">${showDep ? `<label><input type="radio" name="much" value="${dep}" checked><span>Deposit, ${money(dep)}</span></label>` : ''}<label><input type="radio" name="much" value="${left}" ${showDep ? '' : 'checked'}><span>Everything, ${money(left)}</span></label><label><input type="radio" name="much" value=""><span>Another amount</span></label></div></fieldset>
    <label class="hidden" data-other>Amount (${esc(config.currency)})<input name="other" type="number" inputmode="numeric" min="1" step="1" max="${left}"></label>
    <fieldset><legend>Choose a way</legend>${wayPick(ways)}</fieldset><div class="how"></div>
    <label>M-Pesa code from the SMS<input name="code" required autocomplete="off" autocapitalize="characters" maxlength="14" placeholder="TLO4XY12AB"></label>
    <div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">I have paid</button><p class="quiet">We check it and send you a receipt here in the app.</p></form>`);
  const f = box.querySelector('form'), amount = () => Number(f.much.value || f.other.value || 0);
  const draw = () => {
    const w = ways.find(x => x.id === f.method.value);
    f.querySelector('[data-other]').classList.toggle('hidden', f.much.value !== '');
    f.querySelector('.how').innerHTML = `<ol><li>Open M-Pesa on your phone</li>${steps(w).map(s => `<li>${esc(s)}</li>`).join('')}<li>Amount: <b>${money(amount())}</b></li>${w.name ? `<li>Check that the name is <b>${esc(w.name)}</b></li>` : ''}</ol><button type="button" class="btn btn-soft" data-copy="${esc(w.number)}">Copy the number</button>`;
  };
  f.addEventListener('input', draw); draw();
  f.addEventListener('click', async e => { const c = e.target.closest('[data-copy]'); if (c) { try { await navigator.clipboard.writeText(c.dataset.copy); toast('Number copied'); } catch { toast(c.dataset.copy); } } });
  onSave(f, async key => { await send('/api/my/payments', { key, booking: b.id, amount: amount(), method: f.method.value, code: f.code.value }); closeSheet(); toast('Thank you. We will check it and send your receipt.'); loadDashTab(currentTab); });
}

// ---- The owner corrects a visit ----
async function visitSheet(b, done, onlyPrice) {
  const { team } = onlyPrice ? { team: [] } : await api('/api/desk/queue');
  const box = openSheet(onlyPrice ? 'Change the price' : 'Correct this visit', `<form class="form"><div class="chosen"><strong>${esc(b.customer_name)}: ${esc(b.service_name)}</strong></div>
    <label>Price (${esc(config.currency)})<input name="price" type="number" inputmode="numeric" min="0" step="1" required value="${b.price}"></label><label>Why did the price change?<input name="note" maxlength="200" placeholder="Extra hair, discount"></label>
    ${onlyPrice ? '' : `<label>Worker<select name="worker"><option value="">No worker</option>${team.map(w => `<option value="${esc(w.id)}" ${w.name === b.worker ? 'selected' : ''}>${esc(w.name)}</option>`).join('')}</select></label>${b.finished ? `<div class="pair"><label>Started<input name="started" type="time" required value="${esc(b.started)}"></label><label>Finished<input name="finished" type="time" required value="${esc(b.finished)}"></label></div>` : ''}<p class="quiet">If you change the worker, the commission moves to that worker.</p>`}
    <div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Save</button></form>`);
  const f = box.querySelector('form');
  onSave(f, async () => {
    const body = { price: Number(f.price.value), price_note: f.note.value };
    if (!onlyPrice) { if (team.some(w => w.name === b.worker) || !b.worker || f.worker.value) body.worker = f.worker.value; if (f.started) Object.assign(body, { started: f.started.value, finished: f.finished.value }); }
    await send('/api/admin/visits/' + encodeURIComponent(b.id), body, 'PATCH');
    closeSheet(); toast('Corrected'); done?.();
  });
}
function refundSheet(b, done) {
  const box = openSheet('Give money back', `<form class="form"><div class="chosen"><strong>${esc(b.customer_name)}: ${esc(b.service_name)}</strong><span>Paid ${money(b.paid)}</span></div>
    <label>Amount to give back (${esc(config.currency)})<input name="amount" type="number" inputmode="numeric" min="1" step="1" max="${b.paid}" required value="${b.paid}"></label>
    <fieldset><legend>How did you give it back?</legend>${wayPick([{ id: 'cash', label: 'Cash' }, { id: 'send', label: 'M-Pesa Send Money' }, { id: 'card', label: 'Bank' }])}</fieldset><label>Reason<input name="reason" required minlength="3" maxlength="200"></label>
    <div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Save</button></form>`);
  const f = box.querySelector('form');
  onSave(f, async key => { await send('/api/admin/refunds', { key, booking: b.id, amount: Number(f.amount.value), method: f.method.value, reason: f.reason.value }); closeSheet(); toast('Saved'); done?.(); });
}

// ================= THE MONEY PAGE =================
let moneyView = 'record', moneyAt = { kind: 'day', at: '' };
async function renderMoney(host) {
  const owner = user.role === 'admin', all = { record: ['Record', viewRecord, 'money'], pay: ['Payments', viewPayments, 'pay'], spend: ['Expenses', viewExpenses, 'expenses'], report: ['Worker report', viewReport, 'report'], workers: ['Worker pay', viewWorkers], months: ['Months', viewMonths], ways: ['Ways to pay', viewWays] };
  // Others see only the parts that the owner switched on
  const views = owner ? all : Object.fromEntries(Object.entries(all).filter(([, v]) => v[2] && can(v[2])));
  if (!views[moneyView]) moneyView = Object.keys(views)[0];
  if (Object.keys(views).length === 1) { host.innerHTML = '<div class="mv"></div>'; return views[moneyView][1](host.firstChild); }
  host.innerHTML = `<div class="chips scroll" id="mvChips">${Object.entries(views).map(([k, v]) => `<button type="button" data-mv="${k}">${v[0]}${k === 'pay' ? ' <b class="hidden" data-badge="topay"></b>' : ''}</button>`).join('')}</div><div class="mv"></div>`;
  const show = async k => {
    moneyView = k;
    $$('#mvChips [data-mv]').forEach(b => b.setAttribute('aria-pressed', b.dataset.mv === k));
    const box = document.createElement('div'); box.className = 'mv'; box.innerHTML = LOADING;
    host.querySelector('.mv').replaceWith(box); $('#dashTools').innerHTML = '';
    try { await views[k][1](box); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  };
  $('#mvChips').addEventListener('click', e => { const b = e.target.closest('[data-mv]'); if (b) show(b.dataset.mv); });
  checkUnread();
  await show(moneyView);
}

async function viewRecord(box) {
  const today = todayLocal();
  if (!moneyAt.at) moneyAt.at = today;
  const step = n => { const a = moneyAt.at; if (moneyAt.kind !== 'month') return addDays(a, n * (moneyAt.kind === 'week' ? 7 : 1)); const [y, m] = a.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
  const load = async () => {
    const r = await api(`/api/admin/money?kind=${moneyAt.kind}&at=${moneyAt.at}`);
    if (!box.isConnected) return;
    const t = r.totals, monthly = r.kind === 'month', name = r.kind === 'day' ? niceDay(r.from) : r.kind === 'week' ? `${niceDay(r.from)} to ${niceDay(r.to)}` : new Date(r.from + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const url = type => `/api/admin/money/file?kind=${r.kind}&at=${r.from}&type=${type}`;
    const rows = r.lines.map((l, i) => {
      const last = r.lines[i + 1]?.day !== l.day, d = last && r.kind !== 'day' && r.days.find(x => x.day === l.day);
      const head = r.kind !== 'day' && r.lines[i - 1]?.day !== l.day ? `<tr class="t-day"><th colspan="9">${esc(niceDay(l.day))}</th></tr>` : '';
      return `${head}<tr class="${l.kind === 'refund' ? 'back' : ''}"><td>${l.no}</td><td><strong>${esc(l.client)}</strong>${l.note ? `<small>${esc(l.note)}</small>` : ''}</td><td>${esc(l.service)}</td><td>${esc(l.worker || '-')}</td><td class="nw">${l.started ? `${l.started} to ${l.finished || '?'}` : '-'}</td><td>${esc(l.way || '-')}${l.code ? `<small>${esc(l.code)}</small>` : ''}</td><td class="n"><strong>${money(l.amount)}</strong></td><td class="n">${l.tip ? money(l.tip) : '-'}</td><td><button type="button" class="btn btn-line sm" data-line="${i}">More</button></td></tr>
        ${d ? `<tr class="t-sum"><td></td><td colspan="5">Total ${esc(l.weekday)}, ${d.clients} client${d.clients === 1 ? '' : 's'}</td><td class="n">${money(d.services)}</td><td class="n">${d.tips ? money(d.tips) : '-'}</td><td></td></tr>` : ''}`;
    }).join('');
    const parts = (title, list, label) => `<section class="card"><h2>${title}</h2><div class="tbl"><table><thead><tr><th>${label}</th><th class="n">Clients</th><th class="n">Paid</th><th class="n">Expenses</th><th class="n">Commission</th><th class="n">Left</th></tr></thead><tbody>${list}</tbody></table></div></section>`;
    const pr = (w, s) => `<tr><td>${w}</td><td class="n">${s.clients}</td><td class="n">${money(s.services)}</td><td class="n">${money(s.expenses)}</td><td class="n">${money(s.commission)}</td><td class="n"><strong>${money(s.left)}</strong></td></tr>`;
    box.innerHTML = `<div class="period"><div class="chips">${[['day', 'Day'], ['week', 'Week'], ['month', 'Month']].map(([k, n]) => `<button type="button" data-kind="${k}" aria-pressed="${k === moneyAt.kind}">${n}</button>`).join('')}</div>
        <div class="period-at"><button type="button" class="round" data-step="-1" aria-label="Before">${ic('back')}</button><input type="${monthly ? 'month' : 'date'}" id="mAt" aria-label="Choose" value="${monthly ? r.from.slice(0, 7) : moneyAt.at}" max="${monthly ? today.slice(0, 7) : today}"><button type="button" class="round next" data-step="1" aria-label="Next" ${step(1) > today ? 'disabled' : ''}>${ic('back')}</button></div>
        <div class="row"><a class="btn btn-main" href="${url('pdf')}" download>Download PDF</a><a class="btn btn-line" href="${url('csv')}" download>Excel</a></div></div>
      <h2 class="period-name">${esc(name)}${r.closed ? ' <span class="pill pill-Completed">Closed</span>' : ''}</h2>
      ${r.agree ? '' : '<div class="bad-sum">The totals do not agree. Please don\'t use this record, and tell your developer.</div>'}
      <section class="strip money-strip"><div><span>Money in</span><strong>${money(t.in)}</strong><small>${t.clients} client${t.clients === 1 ? '' : 's'}</small></div><div><span>Expenses</span><strong>${money(t.expenses)}</strong></div><div><span>For workers</span><strong>${money(t.commission + t.tips + t.salaries)}</strong><small>${monthly ? 'with salaries' : 'commission and tips'}</small></div><div class="${t.left < 0 ? 'loss' : 'gain'}"><span>${monthly ? (t.left < 0 ? 'Loss' : 'Profit') : 'Left'}</span><strong>${money(t.left)}</strong>${monthly ? '' : '<small>before salaries</small>'}</div></section>
      <section class="card"><h2>Clients and services</h2>${r.lines.length ? `<div class="tbl"><table class="lines"><thead><tr><th>No</th><th>Client</th><th>Service</th><th>Worker</th><th>Time</th><th>Paid with</th><th class="n">Paid</th><th class="n">Tip</th><th></th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td></td><td colspan="5">Total of all clients</td><td class="n">${money(t.services)}</td><td class="n">${money(t.tips)}</td><td></td></tr></tfoot></table></div>` : '<p class="quiet">Nothing recorded here yet. Payments show after you save them.</p>'}</section>
      ${monthly ? parts('Each week', r.weeks.map(w => pr(`${shortDay(w.from).n} to ${shortDay(w.to).n} ${shortDay(w.to).m}`, w)).join(''), 'Week') : ''}${r.kind !== 'day' && r.days.length ? parts('Each day', r.days.map(d => pr(`${esc(d.weekday)} ${shortDay(d.day).n}`, d)).join(''), 'Day') : ''}
      <div class="two even"><section class="card"><h2>How the ${money(t.left)} is counted</h2><dl class="sums"><div><dt>Paid for services</dt><dd>${money(t.services)}</dd></div><div><dt>Expenses</dt><dd>${minus(t.expenses)}</dd></div><div><dt>Commission</dt><dd>${minus(t.commission)}</dd></div>${monthly ? `<div><dt>Salaries</dt><dd>${minus(t.salaries)}</dd></div>` : ''}<div class="end"><dt>${monthly ? (t.left < 0 ? 'Loss' : 'Profit') : 'Left'}</dt><dd>${money(t.left)}</dd></div></dl><p class="quiet">Tips are not in this sum. They go fully to the workers.</p></section>
      <section class="card"><h2>Way of paying</h2><dl class="sums">${Object.entries(r.byWay).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${money(v)}</dd></div>`).join('')}<div class="end"><dt>Money in, with tips</dt><dd>${money(t.in)}</dd></div></dl></section>
      ${r.workers.length ? `<section class="card"><h2>Workers</h2><dl class="sums">${r.workers.map(w => `<div><dt>${esc(w.name)}<small>${w.jobs} service${w.jobs === 1 ? '' : 's'}. Commission ${money(w.commission)}${w.tips ? `, tips ${money(w.tips)}` : ''}${w.salary ? `, salary ${money(w.salary)}` : ''}</small></dt><dd>${money(w.total)}</dd></div>`).join('')}</dl></section>` : ''}
      ${r.expenses.length ? `<section class="card"><h2>Expenses</h2><dl class="sums">${Object.entries(r.byExpense).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${money(v)}</dd></div>`).join('')}<div class="end"><dt>Total</dt><dd>${money(t.expenses)}</dd></div></dl></section>` : ''}
      ${r.cancelled.length ? `<section class="card"><h2>Cancelled, not counted</h2><dl class="sums">${r.cancelled.map(c => `<div><dt>${esc(c.what)}: ${esc(c.who)} ${esc(c.receipt)}<small>${esc(c.reason)}</small></dt><dd><s>${money(c.amount)}</s></dd></div>`).join('')}</dl></section>` : ''}</div>`;
    box.onclick = e => {
      const k = e.target.closest('[data-kind]'), s = e.target.closest('[data-step]'), l = e.target.closest('[data-line]');
      if (k) { moneyAt.kind = k.dataset.kind; load(); }
      if (s) { moneyAt.at = step(Number(s.dataset.step)); if (moneyAt.at > today) moneyAt.at = today; load(); }
      if (l) lineSheet(r.lines[l.dataset.line], r.closed, load);
    };
    $('#mAt').addEventListener('change', e => { if (e.target.value) { moneyAt.at = e.target.value.length === 7 ? e.target.value + '-01' : e.target.value; load(); } });
  };
  await load();
}
function lineSheet(l, closed, done) {
  const own = user.role === 'admin', paid = l.amount, b = { id: l.booking, customer_name: l.client, service_name: l.service, price: l.price, worker: l.worker, started: l.started, finished: l.finished };
  const box = openSheet(l.client, `<div class="stack"><dl class="sums"><div><dt>${esc(l.service)}</dt><dd>${money(l.amount)}</dd></div><div><dt>Price</dt><dd>${money(l.price)}</dd></div>${l.receipt ? `<div><dt>Receipt</dt><dd>${esc(l.receipt)}</dd></div><div><dt>Recorded by</dt><dd>${esc(l.by)}</dd></div>` : ''}</dl>
    ${l.receipt ? '<button type="button" class="btn btn-main" data-a="receipt">Open the receipt</button>' : ''}${!own ? '' : closed ? '<p class="quiet">This month is closed, so it cannot change. You can still give money back today.</p>' : '<button type="button" class="btn btn-soft" data-a="fix">Correct price, worker or time</button>'}
    ${own && l.receipt && l.kind !== 'refund' && paid > 0 ? '<button type="button" class="btn btn-line" data-a="back">Give money back</button>' : ''}${own && l.receipt && !closed ? '<button type="button" class="btn btn-line" data-a="cancel">Cancel this record, it was a mistake</button>' : ''}</div>`);
  box.firstChild.addEventListener('click', async e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'receipt') receiptSheet(l.id);
    if (a === 'fix') visitSheet(b, done);
    if (a === 'back') refundSheet({ ...b, paid }, done);
    if (a === 'cancel') { const why = askWhy(`Cancel ${l.receipt}, ${money(l.amount + l.tip)}? It stays in the list of cancelled records.`); if (why === null) return; try { await send(`/api/desk/payments/${encodeURIComponent(l.id)}/cancel`, { reason: why }); closeSheet(); toast('Cancelled'); done(); } catch (err) { toast(err.message); } }
  });
}

async function viewPayments(box) {
  const owner = user.role === 'admin';
  const load = async () => {
    const d = await api('/api/desk/money');
    if (!box.isConnected) return;
    const c = d.cash;
    const item = (t, s, act) => `<article class="bk pay-row"><div class="bk-main"><strong>${t}</strong>${s}</div><div class="bk-act">${act}</div></article>`;
    box.innerHTML = `<div class="two"><div class="stack">
      <section class="card rows ${d.waiting.length ? 'z-special tint' : ''}"><h2>Payments to check <b class="count">${d.waiting.length}</b></h2>${d.waiting.map(p => item(`${esc(p.customer_name)}, ${money(p.amount)}`, `<span>${esc(p.service_name)}, ${esc(p.way)}</span><span>Code <b class="mono">${esc(p.code)}</b>, sent ${esc(dayWord(p.day))}</span>`, `<button type="button" class="btn btn-main" data-ok="${esc(p.id)}">Received</button><button type="button" class="btn btn-line" data-no="${esc(p.id)}">Not received</button>`)).join('') || '<p class="quiet">Nothing to check. When a client pays from the app, compare the code with your M-Pesa messages here.</p>'}</section>
      ${d.due.length ? `<section class="card rows"><h2>Being served, not paid yet <b class="count">${d.due.length}</b></h2>${d.due.map(b => item(esc(b.customer_name), `<span>${esc(b.service_name)}${b.worker_name ? `, with ${esc(b.worker_name)}` : ''}${b.work_done_at ? '. Work done' : ''}</span><span>To pay: <b>${money(b.price - b.paid)}</b></span>`, b.sent ? '<span class="quiet">Check the code above</span>' : `<button type="button" class="btn btn-main" data-pay="${esc(b.id)}">Confirm payment</button>`)).join('')}</section>` : ''}
      <section class="card rows"><h2>Finished, not fully paid <b class="count">${d.owed.length}</b></h2>${d.owed.map(b => item(esc(b.customer_name), `<span>${esc(b.service_name)}, ${esc(dayWord(b.day))}</span><span>Left to pay: <b>${money(b.price - b.paid)}</b></span>`, `<button type="button" class="btn btn-main" data-pay="${esc(b.id)}">Confirm payment</button>`)).join('') || '<p class="quiet">Everybody has paid.</p>'}</section>
      ${owner && d.lost.length ? `<section class="card rows"><h2>Paid, but the visit did not happen</h2>${d.lost.map(b => item(`${esc(b.customer_name)}, ${money(b.paid)}`, `<span>${esc(b.service_name)}, ${b.status === 'Missed' ? 'did not come' : 'cancelled'}</span>`, `<button type="button" class="btn btn-soft" data-keep="${esc(b.id)}">Keep it</button><button type="button" class="btn btn-line" data-back="${esc(b.id)}">Give back</button>`)).join('')}</section>` : ''}
      <section class="card rows"><h2>Recorded today <b class="count">${d.taken.filter(p => p.status === 'ok').length}</b></h2>${d.taken.map(p => item(`${esc(p.customer_name)}, ${p.status === 'cancelled' ? `<s>${money(p.amount + p.tip)}</s>` : money(p.amount + p.tip)}`, `<span>${esc(p.service_name)}, ${esc(p.way)} ${esc(p.code)}</span><span>${esc(p.receipt)}, by ${esc(p.by_name)}${p.status === 'cancelled' ? `. Cancelled: ${esc(p.cancel_reason)}` : ''}</span>`, `<button type="button" class="btn btn-soft" data-receipt="${esc(p.id)}">Receipt</button>`)).join('') || '<p class="quiet">No payments today yet.</p>'}</section></div>
      ${!c ? '' : `<form class="card form" id="cashForm"><h2>Count the cash</h2><p class="quiet">Do this at the end of the day.</p>
        <label>Cash in the drawer this morning<input name="opening" type="number" inputmode="numeric" min="0" step="1" required value="${c.opening}"></label>
        <dl class="sums"><div><dt>Cash received today</dt><dd>${money(c.in)}</dd></div>${c.shop ? `<div><dt>Cash from the shop today</dt><dd>${money(c.shop)}</dd></div>` : ''}<div><dt>Cash paid out today</dt><dd>${minus(c.out)}</dd></div><div class="end"><dt>There should be</dt><dd id="cashShould">${money(c.should)}</dd></div></dl>
        <label>Cash you counted now<input name="counted" type="number" inputmode="numeric" min="0" step="1" required value="${c.counted ?? ''}"></label><label>Cash you leave for tomorrow<input name="left" type="number" inputmode="numeric" min="0" step="1" required value="${c.left ?? ''}"></label><label>Note, if any<input name="note" maxlength="200" value="${esc(c.note)}"></label>
        <p class="pay-sum" id="cashSay" aria-live="polite"></p><div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Save the count</button></form>`}</div>`;
    const f = c && $('#cashForm'), draw = () => {
      const should = Number(f.opening.value || 0) + c.in + c.shop - c.out, diff = Number(f.counted.value) - should;
      $('#cashShould').textContent = money(should);
      $('#cashSay').textContent = f.counted.value === '' ? '' : diff === 0 ? 'It matches exactly.' : diff > 0 ? `There is ${money(diff)} too much.` : `${money(-diff)} is missing.`;
    };
    if (f) f.addEventListener('input', draw), draw();
    if (f) onSave(f, async () => { await send('/api/desk/cash', { opening: Number(f.opening.value), counted: Number(f.counted.value), left: Number(f.left.value), note: f.note.value }); toast('Count saved'); load(); });
    box.onclick = async e => {
      const g = k => e.target.closest(`[data-${k}]`)?.dataset[k];
      try {
        if (g('ok')) { const p = d.waiting.find(x => x.id === g('ok')); if (confirm(`Did ${money(p.amount)} with code ${p.code} really arrive?`)) { const r = await send(`/api/desk/payments/${encodeURIComponent(p.id)}/confirm`, {}); toast(`Confirmed. Receipt ${r.receipt} was sent to the client.`); load(); checkUnread(); } }
        if (g('no')) { const why = askWhy('This payment did not arrive? The client is told.'); if (why !== null) { await send(`/api/desk/payments/${encodeURIComponent(g('no'))}/cancel`, { reason: why }); toast('The client was told'); load(); checkUnread(); } }
        if (g('pay')) paySheet([...d.due, ...d.owed].find(x => x.id === g('pay')), load);
        if (g('receipt')) receiptSheet(g('receipt'));
        if (g('keep') && confirm('Keep this money? It stays in your income.')) { await send(`/api/admin/visits/${encodeURIComponent(g('keep'))}/keep-deposit`, {}); load(); }
        if (g('back')) refundSheet(d.lost.find(x => x.id === g('back')), load);
      } catch (err) { toast(err.message); }
    };
  };
  await load();
}

const KINDS_OF_EXPENSE = ['Rent', 'Products', 'Electricity', 'Water', 'Internet and airtime', 'Transport', 'Repairs', 'Equipment', 'Adverts', 'Licences and tax', 'Food and tea', 'Other'];
const OUT_WAYS = [{ id: 'cash', label: 'Cash from the drawer' }, { id: 'send', label: 'M-Pesa' }, { id: 'card', label: 'Bank' }];
let spendMonth = '';
async function viewExpenses(box) {
  const today = todayLocal();
  spendMonth = spendMonth || today.slice(0, 7);
  $('#dashTools').innerHTML = '<button type="button" class="btn btn-main" id="addSpend">Add an expense</button>';
  const load = async () => {
    const r = await api(`/api/admin/money?kind=month&at=${spendMonth}-01`);
    if (!box.isConnected) return;
    box.innerHTML = `<div class="period"><label class="inline">Month <input type="month" id="spMonth" value="${spendMonth}" max="${today.slice(0, 7)}"></label>${r.closed ? '<span class="pill pill-Completed">Closed</span>' : ''}</div>
      <div class="two"><section class="card rows"><h2>Expenses <b class="count">${r.expenses.length}</b></h2>${[...r.expenses].reverse().map(e => `<article class="bk pay-row"><div class="bk-main"><strong>${esc(e.kind)}, ${money(e.amount)}</strong><span>${esc(niceDay(e.day))}, ${esc(e.way)}</span>${e.note ? `<em>${esc(e.note)}</em>` : ''}</div><div class="bk-act">${r.closed || user.role !== 'admin' ? '' : `<button type="button" class="btn btn-line" data-x="${esc(e.id)}">Cancel</button>`}</div></article>`).join('') || '<p class="quiet">No expenses this month.</p>'}</section>
      <section class="card"><h2>This month</h2><dl class="sums">${Object.entries(r.byExpense).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${money(v)}</dd></div>`).join('')}<div class="end"><dt>Total expenses</dt><dd>${money(r.totals.expenses)}</dd></div></dl>${user.role === 'admin' ? '<p class="quiet">This total is taken off your profit by itself.</p>' : ''}</section></div>`;
    $('#spMonth').addEventListener('change', e => { if (e.target.value) { spendMonth = e.target.value; load(); } });
    box.onclick = async e => { const x = e.target.closest('[data-x]'); if (!x) return; const why = askWhy('Cancel this expense?'); if (why === null) return; try { await send(`/api/admin/expenses/${encodeURIComponent(x.dataset.x)}/cancel`, { reason: why }); toast('Cancelled'); load(); } catch (err) { toast(err.message); } };
  };
  $('#addSpend').addEventListener('click', () => {
    const s = openSheet('Add an expense', `<form class="form"><label>What was it for?<select name="kind">${KINDS_OF_EXPENSE.map(k => `<option>${k}</option>`).join('')}</select></label><label>Amount (${esc(config.currency)})<input name="amount" type="number" inputmode="numeric" min="1" step="1" required></label><label>Day<input name="day" type="date" required value="${today}" max="${today}"></label>
      <fieldset><legend>How did you pay?</legend>${wayPick(OUT_WAYS)}</fieldset><label>Note<input name="note" maxlength="200" placeholder="6 packs of braiding hair"></label><div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Save</button></form>`), f = s.querySelector('form');
    onSave(f, async key => { await send('/api/admin/expenses', { key, kind: f.kind.value, amount: Number(f.amount.value), day: f.day.value, method: f.method.value, note: f.note.value }); closeSheet(); toast('Expense saved'); spendMonth = f.day.value.slice(0, 7); load(); });
  });
  await load();
}

async function viewWorkers(box) {
  const load = async () => {
    const d = await api('/api/admin/pay');
    if (!box.isConnected) return;
    const say = w => { const all = w.rates.find(r => r.scope === 'all'), n = w.rates.length - (all ? 1 : 0); return [w.rates.length ? `Commission ${all ? all.pct + '%' : 'by service'}${all && n ? `, and ${n} different` : ''}` : 'No commission', w.salary ? `Salary ${money(w.salary)} a month` : 'No salary'].join('. '); };
    box.innerHTML = `<section class="card rows"><h2>What each worker earns</h2>${d.workers.map(w => `<article class="cl"><span>${avatarHtml(w.name, w.avatarUrl, 46)}</span><div class="bk-main"><strong>${esc(w.name)}</strong><span>${esc(say(w))}</span><span>This month: ${money(w.monthEarned + w.monthSalary)}${w.monthSalary ? `, with salary ${money(w.monthSalary)}` : ''}</span><span class="${w.owed > 0 ? 'same' : ''}">${w.owed > 0 ? `Not paid out yet: ${money(w.owed)}` : w.owed < 0 ? `Paid in advance: ${money(-w.owed)}` : 'Nothing to pay out'}</span></div>
      <div class="bk-act"><button type="button" class="btn btn-soft" data-set="${esc(w.id)}">Set pay</button><button type="button" class="btn btn-main" data-out="${esc(w.id)}">Pay out</button>${w.salary || w.monthSalary ? moreMenu(w.name, [`<button type="button" data-ms="${esc(w.id)}">Salary for this month only</button>`]) : ''}</div></article>`).join('')}</section>
      <p class="quiet">A new commission counts for work finished after you save it. Work that is already finished keeps its old commission.</p>`;
    box.onclick = async e => {
      const g = k => d.workers.find(w => w.id === e.target.closest(`[data-${k}]`)?.dataset[k]), s = g('set'), o = g('out'), m = g('ms');
      if (s) setPay(s, d, load);
      if (o) {
        const f = openSheet(`Pay ${o.name}`, `<form class="form"><p>${o.owed > 0 ? `Not paid out yet: <b>${money(o.owed)}</b>` : 'Nothing is waiting. This will be a payment in advance.'}</p><label>Amount (${esc(config.currency)})<input name="amount" type="number" inputmode="numeric" min="1" step="1" required value="${o.owed > 0 ? o.owed : ''}"></label><label>Day<input name="day" type="date" required value="${todayLocal()}" max="${todayLocal()}"></label><fieldset><legend>How did you pay?</legend>${wayPick(OUT_WAYS)}</fieldset><label>Note, if any<input name="note" maxlength="200"></label><div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Save</button></form>`).querySelector('form');
        onSave(f, async key => { await send('/api/admin/payouts', { key, worker: o.id, amount: Number(f.amount.value), day: f.day.value, method: f.method.value, note: f.note.value }); closeSheet(); toast('Saved. The worker was told.'); load(); });
      }
      if (m) { const v = prompt(`Salary of ${m.name} for this month only:`, m.monthSalary); if (v === null) return; try { await send('/api/admin/month-salary', { month: d.month, worker: m.id, amount: v.trim() }, 'PUT'); toast('Saved'); load(); } catch (err) { toast(err.message); } }
    };
  };
  await load();
}
function setPay(w, d, done) {
  const rate = s => w.rates.find(r => r.scope === s)?.pct ?? '', words = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
  const own = [...new Set([...words(w.staff_categories), ...d.services.filter(s => words(w.staff_services).includes(s.id)).map(s => s.category)])], cats = own.length ? [...own.filter(c => d.categories.includes(c)), ...d.categories.filter(c => !own.includes(c) && (rate('cat:' + c) !== '' || d.services.some(s => s.category === c && rate('svc:' + s.id) !== '')))] : d.categories;
  const inp = (s, label, small) => `<label class="rate ${small ? 'small' : ''}"><span>${esc(label)}</span><span class="pct"><input type="number" inputmode="decimal" min="0" max="100" step="0.5" data-scope="${esc(s)}" value="${rate(s)}" aria-label="Commission for ${esc(label)}">%</span></label>`;
  const f = openSheet(`Pay of ${w.name}`, `<form class="form"><label>Salary each month (${esc(config.currency)}), empty if none<input name="salary" type="number" inputmode="numeric" min="0" step="1" value="${w.salary || ''}"></label>
    <fieldset><legend>Commission</legend>${inp('all', 'All services')}<p class="quiet">Different for some services? Fill in only those. Empty means the same as "All services".</p>${cats.map(c => `<div class="rate-group">${inp('cat:' + c, c)}<details class="fold" ${d.services.some(s => s.category === c && rate('svc:' + s.id) !== '') ? 'open' : ''}><summary>Single services in ${esc(c)}</summary>${d.services.filter(s => s.category === c).map(s => inp('svc:' + s.id, s.name, true)).join('')}</details></div>`).join('')}</fieldset>
    <div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Save</button></form>`).querySelector('form');
  onSave(f, async () => { await send('/api/admin/pay/' + encodeURIComponent(w.id), { salary: Number(f.salary.value || 0), rates: [...f.querySelectorAll('[data-scope]')].filter(i => i.value !== '').map(i => ({ scope: i.dataset.scope, pct: Number(i.value) })) }, 'PUT'); closeSheet(); toast('Saved'); done(); });
}

async function viewMonths(box) {
  const load = async () => {
    const list = await api('/api/admin/months');
    if (!box.isConnected) return;
    box.innerHTML = `<section class="card rows"><h2>Your months</h2>${list.map(m => `<article class="bk pay-row"><div class="bk-main"><strong>${esc(m.name)}</strong><span>Money in ${money(m.totals.in)}, expenses ${money(m.totals.expenses)}</span><span>${m.totals.left < 0 ? 'Loss' : 'Profit'}${m.state === 'now' ? ' so far' : ''}: <b>${money(m.totals.left)}</b></span></div>${m.state === 'closed' ? '<span class="pill pill-Completed">Closed</span>' : m.state === 'now' ? '<span class="pill pill-Confirmed">Now</span>' : '<span class="pill pill-Requested">Ready to close</span>'}
      <div class="bk-act">${m.state === 'ready' ? `<button type="button" class="btn btn-main" data-close="${m.month}" data-name="${esc(m.name)}">Close</button>` : ''}<button type="button" class="btn btn-soft" data-see="${m.month}">Open</button><a class="btn btn-line" href="/api/admin/money/file?kind=month&at=${m.month}-01" download>PDF</a></div></article>`).join('')}</section>
      <p class="quiet">A new month starts by itself on the 1st. You have until the 7th to add missing payments or expenses to the old month and close it. After that, the app closes it by itself. A closed month is stored and never changes.</p>`;
    box.onclick = async e => {
      const s = e.target.closest('[data-see]'), c = e.target.closest('[data-close]');
      if (s) { moneyAt = { kind: 'month', at: s.dataset.see + '-01' }; $('#mvChips [data-mv=record]').click(); }
      if (c && confirm(`Close ${c.dataset.name}?\n\nCheck first that all payments and expenses are in. A closed month can never change.`)) { try { await send(`/api/admin/months/${c.dataset.close}/close`, {}); toast(`${c.dataset.name} is closed and stored`); load(); } catch (err) { toast(err.message); } }
    };
  };
  await load();
}
async function viewWays(box) {
  const d = await api('/api/admin/pay-setup'), w = d.ways;
  const say = { till: 'Till number', paybill: 'Paybill number', send: 'Phone number', pochi: 'Pochi phone number' };
  box.innerHTML = `<form class="card form ways"><h2>How can clients pay?</h2><p class="quiet">Tick the ways you accept. Clients see these numbers when they choose to pay from the app.</p>
    ${Object.entries(d.labels).map(([k, label]) => `<div class="way" data-k="${k}"><label class="tickbox"><input type="checkbox" name="on" ${w[k]?.on ? 'checked' : ''}> ${esc(label)}</label>${say[k] ? `<div class="pair way-more"><label>${say[k]}<input name="number" inputmode="tel" maxlength="30" autocomplete="off" value="${esc(w[k]?.number || '')}"></label>${k === 'paybill' ? `<label>Account number<input name="account" maxlength="40" autocomplete="off" value="${esc(w[k]?.account || '')}"></label>` : ''}<label>Name that shows in M-Pesa<input name="name" maxlength="60" value="${esc(w[k]?.name || '')}"></label></div>` : ''}</div>`).join('')}
    <h2>Deposit</h2><label class="tickbox"><input type="checkbox" id="depOn" ${d.deposit.on ? 'checked' : ''}> Clients may pay a deposit when they book. Nobody has to.</label><label>Deposit, in percent of the price<input id="depPct" type="number" inputmode="numeric" min="1" max="100" step="1" required value="${d.deposit.pct}"></label>
    <div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Save</button></form>`;
  const f = box.querySelector('form'), draw = () => f.querySelectorAll('.way').forEach(x => x.querySelector('.way-more')?.classList.toggle('hidden', !x.querySelector('[name=on]').checked));
  f.addEventListener('change', draw); draw();
  onSave(f, async () => {
    const ways = {};
    f.querySelectorAll('.way').forEach(x => { const v = n => x.querySelector(`[name=${n}]`)?.value || ''; ways[x.dataset.k] = { on: x.querySelector('[name=on]').checked, number: v('number'), account: v('account'), name: v('name') }; });
    await send('/api/admin/pay-setup', { ways, deposit: { on: $('#depOn').checked, pct: Number($('#depPct').value) } }, 'PUT');
    feedback(f.querySelector('.feedback'), ''); toast('Saved');
  });
}

// ---- Small pieces on other pages ----
async function moneyCard(slot) {
  const t = await api('/api/admin/money/today');
  if (!slot.isConnected) return;
  const big = $('#moneyTile strong');
  if (big) big.textContent = money(t.in);
  if (t.owed || t.waiting || t.ready) slot.innerHTML = `<section class="card"><h2>Money to look at</h2><dl class="sums">${t.owed ? `<div><dt>Finished, not paid yet</dt><dd>${money(t.owed)}</dd></div>` : ''}${t.waiting ? `<div><dt>Payments to check</dt><dd>${t.waiting}</dd></div>` : ''}</dl>${t.ready ? `<p class="same">${esc(t.ready)} is ready to close.</p>` : ''}<button type="button" class="btn btn-soft" data-goto="money">Open Money</button></section>`;
}
async function earnCard(slot) {
  const e = await api('/api/my/earnings');
  if (!slot.isConnected) return;
  slot.innerHTML = `<section class="card"><h2>My earnings this month</h2><dl class="sums"><div><dt>Today</dt><dd>${money(e.today)}</dd></div><div><dt>Commission</dt><dd>${money(e.commission)}</dd></div><div><dt>Tips</dt><dd>${money(e.tips)}</dd></div>${e.salary ? `<div><dt>Salary</dt><dd>${money(e.salary)}</dd></div>` : ''}<div class="end"><dt>Total</dt><dd>${money(e.commission + e.tips + e.salary)}</dd></div></dl>
    ${e.list.length ? `<details class="fold"><summary>See each service</summary><dl class="sums">${e.list.map(x => `<div><dt>${esc(x.service_name)}<small>${esc(dayWord(x.day))}, ${x.pct}%${x.tip ? `, tip ${money(x.tip)}` : ''}</small></dt><dd>${money(x.commission + x.tip)}</dd></div>`).join('')}</dl></details>` : ''}${e.paid.length ? `<details class="fold"><summary>Paid to you</summary><dl class="sums">${e.paid.map(x => `<div><dt>${esc(dayWord(x.day))}<small>${esc(x.way)}</small></dt><dd>${money(x.amount)}</dd></div>`).join('')}</dl></details>` : ''}</section>`;
}
const payInfo = b => {
  const wait = (b.payments || []).filter(p => p.status === 'waiting').reduce((n, p) => n + p.amount, 0), no = (b.payments || []).filter(p => p.status === 'cancelled').pop(), left = b.price - (b.paid || 0);
  return (b.paid ? `<span>Paid ${money(b.paid)}${left > 0 ? `, left to pay ${money(left)}` : ''}</span>` : '') + (wait ? `<span class="same">We are checking your payment of ${money(wait)}</span>` : no && left > 0 && !b.paid ? `<span class="same">Payment not found: ${esc(no.cancel_reason)}</span>` : '');
};

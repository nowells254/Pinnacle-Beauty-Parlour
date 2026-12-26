'use strict';
// ---------------------------------------------------------------------------
// SHOP PAGES: items, stock and dates, selling, and the shop's own record
// ---------------------------------------------------------------------------
let shopView = 'items', shopFilter = 'all', shopAt = { kind: 'day', at: '' };
const shopDay = d => { const s = shortDay(d); return `${s.n} ${s.m} ${String(d).slice(0, 4)}`; };
const pcs = n => `${n} piece${n === 1 ? '' : 's'}`;
const shopReceipt = id => receiptSheet(id, '/api/desk/shop/receipts/');

async function renderShop(host) {
  const owner = user.role === 'admin', views = { items: ['Items', shopItems], today: ['Sold today', shopToday], ...(can('shopmoney') ? { record: ['Record', shopRecord] } : {}) };
  if (!views[shopView]) shopView = 'items';
  host.innerHTML = `<div class="chips scroll" id="shChips">${Object.entries(views).map(([k, v]) => `<button type="button" data-sv="${k}">${v[0]}</button>`).join('')}</div><div class="shv"></div>`;
  const show = async k => {
    shopView = k;
    $$('#shChips [data-sv]').forEach(b => b.setAttribute('aria-pressed', b.dataset.sv === k));
    const box = document.createElement('div'); box.className = 'shv'; box.innerHTML = LOADING;
    host.querySelector('.shv').replaceWith(box); $('#dashTools').innerHTML = '';
    try { await views[k][1](box, owner); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  };
  $('#shChips').addEventListener('click', e => { const b = e.target.closest('[data-sv]'); if (b) show(b.dataset.sv); });
  await show(shopView);
}

const stateText = i => i.state === 'out' ? '<b class="tagx bad">Out of stock</b>' : i.state === 'low' ? `<b class="tagx warn">Only ${i.left} left</b>` : `<b class="tagx">${i.left} left</b>`;
const expiryText = i => [i.nextExpiry && `<span class="${i.soon ? 'same' : ''}">${i.soon ? 'Expires soon' : 'Expires'}: ${shopDay(i.nextExpiry)}</span>`, i.expired && `<span class="same">${pcs(i.expired)} expired, do not sell</span>`].filter(Boolean).join('');

let shopGroup = '';
async function shopItems(box, owner) {
  let d = await api('/api/desk/shop');
  if (can('items')) $('#dashTools').innerHTML = '<button type="button" class="btn btn-main" id="shAdd">Add a new item</button>';
  const sets = { all: ['All', () => true], out: ['Out of stock', i => i.state === 'out'], low: ['Low', i => i.state === 'low'], exp: ['Expiring', i => i.soon || i.expired] };
  if (!sets[shopFilter]) shopFilter = 'all';
  box.innerHTML = `<div class="tools"><label class="find">${ic('search', 19)}<input id="shFind" type="search" placeholder="Search a name, a group or the sticker number" aria-label="Search items"></label><button type="button" class="btn btn-soft" id="shScan">${ic('scan', 20)}Scan</button></div><div class="chips" id="shSets"></div><div id="shList"></div>`;
  const rowsOf = (list, g) => list.filter(i => i.group === g).map(i => `<article class="bk shop-it" data-id="${esc(i.id)}"><div class="bk-main"><strong>${esc(i.full)}</strong>${i.code ? `<span>Sticker number ${esc(i.code)}</span>` : ''}${expiryText(i)}</div>
        <div class="shop-num"><strong>${money(i.price)}</strong>${stateText(i)}</div><div class="bk-act"><button type="button" class="btn btn-main" data-a="sell" ${i.left ? '' : 'disabled'}>Sold</button><button type="button" class="btn btn-line" data-a="see">Stock</button></div></article>`).join('');
  const draw = () => {
    const q = $('#shFind').value.trim().toLowerCase(), list = d.items.filter(i => q ? q.split(/\s+/).every(w => `${i.full} ${i.group} ${i.code}`.toLowerCase().includes(w)) : sets[shopFilter][1](i));
    const names = [...new Set(list.map(i => i.group))], bubbles = !q && shopFilter === 'all' && names.length > 1;
    $('#shSets').innerHTML = Object.entries(sets).map(([k, [n, f]]) => `<button type="button" data-f="${k}" aria-pressed="${!q && k === shopFilter}">${n} <b>${d.items.filter(f).length}</b></button>`).join('');
    $('#shList').innerHTML = !d.items.length ? `<div class="empty">${can('items') ? 'No items yet. Tap "Add a new item" to record your first stock.' : 'No items yet. The owner records them.'}</div>` : !list.length ? emptyBox('search', 'Nothing here', 'No item matches this.')
      : bubbles ? '' : names.map(g => `<section class="card rows"><h2>${esc(g)}</h2>${rowsOf(list, g)}</section>`).join('');
    if (bubbles) bubbleGrid($('#shList'), names.map(name => ({ name, icon: shopIcon(name) })), { open: shopGroup, label: 'Groups of items', onOpen: g => { shopGroup = g; }, html: g => `<div class="card rows">${rowsOf(list, g)}</div>` });
  };
  const load = async () => { d = await api('/api/desk/shop'); if (box.isConnected) draw(); };
  draw();
  $('#shFind').addEventListener('input', draw);
  $('#shAdd')?.addEventListener('click', () => itemForm(d, null, load));
  // What to do with a scanned sticker
  const found = async code => {
    if (!code) return;
    const i = d.items.find(x => x.code && sameBar(x.code) === sameBar(code));
    if (!i) return can('items') ? (confirm(`No item has the number ${code} yet. Record it as a new item now?`) && itemForm(d, null, load, code)) : toast('No item has this number. Search it by name.');
    if (can('sell') && !can('stock')) return i.left ? sellSheet(d, i, load) : toast(`${i.full} is out of stock`);
    openSheet(i.full, `<div class="chosen"><strong>${money(i.price)}</strong><span>${pcs(i.left)} to sell</span></div><div class="stack">${can('sell') ? `<button type="button" class="btn btn-main big" data-z="sell" ${i.left ? '' : 'disabled'}>Sold</button>` : ''}${can('stock') ? '<button type="button" class="btn btn-soft big" data-z="add">Add stock</button>' : ''}<button type="button" class="btn btn-line big" data-z="see">See the stock</button></div>`).onclick = e => { const z = e.target.closest('[data-z]')?.dataset.z; if (z === 'sell') sellSheet(d, i, load); if (z === 'add') stockForm(i, load); if (z === 'see') stockSheet(d, i, owner, load); };
  };
  $('#shScan').addEventListener('click', async () => found(await Scan.open()));
  // A hand scanner types the number and presses Enter
  $('#shFind').addEventListener('keydown', e => { const v = e.target.value.trim(); if (e.key === 'Enter' && v && d.items.some(x => x.code && sameBar(x.code) === sameBar(v))) { e.preventDefault(); e.target.value = ''; draw(); found(v); } });
  box.addEventListener('click', e => {
    const f = e.target.closest('[data-f]'), a = e.target.closest('[data-a]');
    if (f) { shopFilter = f.dataset.f; $('#shFind').value = ''; draw(); }
    if (!a) return;
    const i = d.items.find(x => x.id === a.closest('[data-id]').dataset.id);
    if (a.dataset.a === 'sell') sellSheet(d, i, load); else stockSheet(d, i, owner, load);
  });
}

// ---- Selling: the price is only shown, never typed ----
function sellSheet(d, first, done) {
  const lines = [{ i: first, qty: 1 }];
  const box = openSheet('Sell', `<form class="form"><div id="slLines"></div><div class="with-scan"><label id="slMore">Add another item<select name="more"></select></label><button type="button" class="btn btn-line" data-scan>${ic('scan', 20)}Scan</button></div>
    <p class="pay-sum" id="slSum" aria-live="polite"></p><fieldset><legend>How did they pay?</legend>${wayPick(d.ways)}</fieldset>
    <label class="code-row">M-Pesa code from the SMS<input name="code" autocomplete="off" autocapitalize="characters" maxlength="14" placeholder="TLO4XY12AB"></label>
    <div class="pair"><label>Buyer's name, if they give it<input name="buyer" maxlength="100" autocomplete="off"></label><label>Phone, to send the receipt<input name="tel" type="tel" maxlength="20" autocomplete="off" placeholder="07XX XXX XXX"></label></div>
    <div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Confirm payment</button></form>`);
  const f = box.querySelector('form'), total = () => lines.reduce((a, l) => a + l.qty * l.i.price, 0);
  const draw = () => {
    $('#slLines').innerHTML = lines.map((l, n) => `<div class="sell-line"><span class="bk-main"><strong>${esc(l.i.full)}</strong><span>${money(l.i.price)} each, ${l.i.left} in stock</span></span><span class="qty"><button type="button" data-q="-1" data-n="${n}" aria-label="One less ${esc(l.i.full)}">-</button><b aria-label="Pieces">${l.qty}</b><button type="button" data-q="1" data-n="${n}" aria-label="One more ${esc(l.i.full)}" ${l.qty >= l.i.left ? 'disabled' : ''}>+</button></span><strong class="sell-amt">${money(l.qty * l.i.price)}</strong></div>`).join('');
    const rest = d.items.filter(i => i.left && !lines.some(l => l.i.id === i.id));
    $('#slMore').classList.toggle('hidden', !rest.length);
    f.more.innerHTML = '<option value="">Choose, if they buy more</option>' + rest.map(i => `<option value="${esc(i.id)}">${esc(i.full)}, ${money(i.price)}</option>`).join('');
    $('#slSum').textContent = `Total to pay: ${money(total())}`;
    const w = d.ways.find(x => x.id === f.method?.value);
    f.querySelector('.code-row').classList.toggle('hidden', !w || w.id === 'cash');
  };
  draw();
  f.addEventListener('change', e => { if (e.target.name === 'more' && e.target.value) lines.push({ i: d.items.find(i => i.id === e.target.value), qty: 1 }); draw(); });
  f.addEventListener('click', async e => {
    if (!e.target.closest('[data-scan]')) return;
    const code = await Scan.open('Scan the next item'), i = code && d.items.find(x => x.code && sameBar(x.code) === sameBar(code)), l = lines.find(x => x.i === i);
    if (!code) return;
    if (!i) return toast('No item has this number');
    if (!i.left || (l && l.qty >= i.left)) return toast(`No more ${i.full} in stock`);
    if (l) l.qty++; else lines.push({ i, qty: 1 });
    draw();
  });
  f.addEventListener('click', e => {
    const b = e.target.closest('[data-q]');
    if (!b) return;
    const l = lines[b.dataset.n]; l.qty += Number(b.dataset.q);
    if (l.qty < 1) { if (lines.length > 1) lines.splice(b.dataset.n, 1); else l.qty = 1; }
    draw();
  });
  onSave(f, async key => {
    const body = { key, lines: lines.map(l => ({ item: l.i.id, qty: l.qty })), total: total(), method: f.method?.value, code: f.code.value, buyer: f.buyer.value, phone: f.tel.value };
    let r;
    try { r = await send('/api/desk/shop/sales', body); } catch (e) {
      if (e.code === 'price') { // the owner changed a price meanwhile
        Object.assign(d, await api('/api/desk/shop'));
        lines.forEach(l => { l.i = d.items.find(i => i.id === l.i.id) || l.i; }); draw();
      }
      if (e.code !== 'same-code' || !confirm(`${e.message}\n\nDid one M-Pesa payment pay for both?`)) throw e;
      r = await send('/api/desk/shop/sales', { ...body, again: true });
    }
    closeSheet(); toast(`Sold. Receipt ${r.receipt}.`); done?.(); shopReceipt(r.id);
  });
}

// ---- One item: every delivery with its dates ----
function stockSheet(d, i, owner, done) {
  const add = can('stock'), edit = can('items'), cost = can('stock') || can('shopmoney');
  const box = openSheet(i.full, `<div class="chosen"><strong>${money(i.price)}</strong><span>${pcs(i.left)} to sell${i.expired ? `, and ${i.expired} expired` : ''}. The app warns at ${i.low}.</span></div>
    ${add || edit ? `<div class="row wrap sheet-row">${add ? '<button type="button" class="btn btn-main" data-a="add">Add stock</button>' : ''}${edit ? '<button type="button" class="btn btn-soft" data-a="edit">Change price or name</button><button type="button" class="btn btn-line" data-a="hide">Stop selling it</button>' : ''}</div>` : ''}
    ${i.stock.map(s => `<article class="stock ${s.left ? '' : 'gone'}" data-id="${esc(s.id)}"><strong>${s.left} of ${s.qty} left${s.expired && s.left ? ' <b class="tagx bad">Expired</b>' : ''}</strong><dl class="sums"><div><dt>Recorded</dt><dd>${shopDay(s.day)}</dd></div>${s.made ? `<div><dt>Made</dt><dd>${shopDay(s.made)}</dd></div>` : ''}${s.expires ? `<div><dt>Expires</dt><dd>${shopDay(s.expires)}</dd></div>` : ''}${cost ? `<div><dt>Bought for</dt><dd>${s.cost ? `${money(s.cost)} each` : 'Not written'}</dd></div>` : ''}</dl>${add ? `<div class="row wrap"><button type="button" class="btn btn-line" data-a="fix">Correct dates or cost</button>${s.left ? '<button type="button" class="btn btn-line" data-a="out">Take out</button>' : ''}</div>` : ''}</article>`).join('')}`);
  box.onclick = async e => {
    const a = e.target.closest('[data-a]')?.dataset.a, s = i.stock.find(x => x.id === e.target.closest('.stock')?.dataset.id);
    if (a === 'add') stockForm(i, done);
    if (a === 'edit') itemForm(d, i, done);
    if (a === 'fix') fixForm(i, s, done);
    if (a === 'out') outForm(d, i, s, done);
    if (a === 'hide' && confirm(`Stop selling ${i.full}? Old sales stay in the record.${i.left ? ` You still have ${pcs(i.left)}.` : ''}`)) { try { await send(`/api/admin/shop/items/${encodeURIComponent(i.id)}`, { active: false }, 'PATCH'); closeSheet(); toast('Taken off the list'); done(); } catch (err) { toast(err.message); } }
  };
}
const cur = () => esc(config.currency);
const stockFields = (s = {}) => `<div class="pair"><label>Date it was made<input name="made" type="date" max="${todayLocal()}" value="${s.made || ''}"></label><label>Expiry date<input name="expires" type="date" value="${s.expires || ''}"></label></div><p class="quiet">Leave a date empty if the sticker has none, for example on a wig.</p>`;
const costField = (v = '') => `<label>You bought one for (${cur()})<input name="cost" type="number" inputmode="numeric" min="0" step="1" value="${v || ''}" placeholder="Hidden from clients"></label>`;
const qtyField = '<label>How many pieces<input name="qty" type="number" inputmode="numeric" min="1" step="1" required></label>';
const FB = '<div class="feedback" aria-live="polite"></div>';
const stockBody = f => ({ qty: f.qty && Number(f.qty.value), cost: f.cost.value === '' ? 0 : Number(f.cost.value), made: f.made.value, expires: f.expires.value });

function itemForm(d, i, done, code = '') {
  const groups = [...new Set([...d.items.map(x => x.group), ...Object.keys(SHOP_LIST)])];
  const f = openSheet(i ? 'Change the item' : 'Add a new item', `<form class="form"><div class="pick-item"><label>Name on the sticker<input name="name" required minlength="2" maxlength="80" autocomplete="off" value="${esc(i?.name || '')}" ${i ? '' : 'role="combobox" aria-expanded="false" aria-controls="shPick" aria-autocomplete="list" placeholder="Type a name, or tap to choose from the list"'}></label>${i ? '' : '<div id="shPick" class="pick-list hidden" role="listbox" aria-label="Items"></div>'}</div>
    <div class="pair"><label>Group<input name="group" required maxlength="40" list="shGroups" autocomplete="off" value="${esc(i?.group || '')}"><datalist id="shGroups">${groups.map(g => `<option value="${esc(g)}">`).join('')}</datalist></label><label>Size or type, if any<input name="size" maxlength="30" autocomplete="off" value="${esc(i?.size || '')}" placeholder="M, 250 ml"></label></div><div class="chips hidden" id="shSizes" aria-label="Sizes"></div>
    <div class="pair"><label>Selling price (${cur()})<input name="price" type="number" inputmode="numeric" min="1" step="1" required value="${i?.price || ''}"></label>${i ? '' : costField()}</div>
    ${i ? '' : qtyField + stockFields()}
    <div class="pair"><label>Sticker number, if any<span class="pw"><input name="code" maxlength="40" autocomplete="off" value="${esc(i?.code || code)}"><button type="button" class="eye" data-scan>Scan</button></span></label><label>Warn me when this many are left<input name="low" type="number" inputmode="numeric" min="0" step="1" required value="${i?.low ?? 2}"></label></div>
    ${i ? '' : `<p class="quiet">Recorded today, ${shopDay(todayLocal())}.</p>`}${FB}<button type="submit" class="btn btn-main big">Save</button>${i ? '' : '<button type="submit" class="btn btn-soft big" data-more>Save and add another</button>'}</form>`).querySelector('form');
  f.querySelector('[data-scan]').addEventListener('click', async () => { const v = await Scan.open(); if (v) f.code.value = v; });
  let again = false;
  f.addEventListener('click', e => { if (e.target.closest('[type=submit]')) again = e.target.matches('[data-more]'); });
  if (!i) pickItem(f, d, done);
  onSave(f, async key => {
    const body = { key, name: f.name.value, group: f.group.value, size: f.size.value, price: Number(f.price.value), code: f.code.value, low: Number(f.low.value), ...(i ? {} : stockBody(f)) };
    await send('/api/admin/shop/items' + (i ? '/' + encodeURIComponent(i.id) : ''), body, i ? 'PATCH' : 'POST');
    shopGroup = body.group.trim(); // its bubble opens, so the item is seen at once
    closeSheet(); toast(i ? 'Saved' : `${body.name} recorded`); done();
    if (again) itemForm(await api('/api/desk/shop'), null, done);
  });
}
// The ready list under the name: tap to fill the form, or keep typing a name of your own
function pickItem(f, d, done) {
  const box = $('#shPick'), inp = f.name.tagName ? f.name : f.elements.namedItem('name'), sizes = $('#shSizes');
  let at = -1, quiet = false;
  const open = on => { box.classList.toggle('hidden', !on); inp.setAttribute('aria-expanded', on); at = -1; };
  const draw = () => {
    const words = inp.value.trim().toLowerCase().split(/\s+/).filter(Boolean), hit = t => words.every(w => t.toLowerCase().includes(w));
    const own = d.items.filter(i => hit(`${i.full} ${i.group}`)).slice(0, words.length ? 6 : 0), all = SHOP_ITEMS.map((x, n) => ({ ...x, n })), named = all.filter(x => hit(x.name)), list = named.length ? named : all.filter(x => hit(`${x.name} ${x.group}`)); // the name first, then the group
    const opt = (attr, a, b) => `<button type="button" role="option" tabindex="-1" ${attr}><strong>${esc(a)}</strong><small>${esc(b)}</small></button>`;
    box.innerHTML = (own.length ? `<p>Already in your shop</p>${own.map(i => opt(`data-own="${esc(i.id)}"`, i.full, `${pcs(i.left)} left. Tap to add stock`)).join('')}` : '')
      + [...new Set(list.map(x => x.group))].map(g => `<p>${esc(g)}</p>${list.filter(x => x.group === g).map(x => opt(`data-n="${x.n}"`, x.name, x.sizes.join(', '))).join('')}`).join('');
    open(!!(own.length || list.length));
  };
  const take = b => {
    if (b.dataset.own) return stockForm(d.items.find(i => i.id === b.dataset.own), done);
    const x = SHOP_ITEMS[b.dataset.n];
    inp.value = x.name; f.group.value = x.group; f.size.value = x.sizes.length === 1 ? x.sizes[0] : '';
    sizes.innerHTML = x.sizes.length > 1 ? x.sizes.map(s => `<button type="button" data-size="${esc(s)}" aria-pressed="false">${esc(s)}</button>`).join('') : '';
    sizes.classList.toggle('hidden', x.sizes.length < 2);
    quiet = true; open(false); f.price.focus(); quiet = false;
  };
  inp.addEventListener('focus', () => { if (!quiet) draw(); });
  inp.addEventListener('click', () => { if (box.classList.contains('hidden')) draw(); });
  inp.addEventListener('input', draw);
  inp.addEventListener('keydown', e => {
    const all = [...box.querySelectorAll('button')], shut = box.classList.contains('hidden');
    if (e.key === 'Escape' && !shut) { e.stopPropagation(); open(false); }
    if (e.key === 'Tab') open(false);
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && all.length) {
      e.preventDefault();
      if (shut) return draw();
      at = (at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length;
      all.forEach((b, n) => b.setAttribute('aria-selected', n === at)); all[at].scrollIntoView({ block: 'nearest' });
    }
    if (e.key === 'Enter' && !shut && at >= 0) { e.preventDefault(); take(all[at]); }
  });
  // mousedown would take the focus away and close the list before the tap counts
  box.addEventListener('mousedown', e => e.preventDefault());
  box.addEventListener('click', e => { const b = e.target.closest('button'); if (b) take(b); });
  f.addEventListener('focusin', e => { if (e.target !== inp && !box.contains(e.target)) open(false); });
  f.addEventListener('click', e => { if (!e.target.closest('.pick-item')) open(false); });
  sizes.addEventListener('click', e => { const s = e.target.closest('[data-size]'); if (!s) return; f.size.value = s.dataset.size; sizes.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b === s)); });
}
function stockForm(i, done) {
  const f = openSheet(`Add stock: ${i.full}`, `<form class="form"><div class="pair">${qtyField}${costField(i.stock[0]?.cost)}</div>${stockFields()}<p class="quiet">Recorded today, ${shopDay(todayLocal())}.</p>${FB}<button type="submit" class="btn btn-main big">Save</button></form>`).querySelector('form');
  onSave(f, async key => { await send(`/api/admin/shop/items/${encodeURIComponent(i.id)}/stock`, { key, ...stockBody(f) }); closeSheet(); toast('Stock recorded'); done(); });
}
function fixForm(i, s, done) {
  const f = openSheet(`Correct: ${i.full}`, `<form class="form">${costField(s.cost)}${stockFields(s)}<p class="quiet">Items already sold keep their old cost.</p>${FB}<button type="submit" class="btn btn-main big">Save</button></form>`).querySelector('form');
  onSave(f, async () => { await send(`/api/admin/shop/stock/${encodeURIComponent(s.id)}`, stockBody(f), 'PATCH'); closeSheet(); toast('Saved'); done(); });
}
function outForm(d, i, s, done) {
  const f = openSheet(`Take out: ${i.full}`, `<form class="form"><label>How many pieces, of ${s.left}<input name="qty" type="number" inputmode="numeric" min="1" max="${s.left}" step="1" required value="${s.expired ? s.left : ''}"></label><label>Why<select name="reason" required><option value="">Choose</option>${d.reasons.map(r => `<option ${s.expired && r === 'Expired' ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label><p class="quiet">What it cost you comes off the shop profit, except when it was only counted wrong.</p>${FB}<button type="submit" class="btn btn-main big">Take out</button></form>`).querySelector('form');
  onSave(f, async key => { await send(`/api/admin/shop/stock/${encodeURIComponent(s.id)}/out`, { key, qty: Number(f.qty.value), reason: f.reason.value }); closeSheet(); toast('Taken out'); done(); });
}

// ---- Sold today, for the desk ----
const saleRow = (s, owner) => `<article class="bk pay-row" data-id="${esc(s.id)}"><div class="bk-main"><strong>${s.status === 'ok' ? money(s.total) : `<s>${money(s.total)}</s>`}</strong><span>${esc(s.what)}</span><span>${esc(s.receipt)}, ${esc(s.way)} ${esc(s.code)}${s.buyer ? `, ${esc(s.buyer)}` : ''}</span><span>${s.status === 'ok' ? `Sold by ${esc(s.by)}` : `Cancelled: ${esc(s.reason)}`}</span></div><div class="bk-act"><button type="button" class="btn btn-soft" data-a="receipt">Receipt</button>${owner && s.status === 'ok' ? '<button type="button" class="btn btn-line" data-a="cancel">Cancel</button>' : ''}</div></article>`;
async function saleClick(e, load) {
  const a = e.target.closest('[data-a]')?.dataset.a, id = e.target.closest('[data-id]')?.dataset.id;
  if (a === 'receipt') shopReceipt(id);
  if (a !== 'cancel') return;
  const reason = askWhy('Cancel this sale? The items go back to the stock.');
  if (reason === null) return;
  try { await send(`/api/admin/shop/sales/${encodeURIComponent(id)}/cancel`, { reason }); toast('Sale cancelled'); load(); } catch (err) { toast(err.message); }
}
async function shopToday(box, owner) {
  const load = async () => {
    const d = await api('/api/desk/shop'), ok = d.sales.filter(s => s.status === 'ok');
    if (!box.isConnected) return;
    box.innerHTML = `<section class="card rows"><h2>Sold today <b class="count">${ok.length}</b></h2>${d.sales.map(s => saleRow(s, owner)).join('') || '<p class="quiet">Nothing sold today yet.</p>'}<p class="pay-sum">Total: ${money(ok.reduce((a, s) => a + s.total, 0))}</p></section>`;
  };
  await load();
  box.onclick = e => saleClick(e, load);
}

// ---- The shop record, apart from the client services ----
async function shopRecord(box) {
  const today = todayLocal();
  if (!shopAt.at) shopAt.at = today;
  const step = n => { const a = shopAt.at; if (shopAt.kind !== 'month') return addDays(a, n * (shopAt.kind === 'week' ? 7 : 1)); const [y, m] = a.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
  const load = async () => {
    const r = await api(`/api/admin/shop/record?kind=${shopAt.kind}&at=${shopAt.at}`);
    if (!box.isConnected) return;
    const t = r.totals, monthly = r.kind === 'month', name = r.kind === 'day' ? niceDay(r.from) : r.kind === 'week' ? `${niceDay(r.from)} to ${niceDay(r.to)}` : new Date(r.from + 'T00:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const url = type => `/api/admin/shop/file?kind=${r.kind}&at=${r.from}&type=${type}`;
    const rows = r.lines.map((l, n) => {
      const many = r.kind !== 'day', d = many && r.lines[n + 1]?.day !== l.day && r.days.find(x => x.name === l.day);
      return `${many && r.lines[n - 1]?.day !== l.day ? `<tr class="t-day"><th colspan="8">${esc(niceDay(l.day))}</th></tr>` : ''}<tr><td>${l.no}</td><td>${l.time}</td><td><strong>${esc(l.item)}</strong>${l.buyer ? `<small>${esc(l.buyer)}</small>` : ''}</td><td class="n">${l.qty}</td><td class="n">${money(l.price)}</td><td class="n"><strong>${money(l.amount)}</strong></td><td>${esc(l.way)}${l.code ? `<small>${esc(l.code)}</small>` : ''}</td><td data-id="${esc(l.sale)}"><button type="button" class="btn btn-line sm" data-a="receipt">${esc(l.receipt)}</button>${r.closed || user.role !== 'admin' ? '' : ' <button type="button" class="btn btn-line sm" data-a="cancel">Cancel</button>'}</td></tr>${d ? `<tr class="t-sum"><td></td><td colspan="2">Total ${esc(d.weekday)}</td><td class="n">${d.qty}</td><td></td><td class="n">${money(d.amount)}</td><td></td><td></td></tr>` : ''}`;
    }).join('');
    box.innerHTML = `<div class="period"><div class="chips">${[['day', 'Day'], ['week', 'Week'], ['month', 'Month']].map(([k, n]) => `<button type="button" data-kind="${k}" aria-pressed="${k === shopAt.kind}">${n}</button>`).join('')}</div>
        <div class="period-at"><button type="button" class="round" data-step="-1" aria-label="Before">${ic('back')}</button><input type="${monthly ? 'month' : 'date'}" id="shAt" aria-label="Choose" value="${monthly ? r.from.slice(0, 7) : shopAt.at}" max="${monthly ? today.slice(0, 7) : today}"><button type="button" class="round next" data-step="1" aria-label="Next" ${step(1) > today ? 'disabled' : ''}>${ic('back')}</button></div>
        <div class="row"><a class="btn btn-main" href="${url('pdf')}" download>Download PDF</a><a class="btn btn-line" href="${url('csv')}" download>Excel</a></div></div>
      <h2 class="period-name">${esc(name)}${r.closed ? ' <span class="pill pill-Completed">Closed</span>' : ''}</h2>${r.agree ? '' : '<div class="bad-sum">The totals do not agree. Please don\'t use this record, and tell your developer.</div>'}
      <section class="strip money-strip"><div><span>Sold</span><strong>${money(t.sold)}</strong><small>${pcs(t.pieces)}</small></div><div><span>What they cost you</span><strong>${money(t.cost)}</strong></div><div><span>Taken out</span><strong>${money(t.lost)}</strong><small>expired, damaged, used</small></div><div class="${t.profit < 0 ? 'loss' : 'gain'}"><span>Shop ${t.profit < 0 ? 'loss' : 'profit'}</span><strong>${money(t.profit)}</strong></div></section>
      <p class="quiet">Items only. Client services are under Money.</p>
      <section class="card"><h2>Items sold</h2>${r.lines.length ? `<div class="tbl"><table class="lines"><thead><tr><th>No</th><th>Time</th><th>Item</th><th class="n">Pieces</th><th class="n">Price</th><th class="n">Amount</th><th>Paid with</th><th>Receipt</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td></td><td colspan="2">Total</td><td class="n">${t.pieces}</td><td></td><td class="n">${money(t.sold)}</td><td></td><td></td></tr></tfoot></table></div>` : '<p class="quiet">Nothing sold here yet.</p>'}</section>
      <div class="two even">${r.byItem.length ? `<section class="card"><h2>Each item</h2><dl class="sums">${r.byItem.map(x => `<div><dt>${esc(x.name)}<small>${pcs(x.qty)}</small></dt><dd>${money(x.amount)}</dd></div>`).join('')}</dl></section><section class="card"><h2>Way of paying</h2><dl class="sums">${r.byWay.map(x => `<div><dt>${esc(x.name)}</dt><dd>${money(x.amount)}</dd></div>`).join('')}<div class="end"><dt>Total</dt><dd>${money(t.sold)}</dd></div></dl></section>` : ''}
      ${r.outs.length ? `<section class="card"><h2>Taken out without a sale</h2><dl class="sums">${r.outs.map(o => `<div><dt>${o.qty} x ${esc(o.name)}<small>${esc(o.reason)}, ${shopDay(o.day)}</small></dt><dd>${money(o.cost)}</dd></div>`).join('')}</dl></section>` : ''}
      ${r.cancelled.length ? `<section class="card"><h2>Cancelled, not counted</h2><dl class="sums">${r.cancelled.map(c => `<div><dt>${esc(c.what)}, ${esc(c.receipt)}<small>${esc(c.reason)}</small></dt><dd><s>${money(c.total)}</s></dd></div>`).join('')}</dl></section>` : ''}</div>`;
    box.onclick = e => {
      const k = e.target.closest('[data-kind]'), s = e.target.closest('[data-step]');
      if (k) { shopAt.kind = k.dataset.kind; load(); }
      if (s) { shopAt.at = step(Number(s.dataset.step)); if (shopAt.at > today) shopAt.at = today; load(); }
      saleClick(e, load);
    };
    $('#shAt').addEventListener('change', e => { if (e.target.value) { shopAt.at = e.target.value.length === 7 ? e.target.value + '-01' : e.target.value; load(); } });
  };
  await load();
}

// Owner's home: what to buy, and what was sold today
async function shopCard(slot) {
  const d = await api('/api/desk/shop');
  if (!slot.isConnected || !d.items.length) return;
  const out = d.items.filter(i => i.state === 'out'), low = d.items.filter(i => i.state === 'low'), exp = d.items.filter(i => i.soon || i.expired), names = l => esc(l.slice(0, 3).map(i => i.full).join(', ')) + (l.length > 3 ? ` and ${l.length - 3} more` : '');
  slot.innerHTML = `<section class="card"><h2>Shop today</h2><dl class="sums"><div><dt>Items sold</dt><dd>${money(d.sales.filter(s => s.status === 'ok').reduce((a, s) => a + s.total, 0))}</dd></div>${[['Out of stock', out], ['Almost finished', low], ['Expired or expiring soon', exp]].filter(x => x[1].length).map(([t, l]) => `<div><dt>${t}<small>${names(l)}</small></dt><dd>${l.length}</dd></div>`).join('')}</dl><button type="button" class="btn btn-soft" data-goto="shop">Open Shop</button></section>`;
}

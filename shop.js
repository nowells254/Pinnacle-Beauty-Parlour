'use strict';
// ---------------------------------------------------------------------------
// SHOP: items the salon sells (wigs, oils, gels), their stock, dates and sales
//
//  1. Shop money is never mixed with client services. It has its own tables, receipts (S-00001) and totals.
//  2. Stock comes in deliveries. Each keeps its own count, buying price, made and expiry dates and the day it was recorded.
//  3. A sale takes the pieces that expire first, and never an expired piece.
//  4. The price comes from the item. Nobody can change it while selling.
//  5. A sale keeps the name, price and cost of that day, so later changes never touch old records.
// ---------------------------------------------------------------------------
module.exports = function shop(app, t) {
  const { need, allowed, hidePhone, pool, requireAdmin, cleanText, validDate, salonNow, makeId, push, waNumber, salon, csvCell, kes, whole, fail, addDays, monthOf, monthEnd, mondayOf, dayName, shortDate, monthName, change, route, inTurn, steady, mustBeOpen, setupOf, METHODS, MPESA, readWay, reqKey, sameCode, brand, paper, madeOn, stampOf, shortName, num, less } = t;
  const OUT = ['Expired', 'Damaged', 'Used in the salon', 'Lost or stolen', 'Given for free', 'Counted wrong'];
  const no = n => 'S-' + String(n).padStart(5, '0');
  const full = i => [i.name, i.size].filter(Boolean).join(' ');
  const SOON = 60; // days before the expiry date when the app starts to warn

  async function setup() {
    await pool.query(`CREATE TABLE IF NOT EXISTS shop_items (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, grp TEXT NOT NULL DEFAULT 'Other', size TEXT NOT NULL DEFAULT '', code TEXT NOT NULL DEFAULT '',
        price INTEGER NOT NULL CHECK (price > 0), low INTEGER NOT NULL DEFAULT 2 CHECK (low >= 0), active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS shop_items_name_idx ON shop_items (LOWER(name), LOWER(size)) WHERE active");
    await pool.query(`CREATE TABLE IF NOT EXISTS shop_stock (
        id TEXT PRIMARY KEY, req_key TEXT UNIQUE, item_id TEXT NOT NULL REFERENCES shop_items(id), qty INTEGER NOT NULL CHECK (qty > 0), left_qty INTEGER NOT NULL,
        cost INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0), made_on DATE, expires_on DATE, day DATE NOT NULL, by_name TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CHECK (left_qty BETWEEN 0 AND qty))`);
    await pool.query('CREATE INDEX IF NOT EXISTS shop_stock_item_idx ON shop_stock(item_id)');
    await pool.query(`CREATE TABLE IF NOT EXISTS shop_sales (
        id TEXT PRIMARY KEY, req_key TEXT UNIQUE, receipt INTEGER UNIQUE NOT NULL, day DATE NOT NULL, buyer TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
        method TEXT NOT NULL, code TEXT NOT NULL DEFAULT '', total INTEGER NOT NULL CHECK (total > 0), status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','cancelled')),
        cancel_reason TEXT NOT NULL DEFAULT '', cancelled_by TEXT NOT NULL DEFAULT '', by_id TEXT, by_name TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query('CREATE INDEX IF NOT EXISTS shop_sales_day_idx ON shop_sales(day)');
    // cost is what the salon paid for all pieces of this line. parts says which delivery they came from.
    await pool.query(`CREATE TABLE IF NOT EXISTS shop_lines (
        sale_id TEXT NOT NULL REFERENCES shop_sales(id), n INTEGER NOT NULL, item_id TEXT NOT NULL REFERENCES shop_items(id), name TEXT NOT NULL, grp TEXT NOT NULL,
        qty INTEGER NOT NULL CHECK (qty > 0), price INTEGER NOT NULL, amount INTEGER NOT NULL, cost INTEGER NOT NULL, parts JSONB NOT NULL, PRIMARY KEY (sale_id, n), CHECK (amount = qty * price))`);
    await pool.query(`CREATE TABLE IF NOT EXISTS shop_outs (
        id TEXT PRIMARY KEY, req_key TEXT UNIQUE, stock_id TEXT NOT NULL REFERENCES shop_stock(id), item_id TEXT NOT NULL, name TEXT NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0),
        cost INTEGER NOT NULL, reason TEXT NOT NULL, day DATE NOT NULL, by_name TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  }

  // ---- What is in stock ----
  async function itemsNow(q, owner, all = false) {
    const today = salonNow().today, items = (await q.query(`SELECT * FROM shop_items ${all ? '' : 'WHERE active'} ORDER BY grp, name, size`)).rows;
    const stock = (await q.query('SELECT * FROM shop_stock ORDER BY expires_on NULLS LAST, day, created_at')).rows;
    return items.map(i => {
      const mine = stock.filter(s => s.item_id === i.id), good = mine.filter(s => s.left_qty && !(s.expires_on && s.expires_on < today)), old = mine.filter(s => s.left_qty && s.expires_on && s.expires_on < today);
      const left = good.reduce((a, s) => a + s.left_qty, 0), next = good.find(s => s.expires_on)?.expires_on || null;
      return { id: i.id, name: i.name, size: i.size, full: full(i), group: i.grp, code: i.code, price: i.price, low: i.low, active: i.active,
        left, expired: old.reduce((a, s) => a + s.left_qty, 0), nextExpiry: next, soon: !!next && next <= addDays(today, SOON), state: !left ? 'out' : left <= i.low ? 'low' : 'ok',
        stock: [...mine].reverse().map(s => ({ id: s.id, qty: s.qty, left: s.left_qty, made: s.made_on, expires: s.expires_on, day: s.day, by: s.by_name, expired: !!s.expires_on && s.expires_on < today, ...(owner ? { cost: s.cost } : {}) })) };
    });
  }
  const niceSale = s => ({ id: s.id, receipt: no(s.receipt), day: s.day, at: s.created_at, buyer: s.buyer, way: METHODS[s.method], code: s.code, total: s.total, by: s.by_name, status: s.status, reason: s.cancel_reason, what: s.what });
  const WHAT = "(SELECT STRING_AGG(l.qty || ' x ' || l.name, ', ' ORDER BY l.n) FROM shop_lines l WHERE l.sale_id=s.id) AS what";
  app.get('/api/desk/shop', need('shop'), route(async (req, res) => {
    const today = salonNow().today, { ways } = await setupOf(), [items, sales] = await Promise.all([itemsNow(pool, allowed(req.user, 'stock', 'shopmoney')), pool.query(`SELECT s.*, ${WHAT} FROM shop_sales s WHERE day=$1 ORDER BY receipt DESC`, [today])]);
    res.json({ today, items, reasons: OUT, sales: sales.rows.map(niceSale), ways: Object.keys(METHODS).filter(k => ways[k]?.on).map(k => ({ id: k, label: METHODS[k], mpesa: MPESA.includes(k) })) });
  }));

  // ---- The owner records items and stock ----
  function readItem(b) {
    const v = { name: cleanText(b.name, 80), grp: cleanText(b.group, 40) || 'Other', size: cleanText(b.size, 30), code: cleanText(b.code, 40), price: whole(b.price), low: whole(b.low ?? 2) };
    if (v.name.length < 2) throw fail(400, 'Write the name on the sticker.');
    if (!(v.price > 0)) throw fail(400, 'Write the selling price.');
    if (!(v.low >= 0)) throw fail(400, 'Write at how many pieces the app should warn you.');
    return v;
  }
  // Scanning a sticker must always find one item
  async function freeCode(q, code, except = '') {
    const x = code && (await q.query('SELECT name, size FROM shop_items WHERE active AND LOWER(code)=LOWER($1) AND id<>$2', [code, except])).rows[0];
    if (x) throw fail(409, `This sticker number is already on ${full(x)}.`);
  }
  function readDates(b) {
    const made = cleanText(b.made, 10) || null, expires = cleanText(b.expires, 10) || null, today = salonNow().today;
    if ((made && !validDate(made)) || (expires && !validDate(expires))) throw fail(400, 'Check the dates.');
    if (made && made > today) throw fail(400, 'The date it was made cannot be after today.');
    if (made && expires && expires <= made) throw fail(400, 'The expiry date must come after the date it was made.');
    return { made, expires };
  }
  async function addStock(q, item, b, user, key) {
    const qty = whole(b.qty), cost = whole(b.cost === '' || b.cost == null ? 0 : b.cost), { made, expires } = readDates(b), today = salonNow().today;
    if (!(qty > 0 && qty <= 100000)) throw fail(400, 'Write how many pieces you are adding.');
    if (!(cost >= 0)) throw fail(400, 'Write the buying price of one piece in whole numbers.');
    if (expires && expires < today) throw fail(400, 'This stock is already expired. Check the expiry date.');
    await q.query('INSERT INTO shop_stock(id,req_key,item_id,qty,left_qty,cost,made_on,expires_on,day,by_name) VALUES($1,$2,$3,$4,$4,$5,$6,$7,$8,$9)', [makeId('STK'), key, item, qty, cost, made, expires, today, user.fullName || 'Owner']);
  }
  const sameName = e => { if (e.code === '23505' && /shop_items_name/.test(e.constraint || '')) throw fail(409, 'You already have this item. Search for it and use "Add stock".'); throw e; };
  app.post('/api/admin/shop/items', need('items'), route(async (req, res) => {
    const id = await change(async q => {
      const key = reqKey(req.body.key), again = key && (await q.query('SELECT item_id FROM shop_stock WHERE req_key=$1', [key])).rows[0];
      if (again) return again.item_id;
      const v = readItem(req.body), nid = makeId('ITM');
      await freeCode(q, v.code);
      await q.query('INSERT INTO shop_items(id,name,grp,size,code,price,low) VALUES($1,$2,$3,$4,$5,$6,$7)', [nid, v.name, v.grp, v.size, v.code, v.price, v.low]).catch(sameName);
      await addStock(q, nid, req.body, req.user, key);
      return nid;
    });
    res.status(201).json({ ok: true, id });
  }));
  const itemOf = async (q, id) => { const i = (await q.query('SELECT * FROM shop_items WHERE id=$1 FOR UPDATE', [cleanText(id, 30)])).rows[0]; if (!i) throw fail(404, 'Item not found.'); return i; };
  app.patch('/api/admin/shop/items/:id', need('items'), route(async (req, res) => {
    await change(async q => {
      const i = await itemOf(q, req.params.id);
      if (req.body.active === false) return q.query('UPDATE shop_items SET active=FALSE WHERE id=$1', [i.id]);
      const v = readItem(req.body);
      await freeCode(q, v.code, i.id);
      await q.query('UPDATE shop_items SET name=$1, grp=$2, size=$3, code=$4, price=$5, low=$6, active=TRUE WHERE id=$7', [v.name, v.grp, v.size, v.code, v.price, v.low, i.id]).catch(sameName);
    });
    res.json({ ok: true });
  }));
  app.post('/api/admin/shop/items/:id/stock', need('stock'), route(async (req, res) => {
    await change(async q => {
      const key = reqKey(req.body.key), i = await itemOf(q, req.params.id);
      if (key && (await q.query('SELECT 1 FROM shop_stock WHERE req_key=$1', [key])).rowCount) return;
      await addStock(q, i.id, req.body, req.user, key);
    });
    res.status(201).json({ ok: true });
  }));
  const stockOf = async (q, id) => { const s = (await q.query('SELECT s.*, i.name, i.size, i.grp FROM shop_stock s JOIN shop_items i ON i.id=s.item_id WHERE s.id=$1 FOR UPDATE OF s', [cleanText(id, 30)])).rows[0]; if (!s) throw fail(404, 'Stock not found.'); return s; };
  app.patch('/api/admin/shop/stock/:id', need('stock'), route(async (req, res) => {
    await change(async q => {
      const s = await stockOf(q, req.params.id), { made, expires } = readDates(req.body), cost = whole(req.body.cost === '' || req.body.cost == null ? 0 : req.body.cost);
      if (!(cost >= 0)) throw fail(400, 'Write the buying price of one piece in whole numbers.');
      await q.query('UPDATE shop_stock SET made_on=$1, expires_on=$2, cost=$3 WHERE id=$4', [made, expires, cost, s.id]);
    });
    res.json({ ok: true });
  }));
  // Pieces that leave without a sale: expired, damaged, used on clients
  app.post('/api/admin/shop/stock/:id/out', need('stock'), route(async (req, res) => {
    await change(async q => {
      const key = reqKey(req.body.key);
      if (key && (await q.query('SELECT 1 FROM shop_outs WHERE req_key=$1', [key])).rowCount) return;
      const s = await stockOf(q, req.params.id), qty = whole(req.body.qty), reason = OUT.includes(req.body.reason) ? req.body.reason : '';
      if (!reason) throw fail(400, 'Choose the reason.');
      if (!(qty > 0)) throw fail(400, 'Write how many pieces.');
      if (qty > s.left_qty) throw fail(409, `Only ${s.left_qty} left in this delivery.`);
      const today = salonNow().today;
      await q.query('UPDATE shop_stock SET left_qty = left_qty - $1 WHERE id=$2', [qty, s.id]);
      await q.query('INSERT INTO shop_outs(id,req_key,stock_id,item_id,name,qty,cost,reason,day,by_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [makeId('OUT'), key, s.id, s.item_id, full(s), qty, reason === 'Counted wrong' ? 0 : qty * s.cost, reason, today, req.user.fullName || 'Owner']);
    });
    res.status(201).json({ ok: true });
  }));

  // ---- Selling ----
  app.post('/api/desk/shop/sales', need('sell'), route(async (req, res) => {
    const warn = [];
    const out = await change(async q => {
      const key = reqKey(req.body.key), again = key && (await q.query('SELECT * FROM shop_sales WHERE req_key=$1', [key])).rows[0];
      if (again) return again;
      const today = salonNow().today, { ways } = await setupOf(q), way = readWay(ways, req.body), want = new Map();
      for (const l of (Array.isArray(req.body.lines) ? req.body.lines : []).slice(0, 40)) { const n = whole(l.qty); if (!(n > 0)) throw fail(400, 'Write how many pieces.'); const id = cleanText(l.item, 30); want.set(id, (want.get(id) || 0) + n); }
      if (!want.size) throw fail(400, 'Choose an item.');
      const phone = cleanText(req.body.phone, 30).replace(/[\s()-]/g, ''), buyer = cleanText(req.body.buyer, 100);
      if (phone && !/^\+?\d{9,15}$/.test(phone)) throw fail(400, 'That phone number is not complete. You can also leave it empty.');
      const lines = [];
      for (const [id, qty] of want) {
        const i = await itemOf(q, id);
        if (!i.active) throw fail(409, `${full(i)} is not sold any more.`);
        const from = (await q.query('SELECT * FROM shop_stock WHERE item_id=$1 AND left_qty > 0 AND (expires_on IS NULL OR expires_on >= $2) ORDER BY expires_on NULLS LAST, day, created_at', [id, today])).rows, have = from.reduce((a, s) => a + s.left_qty, 0);
        if (have < qty) throw fail(409, have ? `Only ${have} of ${full(i)} left.` : `${full(i)} is out of stock.`);
        let rest = qty, cost = 0; const parts = [];
        for (const s of from) {
          const n = Math.min(rest, s.left_qty);
          if (!n) break;
          await q.query('UPDATE shop_stock SET left_qty = left_qty - $1 WHERE id=$2', [n, s.id]);
          parts.push([s.id, n]); cost += n * s.cost; rest -= n;
        }
        lines.push({ i, qty, cost, parts });
        if (have - qty <= i.low && (have > i.low || have === qty)) warn.push(have === qty ? `${full(i)} is out of stock` : `Only ${have - qty} of ${full(i)} left`);
      }
      const total = lines.reduce((a, l) => a + l.qty * l.i.price, 0);
      if (whole(req.body.total) !== total) throw fail(409, `The price changed. The total is now ${kes(total)}. Please check it and confirm again.`, { code: 'price', total });
      if (req.body.again !== true && way.code && await sameCode(q, way.code)) throw fail(409, 'This M-Pesa code was already used for another payment.', { code: 'same-code' });
      const s = (await q.query(`INSERT INTO shop_sales(id,req_key,receipt,day,buyer,phone,method,code,total,by_id,by_name) VALUES($1,$2,(SELECT COALESCE(MAX(receipt),0) + 1 FROM shop_sales),$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [makeId('SAL'), key, today, buyer, phone, way.method, way.code, total, req.user.id, req.user.fullName || 'Desk'])).rows[0];
      for (const [n, l] of lines.entries()) await q.query('INSERT INTO shop_lines(sale_id,n,item_id,name,grp,qty,price,amount,cost,parts) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [s.id, n + 1, l.i.id, full(l.i), l.i.grp, l.qty, l.i.price, l.qty * l.i.price, l.cost, JSON.stringify(l.parts)]);
      return s;
    });
    if (warn.length) push((await pool.query("SELECT id FROM users WHERE role='admin'")).rows.map(u => u.id), { title: 'Buy more stock', body: warn.join('. '), tab: 'shop', tag: 'stock' });
    res.status(201).json({ ok: true, id: out.id, receipt: no(out.receipt) });
  }));
  // A mistake is cancelled with a reason. The pieces go back to the delivery they came from.
  app.post('/api/admin/shop/sales/:id/cancel', requireAdmin, route(async (req, res) => {
    const reason = cleanText(req.body.reason, 200);
    if (reason.length < 3) throw fail(400, 'Write the reason.');
    await change(async q => {
      const s = (await q.query('SELECT * FROM shop_sales WHERE id=$1 FOR UPDATE', [cleanText(req.params.id, 30)])).rows[0];
      if (!s) throw fail(404, 'Sale not found.');
      if (s.status !== 'ok') throw fail(409, 'This sale is already cancelled.');
      await mustBeOpen(q, s.day);
      for (const l of (await q.query('SELECT parts FROM shop_lines WHERE sale_id=$1', [s.id])).rows) for (const [id, n] of l.parts) await q.query('UPDATE shop_stock SET left_qty = left_qty + $1 WHERE id=$2', [n, id]);
      await q.query("UPDATE shop_sales SET status='cancelled', cancel_reason=$1, cancelled_by=$2 WHERE id=$3", [reason, req.user.fullName || 'Owner', s.id]);
    });
    res.json({ ok: true });
  }));

  // ---- The shop record: day, week or month ----
  async function report(q, from, to) {
    const args = [from, to], sum = (l, f) => l.reduce((a, x) => a + f(x), 0);
    const [rows, check, outs, off] = await inTurn([
      () => q.query("SELECT s.id, s.receipt, s.day, s.buyer, s.method, s.code, s.by_name, s.created_at, l.name, l.grp, l.qty, l.price, l.amount, l.cost FROM shop_lines l JOIN shop_sales s ON s.id=l.sale_id WHERE s.status='ok' AND s.day BETWEEN $1 AND $2 ORDER BY s.receipt, l.n", args),
      () => q.query("SELECT COALESCE(SUM(total),0)::int AS total, COUNT(*)::int AS n FROM shop_sales WHERE status='ok' AND day BETWEEN $1 AND $2", args),
      () => q.query('SELECT * FROM shop_outs WHERE day BETWEEN $1 AND $2 ORDER BY created_at', args),
      () => q.query(`SELECT s.*, ${WHAT} FROM shop_sales s WHERE status='cancelled' AND day BETWEEN $1 AND $2 ORDER BY receipt`, args)]);
    const time = d => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: salon.timeZone }).format(new Date(d));
    const lines = rows.rows.map((l, i) => ({ no: i + 1, sale: l.id, receipt: no(l.receipt), day: l.day, weekday: dayName(l.day), time: time(l.created_at), item: l.name, group: l.grp, qty: l.qty, price: l.price, amount: l.amount, cost: l.cost, buyer: l.buyer, way: METHODS[l.method], code: l.code, by: l.by_name }));
    const by = (f, extra = () => ({})) => { const m = new Map(); for (const l of lines) { const k = f(l), o = m.get(k) || { name: k, ...extra(l), qty: 0, amount: 0, cost: 0 }; o.qty += l.qty; o.amount += l.amount; o.cost += l.cost; m.set(k, o); } return [...m.values()]; };
    const sold = sum(lines, l => l.amount), cost = sum(lines, l => l.cost), lost = sum(outs.rows, o => o.cost), days = by(l => l.day);
    const totals = { sold, pieces: sum(lines, l => l.qty), sales: check.rows[0].n, cost, lost, profit: sold - cost - lost };
    // The same money counted again from the sales themselves
    const agree = check.rows[0].total === sold && sum(days, d => d.amount) === sold && new Set(lines.map(l => l.sale)).size === totals.sales;
    return { from, to, currency: salon.currency, lines, totals, agree, byItem: by(l => l.item).sort((a, b) => b.amount - a.amount), byWay: by(l => l.way), days: days.map(d => ({ ...d, weekday: dayName(d.name) })), outs: outs.rows.map(o => ({ day: o.day, name: o.name, qty: o.qty, cost: o.cost, reason: o.reason })), cancelled: off.rows.map(niceSale) };
  }
  async function period(query) {
    const today = salonNow().today, kind = ['day', 'week', 'month'].includes(query.kind) ? query.kind : 'day', raw = cleanText(query.at, 10), at = /^\d{4}-\d\d$/.test(raw) ? raw + '-01' : raw || today;
    if (!validDate(at)) throw fail(400, 'Choose a day.');
    const from = kind === 'month' ? monthOf(at) + '-01' : kind === 'week' ? mondayOf(at) : at, to = kind === 'month' ? monthEnd(monthOf(at)) : kind === 'week' ? addDays(from, 6) : at;
    return { ...await steady(q => report(q, from, to)), kind, closed: (await pool.query('SELECT 1 FROM closed_months WHERE month=$1', [monthOf(to)])).rowCount > 0 };
  }
  app.get('/api/admin/shop/record', need('shopmoney'), route(async (req, res) => res.json(await period(req.query))));
  app.get('/api/admin/shop/file', need('shopmoney'), route(async (req, res) => {
    const r = await period(req.query), T = r.totals;
    const title = `Shop record, ${r.kind === 'month' ? monthName(monthOf(r.from)) : r.kind === 'week' ? `week of ${shortDate(r.from)} to ${shortDate(r.to)}` : `${dayName(r.from)} ${shortDate(r.from)}`}`, file = `shop-${r.kind === 'month' ? monthOf(r.from) : r.kind === 'week' ? `week-${r.from}` : r.from}`;
    if (req.query.type === 'csv') {
      const row = a => a.map(csvCell).join(',');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${file}.csv"`);
      return res.send('\ufeff' + [row([title]), '', row(['No', 'Day', 'Date', 'Time', 'Item', 'Pieces', 'Price', 'Amount', 'Bought for', 'Buyer', 'Paid with', 'Code', 'Receipt', 'Sold by']),
        ...r.lines.map(l => row([l.no, l.weekday, l.day, l.time, l.item, l.qty, l.price, l.amount, l.cost, l.buyer, l.way, l.code, l.receipt, l.by])), row(['', '', '', '', 'TOTAL', T.pieces, '', T.sold, T.cost, '', '', '', '', '']), '',
        row(['Sold', T.sold]), row(['What these items cost you', -T.cost]), row(['Taken out without a sale', -T.lost]), row(['Shop profit', T.profit])].join('\r\n'));
    }
    const { table, room, end, S } = paper(res, await brand(), title, file), money = { t: `Amount (${r.currency})`, w: 2, right: true };
    table('Summary', [{ t: 'What', w: 5 }, money], [{ c: [`Sold: ${T.pieces} piece${T.pieces === 1 ? '' : 's'} in ${T.sales} sale${T.sales === 1 ? '' : 's'}`, num(T.sold)] }, { c: ['What these items cost you', less(T.cost)] }, { c: ['Taken out without a sale', less(T.lost)] }, S([T.profit < 0 ? 'Shop loss' : 'Shop profit', num(T.profit)], { fill: '#F6E7C6' })]);
    table('Money in, by way of paying', [{ t: 'Way', w: 5 }, money], [...r.byWay.map(w => ({ c: [w.name, num(w.amount)] })), S(['Total', num(T.sold)])]);
    room(90);
    const rows = [];
    r.lines.forEach((l, i) => {
      rows.push({ c: [l.no, `${l.weekday.slice(0, 3)} ${shortDate(l.day)}`, l.time, l.item, l.qty, num(l.price), num(l.amount), l.buyer || '-', l.way.replace('M-Pesa ', '').replace(' la Biashara', ''), l.code || '-', l.receipt, l.by] });
      const d = r.days.find(x => x.name === l.day);
      if (r.kind !== 'day' && r.lines[i + 1]?.day !== l.day) rows.push(S(['', '', '', `Total ${l.weekday}`, d.qty, '', num(d.amount), '', '', '', '', '']));
    });
    rows.push(S(['', '', '', 'TOTAL', T.pieces, '', num(T.sold), '', '', '', '', ''], { fill: '#F6E7C6' }));
    table('Items sold', [{ t: 'No', w: 1.1 }, { t: 'Day', w: 3 }, { t: 'Time', w: 1.4 }, { t: 'Item', w: 5 }, { t: 'Pieces', w: 1.4, right: true }, { t: 'Price', w: 1.7, right: true }, { t: 'Amount', w: 1.9, right: true }, { t: 'Buyer', w: 3 }, { t: 'Paid with', w: 2.4 }, { t: 'M-Pesa code', w: 2.6 }, { t: 'Receipt', w: 1.9 }, { t: 'Sold by', w: 2.8 }], rows);
    table('Each item', [{ t: 'Item', w: 5 }, { t: 'Pieces', w: 1.4, right: true }, { t: 'Sold for', w: 2, right: true }, { t: 'Cost you', w: 2, right: true }, { t: 'Difference', w: 2, right: true }], [...r.byItem.map(x => ({ c: [x.name, x.qty, num(x.amount), num(x.cost), num(x.amount - x.cost)] })), S(['Total', T.pieces, num(T.sold), num(T.cost), num(T.sold - T.cost)])]);
    if (r.outs.length) table('Taken out without a sale', [{ t: 'Day', w: 2 }, { t: 'Item', w: 5 }, { t: 'Pieces', w: 1.4, right: true }, { t: 'Cost', w: 1.8, right: true }, { t: 'Reason', w: 4 }], r.outs.map(o => ({ c: [shortDate(o.day), o.name, o.qty, num(o.cost), o.reason] })));
    if (r.cancelled.length) table('Cancelled sales, not counted', [{ t: 'Day', w: 2 }, { t: 'What', w: 5 }, { t: 'Receipt', w: 1.6 }, { t: 'Amount', w: 1.6, right: true }, { t: 'Reason', w: 5 }], r.cancelled.map(c => ({ c: [shortDate(c.day), c.what, c.receipt, num(c.total), c.reason] })));
    end(`${madeOn()}. Items only, client services are in the money record. ${r.agree ? 'All totals were counted twice and agree.' : 'WARNING: the totals do not agree.'}`, !r.agree);
  }));

  // ---- Receipts of the shop ----
  app.get('/api/desk/shop/receipts/:id', need('shop'), route(async (req, res) => {
    const s = (await pool.query('SELECT * FROM shop_sales WHERE id=$1', [cleanText(req.params.id, 30)])).rows[0];
    if (!s) throw fail(404, 'Receipt not found.');
    const b = await brand(), lines = (await pool.query('SELECT name, qty, price, amount FROM shop_lines WHERE sale_id=$1 ORDER BY n', [s.id])).rows;
    res.json({ id: s.id, no: no(s.receipt), kind: 'shop', business: b.name, businessPhone: b.phone, client: s.buyer, clientPhone: allowed(req.user, 'phones', 'sell') ? s.phone : hidePhone(s.phone), items: lines, day: `${dayName(s.day)} ${shortDate(s.day)}`, amount: s.total, tip: 0, way: METHODS[s.method], code: s.code, left: 0, cancelled: s.status === 'cancelled', by: s.by_name, whatsapp: s.phone && allowed(req.user, 'phones', 'sell') ? `https://wa.me/${waNumber(s.phone)}` : '', check: stampOf(req, no(s.receipt), s.id) });
  }));
  async function checkReceipt(n) {
    const s = (await pool.query(`SELECT s.*, ${WHAT} FROM shop_sales s WHERE receipt=$1`, [n])).rows[0];
    return s && { id: s.id, no: no(s.receipt), day: `${dayName(s.day)} ${shortDate(s.day)}`, client: shortName(s.buyer), what: s.what, label: 'Paid', amount: kes(s.total), left: '', cancelled: s.status === 'cancelled' };
  }
  return { setup, checkReceipt };
};

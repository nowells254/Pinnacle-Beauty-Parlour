'use strict';
// ---------------------------------------------------------------------------
// MONEY: payments, deposits, receipts, commission, expenses and monthly books
//
// The rules that keep the totals right:
//  1. Every amount is a whole number. Nothing is ever kept as a fraction.
//  2. Records are never deleted. A mistake is cancelled with a reason and stays visible.
//  3. Every change takes the same lock, so two people can't change the money at the same moment.
//  4. A closed month never changes. Its full record is stored, and later corrections count on the day they are made.
//  5. Every report is added up twice, in two different ways. If the two disagree, the report says so.
// ---------------------------------------------------------------------------
const crypto = require('crypto');
const path = require('path');
const PDFDocument = require('pdfkit');

const METHODS = { cash: 'Cash', till: 'M-Pesa Till', paybill: 'M-Pesa Paybill', send: 'M-Pesa Send Money', pochi: 'Pochi la Biashara', card: 'Card or bank' };
const MPESA = ['till', 'paybill', 'send', 'pochi'];
const EXPENSE_KINDS = ['Rent', 'Products', 'Electricity', 'Water', 'Internet and airtime', 'Transport', 'Repairs', 'Equipment', 'Adverts', 'Licences and tax', 'Food and tea', 'Other'];
const OPEN_DAYS = 7; // a finished month closes by itself after the 7th of the next month

module.exports = function money(app, x) {
  const { need, unless, allowed, blocked, hidePhone, receiptSeal, qrOf, pool, requireAuth, requireDesk, requireAdmin, asyncRoute, cleanText, validDate, validTime, salonNow, makeId, push, deskIds, tellClient, waNumber, salon, csvCell } = x;
  const TZ = salon.timeZone.replace(/'/g, '');
  const local = c => `(${c} AT TIME ZONE '${TZ}')`;
  const kes = n => `${salon.currency} ${Number(n).toLocaleString('en-KE')}`;
  const whole = v => (typeof v === 'number' || /^-?\d+$/.test(String(v ?? '').trim())) && Number.isSafeInteger(Number(v)) && Math.abs(Number(v)) <= 100000000 ? Number(v) : NaN;
  const fail = (status, error, extra = {}) => Object.assign(new Error(error), { status, extra, known: true });
  const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  const monthOf = d => String(d).slice(0, 7);
  const monthEnd = m => { const [y, n] = m.split('-').map(Number); return new Date(Date.UTC(y, n, 0)).toISOString().slice(0, 10); };
  const nextMonth = m => { const [y, n] = m.split('-').map(Number); return new Date(Date.UTC(y, n, 1)).toISOString().slice(0, 7); };
  const prevMonth = m => { const [y, n] = m.split('-').map(Number); return new Date(Date.UTC(y, n - 2, 1)).toISOString().slice(0, 7); };
  const validMonth = m => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
  const mondayOf = d => addDays(d, -((new Date(d + 'T00:00:00Z').getUTCDay() + 6) % 7));
  const dayName = d => new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
  const shortDate = d => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(d + 'T00:00:00Z'));
  const monthName = m => new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(m + '-01T00:00:00Z'));
  const receiptNo = n => 'R-' + String(n).padStart(5, '0');

  const hooks = { paid: async () => {} }; // the queue finishes a visit when its last payment arrives
  async function setup() {
    await pool.query(`CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY, req_key TEXT UNIQUE, receipt INTEGER UNIQUE,
        booking_id TEXT NOT NULL REFERENCES bookings(id) ON UPDATE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('payment','deposit','refund')),
        status TEXT NOT NULL CHECK (status IN ('waiting','ok','cancelled')),
        amount INTEGER NOT NULL, tip INTEGER NOT NULL DEFAULT 0 CHECK (tip >= 0),
        method TEXT NOT NULL, code TEXT NOT NULL DEFAULT '', day DATE NOT NULL, note TEXT NOT NULL DEFAULT '',
        by_id TEXT, by_name TEXT NOT NULL DEFAULT '', cancel_reason TEXT NOT NULL DEFAULT '', cancelled_by TEXT NOT NULL DEFAULT '', cancelled_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK ((kind = 'refund' AND amount < 0 AND tip = 0) OR (kind <> 'refund' AND amount >= 0 AND amount + tip > 0)))`);
    await pool.query('CREATE INDEX IF NOT EXISTS payments_day_idx ON payments(day)');
    await pool.query('CREATE INDEX IF NOT EXISTS payments_booking_idx ON payments(booking_id)');
    // What a worker earned from each payment. The percentage is stored, so changing a rate never changes old work.
    await pool.query(`CREATE TABLE IF NOT EXISTS earnings (
        payment_id TEXT PRIMARY KEY REFERENCES payments(id), booking_id TEXT NOT NULL, worker_id TEXT NOT NULL, worker_name TEXT NOT NULL,
        day DATE NOT NULL, pct NUMERIC(5,2) NOT NULL, commission INTEGER NOT NULL, tip INTEGER NOT NULL DEFAULT 0)`);
    await pool.query('CREATE INDEX IF NOT EXISTS earnings_day_idx ON earnings(day)');
    await pool.query('CREATE TABLE IF NOT EXISTS worker_rates (worker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, scope TEXT NOT NULL, pct NUMERIC(5,2) NOT NULL CHECK (pct BETWEEN 0 AND 100), PRIMARY KEY (worker_id, scope))');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS salary INTEGER NOT NULL DEFAULT 0');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS salary_from TEXT');
    await pool.query('CREATE TABLE IF NOT EXISTS month_salaries (month TEXT NOT NULL, worker_id TEXT NOT NULL, worker_name TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount >= 0), PRIMARY KEY (month, worker_id))');
    for (const [t, extra] of [['expenses', "kind TEXT NOT NULL,"], ['payouts', "worker_id TEXT NOT NULL, worker_name TEXT NOT NULL,"]]) {
      await pool.query(`CREATE TABLE IF NOT EXISTS ${t} (id TEXT PRIMARY KEY, req_key TEXT UNIQUE, day DATE NOT NULL, ${extra} note TEXT NOT NULL DEFAULT '', amount INTEGER NOT NULL CHECK (amount > 0), method TEXT NOT NULL,
        by_name TEXT NOT NULL DEFAULT '', cancelled BOOLEAN NOT NULL DEFAULT FALSE, cancel_reason TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
      await pool.query(`CREATE INDEX IF NOT EXISTS ${t}_day_idx ON ${t}(day)`);
    }
    await pool.query("CREATE TABLE IF NOT EXISTS cash_counts (day DATE PRIMARY KEY, opening INTEGER NOT NULL, counted INTEGER NOT NULL, left_in INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', by_name TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query("CREATE TABLE IF NOT EXISTS closed_months (month TEXT PRIMARY KEY, report JSONB NOT NULL, closed_by TEXT NOT NULL, closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query("CREATE TABLE IF NOT EXISTS money_setup (key TEXT PRIMARY KEY, value JSONB NOT NULL)");
    await pool.query("INSERT INTO money_setup(key,value) VALUES('start', to_jsonb(date_trunc('minute', NOW()))), ('ways', $1), ('deposit', $2) ON CONFLICT(key) DO NOTHING", [JSON.stringify({ cash: { on: true } }), JSON.stringify({ on: true, pct: 40 })]);
    await pool.query("ALTER TABLE bookings ADD COLUMN IF NOT EXISTS pay_pct NUMERIC(5,2), ADD COLUMN IF NOT EXISTS price_note TEXT NOT NULL DEFAULT '', ADD COLUMN IF NOT EXISTS deposit_kept BOOLEAN NOT NULL DEFAULT FALSE");
  }
  async function setupOf(q = pool) {
    const r = await q.query('SELECT key, value FROM money_setup');
    const s = Object.fromEntries(r.rows.map(a => [a.key, a.value]));
    return { start: s.start, ways: s.ways || {}, deposit: s.deposit || { on: true, pct: 40 } };
  }
  // One change at a time, all or nothing
  async function change(fn) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT pg_advisory_xact_lock(hashtext('salon-money'))");
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
  // One question after the other, because a transaction uses a single connection
  const inTurn = async list => { const out = []; for (const f of list) out.push(await f()); return out; };
  const route = fn => asyncRoute(async (req, res) => {
    try { await fn(req, res); } catch (e) { if (!e.known) throw e; res.status(e.status).json({ error: e.message, ...e.extra }); }
  });
  const isClosed = async (q, day) => (await q.query('SELECT 1 FROM closed_months WHERE month=$1', [monthOf(day)])).rowCount > 0;
  async function mustBeOpen(q, day) { if (await isClosed(q, day)) throw fail(409, `${monthName(monthOf(day))} is closed and cannot change. Record the correction today instead.`); }
  // The day of a record: today, or an earlier day in a month that is still open
  async function pickDay(q, value, free) {
    const today = salonNow().today, day = cleanText(value, 10) || today;
    if (!validDate(day) || day > today) throw fail(400, 'Choose today or an earlier day.');
    if (day !== today && !free) throw fail(403, 'Only the owner can use an earlier day.');
    await mustBeOpen(q, day);
    return day;
  }
  async function nextReceipt(q) { return (await q.query('SELECT COALESCE(MAX(receipt),0)::int + 1 AS n FROM payments')).rows[0].n; }

  // ---- Commission ----
  async function rateFor(q, workerId, serviceId) {
    const r = await q.query(`SELECT r.pct FROM services s JOIN worker_rates r ON r.worker_id=$1 AND r.scope IN ('svc:' || s.id, 'cat:' || s.category, 'all')
      WHERE s.id=$2 ORDER BY CASE WHEN r.scope LIKE 'svc:%' THEN 0 WHEN r.scope LIKE 'cat:%' THEN 1 ELSE 2 END LIMIT 1`, [workerId, serviceId]);
    return r.rows[0]?.pct ?? '0';
  }
  // Makes the earnings of one visit agree with its payments. Safe to run as often as you like.
  async function syncEarnings(q, bookingId) {
    const b = (await q.query(`SELECT b.*, u.full_name AS worker_name, ${local('b.finished_at')}::date AS fin_day FROM bookings b LEFT JOIN users u ON u.id=b.worker_id WHERE b.id=$1`, [bookingId])).rows[0];
    const today = salonNow().today, live = b && b.status === 'Completed' && b.worker_id;
    const old = (await q.query("SELECT e.payment_id, e.worker_id, e.day, p.status FROM earnings e JOIN payments p ON p.id=e.payment_id WHERE e.booking_id=$1", [bookingId])).rows;
    for (const e of old) if (!live || e.status !== 'ok' || e.worker_id !== b.worker_id) {
      await mustBeOpen(q, e.day);
      await q.query('DELETE FROM earnings WHERE payment_id=$1', [e.payment_id]);
    }
    if (!live) return;
    if (b.pay_pct === null) {
      b.pay_pct = await rateFor(q, b.worker_id, b.service_id);
      await q.query('UPDATE bookings SET pay_pct=$1 WHERE id=$2', [b.pay_pct, b.id]);
    }
    const left = (await q.query("SELECT id, amount, tip, day FROM payments p WHERE booking_id=$1 AND status='ok' AND NOT EXISTS (SELECT 1 FROM earnings e WHERE e.payment_id=p.id)", [bookingId])).rows;
    for (const p of left) {
      let day = b.fin_day && b.fin_day > p.day ? b.fin_day : p.day;
      if (day > today || await isClosed(q, day)) day = today;
      await q.query('INSERT INTO earnings(payment_id,booking_id,worker_id,worker_name,day,pct,commission,tip) VALUES($1,$2,$3,$4,$5,$6::numeric,ROUND($7::numeric * $6::numeric / 100)::int,$8)', [p.id, b.id, b.worker_id, b.worker_name || 'Worker', day, b.pay_pct, p.amount, p.tip]);
    }
  }
  const completed = bookingId => change(q => syncEarnings(q, bookingId));

  // ---- Payments ----
  const PAID = "(SELECT COALESCE(SUM(amount),0)::int FROM payments p WHERE p.booking_id=b.id AND p.status='ok')";
  const WAITING = "(SELECT COALESCE(SUM(amount),0)::int FROM payments p WHERE p.booking_id=b.id AND p.status='waiting')";
  async function visit(q, id, lock) {
    const b = (await q.query(`SELECT b.*, ${PAID} AS paid, ${WAITING} AS waiting FROM bookings b WHERE b.id=$1 ${lock ? 'FOR UPDATE OF b' : ''}`, [id])).rows[0];
    if (!b) throw fail(404, 'Booking not found.');
    return b;
  }
  function readWay(ways, body) {
    const method = cleanText(body.method, 10), code = cleanText(body.code, 40).toUpperCase().replace(/\s/g, '');
    if (!METHODS[method] || !ways[method]?.on) throw fail(400, 'Choose how it was paid.');
    if (MPESA.includes(method) && !/^[A-Z0-9]{8,12}$/.test(code)) throw fail(400, 'Type the M-Pesa code from the SMS, for example TLO4XY12AB.');
    return { method, code: method === 'cash' ? '' : code };
  }
  async function sameCode(q, code, except = '') {
    if (!code) return false;
    return (await q.query("SELECT 1 FROM payments WHERE code=$1 AND status<>'cancelled' AND kind<>'refund' AND id<>$2 UNION ALL SELECT 1 FROM shop_sales WHERE code=$1 AND status='ok'", [code, except])).rowCount > 0;
  }
  const reqKey = v => { const k = cleanText(v, 60); return /^[\w-]{8,60}$/.test(k) ? k : null; };
  const already = async (q, table, key) => key ? (await q.query(`SELECT * FROM ${table} WHERE req_key=$1`, [key])).rows[0] : null;

  async function thank(p, b) {
    const left = b.price - b.paid;
    await tellClient(b, 'Payment received', `We received ${kes(p.amount + p.tip)} for ${b.service_name}${p.tip ? `, with a tip of ${kes(p.tip)}` : ''}. Receipt ${receiptNo(p.receipt)}.${left > 0 ? ` Left to pay: ${kes(left)}.` : ' Everything is paid. Thank you!'}`);
  }
  // The desk records money that came in
  app.post('/api/desk/payments', need('pay'), route(async (req, res) => {
    const out = await change(async q => {
      const key = reqKey(req.body.key), again = await already(q, 'payments', key);
      if (again) return { p: again, b: await visit(q, again.booking_id), twice: true };
      const { ways } = await setupOf(q), b = await visit(q, cleanText(req.body.booking, 30), true);
      const amount = whole(req.body.amount || 0), tip = whole(req.body.tip || 0), way = readWay(ways, req.body);
      if (!(amount >= 0) || !(tip >= 0) || amount + tip <= 0) throw fail(400, 'Write the amount in whole numbers.');
      // The price comes from the service. Only the owner may take a different amount.
      if (req.user.role !== 'admin' && b.price > b.paid && amount !== b.price - b.paid) throw fail(403, `The amount is fixed: ${kes(Math.max(0, b.price - b.paid))}. Only the owner can take another amount.`);
      if (amount && b.waiting > 0) throw fail(409, 'This client already sent a payment from the app. Check it first under Payments to check.');
      if (['Cancelled', 'Missed'].includes(b.status)) throw fail(409, 'This booking was cancelled or missed.');
      const owed = b.price - b.paid;
      if (amount > owed) throw fail(409, owed > 0 ? `Only ${kes(owed)} is left to pay. If the client gave more, write the rest as a tip.` : 'This visit is already fully paid. If the client gave more, write it as a tip.');
      if (tip && !b.worker_id) throw fail(400, 'Choose the worker first, so the tip goes to the right person.');
      if (req.body.again !== true && await sameCode(q, way.code)) throw fail(409, 'This M-Pesa code was already used for another payment.', { code: 'same-code' });
      const day = await pickDay(q, req.body.day, req.user.role === 'admin');
      const p = (await q.query(`INSERT INTO payments(id,req_key,receipt,booking_id,kind,status,amount,tip,method,code,day,by_id,by_name) VALUES($1,$2,$3,$4,$5,'ok',$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [makeId('PAY'), key, await nextReceipt(q), b.id, b.status === 'Completed' || b.queue_state === 'serving' ? 'payment' : 'deposit', amount, tip, way.method, way.code, day, req.user.id, req.user.fullName || 'Desk'])).rows[0];
      await syncEarnings(q, b.id);
      return { p, b: await visit(q, b.id) };
    });
    if (!out.twice) await thank(out.p, out.b);
    const finished = !!(await hooks.paid(out.b.id));
    res.status(201).json({ ok: true, id: out.p.id, receipt: receiptNo(out.p.receipt), left: out.b.price - out.b.paid, finished });
  }));
  // What a client needs to pay by phone. Only for people with an account.
  app.get('/api/pay-ways', requireAuth, route(async (req, res) => {
    const { ways, deposit } = await setupOf();
    const list = Object.keys(METHODS).filter(k => ways[k]?.on).map(k => ({ id: k, label: METHODS[k], number: ways[k].number || '', account: ways[k].account || '', name: ways[k].name || '', mpesa: MPESA.includes(k) }));
    res.json({ ways: list, deposit: deposit.on ? deposit.pct : 0 });
  }));
  // A client says "I have paid". It counts only after the salon confirms it.
  app.post('/api/my/payments', unless('payapp'), x.payLimiter, route(async (req, res) => {
    const out = await change(async q => {
      const key = reqKey(req.body.key), again = await already(q, 'payments', key);
      if (again) return { twice: true };
      const { ways } = await setupOf(q), b = await visit(q, cleanText(req.body.booking, 30), true);
      if (b.user_id !== req.user.id) throw fail(404, 'Booking not found.');
      if (['Cancelled', 'Missed'].includes(b.status)) throw fail(409, 'This booking was cancelled.');
      const way = readWay(ways, req.body), amount = whole(req.body.amount);
      if (!MPESA.includes(way.method)) throw fail(400, 'Please pay this way at the salon.');
      if (!(amount > 0)) throw fail(400, 'Write the amount you paid in whole numbers.');
      if (amount > b.price - b.paid - b.waiting) throw fail(409, b.price - b.paid - b.waiting > 0 ? `Only ${kes(b.price - b.paid - b.waiting)} is left to pay.` : 'Nothing is left to pay for this booking.');
      if (await sameCode(q, way.code)) throw fail(409, 'This M-Pesa code was already sent. If this is a mistake, send us a message.');
      await q.query(`INSERT INTO payments(id,req_key,booking_id,kind,status,amount,method,code,day,by_id,by_name) VALUES($1,$2,$3,$4,'waiting',$5,$6,$7,$8,$9,$10)`,
        [makeId('PAY'), key, b.id, b.status === 'Completed' ? 'payment' : 'deposit', amount, way.method, way.code, salonNow().today, req.user.id, req.user.fullName || 'Client']);
      return { b, amount };
    });
    if (!out.twice) push(await deskIds(null, 'pay'), { title: 'Payment to check', body: `${out.b.customer_name} says they paid ${kes(out.amount)} for ${out.b.service_name}`, tab: 'money' });
    res.status(201).json({ ok: true });
  }));
  app.post('/api/desk/payments/:id/confirm', need('pay'), route(async (req, res) => {
    const out = await change(async q => {
      const p = (await q.query('SELECT * FROM payments WHERE id=$1 FOR UPDATE', [cleanText(req.params.id, 30)])).rows[0];
      if (!p || p.status !== 'waiting') throw fail(409, 'This payment was already checked.');
      const b = await visit(q, p.booking_id, true), amount = req.body.amount === undefined ? p.amount : whole(req.body.amount);
      if (!(amount > 0)) throw fail(400, 'Write the amount in whole numbers.');
      if (amount > b.price - b.paid) throw fail(409, `Only ${kes(Math.max(0, b.price - b.paid))} is left to pay for this visit.`);
      const day = await isClosed(q, p.day) ? salonNow().today : p.day;
      const n = (await q.query("UPDATE payments SET status='ok', amount=$1, day=$2, receipt=$3, note=$4 WHERE id=$5 RETURNING *", [amount, day, await nextReceipt(q), `Checked by ${req.user.fullName || 'the desk'}`, p.id])).rows[0];
      await syncEarnings(q, b.id);
      return { p: n, b: await visit(q, b.id) };
    });
    await thank(out.p, out.b);
    await hooks.paid(out.b.id);
    res.json({ ok: true, id: out.p.id, receipt: receiptNo(out.p.receipt) });
  }));
  // Cancelling never deletes. The desk can only refuse payments that wait; a recorded one needs the owner.
  app.post('/api/desk/payments/:id/cancel', need('pay'), route(async (req, res) => {
    const reason = cleanText(req.body.reason, 200);
    if (reason.length < 3) throw fail(400, 'Write the reason.');
    const out = await change(async q => {
      const p = (await q.query('SELECT * FROM payments WHERE id=$1 FOR UPDATE', [cleanText(req.params.id, 30)])).rows[0];
      if (!p || p.status === 'cancelled') throw fail(409, 'It was already cancelled.');
      const b = await visit(q, p.booking_id, true);
      if (p.status === 'ok') {
        if (req.user.role !== 'admin') throw fail(403, 'Only the owner can cancel a recorded payment.');
        await mustBeOpen(q, p.day);
        if (p.kind !== 'refund' && b.paid - p.amount < 0) throw fail(409, 'Money was already given back from this visit. Cancel that refund first.');
        if (p.kind === 'refund') {
          // the refund had lowered the price, so the price comes back too
          if (b.status === 'Completed') await q.query('UPDATE bookings SET price = price + $1 WHERE id=$2', [-p.amount, b.id]);
        }
      }
      await q.query("UPDATE payments SET status='cancelled', cancel_reason=$1, cancelled_by=$2, cancelled_at=NOW() WHERE id=$3", [reason, req.user.fullName || 'Owner', p.id]);
      if (p.status === 'ok') await syncEarnings(q, b.id);
      return { p, b };
    });
    if (out.p.status === 'waiting') await tellClient(out.b, 'Payment not found', `We could not find your payment of ${kes(out.p.amount)} (code ${out.p.code}). ${reason}. Please check the code or message us.`);
    res.json({ ok: true });
  }));
  app.post('/api/admin/refunds', requireAdmin, route(async (req, res) => {
    const reason = cleanText(req.body.reason, 200);
    if (reason.length < 3) throw fail(400, 'Write the reason.');
    const out = await change(async q => {
      const key = reqKey(req.body.key), again = await already(q, 'payments', key);
      if (again) return { twice: true };
      const b = await visit(q, cleanText(req.body.booking, 30), true), amount = whole(req.body.amount), method = cleanText(req.body.method, 10);
      if (!METHODS[method]) throw fail(400, 'Choose how you gave it back.');
      if (!(amount > 0) || amount > b.paid) throw fail(400, `You can give back at most ${kes(b.paid)}.`);
      const today = salonNow().today;
      await mustBeOpen(q, today);
      // For a finished visit the price goes down as well, or the client would seem to owe it again
      if (b.status === 'Completed') await q.query('UPDATE bookings SET price = price - $1 WHERE id=$2', [amount, b.id]);
      const p = (await q.query(`INSERT INTO payments(id,req_key,receipt,booking_id,kind,status,amount,method,code,day,note,by_id,by_name) VALUES($1,$2,$3,$4,'refund','ok',$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [makeId('PAY'), key, await nextReceipt(q), b.id, -amount, method, cleanText(req.body.code, 20).toUpperCase(), today, reason, req.user.id, req.user.fullName || 'Owner'])).rows[0];
      await syncEarnings(q, b.id);
      return { p, b, amount };
    });
    if (!out.twice) await tellClient(out.b, 'Money given back', `We gave you back ${kes(out.amount)} for ${out.b.service_name}. Receipt ${receiptNo(out.p.receipt)}.`);
    res.status(201).json({ ok: true });
  }));
  app.post('/api/admin/visits/:id/keep-deposit', requireAdmin, route(async (req, res) => {
    await pool.query("UPDATE bookings SET deposit_kept=TRUE WHERE id=$1 AND status IN ('Cancelled','Missed')", [cleanText(req.params.id, 30)]);
    res.json({ ok: true });
  }));
  // The owner corrects a visit: price, worker, start and finish
  const owed = async id => { const b = (await pool.query(`SELECT b.price - ${PAID} AS n FROM bookings b WHERE b.id=$1`, [id])).rows[0]; return b ? Math.max(0, b.n) : 0; };
  app.patch('/api/admin/visits/:id', requireAdmin, route(async (req, res) => {
    await change(async q => {
      const b = await visit(q, cleanText(req.params.id, 30), true), was = b.finished_at && b.status === 'Completed';
      const finDay = was ? (await q.query(`SELECT ${local('$1::timestamptz')}::date AS d`, [b.finished_at])).rows[0].d : null;
      if (was) await mustBeOpen(q, finDay);
      if (req.body.price !== undefined) {
        const price = whole(req.body.price), note = cleanText(req.body.price_note, 200);
        if (!(price >= 0)) throw fail(400, 'Write the price in whole numbers.');
        if (price !== b.price) {
          if (price < b.paid) throw fail(409, `${kes(b.paid)} is already paid, so the price can't be lower. Give money back instead.`);
          if (note.length < 3) throw fail(400, 'Write why the price changed.');
          await q.query('UPDATE bookings SET price=$1, price_note=$2, updated_at=NOW() WHERE id=$3', [price, note, b.id]);
        }
      }
      if (req.body.worker !== undefined) {
        const worker = cleanText(req.body.worker, 30) || null;
        if (worker !== b.worker_id) {
          if (worker && !(await q.query("SELECT 1 FROM users WHERE id=$1 AND role IN ('admin','staff','reception')", [worker])).rowCount) throw fail(400, 'Choose one of your workers.');
          if (!worker && (await q.query("SELECT 1 FROM payments WHERE booking_id=$1 AND status='ok' AND tip>0", [b.id])).rowCount) throw fail(409, 'This visit has a tip, so it needs a worker.');
          await q.query('UPDATE bookings SET worker_id=$1, worker_asked=FALSE, pay_pct=NULL, updated_at=NOW() WHERE id=$2', [worker, b.id]);
        }
      }
      if (was && (req.body.started !== undefined || req.body.finished !== undefined)) {
        const s = cleanText(req.body.started, 5), f = cleanText(req.body.finished, 5);
        if (!validTime(s) || !validTime(f)) throw fail(400, 'Write both times.');
        const now = (await q.query(`SELECT to_char(COALESCE(${local('served_at')}, appointment_date + appointment_time),'HH24:MI') AS s, to_char(${local('finished_at')},'HH24:MI') AS f FROM bookings WHERE id=$1`, [b.id])).rows[0];
        // A visit that finishes after midnight started the day before
        const startDay = s > f ? addDays(finDay, -1) : finDay;
        if (now.s !== s || now.f !== f) await q.query(`UPDATE bookings SET served_at=($1::date + $2::time) AT TIME ZONE '${TZ}', finished_at=($3::date + $4::time) AT TIME ZONE '${TZ}', updated_at=NOW() WHERE id=$5`, [startDay, s, finDay, f, b.id]);
      }
      await syncEarnings(q, b.id);
    });
    await hooks.paid(cleanText(req.params.id, 30)); // a lower price can mean that everything is paid
    res.json({ ok: true });
  }));

  // ---- Lists for the desk ----
  const PAY_COLS = `p.id, p.receipt, p.kind, p.status, p.amount, p.tip, p.method, p.code, p.day, p.note, p.by_name, p.cancel_reason, p.cancelled_by, p.created_at, p.booking_id,
    b.customer_name, b.service_name, b.appointment_date, b.appointment_time, b.status AS visit_status, b.price, b.reward_off`;
  app.get('/api/desk/money', need('pay'), route(async (req, res) => {
    const today = salonNow().today, { start, ways } = await setupOf();
    const [waiting, taken, unpaid, lost, cash, due] = await Promise.all([
      pool.query(`SELECT ${PAY_COLS} FROM payments p JOIN bookings b ON b.id=p.booking_id WHERE p.status='waiting' ORDER BY p.created_at`),
      pool.query(`SELECT ${PAY_COLS}, w.full_name AS worker_name FROM payments p JOIN bookings b ON b.id=p.booking_id LEFT JOIN users w ON w.id=b.worker_id WHERE p.day=$1 AND p.status<>'waiting' ORDER BY p.created_at DESC`, [today]),
      pool.query(`SELECT b.id, b.customer_name, b.phone, b.service_name, b.price, b.worker_id, ${PAID} AS paid, ${local('b.finished_at')}::date AS day FROM bookings b WHERE b.status='Completed' AND b.finished_at >= $1::timestamptz AND b.price > ${PAID} ORDER BY b.finished_at DESC LIMIT 500`, [start]),
      pool.query(`SELECT b.id, b.customer_name, b.service_name, b.status, ${PAID} AS paid FROM bookings b WHERE b.status IN ('Cancelled','Missed') AND NOT b.deposit_kept AND ${PAID} > 0 ORDER BY b.updated_at DESC LIMIT 200`),
      cashDay(pool, today),
      pool.query(`SELECT b.id, b.customer_name, b.service_name, b.price, b.worker_id, b.work_done_at, w.full_name AS worker_name, ${PAID} AS paid, ${WAITING} AS sent FROM bookings b LEFT JOIN users w ON w.id=b.worker_id WHERE b.status='Confirmed' AND b.queue_state='serving' AND b.price > ${PAID} ORDER BY b.work_done_at NULLS LAST, b.served_at`)
    ]);
    const nice = p => ({ ...p, receipt: p.receipt ? receiptNo(p.receipt) : '', way: METHODS[p.method] });
    res.json({ today, waiting: waiting.rows.map(nice), taken: taken.rows.map(nice), owed: unpaid.rows.map(b => allowed(req.user, 'phones') ? b : { ...b, phone: '' }), due: due.rows, lost: lost.rows, cash: allowed(req.user, 'cash') ? cash : null, ways: Object.keys(METHODS).filter(k => ways[k]?.on).map(k => ({ id: k, label: METHODS[k], mpesa: MPESA.includes(k) })) });
  }));

  // ---- Cash in the drawer ----
  async function cashDay(q, day) {
    const [r, last, now] = await inTurn([
      () => q.query(`SELECT (SELECT COALESCE(SUM(amount + tip),0)::int FROM payments WHERE day=$1 AND status='ok' AND method='cash') AS money_in,
        (SELECT COALESCE(SUM(total),0)::int FROM shop_sales WHERE day=$1 AND status='ok' AND method='cash') AS shop,
        (SELECT COALESCE(SUM(amount),0)::int FROM expenses WHERE day=$1 AND NOT cancelled AND method='cash') AS spent,
        (SELECT COALESCE(SUM(amount),0)::int FROM payouts WHERE day=$1 AND NOT cancelled AND method='cash') AS paid_out`, [day]),
      () => q.query('SELECT left_in, day FROM cash_counts WHERE day < $1 ORDER BY day DESC LIMIT 1', [day]),
      () => q.query('SELECT * FROM cash_counts WHERE day=$1', [day])]);
    const m = r.rows[0], c = now.rows[0], opening = c ? c.opening : last.rows[0]?.left_in ?? 0, should = opening + m.money_in + m.shop - m.spent - m.paid_out;
    return { day, opening, in: m.money_in, shop: m.shop, out: m.spent + m.paid_out, should, counted: c ? c.counted : null, left: c ? c.left_in : null, difference: c ? c.counted - should : null, by: c?.by_name || '', note: c?.note || '' };
  }
  app.post('/api/desk/cash', need('cash'), route(async (req, res) => {
    const day = salonNow().today, opening = whole(req.body.opening), counted = whole(req.body.counted), left = whole(req.body.left);
    if (!(opening >= 0) || !(counted >= 0) || !(left >= 0)) throw fail(400, 'Write all three amounts in whole numbers. Use 0 if there is none.');
    if (left > counted) throw fail(400, 'You cannot leave more in the drawer than you counted.');
    const out = await change(async q => {
      await mustBeOpen(q, day);
      await q.query('INSERT INTO cash_counts(day,opening,counted,left_in,note,by_name) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(day) DO UPDATE SET opening=EXCLUDED.opening, counted=EXCLUDED.counted, left_in=EXCLUDED.left_in, note=EXCLUDED.note, by_name=EXCLUDED.by_name, at=NOW()', [day, opening, counted, left, cleanText(req.body.note, 200), req.user.fullName || 'Desk']);
      return cashDay(q, day);
    });
    if (out.difference && req.user.role !== 'admin') push((await pool.query("SELECT id FROM users WHERE role='admin'")).rows.map(u => u.id), { title: 'Cash does not match', body: `${out.difference > 0 ? 'Too much' : 'Missing'}: ${kes(Math.abs(out.difference))}, counted by ${out.by}`, tab: 'money' });
    res.json(out);
  }));

  // ---- Expenses and money given to workers ----
  app.post('/api/admin/expenses', need('expenses'), route(async (req, res) => {
    await change(async q => {
      const key = reqKey(req.body.key);
      if (await already(q, 'expenses', key)) return;
      const amount = whole(req.body.amount), method = cleanText(req.body.method, 10), kind = cleanText(req.body.kind, 40);
      if (!(amount > 0)) throw fail(400, 'Write the amount in whole numbers.');
      if (!METHODS[method]) throw fail(400, 'Choose how you paid.');
      if (!kind) throw fail(400, 'Choose what it was for.');
      await q.query('INSERT INTO expenses(id,req_key,day,kind,note,amount,method,by_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [makeId('EXP'), key, await pickDay(q, req.body.day, true), kind, cleanText(req.body.note, 200), amount, method, req.user.fullName || 'Owner']);
    });
    res.status(201).json({ ok: true });
  }));
  app.post('/api/admin/payouts', requireAdmin, route(async (req, res) => {
    await change(async q => {
      const key = reqKey(req.body.key);
      if (await already(q, 'payouts', key)) return;
      const amount = whole(req.body.amount), method = cleanText(req.body.method, 10), id = cleanText(req.body.worker, 30);
      if (!(amount > 0)) throw fail(400, 'Write the amount in whole numbers.');
      if (!METHODS[method]) throw fail(400, 'Choose how you paid.');
      const w = (await q.query('SELECT full_name FROM users WHERE id=$1', [id])).rows[0];
      if (!w) throw fail(400, 'Choose the worker.');
      await q.query('INSERT INTO payouts(id,req_key,day,worker_id,worker_name,note,amount,method,by_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)', [makeId('OUT'), key, await pickDay(q, req.body.day, true), id, w.full_name || 'Worker', cleanText(req.body.note, 200), amount, method, req.user.fullName || 'Owner']);
      push([id], { title: 'You were paid', body: `${kes(amount)}, ${METHODS[method]}.`, tab: 'work' });
    });
    res.status(201).json({ ok: true });
  }));
  for (const t of ['expenses', 'payouts']) app.post(`/api/admin/${t}/:id/cancel`, requireAdmin, route(async (req, res) => {
    const reason = cleanText(req.body.reason, 200);
    if (reason.length < 3) throw fail(400, 'Write the reason.');
    await change(async q => {
      const r = (await q.query(`SELECT * FROM ${t} WHERE id=$1 FOR UPDATE`, [cleanText(req.params.id, 30)])).rows[0];
      if (!r || r.cancelled) throw fail(409, 'It was already cancelled.');
      await mustBeOpen(q, r.day);
      await q.query(`UPDATE ${t} SET cancelled=TRUE, cancel_reason=$1 WHERE id=$2`, [reason, r.id]);
    });
    res.json({ ok: true });
  }));

  // ---- Pay settings for each worker ----
  app.get('/api/admin/pay', requireAdmin, route(async (req, res) => {
    const month = monthOf(salonNow().today);
    const [w, rates, cats, svcs, earned, out, sal] = await Promise.all([
      pool.query("SELECT id, full_name AS name, avatar_url, role, salary, staff_categories, staff_services FROM users WHERE role IN ('staff','reception','admin') ORDER BY full_name"),
      pool.query('SELECT worker_id, scope, pct::float8 AS pct FROM worker_rates'),
      pool.query('SELECT DISTINCT category FROM services WHERE active ORDER BY 1'),
      pool.query('SELECT id, name, category FROM services WHERE active ORDER BY category, name'),
      pool.query("SELECT worker_id, SUM(commission + tip)::int AS n, SUM(commission + tip) FILTER (WHERE to_char(day,'YYYY-MM')=$1)::int AS month FROM earnings GROUP BY 1", [month]),
      pool.query('SELECT worker_id, SUM(amount)::int AS n FROM payouts WHERE NOT cancelled GROUP BY 1'),
      allSalaries(pool, month)]);
    const by = r => new Map(r.rows.map(a => [a.worker_id, a])), e = by(earned), o = by(out);
    res.json({ month, categories: cats.rows.map(a => a.category), services: svcs.rows, workers: w.rows.map(u => {
      const mine = sal.filter(s => s.worker_id === u.id), total = mine.reduce((a, s) => a + s.amount, 0);
      return { ...u, avatarUrl: u.avatar_url || '', rates: rates.rows.filter(r => r.worker_id === u.id), monthEarned: e.get(u.id)?.month || 0, monthSalary: mine.find(s => s.month === month)?.amount || 0, owed: (e.get(u.id)?.n || 0) + total - (o.get(u.id)?.n || 0) };
    }) });
  }));
  app.put('/api/admin/pay/:id', requireAdmin, route(async (req, res) => {
    const id = cleanText(req.params.id, 30), salary = whole(req.body.salary || 0), rates = Array.isArray(req.body.rates) ? req.body.rates.slice(0, 400) : [];
    if (!(salary >= 0)) throw fail(400, 'Write the salary in whole numbers.');
    const clean = rates.map(r => ({ scope: cleanText(r.scope, 80), pct: Number(r.pct) }));
    if (clean.some(r => !/^(all|cat:.+|svc:.+)$/.test(r.scope) || !(r.pct >= 0 && r.pct <= 100) || Math.round(r.pct * 100) !== +(r.pct * 100).toFixed(6))) throw fail(400, 'Commission must be from 0 to 100.');
    await change(async q => {
      const u = (await q.query("SELECT * FROM users WHERE id=$1 AND role IN ('staff','reception','admin') FOR UPDATE", [id])).rows[0];
      if (!u) throw fail(404, 'Worker not found.');
      if (u.salary !== salary) {
        const now = monthOf(salonNow().today);
        await keepSalaries(q, u, prevMonth(now)); // months before this one keep the old salary
        await q.query('UPDATE users SET salary=$1, salary_from=$2 WHERE id=$3', [salary, u.salary > 0 && salary > 0 ? u.salary_from : salary > 0 ? now : null, id]);
        await q.query('DELETE FROM month_salaries WHERE month=$1 AND worker_id=$2', [now, id]);
      }
      await q.query('DELETE FROM worker_rates WHERE worker_id=$1', [id]);
      for (const r of clean) await q.query('INSERT INTO worker_rates(worker_id,scope,pct) VALUES($1,$2,$3) ON CONFLICT(worker_id,scope) DO UPDATE SET pct=EXCLUDED.pct', [id, r.scope, r.pct]);
    });
    res.json({ ok: true });
  }));
  app.put('/api/admin/month-salary', requireAdmin, route(async (req, res) => {
    const month = cleanText(req.body.month, 7), id = cleanText(req.body.worker, 30), amount = whole(req.body.amount);
    if (!validMonth(month) || month > monthOf(salonNow().today) || !(amount >= 0)) throw fail(400, 'Write the salary in whole numbers.');
    await change(async q => {
      await mustBeOpen(q, month + '-01');
      const u = (await q.query('SELECT full_name FROM users WHERE id=$1', [id])).rows[0];
      if (!u) throw fail(404, 'Worker not found.');
      await q.query('INSERT INTO month_salaries(month,worker_id,worker_name,amount) VALUES($1,$2,$3,$4) ON CONFLICT(month,worker_id) DO UPDATE SET amount=EXCLUDED.amount', [month, id, u.full_name || 'Worker', amount]);
    });
    res.json({ ok: true });
  }));
  // Writes the salary down for every month from its start up to `last`, so later changes don't touch those months
  async function keepSalaries(q, u, last) {
    if (!u.salary || !u.salary_from) return;
    for (let m = u.salary_from; m <= last; m = nextMonth(m)) await q.query('INSERT INTO month_salaries(month,worker_id,worker_name,amount) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [m, u.id, u.full_name || 'Worker', u.salary]);
  }
  // Called before somebody stops being a worker
  const beforeLeaving = id => change(async q => {
    const u = (await q.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!u) return;
    await keepSalaries(q, u, monthOf(salonNow().today));
    await q.query('UPDATE users SET salary=0, salary_from=NULL WHERE id=$1', [id]);
    await q.query('DELETE FROM worker_rates WHERE worker_id=$1', [id]);
  });
  // Every salary up to a month: the ones written down, and the current ones for months not written yet
  async function allSalaries(q, upTo) {
    const kept = (await q.query('SELECT month, worker_id, worker_name, amount FROM month_salaries WHERE month <= $1', [upTo])).rows, have = new Set(kept.map(s => s.month + s.worker_id));
    const now = (await q.query("SELECT id, full_name, salary, salary_from FROM users WHERE salary > 0 AND salary_from IS NOT NULL")).rows;
    for (const u of now) for (let m = u.salary_from; m <= upTo; m = nextMonth(m)) if (!have.has(m + u.id)) kept.push({ month: m, worker_id: u.id, worker_name: u.full_name || 'Worker', amount: u.salary });
    return kept;
  }
  app.get('/api/my/earnings', unless('earnings'), route(async (req, res) => {
    if (req.user.role === 'client') throw fail(403, 'Only for workers.');
    const today = salonNow().today, month = monthOf(today);
    const [e, list, out, sal] = await Promise.all([
      pool.query("SELECT COALESCE(SUM(commission),0)::int AS commission, COALESCE(SUM(tip),0)::int AS tips, COALESCE(SUM(commission+tip) FILTER (WHERE day=$2),0)::int AS today FROM earnings WHERE worker_id=$1 AND to_char(day,'YYYY-MM')=$3", [req.user.id, today, month]),
      pool.query("SELECT e.day, e.commission, e.tip, e.pct::float8 AS pct, b.service_name FROM earnings e JOIN bookings b ON b.id=e.booking_id WHERE e.worker_id=$1 AND to_char(e.day,'YYYY-MM')=$2 ORDER BY e.day DESC LIMIT 200", [req.user.id, month]),
      pool.query("SELECT day, amount, method FROM payouts WHERE worker_id=$1 AND NOT cancelled AND to_char(day,'YYYY-MM')=$2 ORDER BY day DESC", [req.user.id, month]),
      allSalaries(pool, month)]);
    res.json({ ...e.rows[0], salary: sal.find(s => s.month === month && s.worker_id === req.user.id)?.amount || 0, list: list.rows, paid: out.rows.map(p => ({ ...p, way: METHODS[p.method] })) });
  }));

  // ---- Ways to pay ----
  app.get('/api/admin/pay-setup', requireAdmin, route(async (req, res) => { const { ways, deposit } = await setupOf(); res.json({ ways, deposit, labels: METHODS }); }));
  app.put('/api/admin/pay-setup', requireAdmin, route(async (req, res) => {
    const ways = {}, given = req.body.ways || {}, pct = whole(req.body.deposit?.pct);
    for (const k of Object.keys(METHODS)) {
      const g = given[k] || {}, w = { on: g.on === true, number: cleanText(g.number, 30).replace(/[\s-]/g, ''), account: cleanText(g.account, 40), name: cleanText(g.name, 60) };
      if (w.on && MPESA.includes(k) && !/^\+?\d{5,15}$/.test(w.number)) throw fail(400, `Write the number for ${METHODS[k]}.`);
      if (w.on && k === 'paybill' && !w.account) throw fail(400, 'Write the account number clients must type for the Paybill.');
      ways[k] = w;
    }
    if (!Object.values(ways).some(w => w.on)) throw fail(400, 'Choose at least one way to pay.');
    if (!(pct >= 1 && pct <= 100)) throw fail(400, 'The deposit must be from 1 to 100 percent.');
    await pool.query("INSERT INTO money_setup(key,value) VALUES('ways',$1),('deposit',$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(ways), JSON.stringify({ on: req.body.deposit?.on === true, pct })]);
    res.json({ ok: true });
  }));

  // ================= THE REPORT =================
  // One list of lines is read once. Every total comes from it, then the database adds the same money up again on its own.
  async function report(q, from, to) {
    const { start } = await setupOf(q), whole_month = from === monthOf(from) + '-01' && to === monthEnd(monthOf(from)) ? monthOf(from) : null, args = [from, to];
    const VISIT = `b.id AS booking_id, b.customer_name AS client, b.service_name AS service, b.status AS visit_status, b.price, b.appointment_date, w.full_name AS worker, ${PAID} AS paid_all,
      to_char(COALESCE(${local('b.served_at')}, b.appointment_date + b.appointment_time),'HH24:MI') AS started, to_char(${local('b.finished_at')},'HH24:MI') AS finished`;
    const pay = (await q.query(`SELECT p.id, p.receipt, p.kind, p.amount, p.tip, p.method, p.code, p.day, p.note, p.by_name, p.created_at AS at, ${VISIT}
      FROM payments p JOIN bookings b ON b.id=p.booking_id LEFT JOIN users w ON w.id=b.worker_id WHERE p.status='ok' AND p.day BETWEEN $1 AND $2`, args)).rows;
    // Finished visits with no money in this period also belong in the record of the work
    const none = (await q.query(`SELECT ${VISIT}, ${local('b.finished_at')}::date AS day, b.finished_at AS at FROM bookings b LEFT JOIN users w ON w.id=b.worker_id
      WHERE b.status='Completed' AND b.finished_at >= $3::timestamptz AND ${local('b.finished_at')}::date BETWEEN $1 AND $2 AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.booking_id=b.id AND p.status='ok' AND p.day BETWEEN $1 AND $2)`, [...args, start])).rows;
    const lines = [...pay, ...none.map(b => ({ ...b, kind: 'none', amount: 0, tip: 0, method: '', code: '', receipt: null }))].sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : new Date(a.at) - new Date(b.at) || (a.receipt || 0) - (b.receipt || 0)).map((l, i) => {
      const done = l.visit_status === 'Completed', left = l.price - l.paid_all;
      return { no: i + 1, id: l.id || '', booking: l.booking_id, day: l.day, weekday: dayName(l.day), client: l.client, service: l.service, worker: l.worker || '', started: done ? l.started : '', finished: done ? l.finished || '' : '',
        amount: l.amount, tip: l.tip, method: l.method, way: METHODS[l.method] || '', code: l.code, receipt: l.receipt ? receiptNo(l.receipt) : '', kind: l.kind, by: l.by_name || '', price: l.price,
        note: l.kind === 'refund' ? `Given back: ${l.note}` : l.kind === 'none' ? (left > 0 ? (l.paid_all > 0 ? `${kes(left)} not paid yet` : 'Not paid yet') : 'Paid on another day') : !done ? (['Cancelled', 'Missed'].includes(l.visit_status) ? 'Deposit, did not come' : `Deposit, visit on ${shortDate(l.appointment_date)}`) : left > 0 ? `${kes(left)} left to pay` : '' };
    });
    const [exp, out, earn, cancelled, cash] = await inTurn([
      () => q.query('SELECT id, day, kind, note, amount, method, by_name FROM expenses WHERE NOT cancelled AND day BETWEEN $1 AND $2 ORDER BY day, created_at', args),
      () => q.query('SELECT id, day, worker_id, worker_name, note, amount, method FROM payouts WHERE NOT cancelled AND day BETWEEN $1 AND $2 ORDER BY day, created_at', args),
      () => q.query('SELECT worker_id, worker_name, booking_id, day, commission, tip FROM earnings WHERE day BETWEEN $1 AND $2', args),
      () => q.query(`SELECT 'Payment' AS what, b.customer_name AS who, p.amount + p.tip AS amount, p.day, p.cancel_reason AS reason, p.receipt FROM payments p JOIN bookings b ON b.id=p.booking_id WHERE p.status='cancelled' AND p.receipt IS NOT NULL AND p.day BETWEEN $1 AND $2
        UNION ALL SELECT 'Expense', kind, amount, day, cancel_reason, NULL FROM expenses WHERE cancelled AND day BETWEEN $1 AND $2
        UNION ALL SELECT 'Worker pay', worker_name, amount, day, cancel_reason, NULL FROM payouts WHERE cancelled AND day BETWEEN $1 AND $2 ORDER BY 4`, args),
      () => q.query('SELECT day FROM cash_counts WHERE day BETWEEN $1 AND $2 ORDER BY day', args)]);
    const salaries = whole_month ? (await allSalaries(q, whole_month)).filter(s => s.month === whole_month && s.amount > 0) : [];
    const sum = (l, f) => l.reduce((a, r) => a + f(r), 0), group = (l, key, f) => { const m = {}; for (const r of l) m[key(r)] = (m[key(r)] || 0) + f(r); return m; };
    const expenses = exp.rows.map(e => ({ ...e, way: METHODS[e.method] })), payouts = out.rows.map(p => ({ ...p, way: METHODS[p.method] }));
    const t = { services: sum(lines, l => l.amount), tips: sum(lines, l => l.tip), expenses: sum(expenses, e => e.amount), commission: sum(earn.rows, e => e.commission), workerTips: sum(earn.rows, e => e.tip), salaries: sum(salaries, s => s.amount) };
    t.in = t.services + t.tips;
    t.left = t.services - t.expenses - t.commission - t.salaries;
    t.clients = new Set(lines.filter(l => l.kind !== 'refund').map(l => l.booking)).size;
    const slice = (a, z) => {
      const L = lines.filter(l => l.day >= a && l.day <= z), services = sum(L, l => l.amount), ex = sum(expenses.filter(e => e.day >= a && e.day <= z), e => e.amount), co = sum(earn.rows.filter(e => e.day >= a && e.day <= z), e => e.commission);
      return { from: a, to: z, clients: new Set(L.filter(l => l.kind !== 'refund').map(l => l.booking)).size, services, tips: sum(L, l => l.tip), in: services + sum(L, l => l.tip), expenses: ex, commission: co, left: services - ex - co };
    };
    const days = [], weeks = [];
    for (let d = from; d <= to; d = addDays(d, 1)) { const s = slice(d, d); if (s.clients || s.in || s.expenses || s.commission || lines.some(l => l.day === d)) days.push({ ...s, day: d, weekday: dayName(d) }); }
    for (let d = from; d <= to; d = addDays(mondayOf(d), 7)) { const end = addDays(mondayOf(d), 6); weeks.push(slice(d, end < to ? end : to)); }
    const people = new Map(), person = (id, name) => { if (!people.has(id)) people.set(id, { id, name, jobs: new Set(), brought: 0, commission: 0, tips: 0, salary: 0, paidOut: 0 }); return people.get(id); };
    for (const e of earn.rows) { const p = person(e.worker_id, e.worker_name); p.jobs.add(e.booking_id); p.commission += e.commission; p.tips += e.tip; }
    for (const s of salaries) person(s.worker_id, s.worker_name).salary += s.amount;
    for (const o of payouts) person(o.worker_id, o.worker_name).paidOut += o.amount;
    const workers = [...people.values()].map(p => ({ ...p, jobs: p.jobs.size, total: p.commission + p.tips + p.salary })).sort((a, b) => a.name.localeCompare(b.name));
    // The second count, made by the database from the raw records
    const c = (await q.query(`SELECT (SELECT COALESCE(SUM(amount),0)::int FROM payments WHERE status='ok' AND day BETWEEN $1 AND $2) AS services, (SELECT COALESCE(SUM(tip),0)::int FROM payments WHERE status='ok' AND day BETWEEN $1 AND $2) AS tips,
      (SELECT COALESCE(SUM(amount),0)::int FROM expenses WHERE NOT cancelled AND day BETWEEN $1 AND $2) AS expenses, (SELECT COALESCE(SUM(commission),0)::int FROM earnings WHERE day BETWEEN $1 AND $2) AS commission`, args)).rows[0];
    const byWay = group(lines.filter(l => l.method), l => l.way, l => l.amount + l.tip), over = (l, k) => sum(l, r => r[k]);
    const agree = c.services === t.services && c.tips === t.tips && c.expenses === t.expenses && c.commission === t.commission
      && ['services', 'tips', 'expenses', 'commission'].every(k => over(days, k) === t[k] && over(weeks, k) === t[k])
      && Object.values(byWay).reduce((a, n) => a + n, 0) === t.in && over(workers, 'commission') === t.commission && over(workers, 'salary') === t.salaries && t.left === over(days, 'left') - t.salaries;
    if (!agree) console.error('MONEY CHECK FAILED', from, to, JSON.stringify({ t, c }));
    const counts = [];
    for (const r of cash.rows) counts.push(await cashDay(q, r.day));
    return { from, to, month: whole_month, totals: t, agree, byWay, byExpense: group(expenses, e => e.kind, e => e.amount), lines, days, weeks, workers, expenses, payouts, salaries, cancelled: cancelled.rows.map(r => ({ ...r, receipt: r.receipt ? receiptNo(r.receipt) : '' })), cash: counts, closed: false, currency: salon.currency };
  }
  // Reads everything at one moment, so a payment that arrives in the middle can't split a report
  async function steady(fn) {
    const c = await pool.connect();
    try { await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
  async function period(query) {
    const today = salonNow().today, kind = ['day', 'week', 'month'].includes(query.kind) ? query.kind : 'day';
    const at = validMonth(cleanText(query.at, 10)) ? query.at + '-01' : cleanText(query.at, 10) || today;
    if (!validDate(at)) throw fail(400, 'Choose a day.');
    if (kind === 'month') {
      const month = monthOf(at), stored = (await pool.query('SELECT report, closed_by, closed_at FROM closed_months WHERE month=$1', [month])).rows[0];
      if (stored) return { ...stored.report, kind, closed: true, closedBy: stored.closed_by, closedAt: stored.closed_at };
      return { ...await steady(q => report(q, month + '-01', monthEnd(month))), kind };
    }
    const from = kind === 'week' ? mondayOf(at) : at;
    return { ...await steady(q => report(q, from, kind === 'week' ? addDays(from, 6) : at)), kind };
  }
  app.get('/api/admin/money', need('money', 'expenses'), route(async (req, res) => { await autoClose();
    const r = await period(req.query);
    if (allowed(req.user, 'money')) return res.json(r);
    // Only expenses: no income, no profit and nothing about pay
    res.json({ from: r.from, to: r.to, kind: r.kind, closed: r.closed, expenses: r.expenses, byExpense: r.byExpense, totals: { expenses: r.totals.expenses } });
  }));

  // ---- Closing a month ----
  async function firstMonth(q) { return monthOf((await q.query(`SELECT LEAST((SELECT MIN(day) FROM payments), (SELECT MIN(day) FROM expenses), (SELECT MIN(day) FROM payouts), ${local("(SELECT (value #>> '{}')::timestamptz FROM money_setup WHERE key='start')")}::date) AS d`)).rows[0].d); }
  async function closeMonth(q, month, by) {
    const now = monthOf(salonNow().today);
    if (month >= now) throw fail(409, `${monthName(month)} has not finished yet.`);
    if ((await q.query('SELECT 1 FROM closed_months WHERE month=$1', [month])).rowCount) throw fail(409, 'This month is already closed.');
    for (let m = await firstMonth(q); m < month; m = nextMonth(m)) if (!(await q.query('SELECT 1 FROM closed_months WHERE month=$1', [m])).rowCount) throw fail(409, `Close ${monthName(m)} first.`);
    for (const u of (await q.query('SELECT * FROM users WHERE salary > 0')).rows) await keepSalaries(q, u, month);
    const r = await report(q, month + '-01', monthEnd(month));
    if (!r.agree) throw fail(500, 'The totals do not agree, so the month was not closed. Please tell your developer.');
    await q.query('INSERT INTO closed_months(month,report,closed_by) VALUES($1,$2,$3)', [month, JSON.stringify(r), by]);
  }
  async function autoClose() {
    const { today } = salonNow(), day = Number(today.slice(8)), last = day > OPEN_DAYS ? prevMonth(monthOf(today)) : prevMonth(prevMonth(monthOf(today)));
    const done = new Set((await pool.query('SELECT month FROM closed_months')).rows.map(r => r.month));
    for (let m = await firstMonth(pool); m <= last; m = nextMonth(m)) if (!done.has(m)) await change(q => closeMonth(q, m, 'The app, by itself')).catch(e => { if (!/already closed/.test(e.message)) throw e; });
  }
  app.post('/api/admin/months/:month/close', requireAdmin, route(async (req, res) => {
    const month = cleanText(req.params.month, 7);
    if (!validMonth(month)) throw fail(400, 'Choose a month.');
    await change(q => closeMonth(q, month, req.user.fullName || 'Owner'));
    res.json({ ok: true });
  }));
  app.get('/api/admin/months', requireAdmin, route(async (req, res) => {
    await autoClose();
    const now = monthOf(salonNow().today), done = (await pool.query("SELECT month, report->'totals' AS totals, closed_by, closed_at FROM closed_months")).rows, list = [];
    for (let m = await firstMonth(pool); m <= now; m = nextMonth(m)) { const d = done.find(a => a.month === m); list.unshift({ month: m, name: monthName(m), state: d ? 'closed' : m === now ? 'now' : 'ready', totals: d?.totals || (await steady(q => report(q, m + '-01', monthEnd(m)))).totals, closedBy: d?.closed_by || '', closedAt: d?.closed_at || null }); }
    res.json(list);
  }));

  // ================= FILES =================
  const safe = s => String(s ?? '').normalize('NFC').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/[^\x20-\x7e\xa1-\xff\n]/g, '?');
  const num = n => Number(n).toLocaleString('en-KE'), less = n => n ? '-' + num(n) : '0';
  async function brand() {
    const [s, icon] = await Promise.all([pool.query("SELECT key,value FROM salon_settings WHERE key IN ('salon_name','business_type','whatsapp')"), pool.query("SELECT data FROM brand_files WHERE key='icon-192'")]);
    const v = Object.fromEntries(s.rows.map(r => [r.key, r.value]));
    return { name: v.salon_name || salon.name, phone: v.whatsapp || '', icon: icon.rows[0]?.data || path.join(__dirname, 'public', 'icon-192.png') };
  }
  const titleOf = r => r.kind === 'month' ? `Money record, ${monthName(monthOf(r.from))}` : r.kind === 'week' ? `Money record, week of ${shortDate(r.from)} to ${shortDate(r.to)}` : `Money record, ${dayName(r.from)} ${shortDate(r.from)}`;
  const fileOf = r => `money-${r.kind === 'month' ? monthOf(r.from) : r.kind === 'week' ? `week-${r.from}` : r.from}`;
  // The paper every report is written on: a head, tables that go over many pages, and a foot
  function paper(res, b, title, file) {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margins: { top: 34, bottom: 34, left: 34, right: 34 }, bufferPages: true, info: { Title: safe(title), Author: safe(b.name) } });
    const L = 34, W = doc.page.width - 68, BOTTOM = doc.page.height - 50, G = '#0F4A3A';
    let y = 34;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file}.pdf"`);
    doc.pipe(res);
    try { doc.image(b.icon, L, y, { width: 48 }); } catch {}
    doc.fillColor(G).font('Helvetica-Bold').fontSize(18).text(safe(b.name), L + 60, y + 3, { width: W - 60, lineBreak: false, ellipsis: true });
    doc.fillColor('#222').font('Helvetica').fontSize(12).text(safe(title), L + 60, y + 27);
    y += 62;
    const text = (s, xx, w, o = {}) => { doc.font(o.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.size || 8.5).fillColor(o.color || '#1b1b1b').text(safe(s), xx + 3, y + 4, { width: w - 6, align: o.right ? 'right' : 'left', height: 11, ellipsis: true, lineBreak: false }); };
    const page = () => { doc.addPage(); y = 34; };
    const table = (title, cols, rows, { empty } = {}) => {
      const total = cols.reduce((a, c) => a + c.w, 0), ws = cols.map(c => c.w / total * W);
      const row = (cells, o = {}) => {
        if (o.fill) doc.rect(L, y, W, 17).fill(o.fill);
        let xx = L;
        cells.forEach((c, i) => { text(c, xx, ws[i], { right: cols[i].right, bold: o.bold, color: o.color }); xx += ws[i]; });
        y += 17;
        doc.moveTo(L, y).lineTo(L + W, y).lineWidth(.4).strokeColor('#d5dad7').stroke();
      };
      const head = () => row(cols.map(c => c.t), { fill: G, color: '#fff', bold: true });
      if (y + 60 > BOTTOM) page();
      doc.font('Helvetica-Bold').fontSize(11.5).fillColor(G).text(safe(title), L, y + 6); y += 25;
      head();
      if (!rows.length) { text(empty || 'None', L, W, { color: '#666' }); y += 17; }
      for (const x of rows) { if (y + 17 > BOTTOM) { page(); head(); } row(x.c, x); }
      y += 8;
    };
    const room = n => { if (y + n > BOTTOM) page(); };
    const end = (note, bad) => {
      const n = doc.bufferedPageRange().count;
      for (let i = 0; i < n; i++) {
        doc.switchToPage(i); doc.page.margins.bottom = 0;
        doc.font('Helvetica').fontSize(8).fillColor(bad ? '#B00020' : '#666').text(safe(`${note}   Page ${i + 1} of ${n}`), L, doc.page.height - 28, { width: W, align: 'center', lineBreak: false });
      }
      doc.end();
    };
    return { table, room, end, S: (c, o = {}) => ({ c, bold: true, fill: o.fill || '#E4EFEA' }) };
  }
  const madeOn = () => 'Made on ' + new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: salon.timeZone }).format(new Date());
  function pdfReport(r, b, res) {
    const { table, room, end, S } = paper(res, b, titleOf(r), fileOf(r));
    const T = r.totals;
    // 1. The short answer
    table('Summary', [{ t: 'What', w: 5 }, { t: `Amount (${r.currency})`, w: 2, right: true }], [
      { c: ['Paid by clients for services', num(T.services)] }, { c: ['Tips for workers', num(T.tips)] }, S(['Total money in', num(T.in)]),
      { c: ['Tips given to workers', less(T.tips)] }, { c: ['Expenses', less(T.expenses)] }, { c: ['Commission of workers', less(T.commission)] }, ...(r.month ? [{ c: ['Salaries', less(T.salaries)] }] : []), S([`${T.left < 0 ? 'Loss' : 'Profit'}${r.month ? '' : ', before salaries'}`, num(T.left)], { fill: '#F6E7C6' })]);
    table('Money in, by way of paying', [{ t: 'Way', w: 5 }, { t: `Amount (${r.currency})`, w: 2, right: true }], [...Object.entries(r.byWay).map(([k, v]) => ({ c: [k, num(v)] })), S(['Total', num(T.in)])]);
    // 2. Every client, with the total of each day
    const rows = [];
    r.lines.forEach((l, i) => {
      rows.push({ c: [l.no, `${l.weekday.slice(0, 3)} ${shortDate(l.day)}`, l.client, l.service, l.worker || '-', l.started || '-', l.finished || '-', l.way.replace('M-Pesa ', '').replace(' la Biashara', '') || '-', l.code || '-', l.receipt || '-', num(l.amount), l.tip ? num(l.tip) : '-', l.note] });
      const d = r.days.find(a => a.day === l.day);
      if (r.kind !== 'day' && r.lines[i + 1]?.day !== l.day) rows.push(S(['', '', `Total ${l.weekday}`, `${d.clients} client${d.clients === 1 ? '' : 's'}`, '', '', '', '', '', '', num(d.services), num(d.tips), '']));
    });
    rows.push(S(['', '', 'TOTAL', `${T.clients} client${T.clients === 1 ? '' : 's'}`, '', '', '', '', '', '', num(T.services), num(T.tips), ''], { fill: '#F6E7C6' }));
    room(90);
    table('Clients and services', [{ t: 'No', w: 1.1 }, { t: 'Day', w: 3.3 }, { t: 'Client', w: 3.8 }, { t: 'Service', w: 3.8 }, { t: 'Worker', w: 3.1 }, { t: 'Start', w: 1.5 }, { t: 'Finish', w: 1.6 }, { t: 'Paid with', w: 2.9 }, { t: 'M-Pesa code', w: 2.6 }, { t: 'Receipt', w: 1.9 }, { t: 'Paid', w: 1.9, right: true }, { t: 'Tip', w: 1.5, right: true }, { t: 'Note', w: 3.8 }], rows);
    const part = [{ t: 'Clients', w: 1.3, right: true }, { t: 'Paid for services', w: 2.2, right: true }, { t: 'Tips', w: 1.4, right: true }, { t: 'Expenses', w: 1.6, right: true }, { t: 'Commission', w: 1.7, right: true }, { t: 'Left', w: 1.6, right: true }], cells = d => [d.clients, num(d.services), num(d.tips), num(d.expenses), num(d.commission), num(d.left)], all = ['', num(T.services), num(T.tips), num(T.expenses), num(T.commission), num(T.left + T.salaries)];
    if (r.kind === 'month') table('Each week', [{ t: 'Week', w: 4 }, ...part], [...r.weeks.map(w => ({ c: [`${shortDate(w.from)} to ${shortDate(w.to)}`, ...cells(w)] })), S(['Whole month, before salaries', ...all])]);
    if (r.kind !== 'day') table('Each day', [{ t: 'Day', w: 4 }, ...part], [...r.days.map(d => ({ c: [`${d.weekday} ${shortDate(d.day)}`, ...cells(d)] })), S(['Total', ...all])]);
    table('Expenses', [{ t: 'Day', w: 2 }, { t: 'For', w: 2.4 }, { t: 'Note', w: 5 }, { t: 'Paid with', w: 2.4 }, { t: 'Amount', w: 1.6, right: true }], [...r.expenses.map(e => ({ c: [shortDate(e.day), e.kind, e.note, e.way, num(e.amount)] })), S(['Total', '', '', '', num(T.expenses)])], { empty: 'No expenses' });
    table('Workers', [{ t: 'Worker', w: 4 }, { t: 'Services', w: 1.5, right: true }, { t: 'Commission', w: 2, right: true }, { t: 'Tips', w: 1.5, right: true }, { t: 'Salary', w: 1.8, right: true }, { t: 'Earned', w: 1.8, right: true }, { t: 'Paid out', w: 1.8, right: true }],
      [...r.workers.map(w => ({ c: [w.name, w.jobs, num(w.commission), num(w.tips), num(w.salary), num(w.total), num(w.paidOut)] })), S(['Total', '', num(T.commission), num(T.workerTips), num(T.salaries), num(T.commission + T.workerTips + T.salaries), num(r.workers.reduce((a, w) => a + w.paidOut, 0))])]);
    if (r.cash.length) table('Cash counted', [{ t: 'Day', w: 2 }, { t: 'Should be', w: 1.6, right: true }, { t: 'Counted', w: 1.6, right: true }, { t: 'Difference', w: 1.6, right: true }, { t: 'By', w: 2.4 }, { t: 'Note', w: 4 }], r.cash.map(c => ({ c: [shortDate(c.day), num(c.should), num(c.counted), num(c.difference), c.by, c.note] })));
    if (r.cancelled.length) table('Cancelled records, not counted', [{ t: 'Day', w: 2 }, { t: 'What', w: 1.6 }, { t: 'Who or what for', w: 3.4 }, { t: 'Receipt', w: 1.4 }, { t: 'Amount', w: 1.6, right: true }, { t: 'Reason', w: 5 }], r.cancelled.map(c => ({ c: [shortDate(c.day), c.what, c.who, c.receipt, num(c.amount), c.reason] })));
    end(`${r.closed ? 'Closed month, final record' : madeOn()}. ${r.agree ? 'All totals were counted twice and agree.' : 'WARNING: the totals do not agree.'}`, !r.agree);
  }
  app.get('/api/admin/money/file', need('money'), route(async (req, res) => {
    const r = await period(req.query);
    if (req.query.type !== 'csv') return pdfReport(r, await brand(), res);
    const T = r.totals, row = a => a.map(csvCell).join(',');
    const out = [row([titleOf(r)]), '', row(['No', 'Day', 'Date', 'Client', 'Service', 'Worker', 'Started', 'Finished', 'Paid with', 'Code', 'Receipt', 'Paid', 'Tip', 'Note']),
      ...r.lines.map(l => row([l.no, l.weekday, l.day, l.client, l.service, l.worker, l.started, l.finished, l.way, l.code, l.receipt, l.amount, l.tip, l.note])), row(['', '', '', 'TOTAL', '', '', '', '', '', '', '', T.services, T.tips, '']), '',
      row(['Expenses']), row(['Date', 'For', 'Note', 'Paid with', 'Amount']), ...r.expenses.map(e => row([e.day, e.kind, e.note, e.way, e.amount])), row(['TOTAL', '', '', '', T.expenses]), '',
      row(['Workers']), row(['Worker', 'Services', 'Commission', 'Tips', 'Salary', 'Earned', 'Paid out']), ...r.workers.map(w => row([w.name, w.jobs, w.commission, w.tips, w.salary, w.total, w.paidOut])), '',
      row(['Money in', T.in]), row(['Tips to workers', -T.tips]), row(['Expenses', -T.expenses]), row(['Commission', -T.commission]), ...(r.month ? [row(['Salaries', -T.salaries])] : []), row([r.month ? 'Profit' : 'Left, before salaries', T.left])];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileOf(r)}.csv"`);
    res.send('\ufeff' + out.join('\r\n'));
  }));

  // ---- Receipts ----
  async function receipt(id, user) {
    const p = (await pool.query(`SELECT ${PAY_COLS}, b.user_id, b.phone, w.full_name AS worker_name, ${local('p.created_at')}::text AS at,
        (SELECT COALESCE(SUM(amount),0)::int FROM payments o WHERE o.booking_id=b.id AND o.status='ok' AND o.receipt <= p.receipt) AS paid_so_far
      FROM payments p JOIN bookings b ON b.id=p.booking_id LEFT JOIN users w ON w.id=b.worker_id WHERE p.id=$1 AND p.receipt IS NOT NULL`, [id])).rows[0];
    const mine = p && p.user_id === user.id, desk = allowed(user, 'pay', 'money');
    if (!p || (!mine && !desk)) throw fail(404, 'Receipt not found.');
    if (!desk && blocked(user, 'receipts')) throw fail(403, 'The salon gives receipts at the desk.');
    const open = mine || allowed(user, 'phones');
    const b = await brand();
    const v = { id: p.id, no: receiptNo(p.receipt), business: b.name, businessPhone: b.phone, client: p.customer_name, clientPhone: open ? p.phone || '' : hidePhone(p.phone), service: p.service_name, worker: p.worker_name || '', day: `${dayName(p.day)} ${shortDate(p.day)}`, visit: `${shortDate(p.appointment_date)} at ${String(p.appointment_time).slice(0, 5)}`,
      price: p.price + p.reward_off, discount: p.reward_off, amount: p.amount, tip: p.tip, way: METHODS[p.method], code: p.code, left: Math.max(0, p.price - p.paid_so_far), kind: p.kind, cancelled: p.status === 'cancelled', by: p.by_name, currency: salon.currency };
    if (desk && open && p.phone) v.whatsapp = `https://wa.me/${waNumber(p.phone)}`;
    return v;
  }
  // The code and square that anybody can scan to see the salon's own record
  const stampOf = (req, no, id) => { const code = receiptSeal(no, id), url = `${req.protocol}://${req.get('host')}/r/${code}`; return { code, url, ...qrOf(url) }; };
  app.get('/api/receipts/:id', requireAuth, route(async (req, res) => { const v = await receipt(cleanText(req.params.id, 30), req.user); res.json({ ...v, check: stampOf(req, v.no, v.id) }); }));
  // What the check page shows: no phone number and no full name
  const shortName = n => { const [a, ...z] = String(n || '').trim().split(/\s+/); return z.length ? `${a} ${z[z.length - 1][0]}.` : a; };
  async function checkReceipt(no) {
    const p = (await pool.query(`SELECT ${PAY_COLS}, (SELECT COALESCE(SUM(amount),0)::int FROM payments o WHERE o.booking_id=b.id AND o.status='ok' AND o.receipt <= p.receipt) AS paid_so_far FROM payments p JOIN bookings b ON b.id=p.booking_id WHERE p.receipt=$1`, [no])).rows[0];
    return p && { id: p.id, no: receiptNo(p.receipt), day: `${dayName(p.day)} ${shortDate(p.day)}`, client: shortName(p.customer_name), what: p.service_name, label: p.kind === 'refund' ? 'Given back' : p.kind === 'deposit' ? 'Deposit' : 'Paid', amount: kes(Math.abs(p.amount) + p.tip), left: kes(Math.max(0, p.price - p.paid_so_far)), cancelled: p.status === 'cancelled' };
  }
  // The payments of a client's own bookings
  const mineOf = async userId => (await pool.query("SELECT p.id, p.booking_id, p.receipt, p.kind, p.status, p.amount, p.tip, p.method, p.cancel_reason FROM payments p JOIN bookings b ON b.id=p.booking_id WHERE b.user_id=$1 AND NOT (p.status='cancelled' AND p.receipt IS NOT NULL) ORDER BY p.created_at", [userId])).rows.map(p => ({ ...p, receipt: p.receipt ? receiptNo(p.receipt) : '', way: METHODS[p.method] }));
  const hasMoney = async id => (await pool.query("SELECT 1 FROM payments WHERE booking_id=$1 LIMIT 1", [id])).rowCount > 0;
  // A short view for the owner's home page
  app.get('/api/admin/money/today', requireAdmin, route(async (req, res) => {
    await autoClose();
    const { today } = salonNow(), { start } = await setupOf(), t = (await steady(q => report(q, today, today))).totals, last = prevMonth(monthOf(today));
    const o = (await pool.query(`SELECT (SELECT COUNT(*)::int FROM payments WHERE status='waiting') AS waiting, (SELECT COALESCE(SUM(b.price - ${PAID}),0)::int FROM bookings b WHERE b.status='Completed' AND b.finished_at >= $1::timestamptz AND b.price > ${PAID}) AS owed`, [start])).rows[0];
    const ready = last >= await firstMonth(pool) && !(await pool.query('SELECT 1 FROM closed_months WHERE month=$1', [last])).rowCount;
    res.json({ ...t, ...o, ready: ready ? monthName(last) : '' });
  }));
  const tools = { syncEarnings, visit, hooks, need, allowed, hidePhone, pool, requireDesk, requireAdmin, cleanText, validDate, validMonth, salonNow, makeId, push, waNumber, salon, csvCell, kes, whole, fail, addDays, monthOf, monthEnd, mondayOf, dayName, shortDate, monthName, change, route, inTurn, steady, mustBeOpen, setupOf, METHODS, MPESA, readWay, reqKey, sameCode, brand, paper, madeOn, stampOf, shortName, num, less };
  return { tools, checkReceipt, hooks, owed, setup, completed, beforeLeaving, mineOf, hasMoney, EXPENSE_KINDS, PAID, WAITING, startOf: async () => (await setupOf()).start, waitingCount: async () => (await pool.query(`SELECT (SELECT COUNT(*)::int FROM payments WHERE status='waiting') + (SELECT COUNT(*)::int FROM bookings b WHERE b.status='Confirmed' AND b.queue_state='serving' AND b.price > ${PAID} + ${WAITING}) AS n`)).rows[0].n };
};

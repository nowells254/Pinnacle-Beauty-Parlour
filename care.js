'use strict';
// ---------------------------------------------------------------------------
// CARE: client cards, "time to come back", rewards and friends, and the worker report
//
//  1. A card belongs to an account, or to a phone number for people without one.
//     A new account never gets the card of a phone number by itself, because nobody checked that number. The desk joins them.
//  2. The client sees their own answers and the photos meant for them, never the team notes.
//  3. A reward is used when a booking holds it that was not cancelled or missed. So a cancelled booking gives it back by itself,
//     and the database allows only one such booking for each reward.
//  4. A come-back message goes out once for each visit, never when a booking is already there, and not more than one in 14 days.
// ---------------------------------------------------------------------------
module.exports = function care(app, { tools, need, unless, allowed, blocked, asyncRoute, uploadMiddleware, normPhone, tellClient, workersFor, crypto, isDesk }) {
  const { pool, requireAdmin, cleanText, validDate, salonNow, makeId, waNumber, salon, csvCell, kes, whole, fail, addDays, monthOf, monthEnd, mondayOf, dayName, shortDate, monthName, change, route, inTurn, steady, brand, paper, madeOn, num, syncEarnings, visit, hooks } = tools;
  const TZ = salon.timeZone, day = c => `(${c} AT TIME ZONE '${TZ}')::date`;
  // Weeks until people usually need the same service again
  const AGAIN = [[/massage|spa body|scrub/i, 30], [/removal|repair/i, 0], [/\bmen|beard|shave|barber|fade|haircut/i, 14], [/twist-out|wash|blow|setting|& set|press|updo/i, 14], [/loc/i, 28], [/braid|twist|cornrow|weaving/i, 42], [/lash|brow/i, 21], [/pedicure|foot/i, 28], [/nail|manicure|gel|french|acrylic/i, 21], [/wax/i, 28], [/facial|skin|mask/i, 30], [/colour|color|highlight|balayage|root|relax|treatment|keratin/i, 42], [/child|kid/i, 35], [/wig|extension/i, 28], [/hair|styling/i, 14], [/spa|body/i, 30]];
  const NORMAL = {
    comeback: { on: true, text: 'Hello {name}, it is time for your next {service}. Your last visit was {ago}. Choose a time that suits you, we would love to see you again.' },
    visits: { on: false, every: 6, kind: 'pct', value: 10, days: 90 },
    friend: { on: false, kind: 'pct', value: 10, welcome: 10, days: 90 }
  };

  async function setup() {
    const fresh = !(await pool.query("SELECT 1 FROM information_schema.columns WHERE table_name='services' AND column_name='return_days'")).rowCount;
    await pool.query('ALTER TABLE services ADD COLUMN IF NOT EXISTS return_days INTEGER NOT NULL DEFAULT 0');
    if (fresh) for (const s of (await pool.query('SELECT id, name, category FROM services')).rows) {
      const hit = /bridal|make-?up|consult/i.test(`${s.name} ${s.category}`) ? null : AGAIN.find(([re]) => re.test(s.name)) || AGAIN.find(([re]) => re.test(s.category));
      if (hit) await pool.query('UPDATE services SET return_days=$1 WHERE id=$2', [hit[1], s.id]);
    }
    await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS no_comeback BOOLEAN NOT NULL DEFAULT FALSE, ADD COLUMN IF NOT EXISTS friend_code TEXT, ADD COLUMN IF NOT EXISTS invited_by TEXT");
    await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS users_friend_code_idx ON users(friend_code)');
    await pool.query("ALTER TABLE messages ADD COLUMN IF NOT EXISTS action TEXT NOT NULL DEFAULT ''");
    await pool.query(`CREATE TABLE IF NOT EXISTS client_cards (
        id TEXT PRIMARY KEY, user_id TEXT UNIQUE REFERENCES users(id) ON DELETE CASCADE, phone_norm TEXT UNIQUE, name TEXT NOT NULL DEFAULT '',
        hair TEXT NOT NULL DEFAULT '', skin TEXT NOT NULL DEFAULT '', allergies TEXT NOT NULL DEFAULT '', likes TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CHECK (user_id IS NOT NULL OR phone_norm IS NOT NULL))`);
    await pool.query("CREATE TABLE IF NOT EXISTS card_notes (id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES client_cards(id) ON DELETE CASCADE, body TEXT NOT NULL, by_id TEXT, by_name TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query(`CREATE TABLE IF NOT EXISTS card_photos (id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES client_cards(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK (kind IN ('before','after')), caption TEXT NOT NULL DEFAULT '', shown BOOLEAN NOT NULL DEFAULT TRUE,
        data BYTEA, mime TEXT NOT NULL DEFAULT 'image/jpeg', by_id TEXT, by_name TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query("CREATE TABLE IF NOT EXISTS comebacks (booking_id TEXT PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE, person TEXT NOT NULL, how TEXT NOT NULL, by_name TEXT NOT NULL DEFAULT '', at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query(`CREATE TABLE IF NOT EXISTS rewards (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK (kind IN ('visits','friend','welcome','gift')), ref TEXT UNIQUE NOT NULL,
        pct INTEGER CHECK (pct BETWEEN 1 AND 100), amount INTEGER CHECK (amount > 0), note TEXT NOT NULL DEFAULT '', expires_on DATE, cancelled BOOLEAN NOT NULL DEFAULT FALSE, by_name TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CHECK ((pct IS NULL) <> (amount IS NULL)))`);
    await pool.query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS reward_id TEXT, ADD COLUMN IF NOT EXISTS reward_off INTEGER NOT NULL DEFAULT 0');
    await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS bookings_reward_idx ON bookings(reward_id) WHERE reward_id IS NOT NULL AND status NOT IN ('Cancelled','Missed')");
  }
  async function plan(q = pool) {
    let v = {};
    try { v = JSON.parse((await q.query("SELECT value FROM salon_settings WHERE key='care'")).rows[0]?.value || '{}'); } catch {}
    return Object.fromEntries(Object.keys(NORMAL).map(k => [k, { ...NORMAL[k], ...(v[k] || {}) }]));
  }

  // =================== CLIENT CARDS ===================
  const CARD = ['hair', 'skin', 'allergies', 'likes'];
  const findCard = async (q, p) => p.userId ? (await q.query('SELECT * FROM client_cards WHERE user_id=$1', [p.userId])).rows[0] : p.phone ? (await q.query('SELECT * FROM client_cards WHERE user_id IS NULL AND phone_norm=$1', [p.phone])).rows[0] : null;
  async function makeCard(q, p) {
    const have = await findCard(q, p);
    if (have) return have;
    if (!p.userId && !p.phone) throw fail(409, 'This person gave no phone number, so there is no card to keep.');
    await q.query('INSERT INTO client_cards(id,user_id,phone_norm,name) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [makeId('CRD'), p.userId || null, p.userId ? null : p.phone, p.name]);
    return findCard(q, p);
  }
  // Whose card this is, and whether this person may see it. A worker needs a booking with the client.
  async function personOf(req) {
    const booking = cleanText(req.query.booking || req.body?.booking, 30), client = cleanText(req.query.client || req.body?.client, 30);
    let p;
    if (booking) {
      const b = (await pool.query('SELECT user_id, phone, customer_name, worker_id FROM bookings WHERE id=$1', [booking])).rows[0];
      if (!b || (!isDesk(req.user) && b.worker_id !== req.user.id)) throw fail(404, 'Client not found.');
      p = { userId: b.user_id, phone: normPhone(b.phone), name: b.customer_name };
    } else {
      const u = isDesk(req.user) && client ? (await pool.query('SELECT id, phone_norm, full_name FROM users WHERE id=$1', [client])).rows[0] : null;
      if (!u) throw fail(404, 'Client not found.');
      p = { userId: u.id, phone: u.phone_norm, name: u.full_name };
    }
    return p;
  }
  const mayCard = async (req, cardId) => {
    const c = (await pool.query('SELECT * FROM client_cards WHERE id=$1', [cardId])).rows[0];
    if (!c) return null;
    if (isDesk(req.user)) return c;
    const mine = (await pool.query('SELECT user_id, phone FROM bookings WHERE worker_id=$1', [req.user.id])).rows;
    return mine.some(b => c.user_id ? b.user_id === c.user_id : !b.user_id && normPhone(b.phone) === c.phone_norm) ? c : null;
  };
  // Adds the allergy to rows of bookings, so nobody has to open the card to see it
  async function withAllergies(rows, user) {
    if (!allowed(user, 'cards') || !rows.length) return rows;
    const users = [...new Set(rows.map(b => b.user_id).filter(Boolean))], phones = [...new Set(rows.filter(b => !b.user_id).map(b => normPhone(b.phone)).filter(Boolean))];
    const cards = (await pool.query("SELECT user_id, phone_norm, allergies FROM client_cards WHERE allergies<>'' AND (user_id = ANY($1) OR (user_id IS NULL AND phone_norm = ANY($2)))", [users, phones])).rows;
    for (const b of rows) { b.card = !!(b.user_id || normPhone(b.phone)); b.allergy = cards.find(c => b.user_id ? c.user_id === b.user_id : !c.user_id && c.phone_norm === normPhone(b.phone))?.allergies || ''; }
    return rows;
  }
  const photoRow = f => ({ id: f.id, kind: f.kind, caption: f.caption, shown: f.shown, by: f.by_name, at: f.created_at, url: '/api/cards/photos/' + f.id });
  const PHOTO = 'SELECT id, card_id, kind, caption, shown, by_id, by_name, created_at FROM card_photos WHERE card_id=$1 AND data IS NOT NULL';
  app.get('/api/cards', need('cards'), route(async (req, res) => {
    const p = await personOf(req), c = await findCard(pool, p), desk = isDesk(req.user);
    const visits = (await pool.query(`SELECT b.id, b.service_name, b.appointment_date, b.status, b.price, b.duration, b.phone, w.full_name AS worker FROM bookings b LEFT JOIN users w ON w.id=b.worker_id
      WHERE b.status IN ('Completed','Missed') AND ${p.userId ? 'b.user_id=$1' : "b.user_id IS NULL AND b.phone<>'' AND $1<>''"} ORDER BY b.appointment_date DESC, b.appointment_time DESC LIMIT ${p.userId ? 60 : 3000}`, [p.userId || p.phone || ''])).rows
      .filter(b => p.userId || normPhone(b.phone) === p.phone).slice(0, 60).map(({ phone, price, ...b }) => ({ ...b, ...(allowed(req.user, 'pay', 'money') ? { price } : {}) }));
    const other = desk && p.userId && p.phone ? (await pool.query('SELECT id, name FROM client_cards WHERE user_id IS NULL AND phone_norm=$1', [p.phone])).rows[0] : null;
    res.json({
      name: p.name, account: !!p.userId, keep: !!(p.userId || p.phone), ...Object.fromEntries(CARD.map(k => [k, c?.[k] || ''])), updated: c ? { by: c.updated_by, at: c.updated_at } : null, visits, other: other || null,
      notes: c ? (await pool.query('SELECT id, body, by_id, by_name, created_at FROM card_notes WHERE card_id=$1 ORDER BY created_at DESC LIMIT 100', [c.id])).rows.map(({ by_id, ...n }) => ({ ...n, mine: by_id === req.user.id || req.user.role === 'admin' })) : [],
      photos: c ? (await pool.query(PHOTO + ' ORDER BY created_at DESC LIMIT 60', [c.id])).rows.map(f => ({ ...photoRow(f), mine: f.by_id === req.user.id || req.user.role === 'admin' })) : [],
      rewards: desk && p.userId ? await rewardsOf(pool, p.userId) : [], owner: req.user.role === 'admin' && p.userId ? p.userId : ''
    });
  }));
  const readCard = b => CARD.map(k => cleanText(b[k], 300));
  app.put('/api/cards', need('cards'), route(async (req, res) => {
    const p = await personOf(req), c = await makeCard(pool, p);
    await pool.query('UPDATE client_cards SET hair=$1, skin=$2, allergies=$3, likes=$4, updated_by=$5, updated_at=NOW() WHERE id=$6', [...readCard(req.body), req.user.fullName || 'Team', c.id]);
    res.json({ ok: true });
  }));
  app.post('/api/cards/notes', need('cards'), route(async (req, res) => {
    const body = cleanText(req.body.body, 1000);
    if (body.length < 2) throw fail(400, 'Write the note first.');
    const c = await makeCard(pool, await personOf(req));
    await pool.query('INSERT INTO card_notes(id,card_id,body,by_id,by_name) VALUES($1,$2,$3,$4,$5)', [makeId('NOT'), c.id, body, req.user.id, req.user.fullName || 'Team']);
    res.status(201).json({ ok: true });
  }));
  const own = async (req, table) => {
    const x = (await pool.query(`SELECT id, card_id, by_id FROM ${table} WHERE id=$1`, [cleanText(req.params.id, 30)])).rows[0];
    if (!x || !await mayCard(req, x.card_id)) throw fail(404, 'Not found.');
    if (req.user.role !== 'admin' && x.by_id !== req.user.id) throw fail(403, 'Only the person who added this, or the owner, can remove it.');
    await pool.query(`DELETE FROM ${table} WHERE id=$1`, [x.id]);
  };
  app.delete('/api/cards/notes/:id', need('cards'), route(async (req, res) => { await own(req, 'card_notes'); res.json({ ok: true }); }));
  app.post('/api/cards/photos', need('cards'), uploadMiddleware, route(async (req, res) => {
    const kind = req.body.kind === 'before' ? 'before' : 'after';
    if (!req.file || !/^image\/(jpeg|png|webp)$/.test(req.file.mimetype)) throw fail(400, 'Choose a photo.');
    if (req.file.size > 4 * 1024 * 1024) throw fail(400, 'This photo is too big.');
    const c = await makeCard(pool, await personOf(req));
    if ((await pool.query('SELECT COUNT(*)::int AS n FROM card_photos WHERE card_id=$1', [c.id])).rows[0].n >= 60) throw fail(409, 'This card has 60 photos already. Remove old ones first.');
    await pool.query('INSERT INTO card_photos(id,card_id,kind,caption,shown,data,mime,by_id,by_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)', [makeId('PHO'), c.id, kind, cleanText(req.body.caption, 120), req.body.shown !== '0', req.file.buffer, req.file.mimetype, req.user.id, req.user.fullName || 'Team']);
    res.status(201).json({ ok: true });
  }));
  app.delete('/api/cards/photos/:id', need('cards'), route(async (req, res) => { await own(req, 'card_photos'); res.json({ ok: true }); }));
  // The photo itself: for the team with the permission, or for the client when it is meant for them
  app.get('/api/cards/photos/:id', unless(''), route(async (req, res) => {
    const f = (await pool.query('SELECT p.*, c.user_id FROM card_photos p JOIN client_cards c ON c.id=p.card_id WHERE p.id=$1', [cleanText(req.params.id, 30)])).rows[0];
    const ok = f?.data && ((f.user_id === req.user.id && f.shown && !blocked(req.user, 'mycard')) || (allowed(req.user, 'cards') && await mayCard(req, f.card_id)));
    if (!ok) return res.status(404).end();
    res.set({ 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' }).send(f.data);
  }));
  app.post('/api/cards/join', need('cards'), route(async (req, res) => {
    if (!isDesk(req.user)) throw fail(403, 'Please ask the desk.');
    const p = await personOf(req);
    const n = await change(async q => {
      const old = p.userId && p.phone && (await q.query('SELECT * FROM client_cards WHERE user_id IS NULL AND phone_norm=$1 FOR UPDATE', [p.phone])).rows[0];
      if (!old) throw fail(404, 'There is no older card.');
      const c = await makeCard(q, p);
      await q.query('UPDATE card_notes SET card_id=$1 WHERE card_id=$2', [c.id, old.id]); await q.query('UPDATE card_photos SET card_id=$1 WHERE card_id=$2', [c.id, old.id]);
      await q.query(`UPDATE client_cards SET ${CARD.map((k, i) => `${k}=LEFT(CASE WHEN ${k}='' OR ${k}=$${i + 1} THEN $${i + 1} WHEN $${i + 1}='' THEN ${k} ELSE ${k} || '; ' || $${i + 1} END, 300)`).join(', ')}, updated_by=$6, updated_at=NOW() WHERE id=$5`, [...CARD.map(k => old[k]), c.id, req.user.fullName || 'Team']);
      return (await q.query('DELETE FROM client_cards WHERE id=$1', [old.id])).rowCount;
    });
    res.json({ ok: !!n });
  }));
  // The client's own page
  app.get('/api/my/card', unless('mycard'), route(async (req, res) => {
    const c = await findCard(pool, { userId: req.user.id }), u = (await pool.query('SELECT no_comeback FROM users WHERE id=$1', [req.user.id])).rows[0];
    res.json({ ...Object.fromEntries(CARD.map(k => [k, c?.[k] || ''])), photos: c ? (await pool.query(PHOTO + ' AND shown ORDER BY created_at DESC LIMIT 60', [c.id])).rows.map(photoRow) : [], remind: !u.no_comeback });
  }));
  app.put('/api/my/card', unless('mycard'), route(async (req, res) => {
    const c = await makeCard(pool, { userId: req.user.id, name: req.user.fullName || '' });
    await pool.query('UPDATE client_cards SET hair=$1, skin=$2, allergies=$3, likes=$4, updated_by=$5, updated_at=NOW() WHERE id=$6', [...readCard(req.body), 'the client', c.id]);
    res.json({ ok: true });
  }));
  app.patch('/api/my/remind', unless(''), route(async (req, res) => { await pool.query('UPDATE users SET no_comeback=$1 WHERE id=$2', [req.body.on === false, req.user.id]); res.json({ ok: true }); }));

  // =================== TIME TO COME BACK ===================
  const ago = d => { const n = Math.max(1, Math.round(d)); return n < 14 ? `${n} day${n === 1 ? '' : 's'} ago` : `${Math.round(n / 7)} weeks ago`; };
  // The last visit of each person for each group of services, when it is time again and nothing is booked
  async function dueList(q = pool) {
    const today = salonNow().today;
    const rows = (await q.query(`SELECT b.id, b.user_id, b.phone, b.customer_name, b.service_id, b.service_name, s.category, s.name AS now_name, s.active, s.return_days, ${day('b.finished_at')} AS last, ${day('b.finished_at')} + s.return_days AS due, u.no_comeback, u.role, c.how, c.at AS told_at
      FROM bookings b JOIN services s ON s.id=b.service_id LEFT JOIN users u ON u.id=b.user_id LEFT JOIN comebacks c ON c.booking_id=b.id
      WHERE b.status='Completed' AND b.finished_at IS NOT NULL AND ${day('b.finished_at')} > $1::date - 400 ORDER BY b.finished_at DESC`, [today])).rows;
    const coming = (await q.query("SELECT user_id, phone FROM bookings WHERE status IN ('Requested','Confirmed') AND appointment_date >= $1::date", [today])).rows;
    const who = b => b.user_id || normPhone(b.phone) || '', booked = new Set(coming.map(who)), seen = new Set(), out = [];
    for (const b of rows) {
      const person = who(b), k = person + '|' + b.category;
      if (!person || seen.has(k)) continue;
      seen.add(k);
      if (b.return_days > 0 && !booked.has(person)) out.push({ ...b, person });
    }
    return { today, list: out };
  }
  const words = (text, b, today, name) => text.replace(/\{name\}/g, String(b.customer_name).trim().split(/\s+/)[0]).replace(/\{service\}/g, b.now_name.toLowerCase()).replace(/\{ago\}/g, ago((new Date(today) - new Date(b.last)) / 864e5)).replace(/\{salon\}/g, name);
  async function comeBack() {
    const p = await plan(), now = salonNow();
    if (!p.comeback.on || now.mins < 9 * 60 || now.mins >= 19 * 60) return 0;
    const { list, today } = await dueList(), name = (await brand()).name;
    const lately = new Set((await pool.query("SELECT DISTINCT person FROM comebacks WHERE how<>'skip' AND at > NOW() - INTERVAL '14 days'")).rows.map(r => r.person));
    let n = 0;
    for (const b of list) {
      // Only what became due in the last 10 days. Older visits are not dug up.
      if (b.how || !b.user_id || b.role !== 'client' || b.no_comeback || b.due > today || b.due < addDays(today, -10) || lately.has(b.person)) continue;
      const mine = await pool.query("INSERT INTO comebacks(booking_id,person,how) VALUES($1,$2,'app') ON CONFLICT DO NOTHING", [b.id, b.person]);
      if (!mine.rowCount) continue;
      lately.add(b.person); n++;
      await tellClient({ id: b.id, user_id: b.user_id }, 'Time to come back', words(p.comeback.text, b, today, name), 'book', b.active ? 'book:' + b.service_id : 'book:');
    }
    return n;
  }
  app.get('/api/desk/comeback', need('comeback'), route(async (req, res) => {
    const { list, today } = await dueList(), p = await plan(), name = (await brand()).name, open = allowed(req.user, 'phones');
    const nice = b => ({ id: b.id, name: b.customer_name, service: b.now_name, last: b.last, due: b.due, account: !!b.user_id, off: !!b.no_comeback, told: b.how ? { how: b.how, at: b.told_at } : null, phone: open ? b.phone : '', whatsapp: open && b.phone && !b.no_comeback ? `https://wa.me/${waNumber(b.phone)}?text=${encodeURIComponent(words(p.comeback.text, b, today, name) + ` ${name}`)}` : '' });
    res.json({ on: p.comeback.on, due: list.filter(b => b.due <= today && b.due >= addDays(today, -60) && b.how !== 'skip').sort((a, b) => a.due < b.due ? 1 : -1).map(nice), soon: list.filter(b => b.due > today && b.due <= addDays(today, 7)).sort((a, b) => a.due < b.due ? -1 : 1).map(nice) });
  }));
  app.post('/api/desk/comeback/:id', need('comeback'), route(async (req, res) => {
    const { list } = await dueList(), b = list.find(x => x.id === cleanText(req.params.id, 30)), how = req.body.how === 'skip' ? 'skip' : 'whatsapp';
    if (!b) throw fail(404, 'This person has booked already.');
    await pool.query('INSERT INTO comebacks(booking_id,person,how,by_name) VALUES($1,$2,$3,$4) ON CONFLICT(booking_id) DO UPDATE SET how=EXCLUDED.how, by_name=EXCLUDED.by_name, at=NOW()', [b.id, b.person, how, req.user.fullName || 'Desk']);
    res.json({ ok: true });
  }));

  // =================== REWARDS ===================
  const USED = "EXISTS (SELECT 1 FROM bookings x WHERE x.reward_id=r.id AND x.status NOT IN ('Cancelled','Missed'))";
  const worth = r => r.pct ? `${r.pct}% off` : `${kes(r.amount)} off`;
  const WHY = { visits: 'For coming so often', friend: 'For bringing a friend', welcome: 'Welcome gift', gift: 'A gift from us' };
  const offFrom = (r, price) => Math.min(price, r.pct ? Math.floor(price * r.pct / 100) : r.amount);
  const niceReward = r => ({ id: r.id, worth: worth(r), pct: r.pct, amount: r.amount, why: r.note || WHY[r.kind], until: r.expires_on, used: r.used, gone: r.cancelled || (!r.used && !!r.expires_on && r.expires_on < salonNow().today) });
  const rewardsOf = async (q, userId) => (await q.query(`SELECT r.*, ${USED} AS used FROM rewards r WHERE user_id=$1 ORDER BY r.created_at DESC LIMIT 40`, [userId])).rows.map(niceReward);
  // Inside the booking or money step: checks the reward and holds it, so two steps can't both use it
  async function hold(q, rewardId, userId) {
    const r = (await q.query('SELECT * FROM rewards WHERE id=$1 AND user_id=$2 FOR UPDATE', [rewardId, userId])).rows[0];
    if (!r || r.cancelled || (r.expires_on && r.expires_on < salonNow().today)) throw fail(409, 'This reward can\'t be used any more.', { code: 'reward' });
    if ((await q.query("SELECT 1 FROM bookings WHERE reward_id=$1 AND status NOT IN ('Cancelled','Missed')", [r.id])).rowCount) throw fail(409, 'This reward is already used in another booking.', { code: 'reward' });
    return r;
  }
  async function give(userId, kind, ref, v, days, note = '', by = '') {
    const r = (await pool.query('INSERT INTO rewards(id,user_id,kind,ref,pct,amount,note,expires_on,by_name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(ref) DO NOTHING RETURNING *',
      [makeId('RWD'), userId, kind, ref, v.kind === 'pct' ? v.value : null, v.kind === 'pct' ? null : v.value, note, days ? addDays(salonNow().today, days) : null, by])).rows[0];
    return r;
  }
  const until = r => r.expires_on ? ` until ${shortDate(r.expires_on)}` : '';
  // After every finished visit of a client with an account
  async function visited(bookingId) {
    const b = (await pool.query(`SELECT b.id, b.user_id, u.role, u.full_name, u.invited_by, (SELECT COALESCE(SUM(amount),0)::int FROM payments p WHERE p.booking_id=b.id AND p.status='ok') AS paid FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.id=$1 AND b.status='Completed'`, [bookingId])).rows[0];
    if (!b || b.role !== 'client') return;
    const p = await plan();
    if (p.visits.on) {
      const n = (await pool.query("SELECT COUNT(*)::int AS n FROM bookings WHERE user_id=$1 AND status='Completed' AND COALESCE(finished_at, updated_at) > COALESCE((SELECT MAX(created_at) FROM rewards WHERE user_id=$1 AND kind='visits'), '-infinity')", [b.user_id])).rows[0].n;
      if (n >= p.visits.every) {
        const r = await give(b.user_id, 'visits', 'visits:' + b.id, p.visits, p.visits.days);
        if (r) await tellClient({ id: null, user_id: b.user_id }, 'You earned a reward', `Thank you for coming so often! You earned ${worth(r)} your next booking${until(r)}. Choose it when you book.`, 'home', 'book:');
      }
    }
    if (p.friend.on && b.invited_by && b.paid > 0) {
      const r = await give(b.invited_by, 'friend', 'friend:' + b.user_id, p.friend, p.friend.days);
      if (r) await tellClient({ id: null, user_id: b.invited_by }, 'Your friend came', `${String(b.full_name).trim().split(/\s+/)[0] || 'Your friend'} came because of you. Thank you! You earned ${worth(r)} your next booking${until(r)}.`, 'home', 'book:');
    }
  }
  const friendCode = v => cleanText(v, 20).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const codeOwner = async v => { const c = friendCode(v); return c ? (await pool.query("SELECT id FROM users WHERE friend_code=$1 AND role='client'", [c])).rows[0]?.id || null : null; };
  async function joined(userId, inviter) {
    const p = await plan();
    await pool.query('UPDATE users SET invited_by=$1 WHERE id=$2 AND id<>$1', [inviter, userId]);
    if (p.friend.on && p.friend.welcome > 0) await give(userId, 'welcome', 'welcome:' + userId, { kind: p.friend.kind, value: p.friend.welcome }, p.friend.days);
  }
  async function myCode(user) {
    for (let i = 0; i < 6; i++) {
      const have = (await pool.query('SELECT friend_code FROM users WHERE id=$1', [user.id])).rows[0].friend_code;
      if (have) return have;
      const A = 'ABCDEFGHJKMNPQRSTVWXYZ23456789', name = String(user.fullName || '').split(/\s+/)[0].normalize('NFD').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 7) || 'FRIEND';
      await pool.query('UPDATE users SET friend_code=$1 WHERE id=$2 AND friend_code IS NULL', [name + Array.from({ length: 4 }, () => A[crypto.randomInt(A.length)]).join(''), user.id]).catch(e => { if (e.code !== '23505') throw e; });
    }
    throw new Error('No friend code');
  }
  app.get('/api/my/rewards', unless('rewards'), route(async (req, res) => {
    if (req.user.role !== 'client') return res.json({ list: [] });
    const p = await plan(), list = await rewardsOf(pool, req.user.id);
    const done = p.visits.on ? (await pool.query("SELECT COUNT(*)::int AS n FROM bookings WHERE user_id=$1 AND status='Completed' AND COALESCE(finished_at, updated_at) > COALESCE((SELECT MAX(created_at) FROM rewards WHERE user_id=$1 AND kind='visits'), '-infinity')", [req.user.id])).rows[0].n : 0;
    res.json({ list: list.filter(r => !r.used && !r.gone), visits: p.visits.on ? { every: p.visits.every, done: Math.min(done, p.visits.every), worth: worth({ pct: p.visits.kind === 'pct' ? p.visits.value : null, amount: p.visits.value }) } : null,
      friend: p.friend.on ? { code: await myCode(req.user), link: `${req.protocol}://${req.get('host')}/?f=${await myCode(req.user)}`, worth: worth({ pct: p.friend.kind === 'pct' ? p.friend.value : null, amount: p.friend.value }), welcome: p.friend.welcome ? worth({ pct: p.friend.kind === 'pct' ? p.friend.welcome : null, amount: p.friend.welcome }) : '', came: (await pool.query("SELECT COUNT(*)::int AS n FROM rewards WHERE user_id=$1 AND kind='friend'", [req.user.id])).rows[0].n } : null });
  }));
  // At the desk: the rewards this client could use for this visit
  app.get('/api/desk/bookings/:id/rewards', need('pay'), route(async (req, res) => {
    const b = await visit(pool, cleanText(req.params.id, 30));
    if (!b.user_id || b.reward_id || !['Requested', 'Confirmed'].includes(b.status)) return res.json([]);
    const list = (await pool.query(`SELECT r.*, ${USED} AS used FROM rewards r WHERE user_id=$1 AND NOT cancelled AND (expires_on IS NULL OR expires_on >= $2) ORDER BY expires_on NULLS LAST`, [b.user_id, salonNow().today])).rows;
    res.json(list.filter(r => !r.used).map(r => ({ ...niceReward(r), off: offFrom(r, b.price) })).filter(r => r.off > 0 && b.price - r.off >= b.paid + b.waiting));
  }));
  app.post('/api/desk/bookings/:id/reward', need('pay'), route(async (req, res) => {
    const id = cleanText(req.params.id, 30);
    const b = await change(async q => {
      const x = await visit(q, id, true);
      if (!x.user_id || !['Requested', 'Confirmed'].includes(x.status)) throw fail(409, 'A reward can only be used before the visit is finished.');
      if (x.reward_id) throw fail(409, 'This booking already uses a reward.');
      const r = await hold(q, cleanText(req.body.reward, 30), x.user_id), off = offFrom(r, x.price);
      if (x.price - off < x.paid + x.waiting) throw fail(409, 'More than the new price is already paid, so the reward can\'t be used here.');
      await q.query('UPDATE bookings SET full_price=COALESCE(full_price, price), price=price-$1, reward_id=$2, reward_off=$1, updated_at=NOW() WHERE id=$3', [off, r.id, x.id]);
      await syncEarnings(q, x.id);
      return visit(q, x.id);
    });
    const finished = !!(await hooks.paid(id));
    res.json({ ok: true, finished, price: b.price, paid: b.paid });
  }));
  // Coming back from Cancelled or Missed: if the reward went to another booking, this one costs the normal price again
  const letGo = id => pool.query(`UPDATE bookings b SET price=price+reward_off, reward_off=0, reward_id=NULL, full_price=CASE WHEN offer_id IS NULL THEN NULL ELSE full_price END WHERE id=$1 AND reward_id IS NOT NULL AND status IN ('Cancelled','Missed') AND EXISTS (SELECT 1 FROM bookings x WHERE x.reward_id=b.reward_id AND x.id<>b.id AND x.status NOT IN ('Cancelled','Missed'))`, [id]);
  app.post('/api/admin/rewards', requireAdmin, route(async (req, res) => {
    const u = (await pool.query("SELECT id FROM users WHERE id=$1 AND role='client'", [cleanText(req.body.user, 30)])).rows[0], v = { kind: req.body.kind === 'amount' ? 'amount' : 'pct', value: whole(req.body.value) }, days = whole(req.body.days || 0);
    if (!u) throw fail(404, 'Client not found.');
    if (!(v.value > 0) || (v.kind === 'pct' && v.value > 100) || v.value > 1e6 || !(days >= 0 && days <= 1000)) throw fail(400, 'Check the numbers.');
    const r = await give(u.id, 'gift', 'gift:' + makeId('G'), v, days, cleanText(req.body.note, 80), req.user.fullName || 'Owner');
    await tellClient({ id: null, user_id: u.id }, 'A gift for you', `You have a gift: ${worth(r)} your next booking${until(r)}. Choose it when you book.`, 'home', 'book:');
    res.status(201).json({ ok: true });
  }));
  app.post('/api/admin/rewards/:id/cancel', requireAdmin, route(async (req, res) => {
    const r = await pool.query(`UPDATE rewards r SET cancelled=TRUE WHERE id=$1 AND NOT ${USED}`, [cleanText(req.params.id, 30)]);
    if (!r.rowCount) throw fail(409, 'This reward is already used in a booking.');
    res.json({ ok: true });
  }));
  app.get('/api/admin/care', requireAdmin, route(async (req, res) => {
    const c = (await pool.query(`SELECT COUNT(*) FILTER (WHERE NOT cancelled)::int AS given, COUNT(*) FILTER (WHERE ${USED})::int AS used, COUNT(*) FILTER (WHERE kind='friend')::int AS friends FROM rewards r`)).rows[0];
    res.json({ ...await plan(), stats: { ...c, off: (await pool.query("SELECT COALESCE(SUM(reward_off),0)::int AS n FROM bookings WHERE status='Completed'")).rows[0].n, told: (await pool.query("SELECT COUNT(*)::int AS n FROM comebacks WHERE how<>'skip'")).rows[0].n } });
  }));
  app.put('/api/admin/care', requireAdmin, route(async (req, res) => {
    const b = req.body, n = (v, a, z, what) => { const x = whole(v); if (!(x >= a && x <= z)) throw fail(400, `${what}: write a number from ${a} to ${z}.`); return x; };
    const kind = v => v === 'amount' ? 'amount' : 'pct', top = k => k === 'pct' ? 100 : 100000, vk = kind(b.visits?.kind), fk = kind(b.friend?.kind), text = cleanText(b.comeback?.text, 500);
    if (text.length < 10) throw fail(400, 'Write the message.');
    const v = { comeback: { on: b.comeback.on === true, text }, visits: { on: b.visits?.on === true, every: n(b.visits?.every, 2, 50, 'Visits'), kind: vk, value: n(b.visits?.value, 1, top(vk), 'Reward for visits'), days: n(b.visits?.days, 0, 1000, 'Days') }, friend: { on: b.friend?.on === true, kind: fk, value: n(b.friend?.value, 1, top(fk), 'Reward for bringing a friend'), welcome: n(b.friend?.welcome, 0, top(fk), 'Gift for the friend'), days: n(b.friend?.days, 0, 1000, 'Days') } };
    await pool.query("INSERT INTO salon_settings(key,value) VALUES('care',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(v)]);
    res.json({ ok: true });
  }));

  // =================== WORKER REPORT ===================
  const LATE = 10; // minutes over the planned time
  async function report(q, from, to, only = null) {
    const a = [from, to, only];
    const [team, jobs, money, earn, stars] = await inTurn([
      () => q.query("SELECT id, full_name AS name FROM users WHERE role IN ('staff','admin') AND ($1::text IS NULL OR id=$1)", [only]),
      () => q.query(`SELECT b.worker_id AS w, b.service_name AS service, b.duration AS plan, b.worker_asked AS asked, EXTRACT(EPOCH FROM (COALESCE(b.work_done_at, b.finished_at) - b.served_at))/60 AS mins FROM bookings b WHERE b.status='Completed' AND b.worker_id IS NOT NULL AND ${day('b.finished_at')} BETWEEN $1 AND $2 AND ($3::text IS NULL OR b.worker_id=$3)`, a),
      () => q.query("SELECT b.worker_id AS w, SUM(p.amount)::int AS amount FROM payments p JOIN bookings b ON b.id=p.booking_id WHERE p.status='ok' AND b.worker_id IS NOT NULL AND p.day BETWEEN $1 AND $2 AND ($3::text IS NULL OR b.worker_id=$3) GROUP BY 1", a),
      () => q.query('SELECT worker_id AS w, MAX(worker_name) AS name, SUM(commission)::int AS commission, SUM(tip)::int AS tips FROM earnings WHERE day BETWEEN $1 AND $2 AND ($3::text IS NULL OR worker_id=$3) GROUP BY 1', a),
      () => q.query(`SELECT b.worker_id AS w, AVG(v.rating)::float AS stars, COUNT(*)::int AS n FROM reviews v JOIN bookings b ON b.id=v.booking_id WHERE b.worker_id IS NOT NULL AND ${day('v.created_at')} BETWEEN $1 AND $2 AND ($3::text IS NULL OR b.worker_id=$3) GROUP BY 1`, a)]);
    const names = new Map(team.rows.map(t => [t.id, t.name])), ids = new Set([...jobs.rows, ...money.rows, ...earn.rows, ...stars.rows].map(r => r.w)), avg = l => l.length ? Math.round(l.reduce((x, y) => x + y, 0) / l.length) : null;
    // Only visits where Start and Finished were tapped have a real time
    const timed = l => l.filter(j => j.mins !== null && Number(j.mins) >= 1 && Number(j.mins) < 1440).map(j => ({ ...j, mins: Number(j.mins) })), late = l => l.filter(j => j.mins > j.plan + LATE).length;
    const workers = [...ids].map(id => {
      const mine = jobs.rows.filter(j => j.w === id), t = timed(mine), m = money.rows.find(x => x.w === id), e = earn.rows.find(x => x.w === id), s = stars.rows.find(x => x.w === id);
      return { id, name: names.get(id) || e?.name || 'Former worker', clients: mine.length, asked: mine.filter(j => j.asked).length, timed: t.length, minutes: Math.round(t.reduce((x, j) => x + j.mins, 0)), avg: avg(t.map(j => j.mins)), plan: avg(t.map(j => j.plan)), late: late(t), money: m?.amount || 0, commission: e?.commission || 0, tips: e?.tips || 0, stars: s ? Math.round(s.stars * 10) / 10 : null, reviews: s?.n || 0,
        services: [...new Set(mine.map(j => j.service))].map(n => { const l = mine.filter(j => j.service === n), x = timed(l); return { name: n, times: l.length, avg: avg(x.map(j => j.mins)), plan: avg(l.map(j => j.plan)), late: late(x) }; }).sort((x, y) => y.times - x.times) };
    }).sort((x, y) => y.money - x.money || y.clients - x.clients);
    const sum = k => workers.reduce((x, w) => x + w[k], 0);
    return { from, to, currency: salon.currency, late: LATE, workers, totals: { clients: sum('clients'), timed: sum('timed'), late: sum('late'), money: sum('money'), commission: sum('commission'), tips: sum('tips') } };
  }
  async function period(query, only) {
    const today = salonNow().today, kind = ['day', 'week', 'month'].includes(query.kind) ? query.kind : 'month', raw = cleanText(query.at, 10), at = /^\d{4}-\d\d$/.test(raw) ? raw + '-01' : raw || today;
    if (!validDate(at)) throw fail(400, 'Choose a day.');
    const from = kind === 'month' ? monthOf(at) + '-01' : kind === 'week' ? mondayOf(at) : at, to = kind === 'month' ? monthEnd(monthOf(at)) : kind === 'week' ? addDays(from, 6) : at;
    return { ...await steady(q => report(q, from, to, only)), kind };
  }
  app.get('/api/admin/report', need('report'), route(async (req, res) => res.json(await period(req.query))));
  app.get('/api/my/results', unless('results'), route(async (req, res) => { if (!req.user.serves) throw fail(403, 'Only for workers.'); const r = await period({ kind: 'month' }, req.user.id), w = r.workers[0]; res.json(w ? { clients: w.clients, timed: w.timed, late: w.late, avg: w.avg, plan: w.plan, stars: w.stars, reviews: w.reviews, services: w.services } : null); }));
  app.get('/api/admin/report/file', need('report'), route(async (req, res) => {
    const r = await period(req.query), min = m => m === null ? '-' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
    const title = `Worker report, ${r.kind === 'month' ? monthName(monthOf(r.from)) : r.kind === 'week' ? `week of ${shortDate(r.from)} to ${shortDate(r.to)}` : `${dayName(r.from)} ${shortDate(r.from)}`}`, R = { right: true };
    const { table, end, S } = paper(res, await brand(), title, `workers-${r.from}`);
    table('Workers', [{ t: 'Worker', w: 4 }, { t: 'Clients', w: 1.4, ...R }, { t: 'Asked for them', w: 1.8, ...R }, { t: 'Average time', w: 2.1, ...R }, { t: 'Planned', w: 2, ...R }, { t: 'Late', w: 1.2, ...R }, { t: 'Rating', w: 2, ...R }, { t: `Money (${r.currency})`, w: 2.2, ...R }, { t: 'Commission', w: 2, ...R }, { t: 'Tips', w: 1.5, ...R }],
      [...r.workers.map(w => ({ c: [w.name, w.clients, w.asked, min(w.avg), min(w.plan), w.late, w.stars === null ? '-' : `${w.stars} of 5 (${w.reviews})`, num(w.money), num(w.commission), num(w.tips)] })), S(['Total', r.totals.clients, '', '', '', r.totals.late, '', num(r.totals.money), num(r.totals.commission), num(r.totals.tips)])]);
    for (const w of r.workers.filter(x => x.services.length)) table(w.name, [{ t: 'Service', w: 5 }, { t: 'Times', w: 1.4, ...R }, { t: 'Average time', w: 2, ...R }, { t: 'Planned', w: 2, ...R }, { t: 'Late', w: 1.2, ...R }], w.services.map(s => ({ c: [s.name, s.times, min(s.avg), min(s.plan), s.late] })));
    end(`${madeOn()}. Late means more than ${r.late} minutes over the planned time.`);
  }));
  return { setup, plan, withAllergies, comeBack, hold, offFrom, visited, codeOwner, friendCode, joined, letGo, dueList };
};

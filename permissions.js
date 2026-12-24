'use strict';
// ---------------------------------------------------------------------------
// PERMISSIONS: what clients, workers and the receptionist can see and do
//
//  1. The owner can always do everything. These lists are only for the other three.
//  2. `on` is how the app works before the owner changes anything. Only the changes are stored.
//  3. A person can have changes of their own. They win over the changes of the whole group.
//  4. `needs` names the permission that must also be on.
//  5. The server checks every request. Hiding a button in the app is only for comfort.
// ---------------------------------------------------------------------------
const P = (key, group, label, on = true, note = '', needs = '') => ({ key, group, label, on, note, needs });
const LISTS = {
  client: [
    P('book', 'Bookings', 'Book a service'),
    P('pick', 'Bookings', 'Choose which worker serves them', true, 'Off: the next free worker takes them.', 'book'),
    P('move', 'Bookings', 'Change the time of their booking'),
    P('cancel', 'Bookings', 'Cancel their booking'),
    P('place', 'Queue', 'See their number in the queue'),
    P('join', 'Queue', 'Join the queue with the poster at your door'),
    P('payapp', 'Money', 'Pay or send a deposit from the app', true, 'Off: they pay at the salon.'),
    P('receipts', 'Money', 'Open and save their receipts'),
    P('rewards', 'Money', 'See their rewards and invite friends'),
    P('mycard', 'In the app', 'See and fill in their own card', true, 'Hair type, allergies and their photos.'),
    P('write', 'In the app', 'Write messages to the salon', true, 'Off: they can still read what you send them.'),
    P('news', 'In the app', 'See offers and news'),
    P('gallery', 'In the app', 'See pictures of your work'),
    P('comment', 'In the app', 'Like and comment on pictures', true, '', 'gallery'),
    P('reviews', 'In the app', 'Read and write reviews')
  ],
  staff: [
    P('take', 'Work', 'Take clients from the queue', true, 'Off: you or the receptionist give them their clients.'),
    P('giveback', 'Work', 'Give a client back to the other workers'),
    P('duty', 'Work', 'Say "I am here" and "I have left" themselves', true, 'Off: the desk switches them on and off.'),
    P('coming', 'Work', 'See clients of the next days'),
    P('cards', 'Work', 'See and fill in the cards of their clients', true, 'Allergies, colours used, notes and photos.'),
    P('phones', 'Work', 'See the phone numbers of their clients', false),
    P('results', 'Work', 'See their own times and ratings'),
    P('earnings', 'Money', 'See their own earnings'),
    P('shop', 'Shop', 'Open the shop and see prices', false),
    P('sell', 'Shop', 'Sell items and confirm the payment', false, '', 'shop'),
    P('write', 'In the app', 'Write messages to you'),
    P('news', 'In the app', 'See offers and news'),
    P('book', 'In the app', 'Book a service for themselves')
  ],
  reception: [
    P('queue', 'Queue', 'See and run the queue'),
    P('walkins', 'Queue', 'Add walk-ins', true, '', 'queue'),
    P('duty', 'Queue', 'Switch workers to at work or not at work', true, '', 'queue'),
    P('bookings', 'Bookings', 'See all bookings'),
    P('confirm', 'Bookings', 'Confirm and cancel bookings'),
    P('reschedule', 'Bookings', 'Change the time of a booking', true, '', 'bookings'),
    P('assign', 'Bookings', 'Choose the worker for a client'),
    P('pay', 'Money', 'Confirm payments and open receipts'),
    P('cash', 'Money', 'Count the cash of the day', true, '', 'pay'),
    P('expenses', 'Money', 'Write and see expenses', false),
    P('money', 'Money', 'See the money record, totals and profit', false, 'Includes what each worker earns.'),
    P('report', 'Money', 'See the worker report', false, 'Times, ratings, money and commission of each worker.'),
    P('shop', 'Shop', 'Open the shop and see prices'),
    P('sell', 'Shop', 'Sell items and confirm the payment', true, '', 'shop'),
    P('stock', 'Shop', 'Add stock and take out items', false, 'They also see what you paid for items.', 'shop'),
    P('items', 'Shop', 'Add new items and change prices', false, '', 'stock'),
    P('shopmoney', 'Shop', 'See the shop record and profit', false, '', 'shop'),
    P('phones', 'Clients', 'See the phone numbers of clients', true, 'Off: they also can\'t send receipts of services on WhatsApp.'),
    P('cards', 'Clients', 'See and fill in client cards', true, 'Allergies, colours used, notes and photos.'),
    P('comeback', 'Clients', 'See who should come back and write to them'),
    P('clients', 'Clients', 'See the list of all clients', false),
    P('services', 'Your business', 'Add services and change their prices', false),
    P('offers', 'Your business', 'Write offers and news', false),
    P('pictures', 'Your business', 'Add and remove gallery pictures', false),
    P('answer', 'Your business', 'Approve and hide reviews', false),
    P('write', 'In the app', 'Write messages to you'),
    P('news', 'In the app', 'See offers and news')
  ]
};
const NAMES = { client: 'Clients', staff: 'Workers', reception: 'Receptionists' };
const parse = v => { try { const x = JSON.parse(v || '{}'); return { roles: x.roles || {}, people: x.people || {} }; } catch { return { roles: {}, people: {} }; } };

// Is this switch on for this person? null means that the list of their role has no such permission.
function state(saved, user, key) {
  const p = (LISTS[user.role] || []).find(x => x.key === key);
  if (!p) return null;
  const own = saved.people[user.id]?.[key], group = saved.roles[user.role]?.[key];
  const on = own ?? group ?? p.on;
  return on && p.needs ? state(saved, user, p.needs) === true : on;
}
const listFor = (saved, user) => (LISTS[user.role] || []).filter(p => state(saved, user, p.key)).map(p => p.key);
const offFor = (saved, user) => (LISTS[user.role] || []).filter(p => !state(saved, user, p.key)).map(p => p.key);
const NO = { error: 'The owner has not switched this on for you.', code: 'permission' };
// The user already carries `can`. A route opens for any one of the keys.
const allowed = (user, ...keys) => !!user && (user.role === 'admin' || keys.some(k => user.can.includes(k)));
// For what everybody has in their own account: blocked only if the owner switched it off
const blocked = (user, key) => user.role !== 'admin' && (LISTS[user.role] || []).some(p => p.key === key) && !user.can.includes(key);

function routes(app, { pool, requireAdmin, asyncRoute, cleanText }) {
  const read = async q => parse((await q.query("SELECT value FROM salon_settings WHERE key='permissions'")).rows[0]?.value);
  const people = async () => (await pool.query("SELECT id, full_name AS name, phone, role FROM users WHERE role IN ('client','staff','reception') ORDER BY full_name LIMIT 3000")).rows;
  app.get('/api/admin/permissions', requireAdmin, asyncRoute(async (req, res) => {
    const saved = await read(pool), all = await people(), one = all.find(u => u.id === cleanText(req.query.person, 30));
    const role = one ? one.role : LISTS[req.query.role] ? req.query.role : 'client', group = { role, id: '' }, who = one || group;
    res.json({
      role, person: one ? one.id : '', names: NAMES,
      people: all.filter(u => u.role === role).map(u => ({ id: u.id, name: u.name || u.phone || 'No name', phone: u.phone || '', changed: Object.keys(saved.people[u.id] || {}).some(k => state(saved, u, k) !== state(saved, group, k)) })),
      list: LISTS[role].map(p => {
        const base = one ? (saved.roles[role]?.[p.key] ?? p.on) : p.on, own = one ? saved.people[one.id]?.[p.key] : saved.roles[role]?.[p.key], set = own ?? base;
        return { ...p, normal: p.on, set, locked: !!p.needs && !state(saved, who, p.needs), changed: set !== base };
      })
    });
  }));
  // One switch at a time, or `reset` to go back to normal
  app.patch('/api/admin/permissions', requireAdmin, asyncRoute(async (req, res) => {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT pg_advisory_xact_lock(hashtext('salon-permissions'))");
      const saved = await read(c), id = cleanText(req.body.person, 30), one = id ? (await c.query("SELECT id, role FROM users WHERE id=$1 AND role<>'admin'", [id])).rows[0] : null;
      const role = one ? one.role : req.body.role, p = (LISTS[role] || []).find(x => x.key === req.body.key), stop = async (n, error) => { await c.query('ROLLBACK'); res.status(n).json({ error }); };
      if (!LISTS[role] || (id && !one)) return await stop(404, 'Choose a group or a person.');
      const box = one ? saved.people : saved.roles, at = one ? one.id : role;
      if (req.body.reset === true) delete box[at];
      else {
        if (!p || typeof req.body.on !== 'boolean') return await stop(400, 'Unknown permission.');
        const base = one ? (saved.roles[role]?.[p.key] ?? p.on) : p.on;
        box[at] = { ...box[at], [p.key]: req.body.on };
        // The same as the group again: nothing to remember
        if (req.body.on === base) delete box[at][p.key];
        if (!Object.keys(box[at]).length) delete box[at];
      }
      await c.query("INSERT INTO salon_settings(key,value) VALUES('permissions',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(saved)]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    res.json({ ok: true });
  }));
}
// A new position starts without the changes of the old one
async function forget(pool, id) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT pg_advisory_xact_lock(hashtext('salon-permissions'))");
    const saved = parse((await c.query("SELECT value FROM salon_settings WHERE key='permissions'")).rows[0]?.value);
    if (saved.people[id]) { delete saved.people[id]; await c.query("UPDATE salon_settings SET value=$1 WHERE key='permissions'", [JSON.stringify(saved)]); }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}
module.exports = { LISTS, parse, listFor, offFor, allowed, blocked, NO, routes, forget };

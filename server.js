'use strict';
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { Pool, types } = require('pg');
// Keep DATE columns as plain 'YYYY-MM-DD' text so they never shift or print oddly
types.setTypeParser(1082, v => v);
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const webpush = require('web-push');
const qrcode = require('qrcode-generator');

const app = express();
const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET || (isProd ? '' : 'local-development-secret-change-this-before-deploying');
if (isProd && (!SESSION_SECRET || SESSION_SECRET.length < 32)) throw new Error('SESSION_SECRET must be at least 32 characters in production.');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: isProd ? { rejectUnauthorized: false } : undefined,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});
const presenceMap = new Map();
const salon = {
  name: process.env.SALON_NAME || 'Pinnacle BeautyParlour',
  whatsapp: process.env.SALON_WHATSAPP || '',
  currency: process.env.SALON_CURRENCY || 'KSh',
  timeZone: process.env.TIME_ZONE || 'Africa/Nairobi'
};

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: isProd ? [] : null
    }
  }
}));
app.use(compression({
  filter: (req, res) => {
    if (req.path.startsWith('/api/media') || req.path.startsWith('/api/avatar')) return false;
    return compression.filter(req, res);
  }
}));
app.use(express.json({ limit: '1mb' }));
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
// Store media in Postgres so files survive Render restarts
function uploadMiddleware(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message || 'Upload failed' });
    next();
  });
}
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (/^(image|video)\//.test(file.mimetype) && !/svg/i.test(file.mimetype)) cb(null, true);
    else cb(new Error('Only photos and videos are allowed'));
  }
});
// The installed app takes its name, colour and icon from the owner's settings
const THEME_MAIN = { emerald: '#0F4A3A', sage: '#4A5F45', plum: '#43203A', navy: '#1E2F52', charcoal: '#2A2A2D' };
app.get('/manifest.webmanifest', (req, res, next) => {
  Promise.all([
    pool.query("SELECT key,value FROM salon_settings WHERE key IN ('salon_name','business_type','theme_client')"),
    pool.query("SELECT MAX(updated_at) AS v FROM brand_files WHERE key LIKE 'icon-%'")
  ]).then(([r, f]) => {
    const s = Object.fromEntries(r.rows.map(x => [x.key, x.value]));
    const name = s.salon_name || salon.name;
    const main = THEME_MAIN[s.theme_client] || (/^#[0-9a-f]{6}$/i.test(s.theme_client || '') ? s.theme_client : THEME_MAIN.emerald);
    const v = f.rows[0].v ? new Date(f.rows[0].v).getTime() : 42;
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(JSON.stringify({
      id: '/', name, short_name: name.length > 14 ? (name.split(/\s+/).slice(0, 2).join(' ').length <= 14 ? name.split(/\s+/).slice(0, 2).join(' ') : name.split(/\s+/)[0]) : name,
      description: `${name}: ${s.business_type || 'Beauty Salon'}. Book, chat and see your visits.`,
      start_url: '/', scope: '/', display: 'standalone', background_color: main, theme_color: main,
      icons: [...['192', '512'].map(z => ({ src: `/icon-${z}.png?v=${v}`, sizes: `${z}x${z}`, type: 'image/png', purpose: 'any' })), { src: `/icon-mask.png?v=${v}`, sizes: '512x512', type: 'image/png', purpose: 'maskable' }]
    }));
  }).catch(next);
});
app.get(['/icon-192.png', '/icon-512.png', '/icon-mask.png'], (req, res, next) => {
  pool.query('SELECT data, mime FROM brand_files WHERE key=$1', [req.path.slice(1, -4)]).then(r => {
    if (!r.rowCount) return next();
    res.setHeader('Content-Type', r.rows[0].mime);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(r.rows[0].data);
  }).catch(next);
});
app.get('/vendor/zxing.js', (req, res) => res.set('Cache-Control', 'public, max-age=604800').type('js').sendFile(path.join(__dirname, 'node_modules/@zxing/library/umd/index.min.js')));
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  setHeaders: (res, file) => {
    res.setHeader('Cache-Control', /\.(png|svg|ico)$/.test(file) ? 'public, max-age=3600' : 'no-cache');
  }
}));

// Clients stay signed in for a year, renewed on every visit. Owner and staff: 7 days, because they see everyone's details.
const DAY = 24 * 60 * 60 * 1000;
function sessionMs(role) { return role === 'client' ? 365 * DAY : 7 * DAY; }
function signToken(payload, ms) {
  const body = Buffer.from(JSON.stringify({ ...payload, iat: Date.now(), exp: Date.now() + ms })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return body + '.' + sig;
}
function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(parts[0]).digest();
  let supplied;
  try { supplied = Buffer.from(parts[1], 'base64url'); } catch { return null; }
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch { return null; }
}
function setAuthCookie(res, user) {
  const ms = sessionMs(user.role);
  res.cookie('pinnacle_session', signToken({ id: user.id }, ms), {
    httpOnly: true, secure: isProd, sameSite: 'strict',
    maxAge: ms, path: '/'
  });
}
function clearAuthCookie(res) {
  res.clearCookie('pinnacle_session', { httpOnly: true, secure: isProd, sameSite: 'strict', path: '/' });
}
function getCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const p of header.split(';')) {
    const i = p.indexOf('=');
    if (i > -1 && p.slice(0, i).trim() === name) return decodeURIComponent(p.slice(i + 1).trim());
  }
  return '';
}
// Always read the account from the database, so a removed admin or a changed password takes effect immediately
const perms = require('./permissions');
const { allowed, blocked } = perms;
const PERMS = "(SELECT value FROM salon_settings WHERE key='permissions') AS perms";
async function currentUser(req) {
  const t = verifyToken(getCookie(req, 'pinnacle_session'));
  if (!t || !t.id) return null;
  const r = await pool.query(`SELECT id,email,phone,full_name,role,avatar_url,password_changed_at,staff_categories,staff_services,${PERMS} FROM users WHERE id=$1`, [t.id]);
  if (!r.rowCount) return null;
  const u = r.rows[0];
  const issued = t.iat || t.exp - 8 * 60 * 60 * 1000;
  if (u.password_changed_at && issued < new Date(u.password_changed_at).getTime()) return null;
  return { id: u.id, email: u.email, phone: u.phone, role: u.role, fullName: u.full_name, avatarUrl: u.avatar_url, serves: serves(u), can: perms.listFor(perms.parse(u.perms), u), no: perms.offFor(perms.parse(u.perms), u) };
}
function requireAuth(req, res, next) {
  currentUser(req).then(user => {
    if (!user) return res.status(401).json({ error: 'Please sign in.' });
    req.user = user;
    next();
  }).catch(next);
}
// Opens a route for the owner, and for others who have one of these permissions
const need = (...keys) => (req, res, next) => requireAuth(req, res, () => allowed(req.user, ...keys) ? next() : res.status(403).json(perms.NO));
// Closes a route only for people whose switch is off
const unless = key => (req, res, next) => requireAuth(req, res, () => blocked(req.user, key) ? res.status(403).json(perms.NO) : next());
const hidePhone = v => { const s = String(v || ''); return s ? s.slice(0, 4) + '***' + s.slice(-2) : ''; };
function optionalAuth(req, res, next) {
  currentUser(req).then(user => { if (user) req.user = user; next(); }).catch(next);
}
function requireAdmin(req, res, next) {
  currentUser(req).then(user => {
    if (!user || user.role !== 'admin') return res.status(401).json({ error: 'Please sign in as the salon owner.' });
    req.admin = user;
    req.user = user;
    next();
  }).catch(next);
}
// The desk = the owner and the receptionist: bookings, walk-ins and the queue
const isDesk = u => u.role === 'admin' || u.role === 'reception';
function requireDesk(req, res, next) {
  currentUser(req).then(user => {
    if (!user || !isDesk(user)) return res.status(401).json({ error: 'Please sign in as the owner or receptionist.' });
    req.user = user;
    next();
  }).catch(next);
}
// Today's date and the minutes since midnight, in the salon's own time zone
function salonNow() {
  const x = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: salon.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(p => [p.type, p.value]));
  return { today: `${x.year}-${x.month}-${x.day}`, mins: Number(x.hour) * 60 + Number(x.minute) };
}
const toMins = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const toTime = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
async function hoursSettings(q) {
  const r = await q.query("SELECT key,value FROM salon_settings WHERE key IN ('opening_time','closing_time','slot_interval','closed_days','clients_at_once','book_any_time','whatsapp')");
  const s = Object.fromEntries(r.rows.map(x => [x.key, x.value]));
  const off = await q.query('SELECT day, note FROM closed_dates WHERE day >= $1::date', [salonNow().today]);
  return {
    dates: new Map(off.rows.map(x => [x.day, x.note])),
    open: toMins(s.opening_time || '09:00'), close: toMins(s.closing_time || '18:00'), step: Math.max(5, Number(s.slot_interval) || 30),
    closed: (s.closed_days || '').split(',').filter(Boolean).map(Number), limit: Math.max(0, Number(s.clients_at_once) || 0), anyTime: s.book_any_time !== '0', whatsapp: s.whatsapp || ''
  };
}
// The one place that decides which times a client can choose. Both the page and the booking itself use it.
// slots = inside opening hours, extra = any other hour of the day or a closed day (only when the owner allows it)
function freeTimes(date, minutes, h, booked, now) {
  if (date < now.today) return { closed: false, slots: [], extra: [] };
  const closed = h.dates.has(date) || h.closed.includes(new Date(`${date}T12:00:00Z`).getUTCDay());
  if (closed && !h.anyTime) return { closed, slots: [], extra: [] };
  const last = Math.max(h.open, h.close - minutes); // work longer than the whole day can still start at opening
  const slots = [], extra = [];
  for (let t = h.anyTime ? h.open % h.step : h.open; t <= (h.anyTime ? 1439 : last); t += h.step) {
    if (date === now.today && t <= now.mins) continue;
    if (h.limit) {
      const near = booked.map(b => { const a = toMins(b.time); return [a, a + Number(b.duration)]; }).filter(([a, z]) => t < z && a < t + minutes);
      // the busiest moment of the visit is always when somebody arrives
      if ([t, ...near.map(x => x[0]).filter(a => a > t)].some(m => near.filter(([a, z]) => a <= m && m < z).length >= h.limit)) continue;
    }
    (!closed && t >= h.open && t <= last ? slots : extra).push(toTime(t));
  }
  return h.dates.get(date) ? { closed, slots, extra, note: h.dates.get(date) } : { closed, slots, extra };
}

// ---- Workers ----
// "At work" lasts until they tap "I have left", or 16 hours if they forget
const ON_DUTY = "COALESCE(duty_since > NOW() - INTERVAL '16 hours', FALSE)";
// Who can serve clients: a worker, or an owner who chose services for themselves. Never the receptionist.
const serves = u => u.role === 'staff' || (u.role === 'admin' && !!(u.staff_categories || u.staff_services));
const SERVES = "(role='staff' OR (role='admin' AND (staff_categories <> '' OR staff_services <> '')))";
const listOf = v => String(v || '').split(',').map(x => x.trim()).filter(Boolean);
async function workersFor(q, svc) {
  const r = await q.query(`SELECT id, full_name, avatar_url, staff_categories, staff_services, ${ON_DUTY} AS on_duty FROM users WHERE ${SERVES} ORDER BY full_name`);
  return r.rows.filter(u => listOf(u.staff_categories).includes(svc.category) || listOf(u.staff_services).includes(svc.id))
    .map(u => ({ id: u.id, name: u.full_name || 'Worker', avatarUrl: u.avatar_url || '', onDuty: u.on_duty }));
}
// The minutes when each worker already has a client, day by day. While a worker is serving somebody, the span runs until the end of that work.
async function busySpans(q, { except = '', wholeDay = false } = {}) {
  const now = salonNow();
  const r = await q.query(`SELECT worker_id AS worker, customer_name AS client, appointment_date AS date, appointment_time::text AS time, duration, queue_state AS state, served_at
    FROM bookings WHERE worker_id IS NOT NULL AND id <> $2 AND work_done_at IS NULL AND ((status IN ('Requested','Confirmed') AND appointment_date BETWEEN $1::date AND $1::date + 60)
      OR (status='Confirmed' AND (queue_state='serving' OR (queue_state='waiting' AND arrived_at > NOW() - INTERVAL '16 hours'))))`, [now.today, except]);
  return r.rows.map(b => {
    const d = Number(b.duration), at = toMins(b.time), one = { worker: b.worker, client: b.client, date: b.date, from: at, to: at + d };
    if (b.state === 'serving') return { ...one, date: now.today, serving: true, from: 0, to: wholeDay ? 1440 : Math.max(now.mins + 5, now.mins - Math.floor((Date.now() - new Date(b.served_at)) / 60000) + d) };
    if (b.state === 'waiting') return { ...one, date: now.today, from: Math.min(at, now.mins), to: now.mins + d };
    return one;
  });
}
const clashIn = (spans, worker, date, from, minutes) => spans.find(b => b.worker === worker && b.date === date && b.from < from + minutes && from < b.to);
const clashText = (name, c) => c.serving ? `${name} is with a client now. Please choose another worker or Anyone.` : `${name} already has a client at that time. Please choose another worker, another time or Anyone.`;
async function workerName(q, id) {
  if (!id) return '';
  const r = await q.query('SELECT full_name FROM users WHERE id=$1', [id]);
  return r.rows[0]?.full_name || '';
}
// "today at 10:00", "tomorrow at 10:00" or "Fri, 25 Dec 2026 at 10:00"
function whenText(date, time) {
  const d = String(date).slice(0, 10), today = salonNow().today, x = new Date(today + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() + 1);
  return `${d === today ? 'today' : d === x.toISOString().slice(0, 10) ? 'tomorrow' : niceDate(d)} at ${String(time).slice(0, 5)}`;
}

// ---- Alerts on phones and computers, also when the app is closed ----
let pushKeys = { publicKey: '', privateKey: '' };
async function appSecret(key, make) {
  const have = async () => { const r = await pool.query('SELECT value FROM app_secrets WHERE key=$1', [key]); return r.rowCount ? decryptCode(r.rows[0].value) : ''; };
  const old = await have();
  if (old) return old;
  await pool.query('INSERT INTO app_secrets(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', [key, encryptCode(make())]);
  return have();
}
const saveSecret = (key, value) => pool.query('INSERT INTO app_secrets(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value', [key, encryptCode(value)]);
async function setupPush() {
  pushKeys = JSON.parse(await appSecret('push_keys', () => JSON.stringify(webpush.generateVAPIDKeys())));
  webpush.setVapidDetails('mailto:' + (process.env.ADMIN_EMAIL || 'owner@example.com'), pushKeys.publicKey, pushKeys.privateKey);
}
// The secret in the poster at the door, so only people who are there can join the queue
const doorCode = () => appSecret('door_code', () => crypto.randomBytes(9).toString('base64url'));
// Only the real alert services of the browsers, never any other address
function pushHostOk(url) {
  try {
    const u = new URL(url), h = u.hostname;
    if (!isProd && process.env.PUSH_TEST_HOST && u.host === process.env.PUSH_TEST_HOST) return true;
    return u.protocol === 'https:' && !u.port && (h === 'fcm.googleapis.com' || h === 'android.googleapis.com' || /\.(push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/.test(h));
  } catch { return false; }
}
async function deskIds(except, key = 'queue') {
  const r = await pool.query(`SELECT id, role, ${PERMS} FROM users WHERE role IN ('admin','reception')`);
  return r.rows.filter(u => allowed({ role: u.role, can: perms.listFor(perms.parse(u.perms), u) }, key)).map(x => x.id).filter(id => id !== except);
}
// Never waits and never breaks the action that caused it
function push(ids, note) {
  ids = [...new Set((ids || []).filter(Boolean))];
  if (!ids.length) return Promise.resolve(0);
  return (async () => {
    const [subs, name] = await Promise.all([pool.query('SELECT * FROM push_subs WHERE user_id = ANY($1)', [ids]), pool.query("SELECT value FROM salon_settings WHERE key='salon_name'")]);
    // The number on the app icon, for a few people at a time
    const counts = {}, who = [...new Set(subs.rows.map(x => x.user_id))];
    if (who.length <= 30) for (const id of who) counts[id] = (await countsFor(id)).total;
    const payload = id => JSON.stringify({ ...note, count: counts[id], from: name.rows[0]?.value || salon.name });
    let sent = 0;
    for (let i = 0; i < subs.rows.length; i += 20) {
      await Promise.all(subs.rows.slice(i, i + 20).map(s => webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload(s.user_id), { TTL: 12 * 3600, urgency: 'high', timeout: 10000 })
        .then(() => { sent++; }, e => {
          if ([403, 404, 410].includes(e.statusCode)) return pool.query('DELETE FROM push_subs WHERE endpoint=$1', [s.endpoint]);
          console.warn('Alert not sent:', e.statusCode || e.message);
        })));
    }
    return sent;
  })().catch(e => { console.warn('Alerts:', e.message); return 0; });
}
// Everything that waits for one person: messages, and by role the new bookings or payments
async function countsFor(id) {
  const u = (await pool.query('SELECT id, role, staff_categories, staff_services, ' + PERMS + ' FROM users WHERE id=$1', [id])).rows[0];
  if (!u) return { total: 0 };
  u.can = perms.listFor(perms.parse(u.perms), u);
  const one = async (sql, v = []) => (await pool.query(sql, v)).rows[0].n;
  const c = { role: u.role, serves: serves(u), can: u.can, no: perms.offFor(perms.parse(u.perms), u), count: await one('SELECT COUNT(*)::int AS n FROM messages WHERE to_user_id=$1 AND read=FALSE', [id]), orders: 0, pending: 0, topay: 0 };
  if (serves(u)) c.orders = await one(`SELECT COUNT(*)::int AS n FROM bookings b LEFT JOIN services s ON s.id=b.service_id WHERE ${NEW_ORDER}${allowed(u, 'take') ? '' : ' AND b.worker_id=$1'}${allowed(u, 'coming') ? '' : " AND (b.appointment_date <= $2::date OR b.queue_state='waiting')"}`, [id, salonNow().today, listOf(u.staff_categories), listOf(u.staff_services)]);
  if (isDesk(u)) {
    if (allowed(u, 'confirm')) c.pending = await one("SELECT COUNT(*)::int AS n FROM bookings WHERE status='Requested'");
    if (allowed(u, 'pay')) c.topay = await books.waitingCount();
  }
  c.total = c.count + c.orders + c.pending + c.topay;
  return c;
}
// Confirmed work this worker can take or already has, that they have not looked at. $1 user, $2 today, $3 groups, $4 services
const NEW_ORDER = `b.status='Confirmed' AND COALESCE(b.queue_state,'') NOT IN ('serving','done')
  AND (b.appointment_date BETWEEN $2::date AND $2::date + 14 OR (b.queue_state='waiting' AND b.arrived_at > NOW() - INTERVAL '16 hours'))
  AND (b.worker_id=$1 OR (b.worker_id IS NULL AND (s.category = ANY($3) OR b.service_id = ANY($4))))
  AND NOT EXISTS (SELECT 1 FROM order_views v WHERE v.booking_id=b.id AND v.user_id=$1)`;
// Tells the right workers about confirmed work: the one it is for, or everybody who can do it
async function announce(b, { title = 'New booking', fresh = true, except = null } = {}) {
  if (b.status !== 'Confirmed') return;
  if (fresh) await pool.query('DELETE FROM order_views WHERE booking_id=$1', [b.id]);
  const body = `${b.customer_name}: ${b.service_name}, ${b.walk_in ? 'waiting now' : whenText(b.appointment_date, b.appointment_time)}`, note = { body, tab: 'orders', tag: 'order-' + b.id, loud: true };
  if (b.worker_id) return push([b.worker_id].filter(x => x !== except), { ...note, title: b.worker_asked ? `${b.customer_name} asked for you` : 'New work for you' });
  const svc = (await pool.query('SELECT id, category FROM services WHERE id=$1', [b.service_id])).rows[0];
  if (!svc) return;
  // Workers who may not take clients themselves are told only when the desk gives them one
  const may = new Set((await pool.query(`SELECT id, role, ${PERMS} FROM users WHERE ${SERVES}`)).rows.filter(u => allowed({ role: u.role, can: perms.listFor(perms.parse(u.perms), u) }, 'take')).map(u => u.id));
  const all = (await workersFor(pool, svc)).filter(w => may.has(w.id)), here = all.filter(w => w.onDuty);
  // For work today only those at work are called. If nobody is, everybody hears it.
  const today = String(b.appointment_date).slice(0, 10) <= salonNow().today;
  push((today && here.length ? here : all).map(w => w.id).filter(x => x !== except), { ...note, title });
}

// A message in the client's chat, from the salon, plus an alert
async function tellClient(b, title, text, tab = 'mybookings', action = '') {
  if (!b.user_id) return false;
  const owner = await pool.query("SELECT id FROM users WHERE role='admin' ORDER BY created_at LIMIT 1");
  if (!owner.rowCount || owner.rows[0].id === b.user_id) return false;
  await pool.query("INSERT INTO messages(id,booking_id,from_user_id,to_user_id,sender_role,body,action) VALUES($1,$2,$3,$4,'admin',$5,$6)", [makeId('MSG'), b.id, owner.rows[0].id, b.user_id, text, action]);
  push([b.user_id], { title, body: text, tab });
  return true;
}
function niceDate(d) {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${String(d).slice(0, 10)}T00:00:00Z`));
}
function localStamp(d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: salon.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(d)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
// 07XXXXXXXX / 01XXXXXXXX -> 2547XXXXXXXX / 2541XXXXXXXX
function waNumber(phone) {
  const n = String(phone || '').replace(/\D/g, '');
  return /^0[17]\d{8}$/.test(n) ? '254' + n.slice(1) : n;
}
// One form for every way of typing the same number, so 0712..., +254712... and 712... are one account
function normPhone(phone) {
  let n = String(phone || '').replace(/\D/g, '').replace(/^00/, '');
  if (/^2540[17]\d{8}$/.test(n)) n = '254' + n.slice(4);
  if (/^0[17]\d{8}$/.test(n)) n = '254' + n.slice(1);
  if (/^[17]\d{8}$/.test(n)) n = '254' + n;
  return /^[1-9]\d{8,14}$/.test(n) ? n : null;
}
async function findUser(login) {
  const v = cleanText(login, 200).toLowerCase();
  if (!v) return null;
  const r = v.includes('@')
    ? await pool.query('SELECT * FROM users WHERE email=$1', [v])
    : await pool.query('SELECT * FROM users WHERE phone_norm=$1', [normPhone(v)]);
  return r.rows[0] || null;
}
// Recovery codes are stored encrypted, so the person can see their own again but the database alone does not reveal them
const CODE_KEY = crypto.createHash('sha256').update('recovery:' + SESSION_SECRET).digest();
function makeRecoveryCode() {
  let c = '';
  for (let i = 0; i < 10; i++) c += RESET_CHARS[crypto.randomInt(RESET_CHARS.length)];
  return c.slice(0, 5) + '-' + c.slice(5);
}
function encryptCode(code) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', CODE_KEY, iv);
  const body = Buffer.concat([c.update(code, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function decryptCode(enc) {
  try {
    const b = Buffer.from(enc, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', CODE_KEY, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return ''; }
}
function sameCode(stored, typed) {
  const x = Buffer.from(String(stored || '').replace(/[^A-Z0-9]/g, ''));
  const y = Buffer.from(typed);
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}
async function ensureRecoveryCode(id) {
  const r = await pool.query('SELECT recovery_enc FROM users WHERE id=$1', [id]);
  const have = decryptCode(r.rows[0]?.recovery_enc);
  if (have) return have;
  const code = makeRecoveryCode();
  await pool.query('UPDATE users SET recovery_enc=$1 WHERE id=$2', [encryptCode(code), id]);
  return code;
}
const RESET_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function makeResetCode() {
  let c = '';
  for (let i = 0; i < 8; i++) c += RESET_CHARS[crypto.randomInt(RESET_CHARS.length)];
  return c;
}
function hashResetCode(code) {
  return crypto.createHash('sha256').update(String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');
}
function cleanText(v, max = 200) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}
function validEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 200;
}
function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function validTime(s) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}
function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}
function makeId(prefix = 'U') {
  return prefix + '-' + crypto.randomBytes(5).toString('hex').toUpperCase();
}
const defaultServices = [
  ['hair', 'Hair styling', 'Wash, blow-dry & style', 'Wash, blow-dry and a polished everyday finish.', 1500, 60, '✂', true],
  ['silk-press', 'Hair styling', 'Silk press', 'A smooth, sleek finish for natural hair.', 2500, 120, '✂', true],
  ['wash-set', 'Hair styling', 'Shampoo & set', 'Cleansing, setting and a salon-finished look.', 1200, 60, '✧', true],
  ['roller-set', 'Hair styling', 'Roller setting', 'Classic rollers for volume and bounce.', 1200, 60, '✧', true],
  ['haircut-trim', 'Hair styling', 'Haircut or trim', 'Shape and refresh your hairstyle.', 800, 30, '✂', true],
  ['blow-dry', 'Hair styling', 'Blow-dry', 'Professional blow-dry finish.', 1000, 40, '✧', true],
  ['updo', 'Hair styling', 'Evening updo', 'An elegant style for special occasions.', 2500, 75, '✦', true],
  ['bridal-hair', 'Hair styling', 'Bridal hairstyling', 'Wedding-day styling consultation and finish.', 5000, 120, '✦', true],
  ['hair-colour', 'Hair colouring', 'Full hair colour', 'All-over colour service; consultation may be needed.', 3500, 120, '🎨', true],
  ['highlights', 'Hair colouring', 'Highlights', 'Dimension and brightness with highlights.', 4500, 150, '🎨', true],
  ['balayage', 'Hair colouring', 'Balayage', 'Hand-painted colour for a dimensional look.', 6500, 180, '🎨', true],
  ['root-touchup', 'Hair colouring', 'Root touch-up', 'Refresh regrowth with matching colour.', 2500, 75, '🎨', true],
  ['relaxer', 'Hair treatments', 'Relaxer application', 'Chemical straightening service after consultation.', 2500, 90, '❀', true],
  ['relaxer-touchup', 'Hair treatments', 'Relaxer touch-up', 'Retouch new growth after consultation.', 1800, 75, '❀', true],
  ['deep-condition', 'Hair treatments', 'Deep conditioning', 'Moisture-focused conditioning treatment.', 1200, 40, '❀', true],
  ['protein-treatment', 'Hair treatments', 'Protein treatment', 'Strength-focused treatment selected for hair needs.', 1800, 45, '❀', true],
  ['steam-treatment', 'Hair treatments', 'Hair steaming treatment', 'Steam-assisted conditioning treatment.', 1500, 45, '❀', true],
  ['scalp-treatment', 'Hair treatments', 'Scalp care treatment', 'Targeted scalp care and cleansing.', 1500, 45, '❀', true],
  ['keratin-treatment', 'Hair treatments', 'Smoothing treatment', 'Smoothing service; suitability consultation required.', 6500, 180, '❀', true],
  ['hair-reconstruction', 'Hair treatments', 'Hair reconstruction', 'Intensive conditioning and strengthening ritual.', 2500, 60, '❀', true],
  ['braids', 'Braids & twists', 'Box braids', 'Classic protective box braids.', 3500, 240, '❋', true],
  ['knotless-braids', 'Braids & twists', 'Knotless braids', 'Lightweight knotless protective braids.', 5000, 300, '❋', true],
  ['small-knotless', 'Braids & twists', 'Small knotless braids', 'Fine-part knotless braids; duration varies by length.', 7500, 360, '❋', true],
  ['cornrows', 'Braids & twists', 'Cornrows', 'Classic cornrow styling.', 1500, 90, '❋', true],
  ['feed-in', 'Braids & twists', 'Feed-in braids', 'Neat feed-in braiding style.', 2500, 150, '❋', true],
  ['ghana-weaving', 'Braids & twists', 'Ghana weaving', 'Traditional Ghana weaving style.', 2000, 120, '❋', true],
  ['fulani-braids', 'Braids & twists', 'Fulani braids', 'Decorative Fulani-inspired braid style.', 4500, 240, '❋', true],
  ['passion-twists', 'Braids & twists', 'Passion twists', 'Textured twist protective style.', 4500, 240, '❋', true],
  ['senegalese-twists', 'Braids & twists', 'Senegalese twists', 'Smooth two-strand twist extensions.', 4500, 240, '❋', true],
  ['faux-locs', 'Braids & twists', 'Faux locs', 'Protective faux loc installation.', 5000, 300, '❋', true],
  ['crochet-braids', 'Braids & twists', 'Crochet braids', 'Crochet protective style installation.', 2500, 120, '❋', true],
  ['braid-removal', 'Braids & twists', 'Braid or extension removal', 'Careful removal of braids or extensions.', 1000, 60, '❋', true],
  ['natural-wash', 'Natural hair', 'Natural hair wash & condition', 'Cleansing and conditioning for natural hair.', 1000, 45, '❀', true],
  ['twist-out', 'Natural hair', 'Twist-out styling', 'Defined natural curl styling.', 1500, 60, '❀', true],
  ['loc-retwist', 'Locs', 'Loc retwist', 'Maintenance and neat retwisting of locs.', 2000, 120, '❋', true],
  ['loc-style', 'Locs', 'Loc styling', 'Style and finish existing locs.', 1000, 45, '❋', true],
  ['loc-repair', 'Locs', 'Loc repair consultation', 'Assessment and maintenance for damaged locs.', 1500, 60, '❋', true],
  ['wig-install', 'Wigs & extensions', 'Wig installation', 'Secure wig installation and styling.', 2500, 90, '✦', true],
  ['wig-customize', 'Wigs & extensions', 'Wig customization', 'Customise hairline and fit where appropriate.', 2000, 60, '✦', true],
  ['wig-wash', 'Wigs & extensions', 'Wig wash & style', 'Clean, condition and style a wig.', 1500, 60, '✦', true],
  ['wig-revamp', 'Wigs & extensions', 'Wig revamp', 'Refresh an existing wig; assessment first.', 2500, 90, '✦', true],
  ['extensions-install', 'Wigs & extensions', 'Hair extensions installation', 'Extension installation based on method and length.', 3500, 150, '✦', true],
  ['manicure', 'Nails', 'Classic manicure', 'Nail shaping, cuticle care and polish.', 800, 40, '✧', true],
  ['luxury-manicure', 'Nails', 'Luxury spa manicure', 'Extended hand care and nourishing finish.', 1500, 60, '✧', true],
  ['gel-manicure', 'Nails', 'Gel manicure', 'Long-wear gel colour and finish.', 1500, 60, '✧', true],
  ['acrylic-fullset', 'Nails', 'Acrylic full set', 'Acrylic nail extensions with basic finish.', 2500, 100, '✧', true],
  ['builder-gel', 'Nails', 'Builder gel overlay', 'Structured gel overlay on natural nails.', 2200, 75, '✧', true],
  ['gel-extensions', 'Nails', 'Gel extensions', 'Extensions with gel system.', 3000, 120, '✧', true],
  ['french-tips', 'Nails', 'French tips', 'Classic French nail finish.', 1800, 70, '✧', true],
  ['nail-art', 'Nails', 'Custom nail art', 'Decorative nail art; complexity affects price.', 500, 30, '✧', true],
  ['nail-repair', 'Nails', 'Nail repair', 'Repair of one or more damaged nails.', 300, 20, '✧', true],
  ['nail-removal', 'Nails', 'Artificial nail removal', 'Safe removal of enhancements.', 700, 35, '✧', true],
  ['pedicure', 'Pedicure & foot care', 'Classic pedicure', 'Foot soak, nail care and polish.', 1200, 50, '✧', true],
  ['spa-pedicure', 'Pedicure & foot care', 'Luxury spa pedicure', 'Extended exfoliation and foot-care ritual.', 2000, 75, '✧', true],
  ['gel-pedicure', 'Pedicure & foot care', 'Gel pedicure', 'Pedicure with long-wear gel polish.', 1800, 60, '✧', true],
  ['foot-scrub', 'Pedicure & foot care', 'Foot scrub & soak', 'Refreshing exfoliation and soak.', 800, 30, '✧', true],
  ['facial', 'Facials & skincare', 'Classic facial', 'Cleansing, exfoliation, mask and moisturising.', 2000, 50, '☼', true],
  ['deep-cleanse', 'Facials & skincare', 'Deep-cleansing facial', 'A thorough cleansing facial tailored to skin.', 2500, 60, '☼', true],
  ['hydrating-facial', 'Facials & skincare', 'Hydrating facial', 'Moisture-focused facial ritual.', 2500, 60, '☼', true],
  ['brightening-facial', 'Facials & skincare', 'Brightening facial', 'Glow-focused facial; results vary by skin.', 2800, 60, '☼', true],
  ['acne-facial', 'Facials & skincare', 'Blemish-care facial', 'Gentle facial for blemish-prone skin.', 2800, 60, '☼', true],
  ['sensitive-facial', 'Facials & skincare', 'Sensitive-skin facial', 'Gentle products selected after consultation.', 2500, 50, '☼', true],
  ['face-mask', 'Facials & skincare', 'Express face mask', 'Quick mask and moisturising treatment.', 800, 25, '☼', true],
  ['skin-consult', 'Facials & skincare', 'Skincare consultation', 'Discuss skin goals and suitable salon treatments.', 500, 20, '☼', true],
  ['makeup-natural', 'Makeup', 'Natural makeup', 'Everyday natural makeup look.', 2000, 45, '◉', true],
  ['makeup-glam', 'Makeup', 'Glam makeup', 'Full glam look for events.', 3500, 75, '◉', true],
  ['makeup-bridal', 'Makeup', 'Bridal makeup', 'Wedding-day makeup with trial option.', 6000, 90, '◉', true],
  ['makeup-lesson', 'Makeup', 'Makeup lesson', 'One-to-one makeup guidance.', 3000, 90, '◉', true],
  ['brow-shape', 'Brows & lashes', 'Eyebrow shaping', 'Shape brows to suit your features.', 500, 20, '✦', true],
  ['brow-thread', 'Brows & lashes', 'Eyebrow threading', 'Threading for neat brow definition.', 400, 15, '✦', true],
  ['brow-tint', 'Brows & lashes', 'Brow tint', 'Tint brows for a fuller-looking finish.', 800, 25, '✦', true],
  ['brow-lamination', 'Brows & lashes', 'Brow lamination', 'Set and shape brow hairs.', 1800, 45, '✦', true],
  ['classic-lashes', 'Brows & lashes', 'Classic lash extensions', 'Natural-looking individual lash extensions.', 2500, 90, '✦', true],
  ['hybrid-lashes', 'Brows & lashes', 'Hybrid lash extensions', 'Blend of classic and volume lashes.', 3500, 105, '✦', true],
  ['volume-lashes', 'Brows & lashes', 'Volume lash extensions', 'Fuller volume lash set.', 4500, 120, '✦', true],
  ['lash-refill', 'Brows & lashes', 'Lash refill', 'Maintenance refill for existing extensions.', 1800, 60, '✦', true],
  ['lash-lift', 'Brows & lashes', 'Lash lift', 'Lift and curl natural lashes.', 2000, 45, '✦', true],
  ['lash-tint', 'Brows & lashes', 'Lash tint', 'Tint natural lashes.', 700, 20, '✦', true],
  ['upperlip-wax', 'Waxing & body care', 'Upper-lip waxing', 'Quick upper-lip hair removal.', 300, 10, '❀', true],
  ['chin-wax', 'Waxing & body care', 'Chin waxing', 'Targeted facial waxing.', 300, 10, '❀', true],
  ['underarm-wax', 'Waxing & body care', 'Underarm waxing', 'Underarm hair removal.', 700, 20, '❀', true],
  ['half-leg-wax', 'Waxing & body care', 'Half-leg waxing', 'Hair removal for lower or upper legs.', 1200, 30, '❀', true],
  ['full-leg-wax', 'Waxing & body care', 'Full-leg waxing', 'Hair removal for both full legs.', 2200, 45, '❀', true],
  ['arm-wax', 'Waxing & body care', 'Arm waxing', 'Hair removal for arms.', 1200, 30, '❀', true],
  ['bikini-wax', 'Waxing & body care', 'Bikini waxing', 'Bikini-line hair removal.', 1500, 25, '❀', true],
  ['body-scrub', 'Spa & body', 'Body scrub', 'Body exfoliation and moisturising.', 2500, 60, '☼', true],
  ['relax-massage', 'Spa & body', 'Relaxation massage', 'Relaxation-focused massage by qualified staff.', 3000, 60, '☼', true],
  ['back-massage', 'Spa & body', 'Back massage', 'Focused back and shoulder massage.', 1800, 30, '☼', true],
  ['bridal-package', 'Packages & occasions', 'Bridal beauty package', 'Consultation-based hair and makeup package.', 15000, 240, '✦', true],
  ['graduation-package', 'Packages & occasions', 'Graduation glam package', 'Makeup and hairstyling for graduation.', 6000, 150, '✦', true],
  ['birthday-package', 'Packages & occasions', 'Birthday glam package', 'Special-occasion hair and makeup package.', 6500, 150, '✦', true],
  ['consultation', 'Consultations', 'Beauty consultation', 'Discuss services, style options and estimates.', 0, 20, '✧', true],
  ['mens-haircut', "Men's grooming", "Men's haircut", 'Classic haircut and finish.', 800, 30, '✂', true],
  ['mens-fade', "Men's grooming", 'Fade haircut', 'Precision fade and finish.', 1000, 40, '✂', true],
  ['beard-trim', "Men's grooming", 'Beard trim & shaping', 'Beard grooming and outline.', 500, 20, '✂', true],
  ['mens-facial', "Men's grooming", "Men's facial", 'Cleansing and moisturising facial.', 1800, 45, '☼', true],
  ['kids-style', "Children's services", "Children's hairstyling", 'Age-appropriate styling; parent/guardian present.', 800, 45, '✂', true]
];

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'client' CHECK(role IN ('client','admin')),
      reset_token TEXT,
      reset_expires TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS users_email_idx ON users(email)`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS services (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL DEFAULT 'Other',
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL CHECK(price >= 0),
      duration INTEGER NOT NULL CHECK(duration BETWEEN 5 AND 600),
      icon TEXT NOT NULL DEFAULT '✧',
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS services_active_category_idx ON services(active, category)`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      service_id TEXT NOT NULL REFERENCES services(id) ON UPDATE CASCADE,
      service_name TEXT NOT NULL,
      price INTEGER NOT NULL,
      duration INTEGER NOT NULL,
      appointment_date DATE NOT NULL,
      appointment_time TIME NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Requested' CHECK(status IN ('Requested','Confirmed','Completed','Cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  // Migrate older databases that lack user_id
  await pool.query(`ALTER TABLE bookings ADD COLUMN IF NOT EXISTS user_id TEXT REFERENCES users(id) ON DELETE SET NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS bookings_date_idx ON bookings(appointment_date, appointment_time)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS bookings_status_date_idx ON bookings(status, appointment_date)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS bookings_user_idx ON bookings(user_id)`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      booking_id TEXT REFERENCES bookings(id) ON DELETE SET NULL,
      from_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      to_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      sender_role TEXT NOT NULL CHECK(sender_role IN ('client','admin','staff')),
      body TEXT NOT NULL,
      read BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS messages_to_user_idx ON messages(to_user_id, read)`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS gallery (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      caption TEXT NOT NULL DEFAULT '',
      image_url TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'image',
      sort_order INTEGER NOT NULL DEFAULT 0,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`ALTER TABLE gallery ADD COLUMN IF NOT EXISTS media_type TEXT NOT NULL DEFAULT 'image'`);
  await pool.query(`ALTER TABLE gallery ADD COLUMN IF NOT EXISTS media_data BYTEA`);
  // Remove broken disk uploads that no longer exist after Render restarts
  await pool.query(`DELETE FROM gallery WHERE image_url LIKE '/uploads/%' AND media_data IS NULL`);
  await pool.query(`ALTER TABLE gallery ADD COLUMN IF NOT EXISTS mime_type TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_data BYTEA`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_mime TEXT NOT NULL DEFAULT ''`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gallery_likes (
      gallery_id TEXT NOT NULL REFERENCES gallery(id) ON DELETE CASCADE,
      visitor_key TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (gallery_id, visitor_key)
    )`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gallery_comments (
      id TEXT PRIMARY KEY,
      gallery_id TEXT NOT NULL REFERENCES gallery(id) ON DELETE CASCADE,
      visitor_key TEXT NOT NULL DEFAULT '',
      author_name TEXT NOT NULL DEFAULT 'Guest',
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS gallery_comments_gid ON gallery_comments(gallery_id, created_at DESC)`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,
      booking_id TEXT REFERENCES bookings(id) ON DELETE SET NULL,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL DEFAULT '',
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment TEXT NOT NULL DEFAULT '',
      approved BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS reviews_approved_idx ON reviews(approved, created_at DESC)`);

  try {
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS reviews_one_per_booking ON reviews(booking_id) WHERE booking_id IS NOT NULL`);
  } catch (e) { console.warn('review index:', e.message); }
  await pool.query(`ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_sender_role_check`);
  await pool.query(`ALTER TABLE messages ADD CONSTRAINT messages_sender_role_check CHECK (sender_role IN ('client','admin','staff','reception'))`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ`);
  // Accounts by phone number (email optional) and recovery codes
  await pool.query(`ALTER TABLE users ALTER COLUMN email DROP NOT NULL`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_norm TEXT`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS recovery_enc TEXT`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS users_phone_norm_idx ON users(phone_norm)`);
  const noNorm = await pool.query(`SELECT id, phone FROM users WHERE phone_norm IS NULL AND phone <> '' ORDER BY created_at`);
  for (const u of noNorm.rows) {
    const n = normPhone(u.phone);
    if (n) await pool.query('UPDATE users SET phone_norm=$1 WHERE id=$2 AND NOT EXISTS (SELECT 1 FROM users WHERE phone_norm=$1)', [n, u.id]);
  }


  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_categories TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_services TEXT NOT NULL DEFAULT ''`);
  try {
    await pool.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check`);
  } catch (e) {}
  try {
    await pool.query(`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('client','admin','staff','reception'))`);
  } catch (e) { console.warn('role check:', e.message); }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS salon_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS brand_files (
      key TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      data BYTEA NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  // Offers and news
  await pool.query(`
    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('offer','news')),
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      service_id TEXT,
      offer_price INTEGER,
      starts_on DATE NOT NULL,
      ends_on DATE,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      image_data BYTEA,
      image_mime TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS post_views (
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (post_id, user_id)
    )`);
  await pool.query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS full_price INTEGER');
  await pool.query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS offer_id TEXT');
  await pool.query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS outside_hours BOOLEAN NOT NULL DEFAULT FALSE');
  // Workers, the queue and alerts
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS duty_since TIMESTAMPTZ');
  await pool.query(`ALTER TABLE bookings
    ADD COLUMN IF NOT EXISTS worker_id TEXT,
    ADD COLUMN IF NOT EXISTS worker_asked BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS walk_in BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS queue_state TEXT,
    ADD COLUMN IF NOT EXISTS queue_key DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS queue_told BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS served_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS finished_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS remind_day BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS remind_soon BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query('ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_status_check');
  await pool.query("ALTER TABLE bookings ADD CONSTRAINT bookings_status_check CHECK (status IN ('Requested','Confirmed','Completed','Cancelled','Missed'))");
  await pool.query('CREATE INDEX IF NOT EXISTS bookings_worker_idx ON bookings(worker_id, appointment_date)');
  await pool.query("CREATE TABLE IF NOT EXISTS closed_dates (day DATE PRIMARY KEY, note TEXT NOT NULL DEFAULT '')");
  await pool.query(`CREATE TABLE IF NOT EXISTS push_subs (
      endpoint TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
  await pool.query('CREATE INDEX IF NOT EXISTS push_subs_user_idx ON push_subs(user_id)');
  // Keys the app makes for itself, stored locked with SESSION_SECRET and never sent to a browser
  await pool.query('CREATE TABLE IF NOT EXISTS app_secrets (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  await books.setup();
  await pool.query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS work_done_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS nags INTEGER NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS taken_at TIMESTAMPTZ');
  await shop.setup();
  // Which worker has already looked at which booking. The number on their Bookings tab counts the others.
  await pool.query(`CREATE TABLE IF NOT EXISTS order_views (
      booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (booking_id, user_id)
    )`);
  await setupPush();
  await doorCode();
  await pool.query('CREATE INDEX IF NOT EXISTS messages_pair_idx ON messages(from_user_id, to_user_id, created_at DESC)');

  for (const s of defaultServices) {
    await pool.query(
      'INSERT INTO services(id,category,name,description,price,duration,icon,active) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING',
      s
    );
  }

  await care.setup(); // after the services, so each one gets its usual time to come back
  await backups.setup();

  const settings = [
    ['salon_name', salon.name],
    ['whatsapp', salon.whatsapp],
    ['opening_time', '09:00'],
    ['closing_time', '18:00'],
    ['slot_interval', '30'],
    ['clients_at_once', '0'], // 0 = no limit
    ['book_any_time', '1'], // clients may ask for any hour, open or closed
    ['closed_days', '0'],
    ['business_type', 'Beauty Salon'],
    ['tagline', 'Beauty, beautifully done.'],
    ['color_primary', '#391b31'],
    ['color_accent', '#b86e82'],
    ['color_cream', '#fffaf6'],
    ['logo_style', 'gradient'],
    ['theme_mode', 'light'],
    ['theme_client', 'emerald'],
    ['theme_dash', 'navy'],
    ['theme_special', 'plum']
  ];
  for (const [k, v] of settings) {
    await pool.query('INSERT INTO salon_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO NOTHING', [k, v]);
  }

  const adminEmail = (process.env.ADMIN_EMAIL || 'owner@example.com').toLowerCase();
  const adminPass = process.env.ADMIN_PASSWORD || 'local-owner-password-change-me';
  const existing = await pool.query('SELECT id FROM users WHERE role = $1 LIMIT 1', ['admin']);
  if (!existing.rowCount) {
    const hash = await bcrypt.hash(adminPass, 12);
    await pool.query(
      'INSERT INTO users(id,email,password_hash,full_name,role) VALUES($1,$2,$3,$4,$5) ON CONFLICT(email) DO NOTHING',
      [makeId('ADM'), adminEmail, hash, 'Salon Owner', 'admin']
    );
    console.log('Default admin user created:', adminEmail);
  }

  // Emergency owner reset: set OWNER_RESET_PASSWORD in Render, deploy, log in, then remove it.
  const ownerReset = process.env.OWNER_RESET_PASSWORD || '';
  if (ownerReset) {
    if (ownerReset.length < 12) {
      console.warn('OWNER_RESET_PASSWORD ignored: use at least 12 characters.');
    } else {
      const marker = crypto.createHmac('sha256', SESSION_SECRET).update(ownerReset).digest('hex');
      const seen = await pool.query("SELECT 1 FROM salon_settings WHERE key='owner_reset_marker' AND value=$1", [marker]);
      const owner = await pool.query("SELECT id,email FROM users WHERE role='admin' ORDER BY (email=$1) DESC, created_at LIMIT 1", [adminEmail]);
      if (!seen.rowCount && owner.rowCount) {
        const hash = await bcrypt.hash(ownerReset, 12);
        await pool.query('UPDATE users SET password_hash=$1, password_changed_at=$2, updated_at=NOW() WHERE id=$3', [hash, new Date(), owner.rows[0].id]);
        await pool.query("INSERT INTO salon_settings(key,value) VALUES('owner_reset_marker',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value, updated_at=NOW()", [marker]);
        console.log('Owner password was reset from OWNER_RESET_PASSWORD. Remove that variable now.');
      }
    }
  }
}

// Many phones share one internet address (mobile networks, salon Wi-Fi), so limits are per account as well as per address
const loginKey = req => {
  const v = cleanText(req.body?.login || req.body?.email, 200).toLowerCase();
  return req.ip + '|' + (v.includes('@') ? v : normPhone(v) || v);
};
const loginIpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 100, skipSuccessfulRequests: true, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts. Wait 15 minutes.' } });
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, keyGenerator: loginKey, skipSuccessfulRequests: true, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts. Wait 15 minutes.' } });
const bookingLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, keyGenerator: req => req.user.id, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many booking requests. Please wait a little.' } });
const forgotLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts. Wait 15 minutes.' } });
const signupLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 40, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many sign-up attempts. Try again later.' } });
// Money lives in its own file
const csvCell = v => {
  let t = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(t) && !/^[+-]?\d+$/.test(t)) t = "'" + t; // stop spreadsheets running typed-in formulas
  return `"${t.replace(/"/g, '""')}"`;
};
const payLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, keyGenerator: req => req.user.id, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many tries. Please wait a little.' } });
// The code printed on a receipt. It is made with the secret of this app, so nobody can make up a real one.
const receiptSeal = (no, id) => `${no}-${crypto.createHmac('sha256', SESSION_SECRET).update(`receipt:${no}:${id}`).digest('hex').slice(0, 12).toUpperCase()}`;
function qrOf(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text); qr.make();
  const n = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return { size: n, path };
}
const books = require('./money')(app, { need, unless, allowed, blocked, hidePhone, receiptSeal, qrOf, pool, requireAuth, requireDesk, requireAdmin, asyncRoute, cleanText, validDate, validTime, salonNow, makeId, push, deskIds, tellClient, waNumber, salon, csvCell, payLimiter });
const shop = require('./shop')(app, books.tools);
const care = require('./care')(app, { tools: books.tools, need, unless, allowed, blocked, asyncRoute, uploadMiddleware, normPhone, tellClient, workersFor, crypto, isDesk });
const copyUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 80 * 1024 * 1024 } }).single('file');
const backups = require('./backup')(app, {
  pool, requireAdmin, asyncRoute, cleanText, salonNow, makeId, appSecret, saveSecret, version: '7.1',
  uploadCopy: (req, res, next) => copyUpload(req, res, err => err ? res.status(400).json({ error: 'This file could not be read. A backup is smaller than 80 MB.' }) : next()),
  checkPassword: async (id, word) => { const u = await pool.query('SELECT password_hash FROM users WHERE id=$1', [id]); return !!u.rowCount && typeof word === 'string' && bcrypt.compare(word, u.rows[0].password_hash); },
  salonName: async () => (await pool.query("SELECT value FROM salon_settings WHERE key='salon_name'")).rows[0]?.value || salon.name,
  restored: async () => { await setupPush(); await doorCode(); }
});
perms.routes(app, { pool, requireAdmin, asyncRoute, cleanText });

app.get('/health', asyncRoute(async (req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true, service: 'Pinnacle BeautyParlour', database: 'connected', version: '7.1' });
}));

// A photo for each group of services, shown in its bubble
const groupPhotos = async () => Object.fromEntries((await pool.query("SELECT key, updated_at FROM brand_files WHERE key LIKE 'group:%'")).rows.map(x => [x.key.slice(6), `/api/group-photo?name=${encodeURIComponent(x.key.slice(6))}&v=${new Date(x.updated_at).getTime()}`]));
app.get('/api/group-photo', asyncRoute(async (req, res) => {
  const r = await pool.query('SELECT data, mime FROM brand_files WHERE key=$1', ['group:' + cleanText(req.query.name, 60).toLowerCase()]);
  if (!r.rowCount) return res.status(404).end();
  res.set({ 'Content-Type': r.rows[0].mime, 'Cache-Control': 'public, max-age=2592000', 'X-Content-Type-Options': 'nosniff' }).send(r.rows[0].data);
}));
app.post('/api/admin/group-photo', need('pictures'), uploadMiddleware, asyncRoute(async (req, res) => {
  const name = cleanText(req.body.name, 60), key = 'group:' + name.toLowerCase();
  if (!(await pool.query('SELECT 1 FROM services WHERE LOWER(category)=LOWER($1)', [name])).rowCount) return res.status(404).json({ error: 'This group was not found.' });
  if (!req.file) await pool.query('DELETE FROM brand_files WHERE key=$1', [key]);
  else {
    if (!/^image\/(jpeg|png|webp)$/.test(req.file.mimetype) || req.file.size > 1024 * 1024) return res.status(400).json({ error: 'Choose another photo.' });
    await pool.query('INSERT INTO brand_files(key,mime,data) VALUES($1,$2,$3) ON CONFLICT(key) DO UPDATE SET mime=EXCLUDED.mime, data=EXCLUDED.data, updated_at=NOW()', [key, req.file.mimetype, req.file.buffer]);
  }
  res.json({ ok: true, groupPhotos: await groupPhotos() });
}));

app.get('/api/config', asyncRoute(async (req, res) => {
  const r = await pool.query("SELECT key,value FROM salon_settings WHERE key IN ('salon_name','whatsapp','currency','timeZone','business_type','tagline','opening_time','closing_time','color_primary','color_accent','color_cream','logo_style','theme_mode','theme_client','theme_dash','theme_special','closed_days','icon_style')");
  const logo = await pool.query("SELECT updated_at FROM brand_files WHERE key='logo'");
  const s = Object.fromEntries(r.rows.map(x => [x.key, x.value]));
  const off = await pool.query('SELECT day FROM closed_dates WHERE day BETWEEN $1::date AND $1::date + 7', [salonNow().today]);
  res.json({
    pushKey: pushKeys.publicKey,
    closedDates: off.rows.map(x => x.day),
    friends: (await care.plan()).friend.on,
    groupPhotos: await groupPhotos(),
    name: s.salon_name || salon.name,
    currency: s.currency || salon.currency,
    timeZone: s.timeZone || salon.timeZone,
    whatsapp: s.whatsapp || salon.whatsapp,
    businessType: s.business_type || 'Beauty Salon',
    tagline: s.tagline || 'Beauty, beautifully done.',
    openingTime: s.opening_time || '09:00',
    closingTime: s.closing_time || '18:00',
    colorPrimary: s.color_primary || '#391b31',
    colorAccent: s.color_accent || '#b86e82',
    colorCream: s.color_cream || '#fffaf6',
    logoStyle: s.logo_style || 'gradient',
    themeClient: s.theme_client || 'emerald',
    themeDash: s.theme_dash || 'navy',
    themeSpecial: s.theme_special || 'plum',
    iconStyle: s.icon_style || '1',
    closedDays: s.closed_days ?? '',
    logoUrl: logo.rowCount ? '/api/logo?v=' + new Date(logo.rows[0].updated_at).getTime() : ''
  });
}));

// ---- Offers: the best price that is running today for each service ----
const POST_LIVE = 'p.active AND p.starts_on <= $1::date AND (p.ends_on IS NULL OR p.ends_on >= $1::date)';
async function liveOffers(q, today) {
  const r = await q.query(`SELECT DISTINCT ON (p.service_id) p.service_id, p.id, p.offer_price, p.ends_on
    FROM posts p JOIN services s ON s.id = p.service_id
    WHERE p.kind='offer' AND p.offer_price IS NOT NULL AND p.offer_price < s.price AND ${POST_LIVE}
    ORDER BY p.service_id, p.offer_price, p.created_at`, [today]);
  return new Map(r.rows.map(x => [x.service_id, x]));
}
app.get('/api/services', optionalAuth, asyncRoute(async (req, res) => {
  const r = await pool.query('SELECT id,category,name,description,price,duration,icon FROM services WHERE active=TRUE ORDER BY category,name');
  if (!req.user) return res.json(r.rows); // offers are for people with an account
  const offers = await liveOffers(pool, salonNow().today);
  res.json(r.rows.map(s => { const o = offers.get(s.id); return o ? { ...s, offer_price: o.offer_price, offer_ends: o.ends_on } : s; }));
}));

app.get('/api/settings', asyncRoute(async (req, res) => {
  const r = await pool.query("SELECT key,value FROM salon_settings WHERE key IN ('salon_name','whatsapp','opening_time','closing_time','slot_interval','closed_days','business_type','tagline')");
  res.json(Object.fromEntries(r.rows.map(x => [x.key, x.value])));
}));

app.get('/api/me', optionalAuth, (req, res) => {
  const u = req.user;
  if (!u) return res.json({ authenticated: false });
  setAuthCookie(res, u); // every visit renews the sign-in
  res.json({ authenticated: true, id: u.id, email: u.email, phone: u.phone, role: u.role, fullName: u.fullName || '', avatarUrl: u.avatarUrl || '', serves: u.serves, can: u.can, no: u.no });
});

app.post('/api/auth/signup', signupLimiter, asyncRoute(async (req, res) => {
  const email = cleanText(req.body.email, 200).toLowerCase() || null;
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const fullName = cleanText(req.body.fullName || req.body.name, 100);
  const phone = cleanText(req.body.phone, 30).replace(/[\s()-]/g, '');
  const phoneNorm = normPhone(phone);
  if (fullName.length < 2) return res.status(400).json({ error: 'Enter your full name.' });
  if (!phoneNorm) return res.status(400).json({ error: 'Enter a valid phone number, for example 0712345678.' });
  if (email && !validEmail(email)) return res.status(400).json({ error: 'That email is not valid. You can also leave it empty.' });
  if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  const exists = await pool.query('SELECT 1 FROM users WHERE phone_norm=$1 OR ($2::text IS NOT NULL AND email=$2)', [phoneNorm, email]);
  if (exists.rowCount) return res.status(409).json({ error: 'You already have an account with this phone number or email. Please log in, or tap Forgot password.' });
  const inviter = req.body.friend ? await care.codeOwner(req.body.friend) : null;
  if (care.friendCode(req.body.friend) && !inviter) return res.status(400).json({ error: 'We don\'t know this friend code. Check it, or leave it empty.', code: 'friend' });
  const hash = await bcrypt.hash(password, 12);
  const id = makeId('CLT');
  const recoveryCode = makeRecoveryCode();
  const ins = await pool.query(
    'INSERT INTO users(id,email,password_hash,full_name,phone,phone_norm,recovery_enc,role) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id',
    [id, email, hash, fullName, phone, phoneNorm, encryptCode(recoveryCode), 'client']);
  if (!ins.rowCount) return res.status(409).json({ error: 'You already have an account. Please log in.' });
  if (inviter) await care.joined(id, inviter).catch(e => console.error('Friend:', e.message));
  setAuthCookie(res, { id, role: 'client' });
  res.status(201).json({ ok: true, id, email, phone, role: 'client', fullName, recoveryCode });
}));

app.post('/api/auth/login', loginIpLimiter, loginLimiter, asyncRoute(async (req, res) => {
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const user = await findUser(req.body.login || req.body.email);
  if (!password) return res.status(400).json({ error: 'Enter your phone number or email, and your password.' });
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Phone number, email or password is incorrect.', wrongLogin: true });
  }
  setAuthCookie(res, user);
  res.json({ ok: true, id: user.id, email: user.email, role: user.role, fullName: user.full_name, phone: user.phone });
}));

// Shows the signed-in person their own recovery code (made now if the account is older)
app.get('/api/recovery-code', requireAuth, asyncRoute(async (req, res) => {
  res.json({ recoveryCode: await ensureRecoveryCode(req.user.id) });
}));
app.post('/api/recovery-code/new', requireAuth, asyncRoute(async (req, res) => {
  const code = makeRecoveryCode();
  await pool.query('UPDATE users SET recovery_enc=$1, updated_at=NOW() WHERE id=$2', [encryptCode(code), req.user.id]);
  res.json({ recoveryCode: code });
}));

app.post('/api/auth/logout', (req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

// Tells the salon inside the app. The owner checks who is asking, then gives them a one-time code.
app.post('/api/auth/forgot-password', forgotLimiter, asyncRoute(async (req, res) => {
  if (!cleanText(req.body.login || req.body.email, 200)) return res.status(400).json({ error: 'Enter your phone number or email.' });
  const u = await findUser(req.body.login || req.body.email);
  if (u && u.role !== 'admin') {
    const body = 'PASSWORD HELP: I forgot my password. Please contact me to confirm it is me, then give me a reset code.';
    const recent = await pool.query("SELECT 1 FROM messages WHERE from_user_id=$1 AND body=$2 AND created_at > NOW() - INTERVAL '30 minutes' LIMIT 1", [u.id, body]);
    const admin = await pool.query("SELECT id FROM users WHERE role='admin' ORDER BY created_at LIMIT 1");
    if (!recent.rowCount && admin.rowCount) {
      await pool.query('INSERT INTO messages(id,from_user_id,to_user_id,sender_role,body) VALUES($1,$2,$3,$4,$5)', [makeId('MSG'), u.id, admin.rows[0].id, u.role, body]);
    }
  }
  const wa = (await pool.query("SELECT value FROM salon_settings WHERE key='whatsapp'")).rows[0]?.value || salon.whatsapp;
  res.json({
    ok: true,
    message: 'If you have an account, the salon has been told. They will give you a reset code.',
    whatsapp: wa ? `https://wa.me/${waNumber(wa)}?text=${encodeURIComponent('Hello, I forgot my password for the salon app. Please help me with a reset code.')}` : null
  });
}));

// Accepts the person's own recovery code, or a one-time code from the salon owner
app.post('/api/auth/reset-password', loginIpLimiter, loginLimiter, asyncRoute(async (req, res) => {
  const code = cleanText(req.body.code, 40).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!code) return res.status(400).json({ error: 'Enter your phone number or email, and your code.' });
  if (password.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  const user = await findUser(req.body.login || req.body.email);
  const own = user && sameCode(decryptCode(user.recovery_enc), code);
  const fromOwner = user && !own && user.reset_token && new Date(user.reset_expires) > new Date() && user.reset_token === hashResetCode(code);
  if (!own && !fromOwner) return res.status(400).json({ error: 'That code does not match. Check the code and your phone number, or ask the salon for a new code.' });
  const hash = await bcrypt.hash(password, 12);
  await pool.query(
    'UPDATE users SET password_hash=$1, password_changed_at=$2, reset_token=NULL, reset_expires=NULL, updated_at=NOW() WHERE id=$3',
    [hash, new Date(), user.id]);
  let recoveryCode;
  if (fromOwner) { // the old recovery code may be lost, so replace it
    recoveryCode = makeRecoveryCode();
    await pool.query('UPDATE users SET recovery_enc=$1 WHERE id=$2', [encryptCode(recoveryCode), user.id]);
  } else recoveryCode = await ensureRecoveryCode(user.id);
  setAuthCookie(res, user);
  res.json({ ok: true, id: user.id, email: user.email, role: user.role, fullName: user.full_name, phone: user.phone, recoveryCode, newCode: !!fromOwner });
}));

app.post('/api/admin/users/:id/reset-code', requireAdmin, asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  if (id === req.user.id) return res.status(400).json({ error: 'Change your own password in Profile.' });
  const code = makeResetCode();
  const r = await pool.query(
    "UPDATE users SET reset_token=$1, reset_expires=NOW() + INTERVAL '2 hours', updated_at=NOW() WHERE id=$2 RETURNING full_name, email, phone",
    [hashResetCode(code), id]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'Account not found.' });
  res.json({ code: code.slice(0, 4) + '-' + code.slice(4), name: r.rows[0].full_name, email: r.rows[0].email, phone: r.rows[0].phone, hours: 2 });
}));

app.get('/api/profile', requireAuth, asyncRoute(async (req, res) => {
  const r = await pool.query('SELECT id,email,full_name,phone,role,avatar_url,created_at FROM users WHERE id=$1', [req.user.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'User not found.' });
  res.json(r.rows[0]);
}));

app.patch('/api/profile', requireAuth, asyncRoute(async (req, res) => {
  const fullName = req.body.fullName !== undefined ? cleanText(req.body.fullName, 100) : undefined;
  const phone = req.body.phone !== undefined ? cleanText(req.body.phone, 30).replace(/[\s()-]/g, '') : undefined;
  const email = req.body.email !== undefined ? (cleanText(req.body.email, 200).toLowerCase() || null) : undefined;
  const currentPassword = typeof req.body.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword : '';
  if (email && !validEmail(email)) return res.status(400).json({ error: 'Invalid email.' });
  if (fullName !== undefined && fullName.length < 2) return res.status(400).json({ error: 'Name too short.' });
  const phoneNorm = phone ? normPhone(phone) : null;
  if (phone && !phoneNorm) return res.status(400).json({ error: 'Enter a valid phone number.' });
  if (phone !== undefined || email !== undefined) {
    const finalEmail = email !== undefined ? email : req.user.email;
    const finalPhone = phone !== undefined ? phone : req.user.phone;
    if (!finalEmail && !finalPhone) return res.status(400).json({ error: 'Keep a phone number or an email, so you can log in.' });
    if (req.user.role === 'client' && phone !== undefined && !phone && req.user.phone) return res.status(400).json({ error: 'Your phone number is needed for bookings.' });
  }
  if (phoneNorm) {
    const clash = await pool.query('SELECT 1 FROM users WHERE phone_norm=$1 AND id<>$2', [phoneNorm, req.user.id]);
    if (clash.rowCount) return res.status(409).json({ error: 'That phone number belongs to another account.' });
  }
  if (email) {
    const clash = await pool.query('SELECT id FROM users WHERE email=$1 AND id<>$2', [email, req.user.id]);
    if (clash.rowCount) return res.status(409).json({ error: 'Email already in use.' });
  }
  if (newPassword) {
    if (newPassword.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
    const u = await pool.query('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
    const ok = await bcrypt.compare(currentPassword, u.rows[0].password_hash);
    if (!ok) return res.status(401).json({ error: 'Current password is incorrect.' });
    const hash = await bcrypt.hash(newPassword, 12);
    await pool.query('UPDATE users SET password_hash=$1, password_changed_at=$2, updated_at=NOW() WHERE id=$3', [hash, new Date(), req.user.id]);
  }
  const sets = []; const vals = []; let i = 1;
  if (fullName !== undefined) { sets.push(`full_name=$${i++}`); vals.push(fullName); }
  if (phone !== undefined) { sets.push(`phone=$${i++}`); vals.push(phone); sets.push(`phone_norm=$${i++}`); vals.push(phoneNorm); }
  if (email !== undefined) { sets.push(`email=$${i++}`); vals.push(email); }
  if (req.body.removeAvatar === true) sets.push("avatar_url=''", 'avatar_data=NULL', "avatar_mime=''");
  if (sets.length) {
    sets.push('updated_at=NOW()');
    vals.push(req.user.id);
    await pool.query(`UPDATE users SET ${sets.join(',')} WHERE id=$${i}`, vals);
  }
  const updated = await pool.query('SELECT id,email,full_name,phone,role,avatar_url FROM users WHERE id=$1', [req.user.id]);
  setAuthCookie(res, updated.rows[0]);
  res.json(updated.rows[0]);
}));

app.post('/api/bookings', unless('book'), bookingLimiter, asyncRoute(async (req, res) => {
  const name = cleanText(req.body.name, 100);
  const phone = cleanText(req.body.phone, 30).replace(/[\s()-]/g, '');
  const serviceId = cleanText(req.body.service, 80);
  const date = cleanText(req.body.date, 10);
  const time = cleanText(req.body.time, 5);
  const notes = cleanText(req.body.notes, 500);
  const workerId = blocked(req.user, 'pick') ? null : cleanText(req.body.worker, 30) || null;
  const userId = req.user.role !== 'admin' ? req.user.id : null;
  if (name.length < 2) return res.status(400).json({ error: 'Enter your full name.' });
  if (!/^\+?[0-9]{9,15}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid phone number.' });
  const now = salonNow();
  if (!validDate(date) || date < now.today) return res.status(400).json({ error: 'Choose a valid future date.' });
  if (!validTime(time)) return res.status(400).json({ error: 'Choose a valid appointment time.' });
  if (date === now.today && toMins(time) <= now.mins) return res.status(400).json({ error: 'Choose a time later than now.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [date]);
    const sr = await client.query('SELECT id,name,category,price,duration FROM services WHERE id=$1 AND active=TRUE', [serviceId]);
    if (!sr.rowCount) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'That service is no longer available.' }); }
    const svc = sr.rows[0];
    const stop = async (code, error, extra = {}) => { await client.query('ROLLBACK'); res.status(code).json({ error, ...extra }); };
    const hours = await hoursSettings(client);
    const booked = await client.query("SELECT user_id, service_id, appointment_time::text AS time, duration FROM bookings WHERE appointment_date=$1 AND status IN ('Requested','Confirmed')", [date]);
    if (userId && booked.rows.some(b => b.user_id === userId && b.service_id === svc.id && b.time.slice(0, 5) === time)) return stop(409, 'You already have this booking. See it under Bookings.');
    const free = freeTimes(date, Number(svc.duration), hours, booked.rows, now);
    const outside = free.extra.includes(time);
    if (free.closed && !outside) return stop(400, 'We are closed on this day. Choose another day.', { code: 'time' });
    if (!outside && !free.slots.includes(time)) return stop(409, 'That time is not free any more. Please choose another time.', { code: 'time' });
    const worker = workerId ? (await workersFor(client, svc)).find(w => w.id === workerId) : null;
    if (workerId && !worker) return stop(409, 'That person does not offer this service any more. Please choose again.', { code: 'worker' });
    if (worker) {
      const c = clashIn(await busySpans(client, { wholeDay: true }), worker.id, date, toMins(time), Number(svc.duration));
      if (c) return stop(409, clashText(worker.name, c), { code: 'worker' });
    }
    const offer = (await liveOffers(client, now.today)).get(svc.id);
    let price = offer ? offer.offer_price : svc.price, reward = null, off = 0;
    // The client always pays the price that was on the screen
    if (req.body.price !== undefined && Number(req.body.price) !== price) return stop(409, `The price is now ${salon.currency} ${Number(price).toLocaleString('en-KE')}. Please check it and book again.`, { code: 'price' });
    const wanted = req.user.role === 'client' && !blocked(req.user, 'rewards') ? cleanText(req.body.reward, 30) : '';
    if (wanted) {
      try { reward = await care.hold(client, wanted, userId); } catch (e) { if (!e.status) throw e; return stop(e.status, e.message, { code: 'reward' }); }
      off = care.offFrom(reward, price); price -= off;
    }
    const id = 'PB-' + crypto.randomBytes(5).toString('hex').toUpperCase();
    const inserted = await client.query(`INSERT INTO bookings(id,user_id,customer_name,phone,service_id,service_name,price,duration,appointment_date,appointment_time,notes,full_price,offer_id,outside_hours,worker_id,worker_asked,reward_id,reward_off) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id,customer_name,phone,service_name,price,full_price,outside_hours,duration,appointment_date,appointment_time,notes,status,created_at`, [id, userId, name, phone, svc.id, svc.name, price, svc.duration, date, time, notes, offer || off ? svc.price : null, offer ? offer.id : null, outside, workerId, !!workerId, reward ? reward.id : null, off]);
    await client.query('COMMIT');
    push(await deskIds(req.user.id, 'confirm'), { title: 'New booking', body: `${name}: ${svc.name}, ${whenText(date, time)}${worker ? `, with ${worker.name}` : ''}`, tab: 'bookings' });
    const whatsapp = hours.whatsapp || salon.whatsapp;
    res.status(201).json({
      message: 'Appointment request received. The salon will confirm with you.',
      booking: inserted.rows[0],
      whatsapp,
      contactOptions: {
        whatsapp: whatsapp ? `https://wa.me/${whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi, I just requested a booking (${id}) for ${svc.name} on ${date} at ${time}. My name is ${name}.`)}` : null,
        call: whatsapp ? `tel:+${whatsapp.replace(/\D/g, '')}` : null,
        sms: whatsapp ? `sms:+${whatsapp.replace(/\D/g, '')}?body=${encodeURIComponent(`Hi, booking request ${id} for ${svc.name} on ${date} at ${time}.`)}` : null
      }
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}));

app.get('/api/availability', asyncRoute(async (req, res) => {
  const date = cleanText(req.query.date, 10);
  if (!validDate(date)) return res.status(400).json({ error: 'Choose a valid date.' });
  const sr = await pool.query('SELECT duration FROM services WHERE id=$1 AND active=TRUE', [cleanText(req.query.service, 80)]);
  if (!sr.rowCount) return res.status(400).json({ error: 'Choose a service.' });
  const [hours, booked] = await Promise.all([hoursSettings(pool), pool.query("SELECT appointment_time::text AS time,duration FROM bookings WHERE appointment_date=$1 AND status IN ('Requested','Confirmed')", [date])]);
  const free = freeTimes(date, Number(sr.rows[0].duration), hours, booked.rows, salonNow());
  res.json({ closed: free.closed && !free.extra.length, slots: [...free.slots, ...free.extra].sort(), openingTime: toTime(hours.open), closingTime: toTime(hours.close) });
}));

// The next 30 days with their free times, so the app can open on the first day that really has one
app.get('/api/availability/days', requireAuth, asyncRoute(async (req, res) => {
  // For a new booking we get the service. To change the time we get the booking, and it must not block itself.
  const moving = cleanText(req.query.booking, 30);
  let svc;
  if (moving) {
    const b = await pool.query('SELECT service_id, duration, worker_id FROM bookings WHERE id=$1 AND (user_id=$2 OR $3)', [moving, req.user.id, isDesk(req.user)]);
    if (!b.rowCount) return res.status(404).json({ error: 'Booking not found.' });
    svc = b.rows[0];
  } else {
    const r = await pool.query('SELECT id, category, duration FROM services WHERE id=$1 AND active=TRUE', [cleanText(req.query.service, 80)]);
    if (!r.rowCount) return res.status(400).json({ error: 'That service is no longer available.' });
    svc = r.rows[0];
  }
  const now = salonNow();
  const [hours, booked, workers] = await Promise.all([
    hoursSettings(pool),
    pool.query("SELECT worker_id, appointment_date AS date, appointment_time::text AS time, duration FROM bookings WHERE appointment_date BETWEEN $1::date AND $1::date + 29 AND status IN ('Requested','Confirmed') AND id <> $2", [now.today, moving]),
    moving || blocked(req.user, 'pick') ? [] : workersFor(pool, svc)
  ]);
  const days = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(now.today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + i);
    const date = d.toISOString().slice(0, 10);
    return { date, ...freeTimes(date, Number(svc.duration), hours, booked.rows.filter(b => b.date === date), now) };
  });
  const known = new Set(moving ? [svc.worker_id] : workers.map(w => w.id)), spans = await busySpans(pool, { except: moving, wholeDay: !moving });
  res.json({
    today: now.today, days, openingTime: toTime(hours.open), closingTime: toTime(hours.close), workers, mine: moving ? svc.worker_id : null,
    busy: spans.filter(b => known.has(b.worker)).map(({ worker, date, from, to }) => ({ worker, date, from, to }))
  });
}));

app.get('/api/my/bookings', requireAuth, asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT b.id,b.service_id,b.service_name,b.price,b.full_price,b.reward_off,b.duration,b.appointment_date,b.appointment_time,b.status,b.notes,b.created_at,b.queue_state,b.walk_in,w.full_name AS worker_name, COALESCE(b.finished_at >= $2::timestamptz, FALSE) AS counted
    FROM bookings b LEFT JOIN users w ON w.id=b.worker_id WHERE b.user_id=$1 ORDER BY b.appointment_date DESC, b.appointment_time DESC`, [req.user.id, await books.startOf()]);
  const pays = await books.mineOf(req.user.id);
  res.json(r.rows.map(b => { const mine = pays.filter(p => p.booking_id === b.id); return { ...b, payments: mine, paid: mine.filter(p => p.status === 'ok').reduce((n, p) => n + p.amount, 0) }; }));
}));

function touchPresence(userId) {
  if (!userId) return;
  const cur = presenceMap.get(userId) || {};
  presenceMap.set(userId, { ...cur, lastSeen: Date.now() });
}
function isOnline(userId) {
  const p = presenceMap.get(userId);
  return !!(p && Date.now() - p.lastSeen < 45000);
}
function isTypingTo(fromId, toId) {
  const p = presenceMap.get(fromId);
  return !!(p && p.typingTo === toId && p.typingUntil && p.typingUntil > Date.now());
}

app.post('/api/presence/ping', requireAuth, (req, res) => {
  touchPresence(req.user.id);
  res.json({ ok: true });
});

app.post('/api/presence/typing', requireAuth, (req, res) => {
  touchPresence(req.user.id);
  const to = cleanText(req.body.toUserId || '', 30);
  const cur = presenceMap.get(req.user.id) || {};
  presenceMap.set(req.user.id, {
    ...cur,
    lastSeen: Date.now(),
    typingTo: to || null,
    typingUntil: to ? Date.now() + 4000 : 0
  });
  res.json({ ok: true });
});

app.get('/api/presence/:userId', requireAuth, (req, res) => {
  const id = cleanText(req.params.userId, 30);
  touchPresence(req.user.id);
  res.json({ online: isOnline(id), typing: isTypingTo(id, req.user.id) });
});

app.get('/api/messages/conversations', requireAuth, asyncRoute(async (req, res) => {
  touchPresence(req.user.id);
  if (req.user.role !== 'admin') {
    const admin = await pool.query("SELECT id, full_name FROM users WHERE role='admin' ORDER BY created_at LIMIT 1");
    if (!admin.rowCount) return res.json([]);
    const a = admin.rows[0];
    const last = await pool.query(
      `SELECT body, created_at FROM messages
       WHERE (from_user_id=$1 AND to_user_id=$2) OR (from_user_id=$2 AND to_user_id=$1)
       ORDER BY created_at DESC LIMIT 1`, [req.user.id, a.id]
    );
    const unread = await pool.query(
      `SELECT COUNT(*)::int AS c FROM messages WHERE to_user_id=$1 AND from_user_id=$2 AND read=FALSE`,
      [req.user.id, a.id]
    );
    return res.json([{
      userId: a.id,
      name: a.full_name || 'Salon',
      lastMessage: last.rows[0]?.body || '',
      lastAt: last.rows[0]?.created_at || null,
      unread: unread.rows[0].c,
      online: isOnline(a.id),
      typing: isTypingTo(a.id, req.user.id)
    }]);
  }

  const r = await pool.query(`
    WITH people AS (
      SELECT DISTINCT CASE WHEN from_user_id = $1 THEN to_user_id ELSE from_user_id END AS peer_id
      FROM messages
      WHERE from_user_id = $1 OR to_user_id = $1
    )
    SELECT p.peer_id AS user_id,
           u.full_name AS name,
           u.email, u.phone, u.avatar_url,
           (SELECT body FROM messages m2
            WHERE (m2.from_user_id=$1 AND m2.to_user_id=p.peer_id)
               OR (m2.from_user_id=p.peer_id AND m2.to_user_id=$1)
            ORDER BY m2.created_at DESC LIMIT 1) AS last_message,
           (SELECT created_at FROM messages m2
            WHERE (m2.from_user_id=$1 AND m2.to_user_id=p.peer_id)
               OR (m2.from_user_id=p.peer_id AND m2.to_user_id=$1)
            ORDER BY m2.created_at DESC LIMIT 1) AS last_at,
           (SELECT COUNT(*)::int FROM messages m2
            WHERE m2.to_user_id=$1 AND m2.from_user_id=p.peer_id AND m2.read=FALSE) AS unread
    FROM people p
    JOIN users u ON u.id = p.peer_id
    WHERE u.role IN ('client','staff','reception')
    ORDER BY last_at DESC NULLS LAST
  `, [req.user.id]);

  res.json(r.rows.map(row => ({
    userId: row.user_id,
    name: row.name || 'Client',
    email: row.email,
    phone: row.phone,
    avatarUrl: row.avatar_url || '',
    typing: isTypingTo(row.user_id, req.user.id),
    lastMessage: row.last_message || '',
    lastAt: row.last_at,
    unread: row.unread || 0,
    online: isOnline(row.user_id)
  })));
}));

app.get('/api/messages/thread/:peerId', requireAuth, asyncRoute(async (req, res) => {
  touchPresence(req.user.id);
  const peerId = cleanText(req.params.peerId, 30);
  const r = await pool.query(`
    SELECT * FROM (
      SELECT m.id, m.body, m.from_user_id, m.created_at, m.read, m.action
      FROM messages m
      WHERE (m.from_user_id=$1 AND m.to_user_id=$2)
         OR (m.from_user_id=$2 AND m.to_user_id=$1)
      ORDER BY m.created_at DESC
      LIMIT 200
    ) newest ORDER BY created_at ASC
  `, [req.user.id, peerId]);
  await pool.query(
    `UPDATE messages SET read=TRUE WHERE to_user_id=$1 AND from_user_id=$2 AND read=FALSE`,
    [req.user.id, peerId]
  );
  res.json({
    messages: r.rows,
    peer: { online: isOnline(peerId), typing: isTypingTo(peerId, req.user.id) }
  });
}));

app.get('/api/messages', requireAuth, asyncRoute(async (req, res) => {
  touchPresence(req.user.id);
  const peerId = cleanText(req.query.with || '', 30);
  let r;
  if (peerId) {
    r = await pool.query(`
      SELECT m.*, u.full_name AS from_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.from_user_id
      WHERE (m.from_user_id=$1 AND m.to_user_id=$2)
         OR (m.from_user_id=$2 AND m.to_user_id=$1)
      ORDER BY m.created_at ASC LIMIT 200
    `, [req.user.id, peerId]);
  } else if (req.user.role === 'admin') {
    r = await pool.query(`
      SELECT m.*, u.full_name AS from_name, u.email AS from_email, tu.full_name AS to_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.from_user_id
      LEFT JOIN users tu ON tu.id = m.to_user_id
      ORDER BY m.created_at ASC LIMIT 200`);
  } else {
    r = await pool.query(`
      SELECT m.*, u.full_name AS from_name
      FROM messages m
      LEFT JOIN users u ON u.id = m.from_user_id
      WHERE m.to_user_id=$1 OR m.from_user_id=$1
      ORDER BY m.created_at ASC LIMIT 100`, [req.user.id]);
  }
  res.json(r.rows);
}));

app.get('/api/messages/unread-count', requireAuth, asyncRoute(async (req, res) => {
  touchPresence(req.user.id);
  const news = req.user.role === 'admin' || blocked(req.user, 'news') ? 0 : (await pool.query(`SELECT COUNT(*)::int AS n FROM posts p WHERE ${POST_LIVE} AND NOT EXISTS (SELECT 1 FROM post_views v WHERE v.post_id=p.id AND v.user_id=$2)`, [salonNow().today, req.user.id])).rows[0].n;
  res.json({ ...await countsFor(req.user.id), news });
}));

app.post('/api/messages', unless('write'), asyncRoute(async (req, res) => {
  touchPresence(req.user.id);
  const body = cleanText(req.body.body, 2000);
  const bookingId = cleanText(req.body.bookingId || '', 30) || null;
  if (body.length < 1) return res.status(400).json({ error: 'Message cannot be empty.' });
  let toUserId = null;
  if (req.user.role !== 'admin') {
    const admin = await pool.query("SELECT id FROM users WHERE role='admin' ORDER BY created_at LIMIT 1");
    if (!admin.rowCount) return res.status(500).json({ error: 'No admin available.' });
    toUserId = admin.rows[0].id;
  } else {
    toUserId = cleanText(req.body.toUserId, 30) || null;
    if (!toUserId) return res.status(400).json({ error: 'Specify the client to reply to.' });
  }
  const id = makeId('MSG');
  const r = await pool.query(
    `INSERT INTO messages(id,booking_id,from_user_id,to_user_id,sender_role,body)
     VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
    [id, bookingId, req.user.id, toUserId, req.user.role, body]
  );
  const cur = presenceMap.get(req.user.id) || {};
  presenceMap.set(req.user.id, { ...cur, typingTo: null, typingUntil: 0, lastSeen: Date.now() });
  push([toUserId], { title: req.user.role === 'admin' ? 'New message' : req.user.fullName || 'New message', body: body.slice(0, 140), tab: 'messages', tag: 'chat-' + req.user.id });
  res.status(201).json(r.rows[0]);
}));

app.patch('/api/messages/:id/read', requireAuth, asyncRoute(async (req, res) => {
  await pool.query('UPDATE messages SET read=TRUE WHERE id=$1 AND to_user_id=$2', [cleanText(req.params.id, 30), req.user.id]);
  res.json({ ok: true });
}));
app.get('/api/admin/me', requireAdmin, asyncRoute(async (req, res) => {
  const r = await pool.query('SELECT id,email,full_name,phone,role,created_at FROM users WHERE id=$1', [req.user.id]);
  res.json(r.rows[0] || { authenticated: true, role: 'admin' });
}));

app.get('/api/admin/bookings', need('bookings'), asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT b.*, u.email AS client_email, w.full_name AS worker_name,
      (SELECT COUNT(*)::int FROM bookings m WHERE m.user_id=b.user_id AND m.status='Missed' AND m.id<>b.id) AS missed_before,
      ${books.PAID} AS paid, COALESCE(b.finished_at >= $1::timestamptz, FALSE) AS counted
    FROM bookings b LEFT JOIN users u ON u.id = b.user_id LEFT JOIN users w ON w.id = b.worker_id
    ORDER BY b.appointment_date DESC, b.appointment_time DESC LIMIT 2000`, [await books.startOf()]);
  await care.withAllergies(r.rows.filter(b => ['Requested', 'Confirmed'].includes(b.status)), req.user);
  res.json(r.rows.map(b => {
    const when = `${b.service_name} on ${niceDate(b.appointment_date)} at ${String(b.appointment_time).slice(0, 5)}`;
    const text = b.status === 'Confirmed' ? `Hello ${b.customer_name}, your booking for ${when} is confirmed. We look forward to seeing you!`
      : b.status === 'Cancelled' ? `Hello ${b.customer_name}, your booking for ${when} has been cancelled. Please message us to choose another time.`
      : b.status === 'Completed' ? `Hello ${b.customer_name}, thank you for visiting us!`
      : b.status === 'Missed' ? `Hello ${b.customer_name}, we missed you for ${when}. Would you like another time?`
      : `Hello ${b.customer_name}, we received your booking request for ${when}.`;
    if (!allowed(req.user, 'phones')) return { ...b, phone: '', client_email: '', client_whatsapp: '' };
    return { ...b, client_whatsapp: b.phone ? `https://wa.me/${waNumber(b.phone)}?text=${encodeURIComponent(text)}` : '' };
  }));
}));

// Says in the client's chat what happened to the booking
async function tellStatus(b) {
  const what = `${b.service_name} ${whenText(b.appointment_date, b.appointment_time)}`;
  const who = await workerName(pool, b.worker_id);
  if (b.status === 'Confirmed') { const n = await placeOf(b); return tellClient(b, 'Booking confirmed', `Your booking is confirmed: ${what}.${n ? ` You are number ${n} in the queue for that day.` : ''}${who ? ` ${who} will serve you.` : ''} We look forward to seeing you!`); }
  if (b.status === 'Cancelled') return tellClient(b, 'Booking cancelled', `Your booking was cancelled: ${what}. Message us if you want another time.`);
  if (b.status === 'Completed') return tellClient(b, 'Thank you for coming', `Thank you for coming for ${b.service_name}! We would love a short review from you.`, 'review');
  if (b.status === 'Missed') return tellClient(b, 'We missed you', `We missed you for ${what}. Book another time whenever you are ready.`, 'book');
  return false;
}
app.patch('/api/admin/bookings/:id', need('confirm'), asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const status = cleanText(req.body.status, 20);
  if (!['Requested', 'Confirmed', 'Completed', 'Cancelled', 'Missed'].includes(status)) return res.status(400).json({ error: 'Invalid status.' });
  const before = await pool.query('SELECT status FROM bookings WHERE id=$1', [id]);
  if (status === 'Completed' && req.user.role !== 'admin') return res.status(403).json({ error: 'Only the worker or the owner can complete a service.' });
  if (status === 'Completed' && before.rows[0] && before.rows[0].status !== 'Completed' && await books.owed(id) > 0) return res.status(409).json({ error: 'Confirm the payment first. Then the service can be completed.', code: 'unpaid' });
  if (before.rows[0]?.status === 'Completed' && status !== 'Completed' && await books.hasMoney(id)) return res.status(409).json({ error: 'This visit is finished and has a payment, so it cannot change.' });
  if (status === 'Missed') {
    const b = await pool.query('SELECT appointment_date, appointment_time FROM bookings WHERE id=$1', [id]), now = salonNow(), x = b.rows[0];
    if (x && (x.appointment_date > now.today || (x.appointment_date === now.today && toMins(x.appointment_time) > now.mins))) return res.status(400).json({ error: 'The time of this booking has not come yet.' });
  }
  if (!['Cancelled', 'Missed'].includes(status)) await care.letGo(id);
  const r = await pool.query(`UPDATE bookings SET status=$1, updated_at=NOW(),
      queue_state = CASE WHEN $1='Completed' AND queue_state IS NOT NULL THEN 'done' WHEN $1 IN ('Cancelled','Missed') THEN NULL ELSE queue_state END,
      finished_at = CASE WHEN $1='Completed' THEN COALESCE(finished_at, NOW()) ELSE finished_at END
    WHERE id=$2 AND status<>$1 RETURNING *`, [status, id]);
  if (!r.rowCount) {
    const same = await pool.query('SELECT * FROM bookings WHERE id=$1', [id]);
    if (!same.rowCount) return res.status(404).json({ error: 'Booking not found.' });
    return res.json({ ...same.rows[0], clientNotified: false, already: true });
  }
  const b = r.rows[0];
  if (status === 'Completed') { await books.completed(b.id); await care.visited(b.id).catch(e => console.error('Reward:', e.message)); }
  const told = before.rows[0]?.status === 'Missed' ? false : await tellStatus(b);
  if (status === 'Confirmed' && before.rows[0].status === 'Requested') await announce(b, { except: req.user.id });
  if (b.worker_id && b.worker_id !== req.user.id && status === 'Cancelled') push([b.worker_id], { title: 'Booking cancelled', body: `${b.customer_name}: ${b.service_name}, ${whenText(b.appointment_date, b.appointment_time)}`, tab: 'work' });
  tellNext();
  res.json({ ...b, clientNotified: told });
}));

// Give the booking to a worker, or take it back with an empty value
app.patch('/api/admin/bookings/:id/worker', need('assign'), asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30), worker = cleanText(req.body.worker, 30) || null;
  if (worker) {
    const w = await pool.query(`SELECT 1 FROM users WHERE id=$1 AND ${SERVES}`, [worker]);
    if (!w.rowCount) return res.status(400).json({ error: 'Choose one of your workers.' });
  }
  const old = await pool.query('SELECT worker_id, worker_asked FROM bookings WHERE id=$1', [id]);
  if (!old.rowCount) return res.status(404).json({ error: 'Booking not found.' });
  if (old.rows[0].worker_id === worker) return res.json({ ok: true, clientNotified: false });
  if ((await pool.query("SELECT 1 FROM bookings WHERE id=$1 AND status='Completed'", [id])).rowCount) return res.status(409).json({ error: 'This visit is finished. The owner can correct it under Money.' });
  const cur = (await pool.query('SELECT * FROM bookings WHERE id=$1', [id])).rows[0], now = salonNow();
  if (cur.queue_state === 'serving') return res.status(409).json({ error: 'The work has started. Put the client back to waiting first.' });
  if (worker && ['Requested', 'Confirmed'].includes(cur.status)) {
    const here = cur.queue_state === 'waiting', c = clashIn(await busySpans(pool, { except: id }), worker, here ? now.today : cur.appointment_date, here ? now.mins : toMins(cur.appointment_time), Number(cur.duration));
    if (c) return res.status(409).json({ error: c.serving ? `${await workerName(pool, worker)} is with ${c.client} now. Choose a free worker.` : `${await workerName(pool, worker)} already has ${c.client} at that time. Choose a free worker.` });
  }
  const b = (await pool.query('UPDATE bookings SET worker_id=$1, worker_asked=FALSE, taken_at=NULL, updated_at=NOW() WHERE id=$2 RETURNING *', [worker, id])).rows[0];
  const name = await workerName(pool, worker), work = `${b.customer_name}: ${b.service_name}, ${whenText(b.appointment_date, b.appointment_time)}`;
  let told = false;
  if (['Requested', 'Confirmed'].includes(b.status)) {
    if (b.status === 'Confirmed') await announce(b, { except: req.user.id });
    if (old.rows[0].worker_id !== req.user.id) push([old.rows[0].worker_id], { title: 'Given to someone else', body: work, tab: 'work' });
    if (worker && (b.status === 'Confirmed' || old.rows[0].worker_asked)) told = await tellClient(b, 'Who will serve you', `${name} will serve you for ${b.service_name} ${whenText(b.appointment_date, b.appointment_time)}.`);
  }
  tellNext();
  res.json({ ok: true, clientNotified: told });
}));

// One rule for changing the time, whoever does it
async function moveBooking(req, res, byDesk) {
  const id = cleanText(req.params.id, 30), date = cleanText(req.body.date, 10), time = cleanText(req.body.time, 5), now = salonNow();
  if (!validDate(date) || date < now.today || !validTime(time) || (date === now.today && toMins(time) <= now.mins)) return res.status(400).json({ error: 'Choose a day and time that has not passed.' });
  const c = await pool.connect();
  let b, old;
  try {
    await c.query('BEGIN');
    const stop = async (code, error, extra = {}) => { await c.query('ROLLBACK'); res.status(code).json({ error, ...extra }); };
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [date]);
    const f = await c.query('SELECT * FROM bookings WHERE id=$1 AND (user_id=$2 OR $3) FOR UPDATE', [id, req.user.id, byDesk]);
    old = f.rows[0];
    if (!old) return await stop(404, 'Booking not found.');
    if (!['Requested', 'Confirmed'].includes(old.status) || old.queue_state) return await stop(409, 'This booking can no longer be moved.');
    if (old.appointment_date === date && String(old.appointment_time).slice(0, 5) === time) return await stop(400, 'That is the time it already has.');
    const booked = await c.query("SELECT appointment_time::text AS time, duration FROM bookings WHERE appointment_date=$1 AND status IN ('Requested','Confirmed') AND id<>$2", [date, id]);
    const free = freeTimes(date, Number(old.duration), await hoursSettings(c), booked.rows, now), outside = free.extra.includes(time);
    if (!outside && !free.slots.includes(time)) return await stop(409, 'That time is not free any more. Please choose another time.', { code: 'time' });
    const taken = old.worker_id && clashIn(await busySpans(c, { except: id }), old.worker_id, date, toMins(time), Number(old.duration));
    if (taken) return await stop(409, `${await workerName(c, old.worker_id)} already has a client at that time. Please choose another time.`, { code: 'time' });
    b = (await c.query('UPDATE bookings SET appointment_date=$1, appointment_time=$2, outside_hours=$3, status=$4, remind_day=FALSE, remind_soon=FALSE, updated_at=NOW() WHERE id=$5 RETURNING *', [date, time, outside, byDesk ? 'Confirmed' : 'Requested', id])).rows[0];
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  const was = whenText(old.appointment_date, old.appointment_time), is = whenText(date, time);
  let told = false;
  if (byDesk) told = await tellClient(b, 'New time for your booking', `Your booking for ${b.service_name} was moved from ${was} to ${is}. If this does not suit you, change it under Bookings or message us.`);
  else push(await deskIds(null, 'confirm'), { title: 'Client changed the time', body: `${b.customer_name}: ${b.service_name}, from ${was} to ${is}. Please confirm.`, tab: 'bookings' });
  if (byDesk && old.status === 'Requested') await announce(b, { except: req.user.id });
  else if (b.worker_id !== req.user.id) push([b.worker_id], { title: 'Time changed', body: `${b.customer_name}: ${b.service_name}, now ${is}`, tab: 'work' });
  res.json({ ...b, clientNotified: told });
}
app.patch('/api/admin/bookings/:id/move', need('reschedule'), asyncRoute((req, res) => moveBooking(req, res, true)));
app.patch('/api/my/bookings/:id/move', unless('move'), bookingLimiter, asyncRoute((req, res) => moveBooking(req, res, false)));

app.delete('/api/admin/bookings/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  if (await books.hasMoney(id)) return res.status(409).json({ error: 'This booking has a payment, so it stays in the records.' });
  const r = await pool.query('DELETE FROM bookings WHERE id=$1 RETURNING id', [id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Booking not found.' });
  res.json({ ok: true });
}));

app.get('/api/admin/services', need('services', 'offers'), asyncRoute(async (req, res) => {
  const r = await pool.query('SELECT * FROM services ORDER BY category, name');
  res.json(r.rows);
}));

app.post('/api/admin/services', need('services'), asyncRoute(async (req, res) => {
  const id = cleanText(req.body.id || '', 50).toLowerCase().replace(/[^a-z0-9-]/g, '-') || crypto.randomBytes(5).toString('hex');
  const category = cleanText(req.body.category, 60) || 'Other';
  const name = cleanText(req.body.name, 100);
  const description = cleanText(req.body.description, 300);
  const price = Number(req.body.price);
  const duration = Number(req.body.duration);
  const icon = cleanText(req.body.icon, 8) || '✧';
  if (name.length < 2 || !Number.isInteger(price) || price < 0 || !Number.isInteger(duration) || duration < 5 || duration > 600) {
    return res.status(400).json({ error: 'Enter a valid name, non-negative price, and duration 5–600 minutes.' });
  }
  const again = Number(req.body.return_days ?? 0);
  if (!Number.isInteger(again) || again < 0 || again > 365) return res.status(400).json({ error: 'Time to come back: write 0 to 52 weeks.' });
  const r = await pool.query('INSERT INTO services(id,category,name,description,price,duration,icon,active,return_days) VALUES($1,$2,$3,$4,$5,$6,$7,TRUE,$8) RETURNING *', [id, category, name, description, price, duration, icon, again]);
  res.status(201).json(r.rows[0]);
}));

app.patch('/api/admin/services/:id', need('services'), asyncRoute(async (req, res) => {
  const { category, name, description, price, duration, icon, active, return_days: again } = req.body;
  if (again !== undefined && (!Number.isInteger(Number(again)) || Number(again) < 0 || Number(again) > 365)) return res.status(400).json({ error: 'Time to come back: write 0 to 52 weeks.' });
  if (name !== undefined && cleanText(name, 100).length < 2) return res.status(400).json({ error: 'Service name too short.' });
  if (price !== undefined && (!Number.isInteger(Number(price)) || Number(price) < 0)) return res.status(400).json({ error: 'Invalid price.' });
  if (duration !== undefined && (!Number.isInteger(Number(duration)) || Number(duration) < 5 || Number(duration) > 600)) return res.status(400).json({ error: 'Invalid duration.' });
  if (active !== undefined && typeof active !== 'boolean') return res.status(400).json({ error: 'Active must be true or false.' });
  const r = await pool.query(`UPDATE services SET category=COALESCE($1,category), name=COALESCE($2,name), description=COALESCE($3,description), price=COALESCE($4,price), duration=COALESCE($5,duration), icon=COALESCE($6,icon), active=COALESCE($7,active), return_days=COALESCE($9,return_days), updated_at=NOW() WHERE id=$8 RETURNING *`, [
    category === undefined ? null : cleanText(category, 60),
    name === undefined ? null : cleanText(name, 100),
    description === undefined ? null : cleanText(description, 300),
    price === undefined ? null : Number(price),
    duration === undefined ? null : Number(duration),
    icon === undefined ? null : cleanText(icon, 8),
    active === undefined ? null : active,
    cleanText(req.params.id, 50),
    again === undefined ? null : Number(again)
  ]);
  if (!r.rowCount) return res.status(404).json({ error: 'Service not found.' });
  res.json(r.rows[0]);
}));

app.get('/api/admin/settings', requireAdmin, asyncRoute(async (req, res) => {
  const r = await pool.query("SELECT key,value FROM salon_settings WHERE key <> 'owner_reset_marker'");
  res.json(Object.fromEntries(r.rows.map(x => [x.key, x.value])));
}));

app.patch('/api/admin/settings', requireAdmin, asyncRoute(async (req, res) => {
const allowed = ['salon_name', 'whatsapp', 'opening_time', 'closing_time', 'slot_interval', 'clients_at_once', 'book_any_time', 'closed_days', 'business_type', 'tagline', 'color_primary', 'color_accent', 'color_cream', 'logo_style', 'theme_mode', 'theme_client', 'theme_dash', 'theme_special'];
  const updates = [];
  for (const k of allowed) {
    if (req.body[k] === undefined) continue;
    const v = cleanText(String(req.body[k]), 200);
    if (k === 'whatsapp' && v && !/^\+?[0-9]{9,15}$/.test(v.replace(/[\s()-]/g, ''))) return res.status(400).json({ error: 'WhatsApp must be international digits only.' });
    if (['opening_time', 'closing_time'].includes(k) && !validTime(v)) return res.status(400).json({ error: 'Times must be HH:MM.' });
    if (k === 'slot_interval' && (!Number.isInteger(Number(v)) || Number(v) < 5 || Number(v) > 120)) return res.status(400).json({ error: 'Slot interval must be 5–120 minutes.' });
    if (k === 'book_any_time' && !['0', '1'].includes(v)) return res.status(400).json({ error: 'Choose yes or no for any time.' });
    if (k === 'clients_at_once' && (!/^\d{1,2}$/.test(v) || Number(v) > 50)) return res.status(400).json({ error: 'Clients at the same time must be 0 to 50.' });
    if (k === 'closed_days' && !/^(?:[0-6](?:,[0-6])*)?$/.test(v)) return res.status(400).json({ error: 'Closed days must be 0-6 comma-separated.' });
    if (k.startsWith('theme_') && k !== 'theme_mode' && !THEME_MAIN[v] && !/^#[0-9a-f]{6}$/i.test(v)) return res.status(400).json({ error: 'Choose one of the colours.' });
    if (k === 'salon_name' && v.length > 60) return res.status(400).json({ error: 'Business name is too long (60 letters at most).' });
    if (k === 'salon_name' && v.trim().length < 2) return res.status(400).json({ error: 'Salon name too short.' });
    updates.push([k, v]);
  }
  const currentR = await pool.query("SELECT key,value FROM salon_settings WHERE key IN ('opening_time','closing_time')");
  const times = Object.fromEntries(currentR.rows.map(x => [x.key, x.value]));
  const opening = updates.find(x => x[0] === 'opening_time')?.[1] || times.opening_time;
  const closing = updates.find(x => x[0] === 'closing_time')?.[1] || times.closing_time;
  if (opening >= closing) return res.status(400).json({ error: 'Closing time must be after opening time.' });
  for (const [k, v] of updates) {
    await pool.query('INSERT INTO salon_settings(key,value,updated_at) VALUES($1,$2,NOW()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value, updated_at=NOW()', [k, v]);
  }
  const r = await pool.query("SELECT key,value FROM salon_settings WHERE key <> 'owner_reset_marker'");
  res.json(Object.fromEntries(r.rows.map(x => [x.key, x.value])));
}));

// Logo picture and app icons
app.get('/api/logo', asyncRoute(async (req, res) => {
  const r = await pool.query("SELECT data, mime FROM brand_files WHERE key='logo'");
  if (!r.rowCount) return res.status(404).end();
  res.setHeader('Content-Type', r.rows[0].mime);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(r.rows[0].data);
}));
app.post('/api/admin/brand/:key', requireAdmin, uploadMiddleware, asyncRoute(async (req, res) => {
  const key = cleanText(req.params.key, 20);
  if (!['logo', 'icon-192', 'icon-512', 'icon-mask'].includes(key)) return res.status(404).json({ error: 'Not found.' });
  if (!req.file || req.file.mimetype !== 'image/png') return res.status(400).json({ error: 'Choose a picture.' });
  if (req.file.size > 2 * 1024 * 1024) return res.status(400).json({ error: 'That picture is too large.' });
  await pool.query('INSERT INTO brand_files(key,mime,data) VALUES($1,$2,$3) ON CONFLICT(key) DO UPDATE SET mime=EXCLUDED.mime, data=EXCLUDED.data, updated_at=NOW()', [key, 'image/png', req.file.buffer]);
  if (key === 'icon-mask') await pool.query("INSERT INTO salon_settings(key,value) VALUES('icon_style','2') ON CONFLICT(key) DO UPDATE SET value='2'"); // the last one sent
  res.json({ ok: true });
}));
app.delete('/api/admin/brand/logo', requireAdmin, asyncRoute(async (req, res) => {
  await pool.query("DELETE FROM brand_files WHERE key='logo'");
  res.json({ ok: true });
}));

app.get('/api/admin/clients', need('clients'), asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT u.id,u.email,u.full_name,u.phone,u.avatar_url,u.created_at,
      COUNT(b.id) FILTER (WHERE b.status='Completed')::int AS visits,
      COUNT(b.id) FILTER (WHERE b.status='Missed')::int AS missed,
      COALESCE(SUM(b.price) FILTER (WHERE b.status='Completed'),0)::int AS spent,
      MAX(b.appointment_date) FILTER (WHERE b.status='Completed') AS last_visit
    FROM users u LEFT JOIN bookings b ON b.user_id=u.id
    WHERE u.role='client' GROUP BY u.id ORDER BY u.created_at DESC LIMIT 1000`);
  if (!allowed(req.user, 'phones')) return res.json(r.rows.map(c => ({ ...c, phone: hidePhone(c.phone), email: '', whatsapp: '' })));
  res.json(r.rows.map(c => ({ ...c, whatsapp: c.phone ? 'https://wa.me/' + waNumber(c.phone) : '' })));
}));

// —— Client cancel own booking ——
app.patch('/api/my/bookings/:id/cancel', unless('cancel'), asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const r = await pool.query(
    `UPDATE bookings SET status='Cancelled', updated_at=NOW()
     WHERE id=$1 AND user_id=$2 AND status IN ('Requested','Confirmed') AND COALESCE(queue_state,'') <> 'serving'
     RETURNING *`, [id, req.user.id]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'Booking not found or cannot be cancelled.' });
  const b = r.rows[0];
  push([...await deskIds(req.user.id, 'bookings'), b.worker_id], { title: 'Booking cancelled', body: `${b.customer_name}: ${b.service_name}, ${whenText(b.appointment_date, b.appointment_time)}`, tab: 'bookings' });
  res.json(b);
}));

// —— Admin overview stats ——
app.get('/api/admin/stats', requireAdmin, asyncRoute(async (req, res) => {
  const todayParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: salon.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const today = `${todayParts.year}-${todayParts.month}-${todayParts.day}`;
  const [pending, todayRows, unread, clients, staff, admins, completed] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS c FROM bookings WHERE status='Requested'`),
    pool.query(`SELECT id, customer_name, service_name, appointment_time, status FROM bookings WHERE appointment_date=$1 AND status IN ('Requested','Confirmed') ORDER BY appointment_time`, [today]),
    pool.query(`SELECT COUNT(*)::int AS c FROM messages WHERE to_user_id=$1 AND read=FALSE`, [req.user.id]),
    pool.query(`SELECT COUNT(*)::int AS c FROM users WHERE role='client'`),
    pool.query(`SELECT COUNT(*)::int AS c FROM users WHERE role IN ('staff','reception')`),
    pool.query(`SELECT COUNT(*)::int AS c FROM users WHERE role='admin'`),
    pool.query(`SELECT COUNT(*)::int AS c FROM bookings WHERE status='Completed'`)
  ]);
  res.json({
    pending: pending.rows[0].c,
    today: todayRows.rows,
    unreadMessages: unread.rows[0].c,
    clients: clients.rows[0].c,
    staff: staff.rows[0].c,
    admins: admins.rows[0].c,
    completed: completed.rows[0].c,
    date: today
  });
}));

// —— Export bookings CSV ——
app.get('/api/admin/bookings/export', requireAdmin, asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT id, customer_name, phone, service_name, price, appointment_date, appointment_time, status, notes, created_at FROM bookings ORDER BY appointment_date DESC, appointment_time DESC LIMIT 2000`);
  const header = 'id,customer_name,phone,service_name,price,appointment_date,appointment_time,status,notes,created_at';
  const cell = csvCell;
  const lines = r.rows.map(b => [b.id, b.customer_name, b.phone, b.service_name, b.price, b.appointment_date, String(b.appointment_time).slice(0, 5), b.status, b.notes, localStamp(b.created_at)].map(cell).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="bookings.csv"');
  res.send('\ufeff' + [header, ...lines].join('\r\n'));
}));

// —— Gallery public + admin ——
// Without an account the switches of the clients count
const openTo = key => (req, res, next) => currentUser(req).then(async u => {
  req.user = u || undefined;
  const who = u || { role: 'client', can: perms.listFor(perms.parse((await pool.query(`SELECT ${PERMS}`)).rows[0].perms), { role: 'client', id: '' }) };
  return blocked(who, key) ? res.status(403).json(perms.NO) : next();
}).catch(next);
app.get('/api/gallery', openTo('gallery'), asyncRoute(async (req, res) => {
  const r = await pool.query(`
    SELECT g.id, g.title, g.caption, g.image_url, COALESCE(g.media_type,'image') AS media_type, g.created_at,
           (SELECT COUNT(*)::int FROM gallery_likes l WHERE l.gallery_id = g.id) AS likes,
           (SELECT COUNT(*)::int FROM gallery_comments c WHERE c.gallery_id = g.id) AS comments
    FROM gallery g
    WHERE g.active = TRUE
    ORDER BY g.sort_order, g.created_at DESC
    LIMIT 80`);
  res.json(r.rows);
}));

app.get('/api/gallery/:id/comments', openTo('gallery'), asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const r = await pool.query(
    `SELECT id, author_name, body, created_at FROM gallery_comments WHERE gallery_id=$1 ORDER BY created_at DESC LIMIT 50`,
    [id]
  );
  res.json(r.rows);
}));

app.post('/api/gallery/:id/like', openTo('comment'), asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const key = cleanText(req.body.visitorKey || req.ip || 'anon', 80) || 'anon';
  const exists = await pool.query('SELECT 1 FROM gallery WHERE id=$1 AND active=TRUE', [id]);
  if (!exists.rowCount) return res.status(404).json({ error: 'Not found.' });
  await pool.query(
    `INSERT INTO gallery_likes(gallery_id, visitor_key) VALUES($1,$2) ON CONFLICT DO NOTHING`,
    [id, key]
  );
  const c = await pool.query('SELECT COUNT(*)::int AS n FROM gallery_likes WHERE gallery_id=$1', [id]);
  res.json({ likes: c.rows[0].n });
}));

app.post('/api/gallery/:id/comments', openTo('comment'), asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const body = cleanText(req.body.body, 500);
  // Prefer signed-in account name so clients never show as Guest
  let author = '';
  if (req.user) {
    author = cleanText(req.user.fullName || req.user.email || '', 60);
    if (!author) {
      const u = await pool.query('SELECT full_name, email FROM users WHERE id=$1', [req.user.id]);
      if (u.rowCount) author = cleanText(u.rows[0].full_name || u.rows[0].email || '', 60);
    }
  }
  if (!author) author = cleanText(req.body.authorName || '', 60);
  if (!author) author = 'Guest';
  const key = cleanText(req.body.visitorKey || (req.user && req.user.id) || '', 80);
  if (body.length < 1) return res.status(400).json({ error: 'Comment cannot be empty.' });
  const exists = await pool.query('SELECT 1 FROM gallery WHERE id=$1 AND active=TRUE', [id]);
  if (!exists.rowCount) return res.status(404).json({ error: 'Not found.' });
  const cid = makeId('GCM');
  const r = await pool.query(
    `INSERT INTO gallery_comments(id,gallery_id,visitor_key,author_name,body) VALUES($1,$2,$3,$4,$5)
     RETURNING id, author_name, body, created_at`,
    [cid, id, key, author, body]
  );
  res.status(201).json(r.rows[0]);
}));

app.get('/api/admin/gallery', need('pictures'), asyncRoute(async (req, res) => {
  // Never select media_data here — it is huge and only needed when streaming /api/media/:id
  const r = await pool.query(`
    SELECT g.id, g.title, g.caption, g.image_url, COALESCE(g.media_type,'image') AS media_type,
           g.mime_type, g.sort_order, g.active, g.created_at,
           (SELECT COUNT(*)::int FROM gallery_likes l WHERE l.gallery_id = g.id) AS likes,
           (SELECT COUNT(*)::int FROM gallery_comments c WHERE c.gallery_id = g.id) AS comments,
           (g.media_data IS NOT NULL) AS has_media
    FROM gallery g
    ORDER BY g.sort_order, g.created_at DESC`);
  res.json(r.rows);
}));

app.get('/api/media/:id', asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const r = await pool.query('SELECT media_data, mime_type, image_url FROM gallery WHERE id=$1 AND active=TRUE', [id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Not found.' });
  const row = r.rows[0];
  if (row.media_data) {
    res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Accept-Ranges', 'bytes');
    return res.send(row.media_data);
  }
  // Legacy disk path (may be gone after redeploy)
  if (row.image_url && row.image_url.startsWith('/uploads/')) {
    return res.status(404).json({ error: 'This file was lost after a server restart. Please upload it again.' });
  }
  return res.status(404).json({ error: 'Media missing. Please re-upload.' });
}));

app.get('/api/avatar/:userId', asyncRoute(async (req, res) => {
  const id = cleanText(req.params.userId, 30);
  const r = await pool.query('SELECT avatar_data, avatar_mime, avatar_url FROM users WHERE id=$1', [id]);
  if (!r.rowCount || !r.rows[0].avatar_data) return res.status(404).end();
  res.setHeader('Content-Type', r.rows[0].avatar_mime || 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(r.rows[0].avatar_data);
}));

app.post('/api/admin/gallery/upload', need('pictures'), uploadMiddleware, asyncRoute(async (req, res) => {
  if (!req.file || !req.file.buffer) return res.status(400).json({ error: 'Choose a photo or video.' });
  if (req.file.size > 25 * 1024 * 1024) return res.status(400).json({ error: 'File too large (max 25MB).' });
  const title = cleanText(req.body.title || '', 100);
  const caption = cleanText(req.body.caption || '', 300);
  const media_type = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
  const id = makeId('GAL');
  const image_url = '/api/media/' + id;
  await pool.query(
    `INSERT INTO gallery(id,title,caption,image_url,media_type,mime_type,media_data,sort_order,active)
     VALUES($1,$2,$3,$4,$5,$6,$7,0,TRUE)`,
    [id, title, caption, image_url, media_type, req.file.mimetype, req.file.buffer]
  );
  const r = await pool.query(
    `SELECT id, title, caption, image_url, media_type, created_at,
            (SELECT COUNT(*)::int FROM gallery_likes l WHERE l.gallery_id = $1) AS likes,
            (SELECT COUNT(*)::int FROM gallery_comments c WHERE c.gallery_id = $1) AS comments
     FROM gallery WHERE id=$1`,
    [id]
  );
  res.status(201).json(r.rows[0]);
}));

app.delete('/api/admin/gallery/:id', need('pictures'), asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const r = await pool.query(`DELETE FROM gallery WHERE id=$1 RETURNING id`, [id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Not found.' });
  res.json({ ok: true });
}));

app.post('/api/profile/avatar', requireAuth, uploadMiddleware, asyncRoute(async (req, res) => {
  if (!req.file || !req.file.buffer) return res.status(400).json({ error: 'Choose a photo.' });
  if (!req.file.mimetype.startsWith('image/')) return res.status(400).json({ error: 'Profile photo must be an image.' });
  if (req.file.size > 5 * 1024 * 1024) return res.status(400).json({ error: 'Photo max 5MB.' });
  const url = '/api/avatar/' + req.user.id + '?v=' + Date.now();
  await pool.query(
    'UPDATE users SET avatar_url=$1, avatar_data=$2, avatar_mime=$3, updated_at=NOW() WHERE id=$4',
    [url, req.file.buffer, req.file.mimetype, req.user.id]
  );
  const updated = await pool.query('SELECT id,email,full_name,phone,role,avatar_url FROM users WHERE id=$1', [req.user.id]);
  res.json(updated.rows[0]);
}));

// ---- Offers and news ----
const POST_COLS = `p.id, p.kind, p.title, p.body, p.service_id, p.offer_price, p.starts_on, p.ends_on, p.created_at,
  s.name AS service_name, s.price AS service_price, s.active AS service_active,
  CASE WHEN p.image_data IS NULL THEN '' ELSE '/api/posts/' || p.id || '/image?v=' || FLOOR(EXTRACT(EPOCH FROM p.updated_at))::bigint END AS image_url`;
app.get('/api/posts', unless('news'), asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT ${POST_COLS}, EXISTS (SELECT 1 FROM post_views v WHERE v.post_id=p.id AND v.user_id=$2) AS seen
    FROM posts p LEFT JOIN services s ON s.id=p.service_id WHERE ${POST_LIVE} ORDER BY p.starts_on DESC, p.created_at DESC LIMIT 60`, [salonNow().today, req.user.id]);
  res.json(r.rows);
}));
app.get('/api/posts/:id/image', requireAuth, asyncRoute(async (req, res) => {
  const r = await pool.query('SELECT image_data, image_mime FROM posts WHERE id=$1', [cleanText(req.params.id, 30)]);
  if (!r.rowCount || !r.rows[0].image_data) return res.status(404).end();
  res.setHeader('Content-Type', r.rows[0].image_mime);
  res.setHeader('Cache-Control', 'private, max-age=604800');
  res.send(r.rows[0].image_data);
}));
app.post('/api/posts/seen', requireAuth, asyncRoute(async (req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).slice(0, 60).map(x => cleanText(x, 30));
  if (ids.length && req.user.role !== 'admin') await pool.query('INSERT INTO post_views(post_id,user_id) SELECT id,$2 FROM posts WHERE id = ANY($1) ON CONFLICT DO NOTHING', [ids, req.user.id]);
  res.json({ ok: true });
}));
app.get('/api/admin/posts', need('offers'), asyncRoute(async (req, res) => {
  const now = salonNow();
  const r = await pool.query(`SELECT ${POST_COLS}, p.active,
      CASE WHEN NOT p.active THEN 'stopped' WHEN p.starts_on > $1::date THEN 'waiting' WHEN p.ends_on < $1::date THEN 'ended' ELSE 'live' END AS state,
      (SELECT COUNT(*)::int FROM post_views v JOIN users u ON u.id=v.user_id AND u.role='client' WHERE v.post_id=p.id) AS seen_by,
      (SELECT COUNT(*)::int FROM bookings b WHERE b.offer_id=p.id AND b.status <> 'Cancelled') AS booked
    FROM posts p LEFT JOIN services s ON s.id=p.service_id ORDER BY p.created_at DESC LIMIT 200`, [now.today]);
  const c = await pool.query("SELECT COUNT(*)::int AS n FROM users WHERE role='client'");
  res.json({ today: now.today, clients: c.rows[0].n, posts: r.rows });
}));
async function savePost(req, res) {
  const id = req.params.id ? cleanText(req.params.id, 30) : null;
  const kind = req.body.kind === 'offer' ? 'offer' : 'news';
  const title = cleanText(req.body.title, 80), body = cleanText(req.body.body, 1000);
  const starts = cleanText(req.body.starts_on, 10), ends = cleanText(req.body.ends_on, 10) || null;
  const serviceId = kind === 'offer' ? cleanText(req.body.service_id, 80) || null : null;
  let price = null;
  if (title.length < 3) return res.status(400).json({ error: 'Write a title of at least 3 letters.' });
  if (!validDate(starts)) return res.status(400).json({ error: 'Choose the first day.' });
  if (ends && (!validDate(ends) || ends < starts)) return res.status(400).json({ error: 'The last day must be on or after the first day.' });
  if (kind === 'offer' && !ends) return res.status(400).json({ error: 'An offer needs a last day.' });
  if (serviceId) {
    const s = await pool.query('SELECT price FROM services WHERE id=$1', [serviceId]);
    if (!s.rowCount) return res.status(400).json({ error: 'Choose the service again.' });
    price = Number(req.body.offer_price);
    if (String(req.body.offer_price ?? '').trim() === '' || !Number.isInteger(price) || price < 0) return res.status(400).json({ error: 'Write the offer price in whole numbers.' });
    if (price >= s.rows[0].price) return res.status(400).json({ error: `The offer price must be lower than the normal price, ${s.rows[0].price}.` });
  }
  if (req.file && !/^image\/(jpeg|png|webp|gif)$/.test(req.file.mimetype)) return res.status(400).json({ error: 'Choose a photo (JPG or PNG).' });
  if (req.file && req.file.size > 5 * 1024 * 1024) return res.status(400).json({ error: 'That photo is too big. Choose one under 5 MB.' });
  const vals = [kind, title, body, serviceId, price, starts, ends];
  let out = id;
  if (id) {
    const r = await pool.query('UPDATE posts SET kind=$1,title=$2,body=$3,service_id=$4,offer_price=$5,starts_on=$6,ends_on=$7,updated_at=NOW() WHERE id=$8 RETURNING id', [...vals, id]);
    if (!r.rowCount) return res.status(404).json({ error: 'It was already deleted.' });
  } else {
    out = makeId('PST');
    await pool.query('INSERT INTO posts(kind,title,body,service_id,offer_price,starts_on,ends_on,id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [...vals, out]);
  }
  if (req.file) await pool.query('UPDATE posts SET image_data=$1,image_mime=$2 WHERE id=$3', [req.file.buffer, req.file.mimetype, out]);
  else if (req.body.no_image === '1') await pool.query("UPDATE posts SET image_data=NULL,image_mime='' WHERE id=$1", [out]);
  if (req.body.alert === '1' && starts <= salonNow().today) {
    const all = await pool.query("SELECT DISTINCT p.user_id FROM push_subs p JOIN users u ON u.id=p.user_id AND u.role='client'");
    push(all.rows.map(x => x.user_id), { title: kind === 'offer' ? `Offer: ${title}` : title, body: body.slice(0, 140) || 'Open the app to see it.', tab: 'news' });
  }
  res.status(id ? 200 : 201).json({ ok: true, id: out });
}
app.post('/api/admin/posts', need('offers'), uploadMiddleware, asyncRoute(savePost));
app.post('/api/admin/posts/:id', need('offers'), uploadMiddleware, asyncRoute(savePost));
app.patch('/api/admin/posts/:id', need('offers'), asyncRoute(async (req, res) => {
  if (typeof req.body.active !== 'boolean') return res.status(400).json({ error: 'Nothing to change.' });
  const r = await pool.query('UPDATE posts SET active=$1 WHERE id=$2 RETURNING id', [req.body.active, cleanText(req.params.id, 30)]);
  if (!r.rowCount) return res.status(404).json({ error: 'It was already deleted.' });
  res.json({ ok: true });
}));
app.delete('/api/admin/posts/:id', need('offers'), asyncRoute(async (req, res) => {
  await pool.query('DELETE FROM posts WHERE id=$1', [cleanText(req.params.id, 30)]);
  res.json({ ok: true });
}));

app.get('/api/reviews', openTo('reviews'), asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT id, customer_name, rating, comment, created_at FROM reviews WHERE approved=TRUE ORDER BY created_at DESC LIMIT 40`);
  res.json(r.rows);
}));

// Completed visits by this person that have no review yet
app.get('/api/my/reviewable', unless('reviews'), asyncRoute(async (req, res) => {
  const r = await pool.query(
    `SELECT b.id, b.service_name, b.appointment_date FROM bookings b
     WHERE b.user_id=$1 AND b.status='Completed' AND NOT EXISTS (SELECT 1 FROM reviews v WHERE v.booking_id=b.id)
     ORDER BY b.appointment_date DESC LIMIT 20`, [req.user.id]);
  res.json(r.rows);
}));

app.post('/api/reviews', unless('reviews'), asyncRoute(async (req, res) => {
  const rating = Number(req.body.rating);
  const comment = cleanText(req.body.comment, 500);
  const bookingId = cleanText(req.body.bookingId || '', 30);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return res.status(400).json({ error: 'Rating must be 1–5.' });
  const visit = await pool.query("SELECT id FROM bookings WHERE id=$1 AND user_id=$2 AND status='Completed'", [bookingId, req.user.id]);
  if (!visit.rowCount) return res.status(403).json({ error: 'You can review a service after your visit is completed.' });
  const done = await pool.query('SELECT 1 FROM reviews WHERE booking_id=$1', [bookingId]);
  if (done.rowCount) return res.status(409).json({ error: 'You already reviewed this visit. Thank you!' });
  const r = await pool.query(
    `INSERT INTO reviews(id,booking_id,user_id,customer_name,rating,comment,approved) VALUES($1,$2,$3,$4,$5,$6,FALSE)
     ON CONFLICT DO NOTHING RETURNING id,rating,comment,created_at`,
    [makeId('REV'), bookingId, req.user.id, req.user.fullName || 'Client', rating, comment]
  );
  if (!r.rowCount) return res.status(409).json({ error: 'You already reviewed this visit. Thank you!' });
  res.status(201).json({ ...r.rows[0], message: 'Thank you! Your review will appear after approval.' });
}));

app.get('/api/admin/reviews', need('answer'), asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT * FROM reviews ORDER BY created_at DESC LIMIT 100`);
  res.json(r.rows);
}));

app.patch('/api/admin/reviews/:id', need('answer'), asyncRoute(async (req, res) => {
  const approved = !!req.body.approved;
  const r = await pool.query(`UPDATE reviews SET approved=$1 WHERE id=$2 RETURNING *`, [approved, cleanText(req.params.id, 30)]);
  if (!r.rowCount) return res.status(404).json({ error: 'Not found.' });
  res.json(r.rows[0]);
}));

// —— Staff: service specialists + admins ——
app.get('/api/admin/staff', requireAdmin, asyncRoute(async (req, res) => {
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_categories TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_services TEXT NOT NULL DEFAULT ''`);
  const r = await pool.query(
    `SELECT id, email, full_name, phone, role,
            COALESCE(staff_categories,'') AS staff_categories,
            COALESCE(staff_services,'') AS staff_services,
            avatar_url, (${ON_DUTY}) AS on_duty, created_at
     FROM users WHERE role IN ('admin','staff','reception')
     ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'reception' THEN 1 ELSE 2 END, full_name, created_at`
  );
  const cats = await pool.query(`SELECT DISTINCT category FROM services WHERE active=TRUE ORDER BY category`);
  const svcs = await pool.query(`SELECT id, category, name FROM services WHERE active=TRUE ORDER BY category, name`);
  res.json({
    people: r.rows,
    categories: cats.rows.map(x => x.category),
    services: svcs.rows
  });
}));

app.post('/api/admin/staff/assign', requireAdmin, asyncRoute(async (req, res) => {
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_categories TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS staff_services TEXT NOT NULL DEFAULT ''`);
  try { await pool.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check`); } catch (e) {}
  try { await pool.query(`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('client','admin','staff','reception'))`); } catch (e) {}

  const person = await findUser(req.body.email);
  const role = cleanText(req.body.role || 'staff', 20);
  let categories = req.body.categories;
  let serviceIds = req.body.services;
  if (typeof categories === 'string') categories = categories.split(',').map(x => x.trim()).filter(Boolean);
  if (typeof serviceIds === 'string') serviceIds = serviceIds.split(',').map(x => x.trim()).filter(Boolean);
  if (!Array.isArray(categories)) categories = [];
  if (!Array.isArray(serviceIds)) serviceIds = [];
  if (role === 'reception') categories = serviceIds = []; // only workers serve clients
  categories = categories.map(c => cleanText(String(c), 60)).filter(Boolean);
  serviceIds = serviceIds.map(c => cleanText(String(c), 50)).filter(Boolean);

  if (!person) return res.status(404).json({ error: 'No account with that phone number or email. They must create an account first, then you assign them.' });
  if (person.id === req.user.id && role !== 'admin') return res.status(400).json({ error: 'You cannot remove your own owner access.' });
  if (!['staff', 'admin', 'reception'].includes(role)) return res.status(400).json({ error: 'Choose worker, receptionist or owner.' });
  if (person.role === 'admin' && role !== 'admin') {
    const admins = await pool.query("SELECT COUNT(*)::int AS c FROM users WHERE role='admin'");
    if (admins.rows[0].c <= 1) return res.status(400).json({ error: 'Keep at least one owner.' });
  }
  if (role === 'staff' && !categories.length && !serviceIds.length) {
    return res.status(400).json({ error: 'Choose at least one service category or specific service.' });
  }
  const catStr = categories.join(', ');
  const svcStr = serviceIds.join(',');
  const r = await pool.query(
    `UPDATE users SET role=$1, staff_categories=$2, staff_services=$3, updated_at=NOW() WHERE id=$4
     RETURNING id, email, full_name, phone, role, staff_categories, staff_services`,
    [role, catStr, svcStr, person.id]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'No user with that email. They must create an account first, then you assign them.' });
  // The new job goes into their chat, and their open app changes by itself
  const names = (await pool.query('SELECT name FROM services WHERE id = ANY($1) ORDER BY name', [serviceIds])).rows.map(x => x.name), work = [...categories, ...names].join(', ');
  const place = (await pool.query("SELECT value FROM salon_settings WHERE key='salon_name'")).rows[0]?.value || salon.name, hello = `Hello ${person.full_name || ''}`.trim();
  if (person.role !== role) {
    await perms.forget(pool, person.id);
    const text = role === 'staff' ? `${hello}, welcome to the team! You are now a worker at ${place}. Your services: ${work}. Open the app to see My work and Bookings. When you arrive, tap "I am here". Then take the first client in the queue.`
      : role === 'reception' ? `${hello}, welcome to the team! You are now the receptionist at ${place}. Open the app to confirm bookings, look after the queue and confirm payments.${work ? ` You also do: ${work}.` : ''}`
      : `${hello}, you now have owner access at ${place}.`;
    if (role === 'admin') push([person.id], { title: 'Your new position', body: text, tab: 'overview' });
    else await tellClient({ id: null, user_id: person.id }, 'Your new position', text, 'messages');
  } else if (role !== 'admin' && (person.staff_categories !== catStr || person.staff_services !== svcStr)) await tellClient({ id: null, user_id: person.id }, 'Your services changed', work ? `Your services at ${place} are now: ${work}.` : `You no longer have services of your own at ${place}.`, 'messages');
  res.json(r.rows[0]);
}));

app.patch('/api/admin/staff/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  let categories = req.body.categories;
  if (typeof categories === 'string') categories = categories.split(',').map(x => x.trim()).filter(Boolean);
  if (!Array.isArray(categories)) categories = [];
  categories = categories.map(c => cleanText(String(c), 60)).filter(Boolean);
  const catStr = categories.join(', ');
  const r = await pool.query(
    `UPDATE users SET staff_categories=$1, updated_at=NOW() WHERE id=$2 AND role IN ('staff','admin','reception')
     RETURNING id, email, full_name, role, staff_categories`,
    [catStr, id]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'Staff member not found.' });
  res.json(r.rows[0]);
}));

app.post('/api/admin/staff/promote', requireAdmin, asyncRoute(async (req, res) => {
  // legacy: promote to admin
  const email = cleanText(req.body.email, 200).toLowerCase();
  if (!validEmail(email)) return res.status(400).json({ error: 'Valid email required.' });
  const r = await pool.query(
    `UPDATE users SET role='admin', updated_at=NOW() WHERE email=$1 RETURNING id,email,full_name,role,staff_categories`,
    [email]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'No user with that email. They must sign up first.' });
  res.json(r.rows[0]);
}));

app.post('/api/admin/staff/demote', requireAdmin, asyncRoute(async (req, res) => {
  const id = cleanText(req.body.userId, 30);
  if (id === req.user.id) return res.status(400).json({ error: 'You cannot remove yourself.' });
  const target = await pool.query(`SELECT role FROM users WHERE id=$1`, [id]);
  if (!target.rowCount) return res.status(404).json({ error: 'User not found.' });
  if (target.rows[0].role === 'admin') {
    const admins = await pool.query(`SELECT COUNT(*)::int AS c FROM users WHERE role='admin'`);
    if (admins.rows[0].c <= 1) return res.status(400).json({ error: 'Keep at least one admin.' });
  }
  await books.beforeLeaving(id);
  await perms.forget(pool, id);
  const r = await pool.query(
    `UPDATE users SET role='client', staff_categories='', staff_services='', duty_since=NULL, updated_at=NOW() WHERE id=$1 AND role IN ('admin','staff','reception')
     RETURNING id,email,role`,
    [id]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'Staff not found.' });
  await pool.query("UPDATE bookings SET worker_id=NULL, worker_asked=FALSE WHERE worker_id=$1 AND status IN ('Requested','Confirmed') AND COALESCE(queue_state,'waiting')='waiting'", [id]); // their open work goes back to the others
  await tellClient({ id: null, user_id: id }, 'Your position changed', 'You are no longer on the staff list. Your account is a client account again, and you can still book with us.', 'messages');
  res.json(r.rows[0]);
}));

// ---- Single days the salon is closed ----
app.get('/api/admin/closed-dates', requireAdmin, asyncRoute(async (req, res) => {
  res.json((await pool.query('SELECT day, note FROM closed_dates WHERE day >= $1::date ORDER BY day', [salonNow().today])).rows);
}));
app.post('/api/admin/closed-dates', requireAdmin, asyncRoute(async (req, res) => {
  const from = cleanText(req.body.from, 10), to = cleanText(req.body.to, 10) || from, note = cleanText(req.body.note, 60);
  if (!validDate(from) || !validDate(to) || from < salonNow().today) return res.status(400).json({ error: 'Choose a day that has not passed.' });
  const n = (Date.parse(to) - Date.parse(from)) / DAY;
  if (n < 0 || n > 60) return res.status(400).json({ error: 'The last day must be after the first day, at most 60 days later.' });
  await pool.query("INSERT INTO closed_dates(day,note) SELECT d::date, $3 FROM generate_series($1::date, $2::date, '1 day') d ON CONFLICT(day) DO UPDATE SET note=EXCLUDED.note", [from, to, note]);
  const b = await pool.query("SELECT COUNT(*)::int AS n FROM bookings WHERE appointment_date BETWEEN $1 AND $2 AND status IN ('Requested','Confirmed')", [from, to]);
  res.status(201).json({ ok: true, booked: b.rows[0].n });
}));
app.delete('/api/admin/closed-dates/:day', requireAdmin, asyncRoute(async (req, res) => {
  const day = cleanText(req.params.day, 10);
  if (validDate(day)) await pool.query('DELETE FROM closed_dates WHERE day=$1', [day]);
  res.json({ ok: true });
}));

// ---- At work or not ----
async function setDuty(id, on) {
  const r = await pool.query(`UPDATE users SET duty_since = CASE WHEN $2 THEN NOW() ELSE NULL END WHERE id=$1 AND role IN ('admin','staff','reception') RETURNING id, full_name, ${ON_DUTY} AS on_duty`, [id, on]);
  return r.rows[0];
}
app.patch('/api/my/duty', unless('duty'), asyncRoute(async (req, res) => {
  const u = await setDuty(req.user.id, req.body.on === true);
  if (!u) return res.status(403).json({ error: 'Only workers can do this.' });
  if (req.user.role === 'staff') push(await deskIds(), { title: u.on_duty ? `${u.full_name} is here` : `${u.full_name} has left`, body: u.on_duty ? 'At work now.' : 'Not at work now.', tab: 'queue', tag: 'duty-' + u.id });
  res.json({ onDuty: u.on_duty });
}));
app.patch('/api/desk/team/:id/duty', need('duty'), asyncRoute(async (req, res) => {
  const u = await setDuty(cleanText(req.params.id, 30), req.body.on === true);
  if (!u) return res.status(404).json({ error: 'Worker not found.' });
  res.json({ onDuty: u.on_duty });
}));

// ---- The queue ----
// Order: booked clients whose time has come, then walk-ins as they arrived, then booked clients who came early.
// Moving someone up or down gives them a fixed place (queue_key) between two others.
function queueRank(b, now) {
  if (b.queue_key != null) return b.queue_key;
  const mins = toMins(b.appointment_time);
  if (!b.walk_in && b.appointment_date < now.today) return mins - 1440;
  if (!b.walk_in && mins <= now.mins) return mins;
  if (!b.walk_in) return 20000 + mins;
  return 10000 + (new Date(b.arrived_at).getTime() - now.midnight) / 60000;
}
async function queueRows(q = pool) {
  const now = salonNow();
  now.midnight = Date.now() - now.mins * 60000 - (Date.now() % 60000);
  const r = await q.query(`SELECT b.id, b.user_id, b.customer_name, b.phone, b.service_id, b.service_name, b.duration, b.appointment_date, b.appointment_time, b.status, b.notes, b.worker_id, b.worker_asked,
      b.walk_in, b.queue_state, b.queue_key, b.queue_told, b.nags, b.arrived_at, b.served_at, b.work_done_at, b.finished_at, b.updated_at, b.taken_at, b.price, ${books.PAID} AS paid, ${books.WAITING} AS sent, w.full_name AS worker_name
    FROM bookings b LEFT JOIN users w ON w.id=b.worker_id
    WHERE (b.appointment_date=$1 AND (b.status='Confirmed' OR b.status='Requested' OR (b.status='Completed' AND b.queue_state='done')))
       OR (b.queue_state='waiting' AND b.status='Confirmed' AND b.arrived_at > NOW() - INTERVAL '16 hours') OR (b.queue_state='serving' AND b.status='Confirmed')
    ORDER BY b.appointment_time, b.created_at`, [now.today]);
  // A confirmed booking for today is in the queue at once. `here` says that the person has really arrived.
  const waiting = r.rows.filter(b => b.status === 'Confirmed' && (!b.queue_state || b.queue_state === 'waiting')).map(b => ({ ...b, here: b.queue_state === 'waiting', rank: queueRank(b, now) }))
    .sort((a, b) => a.rank - b.rank || (b.here - a.here) || new Date(a.arrived_at || 0) - new Date(b.arrived_at || 0) || (a.id < b.id ? -1 : 1));
  // Only people who wait for the same worker, or for anyone, are really in front
  waiting.forEach((b, i) => { b.no = i + 1; b.before = waiting.slice(0, i).filter(x => !x.worker_id || !b.worker_id || x.worker_id === b.worker_id).length; });
  return {
    now, waiting,
    asks: r.rows.filter(b => b.status === 'Requested'),
    serving: r.rows.filter(b => b.queue_state === 'serving' && b.status === 'Confirmed').sort((a, b) => new Date(a.served_at) - new Date(b.served_at)),
    done: r.rows.filter(b => b.queue_state === 'done').sort((a, b) => new Date(b.finished_at) - new Date(a.finished_at))
  };
}
// The queue of a coming day is simply the order of the times
const COMING = `SELECT b.id, b.user_id, b.customer_name, b.phone, b.service_id, b.service_name, b.duration, b.appointment_date, b.appointment_time, b.notes, b.worker_id, b.worker_asked, w.full_name AS worker_name, s.category,
    ROW_NUMBER() OVER (PARTITION BY b.appointment_date ORDER BY b.appointment_time, b.created_at, b.id)::int AS no
  FROM bookings b LEFT JOIN users w ON w.id=b.worker_id LEFT JOIN services s ON s.id=b.service_id
  WHERE b.status='Confirmed' AND b.appointment_date > $1::date AND b.appointment_date <= $1::date + 30 ORDER BY b.appointment_date, no`;
async function placeOf(b) {
  const today = salonNow().today, day = String(b.appointment_date).slice(0, 10);
  if (day < today) return 0;
  const list = day === today ? (await queueRows()).waiting : (await pool.query(COMING, [today])).rows;
  return list.find(x => x.id === b.id)?.no || 0;
}
// Tells people once when nobody is left in front of them
function tellNext() {
  (async () => {
    const { waiting, now } = await queueRows();
    for (const b of waiting.filter(x => x.before === 0 && !x.queue_told && (x.here || toMins(x.appointment_time) - now.mins <= 30))) {
      const r = await pool.query("UPDATE bookings SET queue_told=TRUE WHERE id=$1 AND NOT queue_told AND status='Confirmed' AND COALESCE(queue_state,'waiting')='waiting'", [b.id]);
      if (r.rowCount && b.user_id) push([b.user_id], { title: 'You are next', body: `Please stay close. ${b.service_name} is coming up.`, tab: 'home' });
    }
  })().catch(e => console.warn('Queue:', e.message));
}
const slim = ({ queue_key, rank, queue_told, ...b }) => b;
app.get('/api/desk/queue', need('queue', 'bookings'), asyncRoute(async (req, res) => {
  const q = await queueRows(), open = allowed(req.user, 'phones'), slimmer = b => open ? slim(b) : { ...slim(b), phone: '' };
  const team = await pool.query(`SELECT id, full_name AS name, avatar_url, role, staff_categories, staff_services, ${ON_DUTY} AS on_duty FROM users WHERE ${SERVES} ORDER BY full_name`), busy = await busySpans(pool);
  await care.withAllergies([...q.asks, ...q.waiting, ...q.serving, ...q.done], req.user);
  res.json({
    today: q.now.today, mins: q.now.mins,
    asks: q.asks.map(slimmer), coming: (await pool.query(COMING, [q.now.today])).rows.map(b => open ? b : { ...b, phone: '' }), waiting: q.waiting.map(slimmer), serving: q.serving.map(slimmer), done: q.done.map(slimmer),
    now: Date.now(),
    team: team.rows.map(u => ({ id: u.id, name: u.name || 'Worker', avatarUrl: u.avatar_url || '', onDuty: u.on_duty, cats: listOf(u.staff_categories), svcs: listOf(u.staff_services), spans: busy.filter(b => b.worker === u.id && b.date === q.now.today).map(b => [b.from, b.to]), with: q.serving.filter(b => b.worker_id === u.id && !b.work_done_at).map(b => b.customer_name), job: (b => b ? { client: b.customer_name, service: b.service_name, since: b.served_at, plan: b.duration } : null)(q.serving.find(b => b.worker_id === u.id && !b.work_done_at)) }))
  });
}));
async function addToQueue({ userId = null, name, phone = '', svc, workerId = null, price, offer = null }) {
  const now = salonNow(), id = 'PB-' + crypto.randomBytes(5).toString('hex').toUpperCase();
  await pool.query(`INSERT INTO bookings(id,user_id,customer_name,phone,service_id,service_name,price,duration,appointment_date,appointment_time,status,full_price,offer_id,worker_id,worker_asked,walk_in,queue_state,arrived_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Confirmed',$11,$12,$13,$14,TRUE,'waiting',NOW())`, [id, userId, name, phone, svc.id, svc.name, price, svc.duration, now.today, toTime(now.mins), offer ? svc.price : null, offer ? offer.id : null, workerId, !!workerId]);
  return id;
}
const announceId = async (id, except) => announce((await pool.query('SELECT * FROM bookings WHERE id=$1', [id])).rows[0], { title: 'Someone is waiting', except });
async function pickForQueue(body) {
  const r = await pool.query('SELECT id,name,category,price,duration FROM services WHERE id=$1 AND active=TRUE', [cleanText(body.service, 80)]);
  if (!r.rowCount) return { error: 'Choose a service.' };
  const svc = r.rows[0], workerId = cleanText(body.worker, 30) || null;
  if (workerId) {
    const w = (await workersFor(pool, svc)).find(x => x.id === workerId), now = salonNow();
    if (!w) return { error: 'That person does not offer this service.' };
    const c = clashIn(await busySpans(pool), workerId, now.today, now.mins, Number(svc.duration));
    if (c) return { error: clashText(w.name, c) };
  }
  const offer = (await liveOffers(pool, salonNow().today)).get(svc.id) || null;
  return { svc, workerId, offer, price: offer ? offer.offer_price : svc.price };
}
app.post('/api/desk/walkins', need('walkins'), asyncRoute(async (req, res) => {
  const name = cleanText(req.body.name, 100), phone = cleanText(req.body.phone, 30).replace(/[\s()-]/g, '');
  if (name.length < 2) return res.status(400).json({ error: 'Write the name.' });
  if (phone && !normPhone(phone)) return res.status(400).json({ error: 'That phone number is not complete. You can also leave it empty.' });
  const p = await pickForQueue(req.body);
  if (p.error) return res.status(400).json({ error: p.error });
  // If this phone already has an account, the visit shows in that client's app too
  const known = phone ? await pool.query("SELECT id FROM users WHERE phone_norm=$1 AND role='client'", [normPhone(phone)]) : { rows: [] };
  const id = await addToQueue({ ...p, name, phone, userId: known.rows[0]?.id || null });
  await announceId(id, req.user.id);
  tellNext();
  res.status(201).json({ ok: true, id, linked: !!known.rows.length });
}));

// Finishes a visit when the work is done and everything is paid, whichever comes last
async function completeVisit(id) {
  const n = (await pool.query(`UPDATE bookings b SET queue_state='done', status='Completed', finished_at=work_done_at, updated_at=NOW()
    WHERE id=$1 AND status='Confirmed' AND queue_state='serving' AND work_done_at IS NOT NULL AND price <= ${books.PAID} RETURNING *`, [id])).rows[0];
  if (!n) return null;
  await books.completed(n.id);
  await tellStatus(n);
  await care.visited(n.id).catch(e => console.error('Reward:', e.message));
  tellNext();
  return n;
}
books.hooks.paid = completeVisit;

async function queueStep(b, step, body) {
  const set = (sql, vals = []) => pool.query(`UPDATE bookings SET ${sql}, updated_at=NOW() WHERE id=$1 RETURNING *`, [b.id, ...vals]).then(r => r.rows[0]);
  if (step === 'arrive') {
    if (b.queue_state || !['Requested', 'Confirmed'].includes(b.status)) return { error: 'This person is already in the queue.' };
    const n = await set("queue_state='waiting', arrived_at=NOW(), status='Confirmed', queue_told=FALSE");
    if (b.status === 'Requested') await announce(n);
    else push([n.worker_id], { title: 'Your client is here', body: `${n.customer_name}: ${n.service_name}`, tab: 'work' });
    return n;
  }
  if (step === 'serve') {
    if (b.status !== 'Confirmed' || !(b.queue_state === 'waiting' || (!b.queue_state && b.appointment_date === salonNow().today))) return { error: 'This person is not in the queue today.' };
    const worker = body.worker === undefined ? b.worker_id : cleanText(body.worker, 30) || null;
    if (worker && !(await pool.query("SELECT 1 FROM users WHERE id=$1 AND role IN ('admin','staff')", [worker])).rowCount) return { error: 'Choose one of your workers.' };
    const n = await set("queue_state='serving', served_at=NOW(), work_done_at=NULL, arrived_at=COALESCE(arrived_at, NOW()), worker_asked = worker_asked AND worker_id IS NOT DISTINCT FROM $2, worker_id=$2", [worker]);
    const who = await workerName(pool, worker);
    if (n.user_id) push([n.user_id], { title: 'It is your turn', body: `${n.service_name}${who ? ` with ${who}` : ''}. Please come in.`, tab: 'home' });
    const owed = await books.owed(n.id);
    if (owed > 0) push(await deskIds(body.by, 'pay'), { title: 'Confirm payment', body: `${n.customer_name}: ${n.service_name}, ${salon.currency} ${owed.toLocaleString('en-KE')}`, tab: 'queue', tag: 'pay-' + n.id, loud: true });
    if (body.by !== worker) push([worker], { title: 'Your next client', body: `${n.customer_name}: ${n.service_name}`, tab: 'work' });
    return n;
  }
  if (step === 'finish') {
    if (b.queue_state !== 'serving') return { error: 'This person is not being served.' };
    const owed = await books.owed(b.id);
    // Without the payment a service can't be completed. The worker can still say that the work is done.
    if (owed > 0 && !body.worker_did) return { error: 'Confirm the payment first. Then the service can be completed.' };
    const n = await set('work_done_at=COALESCE(work_done_at, NOW())');
    if (await completeVisit(b.id)) return n;
    push(await deskIds(null, 'pay'), { title: 'Confirm payment', body: `${n.customer_name} is finished: ${n.service_name}, ${salon.currency} ${owed.toLocaleString('en-KE')}`, tab: 'queue', tag: 'pay-' + n.id, loud: true });
    return { ...n, waitingPay: true };
  }
  if (step === 'back') { // one step back, for a wrong tap
    if (b.queue_state === 'serving') return set("queue_state='waiting', served_at=NULL, work_done_at=NULL");
    if (b.queue_state === 'waiting' && !b.walk_in) return set('queue_state=NULL, arrived_at=NULL, queue_key=NULL, queue_told=FALSE');
    return { error: 'This cannot be changed back.' };
  }
  if (step === 'left') {
    if (b.queue_state !== 'waiting') return { error: 'This person is not waiting.' };
    return set("queue_state=NULL, status='Cancelled'");
  }
  if (step === 'up' || step === 'down') {
    const { waiting } = await queueRows(), i = waiting.findIndex(x => x.id === b.id), j = step === 'up' ? i - 1 : i + 1;
    if (i < 0 || !waiting[j]) return b;
    const near = waiting[j].rank, far = waiting[step === 'up' ? j - 1 : j + 1]?.rank;
    const key = far === undefined ? near + (step === 'up' ? -1 : 1) : (near + far) / 2;
    if (far === near || key === near) { // no room between two equal places: give the whole line fresh places
      const order = waiting.map(x => x.id); order.splice(j, 0, order.splice(i, 1)[0]);
      await pool.query('UPDATE bookings SET queue_key = x.n FROM UNNEST($1::text[]) WITH ORDINALITY AS x(id, n) WHERE bookings.id = x.id', [order]);
      return b;
    }
    return set('queue_key=$2', [key]);
  }
  return { error: 'Unknown step.' };
}
app.patch('/api/desk/queue/:id', need('queue'), asyncRoute(async (req, res) => {
  const f = await pool.query('SELECT * FROM bookings WHERE id=$1', [cleanText(req.params.id, 30)]);
  if (!f.rowCount) return res.status(404).json({ error: 'Booking not found.' });
  const step = cleanText(req.body.step, 10);
  if (step === 'arrive' && f.rows[0].status === 'Requested' && !allowed(req.user, 'confirm')) return res.status(403).json(perms.NO);
  if (step === 'serve') return res.status(403).json({ error: 'Only the worker can start, in their own app.' });
  if (step === 'finish' && req.user.role !== 'admin') return res.status(403).json({ error: 'Only the worker can finish, in their own app.' });
  const out = await queueStep(f.rows[0], step, { by: req.user.id });
  if (out.error) return res.status(409).json({ error: out.error });
  tellNext();
  res.json({ ok: true });
}));

// ---- A worker's own page: only the work given to them. The phone number shows only when the owner allows it ----
app.get('/api/my/work', requireAuth, asyncRoute(async (req, res) => {
  if (!req.user.serves) return res.status(403).json({ error: 'Only for workers.' });
  const now = salonNow();
  const [q, next, me] = await Promise.all([queueRows(),
    pool.query("SELECT id, user_id, customer_name, phone, service_name, duration, appointment_date, appointment_time, notes FROM bookings WHERE worker_id=$1 AND status='Confirmed' AND queue_state IS NULL AND appointment_date > $2::date ORDER BY appointment_date, appointment_time LIMIT 60", [req.user.id, now.today]),
    pool.query(`SELECT ${ON_DUTY} AS on_duty FROM users WHERE id=$1`, [req.user.id])]);
  const tel = b => req.user.role === 'admin' || allowed(req.user, 'phones') ? b.phone || '' : '';
  await care.withAllergies([...q.waiting, ...q.serving, ...q.done, ...next.rows].filter(b => b.worker_id === undefined || b.worker_id === req.user.id), req.user);
  const mine = l => l.filter(b => b.worker_id === req.user.id).map(b => ({ id: b.id, allergy: b.allergy || '', card: !!b.card, phone: tel(b), customer_name: b.customer_name, service_name: b.service_name, duration: b.duration, appointment_date: b.appointment_date, appointment_time: b.appointment_time, notes: b.notes, walk_in: b.walk_in, arrived_at: b.arrived_at, served_at: b.served_at, work_done_at: b.work_done_at, here: b.here, no: b.no, asked: b.worker_asked, paid: b.price <= b.paid }));
  res.json({ now: Date.now(), onDuty: me.rows[0].on_duty, waiting: mine(q.waiting), serving: mine(q.serving), done: mine(q.done), next: blocked(req.user, 'coming') ? [] : next.rows.map(({ user_id, ...b }) => ({ ...b, phone: tel(b) })) });
}));
app.patch('/api/my/work/:id', requireAuth, asyncRoute(async (req, res) => {
  const step = cleanText(req.body.step, 10);
  const f = await pool.query('SELECT * FROM bookings WHERE id=$1 AND worker_id=$2', [cleanText(req.params.id, 30), req.user.id]);
  if (!req.user.serves || !f.rowCount) return res.status(404).json({ error: 'This work is not yours any more.' });
  if (!['serve', 'finish'].includes(step)) return res.status(400).json({ error: 'Unknown step.' });
  let out;
  const c = await pool.connect();
  try {
    // One at a time, so two quick taps can never give a worker two clients
    await c.query('BEGIN');
    await c.query("SELECT pg_advisory_xact_lock(hashtext('salon-take'))");
    const busy = step === 'serve' ? (await c.query("SELECT customer_name FROM bookings WHERE worker_id=$1 AND status='Confirmed' AND queue_state='serving' AND work_done_at IS NULL AND id<>$2", [req.user.id, f.rows[0].id])).rows[0] : null;
    out = busy ? { error: `Finish ${busy.customer_name} first.` } : await queueStep(f.rows[0], step, { by: req.user.id, worker_did: true });
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  if (out.error) return res.status(409).json({ error: out.error });
  tellNext();
  res.json({ ok: true, waitingPay: !!out.waitingPay });
}));

// ---- Bookings a free worker can take, always the first one in the queue ----
async function ordersFor(q, user) {
  const u = (await q.query(`SELECT staff_categories, staff_services, ${ON_DUTY} AS on_duty FROM users WHERE id=$1`, [user.id])).rows[0];
  const cats = listOf(u.staff_categories), svcs = listOf(u.staff_services);
  const kind = new Map((await q.query('SELECT id, category FROM services')).rows.map(x => [x.id, x.category])), fits = b => cats.includes(kind.get(b.service_id)) || svcs.includes(b.service_id);
  const line = await queueRows(q), now = line.now.mins, seen = new Set((await q.query('SELECT booking_id FROM order_views WHERE user_id=$1', [user.id])).rows.map(x => x.booking_id));
  // The minutes this work takes: from now, or from its time if that comes later
  const span = b => { const a = b.here || b.appointment_date < line.now.today ? now : Math.max(now, toMins(b.appointment_time)); return [a, a + Number(b.duration)]; };
  const mine = line.waiting.filter(b => b.worker_id === user.id), busy = line.serving.find(b => b.worker_id === user.id && !b.work_done_at);
  const may = !blocked(user, 'take');
  const free = may ? line.waiting.filter(b => !b.worker_id && fits(b)) : [], clash = b => mine.some(m => span(m)[0] < span(b)[1] && span(b)[0] < span(m)[1]);
  // One client at a time: somebody they took, or who is here for them, comes first
  const hold = mine.find(b => b.taken_at || b.here);
  const first = u.on_duty && !busy && !hold ? free.find(b => !clash(b)) : null;
  const show = b => ({ id: b.id, no: b.no, customer_name: b.customer_name, service_name: b.service_name, duration: b.duration, appointment_date: b.appointment_date, appointment_time: b.appointment_time, notes: b.notes, walk_in: !!b.walk_in, here: !!b.here, arrived_at: b.arrived_at || null, asked: b.worker_asked, isNew: !seen.has(b.id) });
  const coming = blocked(user, 'coming') ? [] : (await q.query(COMING, [line.now.today])).rows.filter(b => b.worker_id === user.id || (may && !b.worker_id && (cats.includes(b.category) || svcs.includes(b.service_id))));
  return { onDuty: u.on_duty, busy: busy ? busy.customer_name : '', hold: hold ? hold.customer_name : '', take: first ? first.id : null, free: free.map(b => ({ ...show(b), clash: clash(b) })), mine: mine.map(show), coming: coming.map(b => ({ ...show(b), mine: b.worker_id === user.id })) };
}
const requireWorker = (req, res, next) => requireAuth(req, res, () => !req.user.serves ? res.status(403).json({ error: 'Only for workers.' }) : next());
app.get('/api/my/orders', requireWorker, asyncRoute(async (req, res) => res.json(await ordersFor(pool, req.user))));
app.post('/api/my/orders/seen', requireWorker, asyncRoute(async (req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).slice(0, 300).map(x => cleanText(x, 30));
  if (ids.length) await pool.query('INSERT INTO order_views(booking_id,user_id) SELECT id,$2 FROM bookings WHERE id = ANY($1) ON CONFLICT DO NOTHING', [ids, req.user.id]);
  res.json({ ok: true });
}));
app.post('/api/my/orders/:id/take', requireWorker, unless('take'), asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30), c = await pool.connect();
  let b, error;
  try {
    await c.query('BEGIN');
    // One worker at a time, so two people can never take the same client
    await c.query("SELECT pg_advisory_xact_lock(hashtext('salon-take'))");
    const o = await ordersFor(c, req.user), want = o.free.find(x => x.id === id);
    if (!want) error = 'Somebody else just took this one. Take the next one.';
    else if (!o.onDuty) error = 'Tap "I am here" first.';
    else if (o.busy) error = `Finish ${o.busy} first.`;
    else if (o.hold) error = `You already have ${o.hold}. Serve them first, or give them back.`;
    else if (o.take !== id) error = want.clash ? 'You already have a client at that time.' : `Take number ${o.free.find(x => x.id === o.take)?.no} first, so the queue stays fair.`;
    else {
      b = (await c.query('UPDATE bookings SET worker_id=$1, worker_asked=FALSE, taken_at=NOW(), updated_at=NOW() WHERE id=$2 AND worker_id IS NULL RETURNING *', [req.user.id, id])).rows[0];
      if (b) await c.query('INSERT INTO order_views(booking_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, req.user.id]);
      else error = 'Somebody else just took this one. Take the next one.';
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  if (error) return res.status(409).json({ error });
  await tellClient(b, 'Who will serve you', `${req.user.fullName || 'Your worker'} will serve you for ${b.service_name}.`, 'home');
  tellNext();
  res.json({ ok: true });
}));
app.post('/api/my/orders/:id/release', requireWorker, unless('giveback'), asyncRoute(async (req, res) => {
  const b = (await pool.query("UPDATE bookings SET worker_id=NULL, taken_at=NULL, updated_at=NOW() WHERE id=$1 AND worker_id=$2 AND NOT worker_asked AND status='Confirmed' AND COALESCE(queue_state,'waiting')='waiting' RETURNING *", [cleanText(req.params.id, 30), req.user.id])).rows[0];
  if (!b) return res.status(409).json({ error: 'You cannot give this one back. Please tell the desk.' });
  await announce(b, { title: 'A client needs a worker', except: req.user.id });
  res.json({ ok: true });
}));
// Calls again after 3, 6 and 9 minutes when a client waits and no worker has taken them
async function callAgain() {
  const { waiting, now } = await queueRows();
  for (const b of waiting.filter(x => !x.worker_id && x.nags < 3 && (x.here || toMins(x.appointment_time) <= now.mins))) {
    const since = Math.max(b.here ? new Date(b.arrived_at).getTime() : now.midnight + toMins(b.appointment_time) * 60000, b.nags ? 0 : new Date(b.updated_at).getTime());
    if (Date.now() - since < (b.nags + 1) * 3 * 60000) continue;
    const r = await pool.query('UPDATE bookings SET nags=nags+1 WHERE id=$1 AND nags=$2', [b.id, b.nags]);
    if (!r.rowCount) continue;
    await announce(b, { title: 'Still waiting for a worker', fresh: false });
    if (b.nags === 2) push(await deskIds(), { title: 'No worker has taken this client', body: `${b.customer_name}: ${b.service_name}`, tab: 'queue', tag: 'none-' + b.id, loud: true });
  }
}

// ---- The client's own place, and the poster at the door ----
app.get('/api/my/queue', unless('place'), asyncRoute(async (req, res) => {
  const { waiting, serving, now } = await queueRows(), me = x => x.user_id === req.user.id;
  const b = serving.find(x => me(x) && !x.work_done_at) || waiting.find(x => me(x) && x.here) || waiting.find(me);
  if (b) return res.json({ id: b.id, state: b.queue_state || 'booked', today: true, no: (b.before ?? 0) + 1, service: b.service_name, worker: b.worker_name || '', before: b.before ?? 0, time: b.walk_in ? '' : String(b.appointment_time).slice(0, 5), early: b.walk_in || b.appointment_date < now.today || toMins(b.appointment_time) <= now.mins ? '' : String(b.appointment_time).slice(0, 5) });
  const c = (await pool.query(COMING, [now.today])).rows.find(me);
  res.json(c ? { id: c.id, state: 'booked', today: false, no: c.no, service: c.service_name, worker: c.worker_name || '', before: c.no - 1, day: c.appointment_date, time: String(c.appointment_time).slice(0, 5) } : null);
}));
const sameDoor = async code => { const a = Buffer.from(await doorCode()), b = Buffer.from(String(code || '')); return a.length === b.length && crypto.timingSafeEqual(a, b); };
app.post('/api/queue/check', unless('join'), bookingLimiter, asyncRoute(async (req, res) => {
  if (!(await sameDoor(req.body.code))) return res.status(403).json({ error: 'This code is old. Please scan the poster at our door again, or ask at the desk.' });
  const q = await queueRows();
  res.json({ inQueue: [...q.waiting.filter(b => b.here), ...q.serving].some(b => b.user_id === req.user.id), booked: [...q.waiting.filter(b => !b.here), ...q.asks].filter(b => b.user_id === req.user.id).map(b => ({ id: b.id, service: b.service_name, time: String(b.appointment_time).slice(0, 5) })) });
}));
app.post('/api/queue/join', unless('join'), bookingLimiter, asyncRoute(async (req, res) => {
  if (!(await sameDoor(req.body.code))) return res.status(403).json({ error: 'This code is old. Please scan the poster at our door again, or ask at the desk.' });
  const q = await queueRows();
  if ([...q.waiting.filter(b => b.here), ...q.serving].some(b => b.user_id === req.user.id)) return res.status(409).json({ error: 'You are already in the queue.', code: 'already' });
  if (req.body.booking) {
    const f = await pool.query('SELECT * FROM bookings WHERE id=$1 AND user_id=$2 AND appointment_date=$3', [cleanText(req.body.booking, 30), req.user.id, q.now.today]);
    if (!f.rowCount) return res.status(404).json({ error: 'Booking not found.' });
    const out = await queueStep(f.rows[0], 'arrive', {});
    if (out.error) return res.status(409).json({ error: out.error });
    push(await deskIds(), { title: 'A booked client is here', body: `${out.customer_name}: ${out.service_name}`, tab: 'queue' });
  } else {
    const p = await pickForQueue(blocked(req.user, 'pick') ? { ...req.body, worker: '' } : req.body);
    if (p.error) return res.status(400).json({ error: p.error });
    const name = req.user.fullName || 'Client';
    await announceId(await addToQueue({ ...p, name, phone: req.user.phone || '', userId: req.user.id }));
    push(await deskIds(), { title: 'New person in the queue', body: `${name}: ${p.svc.name}`, tab: 'queue' });
  }
  tellNext();
  res.status(201).json({ ok: true });
}));
app.post('/api/my/queue/leave', requireAuth, asyncRoute(async (req, res) => {
  const r = await pool.query(`UPDATE bookings SET status = CASE WHEN walk_in THEN 'Cancelled' ELSE status END, queue_state=NULL, arrived_at = CASE WHEN walk_in THEN arrived_at ELSE NULL END, queue_key=NULL, queue_told=FALSE, updated_at=NOW()
    WHERE user_id=$1 AND queue_state='waiting' AND status='Confirmed' RETURNING customer_name, service_name`, [req.user.id]);
  if (r.rowCount) push(await deskIds(), { title: 'Left the queue', body: `${r.rows[0].customer_name}: ${r.rows[0].service_name}`, tab: 'queue' });
  tellNext();
  res.json({ ok: true });
}));
app.get('/api/admin/door', requireAdmin, asyncRoute(async (req, res) => {
  const site = `${req.protocol}://${req.get('host')}`;
  res.json({ ...qrOf(`${site}/?q=${await doorCode()}`), site: site.replace(/^https?:\/\//, '') });
}));
app.post('/api/admin/door/new', requireAdmin, asyncRoute(async (req, res) => {
  await pool.query("DELETE FROM app_secrets WHERE key='door_code'");
  await doorCode();
  res.json({ ok: true });
}));

// ---- Alerts: this device on or off ----
app.post('/api/push', requireAuth, asyncRoute(async (req, res) => {
  const s = req.body.subscription || {}, endpoint = String(s.endpoint || ''), p256dh = String(s.keys?.p256dh || ''), auth = String(s.keys?.auth || '');
  if (endpoint.length > 1000 || !pushHostOk(endpoint) || !/^[\w-]{80,100}=*$/.test(p256dh) || !/^[\w-]{16,40}=*$/.test(auth)) return res.status(400).json({ error: 'This browser cannot get alerts.' });
  await pool.query('INSERT INTO push_subs(endpoint,user_id,p256dh,auth) VALUES($1,$2,$3,$4) ON CONFLICT(endpoint) DO UPDATE SET user_id=EXCLUDED.user_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth, created_at=NOW()', [endpoint, req.user.id, p256dh, auth]);
  await pool.query('DELETE FROM push_subs WHERE user_id=$1 AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10)', [req.user.id]);
  res.json({ ok: true });
}));
app.post('/api/push/off', requireAuth, asyncRoute(async (req, res) => {
  await pool.query('DELETE FROM push_subs WHERE endpoint=$1 AND user_id=$2', [String(req.body.endpoint || ''), req.user.id]);
  res.json({ ok: true });
}));
app.post('/api/push/test', requireAuth, bookingLimiter, asyncRoute(async (req, res) => {
  res.json({ sent: await push([req.user.id], { title: 'Alerts are on', body: 'You will hear from us here.', tab: '' }) });
}));

// Two reminders for a confirmed booking: the day before, and about two hours before
async function sendReminders() {
  const { mins } = salonNow(), start = '(appointment_date + appointment_time) AT TIME ZONE $1';
  const take = (flag, where) => pool.query(`UPDATE bookings SET ${flag}=TRUE WHERE status='Confirmed' AND NOT ${flag} AND NOT walk_in AND queue_state IS NULL AND user_id IS NOT NULL AND ${where} RETURNING *`, [salon.timeZone]);
  const soon = await take('remind_soon', `${start} BETWEEN NOW() + INTERVAL '10 minutes' AND NOW() + INTERVAL '150 minutes' AND updated_at < NOW() - INTERVAL '30 minutes'`);
  const day = mins >= 8 * 60 && mins < 20 * 60 ? await take('remind_day', `${start} BETWEEN NOW() + INTERVAL '3 hours' AND NOW() + INTERVAL '24 hours' AND updated_at < NOW() - INTERVAL '6 hours'`) : { rows: [] };
  for (const b of [...soon.rows, ...day.rows]) push([b.user_id], { title: 'Your visit is coming', body: `${b.service_name}, ${whenText(b.appointment_date, b.appointment_time)}. If you cannot come, change the time in the app.`, tab: 'mybookings' });
  return soon.rowCount + day.rowCount;
}

// Anybody can scan the code on a receipt and see what the salon really recorded. A changed picture can't change this page.
app.get('/r/:code', asyncRoute(async (req, res) => {
  const code = cleanText(req.params.code, 40).toUpperCase(), m = code.match(/^([RS])-(\d{1,9})-[0-9A-F]{12}$/), e = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const x = m && (m[1] === 'R' ? await books.checkReceipt(Number(m[2])) : await shop.checkReceipt(Number(m[2]))), ok = x && receiptSeal(x.no, x.id) === code;
  const name = (await pool.query("SELECT value FROM salon_settings WHERE key='salon_name'")).rows[0]?.value || salon.name;
  const row = (k, v) => v ? `<div><dt>${k}</dt><dd>${e(v)}</dd></div>` : '';
  res.status(ok ? 200 : 404).set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }).type('html').send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Receipt check, ${e(name)}</title>
<style>body{margin:0;background:#F3F8F5;color:#14261F;font:17px/1.5 system-ui,sans-serif}main{max-width:430px;margin:6vh auto;padding:0 18px}.card{background:#fff;border-radius:20px;overflow:hidden;box-shadow:0 10px 40px rgba(15,74,58,.12)}header{background:${!ok || x.cancelled ? '#9B2438' : '#0F4A3A'};color:#fff;padding:24px;text-align:center}h1{margin:0;font:600 1.5rem/1.3 Georgia,serif}header p{margin:6px 0 0}dl{margin:0;padding:14px 24px 22px}dl div{display:flex;justify-content:space-between;gap:16px;padding:9px 0;border-bottom:1px solid #e3e9e6}dt{color:#5b6461}dd{margin:0;font-weight:600;text-align:right}.n{padding:0 24px 24px;margin:0;color:#5b6461}</style></head><body><main><div class="card">
<header><h1>${!ok ? 'Not a real receipt' : x.cancelled ? 'This receipt was cancelled' : 'This receipt is real'}</h1><p>${e(name)}</p></header>${ok ? `<dl>${row('Receipt', x.no)}${row('Date', x.day)}${row('Name', x.client)}${row('For', x.what)}${row(x.label, x.amount)}${row('Left to pay', x.left)}</dl><p class="n">These are the salon's own records. If the receipt you hold shows something else, it was changed.</p>` : '<p class="n"><br>The salon has no receipt with this code. Please ask at the desk.</p>'}</div></main></body></html>`);
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, req, res, next) => {
  console.error('Request error:', err.message);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

initDb()
  .then(() => app.listen(PORT, '0.0.0.0', () => console.log(`Pinnacle BeautyParlour v7 listening on ${PORT}`)))
  .then(() => { const run = () => sendReminders().catch(e => console.error('Reminders:', e.message)); setInterval(() => callAgain().catch(e => console.error('Calls:', e.message)), 60000).unref(); setTimeout(run, 5000); setInterval(run, 5 * 60 * 1000).unref(); const again = () => care.comeBack().catch(e => console.error('Come back:', e.message)); setTimeout(again, 20000).unref(); setInterval(again, 30 * 60 * 1000).unref(); backups.start(); })
  .catch(err => { console.error('Startup failed:', err); process.exit(1); });
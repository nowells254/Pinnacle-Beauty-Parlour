'use strict';
// ---------------------------------------------------------------------------
// BACKUPS
//
//  1. Every copy holds all records of the salon. Pictures are big, so they are kept apart (rule 5).
//  2. A copy is locked with the backup key. Without the key nobody can read it.
//  3. After it is made, a copy is opened again and counted. Only then it counts as a backup.
//  4. Copies are made at night, and every few hours while the app is in use, because a sleeping server can't work at night.
//     The last 10 days stay in the database. That helps after a mistake, but not if the database itself is lost.
//  5. The second place is a PRIVATE GitHub repository of the owner. It gets every copy, and every picture once.
//     The app refuses a public one.
//  6. Bringing a copy back is one step: either everything comes back and is counted, or nothing changes.
// ---------------------------------------------------------------------------
const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');
const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);

module.exports = function backup(app, { pool, requireAdmin, asyncRoute, cleanText, salonNow, makeId, appSecret, saveSecret, uploadCopy, checkPassword, version, salonName, restored }) {
  const OWN = ['backups', 'backup_pictures'];
  // Tables with pictures: which column holds the bytes
  const PICTURES = { gallery: 'media_data', users: 'avatar_data', posts: 'image_data', card_photos: 'data' };
  const KEEP_DAYS = 10, MAX_PICTURE = 20 * 1024 * 1024, MAGIC = 'PINNACLE-BACKUP-1\n';
  const REPO = String(process.env.BACKUP_REPO || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$|\/+$/g, ''), TOKEN = String(process.env.BACKUP_TOKEN || '').trim();
  const API = process.env.BACKUP_API || 'https://api.github.com';
  const connected = () => /^[\w.-]+\/[\w.-]+$/.test(REPO) && !!TOKEN;
  const state = { running: false, error: '', offsite: '' };
  const bad = (status, message) => Object.assign(new Error(message), { status });

  async function setup() {
    await pool.query(`CREATE TABLE IF NOT EXISTS backups (id TEXT PRIMARY KEY, kind TEXT NOT NULL, day DATE NOT NULL, made_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), bytes INTEGER NOT NULL, rows INTEGER NOT NULL, data BYTEA NOT NULL, offsite_at TIMESTAMPTZ)`);
    await pool.query('CREATE TABLE IF NOT EXISTS backup_pictures (path TEXT PRIMARY KEY, sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
    await key();
  }
  // 40 letters and numbers, without the ones that look alike
  const newKey = () => { const A = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; return Array.from({ length: 40 }, (_, i) => (i && i % 5 === 0 ? '-' : '') + A[crypto.randomInt(A.length)]).join(''); };
  const key = () => appSecret('backup_key', newKey);
  const plain = k => String(k || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const lockKey = k => crypto.createHash('sha256').update('pinnacle-backup:' + plain(k)).digest();
  function lock(buf, k) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', lockKey(k), iv), body = Buffer.concat([c.update(buf), c.final()]);
    return Buffer.concat([Buffer.from(MAGIC), iv, c.getAuthTag(), body]);
  }
  function unlock(buf, k) {
    const m = Buffer.byteLength(MAGIC);
    if (!Buffer.isBuffer(buf) || buf.length < m + 29 || buf.subarray(0, m).toString() !== MAGIC) throw bad(400, 'This is not a backup file of this app.');
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', lockKey(k), buf.subarray(m, m + 12));
      d.setAuthTag(buf.subarray(m + 12, m + 28));
      return Buffer.concat([d.update(buf.subarray(m + 28)), d.final()]);
    } catch { throw bad(400, 'The backup key does not fit this file, or the file is damaged.'); }
  }
  const open = async (buf, k) => { const d = JSON.parse((await gunzip(unlock(buf, k))).toString('utf8')); if (!d || !d.tables || !d.made) throw bad(400, 'This backup is not complete.'); return d; };

  // ---- Reading everything at one moment ----
  const id = n => '"' + String(n).replace(/"/g, '""') + '"';
  async function tablesOf(q) {
    const t = (await q.query("SELECT tablename AS t FROM pg_tables WHERE schemaname='public' AND tableowner=CURRENT_USER ORDER BY 1")).rows.map(r => r.t).filter(x => !OWN.includes(x));
    const fk = (await q.query("SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE c.contype='f' AND n.nspname='public'")).rows.filter(f => f.child !== f.parent);
    // Parents first, so every row finds what it points to
    const out = [];
    while (out.length < t.length) {
      const next = t.filter(x => !out.includes(x) && fk.every(f => f.child !== x || !t.includes(f.parent) || out.includes(f.parent)));
      if (!next.length) throw new Error('Tables point to each other in a circle.');
      out.push(...next);
    }
    return out;
  }
  const columns = async (q, t) => (await q.query("SELECT column_name AS c FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND is_generated='NEVER' ORDER BY ordinal_position", [t])).rows.map(r => r.c);
  async function read() {
    const c = await pool.connect();
    try {
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const tables = {};
      for (const t of await tablesOf(c)) {
        const cols = (await columns(c, t)).filter(x => x !== PICTURES[t]);
        tables[t] = (await c.query(`SELECT to_jsonb(x) AS r FROM (SELECT ${cols.map(id).join(',')} FROM ${id(t)}) x`)).rows.map(r => r.r);
      }
      await c.query('COMMIT');
      return tables;
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
  const count = tables => Object.values(tables).reduce((a, r) => a + r.length, 0);
  async function make(kind) {
    const k = await key(), tables = await read(), rows = count(tables), today = salonNow().today;
    const data = lock(await gzip(JSON.stringify({ app: 'pinnacle', version, made: new Date().toISOString(), salon: await salonName(), tables })), k);
    // Opened again and counted, table by table
    const back = await open(data, k);
    for (const t of Object.keys(tables)) if (back.tables[t]?.length !== tables[t].length) throw new Error('The copy is not complete: ' + t);
    const bid = kind === 'day' ? 'DAY-' + today : makeId('BAK');
    await pool.query(`INSERT INTO backups(id,kind,day,bytes,rows,data) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET made_at=NOW(), bytes=EXCLUDED.bytes, rows=EXCLUDED.rows, data=EXCLUDED.data, offsite_at=NULL`, [bid, kind, today, data.length, rows, data]);
    await pool.query("DELETE FROM backups WHERE day < $1::date - $2::int OR (kind<>'day' AND id NOT IN (SELECT id FROM backups WHERE kind<>'day' ORDER BY made_at DESC LIMIT 5))", [today, KEEP_DAYS]);
    return bid;
  }

  // ---- The second place ----
  async function git(method, path, body) {
    let r;
    try {
      r = await fetch(`${API}/repos/${REPO}${path}`, { method, signal: AbortSignal.timeout(60000), headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'pinnacle-backup', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    } catch { throw new Error('GitHub could not be reached. The app tries again by itself.'); }
    if (r.status === 404) return null;
    if (r.status === 401) throw new Error('GitHub refused the token. It may be wrong or expired. Make a new one and put it in BACKUP_TOKEN.');
    if (r.status === 403) throw new Error('The token may not write. Give it "Contents: Read and write" for the backup repository.');
    if (!r.ok) throw Object.assign(new Error(`GitHub answered with error ${r.status}.`), { code: r.status });
    return r.json();
  }
  async function mustBePrivate() {
    const r = await git('GET', '');
    if (!r) throw new Error('The backup repository was not found. Check BACKUP_REPO, and that the token may open it.');
    if (r.private !== true) throw new Error('The backup repository is PUBLIC. Nothing was sent. Make it private in GitHub first.');
  }
  async function put(path, buf, message) {
    const old = await git('GET', `/contents/${path}`);
    const r = await git('PUT', `/contents/${path}`, { message, content: buf.toString('base64'), ...(old?.sha ? { sha: old.sha } : {}) });
    if (!r) throw new Error('GitHub did not take the file. Check that the token may write.');
  }
  async function send() {
    if (!connected()) return;
    await mustBePrivate();
    const b = (await pool.query("SELECT id, day, data FROM backups WHERE kind='day' AND offsite_at IS NULL ORDER BY day DESC LIMIT 1")).rows[0];
    if (b) { await put(`records/${b.day}.pbk`, b.data, `Records of ${b.day}`); await pool.query('UPDATE backups SET offsite_at=NOW() WHERE id=$1', [b.id]); }
    // New pictures, a few at a time so the server stays quick
    const k = await key();
    let n = 0;
    for (const [t, col] of Object.entries(PICTURES)) {
      const rows = (await pool.query(`SELECT id, md5(${id(col)}) AS h FROM ${id(t)} WHERE ${id(col)} IS NOT NULL AND octet_length(${id(col)}) <= ${MAX_PICTURE}`)).rows, sent = new Set((await pool.query('SELECT path FROM backup_pictures WHERE path LIKE $1', [`pictures/${t}/%`])).rows.map(r => r.path));
      for (const r of rows) {
        const path = `pictures/${t}/${encodeURIComponent(r.id)}-${r.h}.pbk`;
        if (sent.has(path)) continue;
        if (++n > 25) return;
        const p = (await pool.query(`SELECT ${id(col)} AS d FROM ${id(t)} WHERE id=$1`, [r.id])).rows[0];
        if (p?.d) { await put(path, lock(p.d, k), 'Picture'); await pool.query('INSERT INTO backup_pictures(path) VALUES($1) ON CONFLICT DO NOTHING', [path]); }
      }
    }
  }
  // Pictures that a restored database misses come back from the second place
  async function fetchPictures() {
    if (!connected()) return 0;
    await mustBePrivate();
    const tree = await git('GET', '/git/trees/HEAD?recursive=1'), k = await key();
    let n = 0;
    for (const f of tree?.tree || []) {
      const m = /^pictures\/(\w+)\/(.+)-([0-9a-f]{32})\.pbk$/.exec(f.path), col = m && PICTURES[m[1]];
      if (!col) continue;
      const want = await pool.query(`SELECT 1 FROM ${id(m[1])} WHERE id=$1 AND ${id(col)} IS NULL`, [decodeURIComponent(m[2])]);
      if (!want.rowCount) continue;
      const blob = await git('GET', `/git/blobs/${f.sha}`);
      if (!blob?.content) continue;
      await pool.query(`UPDATE ${id(m[1])} SET ${id(col)}=$1 WHERE id=$2 AND ${id(col)} IS NULL`, [unlock(Buffer.from(blob.content, 'base64'), k), decodeURIComponent(m[2])]);
      n++;
    }
    return n;
  }

  // ---- When ----
  async function run(kind = 'day') {
    if (state.running) return;
    state.running = true;
    try {
      const bid = await make(kind);
      state.error = '';
      try { await send(); state.offsite = ''; } catch (e) { state.offsite = e.message; console.error('Backup, second place:', e.message); }
      return bid;
    } catch (e) { state.error = 'The last backup did not work. The app tries again by itself.'; console.error('Backup:', e.message); throw e; } finally { state.running = false; }
  }
  async function tick() {
    const now = salonNow(), last = (await pool.query("SELECT made_at, EXTRACT(EPOCH FROM NOW()-made_at)/60 AS mins, offsite_at FROM backups WHERE kind='day' ORDER BY made_at DESC LIMIT 1")).rows[0], ago = last ? Number(last.mins) : Infinity;
    const night = now.mins >= 21 * 60 + 30 && ago > now.mins - (21 * 60 + 30);
    if (ago > 6 * 60 || night) return run();
    if (connected() && !state.running) { state.running = true; try { await send(); state.offsite = ''; } catch (e) { state.offsite = e.message; } finally { state.running = false; } }
  }
  const start = () => { const go = () => tick().catch(e => console.error('Backup:', e.message)); setTimeout(go, 60000).unref(); setInterval(go, 15 * 60000).unref(); };

  // ---- Bringing a copy back ----
  async function restore(d, k) {
    if (d.app !== 'pinnacle') throw bad(400, 'This backup is from another app.');
    if (!(d.tables.users || []).some(u => u.role === 'admin')) throw bad(400, 'There is no owner in this copy, so it can\'t be used.');
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT pg_advisory_xact_lock(hashtext('salon-money'))");
      const now = await tablesOf(c);
      for (const t of Object.keys(d.tables)) if (!now.includes(t) && d.tables[t].length) throw bad(409, 'This copy was made by a newer version of the app. Update the app first.');
      for (const [t, col] of Object.entries(PICTURES)) if (now.includes(t)) await c.query(`CREATE TEMP TABLE ${id('keep_' + t)} ON COMMIT DROP AS SELECT id, ${id(col)} AS d FROM ${id(t)} WHERE ${id(col)} IS NOT NULL`);
      await c.query(`TRUNCATE ${now.map(id).join(', ')}`);
      for (const t of now) {
        const rows = d.tables[t] || [], cols = (await columns(c, t)).filter(x => rows.length && x in rows[0]);
        for (let i = 0; i < rows.length; i += 400) await c.query(`INSERT INTO ${id(t)}(${cols.map(id).join(',')}) SELECT ${cols.map(id).join(',')} FROM jsonb_populate_recordset(NULL::${id(t)}, $1::jsonb)`, [JSON.stringify(rows.slice(i, i + 400))]);
        const n = (await c.query(`SELECT COUNT(*)::int AS n FROM ${id(t)}`)).rows[0].n;
        if (n !== rows.length) throw new Error(`Restore: ${t} has ${n} of ${rows.length}`);
        // Numbers that count up by themselves go on after the highest one
        for (const s of (await c.query("SELECT column_name AS c, pg_get_serial_sequence($1, column_name) AS s FROM information_schema.columns WHERE table_schema='public' AND table_name=$2 AND pg_get_serial_sequence($1, column_name) IS NOT NULL", [id(t), t])).rows) await c.query(`SELECT setval($1, COALESCE((SELECT MAX(${id(s.c)}) FROM ${id(t)}), 0) + 1, FALSE)`, [s.s]);
      }
      for (const [t, col] of Object.entries(PICTURES)) if (now.includes(t)) await c.query(`UPDATE ${id(t)} x SET ${id(col)}=k.d FROM ${id('keep_' + t)} k WHERE k.id=x.id`);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    await saveSecret('backup_key', plain(k).match(/.{1,5}/g).join('-')); // on a new server the saved key can't be read, but this one opened the copy
    await restored();
    fetchPictures().then(n => n && console.log('Pictures brought back:', n)).catch(e => { state.offsite = e.message; });
  }

  // ---- For the owner ----
  const wrap = fn => asyncRoute(async (req, res) => { try { await fn(req, res); } catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); } });
  const NAMES = { users: 'People', bookings: 'Bookings', payments: 'Payments', expenses: 'Expenses', shop_items: 'Shop items', shop_sales: 'Shop sales', messages: 'Messages', client_cards: 'Client cards' };
  const some = tables => Object.entries(NAMES).map(([t, name]) => ({ name, n: (tables[t] || []).length }));
  async function status() {
    const list = (await pool.query('SELECT id, kind, day, made_at, bytes, rows, offsite_at FROM backups ORDER BY made_at DESC')).rows, last = list.find(b => b.kind === 'day');
    const off = (await pool.query("SELECT MAX(offsite_at) AS at FROM backups")).rows[0].at;
    return { list, last: last?.made_at || null, late: !last || Date.now() - new Date(last.made_at) > 36 * 3600000, error: state.error, running: state.running, second: { on: connected(), repo: connected() ? REPO : '', at: off, error: state.offsite } };
  }
  app.get('/api/admin/backups', requireAdmin, wrap(async (req, res) => res.json(await status())));
  app.post('/api/admin/backups', requireAdmin, wrap(async (req, res) => { if (state.running) throw bad(409, 'A backup is being made right now. Please wait a moment.'); await run(); res.status(201).json(await status()); }));
  app.get('/api/admin/backups/key', requireAdmin, wrap(async (req, res) => res.json({ key: await key() })));
  app.get('/api/admin/backups/:id/file', requireAdmin, wrap(async (req, res) => {
    const b = (await pool.query('SELECT day, data FROM backups WHERE id=$1', [cleanText(req.params.id, 30)])).rows[0];
    if (!b) throw bad(404, 'This copy is not here any more.');
    res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="pinnacle-backup-${b.day}.pbk"`, 'Cache-Control': 'no-store' }).send(b.data);
  }));
  // First a look at what is inside, then with the password and the word RESTORE the real thing
  app.post('/api/admin/backups/restore', requireAdmin, uploadCopy, wrap(async (req, res) => {
    const bid = cleanText(req.body.id, 30), row = bid ? (await pool.query('SELECT data FROM backups WHERE id=$1', [bid])).rows[0] : null, buf = row ? row.data : req.file?.buffer;
    if (!buf) throw bad(400, 'Choose a backup.');
    const k = cleanText(req.body.key, 80) || await key(), d = await open(buf, k);
    if (req.body.go !== '1') { const now = await read(); return res.json({ made: d.made, inside: some(d.tables), now: some(now) }); }
    if (cleanText(req.body.word, 20) !== 'RESTORE') throw bad(400, 'Type the word RESTORE.');
    if (!await checkPassword(req.user.id, req.body.password)) throw bad(403, 'That is not your password.');
    if (state.running) throw bad(409, 'A backup is being made right now. Please wait a moment.');
    await make('before'); // how it was just before, in case this was a mistake
    await restore(d, k);
    res.json({ ok: true });
  }));
  return { setup, start, status, run, tick, PICTURES };
};

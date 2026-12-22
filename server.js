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
    const v = f.rows[0].v ? new Date(f.rows[0].v).getTime() : 40;
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(JSON.stringify({
      id: '/', name, short_name: name.length > 14 ? (name.split(/\s+/).slice(0, 2).join(' ').length <= 14 ? name.split(/\s+/).slice(0, 2).join(' ') : name.split(/\s+/)[0]) : name,
      description: `${name}: ${s.business_type || 'Beauty Salon'}. Book, chat and see your visits.`,
      start_url: '/', scope: '/', display: 'standalone', background_color: main, theme_color: main,
      icons: ['192', '512'].map(z => ({ src: `/icon-${z}.png?v=${v}`, sizes: `${z}x${z}`, type: 'image/png', purpose: 'any maskable' }))
    }));
  }).catch(next);
});
app.get(['/icon-192.png', '/icon-512.png'], (req, res, next) => {
  pool.query('SELECT data, mime FROM brand_files WHERE key=$1', [req.path.slice(1, -4)]).then(r => {
    if (!r.rowCount) return next();
    res.setHeader('Content-Type', r.rows[0].mime);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(r.rows[0].data);
  }).catch(next);
});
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
async function currentUser(req) {
  const t = verifyToken(getCookie(req, 'pinnacle_session'));
  if (!t || !t.id) return null;
  const r = await pool.query('SELECT id,email,phone,full_name,role,avatar_url,password_changed_at FROM users WHERE id=$1', [t.id]);
  if (!r.rowCount) return null;
  const u = r.rows[0];
  const issued = t.iat || t.exp - 8 * 60 * 60 * 1000;
  if (u.password_changed_at && issued < new Date(u.password_changed_at).getTime()) return null;
  return { id: u.id, email: u.email, phone: u.phone, role: u.role, fullName: u.full_name, avatarUrl: u.avatar_url };
}
function requireAuth(req, res, next) {
  currentUser(req).then(user => {
    if (!user) return res.status(401).json({ error: 'Please sign in.' });
    req.user = user;
    next();
  }).catch(next);
}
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
  await pool.query(`ALTER TABLE messages ADD CONSTRAINT messages_sender_role_check CHECK (sender_role IN ('client','admin','staff'))`);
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
    await pool.query(`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('client','admin','staff'))`);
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
  await pool.query('CREATE INDEX IF NOT EXISTS messages_pair_idx ON messages(from_user_id, to_user_id, created_at DESC)');

  for (const s of defaultServices) {
    await pool.query(
      'INSERT INTO services(id,category,name,description,price,duration,icon,active) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING',
      s
    );
  }

  const settings = [
    ['salon_name', salon.name],
    ['whatsapp', salon.whatsapp],
    ['opening_time', '09:00'],
    ['closing_time', '18:00'],
    ['slot_interval', '30'],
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
app.get('/health', asyncRoute(async (req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true, service: 'Pinnacle BeautyParlour', database: 'connected', version: '4.0' });
}));

app.get('/api/config', asyncRoute(async (req, res) => {
  const r = await pool.query("SELECT key,value FROM salon_settings WHERE key IN ('salon_name','whatsapp','currency','timeZone','business_type','tagline','opening_time','closing_time','color_primary','color_accent','color_cream','logo_style','theme_mode','theme_client','theme_dash','theme_special','closed_days')");
  const logo = await pool.query("SELECT updated_at FROM brand_files WHERE key='logo'");
  const s = Object.fromEntries(r.rows.map(x => [x.key, x.value]));
  res.json({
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
    closedDays: s.closed_days ?? '',
    logoUrl: logo.rowCount ? '/api/logo?v=' + new Date(logo.rows[0].updated_at).getTime() : ''
  });
}));

app.get('/api/services', asyncRoute(async (req, res) => {
  const r = await pool.query('SELECT id,category,name,description,price,duration,icon FROM services WHERE active=TRUE ORDER BY category,name');
  res.json(r.rows);
}));

app.get('/api/settings', asyncRoute(async (req, res) => {
  const r = await pool.query("SELECT key,value FROM salon_settings WHERE key IN ('salon_name','whatsapp','opening_time','closing_time','slot_interval','closed_days','business_type','tagline')");
  res.json(Object.fromEntries(r.rows.map(x => [x.key, x.value])));
}));

app.get('/api/me', optionalAuth, (req, res) => {
  const u = req.user;
  if (!u) return res.json({ authenticated: false });
  setAuthCookie(res, u); // every visit renews the sign-in
  res.json({ authenticated: true, id: u.id, email: u.email, phone: u.phone, role: u.role, fullName: u.fullName || '', avatarUrl: u.avatarUrl || '' });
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
  const hash = await bcrypt.hash(password, 12);
  const id = makeId('CLT');
  const recoveryCode = makeRecoveryCode();
  const ins = await pool.query(
    'INSERT INTO users(id,email,password_hash,full_name,phone,phone_norm,recovery_enc,role) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id',
    [id, email, hash, fullName, phone, phoneNorm, encryptCode(recoveryCode), 'client']);
  if (!ins.rowCount) return res.status(409).json({ error: 'You already have an account. Please log in.' });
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

app.post('/api/bookings', requireAuth, bookingLimiter, asyncRoute(async (req, res) => {
  const name = cleanText(req.body.name, 100);
  const phone = cleanText(req.body.phone, 30).replace(/[\s()-]/g, '');
  const serviceId = cleanText(req.body.service, 80);
  const date = cleanText(req.body.date, 10);
  const time = cleanText(req.body.time, 5);
  const notes = cleanText(req.body.notes, 500);
  const userId = req.user.role !== 'admin' ? req.user.id : null;
  if (name.length < 2) return res.status(400).json({ error: 'Enter your full name.' });
  if (!/^\+?[0-9]{9,15}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid phone number.' });
  const todayParts = new Intl.DateTimeFormat('en-CA', { timeZone: salon.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const todayObj = Object.fromEntries(todayParts.map(x => [x.type, x.value]));
  const today = `${todayObj.year}-${todayObj.month}-${todayObj.day}`;
  const nowParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: salon.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  if (!validDate(date) || date < today) return res.status(400).json({ error: 'Choose a valid future date.' });
  if (!validTime(time)) return res.status(400).json({ error: 'Choose a valid appointment time.' });
  if (date === today && time <= `${nowParts.hour}:${nowParts.minute}`) return res.status(400).json({ error: 'Choose a time later than now.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [date]);
    const sr = await client.query('SELECT id,name,price,duration FROM services WHERE id=$1 AND active=TRUE', [serviceId]);
    if (!sr.rowCount) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'That service is no longer available.' }); }
    const svc = sr.rows[0];
    const setR = await client.query("SELECT key,value FROM salon_settings WHERE key IN ('opening_time','closing_time','closed_days','slot_interval','whatsapp')");
    const sets = Object.fromEntries(setR.rows.map(x => [x.key, x.value]));
    const day = new Date(`${date}T12:00:00Z`).getUTCDay();
    const closed = (sets.closed_days || '').split(',').map(Number).filter(n => !Number.isNaN(n));
    if (closed.includes(day)) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'The salon is closed on this day.' }); }
    const toMins = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
    const start = toMins(time);
    const open = toMins(sets.opening_time || '09:00');
    const close = toMins(sets.closing_time || '18:00');
    if (start < open || start + Number(svc.duration) > close) { await client.query('ROLLBACK'); return res.status(400).json({ error: `Choose a time between ${sets.opening_time || '09:00'} and ${sets.closing_time || '18:00'}.` }); }
    if ((start - open) % Math.max(5, Number(sets.slot_interval) || 30) !== 0) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Choose a listed appointment time.' }); }
    const overlap = await client.query(`SELECT id FROM bookings WHERE appointment_date=$1 AND status IN ('Requested','Confirmed') AND (appointment_time, appointment_time + (duration * INTERVAL '1 minute')) OVERLAPS ($2::time, $2::time + ($3 * INTERVAL '1 minute')) LIMIT 1`, [date, time, svc.duration]);
    if (overlap.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'That time has just been taken. Please choose another slot.' }); }
    const id = 'PB-' + crypto.randomBytes(5).toString('hex').toUpperCase();
    const inserted = await client.query(`INSERT INTO bookings(id,user_id,customer_name,phone,service_id,service_name,price,duration,appointment_date,appointment_time,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,customer_name,phone,service_name,price,duration,appointment_date,appointment_time,notes,status,created_at`, [id, userId, name, phone, svc.id, svc.name, svc.price, svc.duration, date, time, notes]);
    await client.query('COMMIT');
    const whatsapp = sets.whatsapp || salon.whatsapp;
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
  const serviceId = cleanText(req.query.service, 80);
  if (!validDate(date)) return res.status(400).json({ error: 'Choose a valid date.' });
  const todayParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: salon.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const today = `${todayParts.year}-${todayParts.month}-${todayParts.day}`;
  if (date < today) return res.json({ slots: [], closed: false });
  const sr = await pool.query('SELECT duration FROM services WHERE id=$1 AND active=TRUE', [serviceId]);
  if (!sr.rowCount) return res.status(400).json({ error: 'Choose a service.' });
  const rr = await pool.query("SELECT key,value FROM salon_settings WHERE key IN ('opening_time','closing_time','slot_interval','closed_days')");
  const s = Object.fromEntries(rr.rows.map(x => [x.key, x.value]));
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  const closedDays = (s.closed_days || '').split(',').map(Number).filter(n => !Number.isNaN(n));
  if (closedDays.includes(day)) return res.json({ slots: [], closed: true });
  const mins = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const fmt = n => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
  const open = mins(s.opening_time || '09:00');
  const close = mins(s.closing_time || '18:00');
  const step = Math.max(5, Number(s.slot_interval) || 30);
  const duration = Number(sr.rows[0].duration);
  const booked = await pool.query("SELECT appointment_time::text AS time,duration FROM bookings WHERE appointment_date=$1 AND status IN ('Requested','Confirmed')", [date]);
  const nowParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: salon.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const currentDayParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: salon.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const currentDay = `${currentDayParts.year}-${currentDayParts.month}-${currentDayParts.day}`;
  const nowMins = Number(nowParts.hour) * 60 + Number(nowParts.minute);
  const slots = [];
  for (let t = open; t + duration <= close; t += step) {
    if (date === currentDay && t <= nowMins) continue;
    const taken = booked.rows.some(b => {
      const bt = mins(String(b.time).slice(0, 5));
      return t < bt + Number(b.duration) && bt < t + duration;
    });
    if (!taken) slots.push(fmt(t));
  }
  res.json({ slots, openingTime: s.opening_time || '09:00', closingTime: s.closing_time || '18:00' });
}));

app.get('/api/my/bookings', requireAuth, asyncRoute(async (req, res) => {
  const r = await pool.query('SELECT id,service_name,price,duration,appointment_date,appointment_time,status,notes,created_at FROM bookings WHERE user_id=$1 ORDER BY appointment_date DESC, appointment_time DESC', [req.user.id]);
  res.json(r.rows);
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
    WHERE u.role IN ('client','staff')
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
      SELECT m.id, m.body, m.from_user_id, m.created_at, m.read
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
  const r = await pool.query(
    'SELECT COUNT(*)::int AS count FROM messages WHERE to_user_id=$1 AND read=FALSE',
    [req.user.id]
  );
  res.json({ count: r.rows[0].count });
}));

app.post('/api/messages', requireAuth, asyncRoute(async (req, res) => {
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

app.get('/api/admin/bookings', requireAdmin, asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT b.*, u.email AS client_email FROM bookings b LEFT JOIN users u ON u.id = b.user_id ORDER BY b.appointment_date DESC, b.appointment_time DESC LIMIT 200`);
  res.json(r.rows.map(b => {
    const when = `${b.service_name} on ${niceDate(b.appointment_date)} at ${String(b.appointment_time).slice(0, 5)}`;
    const text = b.status === 'Confirmed' ? `Hello ${b.customer_name}, your booking for ${when} is confirmed. We look forward to seeing you!`
      : b.status === 'Cancelled' ? `Hello ${b.customer_name}, your booking for ${when} has been cancelled. Please message us to choose another time.`
      : b.status === 'Completed' ? `Hello ${b.customer_name}, thank you for visiting us!`
      : `Hello ${b.customer_name}, we received your booking request for ${when}.`;
    return { ...b, client_whatsapp: `https://wa.me/${waNumber(b.phone)}?text=${encodeURIComponent(text)}` };
  }));
}));

app.patch('/api/admin/bookings/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const status = cleanText(req.body.status, 20);
  if (!['Requested', 'Confirmed', 'Completed', 'Cancelled'].includes(status)) return res.status(400).json({ error: 'Invalid status.' });
  const r = await pool.query('UPDATE bookings SET status=$1, updated_at=NOW() WHERE id=$2 RETURNING *', [status, id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Booking not found.' });
  const b = r.rows[0];
  // Notify client in-app when confirmed / cancelled / completed
  if (b.user_id && ['Confirmed', 'Cancelled', 'Completed'].includes(status)) {
    const msg = status === 'Confirmed'
      ? `Your booking ${b.id} for ${b.service_name} on ${niceDate(b.appointment_date)} at ${String(b.appointment_time).slice(0,5)} is CONFIRMED. We look forward to seeing you!`
      : status === 'Cancelled'
      ? `Your booking ${b.id} for ${b.service_name} on ${niceDate(b.appointment_date)} has been cancelled. Message us if you need to rebook.`
      : `Thanks for visiting! Your booking ${b.id} is marked completed. We'd love a quick review from your account.`;
    await pool.query(
      `INSERT INTO messages(id,booking_id,from_user_id,to_user_id,sender_role,body) VALUES($1,$2,$3,$4,'admin',$5)`,
      [makeId('MSG'), b.id, req.user.id, b.user_id, msg]
    );
  }
  res.json({ ...b, clientNotified: !!b.user_id && status !== 'Requested' });
}));

app.delete('/api/admin/bookings/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const r = await pool.query('DELETE FROM bookings WHERE id=$1 RETURNING id', [id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Booking not found.' });
  res.json({ ok: true });
}));

app.get('/api/admin/services', requireAdmin, asyncRoute(async (req, res) => {
  const r = await pool.query('SELECT * FROM services ORDER BY category, name');
  res.json(r.rows);
}));

app.post('/api/admin/services', requireAdmin, asyncRoute(async (req, res) => {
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
  const r = await pool.query('INSERT INTO services(id,category,name,description,price,duration,icon,active) VALUES($1,$2,$3,$4,$5,$6,$7,TRUE) RETURNING *', [id, category, name, description, price, duration, icon]);
  res.status(201).json(r.rows[0]);
}));

app.patch('/api/admin/services/:id', requireAdmin, asyncRoute(async (req, res) => {
  const { category, name, description, price, duration, icon, active } = req.body;
  if (name !== undefined && cleanText(name, 100).length < 2) return res.status(400).json({ error: 'Service name too short.' });
  if (price !== undefined && (!Number.isInteger(Number(price)) || Number(price) < 0)) return res.status(400).json({ error: 'Invalid price.' });
  if (duration !== undefined && (!Number.isInteger(Number(duration)) || Number(duration) < 5 || Number(duration) > 600)) return res.status(400).json({ error: 'Invalid duration.' });
  if (active !== undefined && typeof active !== 'boolean') return res.status(400).json({ error: 'Active must be true or false.' });
  const r = await pool.query(`UPDATE services SET category=COALESCE($1,category), name=COALESCE($2,name), description=COALESCE($3,description), price=COALESCE($4,price), duration=COALESCE($5,duration), icon=COALESCE($6,icon), active=COALESCE($7,active), updated_at=NOW() WHERE id=$8 RETURNING *`, [
    category === undefined ? null : cleanText(category, 60),
    name === undefined ? null : cleanText(name, 100),
    description === undefined ? null : cleanText(description, 300),
    price === undefined ? null : Number(price),
    duration === undefined ? null : Number(duration),
    icon === undefined ? null : cleanText(icon, 8),
    active === undefined ? null : active,
    cleanText(req.params.id, 50)
  ]);
  if (!r.rowCount) return res.status(404).json({ error: 'Service not found.' });
  res.json(r.rows[0]);
}));

app.get('/api/admin/settings', requireAdmin, asyncRoute(async (req, res) => {
  const r = await pool.query("SELECT key,value FROM salon_settings WHERE key <> 'owner_reset_marker'");
  res.json(Object.fromEntries(r.rows.map(x => [x.key, x.value])));
}));

app.patch('/api/admin/settings', requireAdmin, asyncRoute(async (req, res) => {
const allowed = ['salon_name', 'whatsapp', 'opening_time', 'closing_time', 'slot_interval', 'closed_days', 'business_type', 'tagline', 'color_primary', 'color_accent', 'color_cream', 'logo_style', 'theme_mode', 'theme_client', 'theme_dash', 'theme_special'];
  const updates = [];
  for (const k of allowed) {
    if (req.body[k] === undefined) continue;
    const v = cleanText(String(req.body[k]), 200);
    if (k === 'whatsapp' && v && !/^\+?[0-9]{9,15}$/.test(v.replace(/[\s()-]/g, ''))) return res.status(400).json({ error: 'WhatsApp must be international digits only.' });
    if (['opening_time', 'closing_time'].includes(k) && !validTime(v)) return res.status(400).json({ error: 'Times must be HH:MM.' });
    if (k === 'slot_interval' && (!Number.isInteger(Number(v)) || Number(v) < 5 || Number(v) > 120)) return res.status(400).json({ error: 'Slot interval must be 5–120 minutes.' });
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
  if (!['logo', 'icon-192', 'icon-512'].includes(key)) return res.status(404).json({ error: 'Not found.' });
  if (!req.file || req.file.mimetype !== 'image/png') return res.status(400).json({ error: 'Choose a picture.' });
  if (req.file.size > 2 * 1024 * 1024) return res.status(400).json({ error: 'That picture is too large.' });
  await pool.query('INSERT INTO brand_files(key,mime,data) VALUES($1,$2,$3) ON CONFLICT(key) DO UPDATE SET mime=EXCLUDED.mime, data=EXCLUDED.data, updated_at=NOW()', [key, 'image/png', req.file.buffer]);
  res.json({ ok: true });
}));
app.delete('/api/admin/brand/logo', requireAdmin, asyncRoute(async (req, res) => {
  await pool.query("DELETE FROM brand_files WHERE key='logo'");
  res.json({ ok: true });
}));

app.get('/api/admin/clients', requireAdmin, asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT u.id,u.email,u.full_name,u.phone,u.avatar_url,u.created_at,
      COUNT(b.id) FILTER (WHERE b.status='Completed')::int AS visits,
      COALESCE(SUM(b.price) FILTER (WHERE b.status='Completed'),0)::int AS spent,
      MAX(b.appointment_date) FILTER (WHERE b.status='Completed') AS last_visit
    FROM users u LEFT JOIN bookings b ON b.user_id=u.id
    WHERE u.role='client' GROUP BY u.id ORDER BY u.created_at DESC LIMIT 1000`);
  res.json(r.rows.map(c => ({ ...c, whatsapp: c.phone ? 'https://wa.me/' + waNumber(c.phone) : '' })));
}));

// —— Client cancel own booking ——
app.patch('/api/my/bookings/:id/cancel', requireAuth, asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const r = await pool.query(
    `UPDATE bookings SET status='Cancelled', updated_at=NOW()
     WHERE id=$1 AND user_id=$2 AND status IN ('Requested','Confirmed')
     RETURNING *`, [id, req.user.id]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'Booking not found or cannot be cancelled.' });
  res.json(r.rows[0]);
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
    pool.query(`SELECT COUNT(*)::int AS c FROM users WHERE role='staff'`),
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
  const cell = v => {
    let t = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(t) && !/^\+?\d+$/.test(t)) t = "'" + t; // stop spreadsheets running typed-in formulas
    return `"${t.replace(/"/g, '""')}"`;
  };
  const lines = r.rows.map(b => [b.id, b.customer_name, b.phone, b.service_name, b.price, b.appointment_date, String(b.appointment_time).slice(0, 5), b.status, b.notes, localStamp(b.created_at)].map(cell).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="bookings.csv"');
  res.send('\ufeff' + [header, ...lines].join('\r\n'));
}));

// —— Gallery public + admin ——
app.get('/api/gallery', asyncRoute(async (req, res) => {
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

app.get('/api/gallery/:id/comments', asyncRoute(async (req, res) => {
  const id = cleanText(req.params.id, 30);
  const r = await pool.query(
    `SELECT id, author_name, body, created_at FROM gallery_comments WHERE gallery_id=$1 ORDER BY created_at DESC LIMIT 50`,
    [id]
  );
  res.json(r.rows);
}));

app.post('/api/gallery/:id/like', asyncRoute(async (req, res) => {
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

app.post('/api/gallery/:id/comments', optionalAuth, asyncRoute(async (req, res) => {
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

app.get('/api/admin/gallery', requireAdmin, asyncRoute(async (req, res) => {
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

app.post('/api/admin/gallery/upload', requireAdmin, uploadMiddleware, asyncRoute(async (req, res) => {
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

app.delete('/api/admin/gallery/:id', requireAdmin, asyncRoute(async (req, res) => {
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

app.get('/api/reviews', asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT id, customer_name, rating, comment, created_at FROM reviews WHERE approved=TRUE ORDER BY created_at DESC LIMIT 40`);
  res.json(r.rows);
}));

// Completed visits by this person that have no review yet
app.get('/api/my/reviewable', requireAuth, asyncRoute(async (req, res) => {
  const r = await pool.query(
    `SELECT b.id, b.service_name, b.appointment_date FROM bookings b
     WHERE b.user_id=$1 AND b.status='Completed' AND NOT EXISTS (SELECT 1 FROM reviews v WHERE v.booking_id=b.id)
     ORDER BY b.appointment_date DESC LIMIT 20`, [req.user.id]);
  res.json(r.rows);
}));

app.post('/api/reviews', requireAuth, asyncRoute(async (req, res) => {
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

app.get('/api/admin/reviews', requireAdmin, asyncRoute(async (req, res) => {
  const r = await pool.query(`SELECT * FROM reviews ORDER BY created_at DESC LIMIT 100`);
  res.json(r.rows);
}));

app.patch('/api/admin/reviews/:id', requireAdmin, asyncRoute(async (req, res) => {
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
            created_at
     FROM users WHERE role IN ('admin','staff')
     ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, full_name, created_at`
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
  try { await pool.query(`ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('client','admin','staff'))`); } catch (e) {}

  const person = await findUser(req.body.email);
  const role = cleanText(req.body.role || 'staff', 20);
  let categories = req.body.categories;
  let serviceIds = req.body.services;
  if (typeof categories === 'string') categories = categories.split(',').map(x => x.trim()).filter(Boolean);
  if (typeof serviceIds === 'string') serviceIds = serviceIds.split(',').map(x => x.trim()).filter(Boolean);
  if (!Array.isArray(categories)) categories = [];
  if (!Array.isArray(serviceIds)) serviceIds = [];
  categories = categories.map(c => cleanText(String(c), 60)).filter(Boolean);
  serviceIds = serviceIds.map(c => cleanText(String(c), 50)).filter(Boolean);

  if (!person) return res.status(404).json({ error: 'No account with that phone number or email. They must create an account first, then you assign them.' });
  if (person.id === req.user.id && role !== 'admin') return res.status(400).json({ error: 'You cannot remove your own owner access.' });
  if (!['staff', 'admin'].includes(role)) return res.status(400).json({ error: 'Role must be staff or admin.' });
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
    `UPDATE users SET staff_categories=$1, updated_at=NOW() WHERE id=$2 AND role IN ('staff','admin')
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
  const r = await pool.query(
    `UPDATE users SET role='client', staff_categories='', updated_at=NOW() WHERE id=$1 AND role IN ('admin','staff')
     RETURNING id,email,role`,
    [id]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'Staff not found.' });
  res.json(r.rows[0]);
}));

// Reminder scaffold (logs only unless REMINDER_WEBHOOK set)
app.post('/api/admin/reminders/run', requireAdmin, asyncRoute(async (req, res) => {
  const tomorrowParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: salon.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(Date.now() + 86400000)).map(x => [x.type, x.value]));
  const day = `${tomorrowParts.year}-${tomorrowParts.month}-${tomorrowParts.day}`;
  const r = await pool.query(`SELECT * FROM bookings WHERE appointment_date=$1 AND status='Confirmed'`, [day]);
  const webhook = process.env.REMINDER_WEBHOOK || '';
  let sent = 0;
  for (const b of r.rows) {
    const payload = { type: 'booking_reminder', booking: b };
    if (webhook) {
      try {
        await fetch(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        sent++;
      } catch (e) { console.error('Reminder webhook failed', e.message); }
    } else {
      console.log('Reminder (no webhook):', b.id, b.customer_name, b.phone);
    }
  }
  res.json({ ok: true, date: day, found: r.rows.length, sent, note: webhook ? 'Posted to REMINDER_WEBHOOK' : 'Set REMINDER_WEBHOOK env to enable SMS/email provider' });
}));


app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, req, res, next) => {
  console.error('Request error:', err.message);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

initDb()
  .then(() => app.listen(PORT, '0.0.0.0', () => console.log(`Pinnacle BeautyParlour v4 listening on ${PORT}`)))
  .catch(err => { console.error('Startup failed:', err); process.exit(1); });
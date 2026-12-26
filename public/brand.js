'use strict';
// ---------------------------------------------------------------------------
// BRAND: colours, words, icons and the logo. Everything here follows the
// business name, business type and colours chosen in Settings.
// ---------------------------------------------------------------------------

const PALETTES = {
  emerald: { label: 'Emerald and gold', p: '#0F4A3A', a: '#1F6E55', soft: '#DDEEE6', bg: '#F3F8F5', gold: '#D2A75C', ink: '#14261F' },
  sage: { label: 'Sage', p: '#4A5F45', a: '#55694B', soft: '#E4EBDD', bg: '#F7F9F4', gold: '#DDB08F', ink: '#232B20' },
  plum: { label: 'Plum and rose', p: '#43203A', a: '#9A4A62', soft: '#F6E3E8', bg: '#FBF5F6', gold: '#D2A75C', ink: '#2B1A26' },
  navy: { label: 'Navy', p: '#1E2F52', a: '#3F5C96', soft: '#E0E7F4', bg: '#F4F6FB', gold: '#D2A75C', ink: '#182135' },
  charcoal: { label: 'Charcoal', p: '#2A2A2D', a: '#8A5638', soft: '#EFE5DE', bg: '#F7F6F5', gold: '#D08E63', ink: '#1E1E20' }
};

function hexRgb(h) { return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); }
function rgbHex(c) { return '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join(''); }
function mixHex(a, b, t) { const x = hexRgb(a), y = hexRgb(b); return rgbHex(x.map((v, i) => v + (y[i] - v) * t)); }
function luminance(h) {
  const [r, g, b] = hexRgb(h).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
  return .2126 * r + .7152 * g + .0722 * b;
}
// A named theme, or the owner's own colour made dark enough for white writing
function paletteOf(value, fallback) {
  if (PALETTES[value]) return PALETTES[value];
  if (!/^#[0-9a-f]{6}$/i.test(value || '')) return PALETTES[fallback];
  let p = value;
  while (1.05 / (luminance(p) + .05) < 7) p = mixHex(p, '#000000', .08);
  return { label: 'My own colour', p, a: mixHex(p, '#ffffff', .18), soft: mixHex(p, '#ffffff', .87), bg: mixHex(p, '#ffffff', .955), gold: '#D2A75C', ink: mixHex(p, '#141414', .7) };
}
function themeVars(t) { return `--p:${t.p};--a:${t.a};--soft:${t.soft};--bg:${t.bg};--gold:${t.gold};--ink:${t.ink};`; }
function applyTheme(c) {
  let el = document.getElementById('themeCss');
  if (!el) { el = document.createElement('style'); el.id = 'themeCss'; document.head.appendChild(el); }
  const client = paletteOf(c.themeClient, 'emerald');
  el.textContent = `:root{${themeVars(client)}}.z-dash{${themeVars(paletteOf(c.themeDash, 'navy'))}}.z-special{${themeVars(paletteOf(c.themeSpecial, 'plum'))}}`;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', client.p);
}

// ---- Words that follow the type of business ----
const KINDS = {
  salon: {
    label: 'Beauty Salon', eyebrow: 'Your moment, your glow', hero: ['Beauty,', 'beautifully', 'done.'], tagline: 'Beauty, beautifully done.',
    trust: ['Care that feels personal', 'Skilled beauty professionals', 'Easy to book, any time'],
    menu: ['A little something', 'for you.'], menuNote: 'From everyday upkeep to your special-occasion glow.', search: 'Try braids, facial, manicure',
    about: ['More than a service.', 'A moment for yourself.'], aboutText: 'We believe beauty is personal. Choose your service, pick a time, and let us take care of the rest.',
    notes: 'Any preferences or allergies?', visit: 'visit', work: 'A glimpse of finishes and styles from the chair.'
  },
  barber: {
    label: 'Barber Shop', eyebrow: 'Walk in sharp', hero: ['Sharp cuts,', 'every', 'time.'], tagline: 'Sharp cuts, every time.',
    trust: ['Barbers who listen', 'Clean tools, clean lines', 'Easy to book, any time'],
    menu: ['Choose your', 'fresh look.'], menuNote: 'Cuts, shaves and beard care.', search: 'Try haircut, shave, beard',
    about: ['More than a haircut.', 'Look your best.'], aboutText: 'Tell us how you like it. Choose your cut, pick a time, and leave the rest to us.',
    notes: 'Anything your barber should know?', visit: 'visit', work: 'Fresh cuts from the chair.'
  },
  spa: {
    label: 'Spa', eyebrow: 'Slow down, breathe', hero: ['Rest,', 'deeply', 'felt.'], tagline: 'Rest, deeply felt.',
    trust: ['Calm, private rooms', 'Trained therapists', 'Easy to book, any time'],
    menu: ['Time to', 'unwind.'], menuNote: 'Massage, skin and body care.', search: 'Try massage, facial, scrub',
    about: ['More than a treatment.', 'Time to rest.'], aboutText: 'Choose your treatment, pick a time, and leave the day outside the door.',
    notes: 'Any injuries, allergies or preferences?', visit: 'visit', work: 'A look inside our space.'
  },
  boutique: {
    label: 'Boutique', eyebrow: 'Dressed to be you', hero: ['Style,', 'chosen', 'for you.'], tagline: 'Style, chosen for you.',
    trust: ['Pieces picked with care', 'Honest style advice', 'Easy to book a fitting'],
    menu: ['Find what', 'fits you.'], menuNote: 'Fittings, styling and alterations.', search: 'Try fitting, styling',
    about: ['More than clothes.', 'Your own style.'], aboutText: 'Book a fitting, tell us the occasion, and we will have the right pieces ready.',
    notes: 'Your size, colours or occasion?', visit: 'fitting', work: 'Looks from our collection.'
  },
  other: {
    label: 'Services', eyebrow: 'Welcome', hero: ['Good service,', 'simply', 'done.'], tagline: 'Good service, simply done.',
    trust: ['People who care', 'Work done well', 'Easy to book, any time'],
    menu: ['What we', 'can do for you.'], menuNote: 'Choose what you need and pick a time.', search: 'Search for a service',
    about: ['Work you can trust.', 'People you know.'], aboutText: 'Choose a service, pick a time, and we will take care of the rest.',
    notes: 'Anything we should know?', visit: 'visit', work: 'Some of our recent work.'
  }
};
function kindOf(type) {
  const t = String(type || '').toLowerCase();
  if (/barber|shave/.test(t)) return 'barber';
  if (/boutique|fashion|cloth|wear|tailor|dress/.test(t)) return 'boutique';
  if (/salon|beauty|hair|nail|parlou?r|makeup|cosmet|braid|lash/.test(t)) return 'salon';
  if (/\bspa\b|massage|wellness/.test(t)) return 'spa';
  return 'other';
}

// ---- Line icons ----
const ICONS = {
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', plus: 'M12 5v14M5 12h14', calendar: 'M5 6h14v14H5zM5 10h14M9 3v4M15 3v4',
  chat: 'M4 5h16v11H9l-5 4z', coins: 'M9 13a5 3 0 1 0 0-6 5 3 0 0 0 0 6M4 10v4c0 1.700 2.200 3 5 3M14 10v1M15 20a5 3 0 1 0 0-6 5 3 0 0 0 0 6M10 17v1M20 17v-3', queue: 'M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4M6 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4M6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4M12 6h8M12 12h8M12 18h8', tag: 'M4 4h8l8.5 8.5-8 8L4 12zM8.500 8.500h.01', bell: 'M6 16v-5a6 6 0 0 1 12 0v5l1.500 2h-15zM10 21h4', person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4.5 20c1-4 4-5.500 7.500-5.500s6.500 1.500 7.500 5.500',
  people: 'M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7M3 20c.5-4 3-5.500 6-5.500s5.500 1.500 6 5.500M16 4.500a3.500 3.500 0 0 1 0 6.500M17.500 15c2 .6 3.200 2.200 3.500 5',
  list: 'M5 6h14M5 12h14M5 18h9', image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-2 4 3', star: 'M12 4l2.500 5 5.500.8-4 3.900.9 5.500L12 16.600 7.100 19.200l.9-5.500-4-3.900 5.500-.8z',
  sliders: 'M4 8h10M18 8h2M4 16h2M10 16h10M16 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4M8 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4', more: 'M5 7h14M5 12h14M5 17h14',
  back: 'M15 5l-7 7 7 7', send: 'M4 12l16-8-6 16-3-7z', soundOn: 'M4 10v4h4l5 4V6L8 10zM16.500 9a4 4 0 0 1 0 6M19 6.500a8 8 0 0 1 0 11', soundOff: 'M4 10v4h4l5 4V6L8 10zM17 10l4 4M21 10l-4 4',
  key: 'M8 15a4 4 0 1 0 0-8 4 4 0 0 0 0 8M12 11h9M18 11v4', out: 'M10 4H5v16h5M14 8l4 4-4 4M18 12H9', phone: 'M6 3h4l1.500 5L9 10a12 12 0 0 0 5 5l2-2.500 5 1.500v4c0 1-1 2-2 2C11 20 4 13 4 5c0-1 1-2 2-2z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M12 7v5l3 2', check: 'M5 12.500l4.500 4.500L19 7.500', search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14M16 16l4.500 4.500', web: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  braids: 'M8 3c0 4 8 4 8 9s-8 5-8 9M16 3c0 4-8 4-8 9s8 5 8 9', nails: 'M8 21v-9a4 4 0 0 1 8 0v9M8 12V7a4 4 0 0 1 8 0v5M9 16h6', face: 'M12 21a8 8 0 0 0 8-8c0-6-4-10-8-10s-8 4-8 10a8 8 0 0 0 8 8M9 11v.01M15 11v.01M9.500 15.500c1.500 1.300 3.500 1.300 5 0',
  lashes: 'M3 9c5 7 13 7 18 0M6 12l-2 3M10 14l-1 3.500M14 14l1 3.500M18 12l2 3', scissors: 'M6.500 9a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5M6.500 20a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5M8.500 8L20 18M8.500 16L20 6',
  drop: 'M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z', brush: 'M14 4l6 6-8 6-4-4zM8 12c-3 0-2 5-5 7 4 1 8 0 9-3', petal: 'M12 3c4 5 4 12 0 17-4-5-4-12 0-17M4 9c4 0 7 4 8 11-5 0-9-5-8-11M20 9c-4 0-7 4-8 11 5 0 9-5 8-11', chair: 'M7 4v8h10M7 12v4h10v-4a3 3 0 0 0-3-3M12 16v4M8 20h8', scan: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 8v8M11 8v8M14 8v8M17 8v8', bag: 'M5 8h14l1 12H4zM9 8V7a3 3 0 0 1 6 0v1', gift: 'M4 9h16v4H4zM6 13v7h12v-7M12 9v11M12 9C9 9 7 8 8 6s4 0 4 3M12 9c3 0 5-1 4-3s-4 0-4 3'
};
function ic(name, size = 21) {
  return `<svg class="ic" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[name] || ICONS.petal}"/></svg>`;
}
function categoryIcon(cat) {
  const c = String(cat || '').toLowerCase();
  if (/braid|twist|loc/.test(c)) return 'braids';
  if (/nail|manicure|pedicure|foot/.test(c)) return 'nails';
  if (/lash|brow/.test(c)) return 'lashes';
  if (/facial|skin/.test(c)) return 'face';
  if (/spa|body|massage|wax/.test(c)) return 'drop';
  if (/colou?r|makeup/.test(c)) return 'brush';
  if (/treat/.test(c)) return 'petal';
  if (/\bmen|groom|barber|cut|styl/.test(c)) return 'scissors';
  if (/package|occasion|bridal/.test(c)) return 'gift';
  if (/child|kid/.test(c)) return 'person';
  if (/consult/.test(c)) return 'chat';
  if (/wig|extension|hair|treat/.test(c)) return 'chair';
  return 'petal';
}

// ---- The logo ----
const SYMBOLS = {
  salon: '<path d="M20 38C40 40 51 55 50 77C31 75 19 60 20 38Z" fill="#fff"/><path d="M80 38C60 40 49 55 50 77C69 75 81 60 80 38Z" fill="#fff"/><path d="M50 14C65 33 66 57 50 77C34 57 35 33 50 14Z" fill="GOLD" stroke="MAIN" stroke-width="3"/>',
  barber: '<g fill="none" stroke-linecap="round" stroke-width="6"><path d="M39 64L66 18" stroke="#fff"/><path d="M61 64L34 18" stroke="GOLD"/><circle cx="33" cy="73" r="9.500" stroke="#fff"/><circle cx="67" cy="73" r="9.500" stroke="GOLD"/></g>',
  spa: '<path d="M50 13C66 35 76 47 76 58a26 26 0 0 1-52 0C24 47 34 35 50 13Z" fill="#fff"/><path d="M50 40C61 50 61 66 50 76C39 66 39 50 50 40Z" fill="GOLD"/>',
  boutique: '<g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="6"><path d="M50 41V34a9 9 0 1 0-9-9" stroke="GOLD"/><path d="M50 41L15 65c-4 4-2 10 4 10h62c6 0 8-6 4-10z" stroke="#fff"/></g>',
  other: '<path d="M14 74L42 26L58 50L66 38L88 74Z" fill="#fff"/><path d="M42 26L53 43L45 41L39 47L33 41Z" fill="GOLD"/><circle cx="72" cy="22" r="7" fill="GOLD"/>'
};
let emblemCount = 0;
const xml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Splits a long name into two balanced halves for the top and bottom of the ring
function splitName(name) {
  const w = name.split(/\s+/);
  if (w.length < 2) return [name, ''];
  let best = 1, gap = Infinity;
  for (let i = 1; i < w.length; i++) {
    const d = Math.abs(w.slice(0, i).join(' ').length - w.slice(i).join(' ').length);
    if (d < gap) { gap = d; best = i; }
  }
  return [w.slice(0, best).join(' '), w.slice(best).join(' ')];
}
// Full logo: the business name curves inside the ring, the symbol sits in the middle.
// mini: only the symbol, for places too small to read a name.
function emblemSvg({ name = '', type = '', size = 120, mini = false, pal = null, square = false } = {}) {
  const c = pal || { p: 'var(--p)', gold: 'var(--gold)' };
  const sym = SYMBOLS[kindOf(type)].replace(/GOLD/g, c.gold).replace(/MAIN/g, c.p);
  const label = xml(name || type || 'Logo');
  const open = `<svg class="emblem" role="img" aria-label="${label}" width="${size}" height="${size}" viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg">`;
  const back = square ? `<rect width="200" height="200" fill="${c.p}"/>` : `<circle cx="100" cy="100" r="99" fill="${c.p}"/>`;
  if (mini) {
    const ring = square ? 70 : 90;
    const k = square ? 1.02 : 1.3;
    return `${open}${back}<circle cx="100" cy="100" r="${ring}" fill="none" stroke="${c.gold}" stroke-width="${square ? 3 : 5}"/><g transform="translate(${100 - 50 * k} ${100 - 47 * k}) scale(${k})">${sym}</g></svg>`;
  }
  const id = 'em' + (++emblemCount);
  const clean = String(name).trim().replace(/\s+/g, ' ');
  let top = clean, bottom = String(type || '').trim();
  if (clean.length > 20 || (clean.length > 14 && kindOf(clean) === kindOf(type) && kindOf(type) !== 'other')) [top, bottom] = splitName(clean);
  const fit = (t, max) => Math.max(11, Math.min(max, 232 / (Math.max(t.length, 1) * .66)));
  const st = fit(top, 25), sb = bottom === String(type || '').trim() && bottom !== '' && top === clean ? fit(bottom, 16) : fit(bottom, 25);
  const long = (t, z) => t.length * z * .6 > 240 ? ` textLength="240" lengthAdjust="spacingAndGlyphs"` : '';
  const font = "font-family=\"'Playfair Display',Georgia,serif\" font-weight=\"700\"";
  return `${open}${back}<circle cx="100" cy="100" r="93" fill="none" stroke="${c.gold}" stroke-width="2.500"/><circle cx="100" cy="100" r="57" fill="none" stroke="${c.gold}" stroke-width="1.300"/>
    <defs><path id="${id}t" d="M ${100 - 68} 100 A 68 68 0 0 1 ${100 + 68} 100"/><path id="${id}b" d="M ${100 - 82} 100 A 82 82 0 0 0 ${100 + 82} 100"/></defs>
    <g transform="translate(100 100)"><g transform="scale(.9) translate(-50 -46)">${sym}</g></g>
    <text fill="#fff" ${font} font-size="${st.toFixed(1)}" text-anchor="middle"><textPath href="#${id}t" startOffset="50%"${long(top, st)}>${xml(top)}</textPath></text>
    ${bottom ? `<text fill="${c.gold}" ${font} font-size="${sb.toFixed(1)}" text-anchor="middle"><textPath href="#${id}b" startOffset="50%"${long(bottom, sb)}>${xml(bottom)}</textPath></text>
    <circle cx="25" cy="100" r="2.800" fill="${c.gold}"/><circle cx="175" cy="100" r="2.800" fill="${c.gold}"/>` : ''}</svg>`;
}
// Every place marked data-logo="full" or "mini" is drawn from here
function logoHtml(size, mini, over = {}) {
  const c = { ...config, ...over };
  if (c.logoUrl) return `<img class="emblem emblem-img" src="${xml(c.logoUrl)}" width="${size}" height="${size}" alt="${xml(c.name)}">`;
  return emblemSvg({ name: c.name, type: c.businessType, size, mini });
}
function drawLogos(root = document) {
  root.querySelectorAll('[data-logo]').forEach(el => { el.innerHTML = logoHtml(Number(el.dataset.size || 48), el.dataset.logo === 'mini'); });
}

function applyBranding() {
  const name = config.name || 'Our business';
  const w = KINDS[kindOf(config.businessType)];
  applyTheme(config);
  drawLogos();
  document.title = name;
  document.querySelectorAll('[data-biz]').forEach(el => { el.textContent = name; });
  document.querySelectorAll('[data-type]').forEach(el => { el.textContent = config.businessType || w.label; });
  document.querySelectorAll('[data-tagline]').forEach(el => { el.textContent = config.tagline || w.tagline; });
  document.querySelectorAll('[data-word]').forEach(el => {
    const [k, i] = el.dataset.word.split('.');
    const v = i === undefined ? w[k] : w[k]?.[Number(i)];
    if (v !== undefined) el.textContent = v;
  });
  const s = document.getElementById('serviceSearch');
  if (s) s.placeholder = w.search;
  const n = document.querySelector('#bookingForm [name=notes]');
  if (n) n.placeholder = w.notes;
  let icon = document.querySelector('link[rel=icon]');
  if (icon) icon.href = config.logoUrl || 'data:image/svg+xml,' + encodeURIComponent(emblemSvg({ name, type: config.businessType, size: 64, mini: true, pal: paletteOf(config.themeClient, 'emerald') }));
  try { localStorage.setItem('pinnacle_brand', JSON.stringify({ name: config.name, businessType: config.businessType, tagline: config.tagline, themeClient: config.themeClient, themeDash: config.themeDash, themeSpecial: config.themeSpecial, logoUrl: config.logoUrl })); } catch {}
}

// Turns a drawing or picture into a PNG file for the phone icon
function toPng(src, size, { background = null, inset = 0 } = {}) {
  return new Promise((done, fail) => {
    const img = new Image();
    img.onload = () => {
      const cv = document.createElement('canvas');
      cv.width = cv.height = size;
      const g = cv.getContext('2d');
      if (background) { g.fillStyle = background; g.fillRect(0, 0, size, size); }
      const room = size * (1 - inset * 2), k = Math.min(room / img.width, room / img.height);
      g.drawImage(img, (size - img.width * k) / 2, (size - img.height * k) / 2, img.width * k, img.height * k);
      cv.toBlob(b => b ? done(new File([b], 'logo.png', { type: 'image/png' })) : fail(new Error('Could not read that picture.')), 'image/png');
    };
    img.onerror = () => fail(new Error('Could not read that picture.'));
    img.src = src;
  });
}
// The icon on phones and computers: the ring and symbol, with the business name under it
function appIconSvg({ name, type, pal, size, mask = false }) {
  const sym = SYMBOLS[kindOf(type)].replace(/GOLD/g, pal.gold).replace(/MAIN/g, pal.p);
  const clean = String(name).trim().replace(/\s+/g, ' ');
  const lines = clean.length <= 12 ? [clean] : splitName(clean).filter(Boolean);
  const z = Math.max(10, Math.min(27, 170 / (Math.max(...lines.map(l => l.length)) * .5)));
  const one = lines.length === 1, top = one ? 74 : 65;
  const words = lines.map((l, i) => `<text x="100" y="${one ? 168 : 146 + i * 32}" fill="#fff" font-family="'Playfair Display',Georgia,Gelasio,serif" font-weight="700" font-size="${z.toFixed(1)}" text-anchor="middle"${l.length * z * .56 > 176 ? ' textLength="176" lengthAdjust="spacingAndGlyphs"' : ''}>${xml(l)}</text>`).join('');
  // Phones cut the corners off, so there everything moves towards the middle
  return `<svg width="${size}" height="${size}" viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg"><rect width="200" height="200" fill="${pal.p}"/><g${mask ? ' transform="translate(32 32) scale(.68)"' : ''}><circle cx="100" cy="${top}" r="51" fill="none" stroke="${pal.gold}" stroke-width="3"/><g transform="translate(${100 - 50 * .82} ${top - 47 * .82}) scale(.82)">${sym}</g>${words}</g></svg>`;
}
async function saveAppIcons() {
  const pal = paletteOf(config.themeClient, 'emerald');
  for (const [key, size, mask] of [['192', 192, false], ['512', 512, false], ['mask', 512, true]]) {
    const file = config.logoUrl
      ? await toPng(config.logoUrl, size, { background: '#ffffff', inset: mask ? .2 : .1 })
      : await toPng('data:image/svg+xml,' + encodeURIComponent(appIconSvg({ name: config.name, type: config.businessType, pal, size, mask })), size);
    await uploadFormFile('/api/admin/brand/icon-' + key, file);
  }
  config.iconStyle = '2';
}

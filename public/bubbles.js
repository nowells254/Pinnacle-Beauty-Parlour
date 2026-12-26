'use strict';
// ---------------------------------------------------------------------------
// BUBBLES: round groups that open in place, number tiles, friendly empty pages and loading shapes
// ---------------------------------------------------------------------------
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const groupPhoto = name => (config.groupPhotos || {})[String(name).toLowerCase()] || '';
const bubble = (g, i, extra) => `<button type="button" class="bub t${i % 4}" ${extra}><span class="bub-pic">${g.photo ? `<img src="${esc(g.photo)}" alt="" loading="lazy">` : ic(g.icon, 34)}</span><span class="bub-name">${esc(g.name)}</span></button>`;
const serviceGroups = list => [...new Set(list.map(s => s.category || 'Other'))].map(name => ({ name, icon: categoryIcon(name), photo: groupPhoto(name) }));
function shopIcon(name) {
  const n = String(name).toLowerCase();
  return /wig|weav|extension/.test(n) ? 'chair' : /braid|twist|loc/.test(n) ? 'braids' : /oil|gel|lotion|cream|butter|shampoo|wash|condition|serum|spray|perfume|wax/.test(n) ? 'drop' : /colou?r|dye|make-?up|lip|brush/.test(n) ? 'brush' : /nail|polish/.test(n) ? 'nails' : /lash|brow/.test(n) ? 'lashes' : /face|skin|mask/.test(n) ? 'face' : /tool|clip|cut|machine|razor/.test(n) ? 'scissors' : 'bag';
}
// Draws the bubbles in `box`. A tapped one opens its details right under its own row, so the eye never has to search.
function bubbleGrid(box, groups, { open = '', html, onOpen, label }) {
  box.innerHTML = `<div class="bubs" role="group" aria-label="${esc(label)}">${groups.map((g, i) => bubble(g, i, `data-g="${esc(g.name)}" aria-expanded="false"`)).join('')}</div>`;
  const grid = box.firstElementChild, all = [...grid.children];
  let now = '', panel = null;
  const place = () => { // after the last bubble of the same row
    if (!panel) return;
    const top = all.find(b => b.dataset.g === now).offsetTop, row = all.filter(b => Math.abs(b.offsetTop - top) < 4);
    if (row[row.length - 1].nextElementSibling !== panel) row[row.length - 1].after(panel);
  };
  const set = (name, move) => {
    panel?.remove(); panel = null;
    now = groups.some(g => g.name === name) ? name : '';
    all.forEach(b => b.setAttribute('aria-expanded', b.dataset.g === now));
    onOpen?.(now);
    if (!now) return;
    panel = document.createElement('div');
    panel.className = 'bub-open';
    panel.innerHTML = `<h2>${esc(now)}</h2>${html(now)}`;
    place();
    if (move) {
      const b = all.find(x => x.dataset.g === now), wrap = $('#dashContent');
      wrap.scrollBy({ top: b.getBoundingClientRect().top - wrap.getBoundingClientRect().top - 14, behavior: calm() ? 'auto' : 'smooth' });
    }
  };
  grid.addEventListener('click', e => { const b = e.target.closest('.bub'); if (b) set(b.dataset.g === now ? '' : b.dataset.g, true); });
  let wide = 0;
  new ResizeObserver((_, o) => { if (!grid.isConnected) return o.disconnect(); if (grid.clientWidth !== wide) { wide = grid.clientWidth; if (panel) { panel.remove(); place(); } } }).observe(grid);
  set(open, false);
  return { open: name => set(name, true) };
}
// Rounded tiles with a number. `to` is the page they open.
const tile = (icon, value, label, tone, to, more = '') => `<button type="button" class="tile ${tone}" ${to ? `data-goto="${to}"` : ''} ${more}>${ic(icon, 26)}<strong>${value}</strong><span>${label}</span></button>`;
const emptyBox = (icon, title, text, action = '') => `<div class="empty nice"><span class="empty-ic">${ic(icon, 38)}</span><strong>${title}</strong><p>${text}</p>${action}</div>`;
const LOADING = '<div class="loading shapes" role="status"><span class="sr">Loading</span><i></i><i></i><i></i></div>';
// Owner: a photo for each group of services
async function groupPhotoSheet(name, done) {
  const have = groupPhoto(name);
  const f = openSheet(`Photo for ${name}`, `<form class="form"><div class="bub-try t0"><span class="bub-pic">${have ? `<img src="${esc(have)}" alt="">` : ic(categoryIcon(name), 34)}</span></div><p class="quiet">Clients see it inside the bubble. A clear, close photo of your own work looks best. Ask the person in the photo first.</p>
    <label class="btn btn-soft big filebtn">Choose a photo<input type="file" name="file" accept="image/*"></label><div class="feedback" aria-live="polite"></div>
    <button type="submit" class="btn btn-main big" disabled>Save</button>${have ? '<button type="button" class="btn btn-line big" data-rm>Use the icon again</button>' : ''}</form>`).querySelector('form');
  let blob = null;
  f.file.addEventListener('change', async () => {
    try { blob = await squarePhoto(f.file.files[0]); f.querySelector('.bub-pic').innerHTML = `<img src="${URL.createObjectURL(blob)}" alt="">`; f.querySelector('[type=submit]').disabled = false; feedback(f.querySelector('.feedback'), ''); } catch (e) { feedback(f.querySelector('.feedback'), e.message, true); }
  });
  const save = async body => {
    const r = await fetch('/api/admin/group-photo', { method: 'POST', body, credentials: 'same-origin' }), x = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(x.error || 'This did not work. Please try again.');
    config.groupPhotos = x.groupPhotos; closeSheet(); toast('Saved'); done();
  };
  const send = file => { const b = new FormData(); b.append('name', name); if (file) b.append('file', file, 'photo.jpg'); return save(b).catch(e => feedback(f.querySelector('.feedback'), e.message, true)); };
  f.addEventListener('submit', e => { e.preventDefault(); if (blob) send(blob); });
  f.querySelector('[data-rm]')?.addEventListener('click', () => send(null));
}
// The middle of the photo, small, so the page stays fast
async function squarePhoto(file) {
  if (!file) throw new Error('Choose a photo.');
  const img = new Image(), url = URL.createObjectURL(file);
  try {
    img.src = url; await img.decode();
    const n = Math.min(img.naturalWidth, img.naturalHeight), c = document.createElement('canvas');
    c.width = c.height = 320;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 320, 320);
    x.drawImage(img, (img.naturalWidth - n) / 2, (img.naturalHeight - n) / 2, n, n, 0, 0, 320, 320);
    return await new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error()), 'image/jpeg', .84));
  } catch { throw new Error('That photo could not be opened. Try another one.'); } finally { URL.revokeObjectURL(url); }
}

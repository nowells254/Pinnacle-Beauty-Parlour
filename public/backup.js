'use strict';
// ---------------------------------------------------------------------------
// BACKUPS PAGE (Settings)
// ---------------------------------------------------------------------------
const whenLong = d => d ? new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: config.timeZone || 'Africa/Nairobi' }).format(new Date(d)) : 'never';
const sizeText = b => b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`;
async function renderBackups(box) {
  let d = await api('/api/admin/backups');
  const draw = () => {
    const s = d.second;
    box.innerHTML = `<section class="card"><h2>${d.late || d.error ? 'Please make a backup' : 'Your records are backed up'}</h2>
        <dl class="sums"><div><dt>Last backup</dt><dd>${whenLong(d.last)}</dd></div><div><dt>Second place${s.on ? `<small>${esc(s.repo)}</small>` : ''}</dt><dd>${s.on ? (s.at ? whenLong(s.at) : 'Nothing sent yet') : 'Not set up'}</dd></div></dl>
        ${d.error ? `<p class="bad-sum">${esc(d.error)}</p>` : ''}${s.error ? `<p class="bad-sum">${esc(s.error)}</p>` : ''}
        <p class="quiet">The app makes a copy every night, and every few hours while it is in use. Each copy is opened again and counted.</p>
        <div class="row wrap"><button type="button" class="btn btn-main" data-b="now">Make a backup now</button>${d.last ? '<button type="button" class="btn btn-soft" data-b="get">Download the last one</button>' : ''}</div></section>
      ${s.on ? '' : `<section class="card"><h2>Set up a second place</h2><p>These copies are in the same database as your records. If the database is lost, they are lost too. A private GitHub repository keeps them safe and costs nothing. Until then, download a copy every week.</p></section>`}
      <section class="card"><h2>Backup key</h2><p class="quiet">A downloaded copy is locked. If you ever move to a new server, you need this key to open it. Write it down and keep it away from the copies.</p><p class="bk-key hidden" id="bkKey"></p><button type="button" class="btn btn-soft" data-b="key">Show my backup key</button></section>
      <section class="card rows"><h2>Copies</h2>${d.list.map(b => `<article class="bk" data-id="${esc(b.id)}"><div class="bk-main"><strong>${whenLong(b.made_at)}</strong><span>${b.kind === 'before' ? 'Made just before a copy was brought back. ' : ''}${b.rows.toLocaleString('en-KE')} records, ${sizeText(b.bytes)}${b.offsite_at ? ', also in the second place' : ''}</span></div><div class="bk-act"><a class="btn btn-line" href="/api/admin/backups/${encodeURIComponent(b.id)}/file" download>Download</a><button type="button" class="btn btn-line" data-b="back">Bring back</button></div></article>`).join('') || '<p class="quiet">No copy yet.</p>'}</section>
      <section class="card form"><h2>Bring back a downloaded copy</h2><label>Backup file<input type="file" id="bkFile" accept=".pbk"></label><label>Backup key, only if the copy is from another server<input id="bkOld" maxlength="60" autocomplete="off"></label><button type="button" class="btn btn-line" data-b="file">Look inside</button></section>`;
  };
  draw();
  const post = async f => { const r = await fetch('/api/admin/backups/restore', { method: 'POST', body: f, credentials: 'same-origin' }), x = await r.json().catch(() => ({})); if (!r.ok) throw new Error(x.error || 'This did not work. Please try again.'); return x; };
  const look = async fill => {
    const form = () => { const f = new FormData(); fill(f); return f; };
    let x;
    try { x = await post(form()); } catch (e) { return toast(e.message); }
    const f = openSheet('Bring this copy back?', `<form class="form"><div class="chosen"><strong>Copy of ${whenLong(x.made)}</strong><span>Everything recorded after this moment goes away.</span></div>
      <table class="bk-table"><thead><tr><th>Records</th><th class="n">In the copy</th><th class="n">Now</th></tr></thead><tbody>${x.inside.map((r, i) => `<tr><td>${esc(r.name)}</td><td class="n">${r.n}</td><td class="n">${x.now[i].n}</td></tr>`).join('')}</tbody></table>
      <label>Type RESTORE to go on<input name="word" required autocomplete="off" autocapitalize="characters"></label><label>Your password<input name="pass" type="password" required autocomplete="current-password"></label>
      <p class="quiet">The app first keeps a copy of how it is now, so you can go back.</p><div class="feedback" aria-live="polite"></div><button type="submit" class="btn btn-main big">Bring it back</button></form>`).querySelector('form');
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const go = f.querySelector('[type=submit]'); go.disabled = true; go.textContent = 'Working, please wait';
      const b = form(); b.append('go', '1'); b.append('word', f.word.value.trim().toUpperCase()); b.append('password', f.pass.value);
      try { await post(b); closeSheet(); toast('Your records are back'); setTimeout(() => location.reload(), 1200); } catch (err) { feedback(f.querySelector('.feedback'), err.message, true); go.disabled = false; go.textContent = 'Bring it back'; }
    });
  };
  box.addEventListener('click', async e => {
    const b = e.target.closest('[data-b]'), a = b?.dataset.b;
    if (!a) return;
    if (a === 'now') { b.disabled = true; b.textContent = 'Working'; try { d = await api('/api/admin/backups', { method: 'POST' }); toast(d.second.error ? 'Copy made, but the second place did not work' : 'Backup made and checked'); } catch (err) { toast(err.message); d = await api('/api/admin/backups').catch(() => d); } if (box.isConnected) draw(); }
    if (a === 'get') { const x = document.createElement('a'); x.href = `/api/admin/backups/${encodeURIComponent(d.list.find(c => c.kind === 'day').id)}/file`; x.download = ''; document.body.append(x); x.click(); x.remove(); }
    if (a === 'key') { try { $('#bkKey').textContent = (await api('/api/admin/backups/key')).key; $('#bkKey').classList.remove('hidden'); b.remove(); } catch (err) { toast(err.message); } }
    if (a === 'back') { const id = b.closest('[data-id]').dataset.id; look(f => f.append('id', id)); }
    if (a === 'file') { const file = $('#bkFile').files[0], k = $('#bkOld').value; if (!file) return toast('Choose the backup file first'); look(f => { f.append('key', k); f.append('file', file); }); }
  });
}
// Owner's home: only speaks when something needs attention
async function backupCard(slot) {
  const d = await api('/api/admin/backups'), s = d.second;
  if (!slot.isConnected || !(d.late || d.error || s.error || !s.on)) return;
  slot.innerHTML = `<section class="card"><h2>${s.error ? 'Backup: the second place needs you' : d.late || d.error ? 'Your last backup is old' : 'Keep your records in a second place'}</h2><p class="quiet">${esc(s.error || d.error || (s.on ? `Last backup: ${whenLong(d.last)}` : 'Backups are made, but only inside the same database.'))}</p><button type="button" class="btn btn-soft" data-open-backups>Open backups</button></section>`;
  slot.querySelector('[data-open-backups]').addEventListener('click', () => { settingsView = 'backups'; goTab('settings'); });
}

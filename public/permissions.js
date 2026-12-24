'use strict';
// ---------------------------------------------------------------------------
// PERMISSIONS PAGE (Settings): switches for clients, workers and the receptionist
// ---------------------------------------------------------------------------
let permAt = { role: 'client', person: '' };
async function renderPermissions(box) {
  const load = async () => {
    const d = await api(`/api/admin/permissions?role=${permAt.role}&person=${encodeURIComponent(permAt.person)}`);
    if (!box.isConnected) return;
    permAt = { role: d.role, person: d.person };
    const who = d.people.find(p => p.id === d.person), group = d.names[d.role].toLowerCase(), changed = d.list.filter(p => p.changed).length;
    box.innerHTML = `<div class="chips" id="pmRoles">${Object.entries(d.names).map(([k, n]) => `<button type="button" data-role="${k}" aria-pressed="${k === d.role}">${n}</button>`).join('')}</div>
      <section class="card form perm-who"><label>Who is this for?<select id="pmWho"><option value="">All ${group}</option>${d.people.length ? `<optgroup label="Only one person">${d.people.map(p => `<option value="${esc(p.id)}" ${p.id === d.person ? 'selected' : ''}>${esc(p.name)}${p.phone ? `, ${esc(p.phone)}` : ''}${p.changed ? ' (has own switches)' : ''}</option>`).join('')}</optgroup>` : ''}</select></label>
        <p class="quiet">${who ? `These switches are only for ${esc(who.name)}. Other ${group} are not touched.` : 'A change works at once, also in an app that is already open.'}</p>
        ${changed ? `<div class="row"><span class="quiet">${changed} changed</span><button type="button" class="btn btn-line" id="pmReset">${who ? `Same as all ${group}` : 'Back to normal'}</button></div>` : ''}</section>
      ${[...new Set(d.list.map(p => p.group))].map(g => `<section class="card"><h2>${esc(g)}</h2>${d.list.filter(p => p.group === g).map(p => {
        const need = p.locked && d.list.find(x => x.key === p.needs);
        return `<div class="duty perm ${need ? 'locked' : ''}"><span class="bk-main"><strong>${esc(p.label)}</strong>${need ? `<span>First switch on "${esc(need.label)}".</span>` : p.note ? `<span>${esc(p.note)}</span>` : ''}${p.changed ? '<span class="same">Changed by you</span>' : ''}</span><button type="button" class="switch" role="switch" aria-checked="${p.set && !need}" aria-label="${esc(p.label)}" data-key="${esc(p.key)}" ${need ? 'disabled' : ''}><i></i></button></div>`;
      }).join('')}</section>`).join('')}
      ${d.role === 'client' ? '' : '<section class="card"><h2>Only you, always</h2><p class="quiet">Adding and removing staff, these permissions, backups, reward rules, salaries and commission, giving money back, cancelling records, closing months, ways to pay, reset codes and deleting bookings.</p></section>'}`;
  };
  await load();
  const save = async body => {
    try { await api('/api/admin/permissions', { method: 'PATCH', body: JSON.stringify({ role: permAt.role, person: permAt.person, ...body }) }); toast('Saved'); } catch (e) { toast(e.message); }
    const top = $('#dashContent').scrollTop, key = body.key;
    await load().catch(e => toast(e.message));
    $('#dashContent').scrollTop = top;
    if (key) box.querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
  };
  box.addEventListener('change', e => { if (e.target.id === 'pmWho') { permAt.person = e.target.value; load().catch(x => toast(x.message)); } });
  box.addEventListener('click', e => {
    const r = e.target.closest('[data-role]'), s = e.target.closest('[data-key]');
    if (r) { permAt = { role: r.dataset.role, person: '' }; load().catch(x => toast(x.message)); }
    if (s) { const on = s.getAttribute('aria-checked') !== 'true'; s.setAttribute('aria-checked', on); s.disabled = true; save({ key: s.dataset.key, on }); }
    if (e.target.id === 'pmReset' && confirm('Remove your changes here?')) save({ reset: true });
  });
}
// Settings has two parts
let settingsView = 'business';
async function renderSettings(host) {
  const parts = { business: ['Your business', renderBusiness], permissions: ['Permissions', renderPermissions], care: ['Rewards and reminders', renderCare], backups: ['Backups', renderBackups] };
  host.innerHTML = `<div class="chips" id="stChips">${Object.entries(parts).map(([k, v]) => `<button type="button" data-st="${k}">${v[0]}</button>`).join('')}</div><div class="st"></div>`;
  const show = async k => {
    if (settingsView === 'business' && k !== 'business') applyTheme(config);
    settingsView = k;
    host.querySelectorAll('[data-st]').forEach(b => b.setAttribute('aria-pressed', b.dataset.st === k));
    const box = document.createElement('div'); box.className = 'st'; box.innerHTML = '<div class="loading">Loading</div>';
    host.querySelector('.st').replaceWith(box);
    try { await parts[k][1](box); } catch (e) { box.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  };
  $('#stChips').addEventListener('click', e => { const b = e.target.closest('[data-st]'); if (b) show(b.dataset.st); });
  await show(settingsView);
}

'use strict';
// ---------------------------------------------------------------------------
// CHAT: green window, bubbles, ticks, typing dots and soft sounds
// ---------------------------------------------------------------------------

const Sound = {
  ctx: null,
  off: (() => { try { return localStorage.getItem('pinnacle_mute') === '1'; } catch { return false; } })(),
  // Browsers only allow sound after the first tap
  wake() {
    try {
      this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume();
    } catch {}
  },
  toggle() {
    this.off = !this.off;
    try { localStorage.setItem('pinnacle_mute', this.off ? '1' : '0'); } catch {}
    if (!this.off) { this.wake(); this.received(); }
    return this.off;
  },
  note(freq, at, length, volume, bend = 1, always = false) {
    if ((this.off && !always) || !this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime + at;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq, t);
    if (bend !== 1) o.frequency.exponentialRampToValueAtTime(freq * bend, t + length);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(volume, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + length);
    o.connect(g).connect(this.ctx.destination);
    o.start(t);
    o.stop(t + length + 0.02);
  },
  // New work: a loud, sweet bell, played twice. It also rings when the chat sounds are off.
  order() {
    [0, .95].forEach(s => [[1047, 0], [1319, .13], [1568, .26], [2093, .4]].forEach(([f, t], i) => {
      this.note(f, s + t, i === 3 ? .8 : .45, .3, 1, true);
      this.note(f * 2, s + t, .25, .07, 1, true);
    }));
  },
  received() { this.note(784, 0, .32, .09); this.note(1175, .11, .5, .08); this.note(1568, .2, .55, .035); },
  sent() { this.note(520, 0, .11, .07, 1.7); },
  typing() { this.note(900 + Math.random() * 260, 0, .055, .022, 1.35); }
};
['pointerdown', 'keydown'].forEach(e => document.addEventListener(e, () => Sound.wake(), { passive: true }));

let chatStop = null;
function stopMsgPoll() { if (chatStop) { chatStop(); chatStop = null; } document.body.classList.remove('chat-open'); }

function updateMsgBadge(count) {
  document.querySelectorAll('[data-badge=messages]').forEach(b => {
    b.textContent = count > 99 ? '99+' : count;
    b.classList.toggle('hidden', !count);
  });
}
let unreadSeen = null, pendingSeen = null, topaySeen = null;
let ordersSeen = null, ringAt = 0, rings = 0;
// The number on the app icon and in the browser tab, like a chat app
function appCount(n) {
  document.title = (n ? `(${n}) ` : '') + document.title.replace(/^\(\d+\) /, '');
  try { (n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.())?.catch(() => {}); } catch {}
}
async function checkUnread() {
  if (!user) { unreadSeen = pendingSeen = topaySeen = ordersSeen = null; appCount(0); return; }
  try {
    const { count, news = 0, pending = 0, topay = 0, orders = 0, total = 0, role, serves, can: may, no } = await api('/api/messages/unread-count');
    if (!user) return;
    // The owner gave this person another position: show the right pages at once
    if (role && role !== user.role) {
      Object.assign(user, { role, serves: !!serves, can: may || [], no: no || [] });
      unreadSeen = pendingSeen = topaySeen = ordersSeen = null;
      closeSheet();
      openDash();
      Sound.order();
      return toast(role === 'client' ? 'Your position changed. Please read your messages.' : `You are now ${{ staff: 'a worker', reception: 'the receptionist', admin: 'an owner' }[role]}. Please read your messages.`);
    }
    if (serves !== undefined && !!user.serves !== serves) { user.serves = serves; renderDashTabs(); markTab(currentTab); }
    // The owner changed a permission: the menu and the page follow at once
    if (may && JSON.stringify([may, no]) !== JSON.stringify([user.can, user.no])) {
      const first = !user.can?.length && !user.no?.length;
      user.can = may; user.no = no;
      renderDashTabs(); markTab(currentTab);
      if (!first) {
        if (!canOpen(currentTab) && currentTab !== 'join') { closeSheet(); goTab(homeTab(), false); }
        else if ($('#sheet').classList.contains('hidden') && !['messages', 'profile'].includes(currentTab)) loadDashTab(currentTab);
        toast('The owner changed what you can use');
      }
      return;
    }
    appCount(total);
    $$('[data-badge=orders]').forEach(b => { b.textContent = orders; b.classList.toggle('hidden', !orders); });
    if (user.serves) {
      // Rings for new work, and again every minute (three times) while nobody looks
      if (ordersSeen !== null && orders > ordersSeen) { Sound.order(); ringAt = Date.now(); rings = 0; toast(orders === 1 ? 'A new booking for you to see' : `${orders} new bookings to see`); }
      else if (orders && ordersSeen && currentTab !== 'orders' && rings < 3 && Date.now() - ringAt > 60000) { Sound.order(); ringAt = Date.now(); rings++; }
      ordersSeen = orders;
    }
    updateMsgBadge(count);
    $$('[data-badge=news]').forEach(b => { b.textContent = news; b.classList.toggle('hidden', !news); });
    if (isDesk()) {
      $$('[data-badge=bookings]').forEach(b => { b.textContent = pending; b.classList.toggle('hidden', !pending); });
      $$('[data-badge=money], [data-badge=topay]').forEach(b => { b.textContent = topay; b.classList.toggle('hidden', !topay); });
      if (topaySeen !== null && topay > topaySeen) { Sound.order(); toast('A payment to confirm'); }
      topaySeen = topay;
      if (pendingSeen !== null && pending > pendingSeen) { Sound.order(); toast('New booking to confirm'); }
      pendingSeen = pending;
    }
    if (unreadSeen !== null && count > unreadSeen && !chatStop) { Sound.received(); toast('You have a new message'); }
    unreadSeen = count;
  } catch {}
}

function dayLabel(d) {
  const day = x => new Intl.DateTimeFormat('en-CA', { timeZone: config.timeZone }).format(x);
  const a = day(d), now = Date.now();
  if (a === day(new Date(now))) return 'Today';
  if (a === day(new Date(now - 864e5))) return 'Yesterday';
  return niceDate(a);
}
function clockTime(d) { return new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: config.timeZone }); }
function avatarHtml(name, url, size = 44) {
  const style = `width:${size}px;height:${size}px;font-size:${Math.round(size * .36)}px`;
  return url ? `<img class="ava" style="${style}" src="${esc(url)}" alt="">` : `<span class="ava" style="${style}">${esc(logoInitials(name))}</span>`;
}
const TICK = read => `<svg class="tick ${read ? 'read' : ''}" role="img" aria-label="${read ? 'Read' : 'Sent'}" width="17" height="11" viewBox="0 0 17 11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M1 6l3 3.500L10 1.500"/>${read ? '<path d="M7 8l1.300 1.500L15 1.500"/>' : ''}</svg>`;

async function renderMessages(host) {
  stopMsgPoll();
  const isAdmin = user.role === 'admin';
  let peer = null, sig = '', known = null, typingNow = false, timers = [], alive = true, lastTypingSent = 0, idle = null, popper = null;

  host.innerHTML = `
    <div class="chat ${isAdmin ? '' : 'solo'}">
      ${isAdmin ? `<aside class="chat-people"><div class="chat-people-top"><h3>Chats</h3></div><div id="convList" class="conv-list"><div class="loading">Loading</div></div></aside>` : ''}
      <section class="chat-room" id="chatRoom">
        <div class="chat-none" id="chatNone">${ic('chat', 46)}<p>${isAdmin ? 'Choose a person to read and reply.' : 'Opening your chat'}</p></div>
        <div class="chat-top hidden" id="chatTop">
          <button type="button" class="round ${isAdmin ? '' : 'phone-only'}" id="chatBack" aria-label="Back">${ic('back')}</button>
          <span id="chatAva"></span>
          <div class="chat-who"><strong id="chatName"></strong><span id="chatStatus" aria-live="polite"></span></div>
          <button type="button" class="round" id="chatSound"></button>
        </div>
        <div class="chat-body" id="msgList" tabindex="0" aria-label="Messages"></div>
        <form class="chat-write hidden" id="composeBox">
          <textarea id="msgBody" rows="1" maxlength="2000" placeholder="Type a message" aria-label="Type a message"></textarea>
          <button type="submit" class="chat-send" id="sendMsg" aria-label="Send">${ic('send', 22)}</button>
        </form>
        <p class="chat-shut">You can read messages here. Please call or visit us to answer.</p>
      </section>
    </div>`;
  const list = $('#msgList'), box = $('#msgBody'), status = $('#chatStatus');

  function soundBtn() {
    const b = $('#chatSound');
    b.innerHTML = ic(Sound.off ? 'soundOff' : 'soundOn');
    b.setAttribute('aria-label', Sound.off ? 'Turn chat sounds on' : 'Turn chat sounds off');
  }
  soundBtn();
  $('#chatSound').addEventListener('click', () => { Sound.toggle(); soundBtn(); toast(Sound.off ? 'Chat sounds are off' : 'Chat sounds are on'); });

  function atBottom() { return list.scrollHeight - list.scrollTop - list.clientHeight < 120; }
  function toBottom() { list.scrollTop = list.scrollHeight; }

  function showTyping(on) {
    if (on === typingNow) return;
    typingNow = on;
    const stick = atBottom();
    $('#typingRow')?.remove();
    clearInterval(popper);
    if (on) {
      list.insertAdjacentHTML('beforeend', '<div class="msg theirs first" id="typingRow"><div class="bubble dots" role="img" aria-label="Typing"><i></i><i></i><i></i></div></div>');
      popper = setInterval(() => Sound.typing(), 210);
      Sound.typing();
      if (stick) toBottom();
    }
  }
  function showStatus(p) {
    status.className = p.typing ? 'is-typing' : p.online ? 'is-online' : '';
    status.textContent = p.typing ? 'typing…' : p.online ? 'online' : 'offline';
    showTyping(!!p.typing);
  }

  async function loadThread(quiet) {
    if (!peer) return;
    const who = peer.id;
    const d = await api(`/api/messages/thread/${encodeURIComponent(who)}`);
    if (!alive || !peer || peer.id !== who) return;
    const rows = d.messages || [];
    const fresh = known ? rows.filter(m => !known.has(m.id) && m.from_user_id !== user.id) : [];
    const newSig = rows.map(m => m.id + (m.read ? 1 : 0)).join();
    if (newSig !== sig) {
      const stick = !known || atBottom();
      let day = '', prev = '';
      list.innerHTML = rows.length ? rows.map(m => {
        const mine = m.from_user_id === user.id, dl = dayLabel(new Date(m.created_at));
        const head = dl !== day ? `<div class="day"><span>${esc(dl)}</span></div>` : '';
        const first = !!head || prev !== m.from_user_id;
        day = dl; prev = m.from_user_id;
        const isNew = known && !known.has(m.id);
        return `${head}<div class="msg ${mine ? 'mine' : 'theirs'} ${first ? 'first' : ''} ${isNew ? 'new' : ''}"><div class="bubble"><span class="txt">${esc(m.body)}</span>${!mine && String(m.action || '').startsWith('book:') ? `<button type="button" class="btn btn-main" data-again="${esc(m.action.slice(5))}">Book now</button>` : ''}<span class="when">${clockTime(m.created_at)}${mine ? TICK(m.read) : ''}</span></div></div>`;
      }).join('') : `<div class="day"><span>${isAdmin ? 'No messages yet' : 'Say hello. We are happy to help.'}</span></div>`;
      sig = newSig;
      typingNow = false; clearInterval(popper);
      if (stick) toBottom();
    }
    known = new Set(rows.map(m => m.id));
    if (fresh.length) { if (!quiet) Sound.received(); d.peer.typing = false; }
    showStatus(d.peer || {});
  }

  async function loadPeople() {
    const rows = await api('/api/messages/conversations');
    if (!alive) return rows;
    const el = $('#convList');
    if (el) {
      if (peer && !rows.some(r => r.userId === peer.id)) rows.unshift({ userId: peer.id, name: peer.name, avatarUrl: peer.avatarUrl, lastMessage: '', unread: 0 });
      const html = rows.length ? rows.map(c => `
        <button type="button" class="conv ${peer?.id === c.userId ? 'on' : ''}" data-id="${esc(c.userId)}" data-name="${esc(c.name)}" data-ava="${esc(c.avatarUrl || '')}">
          <span class="ava-wrap">${avatarHtml(c.name, c.avatarUrl, 46)}${c.online ? '<i class="live" title="Online"></i>' : ''}</span>
          <span class="conv-mid"><strong>${esc(c.name)}</strong>${c.typing ? '<em>typing…</em>' : `<span>${esc(c.lastMessage || 'New chat')}</span>`}</span>
          <span class="conv-end">${c.lastAt ? `<small>${dayLabel(new Date(c.lastAt)) === 'Today' ? clockTime(c.lastAt) : esc(new Date(c.lastAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}</small>` : ''}${c.unread ? `<b class="badge">${c.unread}</b>` : ''}</span>
        </button>`).join('') : '<div class="empty">No chats yet. When a client writes, you will see it here.</div>';
      if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; }
    }
    return rows;
  }

  async function openPeer(p, push = true) {
    peer = p; sig = ''; known = null; typingNow = false; clearInterval(popper);
    list.innerHTML = '<div class="loading">Loading</div>';
    $('#chatNone').classList.add('hidden');
    $('#chatTop').classList.remove('hidden');
    $('#composeBox').classList.remove('hidden');
    $('#chatName').textContent = p.name;
    $('#chatAva').innerHTML = isAdmin ? avatarHtml(p.name, p.avatarUrl, 42) : logoHtml(42, true);
    document.body.classList.add('chat-open');
    if (push && isAdmin) history.pushState({ tab: 'messages', peer: true }, '');
    try { await loadThread(true); } catch (e) { list.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
    if (matchMedia('(min-width: 900px)').matches) box.focus();
    checkUnread();
    if (isAdmin) loadPeople().catch(() => {});
  }
  function closePeer() {
    peer = null; clearInterval(popper);
    document.body.classList.remove('chat-open');
    ['#chatTop', '#composeBox'].forEach(s => $(s)?.classList.add('hidden'));
    list.innerHTML = '';
    $('#chatNone')?.classList.remove('hidden');
    if (isAdmin) loadPeople().catch(() => {});
  }
  renderMessages.closePeer = closePeer;
  renderMessages.isOpen = () => isAdmin && !!peer;

  $('#convList')?.addEventListener('click', e => {
    const b = e.target.closest('.conv');
    if (b) openPeer({ id: b.dataset.id, name: b.dataset.name, avatarUrl: b.dataset.ava });
  });
  $('#chatBack').addEventListener('click', () => isAdmin ? closePeer() : goTab(homeTab()));

  function grow() { box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight, 130) + 'px'; }
  function tellTyping(to) {
    lastTypingSent = to ? Date.now() : 0;
    api('/api/presence/typing', { method: 'POST', body: JSON.stringify({ toUserId: to }) }).catch(() => {});
  }
  box.addEventListener('input', () => {
    grow();
    if (!peer) return;
    if (Date.now() - lastTypingSent > 1800) tellTyping(peer.id);
    clearTimeout(idle);
    idle = setTimeout(() => tellTyping(''), 2600);
  });
  box.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); $('#composeBox').requestSubmit(); }
  });
  let sending = false;
  $('#composeBox').addEventListener('submit', async e => {
    e.preventDefault();
    const body = box.value.trim();
    if (!body || !peer || sending) return;
    sending = true;
    clearTimeout(idle);
    try {
      await api('/api/messages', { method: 'POST', body: JSON.stringify({ body, toUserId: peer.id }) });
      box.value = ''; grow(); lastTypingSent = 0;
      Sound.sent();
      await loadThread(true);
      toBottom();
      if (isAdmin) loadPeople().catch(() => {});
    } catch (err) { toast(err.message); }
    finally { sending = false; box.focus(); }
  });

  // Quick look every second for typing and online; full look every 3 seconds
  let busy = false;
  timers.push(setInterval(async () => {
    if (!peer || busy || document.hidden) return;
    busy = true;
    try {
      const was = typingNow, who = peer.id;
      const p = await api('/api/presence/' + encodeURIComponent(who));
      if (alive && peer?.id === who) {
        if (was && !p.typing) await loadThread(false);
        else showStatus(p);
      }
    } catch {} finally { busy = false; }
  }, 1100));
  timers.push(setInterval(() => {
    if (document.hidden) return;
    if (peer) loadThread(false).catch(() => {});
    if (isAdmin) loadPeople().catch(() => {});
  }, 3000));
  chatStop = () => { alive = false; timers.forEach(clearInterval); clearInterval(popper); clearTimeout(idle); };

  const rows = await loadPeople();
  if (!isAdmin) {
    if (rows[0]) await openPeer({ id: rows[0].userId, name: config.name }, false);
    else $('#chatNone p').textContent = 'Chat is not ready yet. Please call us instead.';
  } else if (replyTarget) {
    const p = replyTarget; replyTarget = null;
    await openPeer(p);
  }
}

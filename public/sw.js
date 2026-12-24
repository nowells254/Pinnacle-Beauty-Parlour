const CACHE = 'pinnacle-shell-v22';
self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/api/') || u.pathname.startsWith('/uploads/')) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
// Alerts, also when the app is closed
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch {}
  e.waitUntil((async () => {
    if (Number.isInteger(d.count)) { try { await (d.count ? self.navigator.setAppBadge?.(d.count) : self.navigator.clearAppBadge?.()); } catch {} } // the number on the app icon
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const seen = open.find(c => c.visibilityState === 'visible' && c.focused);
    // Somebody is looking at the app: show it inside. Apple always wants a real alert.
    if (seen && !/iphone|ipad|macintosh/i.test(self.navigator.userAgent)) return seen.postMessage({ note: { title: d.title || '', body: d.body || '', tab: d.tab || '' } });
    return self.registration.showNotification(d.title || d.from || 'New message', {
      body: [d.body, d.from].filter(Boolean).join('\n'), icon: '/icon-192.png', badge: '/badge.png', tag: d.tag || undefined, renotify: !!d.tag, vibrate: d.loud ? [300, 120, 300, 120, 500] : [150], requireInteraction: !!d.loud, silent: false, data: { tab: d.tab || '' }
    });
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const tab = e.notification.data?.tab || '';
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
    if (!open) return self.clients.openWindow('/' + (tab ? '?tab=' + encodeURIComponent(tab) : ''));
    await open.focus().catch(() => {});
    open.postMessage({ open: tab });
  })());
});

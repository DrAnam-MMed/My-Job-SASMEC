// My Job SASMEC — offline support. Bump VERSION when you upload a new index.html.
const VERSION = 'myjob-v36';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png', './icon-512-maskable.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== 'sasmec-tap').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname.endsWith('/push-config.json') || /\/widget(-core)?\.js$/.test(url.pathname)) return; // always fresh from the network
  // The page itself: try the network first so updates arrive, fall back to the saved copy offline.
  if (req.mode === 'navigate' || (url.origin === location.origin && url.pathname.endsWith('/index.html'))) {
    e.respondWith(fetch(req).then(r => { const copy = r.clone(); caches.open(VERSION).then(c => c.put('./index.html', copy)); return r; })
      .catch(() => caches.match('./index.html')));
    return;
  }
  // Icons, the spreadsheet reader and fonts: use the saved copy, fetch and save it the first time.
  const cacheable = url.origin === location.origin || /cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com/.test(url.host);
  if (!cacheable) return;
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
    if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
    return r;
  })));
});
// Push notifications from the push server (worker/): show every message, open the app when tapped.
const SIGN = { ehr: 'https://ehr.sasmec.edu.my/loginntv2.asp', huris: 'https://sso.iium.edu.my:8448/cas/login?service=https%3A%2F%2Fhuris.iium.edu.my%2Fonline%2Fj_spring_cas_security_check' };
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (err) { m = { body: e.data ? e.data.text() : '' }; }
  const sign = !!m.sign || /^Sign (in|out)\b/.test(m.title || '');
  const opt = { body: m.body || '', tag: m.tag || undefined, icon: 'icon-192.png', badge: 'icon-192.png', data: { sign, url: Object.values(SIGN).includes(m.url) ? m.url : null } };
  // Buttons show on Android and computers. A tap opens the site chosen in the app's Notifications box, or its eHR / HURIS chooser.
  if (sign) opt.actions = [{ action: 'ehr', title: 'eHR' }, { action: 'huris', title: 'HURIS' }];
  e.waitUntil(self.registration.showNotification(m.title || 'My Job SASMEC', opt));
});
// iPhone ignores the address given to openWindow from a notification (it always opens the app's start page),
// so the tap is noted here and the app, once open, shows the eHR / HURIS chooser and goes to the chosen site.
const TAP = 'sasmec-tap';
const IOS = /iPhone|iPad|iPod/.test(self.navigator.userAgent) || (/Macintosh/.test(self.navigator.userAgent) && self.navigator.maxTouchPoints > 1);
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const d = e.notification.data || {};
  const go = SIGN[e.action] || (Object.values(SIGN).includes(d.url) ? d.url : null);
  const sign = !!(d.sign || go);
  // Android and computers open the chosen site straight away; iPhone can't, so it gets the app's chooser below.
  if (go && !IOS) { e.waitUntil(self.clients.openWindow(go)); return; }
  e.waitUntil((async () => {
    if (sign) { const c = await caches.open(TAP); await c.put('./tap', new Response(JSON.stringify({ at: Date.now(), url: go }))); }
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) if ('focus' in c) { if (sign) c.postMessage({ sign: 1, url: go }); return c.focus(); }
    return self.clients.openWindow(sign ? './#sign' : './');
  })());
});

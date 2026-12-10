// My Job SASMEC — offline support. Bump VERSION when you upload a new index.html.
const VERSION = 'myjob-v10';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-180.png', './icon-192.png', './icon-512.png', './icon-512-maskable.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.pathname.endsWith('/push-config.json')) return;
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
self.addEventListener('notificationclick', e => {
  e.notification.close();
  if (SIGN[e.action]) { e.waitUntil(self.clients.openWindow(SIGN[e.action])); return; }
  const d = e.notification.data || {};
  if (d.url) { e.waitUntil(self.clients.openWindow(d.url)); return; }
  const sign = d.sign;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if ('focus' in c) { if (sign) c.postMessage({ sign: 1 }); return c.focus(); }
    return self.clients.openWindow(sign ? './#sign' : './');
  }));
});

// My Job SASMEC push server (Cloudflare Worker).
// The app sends its upcoming reminders (with exact times) and the phone's push address here.
// A cron trigger runs every minute and sends any reminder that falls due in that minute.
// Storage (KV binding PUSH):  vapid -> server keys,  subs -> list of ids,  s:<id> -> {sub, ev:[{t,title,body}], last},
// jwt:<push service> -> signed VAPID token (reused for hours, as Apple asks),  beat -> time of the last timer run (every 10 min).
// The morning roster download from OneDrive lives in roster.js.
import { rosterRequest, morning } from './roster.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};
const SUBJECT = 'https://dranam-mmed.github.io/My-Job-SASMEC/';
const MAX_EVENTS = 400;
const CATCHUP = 15 * 60000; // a timer run that was late or skipped is made up by the next one, up to 15 minutes later
const JWT = {};

const enc = new TextEncoder();
const b64u = buf => {
  let s = '';
  const a = new Uint8Array(buf);
  for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64u = str => {
  str = String(str).replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  const s = atob(str);
  const a = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
  return a;
};
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
async function sha(str) { return b64u(await crypto.subtle.digest('SHA-256', enc.encode(str))).slice(0, 32); }

// ---- VAPID keys: made once, kept in KV ----
export async function vapidKeys(kv) {
  const have = await kv.get('vapid', 'json');
  if (have) return have;
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const pub = b64u(await crypto.subtle.exportKey('raw', kp.publicKey));
  const keys = { jwk, pub };
  await kv.put('vapid', JSON.stringify(keys));
  return keys;
}

// Apple asks servers not to make a new token more often than once an hour, so one token is kept and reused for 11 hours.
async function vapidHeader(endpoint, keys, kv) {
  const aud = new URL(endpoint).origin;
  const now = Math.floor(Date.now() / 1000);
  let c = JWT[aud];
  if ((!c || c.pub !== keys.pub || c.exp - now < 3600) && kv) c = await kv.get('jwt:' + aud, 'json').catch(() => null);
  if (!c || c.pub !== keys.pub || c.exp - now < 3600) {
    const exp = now + 12 * 3600;
    const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const body = b64u(enc.encode(JSON.stringify({ aud, exp, sub: SUBJECT })));
    const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
    c = { t: head + '.' + body + '.' + b64u(sig), exp, pub: keys.pub };
    if (kv) await kv.put('jwt:' + aud, JSON.stringify(c), { expirationTtl: 12 * 3600 });
  }
  JWT[aud] = c;
  return 'vapid t=' + c.t + ', k=' + keys.pub;
}

// ---- RFC 8291 message encryption (aes128gcm) ----
export async function encrypt(sub, payload) {
  const uaPub = unb64u(sub.keys.p256dh);
  const auth = unb64u(sub.keys.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const prkKey = await hmac(auth, shared);
  const ikm = (await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPub, asPub, new Uint8Array([1])))).slice(0, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(payload), new Uint8Array([2]))));
  const head = new Uint8Array(21);
  head.set(salt, 0);
  new DataView(head.buffer).setUint32(16, 4096);
  head[20] = asPub.length;
  return concat(head, asPub, ct);
}

export async function sendPush(sub, msg, keys, fetcher = fetch, kv) {
  const body = await encrypt(sub, JSON.stringify(msg));
  const r = await fetcher(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidHeader(sub.endpoint, keys, kv),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '3600',
      Urgency: 'high',
    },
    body,
  });
  return r.status;
}

// ---- storage helpers ----
async function ids(kv) { return (await kv.get('subs', 'json')) || []; }
async function addId(kv, id) { const l = await ids(kv); if (!l.includes(id)) { l.push(id); await kv.put('subs', JSON.stringify(l)); } }
// The phone's push address no longer works (Apple/Google said 404 or 410): stop sending, but keep a note so the app,
// next time it opens, knows to make a new address instead of sending the dead one again.
async function markGone(kv, id) {
  const l = await ids(kv);
  if (l.includes(id)) await kv.put('subs', JSON.stringify(l.filter(x => x !== id)));
  const rec = await kv.get('s:' + id, 'json');
  if (rec) { rec.gone = Date.now(); rec.ev = []; await kv.put('s:' + id, JSON.stringify(rec), { expirationTtl: 60 * 864e2 }); }
}
async function dropId(kv, id) { const l = await ids(kv); if (l.includes(id)) await kv.put('subs', JSON.stringify(l.filter(x => x !== id))); await kv.delete('s:' + id); }

const okUrl = u => /^https:\/\/[^\s]{1,290}$/.test(u || '') ? u : undefined;
const okSub = s => s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.keys && s.keys.p256dh && s.keys.auth;
const clean = ev => (Array.isArray(ev) ? ev : [])
  .filter(e => e && Number.isFinite(e.t))
  .map(e => ({ t: Math.round(e.t / 60000) * 60000, title: String(e.title || '').slice(0, 120), body: String(e.body || '').slice(0, 300), sign: e.sign ? 1 : 0, url: okUrl(e.url) }))
  .filter(e => e.t > Date.now() - 60000)
  .filter((e, i, a) => !a.slice(0, i).some(x => x.t === e.t && x.title === e.title))
  .sort((a, b) => a.t - b.t)
  .slice(0, MAX_EVENTS);

export async function handle(req, env) {
  const kv = env.PUSH;
  const url = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    if (req.method === 'GET' && url.pathname === '/vapid') return json({ key: (await vapidKeys(kv)).pub });
    if (req.method === 'GET' && url.pathname === '/') return json({ ok: true, service: 'My Job SASMEC push' });
    // A health check with no personal data: when the timer last ran, and for each phone only times and send results.
    if (req.method === 'GET' && url.pathname === '/health') {
      const now = Date.now();
      const out = [];
      for (const id of await ids(kv)) {
        const r = await kv.get('s:' + id, 'json');
        if (!r) continue;
        const ev = (r.ev || []).filter(e => e.t > now);
        out.push({ saved: r.at || null, n: ev.length, next: ev[0] ? ev[0].t : null, signs: ev.filter(e => e.sign).length, last: r.last ? { at: r.last.at, t: r.last.t, status: r.last.status, error: r.last.error } : null, log: r.log || [] });
      }
      return json({ now, beat: Number(await kv.get('beat')) || null, phones: out });
    }
    // Widgets: the phone's widget (Scriptable) reads /w/<key>, and the calendar app (iPhone, Apple Watch) subscribes to /cal/<key>.ics.
    // The key is a long random code the app made; without it nothing can be read.
    let m;
    if (req.method === 'GET' && (m = url.pathname.match(/^\/w\/([0-9a-f]{32})(?:\.json)?$/))) {
      const w = await kv.get('w:' + m[1], 'json');
      if (!w) return json({ error: 'not found' }, 404);
      return new Response(JSON.stringify({ at: w.at, me: w.me, days: w.days }), { headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    }
    if (req.method === 'GET' && (m = url.pathname.match(/^\/cal\/([0-9a-f]{32})\.ics$/))) {
      const w = await kv.get('w:' + m[1], 'json');
      if (!w || !w.ics) return new Response('Not found', { status: 404 });
      return new Response(w.ics, { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Disposition': 'inline; filename="my-job-sasmec.ics"' } });
    }
    if (req.method !== 'POST') return json({ error: 'not found' }, 404);
    const data = await req.json().catch(() => null);
    if (!data) return json({ error: 'bad request' }, 400);
    if (url.pathname === '/roster') {
      const [out, status] = await rosterRequest(kv, data);
      return json(out, status);
    }
    if (url.pathname === '/sub') {
      if (!okSub(data.sub)) return json({ error: 'bad subscription' }, 400);
      const id = await sha(data.sub.endpoint);
      const old = await kv.get('s:' + id, 'json');
      if (old && old.gone) return json({ ok: false, gone: true, error: 'This phone\'s notification address has expired.' }, 410);
      const tests = old ? (old.ev || []).filter(e => e.test && e.t > Date.now() - 60000) : [];
      const log = old && old.log;
      const ev = clean(data.ev);
      const all = ev.concat(tests).sort((a, b) => a.t - b.t);
      await kv.put('s:' + id, JSON.stringify({ sub: { endpoint: data.sub.endpoint, keys: { p256dh: data.sub.keys.p256dh, auth: data.sub.keys.auth } }, ev: all, at: Date.now(), last: old && old.last, log, rl: /^[0-9a-f]{24}$/.test(data.rl || '') ? data.rl : undefined }));
      await addId(kv, id);
      return json({ ok: true, n: ev.length, next: ev[0] ? ev[0].t : null, last: (old && old.last) || null, beat: Number(await kv.get('beat')) || null });
    }
    if (url.pathname === '/widget') {
      if (!/^[0-9a-f]{32}$/.test(data.key || '')) return json({ error: 'bad key' }, 400);
      if (data.off) { await kv.delete('w:' + data.key); return json({ ok: true }); }
      const ics = String(data.ics || '');
      if (!/^BEGIN:VCALENDAR/.test(ics) || ics.length > 300000) return json({ error: 'bad calendar' }, 400);
      const s = v => String(v == null ? '' : v).slice(0, 160);
      const days = (Array.isArray(data.days) ? data.days : []).filter(d => d && /^\d{4}-\d{2}-\d{2}$/.test(d.d)).slice(0, 45)
        .map(d => ({ d: d.d, label: s(d.label).slice(0, 12), kind: s(d.kind).slice(0, 40), in: /^\d\d:\d\d$/.test(d.in) ? d.in : '', out: /^\d\d:\d\d$/.test(d.out) ? d.out : '', next: d.next ? 1 : 0, jobs: s(d.jobs), team: s(d.team), tf: String(d.tf || '').slice(0, 600) }));
      // kept for 120 days after the app last sent it
      await kv.put('w:' + data.key, JSON.stringify({ at: Date.now(), me: s(data.me).slice(0, 80), days, ics }), { expirationTtl: 120 * 864e2 });
      return json({ ok: true, n: days.length });
    }
    if (url.pathname === '/unsub') {
      if (!data.endpoint) return json({ error: 'bad request' }, 400);
      await dropId(kv, await sha(data.endpoint));
      return json({ ok: true });
    }
    if (url.pathname === '/status') {
      if (!data.endpoint) return json({ error: 'bad request' }, 400);
      const rec = await kv.get('s:' + (await sha(data.endpoint)), 'json');
      const now = Date.now();
      const ev = rec ? rec.ev.filter(e => e.t > now) : [];
      return json({ ok: true, registered: !!rec, n: ev.length, next: ev[0] ? ev[0].t : null, last: (rec && rec.last) || null, beat: Number(await kv.get('beat')) || null });
    }
    if (url.pathname === '/test') {
      if (!data.endpoint) return json({ error: 'bad request' }, 400);
      const id = await sha(data.endpoint);
      const rec = await kv.get('s:' + id, 'json');
      if (!rec) return json({ error: 'not registered' }, 404);
      // A sign-in reminder made like the real ones: queued for the next minute and sent by the timer, so it tests the whole path.
      const t = Math.ceil((Date.now() + 20000) / 60000) * 60000;
      const hm = new Date(t + 8 * 3600000).toISOString().slice(11, 16);
      rec.ev = rec.ev.filter(e => !e.test).concat({ t, title: 'Sign in at ' + hm + ' · test', body: 'Test sign-in reminder from My Job SASMEC. Your real reminders come the same way.', sign: 1, url: okUrl(data.url), test: 1 }).sort((a, b) => a.t - b.t);
      await kv.put('s:' + id, JSON.stringify(rec));
      return json({ ok: true, at: t });
    }
    return json({ error: 'not found' }, 404);
  } catch (e) {
    return json({ error: String(e && e.message || e) }, 500);
  }
}

// send everything that has fallen due and not been sent yet (normally just the minute that ends at `when`)
export async function tick(env, when, fetcher = fetch) {
  const kv = env.PUSH;
  if (when % 600000 === 0) await kv.put('beat', String(when));
  const list = await ids(kv);
  if (!list.length) return [];
  let keys = null;
  const sent = [];
  for (const id of list) {
    const rec = await kv.get('s:' + id, 'json');
    if (!rec || rec.gone) continue; // a new phone's record can take up to a minute to reach the timer's location: never drop it here
    const due = rec.ev.filter(e => e.t <= when && e.t > when - CATCHUP);
    if (!due.length && !rec.ev.some(e => e.t <= when)) continue;
    keys = keys || await vapidKeys(kv);
    let gone = false, last = null;
    for (const e of due) {
      try {
        const status = await sendPush(rec.sub, { title: e.title, body: e.body, tag: 'r' + e.t, sign: e.sign ? 1 : 0, url: e.url }, keys, fetcher, kv);
        sent.push({ id, t: e.t, status });
        last = { at: Date.now(), t: e.t, status, title: e.title.slice(0, 60) };
        if (status === 404 || status === 410) { gone = true; break; }
      } catch (err) { sent.push({ id, t: e.t, error: String(err) }); last = { at: Date.now(), t: e.t, status: 0, error: String(err).slice(0, 120), title: e.title.slice(0, 60) }; }
    }
    if (gone) { await markGone(kv, id); continue; }
    // drop what was sent (and anything too old), reading again so a phone update made meanwhile isn't lost
    const cur = (await kv.get('s:' + id, 'json')) || rec;
    cur.ev = cur.ev.filter(e => e.t > when);
    if (last) { cur.last = last; cur.log = sent.filter(x => x.id === id).map(x => ({ t: x.t, s: x.status || 0 })).concat(cur.log || []).slice(0, 10); }
    await kv.put('s:' + id, JSON.stringify(cur));
  }
  return sent;
}

// tell every phone that follows this roster that a new copy has arrived
export async function rosterNews(env, id, rec, fetcher = fetch) {
  const kv = env.PUSH;
  let keys = null;
  for (const sid of await ids(kv)) {
    const s = await kv.get('s:' + sid, 'json');
    if (!s || s.gone || s.rl !== id) continue;
    keys = keys || await vapidKeys(kv);
    try {
      const status = await sendPush(s.sub, { title: 'Roster updated', body: 'A new copy of the roster is in OneDrive. Open the app to see what changed for you.', tag: 'roster' }, keys, fetcher, kv);
      if (status === 404 || status === 410) await markGone(kv, sid);
    } catch (e) {}
  }
}

// every 5 minutes: the morning roster download (it only does anything from 8 AM, once a day for each person's link)
export async function rosterTick(env, when, fetcher = fetch) {
  if (when % (5 * 60000) !== 0) return [];
  return morning(env.PUSH, when, (id, rec) => rosterNews(env, id, rec, fetcher), fetcher);
}

export default {
  fetch: (req, env) => handle(req, env),
  scheduled: (event, env, ctx) => {
    const when = Math.floor(event.scheduledTime / 60000) * 60000;
    ctx.waitUntil(tick(env, when));
    ctx.waitUntil(rosterTick(env, when).catch(() => {}));
  },
};

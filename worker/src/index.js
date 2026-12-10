// My Job SASMEC push server (Cloudflare Worker).
// The app sends its upcoming reminders (with exact times) and the phone's push address here.
// A cron trigger runs every minute and sends any reminder that falls due in that minute.
// Storage (KV binding PUSH):  vapid -> server keys,  subs -> list of ids,  s:<id> -> {sub, ev:[{t,title,body}]}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};
const SUBJECT = 'https://dranam-mmed.github.io/My-Job-SASMEC/';
const MAX_EVENTS = 400;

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

async function vapidHeader(endpoint, keys) {
  const aud = new URL(endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT })));
  const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
  return 'vapid t=' + head + '.' + body + '.' + b64u(sig) + ', k=' + keys.pub;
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

export async function sendPush(sub, msg, keys, fetcher = fetch) {
  const body = await encrypt(sub, JSON.stringify(msg));
  const r = await fetcher(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidHeader(sub.endpoint, keys),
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
async function dropId(kv, id) { const l = await ids(kv); if (l.includes(id)) await kv.put('subs', JSON.stringify(l.filter(x => x !== id))); await kv.delete('s:' + id); }

const okSub = s => s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.keys && s.keys.p256dh && s.keys.auth;
const clean = ev => (Array.isArray(ev) ? ev : [])
  .filter(e => e && Number.isFinite(e.t))
  .map(e => ({ t: Math.round(e.t / 60000) * 60000, title: String(e.title || '').slice(0, 120), body: String(e.body || '').slice(0, 300), sign: e.sign ? 1 : 0, url: /^https:\/\/[^\s]{1,290}$/.test(e.url || '') ? e.url : undefined }))
  .filter(e => e.t > Date.now() - 60000)
  .sort((a, b) => a.t - b.t)
  .slice(0, MAX_EVENTS);

export async function handle(req, env) {
  const kv = env.PUSH;
  const url = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    if (req.method === 'GET' && url.pathname === '/vapid') return json({ key: (await vapidKeys(kv)).pub });
    if (req.method === 'GET' && url.pathname === '/') return json({ ok: true, service: 'My Job SASMEC push' });
    if (req.method !== 'POST') return json({ error: 'not found' }, 404);
    const data = await req.json().catch(() => null);
    if (!data) return json({ error: 'bad request' }, 400);
    if (url.pathname === '/sub') {
      if (!okSub(data.sub)) return json({ error: 'bad subscription' }, 400);
      const id = await sha(data.sub.endpoint);
      const ev = clean(data.ev);
      await kv.put('s:' + id, JSON.stringify({ sub: { endpoint: data.sub.endpoint, keys: { p256dh: data.sub.keys.p256dh, auth: data.sub.keys.auth } }, ev, at: Date.now() }));
      await addId(kv, id);
      return json({ ok: true, n: ev.length, next: ev[0] ? ev[0].t : null });
    }
    if (url.pathname === '/unsub') {
      if (!data.endpoint) return json({ error: 'bad request' }, 400);
      await dropId(kv, await sha(data.endpoint));
      return json({ ok: true });
    }
    if (url.pathname === '/test') {
      if (!data.endpoint) return json({ error: 'bad request' }, 400);
      const rec = await kv.get('s:' + (await sha(data.endpoint)), 'json');
      if (!rec) return json({ error: 'not registered' }, 404);
      const status = await sendPush(rec.sub, { title: 'My Job SASMEC', body: 'Test notification — reminders will arrive like this.', tag: 'test' }, await vapidKeys(kv));
      if (status === 404 || status === 410) await dropId(kv, await sha(data.endpoint));
      return json({ ok: status >= 200 && status < 300, status });
    }
    return json({ error: 'not found' }, 404);
  } catch (e) {
    return json({ error: String(e && e.message || e) }, 500);
  }
}

// send everything due in the minute that ends at `when`
export async function tick(env, when, fetcher = fetch) {
  const kv = env.PUSH;
  const list = await ids(kv);
  if (!list.length) return [];
  const keys = await vapidKeys(kv);
  const sent = [];
  for (const id of list) {
    const rec = await kv.get('s:' + id, 'json');
    if (!rec) { await dropId(kv, id); continue; }
    const due = rec.ev.filter(e => e.t <= when && e.t > when - 60000);
    for (const e of due) {
      try {
        const status = await sendPush(rec.sub, { title: e.title, body: e.body, tag: 'r' + e.t, sign: e.sign ? 1 : 0, url: e.url }, keys, fetcher);
        sent.push({ id, t: e.t, status });
        if (status === 404 || status === 410) { await dropId(kv, id); break; }
      } catch (err) { sent.push({ id, t: e.t, error: String(err) }); }
    }
  }
  return sent;
}

export default {
  fetch: (req, env) => handle(req, env),
  scheduled: (event, env, ctx) => { ctx.waitUntil(tick(env, Math.floor(event.scheduledTime / 60000) * 60000)); },
};

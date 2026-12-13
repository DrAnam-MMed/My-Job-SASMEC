// Morning roster check: the server downloads the roster from the OneDrive link the app gives it,
// every day from 8:00 AM Malaysia time, keeps the latest copy, and tells phones when it has changed.
// Storage (KV):  rlinks -> list of link ids,  rl:<id> -> {link, seen, at, ok, err, how, name, hash, changedAt, day},
//                rf:<id> -> the latest .xlsx (base64).
// The file is only handed to someone who sends the same OneDrive link, so nobody gets more than the link already gives them.
import { download, okLink, shareUrl } from './onedrive.js';

const MYT = 8 * 3600000;
const MAX_LINKS = 200; // one per person using the app; only the longest-unused is dropped past this
const PER_TICK = 8; // downloads per timer run, to stay inside Cloudflare's limits
const FORGET = 40 * 864e5; // a link no phone has asked about for 40 days is dropped
const RETRY = 55 * 60000; // after a failed download, try again about every hour
export const START_HOUR = 8;

const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export const linkId = async link => hex(await crypto.subtle.digest('SHA-256', enc.encode(shareUrl(link)))).slice(0, 24);
const b64 = buf => {
  const a = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
  return btoa(s);
};
export const dayOf = t => new Date(t + MYT).toISOString().slice(0, 10);
const hourOf = t => new Date(t + MYT).getUTCHours();

const ids = async kv => (await kv.get('rlinks', 'json')) || [];
const info = rec => ({ ok: !!rec.ok, err: rec.err || null, at: rec.at || null, name: rec.name || '', hash: rec.hash || null, changedAt: rec.changedAt || null });

// download one link now; returns {rec, changed} (changed = a different file from the one kept before)
export async function fetchRoster(kv, id, fetcher = fetch, now = Date.now()) {
  const rec = await kv.get('rl:' + id, 'json');
  if (!rec) return null;
  let changed = false;
  try {
    const { buf, name, how } = await download(rec.link, fetcher);
    const hash = hex(await crypto.subtle.digest('SHA-256', buf)).slice(0, 16);
    if (hash !== rec.hash) {
      changed = !!rec.hash;
      await kv.put('rf:' + id, b64(buf));
      rec.changedAt = now;
    }
    Object.assign(rec, { at: now, ok: 1, err: null, how, name: name || rec.name || '', hash, day: dayOf(now) });
  } catch (e) {
    Object.assign(rec, { at: now, ok: 0, err: String(e && e.message || e).slice(0, 300) });
  }
  // read again so a phone's "seen" time written meanwhile isn't lost
  const cur = (await kv.get('rl:' + id, 'json')) || {};
  await kv.put('rl:' + id, JSON.stringify({ ...rec, seen: Math.max(rec.seen || 0, cur.seen || 0) }));
  return { rec, changed };
}

// POST /roster {link, have, now}: the app asks for the latest roster. `have` = hash of the copy it already loaded.
export async function rosterRequest(kv, data, fetcher = fetch, now = Date.now()) {
  if (!okLink(data.link)) return [{ error: 'That is not a OneDrive link.' }, 400];
  const link = String(data.link).trim().slice(0, 1000);
  const id = await linkId(link);
  let rec = await kv.get('rl:' + id, 'json');
  let fresh = false;
  if (!rec) {
    rec = { link, seen: now };
    await kv.put('rl:' + id, JSON.stringify(rec));
    let list = (await ids(kv)).filter(x => x !== id);
    if (list.length >= MAX_LINKS) {
      const seen = await Promise.all(list.map(async x => [x, ((await kv.get('rl:' + x, 'json')) || {}).seen || 0]));
      seen.sort((a, b) => a[1] - b[1]);
      for (const [x] of seen.slice(0, list.length - MAX_LINKS + 1)) { await kv.delete('rl:' + x); await kv.delete('rf:' + x); }
      list = list.filter(x => !seen.slice(0, list.length - MAX_LINKS + 1).some(s => s[0] === x));
    }
    list.push(id);
    await kv.put('rlinks', JSON.stringify(list));
    fresh = true;
  } else {
    rec.seen = now;
    await kv.put('rl:' + id, JSON.stringify(rec));
  }
  if (fresh || (data.now && now - (rec.at || 0) > 60000)) rec = (await fetchRoster(kv, id, fetcher, now)).rec;
  const out = { ok: true, id, ...info(rec) };
  out.ok = !!rec.ok;
  if (rec.hash && rec.hash !== data.have) out.file = await kv.get('rf:' + id);
  return [out, 200];
}

// run by the timer: from 8:00 AM Malaysia time, download each link once a day (and again hourly if it failed).
// Calls notify(id, rec) for each roster that changed.
export async function morning(kv, when, notify, fetcher = fetch) {
  if (hourOf(when) < START_HOUR) return [];
  const day = dayOf(when);
  const list = await ids(kv);
  const done = [];
  let keep = list;
  for (const id of list) {
    const rec = await kv.get('rl:' + id, 'json');
    if (!rec || when - (rec.seen || 0) > FORGET) {
      keep = keep.filter(x => x !== id);
      await kv.delete('rl:' + id); await kv.delete('rf:' + id);
      continue;
    }
    if (rec.day === day || when - (rec.at || 0) < RETRY) continue;
    if (done.length >= PER_TICK) continue; // the rest are done in the next runs
    const r = await fetchRoster(kv, id, fetcher, when);
    done.push({ id, ok: r.rec.ok, changed: r.changed });
    if (r.changed && notify) await notify(id, r.rec);
  }
  if (keep.length !== list.length) await kv.put('rlinks', JSON.stringify(keep));
  return done;
}

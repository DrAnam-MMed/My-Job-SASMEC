// Downloads a file from a OneDrive "anyone with the link" share link, without signing in.
// Used by the push server's morning timer, and by tools/roster-check.mjs to test a link.

const b64u = s => btoa(unescape(encodeURIComponent(s))).replace(/=+$/, '').replace(/\//g, '_').replace(/\+/g, '-');
const UA = 'Mozilla/5.0 (compatible; MyJobSASMEC/1.0)';

// The long onedrive.live.com links carry the real 1drv.ms share link, base64-encoded, in ?redeem=
export function shareUrl(link) {
  link = String(link || '').trim();
  try {
    const r = new URL(link).searchParams.get('redeem');
    if (r) { const b = r.replace(/-/g, '+').replace(/_/g, '/'); return atob(b + '==='.slice((b.length + 3) % 4)); }
  } catch (e) {}
  return link;
}

export const okLink = link => {
  try {
    const u = new URL(String(link || '').trim());
    return u.protocol === 'https:' && /(^|\.)(1drv\.ms|onedrive\.live\.com|onedrive\.com|sharepoint\.com)$/i.test(u.hostname);
  } catch (e) { return false; }
};

const isZip = buf => buf.byteLength > 100 && new Uint8Array(buf, 0, 2).join() === '80,75'; // "PK": .xlsx files are zip files

async function getFile(url, headers, fetcher) {
  const r = await fetcher(url, { headers: { 'User-Agent': UA, ...headers }, redirect: 'follow' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const buf = await r.arrayBuffer();
  if (!isZip(buf)) throw new Error('not a spreadsheet (' + (r.headers.get('content-type') || '?') + ')');
  return buf;
}

// Tries the ways OneDrive serves shared files, in turn. Returns {buf, name, how} or throws with every reason.
export async function download(link, fetcher = fetch) {
  const s = shareUrl(link);
  const id = 'u!' + b64u(s);
  const tries = [];
  // 1. the classic public shares API
  tries.push(['api', async () => {
    const meta = await fetcher(`https://api.onedrive.com/v1.0/shares/${id}/driveItem`, { headers: { 'User-Agent': UA } });
    const m = meta.ok ? await meta.json() : {};
    const buf = await getFile(`https://api.onedrive.com/v1.0/shares/${id}/root/content`, {}, fetcher);
    return { buf, name: m.name || '' };
  }]);
  // 2. the way OneDrive's own web page does it: an anonymous token, then the newer API
  tries.push(['badger', async () => {
    const t = await fetcher('https://api-badgerp.svc.ms/v1.0/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ appId: '5cbed6ac-a083-4e14-b191-b4ba07653de2' }),
    });
    if (!t.ok) throw new Error('token HTTP ' + t.status);
    const tok = (await t.json()).token;
    const h = { Authorization: 'Badger ' + tok, Prefer: 'autoredeem' };
    const base = `https://my.microsoftpersonalcontent.com/_api/v2.0/shares/${id}/driveitem`;
    const meta = await fetcher(base, { headers: { 'User-Agent': UA, ...h } });
    if (!meta.ok) throw new Error('item HTTP ' + meta.status);
    const m = await meta.json();
    const dl = m['@content.downloadUrl'] || m['@microsoft.graph.downloadUrl'];
    const buf = dl ? await getFile(dl, {}, fetcher) : await getFile(base + '/content', h, fetcher);
    return { buf, name: m.name || '' };
  }]);
  // 3. the share link itself with download=1
  tries.push(['direct', async () => {
    const u = new URL(s); u.searchParams.set('download', '1');
    return { buf: await getFile(u.toString(), {}, fetcher), name: '' };
  }]);
  const why = [];
  for (const [how, fn] of tries) {
    try { const r = await fn(); return { ...r, how }; } catch (e) { why.push(how + ': ' + (e && e.message || e)); }
  }
  throw new Error(why.join('; '));
}

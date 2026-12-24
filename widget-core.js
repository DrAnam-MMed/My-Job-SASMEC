// My Job SASMEC widget for Scriptable: the part that draws the widget.
// You don't paste this file. The short script you copy from the app ("widget.js") downloads the newest copy
// of this file each time the widget refreshes, so changes to the design reach your phone by themselves.
// It shows today's duty (or tomorrow's once today's shift is over) and the next days.
// Follows the phone's light or dark mode. Each kind of duty has its own colour and symbol.
module.exports = async function run(DATA_URL, PHOTO) {
const fm = FileManager.local();
const cacheFile = fm.joinPath(fm.documentsDirectory(), 'myjob-sasmec-widget.json');

async function load() {
  try {
    const r = new Request(DATA_URL);
    r.timeoutInterval = 12;
    const j = await r.loadJSON();
    if (j && Array.isArray(j.days)) { fm.writeString(cacheFile, JSON.stringify(j)); return j; }
  } catch (e) {}
  try { if (fm.fileExists(cacheFile)) return JSON.parse(fm.readString(cacheFile)); } catch (e) {}
  return null;
}

// ---- look ----
const dyn = (light, dark) => Color.dynamic(new Color(light), new Color(dark));
const BG = dyn('#FFFFFF', '#1C1C1E');
const INK = dyn('#111418', '#F5F5F7');
const MUTED = dyn('#6B7076', '#9A9AA1');
const RULE = dyn('#E9EAEC', '#2E2E31');
// colour and SF Symbol for each kind of day
const KINDS = {
  call: { c: dyn('#D23F31', '#FF6A5C'), s: 'staroflife.fill' },
  passive: { c: dyn('#C76A12', '#FFA348'), s: 'moon.stars.fill' },
  pm: { c: dyn('#4F46C8', '#8E88FF'), s: 'sunset.fill' },
  work: { c: dyn('#0F766E', '#2DD4BF'), s: 'sun.max.fill' },
  study: { c: dyn('#0F766E', '#2DD4BF'), s: 'book.fill' },
  post: { c: dyn('#6B7076', '#A1A1A8'), s: 'bed.double.fill' },
  leave: { c: dyn('#6B7076', '#A1A1A8'), s: 'airplane' },
  off: { c: dyn('#6B7076', '#A1A1A8'), s: 'leaf.fill' },
  none: { c: dyn('#6B7076', '#A1A1A8'), s: 'calendar' },
};
function kindOf(x) {
  const k = (x.kind || '').toLowerCase(), l = (x.label || '').toUpperCase();
  if (k === 'on-call') return KINDS.call;
  if (k === 'passive call') return KINDS.passive;
  if (k === 'pm shift') return KINDS.pm;
  if (k === 'post-call') return KINDS.post;
  if (k === 'leave' || (/leave/.test(k) && l !== 'OFF')) return KINDS.leave;
  if (/off|weekend|holiday/.test(k)) return KINDS.off;
  if (k === 'not on the roster') return KINDS.none;
  if (/^(AD|C)$/.test(l) || /academic|course/i.test(x.jobs || '')) return KINDS.study;
  return KINDS.work;
}

const F = {
  hero: s => Font.heavyRoundedSystemFont(s),
  bold: s => Font.boldRoundedSystemFont(s),
  semi: s => Font.semiboldRoundedSystemFont(s),
  med: s => Font.mediumRoundedSystemFont(s),
};

// ---- dates ----
const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const toDate = ds => { const [y, m, d] = ds.split('-').map(Number); return new Date(y, m - 1, d); };
const atTime = (ds, t, plusDay) => { const [h, mi] = t.split(':').map(Number); const d = toDate(ds); d.setDate(d.getDate() + (plusDay ? 1 : 0)); d.setHours(h, mi, 0, 0); return d; };
const wk = ds => toDate(ds).toLocaleDateString('en-GB', { weekday: 'short' });
const dateLine = ds => toDate(ds).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const shortLabel = x => x.label || (x.kind === 'Not on the roster' ? '—' : x.kind);
// the line under the big label: what kind of day it is, unless the label already says it
function kindLine(x) {
  const k = x.kind || '';
  if (k === 'Normal shift') return x.jobs || 'Normal shift';
  if (k === 'Off / leave') return x.label === 'OFF' ? 'Day off' : 'Leave';
  return k;
}

// which day to show big: a shift still running from yesterday, else today until its shift ends, then tomorrow
function pick(days, now) {
  const by = {}; days.forEach(x => by[x.d] = x);
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const y = new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1), tm = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1);
  const Y = by[iso(y)], T = by[iso(t)], N = by[iso(tm)];
  if (Y && Y.in && Y.next && now < atTime(Y.d, Y.out, 1)) return { x: Y, head: 'Now', rest: days.filter(x => x.d >= iso(t)) };
  if (T && !(T.in && now >= atTime(T.d, T.out, T.next))) return { x: T, head: 'Today', rest: days.filter(x => x.d > T.d) };
  if (N) return { x: N, head: 'Tomorrow', rest: days.filter(x => x.d > N.d) };
  const later = days.filter(x => x.d > iso(t));
  return later.length ? { x: later[0], head: wk(later[0].d), rest: later.slice(1) } : null;
}

// ---- building blocks ----
function txt(stack, s, font, color, opts = {}) {
  const t = stack.addText(String(s));
  t.font = font;
  t.textColor = color;
  t.lineLimit = opts.lines || 1;
  t.minimumScaleFactor = opts.scale || 0.75;
  return t;
}
function symbol(stack, name, size, color) {
  const sym = SFSymbol.named(name) || SFSymbol.named('calendar');
  sym.applyFont(Font.semiboldSystemFont(size));
  const img = stack.addImage(sym.image);
  img.imageSize = new Size(size + 2, size + 2);
  img.tintColor = color;
  return img;
}

// your round profile picture, if the app put one in
let avatarImg;
function avatar(stack, size) {
  if (!PHOTO || /^__/.test(PHOTO)) return;
  try { avatarImg = avatarImg || Image.fromData(Data.fromBase64String(PHOTO)); } catch (e) { return; }
  if (!avatarImg) return;
  const img = stack.addImage(avatarImg);
  img.imageSize = new Size(size, size);
  img.cornerRadius = size / 2;
}
// a link that opens this script on one day (Scriptable runs it with ?day=...)
const dayUrl = ds => 'scriptable:///run/' + encodeURIComponent(Script.name()) + '?day=' + ds;
// your own name, sent by the app: "Dr First Second"
const myName = data => String((data && data.me) || '').replace(/\s+/g, ' ').trim(); // your full name, as the app has it
// "Dr Aisyah Rahman, Dr Hafiz Omar" -> "Aisyah, Hafiz" where space is short
const firstNames = t => String(t || '').split(/,\s*/).map(n => n.replace(/^(Dr|Prof|Assoc Prof|Dato|Datuk)\.?\s+/i, '').split(/\s+/)[0]).filter(Boolean).join(', ');

// top line: symbol + "Today" in the duty colour, the date on the right
function header(stack, p, k, compact) {
  const h = stack.addStack();
  h.centerAlignContent();
  symbol(h, k.s, compact ? 12 : 13, k.c);
  h.addSpacer(5);
  txt(h, p.head, F.bold(compact ? 13 : 14), k.c);
  h.addSpacer();
  txt(h, compact ? toDate(p.x.d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' }) : dateLine(p.x.d), F.semi(compact ? 13 : 14), MUTED);
  if (PHOTO && !/^__/.test(PHOTO)) { h.addSpacer(6); avatar(h, compact ? 20 : 26); }
}

// the big duty: label, what it is, and the time pill
function hero(stack, p, size, team) {
  const x = p.x, k = kindOf(x);
  txt(stack, shortLabel(x), F.hero(size), INK, { scale: 0.5 });
  const kl = kindLine(x);
  if (kl && kl !== x.label) { stack.addSpacer(1); txt(stack, kl, F.semi(13), MUTED, { scale: 0.8 }); }
  if (x.in) {
    stack.addSpacer(8);
    const pill = stack.addStack();
    pill.backgroundColor = k.c;
    pill.cornerRadius = 9;
    pill.setPadding(4, 8, 4, 8);
    pill.centerAlignContent();
    txt(pill, x.in + ' – ' + x.out, F.bold(14), Color.white(), { scale: 0.7 });
    if (x.next) { pill.addSpacer(4); txt(pill, '+1', F.bold(11), new Color('#FFFFFF', 0.8)); }
  }
  // who you work with today
  if (team && x.team) {
    stack.addSpacer(6);
    const t = stack.addStack(); t.centerAlignContent();
    symbol(t, 'person.2.fill', 10, MUTED); t.addSpacer(4);
    txt(t, team === 'full' ? x.team : firstNames(x.team), F.med(12), MUTED, { scale: 0.7 });
  }
}

// one line in the list of coming days
function row(stack, x) {
  const k = kindOf(x);
  const r = stack.addStack();
  r.centerAlignContent();
  const d = r.addStack(); d.size = new Size(30, 0);
  txt(d, wk(x.d), F.semi(12), MUTED);
  d.addSpacer();
  r.addSpacer(4);
  symbol(r, k.s, 10, k.c);
  r.addSpacer(6);
  txt(r, shortLabel(x), F.bold(13), INK, { scale: 0.7 });
  r.addSpacer();
  txt(r, x.in ? x.in + (x.next ? '+' : '') : '', F.med(12), MUTED);
  return r;
}

// a fuller line for the large widget: a soft band with label, what it is, and the whole time
const BAND = dyn('#F2F3F5', '#2A2A2D');
function bandRow(stack, x) {
  const k = kindOf(x);
  const r = stack.addStack();
  r.backgroundColor = BAND;
  r.cornerRadius = 10;
  r.setPadding(4, 10, 4, 10);
  r.centerAlignContent();
  const d = r.addStack(); d.size = new Size(32, 0);
  txt(d, wk(x.d), F.semi(12), MUTED);
  d.addSpacer();
  symbol(r, k.s, 11, k.c);
  r.addSpacer(7);
  txt(r, shortLabel(x), F.bold(14), INK, { scale: 0.7 });
  const kl = x.team ? firstNames(x.team) : kindLine(x);
  if (kl && kl !== x.label && kl.indexOf(x.label + ' ') !== 0) { r.addSpacer(6); txt(r, kl, F.med(12), MUTED, { scale: 0.6 }); }
  r.addSpacer();
  if (x.in) txt(r, x.in + '–' + x.out + (x.next ? ' +1' : ''), F.semi(12), MUTED);
  return r;
}

function stale(w, data, now) {
  if (!data.at || now - data.at < 36 * 3600e3) return;
  w.addSpacer(4);
  txt(w, 'Open My Job to refresh', F.med(10), MUTED);
}

async function build() {
  const data = await load();
  const fam = config.widgetFamily || 'medium';
  const w = new ListWidget();
  w.refreshAfterDate = new Date(Date.now() + 30 * 60000);
  const lock = /^accessory/.test(fam);
  if (!lock) { w.backgroundColor = BG; w.setPadding(15, 15, 15, 15); }
  const now = new Date();
  const p = data && data.days && data.days.length ? pick(data.days, now) : null;

  if (!p) {
    const msg = !data || !data.days || !data.days.length ? 'Open My Job with your roster loaded' : 'Open My Job when the next roster arrives';
    if (lock) { txt(w, 'My Job', F.bold(13), Color.white()); txt(w, msg, F.med(12), Color.white(), { lines: 2 }); return w; }
    const h = w.addStack(); h.centerAlignContent(); symbol(h, 'calendar', 13, KINDS.work.c); h.addSpacer(5); txt(h, 'My Job', F.bold(14), KINDS.work.c);
    w.addSpacer();
    txt(w, 'No duty to show', F.bold(17), INK);
    w.addSpacer(2);
    txt(w, msg, F.med(13), MUTED, { lines: 2 });
    return w;
  }

  const x = p.x, k = kindOf(x), nx = p.rest[0];
  if (!lock) w.url = dayUrl(x.d);

  // ---- Lock Screen (iOS draws these in one tint) ----
  if (fam === 'accessoryInline') {
    txt(w, p.head + ' ' + shortLabel(x) + (x.in ? ' · ' + x.in + '–' + x.out : ''), F.semi(12), Color.white());
    return w;
  }
  if (fam === 'accessoryCircular') {
    w.addAccessoryWidgetBackground = true;
    const s = w.addStack(); s.layoutVertically(); s.centerAlignContent();
    const top = s.addStack(); top.addSpacer(); symbol(top, k.s, 10, Color.white()); top.addSpacer();
    const a = txt(s, shortLabel(x), F.hero(15), Color.white(), { scale: 0.5 }); a.centerAlignText();
    const b = txt(s, x.in || p.head, F.semi(10), Color.white()); b.centerAlignText();
    return w;
  }
  if (fam === 'accessoryRectangular') {
    const h = w.addStack(); h.centerAlignContent();
    symbol(h, k.s, 11, Color.white()); h.addSpacer(4);
    txt(h, p.head, F.semi(12), Color.white()).textOpacity = 0.8;
    txt(w, shortLabel(x) + (x.in ? '  ' + x.in + '–' + x.out : ''), F.bold(16), Color.white(), { scale: 0.6 });
    if (nx) txt(w, wk(nx.d) + ' · ' + shortLabel(nx) + (nx.in ? ' ' + nx.in : ''), F.med(12), Color.white()).textOpacity = 0.8;
    return w;
  }

  // ---- Home Screen ----
  if (fam === 'small') {
    header(w, p, k, true);
    w.addSpacer();
    hero(w, p, x.team ? 32 : 38, 'short');
    if (!x.in && nx) { w.addSpacer(6); txt(w, wk(nx.d) + ' · ' + shortLabel(nx) + (nx.in ? ' ' + nx.in : ''), F.semi(12), MUTED); }
    stale(w, data, now);
    return w;
  }

  if (fam === 'medium') {
    const main = w.addStack();
    const left = main.addStack(); left.layoutVertically(); left.size = new Size(138, 0);
    header(left, p, k, true);
    left.addSpacer();
    hero(left, p, x.team ? 30 : 36, 'short');
    main.addSpacer(14);
    const line = main.addStack(); line.size = new Size(1, 0); line.backgroundColor = RULE;
    main.addSpacer(14);
    const right = main.addStack(); right.layoutVertically();
    txt(right, 'Next', F.bold(13), MUTED);
    right.addSpacer(6);
    p.rest.slice(0, 5).forEach((r, i) => { if (i) right.addSpacer(5); row(right, r).url = dayUrl(r.d); });
    right.addSpacer();
    stale(w, data, now);
    return w;
  }

  // large: you (photo and name) and today's duty on the left, the date big on the right, then the coming days.
  // Tapping the day or any coming day opens that day in Scriptable with the full team.
  // you: photo, full name, and whose duty is shown (Today / Tomorrow)
  const me = w.addStack(); me.centerAlignContent();
  if (PHOTO && !/^__/.test(PHOTO)) { avatar(me, 48); me.addSpacer(10); }
  const who = me.addStack(); who.layoutVertically();
  txt(who, myName(data) || 'My Job', F.bold(16), INK, { lines: 2, scale: 0.6 });
  who.addSpacer(2);
  const hd = who.addStack(); hd.centerAlignContent();
  symbol(hd, k.s, 12, k.c); hd.addSpacer(4); txt(hd, p.head, F.bold(14), k.c);
  me.addSpacer();
  w.addSpacer(6);
  // the duty on the left, today's date big on the right (the duty can be tomorrow's, and says so above)
  const top = w.addStack();
  top.topAlignContent();
  top.url = dayUrl(x.d);
  const left = top.addStack(); left.layoutVertically();
  hero(left, p, 42, 'short');
  top.addSpacer();
  const cal = top.addStack(); cal.layoutVertically(); cal.size = new Size(112, 0);
  const rightLine = (t2, font, color) => { const r = cal.addStack(); r.addSpacer(); txt(r, t2, font, color, { scale: 0.6 }); };
  rightLine(now.toLocaleDateString('en-GB', { weekday: 'long' }), F.bold(14), KINDS.work.c);
  rightLine(String(now.getDate()), F.hero(60), INK);
  rightLine(now.toLocaleDateString('en-GB', { month: 'long' }), F.bold(14), MUTED);
  w.addSpacer(8);
  txt(w, 'Coming days', F.bold(13), MUTED);
  w.addSpacer(7);
  // the rows share out the space that is left, so the widget is filled top to bottom
  // sized so the widget keeps its top and bottom margins on every iPhone
  const list = p.rest.slice(0, x.in && x.team ? 4 : 5), spread = list.length >= 4;
  list.forEach((r, i) => { if (i) { if (spread) w.addSpacer(); else w.addSpacer(6); } bandRow(w, r).url = dayUrl(r.d); });
  if (!spread) w.addSpacer();
  stale(w, data, now);
  return w;
}

// ---- the day in full, when a day on the widget is tapped ----
async function showDay(ds) {
  const data = await load();
  const x = data && data.days && data.days.find(d => d.d === ds);
  const t = new UITable();
  t.showSeparators = true;
  const head = new UITableRow(); head.height = 92; head.isHeader = true;
  const hc = head.addText(x ? shortLabel(x) : 'No duty', toDate(ds).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }));
  hc.titleFont = Font.heavyRoundedSystemFont(34); hc.subtitleFont = Font.semiboldRoundedSystemFont(15);
  if (x) hc.titleColor = kindOf(x).c;
  t.addRow(head);
  const line = (a, b) => { const r = new UITableRow(); r.height = 52; const c = r.addText(a, b); c.titleFont = Font.semiboldRoundedSystemFont(16); c.subtitleFont = Font.regularRoundedSystemFont(13); c.subtitleColor = Color.gray(); t.addRow(r); };
  if (!x) line('Not in the widget', 'Open My Job to see this day.');
  else {
    const kl = kindLine(x);
    if (kl && kl !== x.label) line(kl, x.jobs && x.jobs !== kl ? x.jobs : '');
    if (x.in) line('Sign in ' + x.in + ' · sign out ' + x.out + (x.next ? ' next day' : ''), '');
    const team = (x.tf || '').split(';').filter(Boolean).map(v => v.split('|'));
    const sec = new UITableRow(); sec.isHeader = true; sec.height = 40;
    const sc = sec.addText(team.length ? 'Working with you' : (x.in ? 'Working with you' : '')); sc.titleFont = Font.boldRoundedSystemFont(14); sc.titleColor = Color.gray();
    if (x.in || team.length) t.addRow(sec);
    if (team.length) team.forEach(([n, title]) => line(n, title || ''));
    else if (x.team) x.team.split(/,\s*/).forEach(n => line(n, ''));
    else if (x.in) line('No one else listed', '');
  }
  await t.present(false);
}

const tapped = args.queryParameters && args.queryParameters.day;
if (tapped && config.runsInApp) await showDay(tapped);
else {
  const widget = await build();
  if (config.runsInWidget || config.runsInAccessoryWidget) Script.setWidget(widget);
  else await widget.presentLarge();
}
Script.complete();
};

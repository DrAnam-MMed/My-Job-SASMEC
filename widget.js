// My Job SASMEC widget for Scriptable (iPhone Home Screen and Lock Screen).
// Made by the My Job SASMEC app: copy it from "Widgets & Apple Watch", paste it into Scriptable as a new script.
// It shows today's duty (or tomorrow's once today's shift is over) and the next days.
const DATA_URL = '__DATA_URL__';

const TEAL = new Color('#0F766E'), DARK = new Color('#0B4F4A'), AMBER = new Color('#F5B731'), WHITE = Color.white(), SOFT = new Color('#FFFFFF', 0.72);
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

const pad = n => String(n).padStart(2, '0');
const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const atTime = (ds, t, plusDay) => { const [y, m, d] = ds.split('-').map(Number); const [h, mi] = t.split(':').map(Number); return new Date(y, m - 1, d + (plusDay ? 1 : 0), h, mi); };
const dayName = ds => { const [y, m, d] = ds.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' }); };
const times = x => x.in ? x.in + '–' + x.out + (x.next ? ' +1' : '') : '';
const short = x => x.label || (x.kind === 'Not on the roster' ? '—' : x.kind);

// which day to show big: a shift still running from yesterday, else today until its shift ends, then tomorrow
function pick(days, now) {
  const by = {}; days.forEach(x => by[x.d] = x);
  const t = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const y = new Date(t.getTime() - 864e5), tm = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1);
  const Y = by[iso(y)], T = by[iso(t)], N = by[iso(tm)];
  if (Y && Y.in && Y.next && now < atTime(Y.d, Y.out, 1)) return { x: Y, head: 'NOW', rest: days.filter(x => x.d >= iso(t)) };
  if (T && !(T.in && now >= atTime(T.d, T.out, T.next))) return { x: T, head: 'TODAY', rest: days.filter(x => x.d > T.d) };
  if (N) return { x: N, head: 'TOMORROW', rest: days.filter(x => x.d > N.d) };
  const later = days.filter(x => x.d > iso(t));
  return later.length ? { x: later[0], head: dayName(later[0].d).toUpperCase(), rest: later.slice(1) } : null;
}

function text(stack, s, size, color, weight) {
  const t = stack.addText(s);
  t.font = weight === 'bold' ? Font.boldSystemFont(size) : weight === 'semi' ? Font.semiboldSystemFont(size) : Font.systemFont(size);
  t.textColor = color || WHITE;
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.6;
  return t;
}

function bigDay(stack, p, small) {
  const x = p.x;
  text(stack, p.head + ' · ' + dayName(x.d), small ? 11 : 12, AMBER, 'semi');
  stack.addSpacer(2);
  text(stack, short(x), small ? 30 : 34, WHITE, 'bold');
  if (x.in) text(stack, (x.kind && x.kind !== 'Normal shift' ? x.kind + ' ' : '') + times(x), small ? 13 : 14, WHITE, 'semi');
  else if (x.kind && x.kind !== x.label) text(stack, x.kind, small ? 13 : 14, WHITE, 'semi');
  if (x.jobs) text(stack, x.jobs, 12, SOFT);
  if (x.team && !small) text(stack, 'with ' + x.team, 12, SOFT);
}

function row(stack, x) {
  const r = stack.addStack();
  r.centerAlignContent();
  const d = text(r, dayName(x.d), 12, SOFT); d.font = Font.mediumMonospacedSystemFont(12);
  r.addSpacer(8);
  text(r, short(x), 13, WHITE, 'bold');
  r.addSpacer();
  text(r, times(x), 12, SOFT);
}

async function build() {
  const data = await load();
  const fam = config.widgetFamily || 'medium';
  const w = new ListWidget();
  w.refreshAfterDate = new Date(Date.now() + 30 * 60000);
  const lock = /^accessory/.test(fam);
  if (!lock) {
    const g = new LinearGradient(); g.colors = [TEAL, DARK]; g.locations = [0, 1]; w.backgroundGradient = g;
    w.setPadding(14, 14, 14, 14);
  }
  if (!data || !data.days || !data.days.length) {
    if (lock) text(w, 'My Job: open the app', 12, WHITE, 'semi');
    else { text(w, 'My Job SASMEC', 14, AMBER, 'bold'); text(w, 'No duty yet. Open the app with your roster loaded.', 12, WHITE); }
    return w;
  }
  const now = new Date();
  const p = pick(data.days, now);
  if (!p) { text(w, lock ? 'My Job: roster ends' : 'Roster ends here. Open the app after the next roster arrives.', 12, WHITE); return w; }
  const x = p.x, nx = p.rest[0];
  const headShort = p.head === 'TOMORROW' ? 'Tmrw' : p.head === 'TODAY' ? 'Today' : p.head === 'NOW' ? 'Now' : dayName(x.d);

  if (fam === 'accessoryInline') { text(w, headShort + ': ' + short(x) + (x.in ? ' ' + times(x) : ''), 12); return w; }
  if (fam === 'accessoryCircular') {
    w.addAccessoryWidgetBackground = true;
    const s = w.addStack(); s.layoutVertically(); s.centerAlignContent();
    const a = text(s, headShort, 9, WHITE, 'semi'); a.centerAlignText();
    const b = text(s, short(x), 14, WHITE, 'bold'); b.centerAlignText();
    if (x.in) { const c = text(s, x.in, 10, WHITE); c.centerAlignText(); }
    return w;
  }
  if (fam === 'accessoryRectangular') {
    text(w, headShort + ' · ' + short(x), 14, WHITE, 'bold');
    text(w, x.in ? times(x) + (x.jobs ? ' · ' + x.jobs : '') : (x.kind || ''), 12, WHITE);
    if (nx) text(w, dayName(nx.d) + ': ' + short(nx) + (nx.in ? ' ' + nx.in : ''), 12, WHITE);
    return w;
  }
  if (fam === 'small') {
    bigDay(w, p, true);
    w.addSpacer();
    if (nx) text(w, dayName(nx.d) + ' · ' + short(nx) + (nx.in ? ' ' + nx.in : ''), 11, SOFT, 'semi');
    return w;
  }
  // medium and large: the day on the left, the next days on the right (large: below)
  const main = w.addStack();
  if (fam === 'medium') {
    const left = main.addStack(); left.layoutVertically(); left.size = new Size(150, 0);
    bigDay(left, p, true);
    main.addSpacer(10);
    const right = main.addStack(); right.layoutVertically();
    text(right, 'NEXT', 11, AMBER, 'semi'); right.addSpacer(3);
    p.rest.slice(0, 5).forEach(r => { row(right, r); right.addSpacer(2); });
  } else {
    main.layoutVertically();
    bigDay(main, p, false);
    main.addSpacer(12);
    text(main, 'NEXT DAYS', 11, AMBER, 'semi'); main.addSpacer(4);
    p.rest.slice(0, 8).forEach(r => { row(main, r); main.addSpacer(3); });
  }
  w.addSpacer();
  const f = text(w, 'Updated ' + new Date(data.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }), 9, SOFT);
  f.rightAlignText();
  return w;
}

const widget = await build();
if (config.runsInWidget) Script.setWidget(widget);
else if (config.runsInAccessoryWidget) Script.setWidget(widget);
else await widget.presentMedium();
Script.complete();

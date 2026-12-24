// My Job SASMEC widget for Scriptable (iPhone Home Screen and Lock Screen).
// Copied from "Widgets & Apple Watch" in the My Job app. Paste it into Scriptable as a new script named "My Job".
// You only paste this once: each time it runs it downloads the newest widget design (widget-core.js) from the app's
// website and keeps a copy on the phone, so it still works offline.
const DATA_URL = '__DATA_URL__';
const PHOTO = '__PHOTO__'; // your profile picture (JPEG, base64), put here by the app; it never leaves the phone
const CODE_URL = '__CODE_URL__';

const fm = FileManager.local();
const core = fm.joinPath(fm.documentsDirectory(), 'myjob-widget-core.js');
try {
  const r = new Request(CODE_URL + '?t=' + Date.now());
  r.timeoutInterval = 10;
  const code = await r.loadString();
  if (r.response && r.response.statusCode === 200 && /module\.exports/.test(code)) fm.writeString(core, code);
} catch (e) {}
if (!fm.fileExists(core)) {
  const w = new ListWidget();
  w.addText('My Job: connect to the internet once so the widget can load.').font = Font.mediumSystemFont(13);
  Script.setWidget(w);
  if (config.runsInApp) await w.presentMedium();
  Script.complete();
} else {
  await importModule(core)(DATA_URL, PHOTO);
}

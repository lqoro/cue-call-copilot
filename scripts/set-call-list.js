// set-call-list.js — gives Cue today's call list (business, trade, a real review detail, the one
// site problem, preview ready or not). Close Cue first, then:
//   node scripts/set-call-list.js my-list.txt      (a text file)
//   node scripts/set-call-list.js -                (reads the text from the pipe / clipboard)
//   node scripts/set-call-list.js --clear
// Saved on this PC only, in Cue's settings. For follow-up days, start the list's first line with
// "Call list: ... (follow-up calls to everyone we texted)" so Cue opens with the video you sent.
const fs = require('fs');
const { appDataDir } = require('./prepare-models');
const { patchSettings } = require('./settings-file');

const MAX = 8000;
function setCallList(text, dir = appDataDir()) {
  const t = String(text || '').replace(/\r\n/g, '\n').trim();
  if (t.length > MAX) throw new Error(`The list is ${t.length} characters; the limit is ${MAX}. Split it into two days.`);
  patchSettings(dir, { callContext: t });
  return t.length;
}

if (require.main === module) {
  const arg = process.argv[2];
  try {
    if (!arg) throw new Error('Usage: node scripts/set-call-list.js file.txt | - | --clear');
    const text = arg === '--clear' ? '' : fs.readFileSync(arg === '-' ? 0 : arg, 'utf8');
    const n = setCallList(text);
    console.log(n ? `Call list saved (${n} characters). Start Cue.` : 'Call list cleared.');
  } catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { setCallList, MAX };

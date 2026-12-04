// settings-file.js — edits Cue's settings file (cue-data.json in the app-data folder) while
// Cue is NOT running. Atomic write, owner-only permissions. Never reads or writes any key.
const fs = require('fs');
const path = require('path');

function patchSettings(dir, patch) {
  const file = path.join(dir, 'cue-data.json');
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw new Error(`Cannot read ${file}: ${e.message}`); }
  Object.assign(data, patch);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return data;
}
module.exports = { patchSettings };

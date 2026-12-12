// legacy-history.js — the caller build keeps no meeting history. A meetings.json in its data folder may belong to the FULL Cue app
// (both use the folder "Cue"), so this build never deletes it by itself. It only reports it; removal is an explicit upgrade step
// (scripts/upgrade-check.js --remove) and every failure is returned, never swallowed.
const fs = require('fs');
const path = require('path');

const FILE = 'meetings.json';

/** {found, file, count, callerStamped}: looks only. callerStamped = the file says a caller build wrote it. */
function check(dir, fsx = fs) {
  const file = path.join(String(dir || ''), FILE);
  try {
    if (!fsx.existsSync(file)) return { found: false, file, count: 0, callerStamped: false };
    let count = 0, callerStamped = false;
    try {
      const j = JSON.parse(fsx.readFileSync(file, 'utf8'));
      const list = Array.isArray(j) ? j : (j && Array.isArray(j.meetings) ? j.meetings : []);
      count = list.length;
      callerStamped = !!(j && !Array.isArray(j) && j.callerBuild === true);
    } catch (e) { /* unreadable: still reported */ }
    return { found: true, file, count, callerStamped };
  } catch (e) {
    return { found: false, file, count: 0, callerStamped: false, error: String((e && e.message) || e) };
  }
}

/** Explicit upgrade step: removes the file. Returns {removed, error?}; a failure is reported, the file is left alone. */
function remove(dir, fsx = fs) {
  const st = check(dir, fsx);
  if (st.error) return { removed: false, error: st.error };
  if (!st.found) return { removed: false };
  try { fsx.unlinkSync(st.file); return { removed: true, file: st.file }; } catch (e) { return { removed: false, file: st.file, error: String((e && e.message) || e) }; }
}

module.exports = { check, remove, FILE };

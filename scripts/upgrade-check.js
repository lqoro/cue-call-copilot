#!/usr/bin/env node
// Upgrade check for an existing install: reports an old meeting history file in the Cue data folder.
//   node scripts/upgrade-check.js <data folder>            only looks
//   node scripts/upgrade-check.js <data folder> --remove   removes it (explicit step; check first that it is not the full Cue app's history)
const { check, remove } = require('../src/legacy-history');
const dir = process.argv[2];
if (!dir) { console.error('Give the Cue data folder as the first argument.'); process.exit(2); }
const st = check(dir);
if (st.error) { console.error(`Could not look: ${st.error}`); process.exit(1); }
if (!st.found) { console.log('No old meeting history here.'); process.exit(0); }
console.log(`Found ${st.file} (${st.count} meetings${st.callerStamped ? ', written by a caller build' : ', NOT stamped as a caller build: it may be the full Cue app\'s history'}). This build does not use it.`);
if (process.argv.includes('--remove')) {
  const r = remove(dir);
  if (r.error) { console.error(`Could not remove it: ${r.error}`); process.exit(1); }
  console.log('Removed.');
}

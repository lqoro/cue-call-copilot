// Imports a profile pack from the command line (the same thing as Settings > Style > Import profile file):
//   node scripts/import-profile.js "C:\Users\you\Downloads\my-profile.cueprofile.json"
//   node scripts/import-profile.js --remove        goes back to the blank app
// Close Cue first, then start it again.
const path = require('path');
const edition = require('../src/edition');
const pack = require('../src/profile-pack');
const dataDir = pack.userDataDir(edition.userDataName);
const arg = process.argv[2];
if (arg === '--remove') { pack.remove(dataDir); console.log('Imported profile removed. Cue is blank again.'); process.exit(0); }
if (!arg) { console.log('Usage: node scripts/import-profile.js <file.cueprofile.json>   (or --remove)'); process.exit(2); }
const r = pack.install(path.resolve(arg), dataDir);
if (!r.ok) { console.log('Could not import: ' + r.error); process.exit(1); }
console.log(`Imported "${r.pack.label}" (${r.pack.id}) into ${dataDir}. Start Cue to use it.`);

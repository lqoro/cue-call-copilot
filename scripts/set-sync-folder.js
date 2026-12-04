// set-sync-folder.js — where Cue writes call notes and looks for an updated brief (a folder that Google Drive for
// desktop keeps in sync). Default: C:\Users\<you>\Google Drive\Cue Sync  (the notes go to notes-in\, a new brief is read from profile-out\).
//   node scripts/set-sync-folder.js                      shows the folder Cue uses now
//   node scripts/set-sync-folder.js "G:\My Drive\Cue Sync"
//   node scripts/set-sync-folder.js --default            back to the default
// The folder itself is never created (a made-up local copy would never reach anyone): it must already be there through Google Drive. Only files are used: no Google sign-in or key is ever put in Cue.
const fs = require('fs');
const path = require('path');
const { appDataDir } = require('./prepare-models');
const { patchSettings } = require('./settings-file');
const edition = require('../src/edition');
const driveSync = require('../src/drive-sync');

function current(dir = appDataDir()) {
  let s = {}; try { s = JSON.parse(fs.readFileSync(path.join(dir, 'cue-data.json'), 'utf8')); } catch (_) { /* none yet */ }
  return driveSync.resolveRoot({ sync: edition.sync, settings: s });
}
const ensure = driveSync.ensureFolders;

if (require.main === module) {
  const arg = process.argv.slice(2).join(' ').trim();
  try {
    if (!edition.sync) throw new Error('This build has no shared folder.');
    if (arg === '--default') patchSettings(appDataDir(), { syncRoot: '' });
    else if (arg) patchSettings(appDataDir(), { syncRoot: arg.replace(/^"|"$/g, '') });
    const root = current();
    if (!fs.existsSync(root)) {
      console.log(`The shared folder was not found at ${root}.\nIn Google Drive on the web: Shared with me > right-click "${path.basename(root)}" > Organize > Add shortcut > My Drive. Wait until Drive for desktop shows it, then run Check Cue.bat.\nIf it is somewhere else: node scripts\\set-sync-folder.js "<folder>"`);
      process.exit(arg ? 1 : 0);
    }
    ensure(root);
    console.log(`Cue writes call notes to ${path.join(root, 'notes-in')}\nand reads a new brief from ${path.join(root, 'profile-out')}${arg ? '\nRestart Cue.' : ''}`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { current, ensure };

// A made-up profile pack (test/fixtures/example.cueprofile.json) installed into a temp app-data folder, and the edition it gives.
const fs = require('fs');
const os = require('os');
const path = require('path');
const pack = require('../../src/profile-pack');
const FILE = path.join(__dirname, '..', 'fixtures', 'example.cueprofile.json');
function installed(callerName = 'Alex') {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-fx-'));
  const r = pack.install(FILE, dataDir);
  if (!r.ok) throw new Error(r.error);
  const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-fb-'));
  const build = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'build.json'), 'utf8'));
  fs.writeFileSync(path.join(buildDir, 'build.json'), JSON.stringify({ ...build, caller: { name: callerName } }));
  const { loadEdition } = require('../../src/edition');
  return { dataDir, buildDir, pack: r.pack, ed: loadEdition(buildDir, fs, dataDir), FILE };
}
module.exports = { installed, FILE };

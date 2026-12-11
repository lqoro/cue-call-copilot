// Runs the tests against an empty app-data folder, so a profile pack you imported never changes the results.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-test-data-'));
// The download has no sample profile (it is developer-only), so the tests that install it are left out there.
const NEEDS_FIXTURE = ['profile-pack.test.js', 'caller-build.test.js', 'call-list.test.js'];
const haveFixture = fs.existsSync(path.join(__dirname, '..', 'test', 'fixtures', 'example.cueprofile.json'));
const files = fs.readdirSync(path.join(__dirname, '..', 'test')).filter((f) => f.endsWith('.test.js') && (haveFixture || !NEEDS_FIXTURE.includes(f))).map((f) => path.join('test', f));
const r = spawnSync(process.execPath, ['--test', ...files], { cwd: path.join(__dirname, '..'), stdio: 'inherit', env: { ...process.env, CUE_USER_DATA: dir } });
try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* temp */ }
process.exit(r.status === null ? 1 : r.status);

// The blank-release check: this repo is public and the download ships with NO business data. The gate (scripts/blank-gate.js)
// checks the FINAL download: an exact approved file list, then every file in it (vendor too, binary or text), the ZIP's names
// and comment. These tests run it on the real files and on deliberately bad fixtures; a failure prints only paths and categories.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const gate = require('../scripts/blank-gate');

const root = path.join(__dirname, '..');
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
const hasGit = fs.existsSync(path.join(root, '.git')) && sh('git', ['--version']).status === 0;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cue-blank-'));
const rm = (d) => fs.rmSync(d, { recursive: true, force: true });

/** What the customer download holds: the tracked and new files of this repo, minus the developer-only ones. Copied to a folder. */
function customerCopy() {
  if (!hasGit) return null;
  const files = sh('git', ['ls-files', '-co', '--exclude-standard']).stdout.split('\n').filter(Boolean).filter((f) => !gate.CUSTOMER_EXCLUDE.includes(f) && fs.existsSync(path.join(root, f)));
  const dir = tmp();
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.copyFileSync(path.join(root, f), path.join(dir, f)); }
  return dir;
}
const SKIP_NO_GIT = hasGit ? false : 'no git here (this is the download itself)';

test('the approved file list is exact: the customer download has no more and no less, and the sample profile is left out', { skip: SKIP_NO_GIT }, () => {
  const dir = customerCopy();
  try { assert.deepStrictEqual(gate.checkFolder(dir), []); } finally { rm(dir); }
  const manifest = gate.approvedList();
  assert.deepStrictEqual(manifest.filter((f) => f.startsWith('memory/')), ['memory/example-profile.md']);
  assert.ok(!manifest.some((f) => /\.cueprofile\.json$/i.test(f)), 'no profile pack in the download');
  assert.ok(!manifest.includes('test/fixtures/example.cueprofile.json'));
  const attrs = fs.readFileSync(path.join(root, '.gitattributes'), 'utf8');
  for (const f of gate.CUSTOMER_EXCLUDE) assert.ok(attrs.split('\n').includes(`${f} export-ignore`), `.gitattributes leaves ${f} out of the ZIP`);
  assert.ok(fs.existsSync(path.join(root, 'test/fixtures/example.cueprofile.json')), 'the developer repo keeps the fixture');
});

test('the gate fails on each kind of leak, anywhere (including calls/ and vendor/), and prints only the path and the category', { skip: SKIP_NO_GIT }, () => {
  const PHONE10 = '2145550142'.replace('555', '867'); // a real-looking contiguous number (not the 555 example range)
  const cases = [
    ['calls/2026-12-10.jsonl', '{"business":"Some Roofing","outcome":"callback"}\n', 'forbidden-file-type'],
    ['vendor/app-link/notes.txt', `call ${PHONE10} tomorrow\n`, 'phone-number'],
    ['README.md', `\nText me on ${PHONE10}.\n`, 'phone-number'],
    ['README.md', '\nCall (214) 867-5309 now.\n', 'phone-number'],
    ['README.md', '\nCall +1 214 867 5309 now.\n', 'phone-number'],
    ['memory/example-profile.md', '\nWrite to sam@realcompany.io\n', 'email-address'],
    ['memory/team-brief.txt', fs.readFileSync(path.join(root, 'test/fixtures/example.cueprofile.json'), 'utf8'), 'profile-pack'], // a renamed profile
    ['notes/export.dat', '{"format":"cue-profile-pack/1","id":"x"}', 'profile-pack'],
    ['scripts/keys.txt', 'API_KEY = "abcd1234EFGH5678ijkl9012"\n', 'secret-shaped'],
    ['scripts/keys2.txt', 'sk-' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3\n', 'secret-shaped'],
    ['renderer/one-call.json', '{"call_id":"20261210-x","list_business":"Some Roofing"}', 'call-record'],
    ['Lead.csv', 'business,phone\n', 'forbidden-file-type']
  ];
  for (const [file, content, category] of cases) {
    const dir = customerCopy();
    try {
      const target = path.join(dir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (fs.existsSync(target) && file.endsWith('.md')) fs.appendFileSync(target, content); else fs.writeFileSync(target, content);
      const problems = gate.checkFolder(dir);
      assert.ok(problems.some((p) => p.path === file && p.category === category), `${file} should fail as ${category}; got ${JSON.stringify(problems)}`);
      // the report names paths and categories only
      assert.ok(problems.every((p) => Object.keys(p).sort().join() === 'category,path'));
      const out = spawnSync(process.execPath, [path.join(root, 'scripts', 'blank-gate.js'), dir], { encoding: 'utf8' });
      assert.strictEqual(out.status, 1);
      for (const secret of [PHONE10, '867-5309', '867 5309', 'sam@realcompany.io', 'abcd1234EFGH5678ijkl9012', 'a1B2c3D4e5F6g7H8i9J0k1L2m3', 'Some Roofing']) assert.ok(!out.stdout.includes(secret), `the report must not print ${secret}`);
      assert.match(out.stdout, new RegExp(`${category}: ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    } finally { rm(dir); }
  }
  // not on the approved list / missing from it / a business word in a file name
  const dir = customerCopy();
  try {
    fs.writeFileSync(path.join(dir, 'extra.txt'), 'hello\n'); fs.rmSync(path.join(dir, 'LICENSE'));
    fs.writeFileSync(path.join(dir, ['lad', 'der-notes.txt'].join('')), 'x\n');
    const got = gate.checkFolder(dir).map((p) => `${p.category}: ${p.path}`);
    assert.ok(got.includes('not-on-approved-list: extra.txt')); assert.ok(got.includes('approved-file-missing: LICENSE'));
    assert.ok(got.some((g) => g.startsWith('business-word: ')));
  } finally { rm(dir); }
});

test('the made-up example numbers and e-mail addresses (555, example.com) are allowed', () => {
  assert.deepStrictEqual(gate.scanBytes('README.md', Buffer.from('Call (214) 555-0199, 2145550199 or ron@acme.example\n')), []);
});

test('the FINAL ZIP passes the gate (list, comment, every file); a ZIP with a leak fails', { skip: !hasGit || sh('unzip', ['-v']).status !== 0 || sh('zip', ['-v']).status !== 0 ? 'needs git, zip and unzip' : false }, () => {
  const work = tmp();
  try {
    if (sh('git', ['status', '--porcelain']).stdout.trim() === '') {
      const zip = path.join(work, 'Cue-Windows.zip');
      assert.strictEqual(sh('git', ['archive', '--format=zip', '--prefix=Cue/', '-o', zip, 'HEAD']).status, 0);
      assert.deepStrictEqual(gate.checkZip(zip), []);
      assert.deepStrictEqual(gate.checkZip(zip, { against: 'HEAD' }), []); // byte for byte the clean commit
      // an edit to an APPROVED file after the commit fails; so does a phone fixture put into a file the old gate excused
      const edited = customerCopy();
      try {
        fs.appendFileSync(path.join(edited, 'src', 'note-scrub.js'), '\n// edited\n');
        fs.appendFileSync(path.join(edited, 'package-lock.json'), ' ');
        const got = gate.checkFolder(edited, { against: 'HEAD' }).map((p) => `${p.category}: ${p.path}`);
        assert.ok(got.includes('differs-from-clean-commit: src/note-scrub.js'), got.join('|'));
        assert.ok(got.includes('differs-from-clean-commit: package-lock.json'));
        for (const f of ['scripts/blank-gate.js', 'test/blank-release.test.js', 'test/call-card.test.js']) {
          fs.mkdirSync(path.dirname(path.join(edited, f)), { recursive: true });
          fs.writeFileSync(path.join(edited, f), 'call ' + '2145550142'.replace('555', '867') + '\n');
        }
        const got2 = gate.checkFolder(edited, { against: 'HEAD' }).map((p) => `${p.category}: ${p.path}`);
        for (const f of ['scripts/blank-gate.js', 'test/blank-release.test.js', 'test/call-card.test.js']) assert.ok(got2.includes(`not-on-approved-list: ${f}`) && got2.includes(`phone-number: ${f}`), f);
      } finally { rm(edited); }
    }
    const dir = customerCopy();
    fs.mkdirSync(path.join(dir, 'calls'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'calls', '2026-12-10.jsonl'), '{"x":1}\n');
    const parent = path.join(work, 'p'); fs.mkdirSync(parent);
    fs.renameSync(dir, path.join(parent, 'Cue'));
    const bad = path.join(work, 'bad.zip');
    assert.strictEqual(spawnSync('zip', ['-qr', bad, 'Cue'], { cwd: parent }).status, 0);
    const problems = gate.checkZip(bad);
    assert.ok(problems.some((p) => p.path === 'calls/2026-12-10.jsonl' && p.category === 'forbidden-file-type'), JSON.stringify(problems));
  } finally { rm(work); }
});

test('the gate and the developer tests are not in the customer download, and no file is excused from the scan', () => {
  const g = fs.readFileSync(path.join(root, 'scripts', 'blank-gate.js'), 'utf8');
  assert.ok(!/selfFiles/.test(g));
  for (const f of ['scripts/blank-gate.js', 'test/blank-release.test.js', 'test/call-card.test.js']) assert.ok(gate.CUSTOMER_EXCLUDE.includes(f) && !gate.approvedList().includes(f), f);
});

test('the call card feature ships no sample lead: its tests use only the made-up "Acme Roofing"', () => {
  const t = fs.readFileSync(path.join(root, 'test', 'call-card.test.js'), 'utf8');
  assert.match(t, /business: 'Acme Roofing'/);
  assert.ok(!/previews\.(?!example)/.test(t));
});

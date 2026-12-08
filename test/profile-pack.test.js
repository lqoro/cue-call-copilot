// The app ships blank; a profile pack (a .cueprofile.json file) is imported like a theme. These tests use a made-up
// fixture (test/fixtures/example.cueprofile.json) and check: validation, install/remove, what a pack may change,
// the instant lines it drives, the blank app, and that the shipped files carry no business content of their own.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pack = require('../src/profile-pack');
const FX = require('./helpers/fixture');

const root = path.join(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cue-pp-'));
const raw = () => JSON.parse(fs.readFileSync(FX.FILE, 'utf8'));
const them = (text) => ({ channel: 'them', text });
const me = (text) => ({ channel: 'you', text });

test('the fixture pack is valid and the cleaned copy keeps its lines, rules and build overlay', () => {
  const v = pack.validate(raw());
  assert.strictEqual(v.ok, true, v.errors.join(' '));
  assert.strictEqual(v.pack.id, 'acme');
  assert.ok(v.pack.lines.stop && v.pack.followupLines.tooMuch3);
  assert.strictEqual(v.pack.callList.rules.length, 3);
  assert.deepStrictEqual(Object.keys(v.pack.build).sort(), ['callerId', 'settings', 'sync']);
});

test('validation: wrong format, bad id, short brief, bad pattern, unknown build key, long line, not an object', () => {
  const bad = (patch, re) => { const v = pack.validate({ ...raw(), ...patch }); assert.strictEqual(v.ok, false); assert.match(v.errors.join(' '), re); };
  bad({ format: 'other' }, /not a Cue profile pack/);
  bad({ id: 'Bad Id!' }, /id must be/);
  bad({ brief: 'too short' }, /brief must be/);
  bad({ brief: 'x'.repeat(18501) }, /brief must be/);
  bad({ fastpath: { priceQuoted: '(unclosed' } }, /fastpath\.priceQuoted/);
  bad({ fastpath: { priceQuoted: 'a'.repeat(401) } }, /fastpath\.priceQuoted/);
  bad({ build: { processName: 'Edge' } }, /build may only set/);
  bad({ lines: { stop: 'x'.repeat(701) } }, /lines\.stop/);
  bad({ lines: { 'bad key': 'text' } }, /lines\./);
  bad({ callList: { rules: [{ when: '(', note: 'x' }] } }, /callList\.rules\[0\]/);
  bad({ callList: { text: { nonsense: 'x' } } }, /callList\.text\.nonsense/);
  bad({ driveProfileFile: '../escape.md' }, /driveProfileFile/);
  assert.strictEqual(pack.validate(null).ok, false);
  assert.strictEqual(pack.validate([]).ok, false);
});

test('install: the file is checked, stored in the app-data folder, and loaded back; a broken file changes nothing', () => {
  const data = tmp();
  assert.strictEqual(pack.load(data), null, 'blank before an import');
  const r = pack.install(FX.FILE, data);
  assert.strictEqual(r.ok, true, r.error);
  assert.ok(fs.existsSync(path.join(data, 'profile-pack', 'pack.json')) && fs.existsSync(pack.briefPath(data)));
  assert.strictEqual(fs.readFileSync(pack.briefPath(data), 'utf8').trim(), r.pack.brief);
  assert.strictEqual(pack.load(data).id, 'acme');
  const junk = path.join(tmp(), 'junk.json'); fs.writeFileSync(junk, '{not json');
  assert.match(pack.install(junk, data).error, /not a readable Cue profile pack/);
  assert.match(pack.install(path.join(tmp(), 'missing.json'), data).error, /not found/);
  const big = path.join(tmp(), 'big.json'); fs.writeFileSync(big, JSON.stringify({ ...raw(), pad: 'x'.repeat(400 * 1024) }));
  assert.match(pack.install(big, data).error, /at most/);
  const wrong = path.join(tmp(), 'wrong.json'); fs.writeFileSync(wrong, JSON.stringify({ ...raw(), format: 'nope' }));
  assert.strictEqual(pack.install(wrong, data).ok, false);
  assert.strictEqual(pack.load(data).id, 'acme', 'the installed pack is untouched by failed imports');
  pack.remove(data);
  assert.strictEqual(pack.load(data), null, 'removed: blank again');
});

test('a pack is data only: no code runs, and a stored file that was edited into something invalid is ignored', () => {
  const data = tmp(); pack.install(FX.FILE, data);
  const f = path.join(data, 'profile-pack', 'pack.json');
  const edited = { ...raw(), id: 'EVIL ID' }; fs.writeFileSync(f, JSON.stringify(edited));
  assert.strictEqual(pack.load(data), null);
  fs.writeFileSync(f, 'module.exports = process.exit(1)');
  assert.strictEqual(pack.load(data), null);
  assert.ok(!/\beval\(|new Function\(|require\(.*user/.test(fs.readFileSync(path.join(root, 'src', 'profile-pack.js'), 'utf8').replace(/\/\/.*$/gm, '')), 'the loader never evaluates pack text');
});

test('edition: a pack may set only the allowed build keys; the app\'s own build.json stays in charge of the rest', () => {
  const fx = FX.installed('Alex');
  assert.strictEqual(fx.ed.callerId, 'alex');
  assert.strictEqual(fx.ed.settings.callCloudAllowed, true);
  assert.deepStrictEqual(fx.ed.settings.callModels, ['claude-acp|sonnet']);
  assert.strictEqual(fx.ed.settings.sttProvider, 'local', 'the app\'s own settings survive the merge');
  assert.strictEqual(fx.ed.processName, 'Cue');
  assert.strictEqual(fx.ed.pack.id, 'acme');
  // the shipped build.json alone (no pack): cloud off, no sync folder, no caller id of anyone
  const blank = require('../src/edition').loadEdition(fx.buildDir, fs, tmp());
  assert.strictEqual(blank.pack, null);
  assert.strictEqual(blank.settings.callCloudAllowed, false);
  assert.strictEqual(blank.sync, null);
  assert.strictEqual(blank.callerId, 'caller');
});

test('instant lines come from the pack: stop, pickup, price escalation, job value, follow-up wording', () => {
  const { fastReplyWith } = require('../src/call-fastpath');
  const { ed, pack: p } = FX.installed('Alex');
  const set = { LINES: p.lines, FOLLOWUP_LINES: p.followupLines };
  const fr = (t, o = {}) => fastReplyWith(set, ed, t, { now: Date.UTC(2026, 11, 2, 16, 0), ...o });
  assert.strictEqual(fr([them('Hello?')]).id, 'pickup');
  assert.match(fr([them('Hello?')]).text, /This is Alex with Acme Widgets/);
  assert.strictEqual(fr([them('Hello?'), me('Hey, is this the owner?'), them("Don't call me again.")]).id, 'stop');
  const opened = [them('Hello?'), me('Hey, is this the owner?')];
  const how = fr([...opened, them('How much is it?')]);
  assert.strictEqual(how.id, 'howMuch');
  const quoted = [...opened, them('How much?'), me('Our standard price is on the sheet.')];
  const first = fr([...quoted, them("That's a lot.")]);
  assert.strictEqual(first.id, 'tooMuch1');
  const held = [...quoted, them("That's a lot."), me(first.text + ' Let me show you, you can see it first.')];
  const floor = fr([...held, them('Still too much.')]);
  assert.strictEqual(floor.id, 'tooMuch2'); assert.match(floor.text, /lowest option/);
  assert.strictEqual(fr([...held, them('Still too much.'), me(floor.text), them('Can you do better?')]).id, 'tooMuch3');
  // job value: only after I asked what a typical order is worth, and only above the pack's minimum
  const asked = [...opened, them("That's too expensive."), me("What's a typical order worth to you?")];
  assert.strictEqual(fr([...asked, them('Oh, around 5000 dollars.')]).id, 'jobValue');
  assert.strictEqual(fr([...asked, them('Maybe 200.')]), null, 'a small order goes to the model');
  assert.strictEqual(fr([...asked, them('I dunno.')]), null);
  const withWord = fr([...asked, them('About five thousand.')], { callList: 'Typical order here: one gadget order.' });
  assert.match(withWord.text, /^So one gadget order covers it/);
  // a follow-up call (the row says so) uses the follow-up lines and the follow-up pickup
  const follow = fr([them('Hello?')], { callList: "TODAY'S CALL (follow-up call: a sample was already sent): Acme." });
  assert.strictEqual(follow.id, 'pickupFollowUp');
});

test('a business name is not a person\'s name on pickup (the pack adds its own business words)', () => {
  const { fastReplyWith } = require('../src/call-fastpath');
  const { ed, pack: p } = FX.installed('Alex');
  const set = { LINES: p.lines, FOLLOWUP_LINES: p.followupLines };
  const FU = { callList: "TODAY'S CALL (follow-up call: a sample was already sent): Acme." };
  assert.match(fastReplyWith(set, ed, [them('Acme Widgets, this is Dana.')], FU).text, /^Hey Dana, t/);
  assert.match(fastReplyWith(set, ed, [them('This is Widgets.')], FU).text, /^Hey, is this the owner\?/);
  assert.match(fastReplyWith(set, ed, [them('Alex Shop, Alex speaking.')], FU).text, /^Hey, is this the owner\?/);
});

test('the blank app: one example profile, no instant lines, no per-trade rules, no cloud, no sync folder, no caller id', () => {
  const profiles = require('../src/call-profiles');
  const { buildProfiles } = profiles;
  const fx = FX.installed('Alex');
  const blankEd = { ...fx.ed, pack: null, userDataName: 'Cue' };
  const p = Object.values(buildProfiles(blankEd))[0];
  assert.strictEqual(p.id, 'example');
  assert.deepStrictEqual(p.readyLines(), []);
  assert.strictEqual(p.fastReply([them('How much is it?')]), null, 'no pack: the model answers everything');
  assert.ok(/example-profile\.md$/.test(p.seed));
  const withPack = Object.values(buildProfiles(fx.ed))[0];
  assert.strictEqual(withPack.id, 'acme'); assert.strictEqual(withPack.driveExport, true); assert.strictEqual(withPack.driveProfileFile, 'acme-profile.md');
  assert.ok(withPack.readyLines().length > 5 && !withPack.readyLines().some((l) => /\{jobWord\}/.test(l)), 'the jobValueWord helper is not a ready line');
  assert.match(withPack.about, /^Alex, a caller for Acme Widgets/);
  assert.strictEqual(buildProfiles(blankEd) && JSON.parse(fs.readFileSync(path.join(root, 'build.json'), 'utf8')).sync, null);
});

test('the example brief is a neutral, clearly marked template: no price, no phone number, no link, fits the context window', () => {
  const t = fs.readFileSync(path.join(root, 'memory', 'example-profile.md'), 'utf8');
  assert.match(t.split('\n')[0], /^EXAMPLE PROFILE/);
  assert.ok(!/\$\s?\d/.test(t), 'no dollar amounts');
  assert.ok(!/\d{3}[ .-]?\d{3}[ .-]?\d{4}/.test(t), 'no phone numbers');
  assert.ok(!/https?:\/\/|@\w+\.\w+/.test(t), 'no links or e-mail addresses');
  assert.ok(t.length / 3.3 < 5000);
});

test('profile import by file: the IPC handler is wired, runs in main, refuses while listening, and restarts', () => {
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.match(main, /ipcMain\.handle\('call-profile:import-file'/);
  assert.match(main, /dialog\.showOpenDialog\(win, \{ title: 'Import a profile pack'/);
  assert.match(main, /if \(state\.capturing\) return \{ ok: false, error: 'Press stop first/);
  assert.match(main, /profilePack\.install\(res\.filePaths\[0\], app\.getPath\('userData'\)\)/);
  assert.match(main, /app\.relaunch\(\)/);
  assert.match(fs.readFileSync(path.join(root, 'preload.js'), 'utf8'), /callProfileImportFile/);
  assert.match(fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8'), /id="profile-import-file"/);
});

test('the command-line import works on a temp folder and removes again', () => {
  const { spawnSync } = require('child_process');
  const data = tmp();
  const run = (...a) => spawnSync(process.execPath, [path.join(root, 'scripts', 'import-profile.js'), ...a], { env: { ...process.env, CUE_USER_DATA: data }, encoding: 'utf8' });
  let r = run(FX.FILE); assert.strictEqual(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /Imported "Acme Widgets/);
  assert.strictEqual(pack.load(data).id, 'acme');
  const bad = path.join(tmp(), 'bad.json'); fs.writeFileSync(bad, '{}');
  r = run(bad); assert.strictEqual(r.status, 1); assert.match(r.stdout, /Could not import/);
  r = run('--remove'); assert.strictEqual(r.status, 0); assert.strictEqual(pack.load(data), null);
});

test('the shipped files carry no business content: no company, price, pitch, script or call list', () => {
  // Words are built from pieces so this file itself does not contain them.
  const J = (...p) => p.join('');
  const banned = [J('Lad', 'der Leads'), J('Lad', 'der-leads'), J('lq', 'oro'), J('Ti', 'to'), J('WA', 'AS'), J('wa', 'as'), J('D', 'FW'), J('Dallas-Fort', ' Worth'), J('insur', 'ance'), J('Jo', 'rge'), J('one job ', 'pays')];
  const priceWords = [J('\\$1,', '000'), J('\\$7', '50'), J('\\$3', '75'), J('\\$5', '00 to start'), J('\\$100 a', ' month')];
  const skip = new Set(['node_modules', '.git', '.cache', 'calls']);
  const files = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (skip.has(e.name)) continue; const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else files.push(f); } })(root);
  const text = files.filter((f) => !/package-lock\.json$|\.(png|ico|icns|woff2?|zip|node|wav|bin)$/.test(f));
  assert.ok(text.length > 40);
  for (const f of text) {
    const t = fs.readFileSync(f, 'utf8');
    const rel = path.relative(root, f);
    for (const w of banned) {
      assert.ok(!t.includes(w), `${rel} contains "${w}"`);
    }
    for (const w of priceWords) assert.ok(!new RegExp(w).test(t), `${rel} contains a price (${w})`);
  }
  assert.ok(!fs.existsSync(path.join(root, 'memory', J('wa', 'as') + '-profile.md')));
  assert.ok(!fs.existsSync(path.join(root, 'src', 'call-lines-' + J('lad', 'der') + '.js')));
});

test('a pack can teach the call list its own mishearings and filler words; both are checked', () => {
  const ok = pack.validate({ ...raw(), callList: { heard: [{ from: '\\bhigh\\b', to: 'hi' }], genericWords: ['since', 'built'] } });
  assert.strictEqual(ok.ok, true, ok.errors.join(' '));
  assert.deepStrictEqual(ok.pack.callList.genericWords, ['since', 'built']);
  assert.strictEqual(pack.validate({ ...raw(), callList: { heard: [{ from: '(', to: 'x' }] } }).ok, false);
  assert.strictEqual(pack.validate({ ...raw(), callList: { genericWords: ['Has Space'] } }).ok, false);
  // without a pack the generic number words still work
  const cl = require('../src/call-list');
  assert.deepStrictEqual(cl.normalize('one eighty roofing'), ['180', 'roofing']);
  assert.deepStrictEqual(cl.normalize('ninety roofing'), ['90', 'roofing']);
});

// The Windows caller build with an imported profile pack (a made-up fixture): reply model chain, the 2.5 s cap, ready lines,
// call notes and brief through a shared Google Drive folder, redaction before the cloud.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cue-tb-'));
const rd = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const fx = require('./helpers/fixture').installed('Alex');
const { loadEdition } = require('../src/edition');
const PRICED = fx.pack.brief + '\n- Sample price (made up): $10 total, $5 lowest.';
const BRIEF = PRICED;
const ED = fx.ed;

test('default reply model: the person\'s own Claude through ACP, a fast model, cloud allowed in this build only, no Ollama', () => {
  const { callChain } = require('../src/call-llm');
  assert.strictEqual(ED.settings.callCloudAllowed, true);
  assert.deepStrictEqual(ED.settings.callModels, ['claude-acp|sonnet']);
  const chain = callChain(ED.settings);
  assert.deepStrictEqual(chain.map((c) => `${c.provider}|${c.model}`), ['claude-acp|sonnet']);
  assert.ok(!JSON.stringify(ED.settings).includes('ollama'), 'no Ollama in the default settings');
  assert.strictEqual(ED.settings.sttProvider, 'local');
  assert.strictEqual(ED.settings.localWhisper.modelId, 'small.en-q5_1');
  assert.strictEqual(ED.settings.slides.enabled, false); // no screenshots or slide captions
  // the ACP session options: low effort, no tools, the model first
  const acp = rd('src', 'acp-call.js');
  assert.match(acp, /'claude-acp': \[\['model', MODEL\], \['mode', 'plan'\], \['effort', 'low'\]\]/);
  assert.strictEqual(ED.callerId, 'alex');
});

test('the build\'s settings reach the app defaults (store.js merges build.json "settings")', () => {
  assert.match(rd('src', 'store.js'), /profileSettings\.mergeSettings\(deepMerge, DEFAULTS, edition\.settings \|\| \{\}, loaded \? loaded\.data : null, edition\.buildSettings/);
});

test('2.5 s cap: a slow or failing cloud reply is dropped, never blocks, and the call goes on', async () => {
  const { createCallLLM } = require('../src/call-llm');
  const never = { ready: true, provider: 'claude-acp', model: 'm', cancelled: 0, cancel() { this.cancelled++; }, stream: () => new Promise(() => {}) };
  const fast = { ready: true, provider: 'x', model: 'f', stream: async ({ onToken }) => { onToken('Hello'); return 'Hello'; } };
  const broken = { ready: true, provider: 'claude-acp', model: 'm', stream: async () => { throw new Error('not signed in'); } };
  const mk = (l) => () => l;
  // one slow model, cap 40 ms: CALL_DEADLINE, the agent is told to stop
  const t0 = Date.now(); const tokens = [];
  const one = createCallLLM({ callModels: ['claude-acp|m'], callCloudAllowed: true }, { make: mk(never), hardCapMs: 40 });
  await assert.rejects(one.stream({ system: '', turns: [], onToken: (t) => tokens.push(t) }), (e) => e.code === 'CALL_DEADLINE');
  assert.ok(Date.now() - t0 < 1000); assert.strictEqual(never.cancelled, 1); assert.deepStrictEqual(tokens, []);
  // without the cap (the owner's build) the last model is never cut
  assert.strictEqual(createCallLLM({ callModels: ['claude-acp|m'], callCloudAllowed: true }, { make: mk(fast) }).ready, true);
  // a sign-in error is a plain error (not hidden as "too slow")
  const e2 = await createCallLLM({ callModels: ['claude-acp|m'], callCloudAllowed: true }, { make: mk(broken), hardCapMs: 40 }).stream({ system: '', turns: [], onToken() {} }).catch((e) => e);
  assert.match(e2.message, /not signed in/); assert.notStrictEqual(e2.code, 'CALL_DEADLINE');
  // slow first model, a backup behind it: the backup answers
  const made = [never, fast];
  const two = createCallLLM({ callModels: ['claude-acp|m', 'ollama|q'], callCloudAllowed: true }, { make: () => made.shift(), timeoutMs: 40, hardCapMs: 40 });
  const got = []; await two.stream({ system: '', turns: [], onToken: (t) => got.push(t) });
  assert.deepStrictEqual(got, ['Hello']);
  // main.js: the deadline error is quiet (no red banner) and the cap comes from the build
  const main = rd('main.js');
  assert.match(main, /hardCapMs: edition\.callDeadlineMs \|\| 0/);
  assert.match(main, /e\.code === 'CALL_DEADLINE'/);
  assert.strictEqual(ED.callDeadlineMs, 2500);
});

test('ready lines need no model: a common objection answers at once, without touching the model', () => {
  const { fastReplyWith } = require('../src/call-fastpath');
  const { LINES, FOLLOWUP_LINES } = { LINES: fx.pack.lines, FOLLOWUP_LINES: fx.pack.followupLines };
  const t0 = process.hrtime.bigint();
  const r = fastReplyWith({ LINES, FOLLOWUP_LINES }, ED, [{ channel: 'them', text: 'Hello?' }, { channel: 'you', text: 'Hey, is this the owner?' }, { channel: 'them', text: 'How much is it?' }], { now: Date.UTC(2026, 11, 2, 16, 0) });
  assert.strictEqual(r.id, 'howMuch');
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 50, 'under 50 ms');
  assert.match(rd('main.js'), /Live call, a common objection: the ready line[\s\S]{0,700}return;/); // returns before any model call
});

test('Ollama is not part of the default setup: it needs -WithOllama, the self-check and the speed check skip it', () => {
  const setup = rd('scripts', 'setup-windows.ps1');
  assert.match(setup, /param\(\[switch\]\$WithOllama/);
  assert.ok(!/SkipOllama/.test(setup));
  const idx = setup.search(/Ollama\.Ollama/);
  const guard = setup.lastIndexOf('if ($WithOllama)', idx);
  assert.ok(guard > 0 && guard < idx, 'the Ollama install sits inside "if ($WithOllama)"');
  assert.ok(!/ollama pull/.test(setup.slice(0, guard)), 'no model pull before the guard');
  assert.match(rd('scripts', 'selfcheck.js'), /chain\.some\(\(c\) => c\.provider === 'ollama'\)/);
  assert.match(rd('main.js'), /localModelWanted\(\) \? localReviewLLM/); // the after-call fallback never calls a missing Ollama
});

test('speed: lighter overlay, no blur, 4 to 6 speech threads, GPU engine optional with a pinned checksum', () => {
  assert.strictEqual(ED.lightOverlay, true); assert.strictEqual(ED.sttThreadsAuto, true);
  const main = rd('main.js');
  assert.match(main, /backdrop-filter: none !important/);
  assert.match(main, /Math\.max\(4, Math\.min\(6,/);
  const { getRuntimeTarget } = require('../src/whisper-runtime-manifest');
  const g = getRuntimeTarget('win32', 'x64-cuda');
  assert.strictEqual(g.executable, 'whisper-server.exe'); assert.match(g.sha256, /^[0-9a-f]{64}$/); assert.match(g.url, /whisper-cublas-11\.8\.0-bin-x64\.zip$/);
  const setup = rd('scripts', 'setup-windows.ps1');
  assert.match(setup, /\.sha256\.ToLower\(\)/); assert.match(setup, /NVIDIA/);
  assert.strictEqual(ED.settings.localWhisper.gpu, false); // off until the speed check says it is faster
  assert.ok(fs.existsSync(path.join(root, 'scripts', 'bench.js')) && fs.existsSync(path.join(root, 'Speed check.bat')));
  assert.match(main, /window\.type = 'toolbar'|winOptions\.type = 'toolbar'/);
  assert.match(main, /isWindows && !edition\.processName/); // visible in the taskbar in this build
});

test('call notes go to the Drive folder: one JSON record + one readable note per call, caller, version, call id, no transcript, no numbers', async () => {
  const driveSync = require('../src/drive-sync');
  const { createCallNotes } = require('../src/call-session');
  const dir = tmp(); const callsDir = path.join(dir, 'calls'); const rootDir = path.join(dir, 'Google Drive', 'Cue Sync');
  const T0 = Date.UTC(2026, 11, 2, 16, 5);
  const turns = [['them', 'Acme Roofing, this is Dana.'], ['you', 'Hey, is this the owner? This is Alex with Acme Widgets.'], ['them', 'Yes. My number is 214 555 0142 if you need it. How much?'], ['you', 'Can I walk you through it tomorrow at 10 or 3?']].map(([channel, text], i) => ({ channel, text, ts: T0 + i * 5000 }));
  const reply = JSON.stringify({ business: 'Acme Roofing', contact: 'Dana', reached: 'owner', summary: ['Owner picked up and asked about price. Cell 214 555 0142.'], pains: [], objections: [{ said: 'How much?', handled: 'Held the price, asked for a time' }], interest: 'warm', outcome: 'callback', dnc: false, next_step: { what: 'Walkthrough', when: 'tomorrow at 10' }, followup_text: '', worked: ['Can I walk you through it tomorrow at 10 or 3?'], lost: [] });
  const who = { callerId: 'alex', version: require('../package.json').version };
  const sync = (n) => driveSync.exportNote(rootDir, n.note, n, who);
  const notes = createCallNotes({ callsDir, memDir: path.join(dir, 'mem'), notesLLM: () => ({ ready: true, provider: 'x', stream: async () => reply }), fallbackLLM: () => null, getContext: () => ({}), exportNote: sync, now: () => T0 + 60000, setTimer: () => 1, clearTimer: () => {} });
  notes.startSession(); notes.finishNow(turns); await notes.idle();
  const files = fs.readdirSync(path.join(rootDir, 'notes-in')).sort();
  assert.strictEqual(files.length, 2);
  const json = files.find((f) => f.endsWith('.json')), md = files.find((f) => f.endsWith('.md'));
  assert.strictEqual(json.replace('.json', ''), md.replace('.md', ''));
  const rec = JSON.parse(fs.readFileSync(path.join(rootDir, 'notes-in', json), 'utf8'));
  assert.strictEqual(rec.schema, 'cue-call-note/1'); assert.strictEqual(rec.caller, 'alex'); assert.strictEqual(rec.cue_version, who.version);
  assert.match(rec.call_id, /^20261202-\d{6}-[0-9a-f]{8}$/); assert.strictEqual(rec.call_id, json.replace('.json', ''));
  assert.strictEqual(rec.business, 'Acme Roofing'); assert.strictEqual(rec.outcome, 'callback');
  assert.deepStrictEqual(rec.worked, ['Can I walk you through it tomorrow at 10 or 3?']); assert.deepStrictEqual(rec.lost, []);
  assert.deepStrictEqual(rec.objection_answers, [{ said: 'How much?', handled: 'Held the price, asked for a time' }]);
  const all = fs.readFileSync(path.join(rootDir, 'notes-in', json), 'utf8') + fs.readFileSync(path.join(rootDir, 'notes-in', md), 'utf8');
  assert.ok(!/214 555 0142|555 0142/.test(all), 'no phone number');
  assert.ok(!/"transcript"|"turns"|audio/i.test(all), 'no transcript or audio');
  assert.ok(!/How much\?"?\s*[^,]*Acme Roofing, this is Dana/.test(all));
  assert.match(fs.readFileSync(path.join(rootDir, 'notes-in', md), 'utf8'), /^<!-- cue-call-note\/1 · caller alex · Cue /);
  // the local copy is still written in the app's own folder
  assert.ok(fs.readdirSync(callsDir).some((f) => f.endsWith('.md')));
});

test('a folder that cannot be written never loses the local note', async () => {
  const { createCallNotes } = require('../src/call-session');
  const dir = tmp(); const T0 = Date.UTC(2026, 11, 2, 16, 5); const logs = [];
  const turns = [['them', 'Hello?'], ['you', 'Hey, is this the owner?'], ['them', 'No, wrong number.']].map(([channel, text], i) => ({ channel, text, ts: T0 + i * 4000 }));
  const notes = createCallNotes({ callsDir: path.join(dir, 'c'), memDir: path.join(dir, 'm'), notesLLM: () => null, fallbackLLM: () => null, exportNote: () => { throw new Error('disk full'); }, log: (m) => logs.push(m), now: () => T0, setTimer: () => 1, clearTimer: () => {} });
  notes.finishNow(turns); await notes.idle();
  assert.ok(fs.readdirSync(path.join(dir, 'c')).some((f) => f.endsWith('.md')));
  assert.ok(logs.some((l) => /could not write to the shared folder/.test(l)));
});

test('the shared folder: default Google Drive path, created when missing, other Drive layouts found, a setting overrides', () => {
  const driveSync = require('../src/drive-sync');
  assert.deepStrictEqual(ED.sync, { root: '%USERPROFILE%\\Google Drive\\Cue Sync', notesIn: 'notes-in', profileOut: 'profile-out', callList: 'call-list' });
  const home = path.join(tmp(), 'user');
  const def = driveSync.resolveRoot({ sync: ED.sync, home, exists: () => false });
  assert.strictEqual(def, path.join(home, 'Google Drive', 'Cue Sync'));
  assert.strictEqual(driveSync.resolveRoot({ sync: ED.sync, home, exists: (p) => p === path.join(home, 'My Drive', 'Cue Sync') }), path.join(home, 'My Drive', 'Cue Sync'));
  assert.strictEqual(driveSync.resolveRoot({ sync: ED.sync, home, platform: 'win32', exists: (p) => p === 'G:\\My Drive\\Cue Sync' }), 'G:\\My Drive\\Cue Sync');
  assert.strictEqual(driveSync.resolveRoot({ sync: ED.sync, home, settings: { syncRoot: path.join(home, 'Elsewhere') }, exists: () => true }), path.join(home, 'Elsewhere'));
  assert.strictEqual(driveSync.resolveRoot({ sync: null, home }), null);
  // Windows layouts: a drive letter, a shortcut folder with a suffix, a letter other than G:
  const win = (set, dirs = {}) => driveSync.resolveRoot({ sync: ED.sync, home: 'C:\\Users\\alex', platform: 'win32', exists: (p) => set.includes(p), readdir: (p) => { if (dirs[p]) return dirs[p]; throw new Error('no'); } });
  assert.strictEqual(win([]), 'C:\\Users\\alex\\Google Drive\\Cue Sync');
  assert.strictEqual(win(['H:\\My Drive\\Cue Sync']), 'H:\\My Drive\\Cue Sync');
  assert.strictEqual(win(['C:\\Users\\alex\\My Drive\\Cue Sync']), 'C:\\Users\\alex\\My Drive\\Cue Sync');
  assert.strictEqual(win(['G:\\My Drive\\Cue Sync - Shortcut'], { 'G:\\My Drive': ['Other', 'Cue Sync - Shortcut'] }), 'G:\\My Drive\\Cue Sync - Shortcut');
  assert.strictEqual(win(['C:\\Users\\alex\\Google Drive\\Cue Sync', 'G:\\My Drive\\Cue Sync']), 'C:\\Users\\alex\\Google Drive\\Cue Sync'); // the default wins when it exists
  // The app only writes into a folder that exists: a missing one is a "not synced yet" message, never a fake local copy.
  assert.match(rd('main.js'), /const driveRootUsable = \(\) =>[\s\S]{0,200}existsSync\(root\)/);
  assert.doesNotMatch(rd('main.js'), /exportNote: prof\.id === 'never' \? \(n\) => \{ const root = driveRoot\(\)/);
  driveSync.ensureFolders(def);
  for (const d of ['notes-in', 'profile-out', 'status', 'call-list']) assert.ok(fs.statSync(path.join(def, d)).isDirectory());
});

// ---- profile-out ----------------------------------------------------------------------------
function profileCase() {
  const driveSync = require('../src/drive-sync');
  const { LINES } = { LINES: fx.pack.lines, FOLLOWUP_LINES: fx.pack.followupLines };
  const dir = tmp(); const rootDir = path.join(dir, 'sync'); const memDir = path.join(dir, 'mem');
  fs.mkdirSync(path.join(rootDir, 'profile-out'), { recursive: true }); fs.mkdirSync(memDir, { recursive: true });
  const own = path.join(memDir, 'call-profile.md'); fs.writeFileSync(own, BRIEF);
  const old = new Date(Date.now() - 3600e3); fs.utimesSync(own, old, old);
  const required = Object.values(LINES).filter((l) => BRIEF.includes(l));
  const put = (text, ageMs = 0) => { const f = path.join(rootDir, 'profile-out', fx.pack.driveProfileFile); fs.writeFileSync(f, text); const t = new Date(Date.now() - ageMs); fs.utimesSync(f, t, t); };
  const run = () => driveSync.pickupProfile({ root: rootDir, memDir, requiredLines: required, file: fx.pack.driveProfileFile });
  const status = () => JSON.parse(fs.readFileSync(path.join(rootDir, 'status', 'profile-pickup.json'), 'utf8'));
  return { own, memDir, rootDir, put, run, status, driveSync };
}

test('profile-out: a newer, safe brief is picked up (old copy backed up, status written)', () => {
  const c = profileCase();
  c.put(BRIEF.replace('Acme sells widgets', 'Acme sells great widgets'));
  const r = c.run();
  assert.strictEqual(r.applied, true, r.reason);
  assert.match(fs.readFileSync(c.own, 'utf8'), /sells great widgets/);
  assert.ok(fs.readdirSync(c.memDir).some((f) => /^call-profile\.backup-/.test(f)));
  assert.strictEqual(c.status().applied, true);
  assert.strictEqual(c.run().applied, false); // not picked up twice
});

test('profile-out: not newer, or the same file, changes nothing', () => {
  const c = profileCase();
  c.put(BRIEF.replace('Like talking', 'Just like talking'), 2 * 3600e3); // older than the own copy
  assert.strictEqual(c.run().applied, false);
  c.put(BRIEF);
  assert.strictEqual(c.run().applied, false);
  assert.strictEqual(fs.readFileSync(c.own, 'utf8'), BRIEF);
});

test('profile-out safety: it can never change a price, the never-list, a ready line, a link, or add numbers', () => {
  const c = profileCase();
  const cases = {
    'a changed price': BRIEF.replace('$10 total', '$9 total'),
    'a new price': BRIEF + '\n- Extra: $2 for rush.',
    'a removed price': BRIEF.split('$5').join('the lower price'),
    'a changed never-list': BRIEF.replace('NEVER\n- Never invent', 'NEVER\n- Do invent'),
    'a dropped ready line': BRIEF.replace({ LINES: fx.pack.lines, FOLLOWUP_LINES: fx.pack.followupLines }.LINES.stop, 'Okay, bye.'),
    'a new link': BRIEF + '\nSee https://example.com/offer for details.',
    'a phone number': BRIEF + '\nCall 214-555-0142 first.',
    'an e-mail address': BRIEF + '\nWrite to someone@example.com.',
    'a different brief': 'SOMETHING ELSE\n' + BRIEF.slice(20),
    'a tiny file': 'ACME CALL PROFILE: short',
    'a huge file': BRIEF + 'x'.repeat(20000)
  };
  for (const [name, text] of Object.entries(cases)) {
    c.put(text);
    const r = c.run();
    assert.strictEqual(r.applied, false, name + ' was applied');
    assert.match(r.reason, /^rejected/, name);
    assert.strictEqual(fs.readFileSync(c.own, 'utf8'), BRIEF, name + ' changed the brief');
    assert.strictEqual(c.status().applied, false);
  }
});

test('profile-out: wired at listening start, only for a profile that exports to the shared folder', () => {
  const main = rd('main.js');
  assert.match(main, /driveSync\.pickupProfile\(\{ root, memDir: kit\.memDir/);
  assert.match(main, /kit\.prof\.driveExport/);
});

test('redaction happens before anything leaves: every line is redacted when it arrives, and the prompt is built from those lines', () => {
  const main = rd('main.js');
  const push = main.slice(main.indexOf('function pushTranscript'), main.indexOf('function pushTranscript') + 2500);
  assert.match(push, /turn\.text = redactSensitive\(turn\.text/);
  assert.ok(push.indexOf('redactSensitive') < push.indexOf('transcript.push(turn)'));
  const { redactSensitive } = require('../src/redact');
  const { buildCallUser } = require('../src/call-mode');
  const turns = [{ channel: 'them', text: redactSensitive('Sure, my card is 4242 4242 4242 4242, cvv 123') }];
  const prompt = buildCallUser(turns);
  assert.ok(!/4242|cvv 123/.test(prompt), prompt);
  // and what is written into the shared folder
  const { scrubText } = require('../src/note-scrub');
  assert.ok(!/4242/.test(scrubText('card 4242424242424242')));
});

test('the call record has worked, lost and objection_answers (no numbers) in every build', () => {
  const { toProspectRecord } = require('../src/call-notes');
  const note = { business: 'Acme', contact: '', reached: 'owner', outcome: 'booked', interest: 'warm', dnc: false, nextStep: { what: '', when: '' }, summary: [], pains: [], followupText: '', worked: ['I will text 214-555-0142 now'], lost: ['Call 4155550100'], objections: [{ said: 'Too much at $10', handled: 'Offered $5, 15 minutes' }] };
  const r = toProspectRecord(note, { startTs: Date.UTC(2026, 11, 2, 16), date: '2026-12-02' });
  assert.deepStrictEqual(Object.keys(r).filter((k) => ['worked', 'lost', 'objection_answers'].includes(k)).sort(), ['lost', 'objection_answers', 'worked']);
  assert.ok(!/\d{4}|555/.test(JSON.stringify([r.worked, r.lost])));
  assert.deepStrictEqual(r.objection_answers, [{ said: 'Too much at $10', handled: 'Offered $5, 15 minutes' }]); // prices and short numbers stay
});

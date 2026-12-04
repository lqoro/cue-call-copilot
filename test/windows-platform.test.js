// Windows behavior with a MOCKED platform (these run on any OS, also inside the Windows zip).
// What they cannot prove: a real Windows PC (loopback audio, the whisper.exe start, Ollama, a
// real ChatGPT/Claude sign-in). See the smoke-test checklist in README-WINDOWS.md / the report.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { acpEnv, killTree, adapterBin } = require('../src/acp-call');
const { getRuntimeTarget, getRuntimeExecutablePath } = require('../src/whisper-runtime-manifest');
const { locateWhisperRuntime } = require('../src/whisper-runtime');
const { redactSensitive } = require('../src/redact');
const { loadEdition } = require('../src/edition');
const { chainFor } = require('../scripts/enable-cloud');
const { setName } = require('../scripts/set-name');
const { setCallList } = require('../scripts/set-call-list');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cue-win-'));

test('ACP environment: Windows uses Path and ";", no Mac folders; Mac keeps its own', () => {
  const win = acpEnv('win32', { Path: 'C:\\Windows;C:\\Node', USERPROFILE: 'C:\\Users\\x' });
  assert.strictEqual(win.Path, 'C:\\Windows;C:\\Node');
  assert.strictEqual(win.PATH, undefined);
  assert.strictEqual(win.ELECTRON_RUN_AS_NODE, '1');
  assert.ok(!/homebrew|\/usr\/local/.test(JSON.stringify(win)));
  assert.strictEqual(acpEnv('win32', { PATH: 'C:\\a' }).PATH, 'C:\\a'); // key case follows the system
  assert.strictEqual(acpEnv('win32', {}).Path, ''); // no PATH at all: no crash
  const mac = acpEnv('darwin', { PATH: '/x' });
  assert.ok(mac.PATH.startsWith('/x:') && mac.PATH.includes('/opt/homebrew/bin'));
});

test('ACP never inherits or copies credentials: only the process environment is passed through', () => {
  const env = acpEnv('win32', { Path: 'C:\\a', USERPROFILE: 'C:\\Users\\x' });
  assert.deepStrictEqual(Object.keys(env).sort(), ['ELECTRON_RUN_AS_NODE', 'Path', 'USERPROFILE']);
});

test('stopping an ACP agent on Windows kills the whole process tree (taskkill /T /F)', () => {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { on() { return this; } }; };
  let killed = false;
  killTree({ pid: 4242, kill() { killed = true; } }, { platform: 'win32', spawnImpl });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].cmd, 'taskkill');
  assert.deepStrictEqual(calls[0].args, ['/pid', '4242', '/T', '/F']);
  assert.strictEqual(calls[0].opts.windowsHide, true);
  assert.strictEqual(killed, false);
  killTree({ pid: 7, kill() { killed = true; } }, { platform: 'linux', spawnImpl });
  assert.strictEqual(killed, true);
  assert.strictEqual(calls.length, 1); // no taskkill off Windows
  killTree(null, { platform: 'win32', spawnImpl }); // nothing to kill: no crash
});

test('a missing taskkill falls back to a plain kill', () => {
  let handler; let killed = false;
  killTree({ pid: 9, kill() { killed = true; } }, { platform: 'win32', spawnImpl: () => ({ on(ev, fn) { if (ev === 'error') handler = fn; return this; } }) });
  handler(new Error('ENOENT'));
  assert.ok(killed);
});

test('both ACP adapters resolve to a JS file Node can run on Windows (no .cmd shim needed)', () => {
  for (const p of ['codex-acp', 'claude-acp']) {
    const bin = adapterBin(p);
    assert.ok(fs.existsSync(bin), p);
    assert.match(bin, /\.(c|m)?js$/, `${p} must be a JS entry point, got ${bin}`);
  }
});

test('the Windows packages for the cloud adapters are in the lock file (npm install on Windows fetches them)', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package-lock.json'), 'utf8')).packages;
  assert.ok(lock['node_modules/@openai/codex-win32-x64'], 'codex win32-x64');
  assert.ok(lock['node_modules/@anthropic-ai/claude-agent-sdk-win32-x64'], 'claude win32-x64');
});

test('speech engine on Windows: pinned official build, checksum, executable and DLL layout', () => {
  const t = getRuntimeTarget('win32', 'x64');
  assert.strictEqual(t.key, 'win32-x64');
  assert.strictEqual(t.executable, 'whisper-server.exe');
  assert.match(t.url, /^https:\/\/github\.com\/ggml-org\/whisper\.cpp\/releases\/download\/v[\d.]+\/whisper-bin-x64\.zip$/);
  assert.match(t.sha256, /^[0-9a-f]{64}$/);
  assert.strictEqual(path.win32.basename(getRuntimeExecutablePath('C:\\Cue\\.cache\\whisper-runtime\\win32-x64', 'win32', 'x64')), 'whisper-server.exe');
});

test('the speech engine is found in .cache\\whisper-runtime\\win32-x64 (where setup puts it)', () => {
  const app = tmp(); const dir = path.join(app, '.cache', 'whisper-runtime', 'win32-x64');
  fs.mkdirSync(dir, { recursive: true });
  const missing = locateWhisperRuntime({ isPackaged: false, appPath: app, platform: 'win32', architecture: 'x64', environment: {} });
  assert.strictEqual(missing.available, false);
  fs.writeFileSync(path.join(dir, 'whisper-server.exe'), 'x');
  const found = locateWhisperRuntime({ isPackaged: false, appPath: app, platform: 'win32', architecture: 'x64', environment: {} });
  assert.strictEqual(found.available, true);
  assert.strictEqual(found.target, 'win32-x64');
});

test('Windows scripts: setup is plain ASCII (PowerShell 5 reads it without a BOM), batch files use CRLF', () => {
  const root = path.join(__dirname, '..');
  for (const f of ['scripts/setup-windows.ps1', 'scripts/sign-in.ps1']) assert.ok(!/[^\x00-\x7F]/.test(fs.readFileSync(path.join(root, f), 'utf8')), f + ' has non-ASCII');
  for (const f of fs.readdirSync(root).filter((n) => n.endsWith('.bat'))) assert.ok(/\r\n/.test(fs.readFileSync(path.join(root, f), 'utf8')), f + ' must have CRLF');
  const setup = fs.readFileSync(path.join(root, 'scripts/setup-windows.ps1'), 'utf8');
  assert.ok(setup.includes(getRuntimeTarget('win32', 'x64').url.split('/').pop()) || /getRuntimeTarget\('win32','x64'\)/.test(setup));
  assert.ok(!/Invoke-Expression|iex\s|DownloadString/i.test(setup), 'no download-and-run');
});

test('a card number read out never survives, as digits or words (the one number rule in this build)', () => {
  const samples = [['my card is 4242 4242 4242 4242', /4242/], ['visa 4242-4242-4242-4242', /4242/], ['the number is four two four two, four two four two, four two four two, four two four two', /four two/], ['card number 4242424242424242', /4242/], ['the security code is one two three', /one two three/]];
  for (const [text, re] of samples) {
    assert.ok(!re.test(redactSensitive(text)), 'normal: ' + text);
    assert.ok(!re.test(redactSensitive(text, { strict: true })), 'strict: ' + text);
  }
  assert.strictEqual(redactSensitive('It is $1,200, 15 minutes at 3:30, call me at 214 555 0142.'), 'It is $1,200, 15 minutes at 3:30, call me at 214 555 0142.'); // prices, times and the cell stay
});

test('cloud stays off in the shipped defaults; the switch picks YOUR account and keeps a local backup only if it was added', () => {
  const defaults = fs.readFileSync(path.join(__dirname, '..', 'src', 'store.js'), 'utf8');
  assert.match(defaults, /callCloudAllowed: false/); // the app default; a handover build.json states its own
  const on = chainFor('claude');
  assert.strictEqual(on.callCloudAllowed, true);
  assert.deepStrictEqual(on.callModels, ['claude-acp|sonnet']); // no Ollama needed
  assert.deepStrictEqual(chainFor('claude', 'haiku').callModels, ['claude-acp|haiku']);
  assert.match(chainFor('codex').callModels[0], /^codex-acp\|/);
  assert.match(chainFor('claude', undefined, { keepLocal: true }).callModels[1], /^ollama\|/);
  assert.strictEqual(chainFor('off').callCloudAllowed, false);
  assert.ok(chainFor('off').callModels.every((m) => m.startsWith('ollama|')));
  assert.throws(() => chainFor('nonsense'));
  const { callChain } = require('../src/call-llm');
  assert.deepStrictEqual(callChain({ callModels: ['codex-acp|x', 'claude-acp|y'], callCloudAllowed: false }).map((s) => s.provider), ['ollama']);
});

test('set-name, enable-cloud and set-call-list edit only their own settings', () => {
  const root = tmp(); fs.writeFileSync(path.join(root, 'build.json'), JSON.stringify({ edition: 'x', caller: { name: '' }, profiles: ['example'] }));
  assert.strictEqual(setName('  Alex<script> ', root), 'Alexscript');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, 'build.json'), 'utf8')).caller.name, 'Alexscript');
  assert.throws(() => setName('   ', root));
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'cue-data.json'), JSON.stringify({ apiKeys: { openai: 'KEEP' }, autoReply: true }));
  require('../scripts/enable-cloud').apply('claude', { dir });
  const d = JSON.parse(fs.readFileSync(path.join(dir, 'cue-data.json'), 'utf8'));
  assert.strictEqual(d.apiKeys.openai, 'KEEP'); assert.strictEqual(d.callCloudAllowed, true); assert.deepStrictEqual(d.callModels, ['claude-acp|sonnet']);
  require('../scripts/enable-local').apply(true, { dir });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'cue-data.json'), 'utf8')).callModels, ['claude-acp|sonnet', 'ollama|qwen3:4b-instruct-2507-q4_K_M']);
  require('../scripts/enable-local').apply(false, { dir });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'cue-data.json'), 'utf8')).callModels, ['claude-acp|sonnet']);
  assert.strictEqual(setCallList('Call list: Mon\r\nAcme Roofing', dir), 'Call list: Mon\nAcme Roofing'.length);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'cue-data.json'), 'utf8')).callContext, 'Call list: Mon\nAcme Roofing');
  assert.throws(() => setCallList('x'.repeat(9000), dir));
});

test('build.json switches the edition; no build.json is the generic build; a broken file does not crash', () => {
  const root = tmp();
  const none = loadEdition(root);
  assert.strictEqual(none.edition, 'full');
  fs.writeFileSync(path.join(root, 'build.json'), JSON.stringify({ profiles: ['example'], processName: 'Cue', practice: false, syncNotes: false }));
  const ed = loadEdition(root);
  assert.deepStrictEqual(ed.profiles, ['example']); assert.strictEqual(ed.processName, 'Cue'); assert.strictEqual(ed.practice, false);
  assert.strictEqual(ed.syncNotes, false); // the handover build.json turns the notes sync off
  fs.writeFileSync(path.join(root, 'build.json'), '{ not json');
  assert.strictEqual(loadEdition(root).edition, 'full');
});

test('the local model is asked for an 8192-token context (the default 4096 is too small for the call brief)', async () => {
  const llm = require('../src/llm');
  assert.strictEqual(llm.OLLAMA_NUM_CTX, 8192);
  const seen = [];
  const { warmLocalCallModels } = require('../src/call-llm');
  await warmLocalCallModels({ callModels: ['ollama|m'], callCloudAllowed: false }, { system: 'SYSTEM', fetchImpl: async (url, init) => { seen.push(JSON.parse(init.body)); return { status: 200 }; }, log: () => {} });
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].options.num_ctx, 8192);
  // the brief (system prompt) must fit the context with room for the transcript: about 3.6 chars per token
  const brief = fs.readFileSync(path.join(__dirname, '..', 'memory', 'example-profile.md'), 'utf8');
  assert.ok(brief.length / 3.3 < 5000, 'brief too long for the context window');
});

// selfcheck.js — quick local checks of the pieces Cue needs on this computer.
//   node scripts/selfcheck.js            local checks only (nothing is sent anywhere)
//   node scripts/selfcheck.js --online   also asks your own Claude/ChatGPT account one harmless test question
// PASS / FAIL / SKIP per line. FAIL = fix it before a call; SKIP = optional.

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const edition = require('../src/edition');
const { redactSensitive } = require('../src/redact');
const { getRuntimeTarget } = require('../src/whisper-runtime-manifest');
const { WhisperModelManager } = require('../src/whisper-model-manager');
const { appDataDir } = require('./prepare-models');
const { callChain } = require('../src/call-llm');
const profiles = require('../src/call-profiles');
const driveSync = require('../src/drive-sync');

const root = path.join(__dirname, '..');
const results = [];
const add = (name, status, detail = '') => { results.push({ name, status, detail }); console.log(`${status.padEnd(5)} ${name}${detail ? '  ' + detail : ''}`); };
const ollamaGet = (p) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port: 11434, path: p, timeout: 3000 }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ ok: res.statusCode === 200, body: b })); });
  req.on('error', () => resolve({ ok: false, body: '' })); req.on('timeout', () => { req.destroy(); resolve({ ok: false, body: '' }); });
});
const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(appDataDir(), 'cue-data.json'), 'utf8')); } catch (_) { return {}; } };

(async () => {
  const major = Number(process.versions.node.split('.')[0]);
  add('Node 22 or newer', major >= 22 ? 'PASS' : 'FAIL', process.version);

  // Privacy: a card number read out loud must never reach a screen, a note or the cloud model.
  const card = redactSensitive('my card is 4242 4242 4242 4242, expires 05/28', { strict: false });
  add('A card number is hidden before anything is sent', /4242 4242 4242 4242/.test(card) || /4242.?4242/.test(card) ? 'FAIL' : 'PASS');

  const prof0 = profiles.profileFor(profiles.DEFAULT_PROFILE);
  if (prof0.readyLines().length) {
    const stop = prof0.fastReply([{ channel: 'them', text: "Please take me off your list, don't call me again." }]);
    add('A "stop calling" gets the stop line at once', stop && stop.id === 'stop' ? 'PASS' : 'FAIL', stop ? stop.text : 'no instant line');
  } else add('Instant lines', 'PASS', 'none: blank app (a profile pack adds them)');
  add('Call profile in this build', profiles.listProfiles().length ? 'PASS' : 'FAIL', profiles.listProfiles().map((p) => p.id).join(', '));
  const { callerName } = require('../src/caller');
  const nm = callerName();
  add('Your first name is set (fills {{NAME}} in your profile)', /^\[/.test(nm) ? 'FAIL' : 'PASS', /^\[/.test(nm) ? 'run: node scripts\\set-name.js YourName' : nm);

  // Speech to text.
  const s = saved();
  const gpuOn = ((s.localWhisper || {}).gpu === true);
  try {
    const t = getRuntimeTarget();
    const exe = path.join(root, '.cache', 'whisper-runtime', t.key, t.executable);
    add('Speech engine (whisper.cpp, CPU) installed', fs.existsSync(exe) ? 'PASS' : 'FAIL', fs.existsSync(exe) ? '' : 'run Setup Cue.bat again');
    const g = path.join(root, '.cache', 'whisper-runtime', t.key + '-cuda', t.executable);
    add('Speech engine, NVIDIA GPU build (optional)', fs.existsSync(g) ? 'PASS' : 'SKIP', fs.existsSync(g) ? (gpuOn ? 'in use' : 'installed, off (node scripts\\bench.js --gpu --apply decides)') : 'not installed: the CPU engine is used');
  } catch (e) { add('Speech engine (whisper.cpp) installed', 'FAIL', e.message); }
  const models = await new WhisperModelManager({ userDataPath: appDataDir() }).listModels().catch(() => []);
  const m = models.find((x) => x.id === 'small.en-q5_1');
  add('Speech model small.en-q5_1 installed', m && m.installed ? 'PASS' : 'FAIL', m && m.installed ? '' : 'run: node scripts\\prepare-models.js');

  // Reply model.
  const cfg = { ...edition.settings, ...s };
  const chain = callChain(cfg);
  add('Reply model chain', 'PASS', chain.map((c) => `${c.provider}|${c.model}`).join(' > ') + (cfg.callCloudAllowed ? '' : '  (cloud off)'));
  const acp = chain.find((c) => /-acp$/.test(c.provider));
  if (acp) {
    const pkg = acp.provider === 'claude-acp' ? ['@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`] : ['@openai', `codex-${process.platform}-${process.arch}`];
    const dir = path.join(root, 'node_modules', pkg[0], pkg[1]);
    add(`${acp.provider === 'claude-acp' ? 'Claude' : 'ChatGPT/Codex'} program for your own sign-in installed`, fs.existsSync(dir) ? 'PASS' : 'FAIL', fs.existsSync(dir) ? '' : 'run Setup Cue.bat again (npm install)');
    if (process.argv.includes('--online')) {
      const r = spawnSync(process.execPath, [path.join(__dirname, 'acp-check.js'), acp.provider, acp.model], { encoding: 'utf8', timeout: 120000 });
      const line = ((r.stdout || '') + (r.stderr || '')).split('\n').filter((l) => /PASS|FAIL/.test(l)).pop() || 'no answer';
      add('Your own account answers (ACP test)', r.status === 0 ? 'PASS' : 'FAIL', r.status === 0 ? line.replace(/^PASS: /, '') : line + '  | sign in: scripts\\sign-in.ps1 -Provider ' + acp.provider.replace('-acp', ''));
    } else add('Your own account answers (ACP test)', 'SKIP', 'run: node scripts\\selfcheck.js --online');
  }
  if (chain.some((c) => c.provider === 'ollama')) {
    const v = await ollamaGet('/api/version');
    add('Ollama (local backup model) is running', v.ok ? 'PASS' : 'FAIL', v.ok ? v.body.trim() : 'start the Ollama app, or run: node scripts\\enable-local.js off');
  } else add('Ollama (local backup model)', 'SKIP', 'not used: Cue replies through your own account; optional backup: node scripts\\enable-local.js on');
  add('Cloud replies', 'PASS', cfg.callCloudAllowed ? 'ON for this build: call words (card numbers hidden first) go to your own account' : 'OFF');

  // Shared folder (Google Drive for desktop): must already exist (the shortcut step), be writable, and hold the call list.
  if (edition.sync) {
    const rootDir = driveSync.resolveRoot({ sync: edition.sync, settings: s });
    const there = fs.existsSync(rootDir);
    if (!there) {
      add('Shared folder "' + path.basename(rootDir) + '" found', 'FAIL', 'not found at ' + rootDir + '. In Google Drive (browser): Shared with me > right-click the folder > Organize > Add shortcut > My Drive. Wait until Drive for desktop shows it, then run this check again. If it is somewhere else: node scripts\\set-sync-folder.js "<folder>"');
    } else {
      let writable = false; try { driveSync.ensureFolders(rootDir); const f = path.join(rootDir, 'notes-in', '.write-test'); fs.writeFileSync(f, 'x'); fs.rmSync(f); writable = true; } catch (_) { /* below */ }
      add('Shared folder: notes-in\\ is writable', writable ? 'PASS' : 'FAIL', writable ? rootDir : `cannot write to ${rootDir}: the folder must be shared with you as Editor`);
      const listPath = (s.callListFile && String(s.callListFile).trim()) || path.join(rootDir, edition.sync.callList || 'call-list', 'call-list.csv');
      if (fs.existsSync(listPath)) {
        const r = require('../src/call-list').loadRows(fs.readFileSync(listPath, 'utf8'));
        add('Call list found', r.rows.length ? 'PASS' : 'FAIL', r.rows.length ? `${r.rows.length} businesses in ${listPath}` : 'the file has no rows Cue can read (needs a "business" column)');
      } else add('Call list found', 'SKIP', `${listPath} is not there yet (the owner puts call-list.csv in that folder; Cue picks it up by itself)`);
    }
    const drive = process.platform !== 'win32' || fs.existsSync(path.join(process.env.USERPROFILE || '', 'Google Drive')) || fs.existsSync(path.join(process.env.USERPROFILE || '', 'My Drive')) || 'GHIJKLMNOPQRSTUVWXYZDEF'.split('').some((l) => fs.existsSync(l + ':\\My Drive'));
    add('Google Drive for desktop found', drive ? 'PASS' : 'SKIP', drive ? '' : 'install it and sign in, so the notes reach the owner (see the guide)');
  }

  const failed = results.filter((r) => r.status === 'FAIL');
  console.log(`\n${failed.length ? failed.length + ' check(s) FAILED' : 'All required checks passed'}.`);
  process.exit(failed.length ? 1 : 0);
})();

// bench.js — one quick speed check, speech to first reply, on THIS computer. Run it once and paste the
// last block to the person who set Cue up.
//   node scripts/bench.js            (speech engine, then the reply model; about 1 to 2 minutes)
//   node scripts/bench.js --gpu      (also try the NVIDIA GPU speech engine, if installed)
//   node scripts/bench.js --apply    (with --gpu: switch the GPU engine on if it is clearly faster)
//   node scripts/bench.js --no-model (speech engine only)
//
// What it sends out: nothing from a call. The reply test sends a few made-up sentences to the model in your own
// account (the same model Cue uses), the speech test is a computer voice reading a made-up sentence, locally.
// Nothing here is a promise: these numbers are what THIS computer measured today.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const edition = require('../src/edition');
const { locateWhisperRuntime } = require('../src/whisper-runtime');
const { WhisperModelManager } = require('../src/whisper-model-manager');
const { WhisperServerSession } = require('../src/whisper-server-session');
const { appDataDir } = require('./prepare-models');
const { patchSettings } = require('./settings-file');

const args = new Set(process.argv.slice(2));
const root = path.join(__dirname, '..');
const SAMPLE = "Hey, we're pretty busy right now. How much does this cost, and who is this anyway?";
const NOT_INSTANT = [
  [{ channel: 'them', text: 'Hello?' }, { channel: 'you', text: 'Hey, is this the owner? This is Alex with Acme, I am local here. How you doing?' }, { channel: 'them', text: "Yeah this is Mike. We get all our work from word of mouth, so what's this about exactly?" }],
  [{ channel: 'them', text: 'Hello?' }, { channel: 'you', text: 'Hey, is this the owner?' }, { channel: 'them', text: 'It is. Our website is fine, I think my nephew built it a few years back.' }],
  [{ channel: 'them', text: 'Hello?' }, { channel: 'you', text: 'Hey, is this the owner?' }, { channel: 'them', text: 'Speaking. We do roofs and some gutters. Go ahead.' }]
];

const ms = (n) => `${Math.round(n)} ms`;
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };
const now = () => performance.now();
const lines = [];
const say = (t = '') => { console.log(t); lines.push(t); };

function makeSampleWav(file) {
  if (process.platform === 'win32') {
    const ps = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ` +
      `$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono); ` +
      `$s.SetOutputToWaveFile('${file.replace(/'/g, "''")}', $f); $s.Speak('${SAMPLE.replace(/'/g, "''")}'); $s.Dispose()`;
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('could not make the test sound: ' + (r.stderr || '').slice(0, 200));
  } else if (process.platform === 'darwin') {
    const r = spawnSync('say', ['-o', file, '--data-format=LEI16@16000', SAMPLE], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('could not make the test sound');
  } else throw new Error('no voice available on this system');
}

function pcmFromWav(file) {
  const b = fs.readFileSync(file);
  let p = 12;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4), size = b.readUInt32LE(p + 4);
    if (id === 'data') return b.subarray(p + 8, p + 8 + Math.min(size, b.length - p - 8));
    p += 8 + size + (size % 2);
  }
  throw new Error('no audio data in the test sound');
}

async function benchSpeech(label, architecture) {
  const rt = locateWhisperRuntime({ isPackaged: false, appPath: root, platform: process.platform, architecture, environment: process.env });
  if (!rt.available) { say(`${label}: not installed`); return null; }
  const models = await new WhisperModelManager({ userDataPath: appDataDir() }).listModels();
  const m = models.find((x) => x.id === ((edition.settings.localWhisper || {}).modelId || 'small.en-q5_1'));
  if (!m || !m.installed) { say(`${label}: speech model is not installed (run: node scripts/prepare-models.js)`); return null; }
  const modelPath = await new WhisperModelManager({ userDataPath: appDataDir() }).verifyInstalledModel(m.id);
  const threads = edition.sttThreadsAuto ? Math.max(4, Math.min(6, Math.floor(os.cpus().length / 2))) : 0;
  const wav = path.join(os.tmpdir(), `cue-bench-${process.pid}.wav`);
  makeSampleWav(wav);
  const pcm = pcmFromWav(wav); fs.rmSync(wav, { force: true });
  const seconds = pcm.length / 32000;
  const s = new WhisperServerSession({ executablePath: rt.executablePath, runtimeDirectory: rt.runtimeDirectory, modelPath, language: 'en', threads });
  const t0 = now();
  try { await s.start(); } catch (e) { say(`${label}: could not start (${e.message.slice(0, 120)})`); return null; }
  const load = now() - t0;
  const times = []; let text = '';
  for (let i = 0; i < 4; i++) { const t = now(); text = await s.transcribe(pcm); times.push(now() - t); }
  await s.stop();
  const warm = times.slice(1);
  say(`${label}: engine start ${ms(load)}; ${seconds.toFixed(1)} s of speech transcribed in ${warm.map(ms).join(', ')} (first run ${ms(times[0])}); threads ${threads || 'default'}`);
  say(`   heard: "${text.slice(0, 90)}"`);
  return { median: median(warm), load, seconds };
}

async function benchModel() {
  const { createCallLLM } = require('../src/call-llm');
  const { buildCallSystem, buildCallUser, cleanSpokenToken } = require('../src/call-mode');
  const { callChain } = require('../src/call-llm');
  const { closeAllAcp, newAcpCall } = require('../src/acp-call');
  const { applyCaller } = require('../src/caller');
  const settings = { ...edition.settings, apiKeys: {} };
  const chain = callChain(settings);
  say(`reply model chain: ${chain.map((c) => `${c.provider}|${c.model}`).join(' > ')}${settings.callCloudAllowed ? '' : ' (cloud off)'}`);
  const briefFile = (edition.pack && require('../src/profile-pack').briefPath(require('../src/profile-pack').userDataDir(edition.userDataName))) || path.join(root, 'memory', 'example-profile.md');
  const brief = applyCaller(fs.readFileSync(briefFile, 'utf8'));
  const system = buildCallSystem('', '', brief);
  const llm = createCallLLM(settings, { hardCapMs: 0, log: () => {} });
  if (!llm.ready) { say('reply model: not ready'); return null; }
  newAcpCall();
  const spec = chain[0];
  let primeMs = null;
  if (/-acp$/.test(spec.provider)) {
    const { createAcpLLM } = require('../src/acp-call');
    const t = now();
    try { await createAcpLLM(spec.provider, spec.model).prime(system); } catch (e) { say(`reply model: could not start: ${e.message.slice(0, 160)} (sign in first: scripts\\sign-in.ps1)`); closeAllAcp(); return null; }
    primeMs = now() - t;
    say(`reply agent start + instructions (done once, when you press Listen): ${ms(primeMs)}`);
  }
  const first = [], total = [];
  for (let r = 0; r < 2; r++) for (const turns of NOT_INSTANT) {
    const t = now(); let f = null, text = '';
    try {
      await llm.stream({ system, turns: [{ role: 'user', text: buildCallUser(turns) }], maxTokens: 120, onToken: (x) => { if (f === null) f = now() - t; text += x; } });
    } catch (e) { say(`reply failed: ${e.message.slice(0, 120)}`); closeAllAcp(); return null; }
    first.push(f); total.push(now() - t);
  }
  closeAllAcp();
  const warmFirst = first.slice(1), warmTotal = total.slice(1);
  say(`reply, first words: median ${ms(median(warmFirst))} (best ${ms(Math.min(...warmFirst))}, worst ${ms(Math.max(...warmFirst))}); whole line: median ${ms(median(warmTotal))}`);
  say(`replies slower than the 2.5 s cap: ${warmFirst.filter((x) => x > 2500).length} of ${warmFirst.length}`);
  return { median: median(warmFirst), primeMs };
}

function instantMs() {
  const { fastReply } = require('../src/call-fastpath');
  const t = [{ channel: 'them', text: 'Hello?' }, { channel: 'you', text: 'Hey, is this the owner?' }, { channel: 'them', text: 'How much is it?' }];
  const t0 = now(); let r; for (let i = 0; i < 200; i++) r = fastReply(t);
  return { per: (now() - t0) / 200, id: r && r.id };
}

(async () => {
  say(`Cue speed check ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  say(`computer: ${os.platform()} ${os.arch()} ${os.release()}, ${os.cpus().length} threads (${(os.cpus()[0] || {}).model || '?'}), ${(os.totalmem() / 1073741824).toFixed(0)} GB memory, Node ${process.version}`);
  const inst = instantMs();
  say(`ready line (no model): ${inst.per.toFixed(2)} ms (${inst.id})`);
  const arch = process.arch;
  const cpu = await benchSpeech('speech engine, CPU', arch);
  let gpu = null;
  if (args.has('--gpu')) gpu = await benchSpeech('speech engine, NVIDIA GPU', `${arch}-cuda`);
  let model = null;
  if (!args.has('--no-model')) model = await benchModel();
  say();
  const speech = gpu && cpu && gpu.median < cpu.median * 0.8 ? gpu : cpu;
  if (gpu && cpu) {
    const faster = gpu.median < cpu.median * 0.8;
    say(`GPU speech engine is ${faster ? 'clearly faster' : 'not clearly faster'} (${ms(gpu.median)} vs ${ms(cpu.median)} CPU)`);
    if (args.has('--apply')) {
      patchSettings(appDataDir(), { localWhisper: { ...(edition.settings.localWhisper || {}), gpu: faster } });
      say(faster ? 'GPU speech engine switched ON. Restart Cue.' : 'GPU not faster: left OFF.');
    }
  }
  if (speech && model) say(`ESTIMATE, end of a sentence to first words on screen when no ready line applies: about ${ms(speech.median + model.median)} (speech ${ms(speech.median)} + reply ${ms(model.median)}); a ready line shows right after the speech is read (${ms(speech.median)}).`);
  say('Measured on this computer today; real calls add the time the other person takes to finish a sentence.');
  const out = path.join(os.tmpdir(), 'cue-bench.txt');
  fs.writeFileSync(out, lines.join('\n') + '\n');
  console.log(`\nThe text above is also saved in ${out}`);
  process.exit(0);
})().catch((e) => { console.error('Speed check failed: ' + e.message); process.exit(1); });

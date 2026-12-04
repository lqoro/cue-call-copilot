// prepare-models.js — downloads the local speech model (checked against the pinned
// size and SHA-256 in src/whisper-model-catalog.js) into the app's data folder, so the
// first call does not wait for it. Works on any OS: `node scripts/prepare-models.js [model-id]`.

const path = require('path');
const os = require('os');
const edition = require('../src/edition');
const { WhisperModelManager } = require('../src/whisper-model-manager');

function appDataDir() {
  if (process.env.CUE_USER_DATA) return process.env.CUE_USER_DATA;
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), edition.userDataName);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', edition.userDataName);
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), edition.userDataName);
}

async function main() {
  const modelId = process.argv[2] || 'small.en-q5_1';
  const manager = new WhisperModelManager({ userDataPath: appDataDir() });
  const info = (await manager.listModels()).find((m) => m.id === modelId);
  if (!info) throw new Error(`Unknown model ${modelId}`);
  if (info.installed) { console.log(`Speech model ${modelId} is already installed.`); return; }
  console.log(`Downloading speech model ${modelId} (${Math.round(info.bytes / 1e6)} MB) from ${info.url}`);
  let last = 0;
  await manager.download(modelId, (p) => {
    const pct = Math.floor((p && p.percent) || 0);
    if (pct >= last + 10) { last = pct; console.log(`  ${pct}%`); }
  });
  console.log(`Speech model ${modelId} installed and checksum verified.`);
}

if (require.main === module) main().catch((e) => { console.error('FAILED: ' + e.message); process.exit(1); });
module.exports = { appDataDir };

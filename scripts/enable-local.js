// enable-local.js — OPTIONAL. Adds (or removes) the local reply model (Ollama) behind your cloud model, as a backup
// for when the internet or your account is down. Not needed for normal use: Cue works without Ollama.
//   node scripts/enable-local.js on     (install Ollama first: Setup Cue.bat -WithOllama, or ollama.com; then it pulls the model)
//   node scripts/enable-local.js off
const fs = require('fs');
const path = require('path');
const { appDataDir } = require('./prepare-models');
const { patchSettings } = require('./settings-file');
const { DEFAULT_LOCAL_CALL_MODEL } = require('../src/call-llm');

const isLocal = (m) => /^ollama\|/.test(m);
function chainWith(current, on) {
  const base = (Array.isArray(current) ? current : []).filter((m) => !isLocal(m));
  return on ? [...base, DEFAULT_LOCAL_CALL_MODEL] : base;
}
function apply(on, { dir = appDataDir() } = {}) {
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(path.join(dir, 'cue-data.json'), 'utf8')); } catch (_) { /* none yet */ }
  const chain = chainWith(cur.callModels || require('../src/edition').settings.callModels, on);
  return patchSettings(dir, { callModels: chain.length ? chain : [DEFAULT_LOCAL_CALL_MODEL] });
}
if (require.main === module) {
  const w = process.argv[2];
  if (w !== 'on' && w !== 'off') { console.error('Use: node scripts/enable-local.js on|off'); process.exit(1); }
  const d = apply(w === 'on');
  console.log(`Reply models: ${d.callModels.join(' > ')}. Restart Cue.`);
}
module.exports = { chainWith, apply };

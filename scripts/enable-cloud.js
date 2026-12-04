// enable-cloud.js — chooses which of YOUR OWN accounts Cue uses for the call replies (ACP): Claude or ChatGPT/Codex.
// It only edits Cue's settings file on this PC; it never reads or copies any sign-in. Sign in first: scripts\sign-in.ps1.
//   node scripts/enable-cloud.js claude [model]   (Claude; the model name is optional, default "sonnet")
//   node scripts/enable-cloud.js codex  [model]   (ChatGPT / Codex)
//   node scripts/enable-cloud.js off              (no cloud: only the local model, which needs Ollama: scripts/enable-local.js on)
// If the local model is switched on (scripts/enable-local.js), it stays as the fallback behind the cloud model.
// While the cloud is on, the words of your calls (card numbers hidden first) go to that provider. Restart Cue after changing it.
const fs = require('fs');
const path = require('path');
const { appDataDir } = require('./prepare-models');
const { patchSettings } = require('./settings-file');
const { DEFAULT_LOCAL_CALL_MODEL } = require('../src/call-llm');

const CLOUD = { codex: 'codex-acp|gpt-6-luna', claude: 'claude-acp|sonnet' };
const isLocal = (m) => /^ollama\|/.test(m);

function chainFor(which, model, { keepLocal = false } = {}) {
  if (which === 'off') return { callCloudAllowed: false, callModels: [DEFAULT_LOCAL_CALL_MODEL] };
  const prefix = which === 'codex' ? 'codex-acp' : 'claude-acp';
  const spec = model ? `${prefix}|${model}` : CLOUD[which];
  if (!spec) throw new Error('Use: claude, codex or off');
  return { callCloudAllowed: true, callModels: keepLocal ? [spec, DEFAULT_LOCAL_CALL_MODEL] : [spec] };
}

function apply(which, { dir = appDataDir(), model } = {}) {
  let current = [];
  try { current = JSON.parse(fs.readFileSync(path.join(dir, 'cue-data.json'), 'utf8')).callModels || []; } catch (_) { /* no settings yet */ }
  return patchSettings(dir, chainFor(which, model, { keepLocal: current.some(isLocal) }));
}

if (require.main === module) {
  const [which, model] = process.argv.slice(2);
  try {
    const d = apply(which, { model });
    console.log(d.callCloudAllowed ? `Replies use your own ${which} account: ${d.callModels.join(' > ')}. Restart Cue.` : 'Cloud replies OFF. Only the local model is used (needs Ollama). Restart Cue.');
  } catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { chainFor, apply };

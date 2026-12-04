// acp-check.js — checks that a cloud call model (ACP, the person's OWN Codex or Claude
// sign-in) starts on this computer and answers: `node scripts/acp-check.js codex-acp [model]`
// or `claude-acp [model]`. Sends one harmless test sentence, nothing from a call.

const { createAcpLLM, closeAllAcp, adapterBin } = require('../src/acp-call');
const DEFAULT_MODEL = { 'codex-acp': 'gpt-6-luna', 'claude-acp': 'sonnet' };
const HOW = { 'codex-acp': 'Sign in first: scripts\\sign-in.ps1 -Provider codex', 'claude-acp': 'Sign in first: scripts\\sign-in.ps1 -Provider claude' };

async function main() {
  const provider = process.argv[2];
  if (!DEFAULT_MODEL[provider]) { console.error('Usage: node scripts/acp-check.js codex-acp|claude-acp [model]'); process.exit(2); }
  const model = process.argv[3] || DEFAULT_MODEL[provider];
  console.log(`Adapter: ${adapterBin(provider)}\nModel:   ${model}`);
  const llm = createAcpLLM(provider, model, { log: (m) => console.log('  ' + m) });
  const t0 = Date.now();
  const text = await Promise.race([
    llm.stream({ system: 'You are a connection test. Reply with exactly: ok', turns: [{ role: 'user', text: 'ping' }], onToken: () => {} }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('no answer within 90 seconds')), 90000))
  ]);
  console.log(`PASS: ${provider} answered "${String(text).trim().slice(0, 40)}" in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

main().then(() => { closeAllAcp(); process.exit(0); }).catch((e) => {
  console.error(`FAIL: ${e.message}\n${HOW[process.argv[2]] || ''}\nThe local model still works without any sign-in.`);
  closeAllAcp(); process.exit(1);
});

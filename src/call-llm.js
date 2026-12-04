// call-llm.js — the model chain for live call replies: try each model in
// order, move on when one fails or is too slow to start, so a reply always
// shows up. Cloud models are used only after the user allowed call text to
// leave the Mac (settings.callCloudAllowed); until then only local ones run.

const { createLLM, OLLAMA_NUM_CTX } = require('./llm');
const { isAcpProvider, createAcpLLM } = require('./acp-call');

const LOCAL_PROVIDERS = new Set(['ollama']);
const DEFAULT_LOCAL_CALL_MODEL = 'ollama|qwen3:4b-instruct-2507-q4_K_M';
// A reply that has not started within this time is late for a live call;
// start the next model in the chain instead.
const FIRST_TOKEN_TIMEOUT_MS = 2500;

function parseSpec(spec) {
  const [provider, ...rest] = String(spec || '').split('|');
  const model = rest.join('|');
  return provider && model ? { provider, model } : null;
}

/** The ordered, permitted chain of {provider, model} for call replies. */
function callChain(settings) {
  const specs = Array.isArray(settings.callModels) && settings.callModels.length ? settings.callModels : [DEFAULT_LOCAL_CALL_MODEL];
  const chain = specs.map(parseSpec).filter(Boolean)
    .filter((s) => LOCAL_PROVIDERS.has(s.provider) || settings.callCloudAllowed === true);
  return chain.length ? chain : [parseSpec(DEFAULT_LOCAL_CALL_MODEL)];
}

function llmFor(settings, { provider, model }, log) {
  // ACP agents run on the user's own Codex/Claude sign-in (no API key).
  if (isAcpProvider(provider)) return createAcpLLM(provider, model, { log });
  return createLLM({ ...settings, provider, smart: false, models: { ...(settings.models || {}), [provider]: { fast: model, smart: model } } });
}

/** Local-only chain for post-call review: call text never goes to the cloud. */
function localReviewLLM(settings, opts) {
  const local = callChain(settings).filter((s) => LOCAL_PROVIDERS.has(s.provider)).map((s) => `${s.provider}|${s.model}`);
  return createCallLLM({ ...settings, callModels: local, callCloudAllowed: false }, opts);
}

/**
 * Model for after-call notes: the first ACP model of the call chain (the user's own
 * subscription, already approved for call text), on its own agent process and a
 * fresh session per call, so notes never queue behind or mix with live replies.
 * Without an allowed ACP model, null (the local fallback writes the notes).
 */
function notesLLM(settings, opts = {}) {
  const spec = callChain(settings).find((s) => isAcpProvider(s.provider));
  return spec ? createAcpLLM(spec.provider, spec.model, { ...opts, channel: 'notes', freshSession: true }) : null;
}

/**
 * An ACP model on its own agent process for side work during a call (practice
 * prospect, practice coach), so it never queues behind live replies. null when
 * no ACP model is allowed (the caller falls back to the local model).
 */
function sideLLM(settings, channel, { fresh = false, ...opts } = {}) {
  const spec = callChain(settings).find((s) => isAcpProvider(s.provider));
  return spec ? createAcpLLM(spec.provider, spec.model, { ...opts, channel, freshSession: fresh }) : null;
}

// Runs one model. Resolves when it finishes; rejects on error or when no first
// token arrived in time. Tokens after a give-up are dropped, never shown.
function runOne(llm, params, timeoutMs, setTimer, clearTimer) {
  return new Promise((resolve, reject) => {
    let started = false, gaveUp = false;
    const timer = setTimer(() => { if (!started) { gaveUp = true; if (llm.cancel) llm.cancel(); reject(new Error(`${llm.model} did not start within ${timeoutMs}ms`)); } }, timeoutMs);
    llm.stream({ ...params, onToken: (t) => { if (gaveUp) return; started = true; params.onToken(t); } })
      .then((full) => { clearTimer(timer); if (!gaveUp) resolve(full); })
      .catch((error) => { clearTimer(timer); if (!gaveUp) reject(error); });
  });
}

/**
 * An llm-shaped object (ready, model, stream) over the chain. A model that
 * already streamed part of a reply is not replaced mid-sentence: its error is
 * passed up. `make`, timers are injectable for tests.
 */
// hardCapMs > 0 (a handover build): the LAST model is capped too. A reply that has not started in time is
// dropped (error.code CALL_DEADLINE) and the caller shows the ready line or nothing; the call is never blocked.
function createCallLLM(settings, { make = llmFor, timeoutMs = FIRST_TOKEN_TIMEOUT_MS, hardCapMs = 0, setTimer = setTimeout, clearTimer = clearTimeout, log = () => {} } = {}) {
  const llms = callChain(settings).map((s) => make(settings, s, log)).filter((l) => l && l.ready);
  const first = llms[0];
  return {
    ready: !!first,
    model: first ? first.model : '',
    provider: first ? first.provider : '',
    providerName: first ? first.providerName : 'call model',
    configurationError: first ? null : 'No call model is ready. Start Ollama or add a key for the call model.',
    async stream(params) {
      let lastError = null;
      for (const [i, llm] of llms.entries()) {
        let streamed = false;
        const p = { ...params, onToken: (t) => { streamed = true; params.onToken(t); } };
        // The last model has nothing to fall back to: let it take its time
        // (the app's stream watchdog still catches a real stall).
        const isLast = i === llms.length - 1;
        try {
          if (isLast && !hardCapMs) return await llm.stream(p);
          return await runOne(llm, p, isLast ? hardCapMs : timeoutMs, setTimer, clearTimer);
        } catch (error) {
          if (streamed) throw error;
          lastError = error;
          log(`call model ${llm.provider}|${llm.model} failed, trying next: ${error && error.message}`);
        }
      }
      if (hardCapMs && lastError && /did not start within/.test(lastError.message)) { const e = new Error('The reply was too slow and was skipped.'); e.code = 'CALL_DEADLINE'; throw e; }
      throw lastError || new Error('No call model is ready.');
    }
  };
}

/**
 * Loads the local call models when listening starts and pre-reads the call
 * system prompt (Ollama keeps it cached), so the first reply of a call pays
 * neither the model load nor the long prompt. Fire-and-forget.
 */
function warmLocalCallModels(settings, { system = '', fetchImpl = fetch, log = () => {} } = {}) {
  // ACP agents: start the agent and send the call instructions now.
  const acp = callChain(settings).filter((s) => isAcpProvider(s.provider)).map((s) =>
    createAcpLLM(s.provider, s.model, { log }).prime(system)
      .then(() => log(`primed ${s.provider}|${s.model}`))
      .catch((e) => log(`prime ${s.provider}|${s.model} failed: ${e && e.message}`)));
  const base = ((settings.apiKeys && settings.apiKeys.ollama) || 'http://localhost:11434').replace(/\/$/, '');
  const local = callChain(settings).filter((s) => LOCAL_PROVIDERS.has(s.provider));
  const body = (model) => JSON.stringify({ model, keep_alive: '30m', stream: false, think: false,
    messages: [{ role: 'system', content: system }, { role: 'user', content: 'ready?' }], options: { num_predict: 1, num_ctx: OLLAMA_NUM_CTX } });
  return Promise.all([...acp, ...local.map(({ model }) =>
    fetchImpl(`${base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body(model) })
      .then((r) => log(`warmed ${model}: ${r.status}`))
      .catch((e) => log(`warm ${model} failed: ${e && e.message}`)))]);
}

module.exports = { notesLLM, sideLLM, warmLocalCallModels, DEFAULT_LOCAL_CALL_MODEL, FIRST_TOKEN_TIMEOUT_MS, parseSpec, callChain, createCallLLM, localReviewLLM };

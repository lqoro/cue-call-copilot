// acp-call.js — live call replies through ACP agents on the user's own
// subscriptions (Codex/GPT via codex-acp, Claude via claude-agent-acp), no API
// key. Spawning an agent per reply costs 3-8 s, so one agent process and one
// session stay open for the whole call: the call instructions are sent once
// ("primed"), then each reply only sends the recent transcript.
// Measured on an Apple M1 Pro, gpt-6-luna, low effort, fast mode, warm
// session: first token ~0.7 s, full line ~1.1 s.
// Windows: the adapters run as plain Node through this app's own Electron binary
// (no .cmd shims, no shell), and each adapter finds its own native CLI in the
// platform package that npm installs (@openai/codex-win32-x64, claude-agent-sdk-win32-x64).

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Package name per provider. Its "bin" entry is the ACP server; resolved through
// package.json because claude-agent-acp's "exports" hide dist/index.js.
const ADAPTERS = {
  'codex-acp': '@agentclientprotocol/codex-acp',
  'claude-acp': '@agentclientprotocol/claude-agent-acp'
};

function adapterBin(provider) {
  const pkgJson = require.resolve(`${ADAPTERS[provider]}/package.json`);
  const { bin } = JSON.parse(fs.readFileSync(pkgJson, 'utf8'));
  const rel = typeof bin === 'string' ? bin : Object.values(bin || {})[0];
  if (!rel) throw new Error(`${provider}: no bin in ${pkgJson}`);
  return path.join(path.dirname(pkgJson), rel);
}
const LABELS = { 'codex-acp': 'GPT (ACP)', 'claude-acp': 'Claude (ACP)' };
// Session settings per adapter, set in this order; MODEL is the chosen model and
// an option an adapter does not know is skipped. Choosing a model resets its
// effort to the model's default (codex: medium), so the model is always set first.
// Claude "fast" is left off: it can switch models.
const MODEL = Symbol('model');
const SESSION_OPTIONS = {
  'codex-acp': [['model', MODEL], ['mode', 'read-only'], ['reasoning_effort', 'low'], ['fast-mode', 'on']],
  'claude-acp': [['model', MODEL], ['mode', 'plan'], ['effort', 'low']]
};
// A fresh session (re-primed) after this many replies keeps the context small.
const MAX_PROMPTS_PER_SESSION = 30;
const REQUEST_TIMEOUT_MS = 60000;
const PRIME_SUFFIX = '\n\nThese are your standing instructions for this whole call. Do not use tools or skills and never describe what you are doing. Reply with just: ok';

// Environment for an adapter process. The adapter runs as Node (ELECTRON_RUN_AS_NODE).
// PATH: the key is spelled "Path" on Windows (a second "PATH" key would be ambiguous),
// the separator is ";" there, and the Homebrew folders are only added on a Mac.
function acpEnv(platform = process.platform, env = process.env) {
  const out = { ...env, ELECTRON_RUN_AS_NODE: '1' };
  const win = platform === 'win32';
  const key = win ? (Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'Path') : 'PATH';
  const extra = platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'] : win ? [] : ['/usr/local/bin', '/usr/bin', '/bin'];
  out[key] = [env[key] || '', ...extra].filter(Boolean).join(win ? ';' : ':');
  return out;
}

// Stops an adapter and the CLI it started. Windows does not end child processes
// with their parent, so the whole tree is taken down with taskkill.
function killTree(child, { platform = process.platform, spawnImpl = spawn } = {}) {
  if (!child) return;
  if (platform === 'win32' && child.pid) {
    try { spawnImpl('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => { try { child.kill(); } catch (_) { /* gone */ } }); return; } catch (_) { /* fall through */ }
  }
  try { child.kill(); } catch (_) { /* already gone */ }
}

const isAcpProvider = (provider) => Object.prototype.hasOwnProperty.call(ADAPTERS, provider);

class AcpConnection {
  constructor(provider, model, { log = () => {} } = {}) {
    this.provider = provider; this.model = model; this.log = log;
    this.child = null; this.pending = new Map(); this.nextId = 0;
    this.sessionId = null; this.primedSystem = null; this.prompts = 0;
    this.onChunk = null; this.queue = Promise.resolve(); this.cwd = null;
  }

  async _start() {
    this.cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-acp-'));
    const bin = adapterBin(this.provider);
    // Run the adapter with this Node/Electron binary as plain Node.
    this.child = spawn(process.execPath, [bin], { cwd: this.cwd, env: acpEnv(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const fail = (error) => { for (const p of this.pending.values()) p.reject(error); this.pending.clear(); };
    this.child.on('error', fail);
    this.child.stdin.on('error', fail);
    this.child.on('exit', () => { fail(new Error(`${this.provider} exited`)); this.child = null; this.sessionId = null; });
    createInterface({ input: this.child.stdout }).on('line', (line) => this._onLine(line));
    await this._request('initialize', { protocolVersion: 1, clientCapabilities: {} });
  }

  _onLine(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.method && m.id !== undefined) { this._send({ id: m.id, error: { code: -32601, message: 'Cue grants no tools.' } }); return; }
    if (m.method === 'session/update') {
      const u = m.params && m.params.update;
      if (u && u.sessionUpdate === 'agent_message_chunk' && u.content && u.content.type === 'text' && this.onChunk) this.onChunk(u.content.text);
      return;
    }
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message || 'ACP error')); else p.resolve(m.result);
  }

  _send(message) { if (this.child) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); }

  _request(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${this.provider} ${method} timed out`)); }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this._send({ id, method, params });
    });
  }

  async _newSession(system) {
    if (!this.child) await this._start();
    const { sessionId } = await this._request('session/new', { cwd: this.cwd, mcpServers: [] });
    let current = {};
    for (const [configId, option] of SESSION_OPTIONS[this.provider]) {
      const value = option === MODEL ? this.model : option;
      const r = await this._request('session/set_config_option', { sessionId, configId, value })
        .catch((e) => { this.log(`${this.provider} option ${configId} skipped: ${e.message}`); return null; });
      if (r && Array.isArray(r.configOptions)) current = Object.fromEntries(r.configOptions.map((o) => [o.id, o.currentValue]));
    }
    // What the agent really runs with, after all options (a later option can reset an earlier one).
    this.effective = current;
    for (const [configId, option] of SESSION_OPTIONS[this.provider]) {
      const want = option === MODEL ? this.model : option;
      if (configId in current && current[configId] !== want) this.log(`${this.provider} ${configId} is ${current[configId]}, wanted ${want}`);
    }
    this.sessionId = sessionId; this.prompts = 0;
    await this._prompt(system + PRIME_SUFFIX, () => {});
    this.primedSystem = system;
  }

  async _prompt(text, onToken) {
    let full = '';
    this.onChunk = (t) => { full += t; onToken(t); };
    try { await this._request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }] }); }
    finally { this.onChunk = null; }
    this.prompts++;
    return full;
  }

  // Serialized: one prompt at a time on the session.
  _serial(fn) { const run = this.queue.then(fn, fn); this.queue = run.catch(() => {}); return run; }

  prime(system) {
    return this._serial(async () => { if (!this.sessionId || this.primedSystem !== system) await this._newSession(system); });
  }

  ask(system, text, onToken) {
    return this._serial(async () => {
      if (!this.sessionId || this.primedSystem !== system || this.prompts >= MAX_PROMPTS_PER_SESSION) await this._newSession(system);
      return this._prompt(text, onToken);
    });
  }

  /** Stops the reply in progress (the chain moved on to another model). */
  cancel() {
    if (this.sessionId) this._send({ method: 'session/cancel', params: { sessionId: this.sessionId } });
    this.onChunk = null;
  }

  close() {
    killTree(this.child);
    this.child = null; this.sessionId = null; this.primedSystem = null;
    if (this.cwd) { try { fs.rmSync(this.cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) { /* Windows may hold the folder a moment longer; it is a temp folder */ } this.cwd = null; }
  }
}

const connections = new Map();
// opts.channel keeps a separate agent process (e.g. 'notes'), so background work
// never queues behind a live reply on the call connection.
function connectionFor(provider, model, opts = {}) {
  const key = provider + '|' + model + (opts.channel ? '|' + opts.channel : '');
  if (!connections.has(key)) connections.set(key, new AcpConnection(provider, model, opts));
  return connections.get(key);
}

/** llm-shaped object for the call chain (see call-llm.js). */
function createAcpLLM(provider, model, opts = {}) {
  const conn = connectionFor(provider, model, opts);
  return {
    ready: isAcpProvider(provider) && !!model,
    provider, model, providerName: LABELS[provider] || provider,
    stream({ system, turns, onToken }) {
      const last = turns && turns.length ? turns[turns.length - 1].text : '';
      // freshSession: each request starts a new session (no earlier call in context).
      if (opts.freshSession) conn.primedSystem = null;
      return conn.ask(system, last, onToken || (() => {}));
    },
    cancel: () => conn.cancel(),
    prime: (system) => conn.prime(system),
    effective: () => conn.effective || {}
  };
}

/** A new call starts: the next prime/ask opens a fresh session (no old call in context). */
function newAcpCall() { for (const c of connections.values()) c.primedSystem = null; }

function closeAllAcp() { for (const c of connections.values()) c.close(); connections.clear(); }

module.exports = { acpEnv, killTree, ADAPTERS, MAX_PROMPTS_PER_SESSION, adapterBin, isAcpProvider, createAcpLLM, newAcpCall, closeAllAcp };

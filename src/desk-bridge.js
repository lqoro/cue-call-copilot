// desk-bridge.js — the local door the call desk (a web page on this PC) uses to hand a card to Cue, and to read the outcome suggestion back.
// Loopback only (127.0.0.1). Contract: cue-desk-handoff-v1.md. The card is never in a URL and never logged; every request must come from
// the desk's own origin with a custom header; the card goes through the same strict validator as a paste.
const http = require('http');
const { parseCard, looksLikeCard, MAX_RAW } = require('./call-card');

const PORT = 47615;
// The desk's own address(es) come from the imported profile (build.settings.deskOrigins), never from this open-source code: no profile, no desk.
const ORIGIN_RE = /^(?:https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|http:\/\/localhost)(?::\d{1,5})?$/i;
const cleanOrigins = (list) => (Array.isArray(list) ? list : []).filter((o) => typeof o === 'string' && ORIGIN_RE.test(o)).map((o) => o.toLowerCase()).slice(0, 5);
const TEST_BUSINESS = 'Cue Connection Test';
const json = (status, body, headers) => ({ status, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(headers || {}) } });

/**
 * deps: { version, enabled(): bool, origins(): [string], session, loadCard(raw): result of the paste, refuse(raw): clears the earlier card like a failed paste, clearReady(): empties Cue's Ready row after the desk's Skip/Next, busy(): bool, onTest(): void, port? }
 * handle({ method, url, headers, body }) -> { status, body, headers }  (pure: no sockets)
 */
function createDeskBridge(deps) {
  const port = deps.port || PORT;
  const hostOk = (h) => h === `127.0.0.1:${port}` || h === `localhost:${port}`;
  function handle({ method, url, headers, body }) {
    const h = {}; for (const [k, v] of Object.entries(headers || {})) h[k.toLowerCase()] = String(v);
    const deny = (code) => json(403, { ok: false, code }); // no CORS headers: the browser shows nothing to the page
    if (!hostOk(h.host)) return deny('host');
    if (!h.origin || !cleanOrigins(deps.origins ? deps.origins() : []).includes(h.origin.toLowerCase())) return deny('origin');
    if (!deps.enabled()) return deny('off');
    const cors = { 'Access-Control-Allow-Origin': h.origin, 'Vary': 'Origin', 'Access-Control-Allow-Private-Network': 'true' };
    const reply = (status, b) => { const r = json(status, b, cors); return r; };
    if (method === 'OPTIONS') return { status: 204, body: '', headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'content-type, x-cue-desk', 'Access-Control-Max-Age': '60' } };
    if (h['x-cue-desk'] !== '1') return deny('header');
    let u; try { u = new URL(url, 'http://127.0.0.1'); } catch (_) { return reply(400, { ok: false, code: 'bad_request' }); }
    const p = u.pathname;
    if (method === 'GET' && p === '/v1/hello') return reply(200, { app: 'cue', api: 1, version: deps.version, state: deps.session.state() });
    if (method === 'GET' && p === '/v1/call') { const r = deps.session.forCard(u.searchParams.get('cardId') || ''); return reply(200, r); }
    if (method === 'POST' && (p === '/v1/card' || p === '/v1/clear')) {
      // A refused card clears the earlier one, exactly like a failed paste: Cue never keeps the last business Ready for a new call.
      const refuse = (raw) => { if (p !== '/v1/card') return; if (deps.session.state() === 'card') deps.session.drop(); if (typeof deps.refuse === 'function') { try { deps.refuse(raw); } catch (_) { /* the reply still goes out */ } } };
      if (p === '/v1/card' && deps.busy()) return reply(409, { ok: false, code: 'busy' }); // a live call is never touched by a card that is refused anyway
      if (!/^application\/json/i.test(h['content-type'] || '')) { refuse(''); return reply(400, { ok: false, code: 'bad_request' }); }
      const raw = typeof body === 'string' ? body : '';
      if (raw.length > MAX_RAW) { refuse(''); return reply(422, { ok: false, code: 'invalid' }); }
      if (p === '/v1/clear') {
        let d; try { d = JSON.parse(raw); } catch (_) { return reply(400, { ok: false, code: 'bad_request' }); }
        // Skip/Next: the card this session holds (ready, not yet in a call) leaves Cue's Ready row too, so a new call never starts on the old business.
        // A live call is never touched; a clear for some other card id changes nothing.
        const held = deps.session.state() === 'card' && !deps.busy();
        const cleared = deps.session.clear(d && typeof d.cardId === 'string' ? d.cardId : '');
        if (held && cleared && deps.session.state() === 'idle' && typeof deps.clearReady === 'function') { try { deps.clearReady(); } catch (_) { /* the reply still goes out */ } }
        return reply(200, { ok: true });
      }
      if (deps.busy()) return reply(409, { ok: false, code: 'busy' });
      const r = parseCard(raw, { now: (deps.now || Date.now)() });
      if (!r.ok) { refuse(raw); return reply(422, { ok: false, code: r.stop ? 'stop' : r.code === 'stale' ? 'stale' : 'invalid' }); }
      if (r.warning) { refuse(''); return reply(422, { ok: false, code: 'stale' }); } // the desk stamps copiedAt at the moment of Call: an old card is a stale one
      if (r.row.business === TEST_BUSINESS) { deps.onTest(); return reply(200, { ok: true, cardId: 'test', test: true }); }
      const loaded = deps.loadCard(raw);
      if (!loaded || !loaded.ok) { deps.session.drop(); return reply(422, { ok: false, code: 'invalid' }); }
      return reply(200, { ok: true, cardId: deps.session.newCard(r.row) });
    }
    return reply(404, { ok: false, code: 'not_found' });
  }

  let server = null;
  return {
    handle, port,
    /** Starts listening on 127.0.0.1 only. Resolves { ok } or { ok:false, error }. */
    listen() {
      return new Promise((resolve) => {
        if (server) return resolve({ ok: true });
        const s = http.createServer((req, res) => {
          const chunks = []; let size = 0, dead = false;
          req.on('data', (c) => { size += c.length; if (size > MAX_RAW * 4 + 1024) { dead = true; res.writeHead(413).end(); req.destroy(); } else chunks.push(c); });
          req.on('end', () => {
            if (dead) return;
            let out;
            try { out = handle({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') }); } catch (_) { out = json(500, { ok: false, code: 'error' }); }
            res.writeHead(out.status, out.headers); res.end(out.body);
          });
          req.on('error', () => {});
        });
        s.on('error', (e) => { if (!server) { resolve({ ok: false, error: e && e.code === 'EADDRINUSE' ? 'The desk link port is already in use.' : 'The desk link could not start.' }); } });
        s.listen(port, '127.0.0.1', () => { server = s; resolve({ ok: true }); });
      });
    },
    close() { if (server) { try { server.close(); } catch (_) {} server = null; } },
    get listening() { return !!server; }
  };
}
module.exports = { createDeskBridge, cleanOrigins, PORT, TEST_BUSINESS };

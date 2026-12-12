// desk-session.js — the one card the desk handed over, and how its call is going: ready -> call -> ended (+ a suggested outcome).
// Kept apart from Electron so it can be tested. In memory only; never written to disk or logged.
const crypto = require('crypto');
const { suggestOutcome } = require('./desk-outcome');

const SILENCE_END_MS = 60000; // 60 s with nobody speaking, after someone did: the call counts as ended

function createDeskSession({ now = Date.now, id = () => crypto.randomBytes(16).toString('hex') } = {}) {
  let cur = null; // { cardId, at, limits, state, turns, lastTs, suggestion }
  const finish = () => { if (!cur || cur.state === 'ended') return; cur.state = 'ended'; cur.suggestion = suggestOutcome(cur.turns, cur.limits); };
  return {
    /** A card came in and was loaded. Returns its cardId. */
    newCard(row) { cur = { cardId: id(), at: now(), limits: (row && row.limits) || [], state: 'ready', turns: [], lastTs: 0, suggestion: null }; return cur.cardId; },
    /** Periodic, and just before Stop Listening: this call's turns so far (copied; only text and channel are kept). */
    observe(turns) {
      if (!cur || cur.state === 'ended') return;
      const mine = (Array.isArray(turns) ? turns : []).filter((t) => t && !t.practice && t.text && (t.ts || 0) >= cur.at);
      if (mine.length) { cur.state = 'call'; cur.turns = mine.map((t) => ({ channel: t.channel, text: String(t.text), ts: t.ts })); cur.lastTs = Math.max(...mine.map((t) => t.ts || 0)); }
      if (cur.state === 'call' && now() - cur.lastTs >= SILENCE_END_MS) finish();
    },
    /** Stop Listening: the call is over now. */
    stop(turns) { this.observe(turns); if (cur && cur.state !== 'ended' && cur.state !== 'idle') finish(); },
    /** The desk's Next: drop the card, unless a call is running. */
    clear(cardId) { if (cur && cur.cardId === cardId && cur.state !== 'call') { cur = null; return true; } return cur === null; },
    drop() { cur = null; },
    state() { return cur ? (cur.state === 'ready' ? 'card' : cur.state) : 'idle'; }, // idle | card | call | ended
    forCard(cardId) {
      if (!cur || typeof cardId !== 'string' || !/^[0-9a-f]{32}$/.test(cardId) || !/^[0-9a-f]{32}$/.test(cur.cardId) || !crypto.timingSafeEqual(Buffer.from(cardId), Buffer.from(cur.cardId))) return { state: 'unknown', suggestion: null };
      return { state: cur.state, suggestion: cur.state === 'ended' ? cur.suggestion : null };
    },
    current() { return cur ? { state: cur.state, suggestion: cur.suggestion } : null }
  };
}
module.exports = { createDeskSession, SILENCE_END_MS };

// card-flow.js — one card, one call. The rules for a pasted call card around the live call, kept apart from Electron so they
// can be tested: a failed paste clears the old card when idle; a paste during a live call WAITS for the next call (it never
// swaps under the call); a call ending, a new dial or Stop Listening clears the card; the waiting card then takes over.
// Undo can never bring back a cleared or earlier card (the selection resets its undo stack: src/call-list.js).
const { parseCard } = require('./call-card');

function createCardFlow({ sel, isLive, hooks, now = Date.now, parse = parseCard, alertMs = 20000 }) {
  // hooks: select(row) loads a row as the chosen business; reset() drops choices, choice keys and walkthrough mode; changed() redraws.
  let pending = null, alert = '', timer = null;
  const setAlert = (msg) => {
    alert = msg; if (timer) clearTimeout(timer); timer = null;
    if (msg) { timer = setTimeout(() => { if (alert === msg) { alert = ''; hooks.changed(); } }, alertMs); if (timer.unref) timer.unref(); }
    hooks.changed();
  };
  const dropSelection = () => { hooks.reset(); sel.clear(now()); };
  return {
    get pending() { return pending; },
    get alert() { return alert; },
    paste(raw) {
      const live = isLive();
      const r = parse(raw, { now: now() });
      if (!r.ok) {
        pending = null;
        if (!live) dropSelection();        // idle: a bad or stopped card must not leave the earlier one ready
        setAlert(r.error);
        return { ok: false, stop: !!r.stop, error: r.error };
      }
      if (timer) { clearTimeout(timer); timer = null; } alert = '';
      if (live) { pending = r.row; hooks.changed(); return { ok: true, queued: true, business: r.row.business, restrictions: r.row.limitText, warning: r.warning }; }
      pending = null; hooks.select(r.row);
      return { ok: true, business: r.row.business, restrictions: r.row.limitText, warning: r.warning };
    },
    /** The call is over, another number was dialled, or Stop Listening: the card goes; a waiting card becomes the next call's. */
    endCall({ keepPending = true } = {}) {
      const next = keepPending ? pending : null; pending = null;
      if (timer) { clearTimeout(timer); timer = null; } alert = '';
      dropSelection();
      if (next) hooks.select(next); else hooks.changed();
    },
    /** The caller cleared by hand (Ctrl+Shift+K): the card and any waiting card go. */
    clear() { pending = null; if (timer) { clearTimeout(timer); timer = null; } alert = ''; },
    /** Periodic: nothing selected and a card waits, and no call is live: it loads. */
    tick() { if (pending && !isLive() && !sel.current()) this.endCall(); }
  };
}

module.exports = { createCardFlow };

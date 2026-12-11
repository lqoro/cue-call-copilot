// call-boundary.js — Stop Listening (or Clear) ends the call, even when the next one starts within the 25-second gap
// that normally joins turns into one call. Turns at or before the boundary belong to a finished call.
// Pure: the caller hands in the transcript array.

function createCallBoundary(getTranscript) {
  let floor = 0;
  const after = (turns) => turns.filter((t) => (t.ts || 0) > floor);
  return {
    /** Turns of the call in progress (practice lines included). */
    turns: () => after(getTranscript()),
    /** Turns of the call in progress, real ones only. */
    real: () => after(getTranscript()).filter((t) => !t.practice),
    /** The call ended now: everything heard so far is the old call. */
    end() { for (const t of getTranscript()) if ((t.ts || 0) > floor) floor = t.ts || 0; },
    get floor() { return floor; }
  };
}

module.exports = { createCallBoundary };

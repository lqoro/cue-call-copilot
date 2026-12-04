// call-learning.js — glue for main.js: serves the call memory block to the live
// prompt and, when listening stops, reviews the new part of the call on the
// local model and saves the lessons. One review at a time; each call segment
// is reviewed once.

const memory = require('./call-memory');
const lineStats = require('./line-stats');
const { reviewCall, MIN_TURNS_FOR_REVIEW } = require('./call-review');

function createCallLearning({ dir, reviewLLMFactory, fs, seedPath, prepareProfile = (t) => t, now = Date.now, log = () => {} }) {
  const io = { ...(fs ? { fs } : {}), ...(seedPath ? { seedPath } : {}) };
  let cachedBlock = null;
  let reviewed = { key: null, count: 0 };
  let inFlight = null;

  function block() {
    if (cachedBlock === null) cachedBlock = memory.buildMemoryBlock(prepareProfile(memory.loadProfile(dir, io)), memory.loadLearned(dir, io), lineStats.statsBlock(lineStats.loadStats(dir, io)));
    return cachedBlock;
  }

  // Turns of this call not reviewed yet. A call is keyed by its first turn.
  function unreviewed(turns) {
    const key = turns.length ? String(turns[0].ts || turns[0].text) : null;
    const from = key === reviewed.key ? reviewed.count : 0;
    return { key, from, fresh: turns.slice(from) };
  }

  async function review(turns) {
    const { key, fresh } = unreviewed(turns);
    if (fresh.length < MIN_TURNS_FOR_REVIEW) return { outcome: 'skipped', saved: 0 };
    reviewed = { key, count: turns.length };
    const result = await reviewCall(fresh, reviewLLMFactory(), log);
    if (!result.lessons.length) return { outcome: result.outcome, saved: 0 };
    const merged = memory.mergeLessons(memory.loadLearned(dir, io), result.lessons, now());
    memory.saveLearned(dir, merged, io);
    cachedBlock = null; // next call prompt picks the lessons up
    log(`call review: ${result.outcome}, ${result.lessons.length} lesson(s) saved`);
    return { outcome: result.outcome, saved: result.lessons.length };
  }

  return {
    block,
    /** Background; callers need not await. Never rejects. */
    learnFrom(turns) {
      if (inFlight) return inFlight;
      const snapshot = Array.isArray(turns) ? turns.slice() : [];
      inFlight = review(snapshot)
        .catch((e) => { log('call review error: ' + (e && e.message)); return { outcome: 'failed', saved: 0 }; })
        .finally(() => { inFlight = null; });
      return inFlight;
    },
    reload() { cachedBlock = null; }
  };
}

module.exports = { createCallLearning };

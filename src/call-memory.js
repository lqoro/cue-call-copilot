// call-memory.js — Cue's long-term memory for sales calls.
//   • profile: the call profile's brief (offer, flow, objections), plain text the
//     user can edit. Seeded from the imported profile pack, or memory/example-profile.md, on first run.
//   • learned: short lessons distilled after each call (what worked, what
//     flopped), kept in learned.jsonl next to the profile.
// Both are loaded into every live call prompt. Everything stays on this Mac.
// Pure module: fs and clock are injectable so it is unit-testable.

const path = require('path');
const realFs = require('fs');

const PROFILE_FILE = 'call-profile.md';
const LEARNED_FILE = 'learned.jsonl';
const SEED_PROFILE = path.join(__dirname, '..', 'memory', 'example-profile.md');
// Caps keep the prompt small: every extra token is prefill time on each reply.
const MAX_PROFILE_CHARS = 16400; // the whole brief must fit (a cut brief lost its NEVER list)
const MAX_LEARNED_IN_PROMPT = 12;
const MAX_LEARNED_ON_DISK = 300;
const MAX_LESSON_CHARS = 220;
const KINDS = ['worked', 'avoid', 'objection'];

function normalizeText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_LESSON_CHARS);
}

function lessonKey(entry) {
  return entry.kind + '|' + entry.text.toLowerCase().replace(/[^a-z0-9 ]/g, '');
}

/** Reads the profile, seeding it from the repo copy the first time. */
function loadProfile(dir, { fs = realFs, seedPath = SEED_PROFILE } = {}) {
  const file = path.join(dir, PROFILE_FILE);
  try {
    const sha = (t) => require('crypto').createHash('sha256').update(t).digest('hex');
    const shaFile = file + '.seedsha';
    if (!fs.existsSync(file)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(seedPath, file);
      fs.writeFileSync(shaFile, sha(fs.readFileSync(seedPath, 'utf8')));
    } else {
      // A newer brief in the repo reaches the saved copy, unless the saved copy was changed
      // by hand or by a paste (then its hash no longer matches the seed it came from).
      const seed = fs.readFileSync(seedPath, 'utf8'), saved = fs.readFileSync(file, 'utf8');
      const was = fs.existsSync(shaFile) ? fs.readFileSync(shaFile, 'utf8').trim() : null;
      if (sha(seed) !== sha(saved) && was !== null && sha(saved) === was) { // only a copy still identical to the seed it came from
        fs.copyFileSync(file, file.replace(/\.md$/, '') + '.backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '.md');
        fs.copyFileSync(seedPath, file);
        fs.writeFileSync(shaFile, sha(seed));
      }
    }
    return fs.readFileSync(file, 'utf8').slice(0, MAX_PROFILE_CHARS).trim();
  } catch (error) {
    console.log('[call-memory] profile unavailable:', error && error.message);
    return '';
  }
}

/** Reads learned lessons; a corrupt line is skipped, never fatal. */
function loadLearned(dir, { fs = realFs } = {}) {
  const file = path.join(dir, LEARNED_FILE);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').reduce((acc, line) => {
    if (!line.trim()) return acc;
    try {
      const e = JSON.parse(line);
      if (KINDS.includes(e.kind) && e.text) acc.push({ kind: e.kind, text: normalizeText(e.text), count: e.count || 1, ts: e.ts || 0 });
    } catch { /* skip corrupt line */ }
    return acc;
  }, []);
}

/**
 * Merges new lessons into the existing list without mutating either. A repeat
 * lesson bumps its count and timestamp instead of being added twice; the list
 * is capped, dropping the oldest single-use lessons first.
 */
function mergeLessons(existing, fresh, now = Date.now()) {
  const byKey = new Map(existing.map((e) => [lessonKey(e), { ...e }]));
  for (const raw of fresh) {
    const text = normalizeText(raw && raw.text);
    if (!text || !KINDS.includes(raw.kind)) continue;
    const entry = { kind: raw.kind, text };
    const key = lessonKey(entry);
    const prev = byKey.get(key);
    byKey.set(key, prev ? { ...prev, count: prev.count + 1, ts: now } : { ...entry, count: 1, ts: now });
  }
  const all = [...byKey.values()];
  if (all.length <= MAX_LEARNED_ON_DISK) return all;
  const ranked = [...all].sort((a, b) => (b.count - a.count) || (b.ts - a.ts));
  return ranked.slice(0, MAX_LEARNED_ON_DISK);
}

function saveLearned(dir, entries, { fs = realFs } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, LEARNED_FILE);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.renameSync(tmp, file);
}

/** Picks the lessons worth prompt space: most repeated, then most recent. */
function topLessons(entries, limit = MAX_LEARNED_IN_PROMPT) {
  return [...entries].sort((a, b) => (b.count - a.count) || (b.ts - a.ts)).slice(0, limit);
}

const KIND_LABEL = { worked: 'Worked', avoid: 'Avoid', objection: 'Heard objection' };

/** The block that goes into the live call system prompt. */
const dayOf = (ts) => (Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : '');

/** One lesson as a short dated line: "Worked (x3, last 2026-11-30): ...". */
function lessonLine(e) {
  const meta = [e.count > 1 ? `x${e.count}` : '', dayOf(e.ts) ? `last ${dayOf(e.ts)}` : ''].filter(Boolean).join(', ');
  return `${KIND_LABEL[e.kind]}${meta ? ` (${meta})` : ''}: ${e.text}`;
}

/** The block that goes into the live call system prompt. `extra`: e.g. line-stats.statsBlock(). */
function buildMemoryBlock(profile, learned, extra = '') {
  const parts = [];
  if (profile) parts.push(profile);
  if (extra) parts.push(extra);
  const top = topLessons(learned || []);
  if (top.length) {
    parts.push('LEARNED FROM MY PAST CALLS (use what worked, avoid what did not):\n' +
      top.map((e) => `- ${lessonLine(e)}`).join('\n'));
  }
  return parts.join('\n\n');
}

module.exports = {
  PROFILE_FILE, LEARNED_FILE, SEED_PROFILE, MAX_LEARNED_IN_PROMPT, MAX_LEARNED_ON_DISK,
  loadProfile, loadLearned, mergeLessons, saveLearned, topLessons, buildMemoryBlock, lessonLine
};

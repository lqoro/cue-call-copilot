// call-review.js — after a sales call ends, distill what worked into short
// lessons for call-memory. Runs on the local model only (call text never leaves
// the Mac), in the background, and only for calls long enough to learn from.

const { formatCallTranscript } = require('./call-mode');

const MIN_TURNS_FOR_REVIEW = 4;
const REVIEW_TURN_WINDOW = 80;
const REVIEW_MAX_TOKENS = 500;
const MAX_ITEMS_PER_KIND = 3;

const REVIEW_SYSTEM =
  'You review a finished cold call made by a new website seller ("Me") to a local business owner ("Customer"). ' +
  'Find lessons that will help on the next call. Only use what is in the transcript; never invent anything. ' +
  'Reply with JSON only, no prose, in exactly this shape:\n' +
  '{"outcome":"booked|callback|email|no|unclear","worked":["..."],"avoid":["..."],"objections":["..."]}\n' +
  'worked: up to 3 of my exact lines (quote them) that moved the customer forward, each followed by " (when: <situation>)". ' +
  'avoid: up to 3 of my lines that got pushback or lost the customer, each with " (better: <short better line>)". ' +
  'objections: up to 3 objections the customer raised, in their words. Use [] when there is nothing. ' +
  'Never include names, emails, phone numbers or addresses.';

// Lessons must not keep personal data from the call, and a "worked"/"avoid"
// line must really be one of my lines (small models mislabel customer lines).
const PERSONAL_DATA_RE = /[\w.+-]+@[\w-]+\.\w+|\b(at|@)\s*\w+\s*(dot|\.)\s*(com|net|org)\b|\+?\d[\d\s().-]{6,}\d/i;
const words = (t) => String(t).toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
const PROBE_WORDS = 5;

function isMyLine(lesson, turns) {
  const quoted = String(lesson).split(/\s\((when|better):/i)[0];
  const probe = words(quoted).slice(0, PROBE_WORDS).join(' ');
  if (!probe) return false;
  return turns.some((t) => t.channel !== 'them' && words(t.text).join(' ').includes(probe));
}

function buildReviewPrompt(turns) {
  return 'Transcript:\n' + formatCallTranscript(turns, REVIEW_TURN_WINDOW) + '\n\nJSON:';
}

function extractJson(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

function strings(list) {
  return Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x.trim()).slice(0, MAX_ITEMS_PER_KIND) : [];
}

/**
 * Model reply -> { outcome, lessons[] } ready for call-memory.mergeLessons.
 * With `turns`, worked/avoid lessons that are not my own lines are dropped.
 */
function parseReview(text, turns) {
  const data = extractJson(text);
  if (!data) return { outcome: 'unclear', lessons: [] };
  const outcome = typeof data.outcome === 'string' ? data.outcome : 'unclear';
  const tag = outcome === 'booked' ? ' [call booked]' : '';
  const mine = (t) => !turns || isMyLine(t, turns);
  const lessons = [
    ...strings(data.worked).filter(mine).map((t) => ({ kind: 'worked', text: t + tag })),
    ...strings(data.avoid).filter(mine).map((t) => ({ kind: 'avoid', text: t })),
    ...strings(data.objections).map((t) => ({ kind: 'objection', text: t }))
  ].filter((l) => !PERSONAL_DATA_RE.test(l.text));
  return { outcome, lessons };
}

/**
 * Reviews one call and returns its lessons. `llm` must be a local provider;
 * the caller decides that. Never throws: a failed review just learns nothing.
 */
async function reviewCall(turns, llm, log = () => {}) {
  if (!Array.isArray(turns) || turns.length < MIN_TURNS_FOR_REVIEW) return { outcome: 'skipped', lessons: [] };
  if (!llm || !llm.ready) return { outcome: 'skipped', lessons: [] };
  try {
    const text = await llm.stream({
      system: REVIEW_SYSTEM,
      turns: [{ role: 'user', text: buildReviewPrompt(turns) }],
      maxTokens: REVIEW_MAX_TOKENS,
      onToken: () => {}
    });
    return parseReview(text, turns);
  } catch (error) {
    log('call review failed: ' + (error && error.message));
    return { outcome: 'failed', lessons: [] };
  }
}

module.exports = { MIN_TURNS_FOR_REVIEW, REVIEW_SYSTEM, buildReviewPrompt, parseReview, reviewCall };

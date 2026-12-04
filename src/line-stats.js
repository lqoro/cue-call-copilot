// line-stats.js — how my ready lines do on real calls. The course lines in the
// call profile are never changed; each one just collects "worked" / "lost"
// counts with dates, kept in cue-memory/line-stats.json. Lines I said that are
// not in the profile become dated lessons in learned.jsonl (call-memory.js).

const realFs = require('fs');
const path = require('path');

const STATS_FILE = 'line-stats.json';
const MIN_WORDS = 6;
const PROBE = 5;
const MAX_IN_PROMPT = 8;

const plainWords = (t) => String(t).toLowerCase().replace(/[^a-z0-9$' ]+/g, ' ').split(/\s+/).filter(Boolean);

/** Every quoted ready line in the profile (6+ words), plus extra lines (the instant lines). */
function readyLines(profileText, extra = []) {
  const quoted = [...String(profileText || '').matchAll(/"([^"]{20,400})"/g)].map((m) => m[1].trim());
  const all = [...quoted, ...extra].filter((l) => plainWords(l).length >= MIN_WORDS);
  return [...new Set(all)];
}

/** The ready line a spoken line comes from (its first 5 words match), or null. */
function matchReadyLine(line, ready) {
  const said = plainWords(line).join(' ');
  const probeOf = (l) => plainWords(l).slice(0, PROBE).join(' ');
  const saidProbe = plainWords(line).slice(0, PROBE).join(' ');
  return ready.find((r) => said.includes(probeOf(r)) || (saidProbe && plainWords(r).join(' ').includes(saidProbe))) || null;
}

function loadStats(dir, { fs = realFs } = {}) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, STATS_FILE), 'utf8')) || {}; } catch { return {}; }
}

function saveStats(dir, stats, { fs = realFs } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, STATS_FILE);
  fs.writeFileSync(file + '.tmp', JSON.stringify(stats, null, 2));
  fs.renameSync(file + '.tmp', file);
}

/**
 * Adds one call's worked/lost lines. Returns { stats, unmatched } (new object,
 * input untouched); unmatched lines are my own words, for learned.jsonl.
 */
function addCall(stats, { worked = [], lost = [] }, ready, date) {
  const next = { ...stats };
  const unmatched = { worked: [], lost: [] };
  const bump = (line, key) => {
    const r = matchReadyLine(line, ready);
    if (!r) { unmatched[key].push(line); return; }
    const prev = next[r] || { worked: 0, lost: 0, first: date, last: date };
    next[r] = { ...prev, [key]: prev[key] + 1, last: date };
  };
  worked.forEach((l) => bump(l, 'worked'));
  lost.forEach((l) => bump(l, 'lost'));
  return { stats: next, unmatched };
}

/** Prompt block: the ready lines with a track record, best first. */
function statsBlock(stats, limit = MAX_IN_PROMPT) {
  const rows = Object.entries(stats || {}).filter(([, s]) => s.worked + s.lost > 0)
    .sort((a, b) => (b[1].worked - b[1].lost) - (a[1].worked - a[1].lost) || (b[1].worked + b[1].lost) - (a[1].worked + a[1].lost))
    .slice(0, limit);
  if (!rows.length) return '';
  return 'HOW MY READY LINES DID ON REAL CALLS (prefer the ones that worked):\n' +
    rows.map(([line, s]) => `- worked ${s.worked}, lost ${s.lost} (last ${s.last}): "${line}"`).join('\n');
}

module.exports = { STATS_FILE, readyLines, matchReadyLine, loadStats, saveStats, addCall, statsBlock };

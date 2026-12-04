// profile-transfer.js — copy Cue's call profile out as one block of plain text,
// and paste such a block back in, so it can be handed to someone else.
// The block holds the brief (call-profile.md), the learned lessons and the line
// counts. It never holds call notes, transcripts or the call list.

const realFs = require('fs');
const path = require('path');
const memory = require('./call-memory');
const lineStats = require('./line-stats');

const BEGIN = '=== CUE CALL PROFILE v1 ===';
const END = '=== END CUE CALL PROFILE ===';
const SECTION = { profile: '--- BRIEF ---', learned: '--- LEARNED LESSONS (one JSON per line) ---', stats: '--- LINE COUNTS (JSON) ---' };

/** The whole profile as one copy-paste block. */
function buildExport(dir, { fs = realFs, now = Date.now, seedPath, profileId = 'example' } = {}) {
  const io = { fs, ...(seedPath ? { seedPath } : {}) };
  const profile = memory.loadProfile(dir, io);
  const learned = memory.loadLearned(dir, io);
  const stats = lineStats.loadStats(dir, io);
  return [
    BEGIN,
    `Profile: ${profileId}`,
    `Exported ${new Date(now()).toISOString().slice(0, 10)}. In Cue, pick the same call profile in Settings > Style, then press Paste profile.`,
    SECTION.profile, profile.trim(),
    SECTION.learned, ...learned.map((e) => JSON.stringify(e)),
    SECTION.stats, JSON.stringify(stats),
    END
  ].join('\n') + '\n';
}

/** Pasted text -> { profile, learned, stats }, or throws with a plain reason. */
function parseExport(text) {
  const s = String(text || '').replace(/\r\n/g, '\n');
  const a = s.indexOf(BEGIN), b = s.indexOf(END);
  if (a < 0 || b < a) throw new Error('That is not a Cue profile. Copy the whole block, from the first === line to the last.');
  const body = s.slice(a + BEGIN.length, b);
  const ip = body.indexOf(SECTION.profile), il = body.indexOf(SECTION.learned), is = body.indexOf(SECTION.stats);
  if (ip < 0 || il < ip || is < il) throw new Error('The profile block is incomplete. Copy it again in full.');
  const profile = body.slice(ip + SECTION.profile.length, il).trim();
  if (profile.length < 50) throw new Error('The profile block has no brief in it.');
  const learned = body.slice(il + SECTION.learned.length, is).split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((e) => e && typeof e.text === 'string' && typeof e.kind === 'string');
  let stats = {};
  try { stats = JSON.parse(body.slice(is + SECTION.stats.length).trim() || '{}') || {}; } catch { stats = {}; }
  const pm = /^Profile:\s*(\S+)/m.exec(body.slice(0, ip));
  return { profileId: pm ? pm[1] : 'example', profile, learned, stats };
}

/**
 * Applies a pasted profile: the brief replaces the current one (the old one is
 * kept as a dated backup), lessons and line counts are merged in.
 */
function importProfile(dir, text, { fs = realFs, now = Date.now, profileId = 'example' } = {}) {
  const data = parseExport(text);
  if (data.profileId !== profileId) throw new Error(`This is a "${data.profileId}" profile, but Cue is set to "${profileId}". Pick that call profile first, then paste again.`);
  const io = { fs };
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, memory.PROFILE_FILE);
  let backup = null;
  if (fs.existsSync(file)) {
    backup = path.join(dir, `call-profile.backup-${new Date(now()).toISOString().replace(/[:.]/g, '-')}.md`);
    fs.copyFileSync(file, backup);
  }
  fs.writeFileSync(file + '.tmp', data.profile + '\n');
  fs.renameSync(file + '.tmp', file);

  // Lessons: same lesson adds up its count, new ones are added.
  const byKey = new Map(memory.loadLearned(dir, io).map((e) => [e.kind + '|' + String(e.text).toLowerCase(), { ...e }]));
  for (const e of data.learned) {
    const k = e.kind + '|' + String(e.text).toLowerCase();
    const prev = byKey.get(k);
    byKey.set(k, prev ? { ...prev, count: (prev.count || 1) + (e.count || 1), ts: Math.max(prev.ts || 0, e.ts || 0) } : { ...e });
  }
  memory.saveLearned(dir, [...byKey.values()], io);

  // Line counts: added together per line.
  const stats = { ...lineStats.loadStats(dir, io) };
  for (const [line, s] of Object.entries(data.stats)) {
    if (!s || typeof s !== 'object') continue;
    const p = stats[line];
    stats[line] = p
      ? { worked: p.worked + (s.worked || 0), lost: p.lost + (s.lost || 0), first: [p.first, s.first].filter(Boolean).sort()[0], last: [p.last, s.last].filter(Boolean).sort().pop() }
      : { worked: s.worked || 0, lost: s.lost || 0, first: s.first || '', last: s.last || '' };
  }
  lineStats.saveStats(dir, stats, io);
  return { backup, lessons: data.learned.length, lines: Object.keys(data.stats).length };
}

module.exports = { BEGIN, END, buildExport, parseExport, importProfile };

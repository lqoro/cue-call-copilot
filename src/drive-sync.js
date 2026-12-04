// drive-sync.js — file-only exchange through a local folder that Google Drive for desktop keeps in sync.
// Cue has no Google login and no Google API: it writes and reads plain files.
//
//   <root>\notes-in\     Cue writes one note per call: <call_id>.json (the record) and <call_id>.md (readable),
//                        plus <date>-summary.md at the end of a listening session.
//   <root>\profile-out\  someone else drops an updated call brief (call-profile.md, or the profile pack's driveProfileFile) here; Cue reads it when listening starts,
//                        but only if it is newer than Cue's own copy AND passes the safety checks below.
//   <root>\status\       Cue writes profile-pickup.json: what it did with the last profile it found, and why.
//
// What goes into notes-in: notes only. No audio, no transcript. Numbers (phone, long digit runs, e-mail) are removed.
// What a profile can NOT do by itself: change a price, change the never-list, add a link, add contact details,
// or drop a ready line that the instant-line code says word for word.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const notes = require('./call-notes');
const { scrubRecord } = require('./note-scrub');

const SCHEMA = 'cue-call-note/1';
const PROFILE_FILE = 'call-profile.md';

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const two = (n) => String(n).padStart(2, '0');

/** "20261202-143005-1a2b3c4d": the call's start (Central time) and a short hash of start + business. */
function callId(startTs, business = '') {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(startTs));
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}${g('month')}${g('day')}-${g('hour')}${g('minute')}${g('second')}-${sha(`${startTs}|${business}`).slice(0, 8)}`;
}

/** Every place Google Drive for desktop can put the shared folder on Windows (and a Mac), most likely first. */
function driveCandidates({ leaf, home, platform, readdir }) {
  const P = platform === 'win32' ? path.win32 : path;
  const parents = platform === 'win32'
    ? [P.join(home, 'Google Drive'), P.join(home, 'Google Drive', 'My Drive'), P.join(home, 'My Drive'),
      ...'GHIJKLMNOPQRSTUVWXYZDEF'.split('').flatMap((l) => [`${l}:\\My Drive`, `${l}:\\Shared drives`, `${l}:\\`])]
    : [P.join(home, 'My Drive'), P.join(home, 'Google Drive')];
  const out = [];
  for (const parent of parents) {
    out.push(P.join(parent, leaf));
    // A shortcut Drive made for a shared folder can carry a suffix ("Cue Sync - Shortcut"): take a folder that starts with the name.
    try { for (const name of readdir(parent)) if (name !== leaf && name.toLowerCase().startsWith(leaf.toLowerCase())) out.push(P.join(parent, name)); } catch (_) { /* not there */ }
  }
  return out;
}

/** The folder root: the person's setting, else the build's default, else the first Drive location that exists. */
function resolveRoot({ sync, settings = {}, home = os.homedir(), exists = fs.existsSync, platform = process.platform, readdir = fs.readdirSync } = {}) {
  if (!sync) return null;
  const P = platform === 'win32' ? path.win32 : path;
  const expand = (p) => String(p).replace(/%USERPROFILE%/gi, home).replace(/^~(?=[\\/])/, home).replace(/[\\/]+/g, P.sep);
  const chosen = settings.syncRoot && String(settings.syncRoot).trim();
  if (chosen) return P.resolve(expand(chosen));
  const main = P.resolve(expand(sync.root));
  if (exists(main)) return main;
  return driveCandidates({ leaf: P.basename(main), home, platform, readdir }).find((c) => exists(c)) || main;
}

/** Creates notes-in, profile-out and status when missing. */
function ensureFolders(root) { for (const d of ['notes-in', 'profile-out', 'status', 'call-list']) fs.mkdirSync(path.join(root, d), { recursive: true }); }

/** The files of one call note. Pure: scrubbed record + readable markdown. */
function buildExport(note, { startTs, endTs, lines = 0, model = '', list = null }, { callerId = 'owner', version = '' } = {}) {
  const id = callId(startTs, note.business);
  const date = id.slice(0, 4) + '-' + id.slice(4, 6) + '-' + id.slice(6, 8);
  const clean = scrubRecord(note);
  // Only the free text is scrubbed: the ids, times and fixed words (outcome, reached...) are not personal.
  const base = notes.toProspectRecord(note, { startTs, date, list });
  const TEXT = ['business', 'owner_name', 'next_step', 'next_follow_up_when', 'notes', 'objections', 'followup_text_draft', 'worked', 'lost', 'objection_answers'];
  const record = {
    schema: SCHEMA, caller: callerId, cue_version: version, call_id: id,
    ...Object.fromEntries(Object.entries(base).map(([k, v]) => [k, TEXT.includes(k) ? scrubRecord(v) : v])),
    ended_at: endTs ? new Date(endTs).toISOString() : '', duration_s: endTs && startTs ? Math.round((endTs - startTs) / 1000) : 0,
    lines, notes_by: model
  };
  const md = [`<!-- ${SCHEMA} · caller ${callerId} · Cue ${version} · call ${id} -->`, notes.renderNoteMd(clean, { startTs, endTs, lines, model })].join('\n');
  return { id, record, md };
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** Writes one call's files into notes-in. Returns the call id. */
function exportNote(root, note, meta, who) {
  const { id, record, md } = buildExport(note, meta, who);
  const dir = path.join(root, 'notes-in');
  write(path.join(dir, `${id}.json`), JSON.stringify(record, null, 2) + '\n');
  write(path.join(dir, `${id}.md`), md + '\n');
  return id;
}

/** Copies a session-summary file into notes-in, numbers taken out. */
function exportSummary(root, file) {
  const text = fs.readFileSync(file, 'utf8');
  const { scrubText } = require('./note-scrub');
  write(path.join(root, 'notes-in', path.basename(file)), scrubText(text));
}

// ---- profile pickup -----------------------------------------------------------------------------

const money = (t) => [...new Set((String(t).match(/\$\s?\d[\d,]*(?:\.\d+)?/g) || []).map((m) => m.replace(/\s/g, '')))].sort();
const urls = (t) => [...new Set((String(t).match(/https?:\/\/[^\s"')]+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io)\b/gi) || []).map((u) => u.toLowerCase()))].sort();
// The never-list: the paragraph that starts with "NEVER" (the last block of the brief).
const neverBlock = (t) => { const m = String(t).match(/^NEVER\s*\n([\s\S]*?)(?:\n\s*\n|$)/m); return m ? m[1].trim() : null; };
const firstLine = (t) => String(t).split('\n', 1)[0].trim();

/**
 * Is `candidate` an acceptable replacement for `current`? Returns {ok, reason}.
 * Never lets a profile change a price, the never-list, a link, or add personal numbers.
 */
function profileSafety(current, candidate, { requiredLines = [], maxChars = 15200 } = {}) {
  if (typeof candidate !== 'string' || !candidate.trim()) return { ok: false, reason: 'the file is empty' };
  if (candidate.length > maxChars) return { ok: false, reason: `it is ${candidate.length} characters; the limit is ${maxChars}` };
  if (candidate.length < current.length * 0.4) return { ok: false, reason: 'it is much shorter than the current brief' };
  if (firstLine(candidate) !== firstLine(current)) return { ok: false, reason: 'its first line differs from the current brief' };
  const a = money(current), b = money(candidate);
  if (a.join('|') !== b.join('|')) return { ok: false, reason: `the prices differ (now: ${a.join(' ')}; file: ${b.join(' ')}): only the owner changes prices` };
  const nv = neverBlock(current);
  if (nv && !String(candidate).includes(nv)) return { ok: false, reason: 'the never-list was changed' };
  const u = urls(current), v = urls(candidate);
  if (v.some((x) => !u.includes(x))) return { ok: false, reason: 'it adds a link or web address' };
  if (/\b\d{3}[-. )]+\d{3}[-. ]\d{4}\b|[\w.+-]+@[\w-]+\.\w+|\b\d{9,}\b/.test(candidate)) return { ok: false, reason: 'it contains a phone number, e-mail address or long number' };
  const missing = requiredLines.filter((l) => !candidate.includes(l));
  if (missing.length) return { ok: false, reason: `it dropped or changed a ready line: "${missing[0].slice(0, 60)}"` };
  if (/\{\{NAME\}\}/.test(current) && !/\{\{NAME\}\}/.test(candidate)) return { ok: false, reason: 'it lost the {{NAME}} slot' };
  return { ok: true, reason: '' };
}

/**
 * At listening start: if <root>\profile-out\<brief file> is newer than Cue's own copy and safe, it replaces
 * the copy (the old one is kept as a backup). Always writes <root>\status\profile-pickup.json when it found a file.
 */
function pickupProfile({ root, memDir, requiredLines = [], maxChars, now = Date.now, file = PROFILE_FILE }) {
  const out = path.join(root, 'profile-out', file);
  const own = path.join(memDir, PROFILE_FILE);
  let st; try { st = fs.statSync(out); } catch (_) { return { applied: false, reason: 'no profile-out file' }; }
  let ownStat = null; try { ownStat = fs.statSync(own); } catch (_) { /* no copy yet: the seed is written on first read */ }
  const candidate = fs.readFileSync(out, 'utf8');
  const result = (applied, reason) => {
    try {
      write(path.join(root, 'status', 'profile-pickup.json'), JSON.stringify({ at: new Date(now()).toISOString(), file_modified: st.mtime.toISOString(), sha256: sha(candidate), applied, reason }, null, 2) + '\n');
    } catch (_) { /* a status file is a courtesy */ }
    return { applied, reason };
  };
  if (!ownStat) return { applied: false, reason: 'no own copy yet' };
  if (st.mtimeMs <= ownStat.mtimeMs) return { applied: false, reason: 'not newer than the current brief' };
  const current = fs.readFileSync(own, 'utf8');
  if (sha(candidate.trim()) === sha(current.trim())) return result(false, 'same as the current brief');
  const safe = profileSafety(current, candidate, { requiredLines, ...(maxChars ? { maxChars } : {}) });
  if (!safe.ok) return result(false, 'rejected: ' + safe.reason);
  fs.copyFileSync(own, path.join(memDir, 'call-profile.backup-' + new Date(now()).toISOString().replace(/[:.]/g, '-') + '.md'));
  fs.writeFileSync(own, candidate);
  return result(true, 'applied');
}

module.exports = { SCHEMA, callId, resolveRoot, ensureFolders, buildExport, exportNote, exportSummary, profileSafety, pickupProfile };

// profile-pack.js — a call profile that is NOT part of the app. The app ships blank; a profile pack is one
// JSON file (*.cueprofile.json) that the user imports, like a theme. It carries the brief (what to say and
// never say), the instant lines, and a few rules for the call list. It is stored in the user's own app-data
// folder, never in the install folder, and never uploaded anywhere by Cue.
//
// Pack format "cue-profile-pack/1":
//   id                lowercase letters, digits, dashes (names the memory and notes folders)
//   label             shown in Settings > Style
//   brief             the call brief, plain text or markdown (50 to 16000 characters)
//   about, goal, followup   how the post-call notes describe me, the outcomes, and the follow-up text (all optional)
//   lines             { name: "text" } instant lines; {{NAME}} = the caller's first name, [time A] / [time B] = open times
//   followupLines     lines that replace `lines` when the call list says it is a follow-up call (optional)
//   fastpath          optional switches for the instant lines (all values are regex source strings):
//                       businessWords       words that are a business, not a person ("this is Acme Roofing")
//                       priceFloorOffered   what I said when I offered my lowest price
//                       priceQuoted         what I said when I quoted the full price
//                       priceHeld           what I said when I held the price once
//                       jobValueAsk         what I said to ask what a typical job is worth
//                       jobValueMin         number: the smallest job value that gets the "jobValue" line
//                       jobWordFrom         regex with one group, applied to the call-list text, giving the trade's job word
//   callList          { genericWords: ["..."] (words in your list's names that say nothing about which business it is), heard: [ { from: regex, to: text } ] (words the speech engine mishears in business names), rules: [ { when: regex, note: "text for the model", jobWord?: "...", on?: "trade" } ], text: { ... } }
//                     rules: the first matching rule wins; `when` is tested on "trade business name" (or on the trade alone
//                     with on:"trade"); {jobWord} in note is replaced. text: wording templates for the chosen row (keys: booked,
//                     followUp, first, problem, review, preview, replied, openerFollowUp, openerFirst; {business} {on} {problem}
//                     {review} {video} {reply} fill in).
//   driveProfileFile  file name read from the shared folder's profile-out\ (default call-profile.md)
//   build             optional overrides: settings, callerId, sync, callDeadlineMs, schedule
//
// A pack is data: Cue never runs code from it. Patterns are length-capped and must compile.

const fs = require('fs');
const os = require('os');
const path = require('path');

const FORMAT = 'cue-profile-pack/1';
const PACK_FILE = 'pack.json';
const BRIEF_FILE = 'brief.md';
const MAX_BYTES = 300 * 1024;
const MAX_BRIEF = 16000;
const BUILD_KEYS = ['settings', 'callerId', 'sync', 'callDeadlineMs', 'schedule'];
const TEXT_KEYS = ['booked', 'followUp', 'first', 'problem', 'review', 'preview', 'replied', 'openerFollowUp', 'openerFirst'];
const FASTPATH_RE = ['businessWords', 'priceFloorOffered', 'priceQuoted', 'priceHeld', 'jobValueAsk', 'jobWordFrom'];

/** The app-data folder this build uses (same rule as main.js: CUE_USER_DATA, else <appData>/<userDataName>). */
function userDataDir(userDataName = 'Cue', env = process.env, platform = process.platform) {
  if (env.CUE_USER_DATA) return env.CUE_USER_DATA;
  const base = platform === 'win32' ? (env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
    : platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
      : (env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));
  return path.join(base, userDataName);
}
const packDir = (dataDir) => path.join(dataDir, 'profile-pack');

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const str = (x) => typeof x === 'string';
function regexOk(src) { if (!str(src) || !src || src.length > 400) return false; try { new RegExp(src, 'i'); return true; } catch { return false; } }
function stringMap(m, what, errs) {
  if (m === undefined) return {};
  if (!isObj(m)) { errs.push(`${what} must be an object of text lines`); return {}; }
  const out = {};
  for (const [k, v] of Object.entries(m)) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,30}$/.test(k) || !str(v) || !v.trim() || v.length > 700) errs.push(`${what}.${k} must be a short line of text`);
    else out[k] = v;
  }
  return out;
}

/** Checks a parsed pack. Returns { ok, errors, pack } where pack is the cleaned copy. */
function validate(raw) {
  const errs = [];
  if (!isObj(raw)) return { ok: false, errors: ['The file is not a Cue profile pack.'], pack: null };
  if (raw.format !== FORMAT) errs.push(`This is not a Cue profile pack (format must be "${FORMAT}").`);
  if (!str(raw.id) || !/^[a-z0-9][a-z0-9-]{1,29}$/.test(raw.id)) errs.push('id must be 2 to 30 lowercase letters, digits or dashes.');
  if (!str(raw.label) || !raw.label.trim() || raw.label.length > 60) errs.push('label must be 1 to 60 characters.');
  if (!str(raw.brief) || raw.brief.trim().length < 50 || raw.brief.length > MAX_BRIEF) errs.push(`brief must be 50 to ${MAX_BRIEF} characters.`);
  for (const k of ['about', 'goal', 'followup']) if (raw[k] !== undefined && (!str(raw[k]) || raw[k].length > 800)) errs.push(`${k} must be text up to 800 characters.`);
  const lines = stringMap(raw.lines, 'lines', errs);
  const followupLines = stringMap(raw.followupLines, 'followupLines', errs);
  const fp = {};
  if (raw.fastpath !== undefined) {
    if (!isObj(raw.fastpath)) errs.push('fastpath must be an object.');
    else {
      for (const k of FASTPATH_RE) if (raw.fastpath[k] !== undefined) { if (regexOk(raw.fastpath[k])) fp[k] = raw.fastpath[k]; else errs.push(`fastpath.${k} is not a valid pattern.`); }
      if (raw.fastpath.jobValueMin !== undefined) { if (Number.isFinite(raw.fastpath.jobValueMin) && raw.fastpath.jobValueMin >= 0) fp.jobValueMin = raw.fastpath.jobValueMin; else errs.push('fastpath.jobValueMin must be a number.'); }
    }
  }
  const rules = [];
  const text = {};
  const heard = [];
  let genericWords = [];
  if (raw.callList !== undefined) {
    if (!isObj(raw.callList) || (raw.callList.rules !== undefined && (!Array.isArray(raw.callList.rules) || raw.callList.rules.length > 60))) errs.push('callList.rules must be a list of up to 60 rules.');
    else {
      for (const [i, r] of (raw.callList.rules || []).entries()) {
        if (!isObj(r) || !regexOk(r.when) || !str(r.note) || !r.note.trim() || r.note.length > 600 || (r.jobWord !== undefined && (!str(r.jobWord) || r.jobWord.length > 80)) || (r.on !== undefined && r.on !== 'trade')) errs.push(`callList.rules[${i}] needs a valid "when" pattern and a "note" up to 600 characters.`);
        else rules.push({ when: r.when, note: r.note, ...(r.jobWord ? { jobWord: r.jobWord } : {}), ...(r.on ? { on: r.on } : {}) });
      }
      if (raw.callList.genericWords !== undefined) { if (Array.isArray(raw.callList.genericWords) && raw.callList.genericWords.length <= 200 && raw.callList.genericWords.every((w) => str(w) && /^[a-z0-9]{1,30}$/.test(w))) genericWords = raw.callList.genericWords; else errs.push('callList.genericWords must be a list of up to 200 lowercase words.'); }
      for (const [i, h] of (raw.callList.heard || []).entries()) { if (!isObj(h) || !regexOk(h.from) || !str(h.to) || h.to.length > 60 || i >= 60) errs.push(`callList.heard[${i}] needs a valid "from" pattern and a short "to" text.`); else heard.push({ from: h.from, to: h.to }); }
      if (raw.callList.text !== undefined) {
        if (!isObj(raw.callList.text)) errs.push('callList.text must be an object.');
        else for (const [k, v] of Object.entries(raw.callList.text)) { if (!TEXT_KEYS.includes(k) || !str(v) || !v.trim() || v.length > 600) errs.push(`callList.text.${k} must be a known key with text up to 600 characters.`); else text[k] = v; }
      }
    }
  }
  if (raw.driveProfileFile !== undefined && (!str(raw.driveProfileFile) || !/^[A-Za-z0-9._-]{1,60}\.md$/.test(raw.driveProfileFile))) errs.push('driveProfileFile must be a plain file name ending in .md.');
  let build = {};
  if (raw.build !== undefined) {
    if (!isObj(raw.build)) errs.push('build must be an object.');
    else { build = Object.fromEntries(Object.entries(raw.build).filter(([k]) => BUILD_KEYS.includes(k))); const bad = Object.keys(raw.build).filter((k) => !BUILD_KEYS.includes(k)); if (bad.length) errs.push(`build may only set: ${BUILD_KEYS.join(', ')} (not ${bad.join(', ')}).`); }
  }
  if (errs.length) return { ok: false, errors: errs, pack: null };
  const pack = {
    format: FORMAT, id: raw.id, label: raw.label.trim(), brief: raw.brief.replace(/\r\n/g, '\n').trim(),
    about: raw.about || '', goal: raw.goal || '', followup: raw.followup || '',
    lines, followupLines, fastpath: fp, callList: { rules, text, heard, genericWords }, driveProfileFile: raw.driveProfileFile || 'call-profile.md', build
  };
  return { ok: true, errors: [], pack };
}

/** The installed pack for this app-data folder, or null. Never throws. */
function load(dataDir) {
  try {
    const file = path.join(packDir(dataDir), PACK_FILE);
    if (!fs.existsSync(file)) return null;
    const stat = fs.statSync(file);
    if (stat.size > MAX_BYTES) return null;
    const v = validate(JSON.parse(fs.readFileSync(file, 'utf8')));
    return v.ok ? v.pack : null;
  } catch { return null; }
}

/** Reads a pack file the user picked, checks it and stores it. Returns { ok, error?, pack?, briefPath? }. */
function install(srcFile, dataDir) {
  let raw;
  try {
    const st = fs.statSync(srcFile);
    if (st.size > MAX_BYTES) return { ok: false, error: `That file is ${Math.round(st.size / 1024)} KB; a profile pack is at most ${MAX_BYTES / 1024} KB.` };
    raw = JSON.parse(fs.readFileSync(srcFile, 'utf8'));
  } catch (e) { return { ok: false, error: e && e.code === 'ENOENT' ? 'That file was not found.' : 'That file is not a readable Cue profile pack (it must be a .cueprofile.json file).' }; }
  const v = validate(raw);
  if (!v.ok) return { ok: false, error: v.errors.join(' ') };
  const dir = packDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, text) => { fs.writeFileSync(path.join(dir, name + '.tmp'), text); fs.renameSync(path.join(dir, name + '.tmp'), path.join(dir, name)); };
  write(BRIEF_FILE, v.pack.brief + '\n');
  write(PACK_FILE, JSON.stringify({ ...raw, brief: v.pack.brief }, null, 2) + '\n');
  return { ok: true, pack: v.pack, briefPath: path.join(dir, BRIEF_FILE) };
}

/** Removes the installed pack (the app goes back to blank). */
function remove(dataDir) { fs.rmSync(packDir(dataDir), { recursive: true, force: true }); return { ok: true }; }

const briefPath = (dataDir) => path.join(packDir(dataDir), BRIEF_FILE);

module.exports = { FORMAT, BUILD_KEYS, userDataDir, packDir, briefPath, validate, load, install, remove };

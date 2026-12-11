// call-list.js — the caller's call list, read from a plain CSV file (call-list\call-list.csv in the shared folder).
// "I'm going to call Acme" -> Cue loads that one business: contact, trade, city, rating, the one problem to mention,
// a review detail, whether a message was already sent, the page or video. Files only, no Google API.
//
// Privacy: the phone column is dropped the moment the file is read. A phone number is never held in memory,
// never put into a prompt, a note or a message. Rows marked do-not-contact are dropped too.
// Pure functions; the store at the bottom takes the file reader as a parameter so it can be tested.

const realFs = require('fs');

// ---- CSV ---------------------------------------------------------------------------------------

/** RFC 4180-ish: quotes, "" inside quotes, commas and newlines inside quotes, CRLF, a BOM. */
function parseCsv(text) {
  const src = String(text || '').replace(/^﻿/, '');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => x !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const slug = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const DNC_RE = /\b(do not contact|do-not-contact|dnc|opted out|said stop|not interested|asked (?:us )?(?:not )?to (?:stop|be removed))\b/i;

/** replied / texted / booked / new, plus the date the video was texted when the status says so. */
function classifyStatus(status) {
  const s = String(status || '');
  const textedOn = (s.match(/texted[^;]*?(\d{4}-\d{2}-\d{2})/i) || [])[1] || '';
  const replied = /^\s*replied\b/i.test(s) || /\breplied:/i.test(s);
  const reply = replied ? (s.match(/replied:?\s*([^;]*)/i) || [])[1].trim() : '';
  if (/\bbooked\b/i.test(s)) return { kind: 'booked', textedOn, reply };
  if (replied) return { kind: 'replied', textedOn, reply };
  if (/\btexted\b|video (?:was )?sent|sent the video/i.test(s)) return { kind: 'texted', textedOn, reply: '' };
  return { kind: 'new', textedOn: '', reply: '' };
}

/**
 * The rows of a call-list CSV. Returns {rows, dropped}; each row has NO phone number.
 * Columns (by header name): priority, business, owner_first_name, trade, city, google_rating, site_problem,
 * review_detail, video_file, preview_page, status; an optional row_id / id column.
 */
function loadRows(text) {
  const table = parseCsv(text);
  if (table.length < 2) return { rows: [], dropped: 0 };
  const head = table[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  const col = (r, name) => { const i = head.indexOf(name); return i >= 0 ? String(r[i] || '').trim() : ''; };
  const rows = []; let dropped = 0;
  const seen = new Set();
  for (const r of table.slice(1)) {
    const business = col(r, 'business');
    if (!business) continue;
    const statusText = col(r, 'status');
    if (DNC_RE.test(statusText) || DNC_RE.test(col(r, 'notes'))) { dropped++; continue; }
    let id = col(r, 'row_id') || col(r, 'id') || slug(business);
    if (seen.has(id)) id = `${id}-${col(r, 'priority') || seen.size}`;
    seen.add(id);
    const st = classifyStatus(statusText);
    const rating = col(r, 'google_rating');
    rows.push({
      id, priority: Number(col(r, 'priority')) || 0, business,
      owner: col(r, 'owner_first_name'), trade: col(r, 'trade'), city: col(r, 'city'),
      rating: /not recorded|^n\/?a$/i.test(rating) ? '' : rating,
      problem: col(r, 'site_problem'), review: col(r, 'review_detail'),
      video: col(r, 'video_file'), page: col(r, 'preview_page'),
      status: statusText, kind: st.kind, textedOn: st.textedOn, reply: st.reply
    });
  }
  return { rows, dropped };
}

// ---- matching ----------------------------------------------------------------------------------

// Words that many businesses share: they help a match a little but never decide it.
const GENERIC = new Set(['roofing', 'roof', 'roofs', 'construction', 'contracting', 'contractors', 'contractor', 'services', 'service', 'llc', 'inc', 'co', 'company', 'corp', 'corporation', 'air', 'heating', 'cooling', 'conditioning', 'hvac', 'fence', 'fences', 'fencing', 'home', 'homes', 'repair', 'repairs', 'remodeling', 'restoration', 'exteriors', 'exterior', 'solar', 'painting', 'handyman', 'general', 'and', 'the', 'of']);
// A profile pack can add words of its own list that say nothing about which business it is (callList.genericWords).
const packGeneric = (() => { const cache = new WeakMap(); return () => { let pk = null; try { pk = (require('./edition').pack || {}).callList; } catch (_) { /* no edition */ } if (!pk || !Array.isArray(pk.genericWords)) return null; if (!cache.has(pk)) cache.set(pk, new Set(pk.genericWords)); return cache.get(pk); }; })();
const FILLER = new Set(['the', 'a', 'an', 'um', 'uh', 'er', 'ok', 'okay', 'so', 'then', 'now', 'please', 'to', 'at', 'with', 'for', 'up', 'real', 'quick', 'right', 'again']);

// Words a speech engine commonly hears differently from how a business writes them. Numbers are generic ("one eighty" = 180,
// "ninety" = 90); a profile pack can add its own list-specific ones (callList.heard: [{from, to}]).
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const DIGIT_WORD = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const HEARD = [
  [/\b(one|two|three|four|five|six|seven|eight|nine) (twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/g, (_, d, t) => String(DIGIT_WORD[d]) + String(TENS[t])],
  [/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/g, (_, t) => String(TENS[t])]
];
const packHeard = (() => { const cache = new WeakMap(); return () => { let pk = null; try { pk = (require('./edition').pack || {}).callList; } catch (_) { /* no edition */ } if (!pk || !Array.isArray(pk.heard)) return []; if (!cache.has(pk)) cache.set(pk, pk.heard.map((h) => [new RegExp(h.from, 'g'), h.to])); return cache.get(pk); }; })();
function normalize(s) {
  let t = String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  for (const [re, to] of [...HEARD, ...packHeard()]) t = t.replace(re, to);
  const parts = t.split(' ').filter(Boolean);
  // "n t x" -> "ntx": spelled-out letters become one word
  const out = []; let run = '';
  for (const p of parts) { if (p.length === 1 && /[a-z]/.test(p)) run += p; else { if (run) { out.push(run); run = ''; } out.push(p); } }
  if (run) out.push(run);
  return out;
}

function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function soundex(w) {
  const map = { b: 1, f: 1, p: 1, v: 1, c: 2, g: 2, j: 2, k: 2, q: 2, s: 2, x: 2, z: 2, d: 3, t: 3, l: 4, m: 5, n: 5, r: 6 };
  const s = String(w).toLowerCase().replace(/[^a-z]/g, ''); if (!s) return '';
  let out = s[0].toUpperCase(), last = map[s[0]] || 0;
  for (const ch of s.slice(1)) { const c = map[ch] || 0; if (c && c !== last) out += c; if (ch !== 'h' && ch !== 'w') last = c; }
  return (out + '000').slice(0, 4);
}

/** 0..1: how well a spoken word matches a name word. */
function tokSim(a, b) {
  if (a === b) return 1;
  const min = Math.min(a.length, b.length), max = Math.max(a.length, b.length);
  if (/^\d+$/.test(a) || /^\d+$/.test(b)) return 0;
  if (min >= 4 && (a.startsWith(b) || b.startsWith(a))) return 0.92;
  if (min >= 4) { const r = 1 - lev(a, b) / max; if (r >= 0.8) return r; }
  if (min >= 3 && a[0] === b[0] && soundex(a) === soundex(b)) return 0.82;
  return 0;
}

const weight = (tok) => (GENERIC.has(tok) || (packGeneric() && packGeneric().has(tok)) ? 0.25 : 1);

/** How well the spoken words match one row's business name: 0..1. */
function businessScore(qTokens, bTokens) {
  const q = qTokens.filter((t) => !FILLER.has(t));
  if (!q.some((t) => weight(t) === 1)) { // only generic words ("roofing"): not enough to pick a business, unless it is the whole name ("roof n more")
    const a = q.filter((t) => t !== 'and').join(''), b = bTokens.filter((t) => t !== 'and').join('');
    if (a.length < 6 || b.length < 6) return 0;
    const r = 1 - lev(a, b) / Math.max(a.length, b.length);
    return r >= 0.85 ? 0.9 * r : 0;
  }
  let got = 0, total = 0;
  for (const t of q) {
    const w = weight(t); total += w;
    let best = 0; for (const b of bTokens) best = Math.max(best, tokSim(t, b));
    got += w * best;
  }
  let s = total ? got / total : 0;
  // the words run together or apart ("hi def" / "high def", "j town" / "jtown"): compare the plain letters too
  const qc = q.filter((t) => weight(t) === 1).join(''), bc = bTokens.filter((t) => weight(t) === 1).join('');
  if (qc.length >= 4 && bc.length >= 4) { const r = 1 - lev(qc, bc) / Math.max(qc.length, bc.length); if (r >= 0.78) s = Math.max(s, 0.95 * r); }
  // a little credit for covering more of the name
  const distinct = bTokens.filter((t) => weight(t) === 1);
  const covered = distinct.filter((b) => q.some((t) => tokSim(t, b) >= 0.8)).length;
  if (distinct.length) s = Math.min(1, s + 0.04 * (covered / distinct.length));
  return s;
}

/**
 * Rank rows for what was said. Returns {status, matches, query}:
 *   'clear'     one row, high confidence (top >= 0.85 and 0.15 ahead of the next)
 *   'ambiguous' two or more close (or one that is not certain): up to 3 to choose from
 *   'none'      nothing close enough
 */
function matchRows(query, rows) {
  const q = normalize(query);
  const scored = rows.map((r) => {
    const b = normalize(r.business);
    let s = businessScore(q, b);
    const oN = normalize(r.owner)[0];
    if (oN && q.some((t) => !FILLER.has(t) && tokSim(t, oN) >= 0.9)) s = s >= 0.5 ? Math.min(1, s + 0.2) : Math.max(s, 0.88);
    return { row: r, score: Math.round(s * 1000) / 1000 };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.row.priority - b.row.priority);
  if (!scored.length || scored[0].score < 0.6) return { status: 'none', matches: [], query };
  const top = scored[0], second = scored[1];
  // The whole business name, word for word (as the speech engine wrote it), is not a guess even when a neighbour is close.
  const exact = rows.filter((r) => normalize(r.business).join(' ') === q.join(' '));
  if (exact.length === 1) return { status: 'clear', matches: [{ row: exact[0], score: 1 }], query };
  if (top.score >= 0.85 && (!second || second.score <= top.score - 0.15)) return { status: 'clear', matches: [top], query };
  const close = scored.filter((x) => x.score >= 0.5 && x.score >= top.score - 0.4).slice(0, 3);
  return { status: 'ambiguous', matches: close, query };
}

/** The type-to-search picker: names that contain what was typed first, then the close spellings. Up to `max` rows. */
function searchRows(rows, query, max = 6) {
  const text = String(query || '').slice(0, 60).trim().toLowerCase();
  if (!text) return [];
  const byName = rows.filter((r) => (r.business + ' ' + r.owner).toLowerCase().includes(text));
  const seen = new Set(); const out = [];
  for (const r of [...byName, ...matchRows(text, rows).matches.map((x) => x.row)]) if (!seen.has(r.id)) { seen.add(r.id); out.push(r); }
  return out.slice(0, max);
}

// ---- what he said ------------------------------------------------------------------------------

const NOT_A_BUSINESS = /^(?:it|that|this|those|these|them|him|her|me|you|us|everyone|everybody|someone|somebody|anyone|anybody|back|later|time|out|off|in|a|an|my|your|our|his|their|each|all|both|another|more|some|again|about|if|when|to|at|on|with|from|before|after|until|so|and|but|because|tomorrow|tonight|today|then|now|home|work|the day|it's|its|up)\b/i;
const IDIOM = /\b(a day|it quits|a night|it a|a friend|a break|me back|you back)\b/i;
const TRIGGERS = [
  /\b(?:call|calling|dial|dialing|dialling|phone|phoning)\s+(.{2,90})$/i,
  /\bnext (?:one |call |business |up )?(?:is|will be)\s+(.{2,90})$/i,
  /\bup next(?: is)?\s+(.{2,90})$/i,
  /\bnext (?:one|call|business)\s*[:,-]\s*(.{2,90})$/i
];

/** "I'm going to call Acme Roofing now" -> "Acme Roofing". null when he is not announcing a call. */
function parseIntent(text) {
  const t = String(text || '').trim();
  if (!t || t.split(/\s+/).length > 22) return null;
  for (const re of TRIGGERS) {
    const m = t.match(re);
    if (!m) continue;
    let name = m[1].replace(/[.?!]+$/, '').split(/[.?!;]\s/)[0];
    name = name.replace(/\b(?:and then|then|right now|real quick|please|okay|ok|now)\b.*$/i, '').replace(/^[\s,:-]+|[\s,:-]+$/g, '');
    name = name.replace(/^(?:the|a|up|to)\s+/i, '').trim();
    if (!name || NOT_A_BUSINESS.test(name) || IDIOM.test(`${t}`) && /\b(a day|it quits|a night)\b/i.test(t)) continue;
    if (name.split(/\s+/).length > 8) continue;
    return { query: name };
  }
  return null;
}

const ORD = [[/\b(first|1st|number one|top one|the one)\b|^one$|^1$/, 0], [/\b(second|2nd|number two)\b|^two$|^2$/, 1], [/\b(third|3rd|number three|last one)\b|^three$|^3$/, 2]];
/** While choices are shown: "the first one", "number two", "none of those", or one of the names. */
function parseChoice(text, candidates) {
  const t = String(text || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.split(' ').length > 7 || !candidates || !candidates.length) return null;
  if (/\b(none|neither|cancel|never mind|nevermind|forget it|clear)\b/.test(t)) return { clear: true };
  for (const [re, i] of ORD) if (re.test(t) && i < candidates.length) return { index: i };
  const m = matchRows(t.replace(/^(?:the|it'?s|its|that'?s)\s+/, ''), candidates.map((c) => c.row || c));
  if (m.status === 'clear') { const i = candidates.findIndex((c) => (c.row || c).id === m.matches[0].row.id); if (i >= 0) return { index: i }; }
  return null;
}

// ---- what Cue is told about the business -------------------------------------------------------

// Wording and per-trade rules come from the imported profile pack (src/profile-pack.js); a blank app has only the generic text.
const DEFAULT_TEXT = {
  booked: "TODAY'S CALL (an appointment is already booked: this is a confirmation call): {business}.",
  followUp: "TODAY'S CALL (follow-up call: an earlier message{on} was already sent): {business}.",
  first: "TODAY'S CALL (first call: nothing has been sent yet): {business}.",
  callback: "TODAY'S CALL (call-back: I called before and did not get a text through; nothing has been texted): {business}.",
  problem: 'The ONE problem to mention (say only this one): {problem}.',
  review: 'One real review detail (the only one to mention): {review}.',
  preview: 'Material ready{video}. Never read a web address out loud.',
  replied: 'THEY REPLIED: {reply}. Acknowledge it first.',
  openerFollowUp: 'Open with the follow-up opener from my brief.',
  openerFirst: 'Open with the first-call opener from my brief.',
  openerCallback: 'Open as a call-back: say I tried them before. Do not mention any text or message, none was sent.'
};
const fill = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (_, k) => (vars[k] == null ? '' : vars[k]));
const activeCfg = () => { try { return (require('./edition').pack || {}).callList || {}; } catch (_) { return {}; } };

/** The block added to the next reply requests: ONLY this business, only what the row says. */
function rowContext(row, cfg = activeCfg()) {
  if (!row) return '';
  const T = { ...DEFAULT_TEXT, ...((cfg && cfg.text) || {}) };
  const follow = row.kind === 'texted' || row.kind === 'replied';
  const on = row.textedOn ? ' on ' + row.textedOn : '';
  const head = fill(row.kind === 'booked' ? T.booked : row.kind === 'callback' ? T.callback : follow ? T.followUp : T.first, { business: row.business, on });
  const lines = [head];
  lines.push(row.owner ? `Owner's first name: ${row.owner} (use it only as "Hey, is this ${row.owner}?").` : "Owner's name: not known (ask \"is this the owner?\").");
  const where = [row.trade, row.city].filter(Boolean).join(', ');
  if (where) lines.push(`Trade and city: ${where}.`);
  if (row.rating) lines.push(`Google: ${row.rating}.`);
  if (row.problem) lines.push(fill(T.problem, { problem: row.problem }));
  if (row.review) lines.push(fill(T.review, { review: row.review }));
  if (row.page || row.video) lines.push(fill(T.preview, { video: row.video ? ` (video ${row.video})` : '' }));
  if (row.kind === 'replied') lines.push(fill(T.replied, { reply: row.reply || 'see status' }));
  else if (row.status && row.kind !== 'new') lines.push(`Status: ${row.status}.`);
  const both = `${row.trade} ${row.business}`;
  const rule = ((cfg && cfg.rules) || []).find((r) => new RegExp(r.when, 'i').test(r.on === 'trade' ? String(row.trade || '') : both));
  if (rule) lines.push(fill(rule.note, { jobWord: rule.jobWord || '' }));
  lines.push(row.kind === 'callback' ? T.openerCallback : follow ? T.openerFollowUp : T.openerFirst);
  if (row.extra && row.extra.length) lines.push(...row.extra); // a pasted call card: restrictions, dates, notes, earlier calls (src/call-card.js)
  lines.push('Use only these facts about this business. If something is not listed here, do not say it.');
  return lines.join('\n').slice(0, row.extra && row.extra.length ? 2600 : 1600);
}

// ---- which business is selected (one at a time, and which call it belongs to) --------------------

/**
 * One selected row. It belongs to the next call that starts after it was chosen; a later dial gets none.
 * `undo()` goes back to the one before. Pure state; the caller supplies the time.
 */
function createSelection() {
  const stack = []; // {row, at, callTs}
  const history = []; // everything chosen, newest last (for notes written later)
  return {
    // A pasted card is one call only: choosing or clearing resets the undo stack, so Undo can never bring back an old or cleared card.
    select(row, at) { if (row && row.source === 'card') stack.length = 0; const e = { row, at, callTs: null, ref: listRef(row) }; stack.push(e); history.push(e); if (history.length > 30) history.shift(); return e; },
    // Clearing also drops the rows held for later notes: only the small stable reference (id, business, phone) stays.
    clear(at) { stack.length = 0; for (const h of history) h.row = null; const e = { row: null, at, callTs: null, ref: null }; stack.push(e); history.push(e); return e; },
    undo() { if (stack.length) stack.pop(); return stack[stack.length - 1] ? stack[stack.length - 1].row : null; },
    current() { const e = stack[stack.length - 1]; return e && e.row ? e : null; },
    /** A call (identified by its first turn time) is live: the selection is used by the first one. */
    callStarted(callTs) { const e = this.current(); if (e && e.callTs == null) e.callTs = callTs; },
    /** The row for the live call, or the chosen one when no call has started yet; null for a later dial. */
    rowFor(callTs) { const e = this.current(); if (!e) return null; if (e.callTs == null || callTs == null || e.callTs === callTs) return e.row; return null; },
    /** For the note of the call that started at `callTs`: the selection that call used. */
    refFor(callTs) { for (let i = history.length - 1; i >= 0; i--) if (history[i].ref && history[i].callTs === callTs) return history[i].ref; return null; }
  };
}

/** What the note record carries about the list row (no phone number). */
// A pasted call card also carries the phone number it was copied with, only for the call's note record (so the learner can match the call).
const listRef = (row) => (row ? { list_id: row.id, list_row: row.priority || 0, list_business: row.business, ...(row.source === 'card' && row.phone ? { list_phone: row.phone } : {}) } : null);

/** A short card for the overlay: "Ready: Acme Roofing, Ron, Roofing, Frisco, texted 2026-11-30". */
function cardText(row) {
  const st = row.kind === 'replied' ? 'they replied' : row.kind === 'texted' ? 'texted' + (row.textedOn ? ' ' + row.textedOn : '') : row.kind === 'booked' ? 'booked' : row.kind === 'callback' ? 'called before, no text sent' : 'first call';
  return ['Ready: ' + row.business, row.owner, row.trade, row.city, row.rating, st].filter(Boolean).join(', ');
}

// ---- the file ----------------------------------------------------------------------------------

/** Reads the CSV when it changed (size + modified time). `fs` is injectable. */
function createCallListStore({ file, fs = realFs, maxBytes = 2e6 } = {}) {
  let sig = '', rows = [], dropped = 0, error = '';
  function refresh() {
    let path; try { path = typeof file === 'function' ? file() : file; } catch (_) { path = null; }
    if (!path) { const changed = sig !== 'none'; sig = 'none'; rows = []; error = 'no list'; return { changed, rows, error }; }
    let st; try { st = fs.statSync(path); } catch (_) { const changed = sig !== 'missing'; sig = 'missing'; rows = []; error = 'missing'; return { changed, rows, error }; }
    const now = `${path}|${st.size}|${st.mtimeMs}`;
    if (now === sig) return { changed: false, rows, error };
    if (st.size > maxBytes) { sig = now; rows = []; error = 'too big'; return { changed: true, rows, error }; }
    try { const r = loadRows(fs.readFileSync(path, 'utf8')); rows = r.rows; dropped = r.dropped; error = ''; } catch (e) { rows = []; error = e.message; }
    sig = now;
    return { changed: true, rows, error };
  }
  return { refresh, rows: () => rows, dropped: () => dropped, error: () => error, count: () => rows.length, search: (q) => matchRows(q, rows) };
}

module.exports = { DNC_RE, parseCsv, loadRows, classifyStatus, normalize, tokSim, createSelection, searchRows, matchRows, parseIntent, parseChoice, rowContext, listRef, cardText, createCallListStore, slug };

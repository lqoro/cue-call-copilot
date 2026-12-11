// call-card.js — the per-call paste. The call desk's "Copy for Cue" button puts ONE business on the clipboard as a small
// JSON block; pasting it into Cue sets the context for that one call (the same thing the call list's "Ready" card does),
// with no restart and no sheet lookup. It never replaces the imported profile.
//
// Format (v1):
//   {"cue":"call-card","v":1,"business":"","contact":"","phone":"","trade":"","city":"","status":"","assignedTo":"",
//    "opener":"first|follow-up","lastContact":"YYYY-MM-DD","nextFollowUp":"YYYY-MM-DD","restrictions":[],
//    "previewUrl":"","videoUrl":"","notes":["newest first"],"history":[{"date":"","outcome":"","note":""}],"copiedAt":"ISO"}
//
// Privacy: the card lives in memory only (the selection in main.js). Nothing here writes a file. The phone number is held
// for the call's note record (so the learner can match the call) and is NEVER put into a prompt or the Ready card text.
// Free text (notes, history) goes through the same scrub as call notes: phone numbers and e-mail addresses come out.
// A do-not-contact card is rejected. Pure functions; the caller supplies the time.

const { scrubText } = require('./note-scrub');
const { classifyStatus, slug } = require('./call-list');

const MAX_CHARS = 20000;
const SUPPORTED_V = 1;
const STALE_MS = 12 * 3600 * 1000;
const RE_DNC_STATUS = /\b(do not contact|do-not-contact|do not call|dnc|opted out|said stop|not interested|asked (?:us )?(?:not )?to (?:stop|be removed))\b/i;
const RE_DNC_RESTRICTION = /^\s*(?:do[ -]?not[ -](?:call|contact)(?: (?:again|anymore))?|dnc)\s*[.!]?\s*$/i;
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Strip a BOM and a ```json fence, trim. */
function unwrap(text) {
  let t = String(text == null ? '' : text).replace(/^﻿/, '').trim();
  const fence = t.match(/^```[a-z]*\s*([\s\S]*?)\s*```$/i);
  if (fence) t = fence[1].trim();
  return t;
}

/** Quick test used to route a paste: is this clipboard text a call card (valid or not)? */
function looksLikeCard(text) {
  const t = unwrap(text);
  return t.length <= MAX_CHARS && t.startsWith('{') && /"cue"\s*:\s*"call-card"/.test(t);
}

const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const text = (v, max) => clean(scrubText(clean(v, max * 2)), max); // free text: numbers and e-mail addresses removed
const day = (v) => (RE_DATE.test(String(v || '').trim()) ? String(v).trim() : '');
const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);

/**
 * Validates a pasted card. Returns {ok:true, row, warning} or {ok:false, error, dnc?}.
 * `row` has the shape rowContext/cardText in call-list.js read, plus `source:'card'`, `phone` and `restrictions`.
 */
function parseCard(raw, { now = Date.now() } = {}) {
  const t = unwrap(raw);
  if (!t) return { ok: false, error: 'The clipboard is empty. Press Copy for Cue on the call desk first.' };
  if (t.length > MAX_CHARS) return { ok: false, error: 'That is too big to be a call card.' };
  let d;
  try { d = JSON.parse(t); } catch (_) { return { ok: false, error: 'The clipboard is not a call card (it is not valid JSON). Press Copy for Cue on the call desk again.' }; }
  if (!d || typeof d !== 'object' || Array.isArray(d) || d.cue !== 'call-card') return { ok: false, error: 'The clipboard is not a call card.' };
  if (!Number.isInteger(d.v) || d.v < 1) return { ok: false, error: 'This call card has no version number. Press Copy for Cue again.' };
  if (d.v > SUPPORTED_V) return { ok: false, error: 'This call card is newer than this Cue understands. Update Cue.' };
  const business = clean(d.business, 120);
  if (!business) return { ok: false, error: 'This call card has no business name.' };

  const status = clean(d.status, 80);
  const restrictions = list(d.restrictions, 8).map((r) => text(r, 120)).filter(Boolean);
  const dncWhy = d.doNotContact === true ? 'the card says do not contact'
    : RE_DNC_STATUS.test(status) ? `status is "${status}"`
      : restrictions.find((r) => RE_DNC_RESTRICTION.test(r)) ? 'a restriction says do not call' : '';
  if (dncWhy) return { ok: false, dnc: true, error: `Do not call ${business}: ${dncWhy}. Nothing was loaded.` };

  // Which opener: the card's own word wins, except that a booked call stays a confirmation call.
  const st = classifyStatus(status);
  const followStatus = /follow-?\s?up/i.test(status);
  const lastContact = day(d.lastContact), nextFollowUp = day(d.nextFollowUp);
  let kind = st.kind;
  if (kind !== 'booked' && kind !== 'replied') {
    const o = String(d.opener || '').toLowerCase().replace(/[^a-z]/g, '');
    if (o === 'followup') kind = 'texted';
    else if (o === 'first') kind = 'new';
    else if (kind === 'new' && followStatus) kind = 'texted';
  }
  const phone = clean(d.phone, 30).replace(/[^0-9+()\-. x]/gi, '').trim();
  const notes = list(d.notes, 3).map((n) => text(n, 220)).filter(Boolean);
  const history = list(d.history, 3).map((h) => {
    const o = h && typeof h === 'object' ? h : {};
    return [day(o.date), text(o.outcome, 40), text(o.note, 160)].filter(Boolean).join(' - ');
  }).filter(Boolean);

  const extra = [];
  if (restrictions.length) extra.push(`RESTRICTIONS for this call (obey them): ${restrictions.join('; ')}.`);
  if (lastContact) extra.push(`Last contact: ${lastContact}.`);
  if (nextFollowUp) extra.push(`Next follow-up was planned for: ${nextFollowUp}.`);
  if (notes.length) extra.push(`Notes (newest first): ${notes.join(' | ')}`);
  if (history.length) extra.push(`Earlier calls (newest first): ${history.join(' | ')}`);

  const copied = Date.parse(d.copiedAt);
  const warning = Number.isFinite(copied) && now - copied > STALE_MS ? 'This card was copied more than 12 hours ago. Copy a fresh one if anything changed.' : '';
  const row = {
    source: 'card', id: `card-${slug(business) || 'x'}`, priority: 0,
    business, owner: clean(d.contact, 60).split(' ')[0] || '', trade: clean(d.trade, 60), city: clean(d.city, 60),
    rating: '', problem: '', review: '', video: '', page: clean(d.previewUrl, 400) || clean(d.videoUrl, 400) ? 'ready' : '',
    status, kind, textedOn: kind === 'texted' ? lastContact : '', reply: '',
    assignedTo: clean(d.assignedTo, 40), phone, restrictions, extra, warning
  };
  return { ok: true, row, warning };
}

module.exports = { looksLikeCard, parseCard, unwrap, MAX_CHARS, SUPPORTED_V, STALE_MS };

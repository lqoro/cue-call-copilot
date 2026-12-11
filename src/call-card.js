// call-card.js — the per-call paste. The call desk's "Copy for Cue" button puts ONE business on the clipboard as a small
// JSON block; pasting it into Cue sets the context for that one call (the same thing the call list's "Ready" card does),
// with no restart and no sheet lookup. It never replaces the imported profile.
//
// Format (v2, spec: cue-call-card-v2.md in the call desk's docs). Every field is checked; an unknown key, a wrong type,
// an unknown code or a card of another version is REFUSED (fail closed):
//   {"cue":"call-card","v":2,"business":"","contact":"first name","phone":"","trade":"","city":"",
//    "status":"new|texted|replied|called|booked","opener":"first|follow_up|callback",
//    "priorText":{"sent":false,"on":"YYYY-MM-DD"},"priorCalls":{"count":0,"last":"YYYY-MM-DD","answered":false},
//    "lastContact":"YYYY-MM-DD","nextFollowUp":"YYYY-MM-DD","stops":[codes],"limits":[codes],"preview":false,
//    "notes":["newest first"],"history":[{"date":"","outcome":"","note":""}],"copiedAt":"ISO"}
//
// Privacy: the card lives in memory only (the selection in main.js). Nothing here writes a file.
//  - The model (the prompt) gets ONLY structured facts and fixed sentences made from codes. Free text (notes, history)
//    is shown to the caller on screen and is never sent to a model.
//  - The phone is kept for the call's note record only (so the learner can match the call). The display, the prompt and
//    the readable note never carry it (a final guard refuses a card whose phone or an "@" would reach them).
// Pure functions; the caller supplies the time.

const { scrubText } = require('./note-scrub');
const { slug } = require('./call-list');

const MAX_RAW = 12000;
const SUPPORTED_V = 2;
const STALE_MS = 12 * 3600 * 1000;
const FUTURE_MS = 10 * 60 * 1000;
const KEYS = new Set(['cue', 'v', 'business', 'contact', 'phone', 'trade', 'city', 'status', 'opener', 'priorText', 'priorCalls',
  'lastContact', 'nextFollowUp', 'stops', 'limits', 'preview', 'notes', 'history', 'copiedAt']);

// A stop means: do not call, load nothing. Each has a plain reason shown in red.
const STOPS = {
  do_not_contact: 'it is on the do-not-contact list',
  opted_out: 'they opted out',
  not_interested: 'they said they are not interested',
  wrong_number: 'it is a wrong number',
  hold: 'it is on hold',
  screening_skip: 'it was marked skip when screened',
  asked_to_stop: 'they asked us to stop'
};
// A limit means: call, but obey this. Shown in red; the sentence goes to the coach; replies that break it are held back.
const LIMITS = {
  no_text_if_unanswered: { show: 'Do not text if nobody answers', say: 'If nobody answers, do NOT offer to text them and do not say you will text.', block: /\b(text(?:ing|ed)?|sms|message)\b/i },
  no_voicemail: { show: 'No voicemail', say: 'Do NOT leave a voicemail.', block: /\bvoice ?mail\b/i },
  no_video_offer: { show: 'Do not offer a video', say: 'Do NOT offer to send a video or a link.', block: /\b(video|link)\b/i },
  owner_only: { show: 'Talk to the owner only', say: 'Talk to the owner only. Do not pitch anyone else who answers.', block: null }
};
const STATUSES = ['new', 'texted', 'replied', 'called', 'booked'];
const OPENERS = ['first', 'follow_up', 'callback'];
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_NAME = /^[\p{L}\p{N} &'’.,\-–\/#()!+]+$/u;

/** Strip a BOM and a ```json fence, trim. */
function unwrap(text) {
  let t = String(text == null ? '' : text).replace(/^﻿/, '').trim();
  const fence = t.match(/^```[a-z]*\s*([\s\S]*?)\s*```$/i);
  if (fence) t = fence[1].trim();
  return t;
}

/** Quick test used to route a paste: is this clipboard text a call card (valid or not)? The size limit is checked BEFORE unwrapping. */
function looksLikeCard(text) {
  const raw = String(text == null ? '' : text);
  if (raw.length > MAX_RAW) return false;
  const t = unwrap(raw);
  return t.startsWith('{') && /"cue"\s*:\s*"call-card"/.test(t);
}

const fail = (error, extra) => ({ ok: false, error, ...(extra || {}) });
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const oneLine = (s) => String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

function validDate(v) {
  if (typeof v !== 'string' || !RE_DATE.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Display-only free text: control characters out, phone numbers and e-mail addresses out, the card's own phone out, bounded. */
function freeText(v, max, phone) {
  if (typeof v !== 'string') return null;
  let t = oneLine(v);
  if (t.length > max) return null; // over the limit: refuse rather than cut quietly
  t = oneLine(scrubText(t)).replace(/@/g, '');
  if (phone && t.replace(/\D/g, '').includes(phone)) t = '[removed]';
  return t.slice(0, max);
}

/**
 * Validates a pasted card. Returns {ok:true, row, warning} or {ok:false, error, stop?, code?}.
 * `row` has the shape rowContext/cardText in call-list.js read, plus `source:'card'`, `phone`, `limits` and `show` (caller-only text).
 */
function parseCard(raw, { now = Date.now() } = {}) {
  const rawText = String(raw == null ? '' : raw);
  if (!rawText.trim()) return fail('The clipboard is empty. Press Copy for Cue on the call desk first.');
  if (rawText.length > MAX_RAW) return fail('That is too big to be a call card.');
  const t = unwrap(rawText);
  let d;
  try { d = JSON.parse(t); } catch (_) { return fail('The clipboard is not a call card (it is not valid JSON). Press Copy for Cue on the call desk again.'); }
  if (!isObj(d) || d.cue !== 'call-card') return fail('The clipboard is not a call card.');
  if (!Number.isInteger(d.v) || d.v < 1) return fail('This call card has no version number. Press Copy for Cue again.');
  if (d.v > SUPPORTED_V) return fail('This call card is newer than this Cue understands. Update Cue.');
  if (d.v < SUPPORTED_V) return fail('This is an old call card format. Update the call desk, then press Copy for Cue again.');
  for (const k of Object.keys(d)) if (!KEYS.has(k)) return fail('This call card has a field Cue does not know. Copy it again from the call desk.');

  // 1. Stops first: before anything is displayed or limited. The whole array is read; one unknown code refuses the card.
  if (!Array.isArray(d.stops) || d.stops.length > 12) return fail('This call card has a bad stop list. Copy it again from the call desk.');
  for (const c of d.stops) if (typeof c !== 'string' || !Object.prototype.hasOwnProperty.call(STOPS, c)) return fail('This call card has a stop code Cue does not know. Nothing was loaded.');
  if (!Array.isArray(d.limits) || d.limits.length > 12) return fail('This call card has a bad limits list. Copy it again from the call desk.');
  for (const c of d.limits) if (typeof c !== 'string' || !Object.prototype.hasOwnProperty.call(LIMITS, c)) return fail('This call card has a limit code Cue does not know. Nothing was loaded.');

  const nameOk = (v, max) => typeof v === 'string' && oneLine(v) === v && v.length >= 1 && v.length <= max && RE_NAME.test(v) && (v.match(/\d/g) || []).length < 7;
  const bizRaw = typeof d.business === 'string' ? oneLine(d.business) : '';
  if (d.stops.length) {
    const why = [...new Set(d.stops)].map((c) => STOPS[c]).join('; ');
    const who = nameOk(bizRaw, 120) ? bizRaw : 'this business';
    return fail(`Do not call ${who}: ${why}. Nothing was loaded.`, { stop: true, code: d.stops[0] });
  }

  // 2. The rest, strictly.
  if (!nameOk(d.business, 120)) return fail('This call card has no usable business name.');
  const contact = d.contact === '' ? '' : (nameOk(d.contact, 40) && !/\s/.test(d.contact) ? d.contact : null);
  if (contact === null) return fail('The contact must be a first name only.');
  const optName = (v) => (v === '' ? '' : nameOk(v, 60) ? v : null);
  const trade = optName(d.trade), city = optName(d.city);
  if (trade === null || city === null) return fail('This call card has a bad trade or city.');
  if (typeof d.phone !== 'string' || !/^[0-9+()\-. ]{7,30}$/.test(d.phone)) return fail('This call card has no usable phone number.');
  const phone = d.phone.replace(/\D/g, '');
  if (phone.length < 10 || phone.length > 15) return fail('This call card has no usable phone number.');
  if (!STATUSES.includes(d.status)) return fail('This call card has an unknown status.');
  if (!OPENERS.includes(d.opener)) return fail('This call card has an unknown opener.');
  if (!isObj(d.priorText) || typeof d.priorText.sent !== 'boolean') return fail('This call card does not say whether a text was sent.');
  const textOn = d.priorText.on === undefined || d.priorText.on === '' ? '' : d.priorText.on;
  if (textOn && !validDate(textOn)) return fail('This call card has a bad text date.');
  if (!d.priorText.sent && textOn) return fail('This call card has a text date but no text.');
  if (!isObj(d.priorCalls) || !Number.isInteger(d.priorCalls.count) || d.priorCalls.count < 0 || d.priorCalls.count > 99) return fail('This call card has a bad call count.');
  const lastCall = d.priorCalls.last === undefined || d.priorCalls.last === '' ? '' : d.priorCalls.last;
  if (lastCall && !validDate(lastCall)) return fail('This call card has a bad last-call date.');
  if (d.priorCalls.answered !== undefined && typeof d.priorCalls.answered !== 'boolean') return fail('This call card has a bad call record.');
  if (d.priorCalls.count === 0 && lastCall) return fail('This call card has a call date but no calls.');
  if (typeof d.preview !== 'boolean') return fail('This call card has a bad preview flag.');
  const today = new Date(now + 24 * 3600 * 1000).toISOString().slice(0, 10); // a day of slack for time zones
  const lastContact = d.lastContact === '' || d.lastContact === undefined ? '' : d.lastContact;
  if (lastContact && (!validDate(lastContact) || lastContact > today)) return fail('This call card has a bad last-contact date.');
  const nextFollowUp = d.nextFollowUp === '' || d.nextFollowUp === undefined ? '' : d.nextFollowUp;
  if (nextFollowUp && (!validDate(nextFollowUp) || nextFollowUp < '2020-01-01' || nextFollowUp > '2100-01-01')) return fail('This call card has a bad follow-up date.');
  for (const dt of [textOn, lastCall]) if (dt && dt > today) return fail('This call card has a date in the future.');

  // Text sent, calls made: they must agree with the opener (a call-back is not a follow-up text).
  const sent = d.priorText.sent;
  if (d.opener === 'follow_up' && !sent) return fail('This card says follow up on a text, but no text was sent. Copy it again from the call desk.');
  if (d.opener === 'callback' && (sent || d.priorCalls.count < 1)) return fail('This card says call back, but it shows a text or no earlier call. Copy it again from the call desk.');
  if (d.opener === 'first' && (sent || d.priorCalls.count > 0)) return fail('This card says first call, but it shows an earlier text or call. Copy it again from the call desk.');
  if ((d.status === 'texted' || d.status === 'replied') && !sent) return fail('This card says a text was sent, but it does not show one. Copy it again from the call desk.');
  if (d.status === 'called' && d.priorCalls.count < 1) return fail('This card says called, but shows no call. Copy it again from the call desk.');

  // 3. copiedAt: required, and not from the future.
  if (typeof d.copiedAt !== 'string' || !Number.isFinite(Date.parse(d.copiedAt))) return fail('This call card has no copy time. Press Copy for Cue again.');
  const copied = Date.parse(d.copiedAt);
  if (copied - now > FUTURE_MS) return fail('This card says it was copied in the future. Check this PC\'s clock, then copy a fresh card.');
  const warning = now - copied > STALE_MS ? 'This card is more than 12 hours old. Copy a fresh card before dialing.' : '';

  // 4. Free text: shown to the caller only. Bounded, scrubbed, never sent to a model.
  if (!Array.isArray(d.notes) || d.notes.length > 3) return fail('This call card has too many notes.');
  if (!Array.isArray(d.history) || d.history.length > 5) return fail('This call card has too much history.');
  const notes = []; const history = [];
  for (const n of d.notes) { const s = freeText(n, 200, phone); if (s === null) return fail('This call card has a bad note.'); if (s) notes.push(s); }
  for (const h of d.history) {
    if (!isObj(h)) return fail('This call card has a bad history entry.');
    if (h.date !== '' && h.date !== undefined && !validDate(h.date)) return fail('This call card has a bad history date.');
    const o = freeText(h.outcome === undefined ? '' : h.outcome, 40, phone), n = freeText(h.note === undefined ? '' : h.note, 120, phone);
    if (o === null || n === null) return fail('This call card has a bad history entry.');
    const line = [h.date || '', o, n].filter(Boolean).join(' - ');
    if (line) history.push(line);
  }

  // 5. What the model gets: structured facts and fixed sentences only.
  const kind = d.status === 'booked' ? 'booked' : d.status === 'replied' ? 'replied' : d.opener === 'follow_up' ? 'texted' : d.opener === 'callback' ? 'callback' : 'new';
  const extra = [];
  if (d.priorCalls.count > 0) extra.push(`Earlier calls to them: ${d.priorCalls.count}${lastCall ? `, the last on ${lastCall}` : ''}${d.priorCalls.answered === true ? ' (someone answered)' : d.priorCalls.answered === false ? ' (nobody answered)' : ''}.`);
  extra.push(sent ? `A text was sent${textOn ? ' on ' + textOn : ''}.` : 'No text has been sent to them.');
  if (lastContact) extra.push(`Last contact: ${lastContact}.`);
  if (nextFollowUp) extra.push(`Next follow-up was planned for: ${nextFollowUp}.`);
  const limits = [...new Set(d.limits)];
  if (limits.length) extra.push(`LIMITS for this call (obey them): ${limits.map((c) => LIMITS[c].say).join(' ')}`);

  const row = {
    source: 'card', id: `card-${slug(d.business) || 'x'}`, priority: 0,
    business: d.business, owner: contact, trade, city,
    rating: '', problem: '', review: '', video: '', page: d.preview ? 'ready' : '',
    status: '', kind, textedOn: kind === 'texted' ? textOn : '', reply: '',
    phone, limits, limitText: limits.map((c) => LIMITS[c].show), extra, warning,
    show: { notes, history }
  };

  // 6. Last guard: the phone and any "@" must not be in anything that is displayed or sent.
  const sendable = [row.business, row.owner, row.trade, row.city, ...extra].join('\n');
  const shown = [sendable, ...row.limitText, warning, ...notes, ...history].join('\n');
  if (shown.includes('@') || shown.replace(/\D/g, '').includes(phone)) return fail('This call card would show a phone number or e-mail address. Nothing was loaded.');
  return { ok: true, row, warning };
}

/** Does a limit on this card forbid this reply line? (the card's limits against a ready line or a coaching reply) */
function limitBlocks(row, line) {
  if (!row || !Array.isArray(row.limits)) return false;
  const s = String(line || '');
  return row.limits.some((c) => LIMITS[c] && LIMITS[c].block && LIMITS[c].block.test(s));
}

module.exports = { looksLikeCard, parseCard, unwrap, limitBlocks, MAX_RAW, SUPPORTED_V, STALE_MS, STOPS, LIMITS };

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
  no_text_if_unanswered: { show: 'Do not text if nobody answers', say: 'If nobody answers, do NOT offer to text them and do not say you will text.' },
  no_voicemail: { show: 'No voicemail', say: 'Do NOT leave a voicemail.' },
  no_video_offer: { show: 'Do not offer a video', say: 'Do NOT offer to send a video or a link.' },
  owner_only: { show: 'Talk to the owner only', say: 'Talk to the owner only. Do not pitch anyone else who answers.' }
};
const STATUSES = ['new', 'texted', 'replied', 'called', 'booked'];
const OPENERS = ['first', 'follow_up', 'callback'];
const RE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RE_NAME = /^[\p{L}\p{N} &'’.,\-–\/#()!+]+$/u;

/** Strip a BOM and a ```json fence, trim. */
function unwrap(text) {
  let t = String(text == null ? '' : text).replace(/^﻿/, '').trim();
  const fence = t.match(/^```[a-z]*\s*([\s\S]*?)\s*```$/i);
  if (fence) t = fence[1].trim();
  return t;
}

/** Quick test used to route a paste: is this clipboard text a call card (valid, invalid or oversized)? Only the start is read, so a huge paste costs nothing. */
function looksLikeCard(text) {
  const head = String(text == null ? '' : text).slice(0, 600).replace(/^[\s\uFEFF]+/, '').replace(/^```[a-z]*\s*/i, '');
  return /^\{\s*"cue"\s*:\s*"call-card"/.test(head) || (head.startsWith('{') && /"cue"\s*:\s*"call-card"/.test(head));
}

const fail = (error, extra) => ({ ok: false, error, ...(extra || {}) });
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const oneLine = (s) => String(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

function validDate(v) {
  if (typeof v !== 'string' || !RE_DATE.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Today's date (YYYY-MM-DD) in America/Chicago. */
function centralDate(ms) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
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
  for (const k of KEYS) if (!Object.prototype.hasOwnProperty.call(d, k)) return fail('This call card is missing a field. Copy it again from the call desk.');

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
  const exact = (o, keys) => isObj(o) && Object.keys(o).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
  const dateOrEmpty = (v) => v === '' || validDate(v);
  if (!exact(d.priorText, ['sent', 'on']) || typeof d.priorText.sent !== 'boolean' || typeof d.priorText.on !== 'string') return fail('This call card does not say clearly whether a text was sent.');
  const textOn = d.priorText.on;
  if (!dateOrEmpty(textOn)) return fail('This call card has a bad text date.');
  if (!d.priorText.sent && textOn) return fail('This call card has a text date but no text.');
  if (!exact(d.priorCalls, ['count', 'last', 'answered']) || !Number.isInteger(d.priorCalls.count) || d.priorCalls.count < 0 || d.priorCalls.count > 99) return fail('This call card has a bad call count.');
  const lastCall = d.priorCalls.last;
  if (typeof lastCall !== 'string' || !dateOrEmpty(lastCall)) return fail('This call card has a bad last-call date.');
  if (typeof d.priorCalls.answered !== 'boolean') return fail('This call card has a bad call record.');
  if (d.priorCalls.count === 0 && lastCall) return fail('This call card has a call date but no calls.');
  if (typeof d.preview !== 'boolean') return fail('This call card has a bad preview flag.');
  const today = centralDate(now); // "not in the future" is judged on the date in Chicago, where the calls are made
  if (typeof d.lastContact !== 'string' || !dateOrEmpty(d.lastContact) || d.lastContact > today) return fail('This call card has a bad last-contact date.');
  const lastContact = d.lastContact;
  if (typeof d.nextFollowUp !== 'string' || !dateOrEmpty(d.nextFollowUp) || (d.nextFollowUp && (d.nextFollowUp < '2020-01-01' || d.nextFollowUp > '2100-01-01'))) return fail('This call card has a bad follow-up date.');
  const nextFollowUp = d.nextFollowUp;
  for (const dt of [textOn, lastCall]) if (dt && dt > today) return fail('This call card has a date in the future.');

  // Text sent, calls made: they must agree with the opener (a call-back is not a follow-up text).
  const sent = d.priorText.sent;
  if (d.opener === 'follow_up' && !sent) return fail('This card says follow up on a text, but no text was sent. Copy it again from the call desk.');
  if (d.opener === 'callback' && (sent || d.priorCalls.count < 1)) return fail('This card says call back, but it shows a text or no earlier call. Copy it again from the call desk.');
  if (d.opener === 'first' && (sent || d.priorCalls.count > 0)) return fail('This card says first call, but it shows an earlier text or call. Copy it again from the call desk.');
  if ((d.status === 'texted' || d.status === 'replied') && !sent) return fail('This card says a text was sent, but it does not show one. Copy it again from the call desk.');
  if (d.status === 'called' && d.priorCalls.count < 1) return fail('This card says called, but shows no call. Copy it again from the call desk.');

  // 3. copiedAt: required, and not from the future.
  if (typeof d.copiedAt !== 'string' || !RE_ISO.test(d.copiedAt) || !validDate(d.copiedAt.slice(0, 10)) || !Number.isFinite(Date.parse(d.copiedAt))) return fail('This call card has no copy time. Press Copy for Cue again.');
  const copied = Date.parse(d.copiedAt);
  if (copied - now > FUTURE_MS) return fail('This card says it was copied in the future. Check this PC\'s clock, then copy a fresh card.', { code: 'stale' });
  const warning = now - copied > STALE_MS ? 'This card is more than 12 hours old. Copy a fresh card before dialing.' : '';

  // 4. Free text: shown to the caller only. Bounded, scrubbed, never sent to a model.
  if (!Array.isArray(d.notes) || d.notes.length > 3) return fail('This call card has too many notes.');
  if (!Array.isArray(d.history) || d.history.length > 5) return fail('This call card has too much history.');
  const notes = []; const history = [];
  for (const n of d.notes) { const s = freeText(n, 200, phone); if (s === null) return fail('This call card has a bad note.'); if (s) notes.push(s); }
  for (const h of d.history) {
    if (!exact(h, ['date', 'outcome', 'note'])) return fail('This call card has a bad history entry.');
    if (typeof h.date !== 'string' || !dateOrEmpty(h.date) || h.date > today) return fail('This call card has a bad history date.');
    const o = freeText(h.outcome, 40, phone), n = freeText(h.note, 120, phone);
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

// What a reply may not say, per limit. Wide on purpose: a held-back line costs a moment, a broken limit costs a prospect.
// (Words are matched as whole words or word starts, so "screencast", "screen-recording" and "videos" are all caught.)
const OFFER_VERB = '(?:send|sending|sent|share|sharing|shared|forward|email|e-?mail|mail|shoot|drop|show|showing|put together|record|film|make|made|walk(?:ing)? you through|give you a look)';
const MEDIA = '(?:video|vid\\b|clip|screen ?cast|screen[- ]?record|screen[- ]?shar|record(?:ing|ed)?|demo|walk[- ]?through|loom|youtube|vimeo|preview|mock[- ]?up|sample|link|url|attachment|footage|reel|tutorial|presentation|slides?|deck|webinar|page|site|website|web ?page|image|photo|picture|screenshot|pdf|brochure|case stud)';
const BLOCKS = {
  no_text_if_unanswered: /\b(text(?:s|ing|ed)?|sms|messag(?:e|es|ing)|msg|dm|whatsapp|imessage|e-?mail|drop you a (?:note|line)|send you (?:a |an |some )?(?:note|something|info|details|follow))/i,
  no_voicemail: /\b(voice ?mail|leave (?:you |them |him |her )?(?:a |another |my )?(?:message|msg|note|number|name)|mailbox|after the (?:beep|tone)|call (?:you )?back (?:later )?(?:at|on) )/i,
  no_video_offer: new RegExp(`\\b${MEDIA}|\\b${OFFER_VERB}\\b[^.?!]{0,60}\\b(?:you|over|along|ahead|it|them|one|something|a (?:quick|short|little))\\b`, 'i')
};
// The prospect must say it, and it latches for the rest of the call. Confirmed by: "this is him/her/me", "that's me", "I'm the owner",
// "<owner's name> speaking", "this is <owner's name>", or a bare "speaking" that is the WHOLE turn and answers the caller's question.
// "Jane speaking", "Speaking. He is out today", "this is Sam's assistant" and anything the caller says never confirm.
const OWNER_CONFIRMED = /\b(?:this is (?:him|her|me|he|she)\b|that'?s me|it'?s me|i'?m the owner(?![\p{L}]*['’]s)|i am the owner(?![\p{L}]*['’]s)|i own (?:it|this|the)|owner here|you'?ve got (?:him|her|me)|you have (?:him|her|me))/iu;
const BARE_SPEAKING = /^\s*(?:(?:yes|yeah|yep|yup|sure)[\s,.!]*)?(?:this is )?speaking\b/i;
// Only a DENIAL withdraws a confirmation. Questions and pauses ("what is this regarding", "hold on", "one moment") do not.
const ROLE = '(?:assistant|secretary|receptionist|office manager|manager|scheduler|daughter|son|wife|husband|brother|sister|mom|mother|dad|father|nephew|niece|cousin|employee|helper|intern)';
const INTRO = "(?:i'?m|i am|this is|it'?s|that'?s|speaking (?:is|with)|you(?:'ve| have) (?:got|reached))";
// Family and office roles deny only when they describe the SPEAKER ("I'm his son", "this is the assistant"); "my son runs the crew" does not.
const NOT_OWNER = new RegExp(`\\b(?:${INTRO} (?:(?:his|her|the|a|an|their|the owner(?:'|’)s|\\p{L}+['’]s) )?${ROLE}\\b|(?:his|her) ${ROLE} (?:is )?(?:speaking|here)\\b|take a message|leave a message|not (?:here|in|available)|isn'?t (?:here|in|available)|(?:he|she) is (?:not|out|busy|away|off|in a meeting)|(?:he|she)'?s (?:not|out|busy|away)|out (?:today|of (?:the )?office)|let me (?:get|grab|find|see if|check if|transfer|put you through to|connect you)\\b[^.?!]{0,12}\\b(?:him|her|them|the owner|(?:he|she|they)\\b)|let me (?:transfer|connect|put) you|the owner(?:'|’)s\\b|not the owner|isn'?t the owner)`, 'iu');
const NAME_STOP = new Set(['the','a','an','sorry','not','here','just','calling','sure','yes','yeah','hello','hi','this','that','what','who','it','me','him','her','speaking','good','fine','ok','okay','well','so','busy']);
const VOICEMAIL_HEARD = /\b(voice ?mail|voice messaging|leave (?:a |your )?(?:message|name)|after the (?:beep|tone)|mailbox|not available (?:right now|to take)|not able to take (?:your|the|any) call|can'?t (?:come|get) to the phone|record your message|you(?:'re| are) calling (?:is )?(?:currently |temporarily )?unavailable|(?:closed|office is closed) (?:right )?now|we(?:'re| are) (?:currently )?closed)\b/i;

function themTurns(turns) { return (Array.isArray(turns) ? turns : []).filter((t) => t && t.channel === 'them' && !t.practice); }

/** What the call looks like now (turns = this call only): a voicemail greeting, the PROSPECT confirming they are the owner (latched), anyone answered. */
function callState(turns, row) {
  const all = (Array.isArray(turns) ? turns : []).filter((t) => t && !t.practice && t.text);
  const ownerFull = row && row.owner ? String(row.owner) : '';
  const owner = ownerFull.replace(/[^\p{L}]/gu, '');
  const toks = ownerFull.split(/\s+/).map((w) => w.replace(/[^\p{L}]/gu, '').toLowerCase()).filter(Boolean);
  const named = owner ? new RegExp(`(?:\\b(?:this is|it'?s|i'?m|i am) ${toks[0]}(?:\\s+${toks.slice(1).join('\\s+')})?(?![\\p{L}'’])(?!(?:\\s+[\\p{L}'’-]+?)?['’]s\\b)|(?:^|[.!?,]\\s*)${toks[0]}(?:\\s+${toks.slice(1).join('\\s+')})?\\s+(?:speaking|here)\\b)`, 'iu') : null;
  const denied = toks.length ? new RegExp(`\\b(?:(?:i'?m|i am|this is|it'?s|that'?s) not|(?:this|it|that) (?:is not|isn'?t|wasn'?t)|not) (?:${toks.join('|')})\\b`, 'iu') : null;
  // a call-turn of ours that asked for the named owner (or "the owner") is what makes a bare "speaking" an answer
  const asked = (t) => !!t && t.channel === 'you' && (toks.length ? new RegExp(`\\b(?:${toks.join('|')})\\b`, 'iu').test(t.text) || /\bowner\b/i.test(t.text) : /\bowner\b/i.test(t.text)) &&
    /(?:\b(?:speak|talk|spoke) (?:to|with)|\bis\b[^.?!]{0,40}\b(?:there|in|available|around)\b|\b(?:ask(?:ing)? for|looking for|reach|get)\b|\bmay i\b|\bcould i\b|\bcan i\b)/i.test(t.text);
  // a name that is not the owner's, given as who is on the phone ("this is Jane", "speaking with Jane", "Jane speaking")
  const other = (sent) => {
    const re = /(?:\b(?:[Tt]his is|[Ii]t(?:'|’)?s|[Ii](?:'|’)?m|[Ii] am|[Ss]peaking (?:with|to)|[Mm]y name is|[Nn]ame(?:'|’)s)|(?:^|[.!?]\s*))\s*([\p{Lu}][\p{L}'’-]*)(?:\s+speaking\b)?/gu;
    let m;
    while ((m = re.exec(sent))) {
      const w = m[1].toLowerCase();
      const isSpeaking = /^\s*speaking\b/i.test(sent.slice(m.index + m[0].length - 'speaking'.length - 1)) || /\s+speaking\b/i.test(m[0]);
      const lead = /^(?:[.!?]\s*)?$/.test(m[0].slice(0, m[0].length - m[1].length).trim()) || m[0].slice(0, m[0].length - m[1].length).trim() === '';
      if (lead && !isSpeaking) continue; // a capitalised first word of a sentence is only a name when followed by "speaking"
      if (NAME_STOP.has(w) || toks.includes(w.replace(/['’]s$/, ''))) continue;
      return true;
    }
    return false;
  };
  // the owner is said to be away in the same breath ("Speaking. Sam is out right now", "He is on a job")
  const ABSENT = /\b(?:out|at lunch|on (?:a|the) (?:job|roof|site|call)|in the (?:shop|field|yard)|unavailable|busy|away|off today|in a meeting|with a customer|gone|on vacation|not (?:in|here|available))\b/i;
  // a bare "speaking" confirms only when nothing else in the turn talks ABOUT the owner ("Sam will call you back", "I work for Sam", "he's on the phone")
  const AWAY_TALK = new RegExp(`\\b(?:${toks.length ? toks.join('|') + '|' : ''}he|she|him|her|his|they|them|the owner|boss|owner)\\b`, 'iu');
  // the speaker naming themselves as the owner is not talk ABOUT him: "It is Sam, who is this?", "Sam Rivera, owner", "Speaking Sam"
  const T = toks.length ? toks.join('|') : '(?!)';
  const NOT_LAST = '(?!(?:he|she|they|him|her|his|is|was|will|who|and|but)\\b)';
  const NOT_POSS = '(?![\'\u2019]s\\b|\\s+(?:jr|sr|junior|senior|ii|iii)\\b)'; // "Sam's assistant" is staff, not the owner
  // one word of a name: O'Brien and Smith-Jones are one word, "Rivera's" is not (a possessive means a staff member, not the owner)
  const NAME_WORD = `(?:\\p{L}+(?:['’-](?!s\\b)\\p{L}+)*)(?!\\p{L}|['’-]\\p{L})(?!['’]s\\b)`;
  const MORE = `(?:\\s+${NOT_LAST}${NAME_WORD}){0,2}`; // up to two more name words: "Sam Rivera", "Ana Marie Cruz"
  const SELF_INTRO = new RegExp(`(?:\\b(?:this is|it(?:'|’)?s|it is|i(?:'|’)?m|i am)\\s+(?:${T})${NOT_POSS}${MORE}|\\b(?:${T})${NOT_POSS}${MORE}\\s*,?\\s*(?:the\\s+)?owner\\b|\\bspeaking[,\\s]+(?:${T})${NOT_POSS}${MORE})`, 'giu');
  const ownerRe = toks.length ? new RegExp(`\\b(?:${toks.join('|')}|he|she|they|the owner)\\b`, 'iu') : /\b(?:he|she|they|the owner)\b/i;
  const absent = (sent) => ABSENT.test(sent) && ownerRe.test(sent);
  // "Speaking, Jane here", "Speaking, Jane.", "speaking, this is jane": a name after "speaking" or before "here" that is not the owner's
  const FILL = new Set(['how','what','who','can','may','could','please','sir','ma','madam','yes','yeah','yep','sure','go','ahead','and','but','so','i','we','it','is','this','that','the','a','um','uh','hello','hi','thanks','thank','of','with','to','you','right','still','now','just','not','he','she','they','owner','him','her','me','about','regarding','for','where','when','why','there','here','no','sorry','ok','okay','fine','good','busy','correct','speaking','my','our','your','really','actually','very','are','do','does','did','will','would','should','if','as','at','on','in','by','from','one','two','hold','wait','listening','go','talk','tell','what\'s','who\'s','how\'s','i\'m','it\'s','that\'s']);
  const lowerOther = (sent) => {
    let m;
    const chk = (w) => { w = (w || '').toLowerCase(); return !!w && !FILL.has(w) && !toks.includes(w.replace(/['’]s$/, '')); };
    if ((m = /\bspeaking[,\s]+(?:this is\s+|it(?:'|’)?s\s+)?(\p{L}[\p{L}'’-]*)/iu.exec(sent)) && chk(m[1])) return true;
    if ((m = /\bthis is\s+(\p{L}[\p{L}'’-]*)/iu.exec(sent)) && chk(m[1]) && !/^(?:him|her|me|he|she|the|a|an|about|regarding|for|what|who|not|just|so|very|my|our|your|really|actually|where|when|why|how|there|here|no|yes)$/i.test(m[1])) return true;
    if ((m = /(?:^|[.!?,]\s*)(\p{L}[\p{L}'’-]*)\s+here\b/iu.exec(sent)) && chk(m[1])) return true;
    if ((m = /(?:^|[.!?]\s*)(\p{Lu}[\p{L}'’-]*)(?:\s+\p{Lu}[\p{L}'’-]*){1,2}\s+(?:speaking|here)\b/u.exec(sent)) && chk(m[1])) return true;
    return false;
  };
  let confirmed = false;
  all.forEach((t, i) => {
    if (t.channel !== 'them') return;
    const prev = all[i - 1];
    // sentence by sentence: the last decisive sentence wins; a denial withdraws, a confirmation sets, anything else leaves it as it was.
    // the WHOLE answer is checked for a conflicting name first: "Speaking, this is Jane" is not the owner.
    const sents = String(t.text).split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
    sents.forEach((sent, k) => {
      if (NOT_OWNER.test(sent) || (denied && denied.test(sent)) || other(sent) || lowerOther(sent) || absent(sent)) { confirmed = false; return; }
      if (OWNER_CONFIRMED.test(sent) || (named && named.test(sent)) || (k === 0 && BARE_SPEAKING.test(sent) && asked(prev) && !AWAY_TALK.test(String(t.text).replace(/(\p{L})['\u2019](?!s\b)(?=\p{L})/gu, '$1').replace(SELF_INTRO, ' ').replace(/^\s*(?:(?:yes|yeah|yep|yup|sure)[\s,.!]*)?(?:this is )?speaking\b/i, '')))) confirmed = true;
    });
    // a conflicting name anywhere in the turn locks it, even after a confirming sentence
    if (confirmed && sents.some((s) => other(s) || lowerOther(s))) confirmed = false;
  });
  const them = themTurns(all);
  return { answered: them.length > 0, voicemail: VOICEMAIL_HEARD.test(them.slice(-4).map((t) => t.text).join(' ')), ownerConfirmed: confirmed };
}

/** A fixed line (never from a model) when a limit decides the moment: nobody there, a voicemail, or a gatekeeper who is not the owner yet. Null = no such moment. */
function gateReply(row, turns) {
  if (!row || !Array.isArray(row.limits) || !row.limits.length) return null;
  const has = (c) => row.limits.includes(c);
  const st = callState(turns, row);
  if ((!st.answered || st.voicemail) && (has('no_voicemail') || has('no_text_if_unanswered'))) {
    return has('no_voicemail') ? 'No one to talk to. Do NOT leave a voicemail. Hang up.' : 'No one to talk to. Do NOT offer or send a text. Hang up.';
  }
  if (has('owner_only') && !st.ownerConfirmed) return `Ask for ${row.owner || 'the owner'} and wait. Say nothing about why you are calling until the owner is on.`;
  return null;
}

/** Does a limit on this card forbid this reply line? (the card's limits against a ready line or a coaching reply) */
function limitBlocks(row, line) {
  if (!row || !Array.isArray(row.limits)) return false;
  const s = String(line || '');
  return row.limits.some((c) => BLOCKS[c] && BLOCKS[c].test(s));
}

/** The line shown on a limited card when no built-in line fits. Fixed text: a limited call never shows free model text. */
const NO_LINE = 'No ready line for that. Answer briefly in your own words, and make no offers: this card has limits (see red).';
const SAFE_LINE = 'Understood. Can I ask you one quick question?';
/** The COMPLETE reply, checked: the reply itself when it breaks no limit, else a safe line. Returns {text, held}. */
function limitedReply(row, text, turns) {
  const gate = gateReply(row, turns);
  if (gate) return { text: gate, held: true };
  const t = String(text || '').trim();
  if (!t) return { text: SAFE_LINE, held: true }; // nothing to show is never a blank line
  // a limited call gets short spoken lines only: a long reply has more room for an offer the rules do not know
  if (limitBlocks(row, t) || t.length > 240 || (t.match(/[.?!](\s|$)/g) || []).length > 3) return { text: SAFE_LINE, held: true };
  return { text: t, held: false };
}

module.exports = { looksLikeCard, parseCard, unwrap, limitBlocks, limitedReply, gateReply, callState, NO_LINE, VOICEMAIL_HEARD, MAX_RAW, SUPPORTED_V, STALE_MS, STOPS, LIMITS };

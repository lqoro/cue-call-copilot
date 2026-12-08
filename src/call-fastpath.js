// call-fastpath.js — instant lines for the most common cold-call moments.
// When the customer's last line clearly matches ONE known objection, Cue shows
// the ready line from the imported profile pack at once (no model call, ~0 ms) instead of
// waiting ~1 s for the model. Anything unclear, long or mixed goes to the model.
// Without a profile pack there are no lines, so the model answers everything.
// The lines must stay the same as the objections in the pack's brief.

const { currentCall } = require('./call-mode');
const { PATTERNS } = require('./call-patterns');
const { fillSlots } = require('./call-slots');
const edition = require('./edition');
const { applyCaller, callerName } = require('./caller');
const { walkthroughReply } = require('./call-walkthrough');
// The lines to say come from the imported profile pack (src/profile-pack.js).
const LINES = (edition.pack && edition.pack.lines) || {};
const FOLLOWUP_LINES = (edition.pack && edition.pack.followupLines) || {};

const MAX_WORDS = 25;

// The pack's fast-path switches, compiled once per pack (all patterns are case-insensitive).
const cfgCache = new WeakMap();
function cfgOf(ed) {
  const pack = (ed && ed.pack) || edition.pack; // a test edition without a pack falls back to the installed one
  if (!pack || !pack.fastpath) return {};
  if (!cfgCache.has(pack)) {
    const f = pack.fastpath, c = { jobValueMin: Number.isFinite(f.jobValueMin) ? f.jobValueMin : 0 };
    for (const k of ['businessWords', 'priceFloorOffered', 'priceQuoted', 'priceHeld', 'jobValueAsk', 'jobWordFrom']) if (f[k]) c[k] = new RegExp(k === 'businessWords' ? '^(?:' + f[k] + ')$' : f[k], 'i');
    cfgCache.set(pack, c);
  }
  return cfgCache.get(pack);
}




// A line that says work is slow is the opposite of "we have enough work": let the model answer.
const SLOW = /\b(slow|dead|dried up|not enough|need more|could use more|quiet)\b/;
// "We don't have a website" / "our site is down" is not "we already have one".
const NO_GOOD_SITE = /\b(don'?t|do not|never|no longer|doesn'?t|not)\b.{0,15}\b(have|got|work|working|load)|\b(down|broken|old|outdated|expired|crashed|need a new)\b/;

const words = (s) => String(s || '').split(/\s+/).filter(Boolean).length;
const said = (turns, who, re) => turns.some((t) => t.channel === who && re.test(String(t.text || '').toLowerCase()));

/**
 * @param {Array<{channel:'you'|'them', text:string}>} transcript
 * @returns {{id:string, text:string}|null} an instant line, or null when the model should answer.
 */
// "Didn't see it" only means something on a follow-up call.
const NOT_SEEN = /\b((didn'?t|did not|haven'?t|have not|never) (see|get|got|receive|received|look at|watch|open) (it|that|the (video|text|message)|your (video|text|message)|any (video|text|message))|what video|no,? i didn'?t (see|get|get it))\b/;
const VOICEMAIL = /\b(leave (a|your) message|after the (tone|beep)|not available|voice ?mail|mailbox|can'?t come to the phone|press (1|one|pound))\b/;
const lastYou = (turns) => { for (let i = turns.length - 1; i >= 0; i--) if (turns[i].channel === 'you') return String(turns[i].text || ''); return ''; };
// "twelve thousand", "12k", "$12,000", "around 8 grand", "five or six thousand": the largest amount said, in dollars; null when none.
const NUM_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50 };
function jobAmount(text) {
  const t = String(text).toLowerCase().replace(/(\d),(\d{3})/g, '$1$2');
  const out = [];
  for (const m of t.matchAll(/\$?\s?(\d+(?:\.\d+)?)\s?(k|thousand|grand|g)?\b/g)) { const n = Number(m[1]); out.push(m[2] ? n * 1000 : n); }
  for (const m of t.matchAll(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty)\s+(thousand|grand)\b/g)) out.push(NUM_WORDS[m[1]] * 1000);
  const big = out.filter((n) => n >= 100);
  return big.length ? Math.max(...big) : null;
}
const isFollowUp = (callList) => /\bfollow-?up calls?\b/i.test(String(callList || ''));
// "Yeah, this is Ron" / "Acme Roofing, Ron speaking" -> Ron
// A person's first name only: "this is Ron" yes, "this is Acme Roofing" (a business) no.
const BUSINESS_WORDS = ['Services', 'Service', 'Company', 'Co', 'Inc', 'LLC', 'The', 'Construction', 'Contracting', 'Repair', 'Group'];
const pickupName = (text, ed) => { const m = String(text).match(/\b(?:this is|it'?s) ([A-Z][a-z]+)(?!\s+[A-Z])\b|\b([A-Z][a-z]+) speaking\b/); const n = m && (m[1] || m[2]); const extra = cfgOf(ed).businessWords; return n && n !== callerName(ed) && !BUSINESS_WORDS.includes(n) && !(extra && extra.test(n)) ? n : null; };

function fastReply(transcript, opts = {}) {
  const r = fastReplyRaw(transcript, opts, { LINES, FOLLOWUP_LINES }, edition);
  return r ? { ...r, text: applyCaller(fillSlots(r.text, opts.now || Date.now())) } : r;
}

// Same logic with another line set / edition (tests of a handover build, which the module-level build.json decides).
function fastReplyWith(set, ed, transcript, opts = {}) {
  const r = fastReplyRaw(transcript, opts, set, ed);
  return r ? { ...r, text: applyCaller(fillSlots(r.text, opts.now || Date.now(), opts.schedule), ed) } : r;
}

function fastReplyRaw(transcript, opts, { LINES, FOLLOWUP_LINES }, ed) {
  const followUp = isFollowUp(opts.callList);
  // Only this call: an earlier dial's price or "busy" must not leak into this one.
  const turns = currentCall(Array.isArray(transcript) ? transcript.filter((t) => t && t.text) : []);
  const last = turns[turns.length - 1];
  if (!last || last.channel !== 'them') return null;
  const text = String(last.text).toLowerCase();
  if (VOICEMAIL.test(text)) return null; // a recording gets no pitch

  // A stop always wins, whatever else was said.
  if (PATTERNS.stop.test(text)) return { id: 'stop', text: LINES.stop };

  // The booked walkthrough call: only its own lines, none of the cold-call ones (src/call-walkthrough.js).
  if (opts.walkthrough) return walkthroughReply(turns, LINES, { jobAmount, jobMin: 2500 });

  if (words(text) > MAX_WORDS) return null;

  // I asked what a typical job is worth and they named it: the pack's "jobValue" line. A small job (under the pack's minimum)
  // or no clear number goes to the model, whose brief says what to do.
  const cfg = cfgOf(ed);
  if (LINES.jobValue && cfg.jobValueAsk && lastYou(turns) && cfg.jobValueAsk.test(lastYou(turns))) {
    const v = jobAmount(text);
    if (v != null && v >= cfg.jobValueMin && !PATTERNS.priceObjection.test(text) && !PATTERNS.notInterested.test(text)) {
      const word = cfg.jobWordFrom ? (String(opts.callList || '').match(cfg.jobWordFrom) || [])[1] : '';
      return { id: 'jobValue', text: word && LINES.jobValueWord ? LINES.jobValueWord.replace('{jobWord}', word) : LINES.jobValue };
    }
  }
  const hits = Object.keys(PATTERNS).filter((k) => k !== 'stop' && !(k === 'textCampaign' && !followUp) && PATTERNS[k].test(text))
    .filter((k) => !((k === 'bookedOut' || k === 'referrals') && SLOW.test(text)) && !(k === 'hasSite' && NO_GOOD_SITE.test(text)));

  // Pickup: they answered and I haven't said anything yet. "Who's this?" on pickup
  // is just a hello; a real objection (busy, not interested) gets its own line.
  const youSpoke = turns.some((t) => t.channel === 'you');
  if (!youSpoke) {
    const objections = hits.filter((k) => k !== 'whoIsThis');
    if (objections.length === 0) {
      if (words(text) > 15) return null;
      const name = pickupName(last.text, ed);
      if (!followUp) return { id: 'pickup', text: LINES.pickup }; // cold: confirm the owner first, whoever answered
      return { id: 'pickupFollowUp', text: `${name ? `Hey ${name}, t` : 'Hey, is this the owner? T'}${LINES.pickupFollowUp.slice(1)}` };
    }
  }

  if (followUp && NOT_SEEN.test(text) && !hits.length) return { id: 'notSeen', text: LINES.notSeen };

  // Price pushback outranks "how much" in the same line ("how much? that's a lot").
  const resolved = hits.includes('priceObjection') ? hits.filter((k) => k !== 'howMuch') : hits;
  if (resolved.length !== 1) return null;
  const kind = resolved[0];

  if (kind === 'priceObjection') {
    const offeredFloor = !!cfg.priceFloorOffered && said(turns, 'you', cfg.priceFloorOffered);
    if (offeredFloor && LINES.tooMuch3) return { id: 'tooMuch3', text: followUp && FOLLOWUP_LINES.tooMuch3 ? FOLLOWUP_LINES.tooMuch3 : LINES.tooMuch3 };
    const earlierPushback = turns.slice(0, -1).some((t) => t.channel === 'them' && PATTERNS.priceObjection.test(String(t.text).toLowerCase()));
    const quotedPrice = !!cfg.priceQuoted && said(turns, 'you', cfg.priceQuoted);
    // Hold the full price once; drop to the lowest price only on a second pushback.
    if (LINES.tooMuch2 && (earlierPushback || (quotedPrice && cfg.priceHeld && said(turns, 'you', cfg.priceHeld)))) return { id: 'tooMuch2', text: LINES.tooMuch2 };
    return LINES.tooMuch1 ? { id: 'tooMuch1', text: LINES.tooMuch1 } : null;
  }
  // Kinds without a ready line (e.g. 'already have someone' needs their one issue) go to the model.
  if (followUp && FOLLOWUP_LINES[kind]) return { id: kind, text: FOLLOWUP_LINES[kind] };
  return LINES[kind] ? { id: kind, text: LINES[kind] } : null;
}

module.exports = { jobAmount, fastReply, fastReplyWith, LINES, FOLLOWUP_LINES, PATTERNS };

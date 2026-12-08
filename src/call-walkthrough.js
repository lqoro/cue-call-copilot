// call-walkthrough.js — the instant lines of the booked 15-minute WALKTHROUGH call. A walkthrough is a
// different call from the cold call: the owner already agreed to look, I show the page, ask questions, say the
// price once and ask for the deposit. In this mode NONE of the cold-call instant lines run ("Hey, is this the
// owner?", the referral line, the partner line...). Only the lines below fire, and only when the owner's last
// line clearly matches; everything else goes to the model, which follows the WALKTHROUGH section of the brief.
//
// Lines used (from the profile): walkFrame, walkClose, thinkAbout, thinkLater, gatekeeper, cantAnswer,
// walkNoPromise (when they say they are losing money), walkMean + walkMean2 (else the two parts of tooMuch1, split at " ... "), jobValue.

const { PATTERNS } = require('./call-patterns');

const THINK = /\b(let me think|i'?ll think|i will think|think (about|it over)|sleep on it|give me (a )?(day|couple|few|some time)|let me (mull|ponder))\b/;
// A third person answers: the owner's wife, an assistant, "he's on a roof", "who's calling", "can I take a message".
const GATEKEEPER = /\b((his|her|the owner'?s|[a-z]+'s) (wife|husband|assistant|secretary|office|receptionist|dispatcher)|(he|she|the owner|the boss)('?s| is) (not (here|in|available)|out|on (a|the) (roof|job|site)|busy|unavailable|in a meeting|with a customer)|can i take a message|may i ask who|who'?s calling|is (he|she) expecting|what'?s this (about|regarding))\b/;
// Questions I cannot answer on my own: money back, tax, legal, warranty.
const CANT_ANSWER = /\b(refunds?|money back|get (my|our) money|taxes|tax[- ]deduct\w*|write[- ]?off|deductible|legal(ly)?|lawyer|attorney|liabilit\w*|warrant(y|ies)|charge ?back|dispute|sue)\b/;
// "A bit much" / "that's pricey" said about the price I just gave.
const BIT_MUCH = /\b(a bit much|bit much|bit steep|kind of steep|pretty steep|pricey|a lot of money)\b/;
const LOSING = /\b(losing|lose|lost|missing out|leaving)\b.{0,50}\b(money|grand|k\b|thousand|jobs?|work|business|\$\s?\d)/;
const WORDS_MAX = 40;

const words = (s) => String(s || '').split(/\s+/).filter(Boolean).length;
const youLast = (turns) => { for (let i = turns.length - 1; i >= 0; i--) if (turns[i].channel === 'you') return String(turns[i].text || '').toLowerCase(); return ''; };
const youSaid = (turns, re) => turns.some((t) => t.channel === 'you' && re.test(String(t.text || '').toLowerCase()));
const part = (line, i) => { const s = String(line || '').split(/\s*\.\.\.\s*/); return (s[i] || s[0] || '').trim(); };

/**
 * @param turns   this call's turns, last one from the owner
 * @param LINES   the profile's instant lines
 * @param helpers { jobAmount, jobMin, stop }  from call-fastpath
 * @returns {{id:string,text:string}|null}
 */
function walkthroughReply(turns, LINES, { jobAmount, jobMin = 2500 } = {}) {
  const last = turns[turns.length - 1];
  if (!last || last.channel !== 'them') return null;
  const text = String(last.text || '').toLowerCase();
  const n = words(text);
  const prevYou = youLast(turns);
  const youSpoke = turns.some((t) => t.channel === 'you');

  // 1. A gatekeeper answers instead of the owner.
  if (LINES.gatekeeper && GATEKEEPER.test(text) && n <= WORDS_MAX && !youSaid(turns, /\bwho am i speaking with\b/)) return { id: 'gatekeeper', text: LINES.gatekeeper };
  if (n > WORDS_MAX) return null;

  // 2. "Let me think about it" -> "What part?"; their answer to that -> a set callback time, never a link.
  if (LINES.thinkAbout && THINK.test(text) && !/\bwhat part\b/.test(prevYou)) return { id: 'thinkAbout', text: LINES.thinkAbout };
  if (LINES.thinkLater && /\bwhat part\b/.test(prevYou) && !/\?\s*$/.test(text)) return { id: 'thinkLater', text: String(LINES.thinkLater).replace(/\[day\] at \[time\]/g, '[time A]') };

  // 3. A question I cannot answer (refund, tax, legal): never guess.
  if (LINES.cantAnswer && CANT_ANSWER.test(text)) return { id: 'cantAnswer', text: LINES.cantAnswer };

  const mean = LINES.walkMean || part(LINES.tooMuch1, 0), mean2 = LINES.walkMean2 || part(LINES.tooMuch1, 1);
  // 4. The price pushback: first "what do you mean?", then the job-value question; once they name a job value, the deposit ask.
  const pushback = PATTERNS.priceObjection.test(text) || BIT_MUCH.test(text);
  if (mean && pushback && !PATTERNS.stop.test(text) && youSaid(turns, /\$\s?\d|a thousand|one thousand|half is up front|up front/)) {
    if (/what do you mean/.test(prevYou) || youSaid(turns, /what do you mean/)) return null; // second pushback: the model, not a repeat
    return { id: 'walkMean', text: mean };
  }
  if (mean && /what do you mean/.test(prevYou) && !pushback) return { id: 'walkMean2', text: mean2 };
  const priceSaid = youSaid(turns, /\$\s?\d|a thousand|one thousand|half is up front|up front/);
  if (LINES.walkClose && jobAmount && priceSaid && /typical (job|[a-z]+ job)|worth to you/.test(prevYou)) {
    const v = jobAmount(text);
    if (v != null && v >= jobMin) return { id: 'walkClose', text: `${LINES.jobValue ? String(LINES.jobValue).split(/(?<=[.?!])\s+/)[0] + ' ' : ''}${LINES.walkClose}` };
  }

  // 4b. They say they are losing money / jobs: never agree, never multiply their numbers.
  if (LINES.walkNoPromise && LOSING.test(text)) return { id: 'walkNoPromise', text: LINES.walkNoPromise };

  // 5. The owner's first words, before I said anything: the frame, and who else decides.
  if (!youSpoke && LINES.walkFrame && n <= 25 && !PATTERNS.notInterested.test(text) && !PATTERNS.busy.test(text) && !PATTERNS.whoIsThis.test(text)) {
    return { id: 'walkFrame', text: `Thanks for hopping on. ${LINES.walkFrame}` };
  }
  return null;
}

module.exports = { walkthroughReply, GATEKEEPER, CANT_ANSWER, THINK };

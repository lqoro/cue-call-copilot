// note-scrub.js — takes numbers and contact details out of text that is written into call notes
// (phone numbers, long digit runs, e-mail addresses). Prices ("$1,200") and short numbers
// (times, "15 minutes") stay: they carry meaning and identify nobody.

const PRICE = /\$\s?\d[\d,]*(?:\.\d+)?/g;

function scrubText(value) {
  let t = String(value == null ? '' : value);
  const kept = [];
  t = t.replace(PRICE, (m) => { kept.push(m); return `\u0001${kept.length - 1}\u0001`; });
  t = t.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]');
  t = t.replace(/\+?\d[\d\s().-]{6,}\d/g, '[number]');
  t = t.replace(/\b\d{4,}\b/g, '[number]');
  return t.replace(/\u0001(\d+)\u0001/g, (_, i) => kept[Number(i)]);
}

/** Deep copy of a record with every string scrubbed (keys are kept). */
function scrubRecord(value) {
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) return value.map(scrubRecord);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubRecord(v)]));
  return value;
}


// ---- Contact details only: for text that goes to a model or into the readable local notes. Typed or spoken, also said in pieces.
// Robust over clever: EVERY run of 3 or more digits is masked (typed "2025550101", "202-555-0101", spoken "two zero two five five five",
// "double five", a read-back "202? 555? 0101"), so a number cut into pieces, with a filler between, cannot be put back together.
// Kept: prices ("$1,200"), ISO dates, a lone year, and short numbers (times, "15 minutes", "3 trucks").
// And when one speaker's digits within 60 seconds add up to 7 or more, every digit in that window is masked too (pieces of 1 or 2).
const DW = 'zero|oh|o|one|two|three|four|five|six|seven|eight|nine|double|triple';
const SEP = '[\\s,.?!()\\-]+';
const DIGIT_TOKEN = `(?:\\b(?:${DW})\\b|\\d+)`;
const DIGIT_RUN = new RegExp(`${DIGIT_TOKEN}(?:${SEP}${DIGIT_TOKEN})*`, 'gi');
const WORD_VAL = { zero: 1, oh: 1, o: 1, one: 1, two: 1, three: 1, four: 1, five: 1, six: 1, seven: 1, eight: 1, nine: 1, double: 1, triple: 2 };
// Money and volume stay only with real price or count words: $, dollars/bucks/grand/k, "2,500 a job", or a count of jobs/trucks. A bare thousands-comma number is NOT enough ("2,025,550,101").
// A phone cue ("my phone number is", "call me at", "my cell") before a number overrides all of that.
const MONEY = /\b\d[\d,]*(?:\.\d+)?\s*(?:dollars?|bucks?|grand|k)\b|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\s+(?:a|per|each|every)\s+(?:job|roof|year|month|week|day|install|estimate|customer|lead)\b|\b\d+\s+(?:jobs?|trucks?|crews?|customers?|clients?|leads?|employees|guys|techs?|roofs?|estimates?|installs?)\b(?:\s+(?:a|per|each|every)\s+(?:year|month|week|day))?/gi;
const PROTECT = [PRICE, /\b\d{4}-\d{2}-\d{2}\b/g, MONEY];
const WINDOW_MS = 60000;
const tokensOf = (run) => run.split(new RegExp(SEP)).filter(Boolean);
const isWord = (tok) => !/^\d+$/.test(tok);
const digitsIn = (run) => tokensOf(run).reduce((n, tok) => n + (isWord(tok) ? (WORD_VAL[tok.toLowerCase()] || 0) : tok.length), 0);
// A run made only of the little words ("one of", "oh", "two") is language, not a number, unless it is 3 or more words in a row.
const wordsOnlyShort = (run) => { const t = tokensOf(run); return t.every(isWord) && t.length < 3; };
const isYear = (run) => /^(?:19|20)\d{2}$/.test(run.trim());

// E-mail: typed (with an at sign), or said: "sam at example dot com", "first dot last at service dot example dot co dot uk", "s a m at x dot xyz".
// The local part takes repeated "word dot|underscore|dash word"; the domain takes ANY labels after "dot"; no fixed list of endings.
const W = '[A-Za-z0-9_+-]+';
const JOIN = '(?:dot|period|underscore|dash|hyphen)';
const SPELL = (n) => `(?:(?:\\b[A-Za-z0-9]\\b[\\s,.-]+){${n},}\\b[A-Za-z0-9]\\b)`; // spelled out: "e x a m p l e"
const LABEL = `(?:${SPELL(2)}|${W})`; // "example" or spelled "e x a m p l e"
const DOMAIN = `${LABEL}(?:\\s+(?:dash|hyphen|underscore)\\s+${LABEL})*`;
// after an "at": a label of even one or two spelled letters ("h p dot com"); local part: words or spelled letters joined by dot/underscore/dash
const LABEL_AT = `(?:${SPELL(1)}|${W})`;
const DOMAIN_AT = `${LABEL_AT}(?:\\s+(?:dash|hyphen|underscore)\\s+${LABEL_AT})*`;
const SAID_SEG = `(?:${SPELL(1)}|${W})`;
const SAID_LOCAL = `${SAID_SEG}(?:\\s+${JOIN}\\s+${SAID_SEG})*`;
const EMAIL_PATTERNS = [
  /[\w.+-]+\s*(?:@|\(at\)|\[at\])\s*[\w-]+(?:\s*(?:\.|\(dot\)|\[dot\])\s*[\w-]+)*/gi,
  new RegExp(`${SAID_LOCAL}\\s+at\\s+(?:${W}\\s+){0,4}${DOMAIN_AT}(?:\\s+(?:dot|period)\\s+${DOMAIN_AT})+`, 'gi'),
  new RegExp(`\\b${DOMAIN}(?:\\s+(?:dot|period)\\s+${DOMAIN}){1,}\\b`, 'gi') // "first dot last", "example dash roofing dot com": any "dot <word>" chain
];
// "dot" chains are mostly addresses ("sam dot roofing"); plain talk about a "dot" is rare in a sales call.

// A phone cue before a number: the number is masked even when it looks like a price or a count.
const PHONE_CUE = /\b(?:(?:phone|cell|mobile|telephone|fax|direct line|digits)(?:\s*(?:number|no\.?|#))?|(?:my |our |the |a )?number|(?:call|text|reach|ring|page) (?:me|us|him|her|them)(?: (?:at|on))?)\b(?:\s+(?:is|are|at|on)\b)?[\s:,-]*(\d[\d,.\s()-]*\d)/gi;

/** The [start,end,label] spans of contact details in one string. */
function contactSpans(t) {
  const spans = [];
  const prot = [];
  for (const re of PROTECT) for (const m of t.matchAll(re)) prot.push([m.index, m.index + m[0].length]);
  const hits = (a, b) => prot.some(([x, y]) => a < y && b > x);
  for (const re of EMAIL_PATTERNS) for (const m of t.matchAll(re)) spans.push([m.index, m.index + m[0].length, '[email]']);
  for (const m of t.matchAll(PHONE_CUE)) { const num = m[1]; if (num.replace(/\D/g, '').length >= 7) { const a = m.index + m[0].length - num.length; spans.push([a, a + num.length, '[number]']); } }
  for (const m of t.matchAll(DIGIT_RUN)) {
    const run = m[0];
    if (isYear(run) || wordsOnlyShort(run) || digitsIn(run) < 3) continue;
    let a = m.index; const end = m.index + run.length;
    const inside = prot.filter(([x, y]) => x < end && y > a).sort((p, q) => p[0] - q[0]);
    if (!inside.length) { spans.push([a, end, '[number]']); continue; }
    for (const [x, y] of inside) { const part = t.slice(a, x); if (x > a && digitsIn(part) >= 3 && !wordsOnlyShort(part)) spans.push([a, x, '[number]']); a = Math.max(a, y); }
    const rest = t.slice(a, end); if (a < end && digitsIn(rest) >= 3 && !wordsOnlyShort(rest)) spans.push([a, end, '[number]']);
  }
  return spans;
}
const maskSpans = (t, spans) => {
  const m = spans.slice().sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = '', at = 0;
  for (const [a, b, label] of m) { if (b <= at) continue; out += t.slice(at, Math.max(a, at)) + label; at = b; }
  return out + t.slice(at);
};

/** Removes phone numbers and e-mail addresses (typed or spoken) from one piece of text. */
function scrubContact(value) {
  const t = String(value == null ? '' : value);
  return maskSpans(t, contactSpans(t));
}
function scrubContactRecord(value) {
  if (typeof value === 'string') return scrubContact(value);
  if (Array.isArray(value)) return value.map(scrubContactRecord);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubContactRecord(v)]));
  return value;
}

/** Every digit token (typed digits, spoken digit words in runs of 2+) of a text: used when a speaker's digits in the window add up to 7. */
function digitTokenSpans(t) {
  const spans = [];
  const prot = [];
  for (const re of PROTECT) for (const m of t.matchAll(re)) prot.push([m.index, m.index + m[0].length]);
  for (const m of t.matchAll(DIGIT_RUN)) {
    const run = m[0];
    const end0 = m.index + run.length;
    if (prot.some(([a, b]) => m.index >= a && end0 <= b)) continue; // a price or a date stays if (isYear(run) || wordsOnlyShort(run) && tokensOf(run).length < 2) continue;
    if (PROTECT.some((re) => { re.lastIndex = 0; return re.test(run); }) && !/\d{3,}/.test(run.replace(PRICE, '').replace(/\d{4}-\d{2}-\d{2}/, ''))) continue;
    spans.push([m.index, m.index + run.length, '[number]']);
  }
  return spans;
}

/**
 * Copies of the turns with contact details taken out. Each speaker's turns are read as ONE stream (so an address said over several
 * turns is found whole), and a speaker whose digits within 60 seconds total 7 or more has every digit masked. The on-screen transcript is untouched.
 */
function scrubTurns(turns) {
  const list = Array.isArray(turns) ? turns : [];
  const out = list.map((t) => (t && typeof t.text === 'string' ? { ...t } : t));
  for (const ch of [...new Set(list.map((t) => t && t.channel))]) {
    const idx = list.map((t, i) => (t && t.channel === ch && typeof t.text === 'string' ? i : -1)).filter((i) => i >= 0);
    const joined = idx.map((i) => list[i].text).join('\n');
    const spans = contactSpans(joined);
    // digit totals per turn, for the 60 second window
    const count = idx.map((i) => { const tt = list[i].text; return digitTokenSpans(tt).reduce((n, [a, b]) => n + digitsIn(tt.slice(a, b)), 0); });
    let off = 0;
    idx.forEach((i, k) => {
      const text = list[i].text, lo = off, hi = off + text.length;
      const ts = list[i].ts || 0;
      let near = 0;
      idx.forEach((j, q) => { if (Math.abs((list[j].ts || 0) - ts) <= WINDOW_MS) near += count[q]; });
      const mine = spans.map(([a, b, l]) => [Math.max(a, lo) - lo, Math.min(b, hi) - lo, l]).filter(([a, b]) => b > a);
      if (near >= 7) mine.push(...digitTokenSpans(text));
      out[i].text = scrubContact(maskSpans(text, mine));
      off = hi + 1;
    });
  }
  return out;
}

module.exports = { scrubText, scrubRecord, scrubContact, scrubContactRecord, scrubTurns };

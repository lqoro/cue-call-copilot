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


// ---- Contact details only (phone numbers and e-mail addresses, typed OR spoken, also split over several turns): for text that goes
// to a model or into the readable local notes. Prices, dates, times and short numbers stay.
const DW = 'zero|oh|o|one|two|three|four|five|six|seven|eight|nine|double|triple';
const SEP = '[\\s,.()\\-]+';
const SPOKEN_RUN = new RegExp(`(?:\\b(?:${DW})\\b|\\d+)(?:${SEP}(?:\\b(?:${DW})\\b|\\d+))*`, 'gi');
const WORD_VAL = { zero: 1, oh: 1, o: 1, one: 1, two: 1, three: 1, four: 1, five: 1, six: 1, seven: 1, eight: 1, nine: 1, double: 1, triple: 2 };
const TLD = '(?:com|net|org|co|io|us|uk|ca|au|biz|info|edu|gov|me|app|dev|ai)';
// "sam (at) x (dot) com", "sam at x dot co dot uk", "s a m at x dot com" (letters spelled out)
const EMAIL_PATTERNS = [
  /[\w.+-]+\s*(?:@|\(at\)|\[at\])\s*[\w-]+(?:\s*(?:\.|\(dot\)|\[dot\])\s*[\w-]+)+/gi,
  new RegExp(`(?:\\b[\\w.+-]+\\s+|(?:\\b\\w\\b[\\s,.-]+){2,}\\b\\w\\b\\s+)at\\s+(?:[\\w-]+\\s+(?:dot\\s+)?)*?[\\w-]+\\s+dot\\s+${TLD}(?:\\s+dot\\s+${TLD})*\\b`, 'gi')
];
function runDigits(run) {
  let n = 0;
  for (const tok of run.split(new RegExp(SEP)).filter(Boolean)) n += /^\d+$/.test(tok) ? tok.length : (WORD_VAL[tok.toLowerCase()] || 0);
  return n;
}
const PROTECT = [PRICE, /\b\d{4}-\d{2}-\d{2}\b/g];

/** The [start,end) spans of contact details in one string. */
function contactSpans(t) {
  const spans = [];
  const prot = [];
  for (const re of PROTECT) for (const m of t.matchAll(re)) prot.push([m.index, m.index + m[0].length]);
  const inProt = (a, b) => prot.some(([x, y]) => a < y && b > x);
  for (const re of EMAIL_PATTERNS) for (const m of t.matchAll(re)) spans.push([m.index, m.index + m[0].length]);
  for (const m of t.matchAll(SPOKEN_RUN)) {
    if (runDigits(m[0]) < 7) continue;
    // Peel off protected pieces (a price or a date inside a longer run stays as it is)
    let a = m.index; const end = m.index + m[0].length;
    if (!inProt(a, end)) { spans.push([a, end]); continue; }
    const inside = prot.filter(([x, y]) => x < end && y > a).sort((p, q) => p[0] - q[0]);
    for (const [x, y] of inside) { if (x > a && runDigits(t.slice(a, x)) >= 7) spans.push([a, x]); a = Math.max(a, y); }
    if (a < end && runDigits(t.slice(a, end)) >= 7) spans.push([a, end]);
  }
  return spans;
}
const maskSpans = (t, spans, label) => {
  const m = spans.slice().sort((a, b) => a[0] - b[0]);
  let out = '', at = 0;
  for (const [a, b] of m) { if (b <= at) continue; out += t.slice(at, Math.max(a, at)) + label; at = b; }
  return out + t.slice(at);
};

/** Removes phone numbers (7 or more digits in a row, any spacing, or read out in words) and e-mail addresses (typed or spoken). */
function scrubContact(value) {
  const t = String(value == null ? '' : value);
  const spans = contactSpans(t);
  const em = [], ph = [];
  for (const re of EMAIL_PATTERNS) for (const m of t.matchAll(re)) em.push([m.index, m.index + m[0].length]);
  for (const sp of spans) (em.some(([a, b]) => sp[0] >= a && sp[1] <= b) ? em : ph).push(sp);
  // e-mail spans first (label [email]), then the rest ([number])
  const all = [...em.map((x) => [...x, '[email]']), ...ph.map((x) => [...x, '[number]'])].sort((a, b) => a[0] - b[0]);
  let out = '', at = 0;
  for (const [a, b, label] of all) { if (b <= at) continue; out += t.slice(at, Math.max(a, at)) + label; at = b; }
  return out + t.slice(at);
}
function scrubContactRecord(value) {
  if (typeof value === 'string') return scrubContact(value);
  if (Array.isArray(value)) return value.map(scrubContactRecord);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubContactRecord(v)]));
  return value;
}

/**
 * Contact details said in pieces: the turns of each speaker are read as ONE stream (a phone read as six digits, then four in the
 * next turn; an address spelled out over several turns), the details are found in that stream, and every turn that holds a piece
 * of one has that piece taken out. Returns copies; the on-screen transcript is not touched.
 */
function scrubTurns(turns) {
  const list = Array.isArray(turns) ? turns : [];
  const out = list.map((t) => (t && typeof t.text === 'string' ? { ...t } : t));
  for (const ch of [...new Set(list.map((t) => t && t.channel))]) {
    const idx = list.map((t, i) => (t && t.channel === ch && typeof t.text === 'string' ? i : -1)).filter((i) => i >= 0);
    const joined = idx.map((i) => list[i].text).join('\n');
    const spans = contactSpans(joined);
    if (!spans.length) { for (const i of idx) out[i].text = scrubContact(list[i].text); continue; }
    let off = 0;
    for (const i of idx) {
      const text = list[i].text, lo = off, hi = off + text.length;
      const mine = spans.map(([a, b]) => [Math.max(a, lo) - lo, Math.min(b, hi) - lo]).filter(([a, b]) => b > a);
      out[i].text = scrubContact(maskSpans(text, mine, '[number]'));
      off = hi + 1;
    }
  }
  return out;
}

module.exports = { scrubText, scrubRecord, scrubContact, scrubContactRecord, scrubTurns };

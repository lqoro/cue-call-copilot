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


// ---- Contact details only (phone numbers and e-mail addresses, typed OR spoken): for text that goes to a model or into
// the readable local notes. Prices, times and short numbers stay.
const DW = 'zero|oh|o|one|two|three|four|five|six|seven|eight|nine|double|triple';
const SPOKEN_RUN = new RegExp(`(?:\\b(?:${DW})\\b|\\d+)(?:[\\s,.()\\-]+(?:\\b(?:${DW})\\b|\\d+))*`, 'gi');
const WORD_VAL = { zero: 1, oh: 1, o: 1, one: 1, two: 1, three: 1, four: 1, five: 1, six: 1, seven: 1, eight: 1, nine: 1, double: 1, triple: 2 };
function runDigits(run) {
  let n = 0;
  for (const tok of run.split(/[\s,.()\-]+/).filter(Boolean)) n += /^\d+$/.test(tok) ? tok.length : (WORD_VAL[tok.toLowerCase()] || 0);
  return n;
}
/** Removes phone numbers (7 or more digits in a row, in any spacing, or read out in words) and e-mail addresses (typed or "name at site dot com"). */
function scrubContact(value) {
  let t = String(value == null ? '' : value);
  const kept = [];
  t = t.replace(PRICE, (m) => { kept.push(m); return `\u0001${kept.length - 1}\u0001`; });
  t = t.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (m) => { kept.push(m); return `\u0001${kept.length - 1}\u0001`; });
  t = t.replace(/[\w.+-]+\s*(?:@|\(at\)|\[at\])\s*[\w-]+(?:\s*(?:\.|\(dot\)|\[dot\])\s*[\w-]+)+/gi, '[email]');
  t = t.replace(/\b[\w.+-]+\s+at\s+[\w-]+\s+dot\s+(?:com|net|org|co|io|us|biz|info|edu)\b/gi, '[email]');
  t = t.replace(SPOKEN_RUN, (run) => (runDigits(run) >= 7 ? '[number]' : run));
  return t.replace(/\u0001(\d+)\u0001/g, (_, i) => kept[Number(i)]);
}
function scrubContactRecord(value) {
  if (typeof value === 'string') return scrubContact(value);
  if (Array.isArray(value)) return value.map(scrubContactRecord);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubContactRecord(v)]));
  return value;
}
/** Copies of transcript turns with contact details taken out of the text (the originals stay on screen). */
function scrubTurns(turns) { return (Array.isArray(turns) ? turns : []).map((t) => (t && typeof t.text === 'string' ? { ...t, text: scrubContact(t.text) } : t)); }

module.exports = { scrubText, scrubRecord, scrubContact, scrubContactRecord, scrubTurns };

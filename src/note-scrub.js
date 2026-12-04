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

module.exports = { scrubText, scrubRecord };

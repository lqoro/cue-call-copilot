// redact-card.js — the redaction of the handover build: card numbers only. Cue takes anything that looks like a
// card number (digits, or read out in words) and the words after "card", "visa", "cvv", "security code" out of call text
// the moment it is transcribed, before Cue shows it, saves it, logs it or sends it to any model.
// Never take card numbers on a call: payment is only the Stripe link. Phone numbers, prices and times stay.
// (The packager ships this file as src/redact.js in the handover build.)

const DIGIT_WORD = '(?:zero|oh|o|one|two|three|four|five|six|seven|eight|nine)';
const CARD = /\b(?:\d[\s-]?){13,19}\b/g;
// A card number read out in words: 13 or more digit words in a row.
const SPOKEN_CARD = new RegExp(`\\b${DIGIT_WORD}(?:[\\s,.-]+${DIGIT_WORD}){12,}\\b`, 'gi');
const CARD_WORDS = /\b(card|visa|mastercard|amex|cvv|cvc|security code)\b/i;
const NUMBERISH = new RegExp(`(\\d(?:[\\s.-]?\\d){2,}|${DIGIT_WORD}(?:[\\s,-]+${DIGIT_WORD}){2,})`, 'gi');

function redactAfterCardWords(text) {
  const m = CARD_WORDS.exec(text);
  if (!m) return text;
  // Numbers in the 80 characters after the word (the rest of a short answer).
  const start = m.index + m[0].length;
  return text.slice(0, start) + text.slice(start, start + 80).replace(NUMBERISH, '[CARD]') + text.slice(start + 80);
}

/** @returns {string} the line with card-like numbers replaced by [CARD] / [NUMBER]. `opts` is accepted and ignored. */
function redactSensitive(text) {
  if (!text) return text;
  return redactAfterCardWords(String(text)).replace(SPOKEN_CARD, '[CARD]').replace(CARD, '[NUMBER]');
}

module.exports = { redactSensitive };

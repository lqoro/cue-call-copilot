// Card numbers: the one number this build must never let reach a screen, a note or a cloud model.
const test = require('node:test');
const assert = require('node:assert');
const { redactSensitive: r } = require('../src/redact');

test('a card number said as digits is hidden, with or without spaces and dashes', () => {
  for (const t of ['my card is 4242 4242 4242 4242', 'visa 4242-4242-4242-4242', 'card number 4242424242424242', 'amex 3782 822463 10005', 'it is 4111111111111111 okay']) {
    const out = r(t);
    assert.ok(!/\d{4}/.test(out.replace(/\[[A-Z]+\]/g, '')), t + ' -> ' + out);
  }
  assert.match(r('my card is 4242 4242 4242 4242'), /\[CARD\]/);
});

test('a card number said in words is hidden, and so is the security code', () => {
  const out = r('the number is four two four two, four two four two, four two four two, four two four two');
  assert.ok(!/four two/.test(out), out);
  assert.match(r('the security code is one two three'), /\[CARD\]/);
  assert.match(r('cvv 123'), /\[CARD\]/);
});

test('ordinary numbers stay: prices, times, minutes, the cell phone for the text', () => {
  const t = "It's $1,200, plus $10 a month. How about tomorrow at 3:30 for 15 minutes? My cell is 214 555 0142.";
  assert.strictEqual(r(t), t);
});

test('the same holds in strict mode', () => {
  const out = r('card 4242 4242 4242 4242', { strict: true });
  assert.ok(!/4242/.test(out));
});

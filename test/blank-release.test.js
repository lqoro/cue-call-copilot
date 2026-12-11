// The blank-release check: this repo is public and ships with NO business data. The test fails if lead data, a real profile,
// a call list, a phone number, an e-mail address or a key gets into any tracked file. Made-up examples ("Acme", 555 numbers) are fine.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'vendor', '.cache', 'calls']);
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    if (SKIP_DIRS.has(d.name)) return [];
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : [path.relative(root, p).split(path.sep).join('/')];
  });
}
const files = walk(root);
const isText = (f) => /\.(js|json|md|ps1|bat|html|css|txt|sh)$/i.test(f) && f !== 'package-lock.json';
const SELF = 'test/blank-release.test.js';
// Words of the real business, written in pieces so this file does not trip its own check.
const WORDS = [['lad', 'der'], ['ti', 'to'], ['wa', 'as'], ['lq', 'oro'], ['len', 'nyrz'], ['desk.', 'lq'], ['mac', '-mini'], ['mac', 'book'], ['tail', 'net'], ['/Users', '/coro']].map((p) => p.join('').toLowerCase());

test('the only brief in the repo is the neutral example, and the only profile pack is the made-up test fixture', () => {
  assert.deepStrictEqual(files.filter((f) => f.startsWith('memory/')), ['memory/example-profile.md']);
  assert.deepStrictEqual(files.filter((f) => /\.cueprofile\.json$/i.test(f)), ['test/fixtures/example.cueprofile.json']);
});

test('no call list, notes, settings, keys or lead exports are tracked', () => {
  const bad = files.filter((f) => /\.(csv|tsv|xlsx|xls|jsonl|pem|key)$/i.test(f) || /(^|\/)(\.env|cue-data\.json|auth\.json|credentials\.json|learned\.md|learned\.jsonl|call-list\.csv|id_rsa.*)$/i.test(f) || /^(calls|cue-memory|notes-in|profile-out)\//.test(f));
  assert.deepStrictEqual(bad, []);
});

test('no word of the real business or owner, no real-looking phone number, e-mail address or key in any text file', () => {
  const problems = [];
  const PHONE = /(?<![\d.])\(?[2-9]\d{2}\)?[ .-]\d{3}[ .-]\d{4}(?!\d)/g;
  const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
  const SECRET = [/sk-[A-Za-z0-9]{20,}/, /AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /ghp_[A-Za-z0-9]{30,}/];
  for (const f of files.filter(isText)) {
    if (f === SELF) continue;
    const text = fs.readFileSync(path.join(root, f), 'utf8');
    const low = text.toLowerCase();
    for (const w of WORDS) if (low.includes(w)) problems.push(`${f}: contains "${w}"`);
    for (const m of text.match(PHONE) || []) if (!/\b555\b/.test(m)) problems.push(`${f}: phone-like number ${m}`);
    for (const m of text.match(EMAIL) || []) if (!/@([\w-]+\.)?example(\.(com|org|net))?$/i.test(m) && !/@users\.noreply\.github\.com$/i.test(m) && !/^[\w.-]+@\d/.test(m) && !/\.(png|jpg|svg|css|js)$/i.test(m)) problems.push(`${f}: e-mail address ${m}`);
    for (const re of SECRET) if (re.test(text)) problems.push(`${f}: looks like a secret`);
  }
  assert.deepStrictEqual(problems, []);
});

test('the call card feature ships no sample lead: its tests use only the made-up "Acme Roofing"', () => {
  const t = fs.readFileSync(path.join(root, 'test', 'call-card.test.js'), 'utf8');
  assert.match(t, /business: 'Acme Roofing'/);
  assert.ok(!/previews\.(?!example)/.test(t));
});

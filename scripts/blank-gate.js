// blank-gate.js — the check that the customer download holds NO business data. It runs on the FINAL ZIP (or a folder),
// not on the source tree: an exact approved file list, then every file inside (vendor and everything else, binary or text),
// the ZIP's own names and comment. It prints only paths and categories, never the matching text.
//
//   node scripts/blank-gate.js path\to\Cue-Windows.zip        (needs the unzip program; the release maker runs this)
//   node scripts/blank-gate.js path\to\folder
//
// Exit code 0 = clean. The approved list is scripts/release-manifest.txt (one path per line, "Cue/" prefix not included).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// Kept in the repo for developers, left out of the customer download (also set as export-ignore in .gitattributes).
// Developer-only files hold made-up phone numbers, e-mail addresses and card/profile samples on purpose (they are the gate's own tests),
// so they stay out of the customer download instead of being excused from the scan: NO file in the download is exempt.
const CUSTOMER_EXCLUDE = ['test/fixtures/example.cueprofile.json', 'scripts/blank-gate.js', 'test/blank-release.test.js', 'test/call-card.test.js'];
const MANIFEST = path.join(__dirname, 'release-manifest.txt');

// Words of the real business, written in pieces so this file does not trip its own check.
const WORDS = [['lad', 'der'], ['ti', 'to'], ['wa', 'as'], ['lq', 'oro'], ['len', 'nyrz'], ['desk.', 'lq'], ['mac', '-mini'], ['mac', 'book'], ['tail', 'net'], ['/Users', '/coro'], ['C:\\Users', '\\coro']].map((p) => p.join('').toLowerCase());
// A phone number: separated, +1, or ten digits in a row (a 555 exchange is the made-up example range and is fine).
const PHONES = [/(?<![A-Za-z0-9.])\+?1?[ .-]?\(?[2-9]\d{2}\)?[ .-]\d{3}[ .-]\d{4}(?![A-Za-z0-9])/g, /(?<![A-Za-z0-9.])\+?1?[2-9]\d{9}(?![A-Za-z0-9])/g];
const isExamplePhone = (m) => { const d = m.replace(/\D/g, '').slice(-10); return d.slice(3, 6) === '555'; };
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const emailOk = (m) => /@([\w-]+\.)?example(\.(com|org|net))?$/i.test(m) || /@users\.noreply\.github\.com$/i.test(m) || /^[\w.-]+@\d/.test(m) || /\.(png|jpg|svg|css|js|map|node)$/i.test(m);
const SECRETS = [/sk-[A-Za-z0-9_-]{20,}/, /AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{20,}/, /xox[abprs]-[A-Za-z0-9-]{10,}/, /AIza[0-9A-Za-z_-]{35}/,
  /\bBearer\s+[A-Za-z0-9._~+\/-]{24,}/, /\b(?:api[_-]?key|secret|token|password|passwd)\b["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i];
const NAME_BAD = /\.(csv|tsv|xlsx|xls|jsonl|pem|key|p12|pfx)$|(^|\/)(\.env[^/]*|cue-data\.json|auth\.json|credentials\.json|learned\.md|learned\.jsonl|call-list\.csv|id_rsa.*)$|(^|\/)(calls|cue-memory|notes-in|profile-out)\//i;
// A profile pack or a call note under any name: recognised by what is inside.
const PACK_SIG = /"format"\s*:\s*"cue-profile-pack\/|<<<CUE PROFILE>>>|"cue"\s*:\s*"profile"/;
const RECORD_SIG = /"call_id"\s*:|"list_business"\s*:|"list_id"\s*:\s*"|"schema"\s*:\s*"cue-call-note|"ended_at"\s*:/;
const CARD_SIG = /"cue"\s*:\s*"call-card"[\s\S]{0,4000}"phone"\s*:\s*"[^"]*\d|"phone"\s*:\s*"[^"]*\d[^"]*"[\s\S]{0,4000}"cue"\s*:\s*"call-card"/;

/** Scans one file's bytes. Returns a list of category names (never the matched text). */
function scanBytes(name, buf) {
  const found = new Set();
  const text = buf.toString('latin1');
  const low = text.toLowerCase(), lowName = name.toLowerCase();
  for (const w of WORDS) if (low.includes(w) || lowName.includes(w)) found.add('business-word');
  {
    // File sizes in bytes (the speech model list) are ten digits in a row; that one file is excused from the plain-digits rule only.
    for (const re of (name === 'src/whisper-model-catalog.js' ? PHONES.slice(0, 1) : PHONES)) for (const m of text.match(re) || []) if (!isExamplePhone(m)) found.add('phone-number');
    for (const m of text.match(EMAIL) || []) if (!emailOk(m)) found.add('email-address');
    for (const re of SECRETS) if (re.test(text)) found.add('secret-shaped');
    if (PACK_SIG.test(text)) found.add('profile-pack');
    if (RECORD_SIG.test(text)) found.add('call-record');
    if (CARD_SIG.test(text)) found.add('call-card');
  }
  if (NAME_BAD.test(name)) found.add('forbidden-file-type');
  if (/\.cueprofile\.json$/i.test(name)) found.add('profile-pack');
  return [...found];
}

/** The files of a folder (relative, forward slashes). Nothing is skipped: vendor, hidden files, a "calls" folder. */
function walk(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((d) => {
    const r = rel ? `${rel}/${d.name}` : d.name;
    return d.isDirectory() ? walk(dir, r) : [r];
  });
}

const approvedList = (file = MANIFEST) => fs.readFileSync(file, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));

/** Checks a folder against the exact approved list, then scans every file. Returns [{path, category}]. */
function checkFolder(dir, { approved = approvedList(), extraNames = [], against = null } = {}) {
  const have = walk(dir), problems = [];
  const ok = new Set(approved);
  for (const f of have) if (!ok.has(f)) problems.push({ path: f, category: 'not-on-approved-list' });
  for (const f of approved) if (!have.includes(f)) problems.push({ path: f, category: 'approved-file-missing' });
  for (const f of have) {
    let buf; try { buf = fs.readFileSync(path.join(dir, f)); } catch (_) { problems.push({ path: f, category: 'unreadable' }); continue; }
    for (const c of scanBytes(f, buf)) problems.push({ path: f, category: c });
  }
  // Byte-for-byte against the selected clean commit: an edit made after the commit (to any file, approved or not) fails.
  if (against) {
    const root = path.join(__dirname, '..');
    for (const f of have) {
      const r = spawnSync('git', ['cat-file', 'blob', `${against}:${f}`], { cwd: root, maxBuffer: 1 << 28 });
      if (r.status !== 0) { problems.push({ path: f, category: 'not-in-clean-commit' }); continue; }
      let buf; try { buf = fs.readFileSync(path.join(dir, f)); } catch (_) { continue; }
      if (!buf.equals(r.stdout)) problems.push({ path: f, category: 'differs-from-clean-commit' });
    }
  }
  for (const n of extraNames) for (const c of scanBytes(n, Buffer.alloc(0))) problems.push({ path: n, category: c });
  return problems;
}

/** The final ZIP: list and comment first (paths only), then unpack into an empty folder and check that. Strips the single top folder. */
function checkZip(zip, opts = {}) {
  const unzip = (args) => spawnSync('unzip', args, { encoding: 'latin1', maxBuffer: 1 << 28 });
  const names = unzip(['-Z1', zip]);
  if (names.status !== 0) return [{ path: path.basename(zip), category: 'cannot-read-zip' }];
  const list = names.stdout.split(/\r?\n/).filter(Boolean);
  const problems = [];
  const tops = new Set(list.map((n) => n.split('/')[0]));
  if (tops.size !== 1) problems.push({ path: path.basename(zip), category: 'more-than-one-top-folder' });
  const comment = unzip(['-z', zip]).stdout.split(/\r?\n/).slice(1).join('\n'); // the ZIP's own comment (git puts the commit id here)
  for (const c of scanBytes('(zip comment)', Buffer.from(comment, 'latin1'))) problems.push({ path: '(zip comment)', category: c });
  if (/\.\.|^\/|^[A-Za-z]:/.test(list.join('\n').split('\n').find((n) => /\.\.|^\/|^[A-Za-z]:/.test(n)) || '')) problems.push({ path: path.basename(zip), category: 'unsafe-path' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-gate-'));
  try {
    const x = unzip(['-q', zip, '-d', tmp]);
    if (x.status !== 0) return [...problems, { path: path.basename(zip), category: 'cannot-unpack-zip' }];
    const top = [...tops][0];
    const dir = tops.size === 1 && fs.existsSync(path.join(tmp, top)) && fs.statSync(path.join(tmp, top)).isDirectory() ? path.join(tmp, top) : tmp;
    problems.push(...checkFolder(dir, opts));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return problems;
}

function main(argv) {
  const target = argv[2];
  const i = argv.indexOf('--against');
  const against = i > 0 ? argv[i + 1] : null;
  if (!target || (i > 0 && !against)) { console.error('usage: node scripts/blank-gate.js <Cue-Windows.zip | folder> [--against <git commit>]'); return 2; }
  const opts = against ? { against } : {};
  const problems = fs.statSync(target).isDirectory() ? checkFolder(target, opts) : checkZip(target, opts);
  if (!problems.length) { console.log('blank gate: clean'); return 0; }
  for (const p of problems) console.log(`${p.category}: ${p.path}`);
  console.log(`blank gate: ${problems.length} problem(s)`);
  return 1;
}

if (require.main === module) process.exit(main(process.argv));
module.exports = { CUSTOMER_EXCLUDE, MANIFEST, scanBytes, walk, approvedList, checkFolder, checkZip };

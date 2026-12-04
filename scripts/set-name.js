// set-name.js — writes the caller's first name into build.json ("caller": {"name": ...}).
// `node scripts/set-name.js "Alex"`. It fills {{NAME}} in the lines
// and the brief of your imported profile. Run it again any time to change it; restart Cue afterwards.
const fs = require('fs');
const path = require('path');

function setName(name, root = path.join(__dirname, '..')) {
  const clean = String(name || '').replace(/[^\p{L}\p{M}' .-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!clean) throw new Error('Type your first name, for example: node scripts/set-name.js Alex');
  const file = path.join(root, 'build.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.caller = { ...(cfg.caller || {}), name: clean };
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return clean;
}

if (require.main === module) {
  try { console.log(`Name set to "${setName(process.argv.slice(2).join(' '))}". Restart Cue.`); }
  catch (e) { console.error(e.message); process.exit(1); }
}
module.exports = { setName };

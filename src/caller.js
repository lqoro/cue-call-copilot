// caller.js — who is calling. The owner's build uses its own name (src/owner-defaults.js); a handover build
// (build.json "caller": {"name": "..."}) uses {{NAME}} in its lines and brief, filled
// from the name the caller gave at setup. No name yet = the visible slot [YOUR NAME].

const edition = require('./edition');

function callerName(ed = edition) {
  const n = ed.caller && typeof ed.caller.name === 'string' ? ed.caller.name.trim() : '';
  return n || '[YOUR NAME]';
}
const applyCaller = (text, ed = edition) => String(text).replace(/\{\{NAME\}\}/g, callerName(ed));

module.exports = { callerName, applyCaller };

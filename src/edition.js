// edition.js — which build of Cue this is. The folder can hold a build.json that
// switches features for a handover build (e.g. the Windows build for a caller who works
// for the business). No build.json = the full build, exactly as before.
//
// build.json keys (all optional):
//   edition              name shown in logs ("caller")
//   profiles             call profile ids this build offers (default: every profile that is installed)
//   defaultProfile       the profile used until one is chosen (default: the first one)
//   userDataName         folder name under the app-data folder (settings, memory, notes stay there)
//   processName          the app/process name; "" keeps the full build's own default
//   practice, slots      false = leave practice calls / the call-schedule times out
//   syncNotes            false = never copy call notes anywhere (no scp)
//   caller               {"name": "..."}: who is calling (fills {{NAME}} in the handover brief and lines)
//   callerId             who these call notes are from, written into every note record (e.g. "alex"); default "owner"
//   settings             default settings for this build, merged over the app defaults (e.g. the call model chain)
//   sync                 {root, notesIn, profileOut}: a local folder that Google Drive for desktop syncs; call notes go to
//                        <root>\<notesIn>, an updated brief is read from <root>\<profileOut>. Files only, no Google login in Cue.
//   callDeadlineMs       hard cap for a model reply (also for the last model): slower = the ready line or nothing
//   lightOverlay         true = no blur effects (lighter on a PC without a strong graphics card)
//   sttThreadsAuto       true = 4 to 6 speech-engine threads picked from the PC's cores
//   schedule             "owner" (the owner's own schedule, src/schedule-owner.js) or "weekdays" (9:00 to 5:30, Monday to Friday)

const fs = require('fs');
const path = require('path');
const profilePack = require('./profile-pack');

// The generic build, and on top of it the owner's own settings (src/owner-defaults.js). A handover zip
// leaves that file out, so it only ever has the generic part plus its own build.json.
const GENERIC = {
  edition: 'full', profiles: null, defaultProfile: '', userDataName: 'Cue', processName: '',
  practice: false, slots: true, syncNotes: false,
  caller: { name: '' }, callerId: 'owner', settings: {}, sync: null, callDeadlineMs: 0, lightOverlay: false, sttThreadsAuto: false,
  schedule: 'weekdays'
};
function ownerDefaults() {
  try { return require('./owner-defaults'); } catch (e) { if (e.code === 'MODULE_NOT_FOUND') return {}; throw e; }
}
const FULL = Object.freeze({ ...GENERIC, ...ownerDefaults() });

// A profile pack the user imported (see profile-pack.js) may set a few build keys (call model chain, caller id, sync folder ...).
function withPack(ed, dataDir) {
  const pack = profilePack.load(dataDir || profilePack.userDataDir(ed.userDataName));
  if (!pack) return Object.freeze({ ...ed, pack: null, buildSettings: ed.settings || {} });
  const b = pack.build || {};
  const merged = { ...ed, ...Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'settings')), settings: { ...(ed.settings || {}), ...(b.settings || {}) }, buildSettings: ed.settings || {}, pack };
  return Object.freeze(merged);
}

function loadEdition(root = path.join(__dirname, '..'), fsImpl = fs, dataDir = null) {
  try {
    const raw = JSON.parse(fsImpl.readFileSync(path.join(root, 'build.json'), 'utf8'));
    return withPack(Object.freeze({ ...FULL, ...raw }), dataDir);
  } catch (_) {
    return withPack(FULL, dataDir);
  }
}

module.exports = { ...loadEdition(), loadEdition, FULL };

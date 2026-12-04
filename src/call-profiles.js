// call-profiles.js — the call profile Cue uses. The app ships blank: one example profile, or the profile pack
// the user imported (see profile-pack.js). The profile has its own brief, memory folder (lessons and line
// counts), notes folder and instant lines. Switching takes effect at the next listen, never mid-call.

const edition = require('./edition');
const pack = require('./call-profile-pack');

function buildProfiles(ed = edition) { return pack.profiles(ed); }
const PROFILES = buildProfiles();
const DEFAULT_PROFILE = Object.keys(PROFILES)[0];
const profileFor = (id) => PROFILES[id] || PROFILES[DEFAULT_PROFILE];
const listProfiles = () => Object.values(PROFILES).map((p) => ({ id: p.id, label: p.label, licensedOnly: false }));

module.exports = { buildProfiles, PROFILES, DEFAULT_PROFILE, profileFor, listProfiles };

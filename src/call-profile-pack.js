// call-profile-pack.js — the one call profile this app offers: the imported profile pack, or a blank example.
// The app itself carries no business, no price and no script. A profile pack (src/profile-pack.js) brings
// the brief, the instant lines and the call-list rules; without one, Cue runs on the neutral example brief.

const path = require('path');
const edition = require('./edition');
const { callerName, applyCaller } = require('./caller');
const MEMORY_DIR = path.join(__dirname, '..', 'memory');
const profilePack = require('./profile-pack');
const callFast = () => require('./call-fastpath');

const BLANK_ID = 'example';

function buildProfile(ed = edition) {
  const pack = ed.pack || null;
  const who = callerName(ed);
  const id = pack ? pack.id : BLANK_ID;
  return {
    id,
    label: pack ? pack.label : 'Example profile (blank): import your own',
    memSubdir: pack ? pack.id : BLANK_ID,
    seed: pack ? profilePack.briefPath(profilePack.userDataDir(ed.userDataName)) : path.join(MEMORY_DIR, 'example-profile.md'),
    callsSubdir: '',
    useCallList: true,
    strictRedaction: false,
    localOnly: false,
    licensedOnly: false,
    driveExport: !!pack,
    driveProfileFile: pack ? pack.driveProfileFile : 'call-profile.md',
    fastReply: (transcript, opts) => callFast().fastReply(transcript, opts),
    readyLines: () => Object.entries((pack && pack.lines) || {}).filter(([k]) => k !== 'pickupFollowUp' && k !== 'jobValueWord').map(([, v]) => v),
    prepareProfile: (t) => applyCaller(t),
    followup: pack && pack.followup ? pack.followup.replace(/\{\{NAME\}\}/g, who) : undefined,
    about: pack && pack.about ? pack.about.replace(/\{\{NAME\}\}/g, who) : undefined,
    goal: pack && pack.goal ? pack.goal : undefined
  };
}

module.exports = { BLANK_ID, buildProfile, profiles: (ed = edition) => { const p = buildProfile(ed); return { [p.id]: p }; } };

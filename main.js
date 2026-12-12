const { app, BrowserWindow, ipcMain, globalShortcut, screen, session, desktopCapturer, shell, dialog, systemPreferences, clipboard } = require('electron');
const profileTransfer = require('./src/profile-transfer');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
// The call build keeps its own data folder so it never reads or rewrites
// the settings of another cue build on the same Mac (e.g. "Cue ACP").
// Must run before anything calls app.getPath('userData').
const edition = require('./src/edition'); // build.json: which build this is (full, or a handover build)
app.setPath('userData', process.env.CUE_USER_DATA || path.join(app.getPath('appData'), edition.userDataName));
const store = require('./src/store');
const { captureScreenshot } = require('./src/screen');
const { createSTT } = require('./src/stt');
const { UtteranceBatcher } = require('./src/publik-stt-batcher');
const { parseDocumentFile } = require('./src/resume');
const { createLLM, normalizeProviderName } = require('./src/llm');
const { checkOwnKey } = require('./src/own-key-check');
const { AutoReplyScheduler, CALL_MAX_TOKENS, cleanSpokenToken } = require('./src/call-mode');
const { createCallLLM, localReviewLLM, warmLocalCallModels } = require('./src/call-llm');
const { createCallNotes } = require('./src/call-session');
const { notesLLM, sideLLM } = require('./src/call-llm');
// Practice calls (Mac voice) and the call-schedule times are not part of every build.
const createPractice = edition.practice && process.platform === 'darwin' ? require('./src/call-practice').createPractice : null;
const slotsNote = edition.slots ? require('./src/call-slots').slotsNote : () => '';
const { loadProfile } = require('./src/call-memory');
const driveSync = require('./src/drive-sync');
const callProfiles = require('./src/call-profiles');
const profilePack = require('./src/profile-pack');
const { redactSensitive } = require('./src/redact');
const { notesSystem } = require('./src/call-notes');
const { createCallLearning } = require('./src/call-learning');
const { closeAllAcp, newAcpCall } = require('./src/acp-call');
const { MODES } = require('./src/prompts');
const { rms16 } = require('./src/wav');
const { createStreamingSTT } = require('./src/stt-streaming');
const { AdaptiveVAD, AudioRingBuffer } = require('./src/vad');
const { buildInterviewContext, detectCategory } = require('./src/interview-context');
const { startAppLink, stopAppLink, recordEvent, appLinkConsentState, revokeAppLinkCaller } = require('./src/applink');
const publik = require('./src/publik');
// The app token release.yml baked into src/publik-build.json (empty in a dev
// checkout → the publik option is simply absent from the provider picker).
const publikBuild = publik.loadBuildConfig();
const { createMeetingStore } = require('./src/meetings');
const { createMeetingMemory } = require('./src/meeting-memory');
const legacyHistory = require('./src/legacy-history');
const {
  hashRGBA,
  shouldEmitSlide,
  createSlideStore,
  clampSlidesConfig,
  buildSlideSystem,
  buildSlideUser,
  DEFAULT_STABLE_REQUIRED
} = require('./src/slides');

// macOS system-audio loopback (the "them" channel via getDisplayMedia) does not
// start on Electron 31–38 unless these Chromium features are enabled; without
// them getDisplayMedia rejects with "Error starting capture" and meeting audio
// silently never works. Electron 39+ wires this up itself, where this is a
// harmless no-op. Must run before app is ready.
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('enable-features', 'MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride');
}

// Linux Wayland / Ozone native rendering configuration. Without this, Electron
// falls back to XWayland even on a native Wayland session; 'auto' picks Wayland
// when available and X11 otherwise. Harmless no-op on X11-only sessions.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-features', 'UseOzonePlatform,WaylandWindowDecorations');
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}
const { WhisperModelManager } = require('./src/whisper-model-manager');
const { requireWhisperModel } = require('./src/whisper-model-catalog');
const { locateWhisperRuntime } = require('./src/whisper-runtime');
const { LocalWhisperTranscriber } = require('./src/local-whisper-transcriber');

let win = null;
// Which global shortcuts cue actually holds. `globalShortcut.register` returns
// false when another application already owns the combination, and nothing used
// to look at that — so the only symptom was a key that did nothing. Iris reads
// this and can say which key is taken instead of guessing from a screenshot.
const shortcutState = { assist: false, say: false, leetcode: false, quit: false };
const isMac = process.platform === 'darwin';
const isWindows = process.platform === 'win32';
const isLinux = process.platform === 'linux';

// -------- Windows version helpers --------
// WDA_EXCLUDEFROMCAPTURE (setContentProtection) requires Windows 10 build 19041+.
// os.release() returns the NT kernel version e.g. "10.0.19041" or "10.0.22000" (Win11).
function getWindowsBuild() {
  if (!isWindows) return 0;
  const parts = os.release().split('.').map(Number);
  return parts[2] || 0; // third segment is the build number
}
const WIN_BUILD = getWindowsBuild();
const WIN_SUPPORTS_CONTENT_PROTECTION = !isWindows || WIN_BUILD >= 19041;

// WDA_EXCLUDEFROMCAPTURE (win.setContentProtection(true)) is documented to
// exclude a window's content from third-party capture surfaces (BitBlt,
// PrintWindow, DXGI Desktop Duplication, screen recording / screen share)
// WITHOUT touching the live composited image on an ordinary, physically
// scanned-out desktop session — the user still sees the window fine. But on
// a Windows session whose own visible surface is ITSELF a remoted or
// composited pipeline — a Remote Desktop (RDP) connection, a Windows 365 /
// Cloud PC session, most VM consoles, a CI runner's virtual desktop — the
// same flag has been observed to make the window render nothing at all, to
// the user as much as to any capture tool (see
// cue-windows-overlay-not-visible-for-mic-grant: PrintWindow(PW_RENDERFULLCONTENT)
// sampled zero color variance, and a full-desktop screenshot showed the
// always-on-top window occluding nothing, only ever reproduced with
// protection on and never with it off). Windows sets the SESSIONNAME
// environment variable to exactly "Console" for a locally-attached
// interactive session; every remoted session gets a different value
// (e.g. "RDP-Tcp#3"), and a non-interactive/service context has none at
// all. Anything other than a confirmed local console session is treated as
// unsafe to protect: a window the user can see (even if a screen-share
// viewer also could) is strictly better than a window that is invisible to
// everyone, including the user trying to grant it microphone access.
const WIN_IS_LOCAL_CONSOLE_SESSION = !isWindows || process.env.SESSIONNAME === 'Console';

let permWin = null;
// Windows never blocks startup on an unresolved permission (see app.whenReady()
// below), so launchApp() can already have run once by the time the user grants
// access and clicks Continue in the gate window (permissions:continue also
// calls launchApp()). Without this guard the second call re-creates the main
// BrowserWindow (createWindow() has no existing-window check), re-registers
// global shortcuts and re-starts the applink server -- a real, reachable
// regression, not a hypothetical.
let appLaunched = false;

// -------- capture / transcript state --------
const state = { capturing: false, busy: false, transcribing: { you: false, them: false } };
let sttDisabled = false; // set when the key can't reach any speech model (stops retry spam)
const buffers = { you: [], them: [] };
const publikSttBatchers = { you: new UtteranceBatcher(), them: new UtteranceBatcher() };
let publikSttNoticeAt = 0; // last "Transcription paused" notice for a passing publik error
const transcript = []; // { channel, text, ts } — capped at MAX_TRANSCRIPT_TURNS
const MAX_TRANSCRIPT_TURNS = 200; // ~30–40 minutes of conversation at normal pace
const CUE_VERSION = require('./package.json').version;
// The shared Google Drive folder (files only; null = this build has none). See src/drive-sync.js.
const driveRoot = () => driveSync.resolveRoot({ sync: edition.sync, settings: store.getSettings() });
// Only a folder that exists is written to: a missing one means Drive has not synced the shared folder yet, and a fake local copy would never reach anyone.
let driveWarnedAt = 0;
const driveRootUsable = () => {
  const root = driveRoot();
  if (!root) return null;
  if (require('fs').existsSync(root)) return root;
  if (Date.now() - driveWarnedAt > 600000) { driveWarnedAt = Date.now(); send('status', { message: 'The shared Drive folder was not found (' + root + '). Notes are kept on this PC only until it appears: see the setup guide, step "Add shortcut to Drive".' }); }
  return null;
};

// ---- the call list (src/call-list.js): "I'm going to call Acme" -> Cue is ready for that business ----
// The CSV sits in the shared folder (call-list\call-list.csv) and is only read; the phone column is dropped on read.
const callListLib = require('./src/call-list');
const listFile = () => {
  const own = String(store.getSettings().callListFile || '').trim();
  if (own) return own;
  const root = driveRoot();
  return root ? path.join(root, (edition.sync && edition.sync.callList) || 'call-list', 'call-list.csv') : null;
};
const listStore = callListLib.createCallListStore({ file: listFile });
const listSel = callListLib.createSelection();
let listChoices = null; // { query, items: [{row, score}] } while he has to pick between close matches
let listSeen = false;   // the list has been read once (a later change says "list updated")
const choiceKeys = ['CommandOrControl+Shift+1', 'CommandOrControl+Shift+2', 'CommandOrControl+Shift+3'];
const CALL_LIVE_MS = require('./src/call-mode').CALL_GAP_MS;
const callBoundary = require('./src/call-boundary').createCallBoundary(() => transcript); // Stop Listening ends the call even if the next starts within 25 s
const realTurns = () => callBoundary.real();
const markCallEnd = () => callBoundary.end();
const callIsLive = (nowMs = Date.now()) => { const t = realTurns(); for (let i = t.length - 1; i >= 0; i--) if (t[i].channel === 'them') return nowMs - (t[i].ts || 0) < CALL_LIVE_MS; return false; };
const liveCallTs = () => { const c = require('./src/call-mode').currentCall(realTurns()); return c.length ? c[0].ts : null; };
// The row Cue is working from now: the chosen one, for the call it was chosen for.
const listRowNow = () => listSel.rowFor(callIsLive() ? liveCallTs() : null);
function listStateNow(notice) {
  const cur = listSel.current();
  return {
    count: listStore.count(), error: listStore.error(), notice: notice || '',
    ready: cur ? { id: cur.row.id, text: callListLib.cardText(cur.row), ...(cur.row.source === 'card' ? { card: true, restrictions: cur.row.limitText || [], warning: cur.row.warning || '', show: cur.row.show || null } : {}) } : null,
    alert: cardFlow.alert || '',
    desk: { link: deskLinkOn() ? (deskLinkError ? 'error' : 'on') : 'off', error: deskLinkError, connected: deskNotice, suggestion: (() => { const c = deskSession.current(); return c && c.state === 'ended' && c.suggestion ? { label: require('./src/desk-outcome').LABELS[c.suggestion.outcome] || '', outcome: c.suggestion.outcome, followUpDays: c.suggestion.followUpDays } : null; })() },
    next: cardFlow.pending ? `Next: ${cardFlow.pending.business} (loads when this call ends)` : '',
    walkthrough: walkthroughOn,
    choices: listChoices ? listChoices.items.map((x) => ({ id: x.row.id, text: callListLib.cardText(x.row) })) : null,
    query: listChoices ? listChoices.query : ''
  };
}
const sendListState = (notice) => send('calllist:state', listStateNow(notice));
// ---- the per-call paste (src/call-card.js): the call desk's "Copy for Cue" block -> this call's business context ----
// In memory only (the selection above); the phone goes to the call's note record and nowhere else. Never touches the profile.
const callCard = require('./src/call-card');
const { scrubTurns } = require('./src/note-scrub');
const cardFlow = require('./src/card-flow').createCardFlow({
  sel: listSel, isLive: () => callIsLive(),
  hooks: { select: (row) => selectListRow(row), reset: () => { listChoices = null; setChoiceKeys(false); setWalkthrough(false, ''); }, changed: () => sendListState() }
});
const endCardCall = () => cardFlow.endCall();
const pasteCallCard = (raw) => cardFlow.paste(raw);
// ---- the desk link (src/desk-bridge.js): the call desk hands the card over on this PC, never in a URL, and reads the outcome suggestion back ----
const deskSession = require('./src/desk-session').createDeskSession();
const deskBridgeLib = require('./src/desk-bridge');
let deskLinkError = '';
let deskNotice = '';
const deskLinkOn = () => store.getSettings().deskLink !== false;
const deskBridge = deskBridgeLib.createDeskBridge({
  version: require('./package.json').version,
  enabled: deskLinkOn,
  // the profile's own addresses always count, even after Cue's saved settings (an early save holds the empty default)
  origins: () => [...new Set([...(store.getSettings().deskOrigins || []), ...((edition.settings && edition.settings.deskOrigins) || [])])],
  session: deskSession,
  busy: () => deskSession.state() === 'call' || callIsLive(),
  loadCard: (raw) => pasteCallCard(raw),
  refuse: (raw) => pasteCallCard(raw),
  clearReady: () => pasteCallCard(''), // the desk's Skip/Next: the same empty paste a refused card uses
  onTest: () => { deskNotice = 'Connected to the desk'; sendListState(); setTimeout(() => { deskNotice = ''; sendListState(); }, 8000).unref(); }
});
async function startDeskLink() {
  deskLinkError = '';
  if (!deskLinkOn()) { deskBridge.close(); sendListState(); return; }
  const r = await deskBridge.listen();
  if (!r.ok) deskLinkError = r.error;
  sendListState();
}
ipcMain.handle('desk:link', (_e, on) => { store.setSettings({ deskLink: !!on }); if (on) return startDeskLink().then(() => ({ ok: !deskLinkError, error: deskLinkError })); deskBridge.close(); sendListState(); return { ok: true }; });
// cue://wake carries no data: it only opens Cue. Anything after "wake" is ignored.
function onWake(url) {
  if (!/^cue:\/\/wake(?:[/?#]|$)/i.test(String(url || ''))) return;
  if (win && !win.isDestroyed()) { try { if (win.isMinimized()) win.restore(); win.show(); } catch (_) {} }
  sendListState();
}
ipcMain.handle('call-card:paste', () => pasteCallCard(clipboard.readText()));
ipcMain.handle('call-card:detect', () => callCard.looksLikeCard(clipboard.readText()));
function setChoiceKeys(on) {
  for (const k of choiceKeys) { try { globalShortcut.unregister(k); } catch (_) {} }
  if (!on) return;
  choiceKeys.forEach((k, i) => { try { globalShortcut.register(k, () => chooseListItem(i)); } catch (_) {} });
}
function selectListRow(row) { listChoices = null; setChoiceKeys(false); listSel.select(row, Date.now()); const booked = !!(row && row.kind === 'booked'); setWalkthrough(booked, booked ? 'Walkthrough booked: walkthrough mode ON.' : ''); sendListState(); }
function clearListRow() { cardFlow.clear(); listChoices = null; setChoiceKeys(false); listSel.clear(Date.now()); setWalkthrough(false, 'Cleared.'); sendListState('Cleared.'); }
function chooseListItem(i) { const it = listChoices && listChoices.items[i]; if (it) selectListRow(it.row); }
function refreshList(quiet) {
  const r = listStore.refresh();
  if (r.changed) {
    const cur = listSel.current();
    if (cur) { const fresh = listStore.rows().find((x) => x.id === cur.row.id); if (fresh) cur.row = fresh; }
    if (listSeen && !quiet && !r.error) send('status', { message: `List updated (${listStore.count()} businesses).` });
    if (!r.error) listSeen = true;
    sendListState();
  }
  return r;
}
/** A line from my mic while no call is live: "I'm going to call X". Returns true when it was a list command (dropped from the transcript). */
function handleListMic(turn) {
  if (!state.capturing || (practice && practice.active) || callIsLive(turn.ts || Date.now())) return false;
  if (listChoices) {
    const c = callListLib.parseChoice(turn.text, listChoices.items);
    if (c && c.clear) { clearListRow(); return true; }
    if (c && c.index != null) { chooseListItem(c.index); return true; }
  }
  const intent = callListLib.parseIntent(turn.text);
  if (!intent) return false;
  refreshList(true);
  if (!listStore.count()) return false; // no list here: it is just talk
  const m = listStore.search(intent.query);
  if (m.status === 'clear') { selectListRow(m.matches[0].row); return true; }
  if (m.status === 'ambiguous') {
    listChoices = { query: intent.query, items: m.matches };
    setChoiceKeys(true);
    sendListState(); return true;
  }
  listChoices = null; setChoiceKeys(false);
  sendListState(`No match for "${intent.query.slice(0, 40)}" in the call list. Use Pick to search.`);
  return true;
}
setInterval(() => {
  try {
    if (!state.capturing) return;
    const wasEnded = deskSession.state() === 'ended'; deskSession.observe(realTurns()); if (!wasEnded && deskSession.state() === 'ended') sendListState();
    refreshList(false);
    // The call is over (25 s quiet): the card goes away. The note still gets its list id from the history.
    const cur = listSel.current();
    if (cur && cur.callTs != null && !callIsLive()) endCardCall();
    else cardFlow.tick();
  } catch (_) {}
}, 5000).unref();
// One kit per call profile: its brief + lessons
// (src/call-learning.js) and its note taker (src/call-session.js). The profile is
// fixed for a whole listening session; a switch applies at the next listen.
const callKits = {};
let sessionProfileId = null;
const settingsProfileId = () => callProfiles.profileFor(store.getSettings().callProfile).id;
// Local Ollama is required only when the model chain names it. A handover build without Ollama never calls it.
const localModelWanted = () => edition.edition === 'full' || (store.getSettings().callModels || []).some((m) => /^ollama\|/.test(m));
// After-call review (lessons): the owner's build reviews locally; a build whose chain is the person's own cloud
// account (callCloudAllowed) reviews on that account, on its own agent process, redacted text only.
function reviewLLMFor(prof) {
  const s = store.getSettings();
  if (edition.edition !== 'full' && !prof.localOnly && s.callCloudAllowed === true) { const llm = sideLLM(s, 'review', { fresh: true, log: (m) => console.log('[call-review]', m) }); if (llm) return llm; }
  return localReviewLLM(s);
}
function callKit(id) {
  const prof = callProfiles.profileFor(id);
  if (callKits[prof.id]) return callKits[prof.id];
  const memDir = path.join(app.getPath('userData'), 'cue-memory', prof.memSubdir);
  const profileText = () => loadProfile(memDir, { seedPath: prof.seed });
  const learning = createCallLearning({
    dir: memDir, seedPath: prof.seed, prepareProfile: prof.prepareProfile,
    reviewLLMFactory: () => reviewLLMFor(prof),
    log: (msg) => console.log('[call-learning]', prof.id, msg)
  });
  const notes = createCallNotes({
    callsDir: path.join(store.getSettings().callNotesDir || path.join(edition.edition === 'full' ? __dirname : app.getPath('userData'), 'calls'), prof.callsSubdir), // handover builds: notes in the app-data folder, not the install folder
    memDir,
    system: notesSystem({ about: prof.about, goal: prof.goal, followup: prof.followup }),
    // localOnly profiles: notes on the local model only (nothing leaves this Mac).
    notesLLM: () => (prof.localOnly ? null : notesLLM(store.getSettings(), { log: (msg) => console.log('[call-notes]', msg) })),
    fallbackLLM: () => (localModelWanted() ? localReviewLLM(store.getSettings()) : null),
    getContext: () => ({ callList: prof.useCallList ? (store.getSettings().callContext || '') : '', profileText: profileText(), extraLines: prof.readyLines(profileText()) }),
    sync: (files) => syncCallFiles(files, prof.id),
    getListRef: (ts) => listSel.refFor(ts),
    exportNote: prof.driveExport ? (n) => { const root = driveRootUsable(); if (root) driveSync.exportNote(root, n.note, n, { callerId: edition.callerId, version: CUE_VERSION }); } : null,
    exportFile: prof.driveExport ? (f) => { const root = driveRootUsable(); if (root) driveSync.exportSummary(root, f); } : null,
    log: (msg) => {
      console.log('[call-notes]', prof.id, msg);
      if (/^notes: /.test(msg)) send('status', { message: 'Call notes saved: ' + msg.slice(7) });
    }
  });
  callKits[prof.id] = { prof, memDir, profileText, learning, notes };
  return callKits[prof.id];
}
// The kit for the current (or last) listening session, else the chosen profile.
const liveKit = () => (app.isReady() ? callKit(sessionProfileId || settingsProfileId()) : null);
// Prompt settings for a profile: the call list only where the profile uses one.
// Walkthrough mode: the booked 15-minute call (src/call-walkthrough.js). Off for every new call; on by itself when the chosen
// call-list row says the walkthrough is booked, or by the Walkthrough button / Ctrl+Shift+W.
let walkthroughOn = false;
const promptSettingsFor = (prof, settings) => ({ ...(prof.useCallList ? settings : { ...settings, callContext: (settings.callContextByProfile || {})[prof.id] || '' }), walkthrough: walkthroughOn });
function setWalkthrough(on, notice) {
  on = !!on;
  if (walkthroughOn === on) return;
  walkthroughOn = on;
  sendListState(notice || (on ? 'Walkthrough mode ON: only the walkthrough lines are instant.' : 'Walkthrough mode off: cold-call lines are back.'));
  // The call prompt changes: prime it again now so the next reply is not slowed down.
  if (state.capturing && sessionProfileId) {
    try {
      const settings = store.getSettings(), kit = callKit(sessionProfileId);
      warmLocalCallModels(modelSettingsFor(kit.prof, settings), { system: MODES.call.buildSystem(kit.learning.block(), settings.aiRules || '', promptSettingsFor(kit.prof, settings)), log: (msg) => console.log('[call-llm]', msg) }).catch(() => {});
    } catch (e) { console.log('[cue] walkthrough re-prime failed:', e && e.message); }
  }
}
// Model settings for a profile: localOnly profiles never use a cloud model.
const modelSettingsFor = (prof, settings) => (prof.localOnly ? { ...settings, callCloudAllowed: false } : settings);
// Strict redaction for the profile of the current (or next) session.
const strictRedaction = () => !!callProfiles.profileFor(state.capturing && sessionProfileId ? sessionProfileId : settingsProfileId()).strictRedaction;
let meetingMemory = null; // persists the transcript per meeting + notes; see src/meeting-memory.js
let restoredTurns = []; // turns of an interrupted meeting resumed at launch, replayed to the renderer once
// -------- slides state (memory-only, never written to disk) --------
let slideStore = createSlideStore({ maxSlides: 50 });
let slideTimer = null;
let slideLastHash = null;
let slideStableCount = 0;
let slideBusy = false;
let slideDisabled = false; // set when the chat key rejects slide captions (stops cost spam)
let slideTxCursor = 0; // transcript.length at last emitted slide
const FLUSH_MS = 900;
const STREAM_INACTIVITY_MS = 25000; // abort a stalled LLM stream so state.busy can't wedge forever
const MIN_BYTES = Math.floor(16000 * 2 * 0.12); // ~0.12s
const RMS_GATE = 180;
let flushTimer = null;
let whisperModelManager = null;
let localWhisperTranscriber = null;
let activeWhisperModelId = null;
let desiredCaptureState = false;
let captureTransition = Promise.resolve(false);

// -------- streaming STT state --------
let streamingSTT = { you: null, them: null }; // streaming STT instances per channel
let streamingMode = false; // true when using WebSocket streaming STT
const vad = {
  you: new AdaptiveVAD({
    onsetThreshold: 220,
    offsetThreshold: 130,
    silenceFrames: 18,       // ~540ms silence before end
    onSpeechStart: () => send('vad:state', { channel: 'you', speaking: true }),
    onSpeechEnd: (dur) => send('vad:state', { channel: 'you', speaking: false, durationMs: dur })
  }),
  them: new AdaptiveVAD({
    onsetThreshold: 200,
    offsetThreshold: 120,
    silenceFrames: 20,       // ~600ms for remote audio (more forgiving)
    onSpeechStart: () => send('vad:state', { channel: 'them', speaking: true }),
    onSpeechEnd: (dur) => send('vad:state', { channel: 'them', speaking: false, durationMs: dur })
  })
};
// Pre-speech ring buffers (300ms) so we never clip the start of a word
const ringBuffers = {
  you: new AudioRingBuffer(300, 16000),
  them: new AudioRingBuffer(300, 16000)
};

const autoReply = new AutoReplyScheduler({
  run: () => runFeature('call'),
  isEnabled: () => state.capturing && store.getSettings().autoReply !== false
});

function pushTranscript(turn) {
  // Before anything else sees it (screen, transcript, meetings.json, notes, any model):
  // sensitive numbers (card numbers, and in the full build more) are replaced with labels such as [CARD].
  turn.text = redactSensitive(turn.text, { strict: strictRedaction() });
  // Practice call: the prospect's voice comes from Cue itself; the speakers'
  // copy (system audio, or the mic without headphones) is dropped.
  if (practice && practice.active && !turn.practice) {
    if (turn.channel === 'them' || !practice.onYou(turn)) return false;
    turn.practice = true;
  }
  // Call list: "I'm going to call ..." (my mic, no call live) picks the business; that line is not part of any call.
  if (turn.channel === 'you' && !turn.practice) { try { if (handleListMic(turn)) return false; } catch (e) { console.log('[call-list]', e && e.message); } }
  transcript.push(turn);
  if (turn.channel === 'them' && !turn.practice) {
    // A prospect is talking: this is the call. The chosen business belongs to it; close matches left open are dropped.
    if (listChoices) { listChoices = null; setChoiceKeys(false); sendListState(); }
    try {
      const ts = liveCallTs();
      const cur = listSel.current();
      if (ts != null && cur && cur.callTs != null && cur.callTs !== ts) endCardCall(); // another dial: the earlier business is done (a waiting card becomes this call's)
      if (ts != null) listSel.callStarted(ts);
    } catch (_) {}
  }
  autoReply.onTurn(turn);
  if (state.capturing && !turn.practice && store.getSettings().callNotes !== false) { const k = liveKit(); if (k) k.notes.onTurn(realTurns()); }
  if (transcript.length > MAX_TRANSCRIPT_TURNS) transcript.splice(0, transcript.length - MAX_TRANSCRIPT_TURNS);
  // Meeting notes use the chat provider: never for practice, never for local-only profiles.
  if (meetingMemory && !turn.practice && !callProfiles.profileFor(state.capturing && sessionProfileId ? sessionProfileId : settingsProfileId()).localOnly) meetingMemory.onTurn(turn);
  return true;
}

// Lighter overlay (build.json "lightOverlay"): no blur effects, a solid panel instead; less work for a PC without a strong graphics card.
const LIGHT_OVERLAY_CSS = '*, *::before, *::after { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; } :root { --panel-bg: rgba(22,22,26,0.95) !important; --bg: rgba(22,22,26,0.95) !important; }';

function send(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }

function getWhisperRuntime() {
  const base = { isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath(), platform: process.platform, environment: process.env };
  // Windows: the NVIDIA GPU build when the person (or the benchmark) switched it on and it is installed; else the CPU build.
  if (process.platform === 'win32' && process.arch === 'x64' && (store.getSettings().localWhisper || {}).gpu === true) {
    const gpu = locateWhisperRuntime({ ...base, architecture: 'x64-cuda' });
    if (gpu.available) return gpu;
    console.log('[cue] GPU speech engine is not installed; using the CPU build.');
  }
  return locateWhisperRuntime({ ...base, architecture: process.arch });
}

function publishTranscript(channel, text) {
  if (!text || !text.trim()) return;
  const turn = { channel, text: text.trim(), ts: Date.now() };
  if (!pushTranscript(turn)) return;
  send('transcript', turn);
  send('stt:final', { channel, text: turn.text });
}

// 4 to 6 speech-engine threads: about half the logical cores (the physical cores), nothing left idle on a small PC.
const autoSttThreads = () => Math.max(4, Math.min(6, Math.floor(require('os').cpus().length / 2)));

async function startLocalWhisper(settings) {
  if (!whisperModelManager) throw new Error('The local Whisper model manager is not ready.');
  const localSettings = settings.localWhisper || {};
  const model = requireWhisperModel(localSettings.modelId || 'base.en');
  const runtime = getWhisperRuntime();
  if (!runtime.available) throw new Error(runtime.message);
  activeWhisperModelId = model.id;
  let transcriber = null;
  try {
    const modelPath = await whisperModelManager.verifyInstalledModel(model.id).catch((error) => {
      if (error.code === 'ENOENT') {
        throw new Error(`Download the ${model.id} model in Settings → Audio before listening.`);
      }
      throw error;
    });

    transcriber = new LocalWhisperTranscriber({
      sessionOptions: {
        executablePath: runtime.executablePath,
        runtimeDirectory: runtime.runtimeDirectory,
        modelPath,
        language: model.englishOnly ? 'en' : (localSettings.language || 'auto'),
        threads: Number(localSettings.threads) || (edition.sttThreadsAuto ? autoSttThreads() : 0),
        tinydiarize: model.tinydiarize
      },
      onTranscript: publishTranscript,
      onSpeechState: (channel, speaking, durationMs) => {
        send('vad:state', { channel, speaking, durationMs });
      },
      onStatus: (status) => send('stt:status', { provider: 'local', ...status }),
      onError: (error) => {
        sttDisabled = true;
        console.log('[local-whisper] error', error && error.message);
        send('stt:status', { provider: 'local', status: 'error' });
        send('status', { message: `Local transcription error: ${error.message}. Audio was not sent to a cloud fallback.` });
      }
    });

    localWhisperTranscriber = transcriber;
    await transcriber.start();
  } catch (error) {
    if (localWhisperTranscriber === transcriber) localWhisperTranscriber = null;
    activeWhisperModelId = null;
    if (transcriber) await transcriber.forceStop().catch(() => {});
    throw error;
  }
}

async function getWhisperOverview() {
  if (!whisperModelManager) throw new Error('The local Whisper model manager is not ready.');
  const runtime = getWhisperRuntime();
  const models = await whisperModelManager.listModels();
  return {
    runtime: {
      available: runtime.available,
      version: runtime.version,
      target: runtime.target,
      message: runtime.message || null
    },
    models
  };
}

// -------- window --------
// The window has a transparent, click-through strip on each side of the main column so
// the history sidebar can slide out left or right. Must match --main-w/--side-w in
// styles.css. Saved windowX is the main column's x, not the window's.
const MAIN_W = 700, SIDE_W = 300;

function saveWindowPosition() {
  if (!win || win.isDestroyed()) return;
  const [x, y] = win.getPosition();
  store.setSettings({ windowX: x + SIDE_W, windowY: y });
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const W = SIDE_W + MAIN_W + SIDE_W, H = 600;

  const savedSettings = store.getSettings();
  let startX = Math.round(workArea.x + (workArea.width - MAIN_W) / 2);
  let startY = workArea.y + 6;

  if (savedSettings.windowX !== null && savedSettings.windowY !== null) {
    const clampedX = Math.max(workArea.x - MAIN_W + 100, Math.min(savedSettings.windowX, workArea.x + workArea.width - 100));
    // Keep the whole window on screen, not just a 40px sliver of it. The old
    // `- 40` let a 600px-tall window sit at y=607 on a 960px display, pushing
    // the composer and action row off the bottom edge with no way to reach them.
    const clampedY = Math.max(workArea.y, Math.min(savedSettings.windowY, workArea.y + workArea.height - H));
    startX = clampedX;
    startY = clampedY;
  }

  const winOptions = {
    width: W,
    height: H,
    x: startX - SIDE_W,
    y: startY,
    enableLargerThanScreen: true,
    // The window is shown inactive and never takes focus, so without this macOS spends the
    // first click only activating it and a press on the drag handle does nothing.
    acceptFirstMouse: true,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: true,
    skipTaskbar: !edition.processName, // a handover build is visible in the taskbar
    alwaysOnTop: true,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  };

  // Fix 1: On Windows, set type:'toolbar' which sets WS_EX_TOOLWINDOW.
  // This removes the window from Alt+Tab AND the taskbar entirely.
  // On macOS, this is not needed (dock hiding + Mission Control handle it).
  // (A handover build stays in the taskbar and Alt+Tab: no toolbar window type.)
  if (isWindows && !edition.processName) {
    winOptions.type = 'toolbar';
  }

  win = new BrowserWindow(winOptions);

  // Fix 2: Only call setContentProtection if the OS supports it, and only on
  // a session where it will not blank the window out for the user themself
  // (see WIN_IS_LOCAL_CONSOLE_SESSION above — RDP/VM/Cloud-PC-style sessions
  // render a WDA_EXCLUDEFROMCAPTURE window fully invisible, not just hidden
  // from capture). On older builds, or a non-local-console Windows session,
  // we skip it silently and send a warning to the renderer instead.
  const shouldProtect = !process.env.CUE_NO_PROTECT && WIN_IS_LOCAL_CONSOLE_SESSION;
  if (shouldProtect) {
    if (isLinux) {
      // setContentProtection has no effect on Linux (no windowing-system-level
      // capture-exclusion primitive it can map to) — skip the no-op call and
      // say so, rather than pretending the window is hidden from screen shares.
      console.log('[cue] Running on Linux: native screen protection (setContentProtection) is not supported and has been skipped.');
    } else if (WIN_SUPPORTS_CONTENT_PROTECTION) {
      win.setContentProtection(true);
    } else {
      // Will notify the renderer after it loads
      console.log(`[cue] Windows build ${WIN_BUILD} < 19041 — setContentProtection not supported. Window may appear in screen shares.`);
    }
  } else if (isWindows && !WIN_IS_LOCAL_CONSOLE_SESSION && !process.env.CUE_NO_PROTECT) {
    console.log(`[cue] Windows session is not a local console session (SESSIONNAME=${process.env.SESSIONNAME}) — skipping setContentProtection so the window stays visible to you. Window may appear in screen shares.`);
  }

  win.setAlwaysOnTop(true, 'screen-saver', 1);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (isMac && typeof win.setHiddenInMissionControl === 'function') win.setHiddenInMissionControl(true);

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  let moveSaveTimer = null;
  win.on('moved', () => {
    clearTimeout(moveSaveTimer);
    moveSaveTimer = setTimeout(saveWindowPosition, 500);
  });

  const WINDOW_TITLE = edition.processName || 'Microsoft Edge Update'; // a handover build uses its honest name
  win.setTitle(WINDOW_TITLE); // set before load

  win.webContents.on('did-finish-load', () => {
    win.showInactive();
    win.setTitle(WINDOW_TITLE);
    if (edition.lightOverlay) win.webContents.insertCSS(LIGHT_OVERLAY_CSS).catch(() => {});
    if (restoredTurns.length) {
      // A meeting was in progress when cue last exited: put its transcript back
      // in the sidebar so Recap / Follow-up pick up where the conversation was.
      const turns = restoredTurns;
      restoredTurns = [];
      send('transcript:restore', { turns });
      const ageMin = Math.max(1, Math.round((Date.now() - turns[turns.length - 1].ts) / 60000));
      send('status', { message: `Resumed your meeting from ${ageMin} min ago (${turns.length} turns restored).` });
    }
    // Warn about missing content protection on old Windows builds
    if (isWindows && shouldProtect && !WIN_SUPPORTS_CONTENT_PROTECTION) {
      send('status', {
        message: `Heads up: your Windows version (build ${WIN_BUILD}) does not support screen-share hiding. Upgrade to Windows 10 build 19041+ or Windows 11 to enable invisibility in screen shares.`
      });
    }
    // Warn when protection was skipped because this is not a local console
    // session (RDP / Cloud PC / VM console) — see WIN_IS_LOCAL_CONSOLE_SESSION.
    if (isWindows && !process.env.CUE_NO_PROTECT && !WIN_IS_LOCAL_CONSOLE_SESSION) {
      send('status', {
        message: 'Heads up: screen-share hiding is off for this session (remote desktop / cloud PC / VM sessions can render the window invisible to you as well when it is on). The window will be visible in screen shares here.'
      });
    }
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    console.log('[cue] renderer gone', JSON.stringify(d));
    recordEvent({ level: 'fatal', event: 'renderer_gone', code: d && d.reason, msg: 'renderer process ended: ' + JSON.stringify(d), frame: 'BrowserWindow' });
  });
}

// -------- STT flushing (batch mode fallback) --------
// Said once when listening has no transcription path at all. With publik
// selected and connected, src/stt.js transcribes through publik API, so this
// only shows when publik is not set up (or its key was revoked) or another
// provider without an audio key is selected.
function noTranscriptionMessage(settings) {
  const tail = 'Screen and coding features work without it.';
  if (settings.provider === publik.PUBLIK_PROVIDER) {
    return `Listening needs publik API to be connected. Set it up or press Reconnect in Settings, or choose Local transcription. ${tail}`;
  }
  // publik first: it transcribes with no key of the person's own.
  if (publikBuild.available) {
    return `Transcription is off. Switch to publik in Settings to transcribe with no API key. You can also pick Local in Settings › Audio, or add an OpenAI or Groq key. ${tail}`;
  }
  return `Transcription is off. Pick Local in Settings › Audio to transcribe on this computer with no key, or add an OpenAI or Groq key. ${tail}`;
}

async function flushChannel(channel) {
  if (state.transcribing[channel]) return;
  const chunks = buffers[channel];
  buffers[channel] = [];
  const windowPcm = chunks.length ? Buffer.concat(chunks) : null;
  // silence gate: a window that is too short or too quiet is not speech
  const voiced = windowPcm && windowPcm.length >= MIN_BYTES && rms16(windowPcm) >= RMS_GATE ? windowPcm : null;
  const settings = store.getSettings();
  const stt = createSTT(settings);
  let pcm = voiced;
  if (stt.providers[0] === publik.PUBLIK_PROVIDER) {
    // publik API: whole utterances, so two busy channels stay under the
    // key's 60 requests a minute (src/publik-stt-batcher.js).
    pcm = publikSttBatchers[channel].push(voiced);
  } else {
    publikSttBatchers[channel].reset();
  }
  if (!pcm) return;
  // After publik refused for good (balance used up, a refused request), do
  // not send every utterance again; listening resumes on the next start or
  // a Settings save, which clear sttDisabled.
  if (sttDisabled && stt.providers[0] === publik.PUBLIK_PROVIDER) return;

  state.transcribing[channel] = true;
  try {
    if (!stt.available) {
      if (!sttDisabled) { sttDisabled = true; send('status', { message: noTranscriptionMessage(settings) }); }
      return;
    }
    const res = await stt.transcribe(pcm);
    if (res.error) {
      handleSttError(res.error, settings);
      return;
    }
    if (res.text && res.text.trim() && res.text.trim().length > 1 && !/^[?!.,;:\-…]+$/.test(res.text.trim())) {
      const turn = { channel, text: res.text.trim(), ts: Date.now() };
      if (pushTranscript(turn)) send('transcript', turn);
    }
  } catch (e) {
    console.log('[stt] error', e && e.message);
    recordEvent({ level: 'error', event: 'stt_failed', msg: e && e.message ? e.message : String(e), frame: 'flushChannel', context: { channel } });
  } finally {
    state.transcribing[channel] = false;
  }
}

function handleSttError(err, settings) {
  console.log('[stt] error', err.provider, err.status, err.code, err.message);
  // Recorded before the early return, because the second and hundredth
  // occurrence still tell you the state cue is stuck in.
  recordEvent({
    level: 'error',
    event: 'stt_rejected',
    code: err.code || (err.status ? 'http_' + err.status : null),
    msg: err.message,
    frame: 'handleSttError',
    context: { provider: err.provider, status: err.status || null, alreadyDisabled: sttDisabled },
  });
  if (sttDisabled) return;
  if (err.provider === publik.PUBLIK_PROVIDER) {
    // publik API: busy (429), unreachable (5xx, network) or a timeout is
    // passing; say so at most once a minute and keep listening. Anything
    // else (balance used up, key revoked, a refused request) stops
    // transcription with the gateway's own sentence and its one button --
    // "update your key" is wrong for a key cue minted.
    const passing = err.status === 429 || !err.status || err.status >= 500;
    if (passing) {
      const now = Date.now();
      if (now - publikSttNoticeAt > 60000) { publikSttNoticeAt = now; send('status', { message: `Transcription paused: ${err.message}` }); }
      return;
    }
    sttDisabled = true;
    send('status', { message: `Transcription stopped: ${err.message}`, action: err.action || null });
    if (err.action) publikHandleErrorAction(err.action);
    return;
  }
  const isQuota = err.status === 429 || err.code === 'RESOURCE_EXHAUSTED' || (err.message && err.message.includes('Quota exceeded'));
  const noAccess = err.status === 403 || err.status === 401 || err.code === 'model_not_found' || isQuota;
  sttDisabled = true; // stop hammering the API every few seconds
  if (noAccess) {
    send('status', { message: `Transcription off: your ${err.provider} key was rejected or hit a quota limit. Update your key in Settings to resume.` });
  } else {
    send('status', { message: 'Transcription error (' + err.provider + '): ' + err.message });
  }
}

function startFlushLoop() {
  if (flushTimer) return;
  flushTimer = setInterval(() => { flushChannel('you'); flushChannel('them'); }, FLUSH_MS);
}
function stopFlushLoop() { if (flushTimer) { clearInterval(flushTimer); flushTimer = null; } }

// -------- streaming STT setup --------
function initStreamingSTT() {
  const settings = store.getSettings();
  streamingMode = false;

  ['you', 'them'].forEach((channel) => {
    let instance = null; // set below; lets the callbacks tell a stale instance from the live one
    const sttInstance = createStreamingSTT(settings, channel, {
      onTranscript: (ch, text) => {
        if (instance && streamingSTT[ch] !== instance) return; // stale instance after a stop/start

        const turn = { channel: ch, text, ts: Date.now() };
        if (!pushTranscript(turn)) return;
        send('transcript', turn);
        send('stt:final', { channel: ch, text: turn.text });
      },
      onInterim: (ch, text) => {
        if (instance && streamingSTT[ch] !== instance) return;
        send('stt:interim', { channel: ch, text: redactSensitive(text, { strict: strictRedaction() }) });
      },
      onError: (err) => {
        // A socket torn down by a quick stop/start can still report an error a
        // moment later; acting on it would kill the sessions that replaced it
        // and start the batch loop alongside them (double transcription).
        if (instance && streamingSTT[channel] !== instance) return;
        console.log('[streaming-stt] error', err.provider, err.message);
        const batchFallbackAvailable = createSTT(settings).available;
        stopStreamingSTT(); // close WebSockets and clear keep-alive intervals
        if (batchFallbackAvailable) {
          send('status', { message: `Streaming transcription (${err.provider}) error: ${err.message}. Falling back to batch mode.` });
          startFlushLoop();
        } else if (!sttDisabled) {
          sttDisabled = true;
          send('status', { message: `Transcription stopped (${err.provider}): ${err.message}. The selected provider has no batch fallback.` });
        }
        streamingMode = false;
      },
      onStatusChange: (ch, status) => {
        send('stt:status', { channel: ch, status });
        if (status === 'connected') {
          console.log(`[streaming-stt] ${ch} channel connected`);
        }
      }
    });

    if (sttInstance.type === 'streaming' && sttInstance.instance) {
      instance = sttInstance.instance;
      streamingMode = true;
      streamingSTT[channel] = instance;
      instance.connect();
    }
  });

  return streamingMode;
}

function stopStreamingSTT() {
  ['you', 'them'].forEach((channel) => {
    if (streamingSTT[channel]) {
      streamingSTT[channel].disconnect();
      streamingSTT[channel] = null;
    }
  });
  streamingMode = false;
}

// -------- slides: auto tracking (opt-in, memory-only) --------
// Cheap hash poll (32px thumbnail) every intervalMs; full-res VLM caption only
// on stable change. Never blocks runFeature (own slideBusy flag). Images are
// never stored — only hash + caption + transcript window.
function getSlidesConfig() {
  return clampSlidesConfig(store.getSettings().slides || {});
}

async function captureHashFrame() {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 32, height: 32 }
  });
  if (!sources.length) return null;
  const img = sources[0].thumbnail;
  if (!img || img.isEmpty()) return null;
  const size = img.getSize();
  const bmp = img.toBitmap();
  if (!bmp || !size.width || !size.height) return null;
  return { width: size.width, height: size.height, data: bmp };
}

async function captionSlide(imageDataUrl, transcriptSlice) {
  const settings = store.getSettings();
  const llm = createLLM(settings);
  if (!llm.ready) throw new Error(llm.configurationError || 'Complete the provider settings.');
  let watchdog = null;
  const stalled = new Promise((_res, reject) => {
    watchdog = setTimeout(() => reject(new Error('slide caption timed out')), STREAM_INACTIVITY_MS);
  });
  try {
    return await Promise.race([
      llm.stream({
        system: buildSlideSystem(),
        turns: [{ role: 'user', text: buildSlideUser(transcriptSlice) }],
        imageDataUrl,
        maxTokens: 300,
        onToken: () => {}
      }),
      stalled
    ]);
  } finally {
    clearTimeout(watchdog);
  }
}

async function pollSlides() {
  if (!state.capturing || slideBusy || slideDisabled) return;
  const cfg = getSlidesConfig();
  if (!cfg.enabled) return;
  if (slideStore.count() >= cfg.maxSlides) return;
  let frame = null;
  try {
    frame = await captureHashFrame();
  } catch {
    return;
  }
  if (!frame) return;
  const newHash = hashRGBA(frame.width, frame.height, frame.data);
  if (!newHash) return;
  const decision = shouldEmitSlide(slideLastHash, newHash, {
    threshold: cfg.threshold,
    stableCount: slideStableCount,
    requiredStable: DEFAULT_STABLE_REQUIRED
  });
  slideStableCount = decision.stableCount;
  if (!decision.emit) {
    if (slideLastHash && decision.distance != null && decision.distance <= cfg.threshold) slideLastHash = slideLastHash;
    return;
  }
  slideLastHash = newHash;
  slideStableCount = decision.stableCount;
  // Stable change: take one full-res frame and caption it.
  slideBusy = true;
  try {
    const imageDataUrl = await captureScreenshot();
    if (!imageDataUrl) return;
    const txStart = slideTxCursor;
    const txEnd = transcript.length;
    const slice = transcript.slice(txStart, txEnd).slice(-8);
    const caption = (await captionSlide(imageDataUrl, slice) || '').trim();
    if (!caption) return;
    const slide = slideStore.add({ hash: newHash, caption, txStart, txEnd });
    slideTxCursor = txEnd;
    send('slides:update', { count: slideStore.count(), last: slide });
    recordEvent({ level: 'info', event: 'slide_captured', msg: 'slide ' + slideStore.count() + ' captioned' });
  } catch (e) {
    const msg = (e && e.message) || String(e);
    if (/429|quota|401|403|model_not_found/i.test(msg)) {
      slideDisabled = true;
      send('status', { message: 'Slide captions paused: ' + msg });
    } else {
      console.log('[slides] caption failed', msg);
    }
  } finally {
    slideBusy = false;
  }
}

function startSlideLoop() {
  // Slide captions go to the chat provider: never during a local-only call.
  if (callProfiles.profileFor(sessionProfileId || settingsProfileId()).localOnly) return;
  stopSlideLoop();
  const cfg = getSlidesConfig();
  slideTimer = setInterval(() => { pollSlides().catch(() => {}); }, cfg.intervalMs);
  if (slideTimer.unref) slideTimer.unref();
}

function stopSlideLoop() {
  if (slideTimer) { clearInterval(slideTimer); slideTimer = null; }
}

function resetSlidesSession() {
  slideStore.clear();
  slideLastHash = null;
  slideStableCount = 0;
  slideBusy = false;
  slideDisabled = false;
  slideTxCursor = transcript.length;
}

// -------- audio routing (streaming or batch) --------
// Per-channel level report every few seconds while capturing, so "cue never
// hears me" reports can be told apart: no chunks (capture never reached the
// main process), chunks but rms≈0 (a silent/muted device), or healthy audio
// that the transcriber is dropping.
const AUDIO_LEVEL_LOG_MS = 5000;
const audioLevels = { you: { chunks: 0, peakRms: 0 }, them: { chunks: 0, peakRms: 0 }, lastLog: 0 };
function noteAudioLevel(channel, buf) {
  const lv = audioLevels[channel];
  lv.chunks++;
  if (buf.length >= 2) lv.peakRms = Math.max(lv.peakRms, rms16(buf));
  const now = Date.now();
  if (now - audioLevels.lastLog < AUDIO_LEVEL_LOG_MS) return;
  audioLevels.lastLog = now;
  const fmt = (c) => `${c}: chunks=${audioLevels[c].chunks} peakRms=${Math.round(audioLevels[c].peakRms)}`;
  console.log(`[audio] ${fmt('you')} | ${fmt('them')} (gate=${RMS_GATE}, mode=${localWhisperTranscriber ? 'local' : streamingMode ? 'streaming' : 'batch'})`);
  audioLevels.you = { chunks: 0, peakRms: 0 };
  audioLevels.them = { chunks: 0, peakRms: 0 };
}

function routeAudio(channel, pcmBuffer) {
  const buf = Buffer.from(pcmBuffer);
  noteAudioLevel(channel, buf);
  if (channel === 'you' && practice && practice.active) practice.feedMic(buf);

  if (localWhisperTranscriber) {
    localWhisperTranscriber.push(channel, buf);
    return;
  }

  // Always run through VAD for speech state detection
  vad[channel].processChunk(buf);

  // Keep pre-speech buffer
  ringBuffers[channel].write(buf);

  if (streamingMode && streamingSTT[channel]) {
    // Streaming mode: send raw PCM directly to the WebSocket
    streamingSTT[channel].sendAudio(pcmBuffer);
  } else {
    // Batch mode: accumulate in buffers for periodic flush
    buffers[channel].push(buf);
  }
}

// -------- capture toggle --------
// Mic + system audio are both captured in the RENDERER (getUserMedia for the mic,
// getDisplayMedia loopback for system audio) so they run inside cue's own process
// and use cue's own Screen-Recording grant — no separate helper binary to authorize.
async function setCapturing(active) {
  if (active === state.capturing) return state.capturing;

  if (active) {
    sttDisabled = false; // reset on re-enable
    const settings = store.getSettings();
    // Preload the call models in parallel with STT start-up; ACP agents get a
    // fresh session so the last call is not in their context.
    newAcpCall();
    // Lessons saved since the last session go into this session's prompt now; the
    // prompt then stays the same until listening stops (no re-prime mid-call).
    sessionProfileId = settingsProfileId();
    // Local-only profiles: speech must be transcribed on this computer too.
    if (callProfiles.profileFor(sessionProfileId).localOnly && (settings.sttProvider || 'auto') !== 'local') {
      sessionProfileId = null; desiredCaptureState = false;
      send('status', { message: 'This profile keeps calls on this Mac: set transcription to Local (Settings) before listening. Nothing was started.' });
      send('capture:state', { active: false, streaming: false, mode: 'off' });
      return false;
    }
    const kit = callKit(sessionProfileId);
    console.log('[cue] call profile:', sessionProfileId);
    // An updated brief from the shared folder (profile-out), only if newer and safe (src/drive-sync.js).
    if (kit.prof.driveExport) {
      const root = driveRootUsable();
      if (root) {
        try {
          driveSync.ensureFolders(root); // created when missing
          const r = driveSync.pickupProfile({ root, memDir: kit.memDir, requiredLines: kit.prof.readyLines(kit.profileText()).filter((l) => kit.profileText().includes(l)), file: kit.prof.driveProfileFile });
          if (r.applied) send('status', { message: 'Updated call brief loaded from the shared folder.' });
          else if (/^rejected/.test(r.reason)) send('status', { message: 'A new call brief in the shared folder was not used (' + r.reason.slice(10) + ').' });
        } catch (e) { console.log('[cue] profile pickup failed:', e && e.message); }
      }
    }
    kit.learning.reload();
    kit.notes.startSession();
    const warmSystem = MODES.call.buildSystem(kit.learning.block(), settings.aiRules || '', promptSettingsFor(kit.prof, settings));
    warmLocalCallModels(modelSettingsFor(kit.prof, settings), { system: warmSystem, log: (msg) => console.log('[call-llm]', msg) }).catch(() => {});
    if ((settings.sttProvider || 'auto') === 'local') {
      try {
        await startLocalWhisper(settings);
        state.capturing = true;
        console.log('[cue] capture started, mode: local');
        slideDisabled = false;
        slideTxCursor = transcript.length;
        slideStore = createSlideStore({ maxSlides: getSlidesConfig().maxSlides });
        slideLastHash = null;
        slideStableCount = 0;
        startSlideLoop();
        send('capture:state', { active: true, streaming: false, mode: 'local' });
        send('slides:update', { count: 0, last: null });
        startArmedPractice();
        return true;
      } catch (error) {
        state.capturing = false;
        desiredCaptureState = false;
        disarmPractice();
        if (error.code === 'STARTUP_CANCELLED') {
          send('stt:status', { provider: 'local', status: 'off' });
          send('capture:state', { active: false, streaming: false, mode: 'local' });
          return false;
        }
        send('stt:status', { provider: 'local', status: 'error' });
        send('status', { message: `Local transcription could not start: ${error.message} No audio was sent to a cloud provider.` });
        send('capture:state', { active: false, streaming: false, mode: 'local' });
        return false;
      }
    }

    state.capturing = true;
    // Try streaming first, fall back to batch
    const streaming = initStreamingSTT();
    if (!streaming) {
      startFlushLoop();
    }
    slideDisabled = false;
    slideTxCursor = transcript.length;
    const slideCfg = getSlidesConfig();
    slideStore = createSlideStore({ maxSlides: slideCfg.maxSlides });
    slideLastHash = null;
    slideStableCount = 0;
    startSlideLoop();
    console.log('[cue] capture started, mode:', streaming ? 'streaming' : 'batch');
    send('capture:state', { active: true, streaming: streamingMode, mode: streaming ? 'streaming' : 'batch' });
    send('slides:update', { count: 0, last: null });
    startArmedPractice();
    return true;
  }

  state.capturing = false;
  disarmPractice();
  if (practice && practice.active) practice.end('you stopped listening');
  // Stop Listening ends the call: the note is written now (it keeps its own small list reference), then the card and walkthrough mode go.
  try { const k = liveKit(); if (k && store.getSettings().callNotes !== false) k.notes.finishNow(realTurns()); } catch (_) {}
  deskSession.stop(realTurns()); // the desk reads the suggested outcome from here
  cardFlow.endCall({ keepPending: false });
  learnFromCall();
  markCallEnd();
  stopFlushLoop();
  stopStreamingSTT();
  if (meetingMemory) {
    // Write/refresh the notes for this meeting in the background so the
    // summary survives even if cue is closed before the meeting formally ends.
    meetingMemory.refreshNotes().then((notes) => {
      if (notes) send('status', { message: `Meeting notes saved (${transcript.length} turns).` });
    }).catch(() => {});
  }
  stopSlideLoop();
  buffers.you = []; buffers.them = [];
  publikSttBatchers.you.reset(); publikSttBatchers.them.reset();
  vad.you.reset(); vad.them.reset();
  ringBuffers.you.clear(); ringBuffers.them.clear();
  const stoppingLocalTranscriber = localWhisperTranscriber;
  localWhisperTranscriber = null;
  send('capture:state', { active: false, streaming: false, mode: stoppingLocalTranscriber ? 'local' : 'off' });
  if (stoppingLocalTranscriber) {
    send('stt:status', { provider: 'local', status: 'stopping' });
    try {
      await stoppingLocalTranscriber.stop();
    } catch (error) {
      console.log('[local-whisper] stop error', error && error.message);
    } finally {
      activeWhisperModelId = null;
    }
  }
  return false;
}

// Listening stopped or the transcript was cleared: save what worked on this
// call (local model only, background). Snapshot is taken before any clear.
function learnFromCall() {
  // Notes + learning for the call in progress (background), then the session summary.
  const kit = liveKit();
  if (!kit || store.getSettings().callNotes === false) return;
  const snapshot = realTurns();
  kit.notes.endSession(snapshot).then((summary) => {
    if (!summary) return;
    send('llm:start', { userBubble: 'Call session summary', small: false, category: null });
    send('llm:token', { text: summary.markdown + `\n\nSaved: ${summary.file}` });
    send('llm:done', {});
  }).catch((e) => console.log('[call-notes] summary error', e && e.message));
}

function syncCallFiles(files, profileId = callProfiles.DEFAULT_PROFILE) {
  if (!edition.syncNotes) return; // handover builds keep call notes on this computer only
  const s = store.getSettings();
  const dest = (profileId === callProfiles.DEFAULT_PROFILE ? (s.callNotesSync || '') : ((s.callNotesSyncByProfile || {})[profileId] || '')).trim();
  if (!dest || !files.length) return;
  const { execFile } = require('child_process');
  execFile('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', ...files, dest], { timeout: 30000 }, (err) => {
    if (err) console.log('[call-notes] copy to', dest, 'failed:', err.message);
  });
}

// -------- feature runner --------
async function runFeature(mode, userText) {
  if (state.busy) return;
  const def = MODES[mode];
  if (!def) return;
  state.busy = true;
  let streamSettled = false; // drop stray tokens from a stream we've already abandoned
  try {
    const settings = store.getSettings();
    const kitNow = mode === 'call' ? callKit(state.capturing && sessionProfileId ? sessionProfileId : settingsProfileId()) : null;
    const llm = mode === 'call'
      ? createCallLLM(modelSettingsFor(kitNow.prof, settings), { hardCapMs: edition.callDeadlineMs || 0, log: (msg) => console.log('[call-llm]', msg) })
      : createLLM(settings);
    const userBubble = def.userBubble !== null
      ? def.userBubble
      : (mode === 'ask' ? userText : mode === 'answerThis' ? `"${(userText || '').slice(0, 60)}${userText && userText.length > 60 ? '…' : ''}"` : null);
    const category = mode !== 'leetcode' ? detectCategory(transcript) : null;
    send('llm:start', { userBubble, small: !!def.small, category });
    const lRow = mode === 'call' && kitNow.prof.useCallList ? listRowNow() : null;
    const limited = !!(lRow && lRow.limits && lRow.limits.length);
    if (limited) { // a card with any limit: approved lines only (a fixed line for the moment, or the profile's own ready line, checked). No model text.
      const g = callCard.gateReply(lRow, realTurns());
      const q1 = g ? null : kitNow.prof.fastReply(callBoundary.turns(), { walkthrough: walkthroughOn, profileText: kitNow.profileText(), callList: callListLib.rowContext(lRow) });
      send('llm:token', { text: g || (q1 ? callCard.limitedReply(lRow, q1.text, realTurns()).text : callCard.NO_LINE) });
      send('llm:done', {});
      return;
    }
    // Live call, a common objection: the ready line from the profile pack at once, no model call.
    if (mode === 'call' && settings.callFastPath !== false) {
      const q0 = kitNow.prof.fastReply(callBoundary.turns(), { walkthrough: walkthroughOn, profileText: kitNow.profileText(), callList: kitNow.prof.useCallList ? (lRow ? callListLib.rowContext(lRow) : (settings.callContext || '')) : '' });
      const quick = q0 && !callCard.limitBlocks(lRow, q0.text) ? q0 : null; // a card limit holds a ready line back
      if (quick) {
        console.log(`[call-fast] ${quick.id}`);
        send('llm:token', { text: quick.text });
        send('llm:done', {});
        return;
      }
    }

    if (!llm.ready) {
      const message = llm.configurationError || ('Complete the ' + settings.provider + ' provider settings. Model: ' + (llm.model || 'unset') + '.');
      if (settings.provider === publik.PUBLIK_PROVIDER) {
        // No key yet: either the disclosure was never accepted (open it — the
        // mint happens only on "Sign in with publik"), or the install was
        // revoked or the last mint failed (offer Reconnect, and say why in
        // plain words). The message and its one button always agree. The app
        // never silently spends.
        send('llm:error', publik.notReadyMessage(publikState()));
        return;
      }
      // An own provider with no key, in a build that has publik: publik
      // first, the provider's proper name, one button that switches.
      send('llm:error', publikBuild.available
        ? { message: publik.ownProviderNotReadyMessage({ providerName: llm.providerName, missingKey: llm.missingKey, configurationError: message }), action: { kind: 'switch' } }
        : { message });
      return;
    }
    // Never a silent starter (CONTRACT §12.4): the first-run card — balance,
    // justification, "Link this computer & pick a plan" / "Later" — is shown
    // at least once before any starter usage is spent. Normally it appears
    // right after provisioning; this gate catches a card that was never
    // acknowledged (e.g. an install provisioned by an earlier release).
    if (settings.provider === publik.PUBLIK_PROVIDER && settings.apiKeys.publik && !settings.publik.cardShown) {
      send('llm:error', { message: 'publik API is set up. Take a look at the card, then ask again.', action: { kind: 'card' } });
      return;
    }

    let imageDataUrl = null;
    if (def.needsScreen) {
      try {
        imageDataUrl = await captureScreenshot();
        if (!imageDataUrl) throw new Error('No screen source was available.');
      }
      catch (e) {
        recordEvent({ level: 'error', event: 'screen_capture_failed', msg: e && e.message ? e.message : String(e), frame: 'captureScreenshot', context: { mode } });
        const message = process.platform === 'darwin'
          ? 'Screen capture needs permission — grant Screen Recording to cue in System Settings.'
          : process.platform === 'win32'
            ? 'Screen capture failed. Make sure cue is not blocked by Windows privacy or security software, then try again.'
            : 'Screen capture failed. Check your desktop capture permissions, then try again.';
        send('status', { message });
      }
    }

    // Follow-up / Recap have nothing to work with before anything was heard —
    // sent to the model anyway, it fabricates plausible generic output that
    // looks like a canned preset. Say so instead, and log how much context
    // every feature actually ran with.
    console.log(`[llm] mode=${mode} transcriptTurns=${transcript.length} capturing=${state.capturing}`);
    if (def.transcriptRequired && transcript.length === 0) {
      send('llm:error', { message: state.capturing
        ? 'Nothing has been transcribed yet — say something (or let the other side talk) and try again.'
        : 'Nothing captured yet — press Start session first so cue can hear the conversation.' });
      return;
    }

    const settingsForPrompt = store.getSettings();
    const modelTurns = scrubTurns(mode === 'call' ? callBoundary.turns() : transcript); // no phone number or e-mail address goes to a model
    let contextBlock = buildInterviewContext(settingsForPrompt, mode, modelTurns);
    // Summaries of the last few meetings, so "what did we agree last time?"
    // has something to draw on. Never the current meeting, never leetcode.
    const memoryBlock = mode !== 'leetcode' && meetingMemory ? meetingMemory.memoryBlock() : null;
    if (memoryBlock) contextBlock = contextBlock ? contextBlock + '\n\n' + memoryBlock : memoryBlock;
    // Live calls get their own memory instead: the call profile + lessons from past calls.
    if (mode === 'call') contextBlock = kitNow.learning.block();
    const promptSettings = mode === 'call' ? promptSettingsFor(kitNow.prof, settingsForPrompt) : settingsForPrompt;
    const system = def.buildSystem ? def.buildSystem(contextBlock, settingsForPrompt.aiRules || '', promptSettings) : (def.system || '');
    const built = def.build({ transcript: modelTurns, userText: userText || '', slots: mode === 'call' && kitNow.prof.useCallList ? [slotsNote(Date.now()), listRowNow() ? callListLib.rowContext(listRowNow()) : ''].filter(Boolean).join('\n\n') : '' });

    // Watchdog: a provider that stalls mid-stream would otherwise hang the await forever,
    // leaving state.busy = true and wedging every later question until an app restart.
    let watchdog = null;
    let rearm = () => {};
    const stalled = new Promise((_res, reject) => {
      rearm = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => reject(new Error('the model stopped responding (timed out). Please try again.')), STREAM_INACTIVITY_MS);
      };
      rearm();
    });
    try {
      await Promise.race([
        llm.stream({
          system,
          turns: [{ role: 'user', text: built }],
          imageDataUrl,
          ...(mode === 'call' ? { maxTokens: CALL_MAX_TOKENS } : {}),
          onToken: (t) => { if (streamSettled) return; rearm(); send('llm:token', { text: mode === 'call' ? cleanSpokenToken(t) : t }); },
          onResponse: settings.provider === publik.PUBLIK_PROVIDER ? (res) => publikNoteHeaders(res && res.headers) : undefined
        }),
        stalled
      ]);
    } finally {
      streamSettled = true;
      clearTimeout(watchdog);
    }
    send('llm:done', {});
    // The own key answered: it is not bad (any more).
    clearOwnKeyFailed(settings.provider);
    // Streams settle after their headers, so the charge is reconciled from
    // GET /wallet shortly after the answer — one request per answer, debounced.
    if (settings.provider === publik.PUBLIK_PROVIDER) publikScheduleWalletRefresh();
  } catch (e) {
    recordEvent({ level: 'error', event: 'llm_failed', msg: e && e.message ? e.message : String(e), frame: 'runFeature', context: { mode, provider: store.getSettings().provider } });
    // A bad own key: plain words, "Switch to publik" first, "Fix my key"
    // second; never the provider's raw 401.
    if (e && e.ownKeyFailed) {
      markOwnKeyFailed(e.ownKeyFailed.provider);
      send('llm:error', publik.ownKeyFailedMessage({ providerName: e.ownKeyFailed.providerName, publikAvailable: publikBuild.available }));
      return;
    }
    // Too slow (handover build): no error banner, the call goes on; a ready line, if any, is already on screen.
    if (e && e.code === 'CALL_DEADLINE') { send('llm:done', {}); send('status', { message: 'No reply in time, skipped.' }); return; }
    const action = e && e.action ? e.action : null;
    send('llm:error', { message: e && e.message ? e.message : String(e), action });
    if (action) publikHandleErrorAction(action);
  } finally {
    streamSettled = true;
    state.busy = false;
  }
}

// -------- IPC --------
// Redact on the way out, strip on the way in: the publik key never enters the
// renderer, and the renderer's whole-object Save can never clobber it.
ipcMain.handle('settings:get', () => store.redactForRenderer(store.getSettings()));
ipcMain.handle('settings:set', (_e, patch) => {
  sttDisabled = false;
  const before = store.getSettings();
  const beforeProvider = before.provider;
  const beforeKey = (before.apiKeys || {})[beforeProvider];
  const next = store.setSettings(store.stripRendererPatch(patch));
  // After "Fix my key" (or another provider): a refused key that is no
  // longer selected stops counting, and a new own key gets the same free
  // check as at startup.
  const nextKey = (next.apiKeys || {})[next.provider];
  if (next.provider !== beforeProvider || nextKey !== beforeKey) {
    if (ownKeyFailure && !ownKeyFailedFor(next)) { ownKeyFailure = null; publikPush(); }
    checkSelectedOwnKey();
  }
  // Restart slide polling with the new interval when capturing (keeps slides).
  if (state.capturing) startSlideLoop();
  return store.redactForRenderer(next);
});

// -------- publik API --------
// Contract: ~/publik-api-research/CONTRACT.md. The key is minted only after
// the disclosure is accepted (publik:accept-disclosure); the balance line is
// fed by the x-publik-* headers on every answer and reconciled from GET /wallet.
let publikWalletTimer = null;
let publikProvisioning = null;

// -------- a bad own key (0.2.4/0.2.5 users with a home-made OpenAI key) --------
// In memory only: the provider and a short hash of the key it refused, never
// the key. It counts while the same provider and key are selected, so a new
// key or another provider clears it by itself.
let ownKeyFailure = null;
function ownKeyHash(key) { return crypto.createHash('sha256').update(String(key || '')).digest('hex').slice(0, 16); }
function ownKeyFailedFor(settings) {
  if (!ownKeyFailure || !settings || settings.provider !== ownKeyFailure.provider) return null;
  const key = (settings.apiKeys || {})[ownKeyFailure.provider];
  if (!key || ownKeyHash(key) !== ownKeyFailure.keyHash) return null;
  return { provider: ownKeyFailure.provider, providerName: normalizeProviderName(ownKeyFailure.provider) };
}
function markOwnKeyFailed(provider) {
  const key = (store.getSettings().apiKeys || {})[provider];
  if (!key || provider === publik.PUBLIK_PROVIDER) return;
  ownKeyFailure = { provider, keyHash: ownKeyHash(key) };
  publikPush();
}
function clearOwnKeyFailed(provider) {
  if (!ownKeyFailure || ownKeyFailure.provider !== provider) return;
  ownKeyFailure = null;
  publikPush();
}

// Startup, no paid call: (1) a publik key that was revoked on the dashboard
// while cue was closed shows Reconnect at once (GET /wallet marks it), not
// "Connected" until the first question fails; (2) an own provider key is
// checked with the provider's free "list models" call.
function startupChecks() {
  const s = store.getSettings();
  if (publikBuild.available && s.apiKeys.publik && !s.publik.revoked) {
    publikRefreshWallet().catch(() => {});
  }
  checkSelectedOwnKey();
}
function checkSelectedOwnKey() {
  const s = store.getSettings();
  const provider = s.provider;
  const key = (s.apiKeys || {})[provider];
  if (!provider || provider === publik.PUBLIK_PROVIDER || !key) return;
  checkOwnKey({ provider, apiKey: key }).then((verdict) => {
    recordEvent({ level: 'info', event: 'own_key_checked', msg: verdict, frame: 'checkSelectedOwnKey', context: { provider } });
    // Only if the same key is still selected when the answer comes back.
    const now = store.getSettings();
    if (verdict === 'bad' && now.provider === provider && now.apiKeys[provider] === key) markOwnKeyFailed(provider);
  }).catch(() => {});
}

function publikDevice() {
  let deviceName = '';
  try { deviceName = os.hostname(); } catch { /* optional */ }
  return { appVersion: app.getVersion(), platform: process.platform, osVersion: os.release(), arch: process.arch, deviceName };
}

function publikState() {
  const s = store.getSettings();
  const p = s.publik || {};
  const connected = !!s.apiKeys.publik;
  const wallet = p.wallet || null;
  const claimState = (wallet && wallet.claimState) || p.claimState || 'anonymous';
  const view = {
    available: publikBuild.available,
    selected: s.provider === publik.PUBLIK_PROVIDER,
    connected,
    revoked: !!p.revoked,
    disconnected: !!p.disconnected,
    keyId: p.keyId || '',
    claimState,
    claimUrl: p.claimUrl || (wallet && wallet.claimUrl) || '',
    addCreditUrl: (wallet && wallet.addCreditUrl) || '',
    topUpUrl: (wallet && wallet.topUpUrl) || p.claimUrl || '',
    starterMicros: p.starterMicros || 0,
    balanceMicros: p.balanceMicros,
    balanceAt: p.balanceAt || 0,
    balanceLabel: publik.formatMicros(p.balanceMicros),
    wallet,
    disclosureAccepted: p.disclosureAccepted || 0,
    disclosureVersion: publikBuild.disclosureVersion,
    lastError: p.lastError || '',
    // The failure in plain words (never "fetch failed"); the raw text stays in lastError.
    problem: publik.plainProblem(p),
    // True when the last mint failed (offline, rate limited, server error),
    // as opposed to a gateway sentence such as a revoke. A failed Reconnect
    // also sets `revoked`, and the failure is still the thing to say.
    setupFailed: !!(p.lastError && p.lastErrorKind),
    // An own provider refused its key (on a question or at startup):
    // { provider, providerName } or null. Drives "Switch to publik" first.
    ownKeyFailed: ownKeyFailedFor(s),
    cardShown: !!p.cardShown,
    copy: publik.COPY,
    links: publik.LINKS
  };
  view.line = publik.balanceLine(view);
  // The status sentence on the settings card (the gateway's last answer wins
  // over the fixed revoked/disconnected copy), computed here so the renderer
  // only paints.
  view.status = publik.statusLine(view);
  // CONTRACT §12: the first-run card (shown while connected && !cardShown),
  // the settings button, and the low-starter banner — all computed here so
  // the renderer only paints.
  view.card = publik.ctaView(view);
  view.settingsCta = publik.settingsCta(view);
  view.lowStarter = publik.lowStarterNotice(view);
  return view;
}
function publikPush() { send('publik:state', publikState()); }

async function publikProvision() {
  if (publikProvisioning) return publikProvisioning;
  publikProvisioning = publik.provisionInstall({
    build: publikBuild,
    store,
    device: publikDevice(),
    log: (e) => recordEvent({ level: e.level, event: e.event, msg: e.msg, frame: 'publikProvision', context: e.context || {} })
  }).then((r) => {
    if (r.ok && r.minted) store.setPublik({ disconnected: false });
    publikPush();
    return publikState();
  }).finally(() => { publikProvisioning = null; });
  return publikProvisioning;
}

// x-publik-* headers from a streamed answer: the balance after admission
// (the hold is included), the claim state, the week. Settlement follows.
function publikNoteHeaders(headers) {
  const h = publik.readGatewayHeaders(headers);
  if (!h) return;
  const s = store.getSettings();
  const wallet = { ...(s.publik.wallet || {}) };
  if (h.balanceMicros !== null) wallet.balanceMicros = h.balanceMicros;
  if (h.claimState) wallet.claimState = h.claimState;
  if (h.weekUsedMicros !== null) wallet.weekUsedMicros = h.weekUsedMicros;
  if (h.weekBudgetMicros !== null || h.weekResetsAt) wallet.weekBudgetMicros = h.weekBudgetMicros;
  if (h.weekResetsAt) wallet.weekResetsAt = h.weekResetsAt;
  if (h.starterRemainingMicros !== null) wallet.starterRemainingMicros = h.starterRemainingMicros;
  store.setPublik({
    balanceMicros: h.balanceMicros !== null ? h.balanceMicros : s.publik.balanceMicros,
    balanceAt: Date.now(),
    claimState: h.claimState || s.publik.claimState,
    wallet,
    revoked: false
  });
  publikPush();
}

async function publikRefreshWallet() {
  const s = store.getSettings();
  if (!s.apiKeys.publik) return publikState();
  try {
    const w = await publik.fetchWallet({ baseUrl: s.publik.baseUrl || publikBuild.baseUrl, apiKey: s.apiKeys.publik });
    store.setPublik({
      wallet: w, balanceMicros: w.balanceMicros, balanceAt: Date.now(), claimState: w.claimState,
      claimUrl: w.claimUrl || (w.claimState === 'claimed' ? '' : s.publik.claimUrl), revoked: false, disconnected: false, lastError: ''
    });
  } catch (e) {
    if (e.status === 401) publikHandleRevoked(e);
    else recordEvent({ level: 'warn', event: 'publik_wallet_failed', msg: e.message, frame: 'publikRefreshWallet', context: { status: e.status || null } });
  }
  publikPush();
  return publikState();
}
function publikScheduleWalletRefresh() {
  clearTimeout(publikWalletTimer);
  publikWalletTimer = setTimeout(() => { publikRefreshWallet().catch(() => {}); }, 1500);
}

// 401 key_revoked: reprovision:true (idle sweep) → re-mint on our own with the
// same install_id; reprovision:false (removed from the dashboard) → stay
// disconnected until the user presses Reconnect.
function publikHandleRevoked(e) {
  const revokedType = !!(e && e.type === 'key_revoked');
  const silent = revokedType && e.reprovision === true;
  // "disconnected" is the dashboard/uninstaller removal only; a plain 401
  // (invalid_api_key) just asks for Reconnect.
  store.setPublik({ revoked: true, disconnected: revokedType && !silent, lastError: '' });
  if (silent) publikProvision().catch(() => {});
}
function publikHandleErrorAction(action) {
  if (!action) return;
  if (action.kind === 'reprovision') {
    publikHandleRevoked({ type: 'key_revoked', reprovision: true });
    return;
  }
  // A 401 on a question (or a transcription): the key on disk is dead. Mark
  // it now, so Settings shows Reconnect and the first Reconnect press mints.
  if (action.kind === 'reconnect' && action.revoked) {
    const s = store.getSettings();
    if (!s.apiKeys.publik || s.publik.revoked) return;
    publikHandleRevoked({ type: action.revoked === 'key_revoked' ? 'key_revoked' : 'invalid_api_key', reprovision: false });
    publikPush();
  }
}

ipcMain.handle('publik:state', () => publikState());
ipcMain.handle('publik:accept-disclosure', async () => {
  // Consent precedes mint: this is the only path that calls POST /installs
  // for a fresh install. It also selects publik if the user had moved away.
  if (!publikBuild.available) return publikState();
  store.setPublik({ disclosureAccepted: publikBuild.disclosureVersion });
  store.setSettings({ provider: publik.PUBLIK_PROVIDER });
  return publikProvision();
});
// One press reconnects: a wallet read that finds the key revoked goes on to
// mint in the same press (src/publik.js reconnectInstall).
ipcMain.handle('publik:reconnect', () => publik.reconnectInstall({
  store, refreshWallet: publikRefreshWallet, provision: publikProvision, state: publikState
}));
ipcMain.handle('publik:refresh', () => publikRefreshWallet());
ipcMain.handle('publik:disconnect', async () => {
  const s = store.getSettings();
  if (s.apiKeys.publik) {
    try { await publik.revokeInstall({ baseUrl: s.publik.baseUrl || publikBuild.baseUrl, apiKey: s.apiKeys.publik }); } catch (e) { /* the key is dropped locally regardless */ }
  }
  store.setPublik({ apiKey: '', keyId: '', revoked: false, disconnected: true, balanceMicros: null, wallet: null, lastError: '' });
  publikPush();
  return publikState();
});
// "Later" or the primary button on the first-run card: the card was shown for
// this starter grant. Touches publik.cardShown only — the key stays in place
// and the balance is kept (§12.1).
ipcMain.handle('publik:card-seen', () => {
  try { publik.markCardSeen(store); } catch (e) { recordEvent({ level: 'error', event: 'publik_card_seen_failed', msg: e.message, frame: 'publik:card-seen', context: {} }); }
  publikPush();
  return publikState();
});
// The only path a gateway-supplied URL can take out of the app: publikhq.com
// only. A link off that origin is dropped (the stored claim link stands in
// when it is safe); nothing else is ever handed to the system browser.
ipcMain.on('publik:open', (_e, url) => {
  const s = store.getSettings();
  const target = publik.resolveOpenTarget(url, s.publik.claimUrl);
  if (!target) { recordEvent({ level: 'warn', event: 'publik_open_dropped', msg: '', frame: 'publik:open', context: {} }); return; }
  shell.openExternal(target).catch(() => {});
});
ipcMain.handle('capture:toggle', () => {
  const targetState = !desiredCaptureState;
  desiredCaptureState = targetState;
  if (!targetState && !state.capturing && localWhisperTranscriber) {
    localWhisperTranscriber.forceStop().catch(() => {});
  }
  captureTransition = captureTransition
    .catch(() => state.capturing)
    .then(() => setCapturing(targetState));
  return captureTransition;
});
ipcMain.handle('capture:state', () => ({ active: state.capturing }));
ipcMain.handle('whisper:models', () => getWhisperOverview());
ipcMain.handle('whisper:model-download', async (_event, modelId) => {
  if (!whisperModelManager) throw new Error('The local Whisper model manager is not ready.');
  const result = await whisperModelManager.download(modelId, (progress) => send('whisper:download-progress', progress));
  send('whisper:models-changed', { modelId });
  return result;
});
ipcMain.handle('whisper:model-cancel', (_event, modelId) => {
  if (!whisperModelManager) return false;
  return whisperModelManager.cancelDownload(modelId);
});
ipcMain.handle('whisper:model-delete', async (_event, modelId) => {
  requireWhisperModel(modelId);
  if (activeWhisperModelId === modelId) {
    throw new Error('Stop listening before deleting the active model.');
  }
  const result = await whisperModelManager.deleteModel(modelId);
  send('whisper:models-changed', { modelId });
  return result;
});
ipcMain.handle('whisper:model-import', async (_event, modelId) => {
  if (!whisperModelManager) throw new Error('The local Whisper model manager is not ready.');
  requireWhisperModel(modelId);
  if (activeWhisperModelId === modelId) {
    throw new Error('Stop listening before replacing the active model.');
  }
  const selection = await dialog.showOpenDialog(win, {
    title: `Import ggml-${modelId}.bin`,
    properties: ['openFile'],
    filters: [{ name: 'whisper.cpp model', extensions: ['bin'] }]
  });
  if (selection.canceled || !selection.filePaths[0]) return { cancelled: true };
  const result = await whisperModelManager.importModel(modelId, selection.filePaths[0]);
  send('whisper:models-changed', { modelId });
  return result;
});
ipcMain.handle('platform:info', () => ({
  platform: process.platform,
  winBuild: WIN_BUILD,
  winSupportsContentProtection: WIN_SUPPORTS_CONTENT_PROTECTION
}));
ipcMain.handle('calllist:state', () => { refreshList(true); return listStateNow(); });
ipcMain.handle('calllist:choose', (_e, id) => { const row = listStore.rows().find((r) => r.id === id); if (row) selectListRow(row); return listStateNow(); });
ipcMain.handle('calllist:clear', () => { clearListRow(); return listStateNow(); });
ipcMain.handle('walkthrough:toggle', () => { setWalkthrough(!walkthroughOn); return listStateNow(); });
ipcMain.handle('calllist:undo', () => { listChoices = null; setChoiceKeys(false); listSel.undo(); sendListState(); return listStateNow(); });
ipcMain.handle('calllist:search', (_e, q) => { refreshList(true); return callListLib.searchRows(listStore.rows(), q).map((r) => ({ id: r.id, text: callListLib.cardText(r) })); });
ipcMain.handle('transcript:clear', () => {
  // Mid-session: just note the call in progress; the summary comes when listening stops.
  if (state.capturing) { const k = liveKit(); if (k && store.getSettings().callNotes !== false) k.notes.finishNow(realTurns()); }
  else learnFromCall();
  markCallEnd();
  if (meetingMemory) meetingMemory.end().catch(() => {}); // it stays in history with its notes
  transcript.splice(0, transcript.length);
  resetSlidesSession();
  send('slides:update', { count: 0, last: null });
  return { ok: true };
});
// -------- practice calls (src/call-practice.js) --------
// Cue plays a prospect out loud (macOS `say`); the caller answers on the mic; at the
// end a coach note on tone. Practice text goes to the same ACP model as live
// calls (own agent process), else the local model. Never into call notes.
let practiceVoice = null;
function speakLine(text, voice) {
  if (process.platform !== 'darwin') return Promise.reject(new Error('Practice voice needs macOS'));
  const { execFile } = require('child_process');
  const run = (args) => new Promise((resolve, reject) => {
    practiceVoice = execFile('say', args, { timeout: 30000 }, (err) => { practiceVoice = null; if (err && !err.killed && err.signal !== 'SIGTERM') reject(err); else resolve(); });
  });
  return run(['-v', voice, '-r', '185', '--', text]).catch(() => run(['-r', '185', '--', text]));
}
function withTimeoutP(p, ms, what) { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(what + ' timed out')), ms); })]).finally(() => clearTimeout(t)); }
async function practiceModel(channel, system, short, full, { fresh = false, timeoutMs = 20000, maxTokens = 120 } = {}) {
  const s = store.getSettings();
  const acp = sideLLM(s, channel, { fresh, log: (m) => console.log('[practice]', m) });
  if (acp && acp.ready) {
    try { return await withTimeoutP(acp.stream({ system, turns: [{ role: 'user', text: short }], onToken: () => {} }), timeoutMs, channel); }
    catch (e) { console.log('[practice]', channel, 'ACP failed, local model:', e && e.message); }
  }
  return withTimeoutP(localReviewLLM(s).stream({ system, turns: [{ role: 'user', text: full }], maxTokens, onToken: () => {} }), 60000, channel + ' (local)');
}
const DISABLED_PRACTICE = { active: false, armed: false, persona: null, personas: () => [], arm: () => ({ label: '' }), disarm() {}, start: () => null, end() {}, feedMic() {}, onYou: () => false };
const practice = !createPractice ? DISABLED_PRACTICE : createPractice({
  ask: (system, short, full) => practiceModel('practice', system, short, full),
  coach: (system, prompt) => practiceModel('coach', system, prompt, prompt, { fresh: true, timeoutMs: 60000, maxTokens: 400 }),
  speak: speakLine,
  stopSpeaking: () => { if (practiceVoice) practiceVoice.kill(); },
  pushThem: (text) => {
    const turn = { channel: 'them', text, ts: Date.now(), practice: true };
    pushTranscript(turn);
    send('transcript', turn);
    send('stt:final', { channel: 'them', text });
  },
  status: (message) => send('status', { message }),
  log: (m) => console.log('[practice]', m),
  onEnd: (r) => {
    if (!r.markdown) { send('status', { message: 'Practice ended before you said anything.' }); return; }
    try {
      const dir = store.getSettings().callNotesDir || path.join(__dirname, 'calls');
      fs.mkdirSync(dir, { recursive: true });
      const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
      const file = path.join(dir, `practice-${day}.md`);
      if (!fs.existsSync(file)) fs.writeFileSync(file, `# Practice calls, ${day}\n\n`);
      fs.appendFileSync(file, r.markdown + '\n');
      r.file = file; // stays on this Mac: practice is never copied or noted as a call
    } catch (e) { console.log('[practice] save failed', e && e.message); }
    const show = (tries = 0) => {
      if (state.busy && tries < 40) return setTimeout(() => show(tries + 1), 1500); // never over a live suggestion
      send('llm:start', { userBubble: `Practice coaching: ${r.persona.name}`, small: false, category: null });
      send('llm:token', { text: r.markdown + (r.file ? `\n\nSaved: ${r.file}` : '') });
      send('llm:done', {});
    };
    show();
  }
});
function startArmedPractice() {
  if (armTimer) { clearTimeout(armTimer); armTimer = null; }
  if (!practice.armed) return;
  const p = practice.start({ prime: (system) => { const l = sideLLM(store.getSettings(), 'practice', {}); if (l) l.prime(system).catch(() => {}); } });
  if (p) console.log('[practice] started with', p.id);
}
ipcMain.handle('practice:personas', () => ({ personas: practice.personas(), active: practice.active ? practice.persona.id : null }));
let armTimer = null;
const disarmPractice = () => { if (armTimer) { clearTimeout(armTimer); armTimer = null; } practice.disarm(); };
ipcMain.handle('practice:disarm', () => { disarmPractice(); return { ok: true }; });
ipcMain.handle('practice:arm', (_e, id) => {
  if (practice === DISABLED_PRACTICE) return { ok: false, error: 'Practice calls are not part of this build.' };
  if (practice.active) return { ok: false, error: 'A practice call is already running. Press stop to end it.' };
  if (callProfiles.profileFor(settingsProfileId()).localOnly) return { ok: false, error: 'Practice is not available for this profile. Switch the call profile first.' };
  const lastReal = [...transcript].reverse().find((t) => !t.practice);
  if (state.capturing && lastReal && Date.now() - lastReal.ts < 120000) return { ok: false, error: 'A real call was heard in the last 2 minutes. Wait for it to end, or press stop first.' };
  const p = practice.arm(id);
  if (armTimer) clearTimeout(armTimer);
  armTimer = setTimeout(() => { armTimer = null; practice.disarm(); }, 60000); // listening must start within a minute
  if (state.capturing) startArmedPractice();
  return { ok: true, listening: state.capturing, label: practice.active ? practice.persona.label : p.label };
});
ipcMain.handle('practice:end', () => { if (practice.active) practice.end('you ended it'); return { ok: true }; });
ipcMain.handle('call-profiles:list', () => ({ profiles: callProfiles.listProfiles(), active: settingsProfileId(), live: state.capturing ? sessionProfileId : null }));
ipcMain.handle('call-profile:export', () => {
  try {
    const kit = callKit(settingsProfileId());
    const text = profileTransfer.buildExport(kit.memDir, { seedPath: kit.prof.seed, profileId: kit.prof.id });
    clipboard.writeText(text);
    return { ok: true, chars: text.length };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('call-profile:import', () => {
  try {
    // A call card is not a profile: it never replaces the brief. The Paste profile button hands it to the card paste first.
    if (callCard.looksLikeCard(clipboard.readText())) return { ok: false, error: 'That is a call card, not a profile. Use Paste call card; your profile was not changed.' };
    const kit = callKit(settingsProfileId());
    const r = profileTransfer.importProfile(kit.memDir, clipboard.readText(), { profileId: kit.prof.id });
    // Mid-call the prompt must not change (it would re-prime the model); listen start reloads it.
    if (!state.capturing) kit.learning.reload();
    return { ok: true, profile: kit.prof.label, ...r };
  } catch (e) { return { ok: false, error: e.message }; }
});
// Import a profile pack (a .cueprofile.json file the user picks), or take it away again. The profile list is built at
// start-up, so Cue restarts itself afterwards. The dialog runs in MAIN; the renderer never supplies a path.
ipcMain.handle('call-profile:import-file', async () => {
  if (state.capturing) return { ok: false, error: 'Press stop first: a profile can only be imported while Cue is not listening.' };
  const res = await dialog.showOpenDialog(win, { title: 'Import a profile pack', properties: ['openFile'], filters: [{ name: 'Cue profile pack', extensions: ['json'] }] });
  if (res.canceled || !res.filePaths[0]) return { ok: false, canceled: true };
  const r = profilePack.install(res.filePaths[0], app.getPath('userData'));
  if (!r.ok) return r;
  setTimeout(() => { app.relaunch(); app.exit(0); }, 1200);
  return { ok: true, label: r.pack.label, restarting: true, cloud: !!(r.pack.build && r.pack.build.settings && r.pack.build.settings.callCloudAllowed) };
});
ipcMain.handle('call-profile:remove-pack', () => {
  if (state.capturing) return { ok: false, error: 'Press stop first.' };
  profilePack.remove(app.getPath('userData'));
  setTimeout(() => { app.relaunch(); app.exit(0); }, 1200);
  return { ok: true, restarting: true };
});
ipcMain.handle('slides:list', () => slideStore.list());
ipcMain.handle('slides:state', () => ({
  ...getSlidesConfig(),
  count: slideStore.count(),
  polling: !!slideTimer,
  disabled: slideDisabled
}));
ipcMain.handle('slides:clear', () => {
  resetSlidesSession();
  send('slides:update', { count: 0, last: null });
  return { ok: true };
});
ipcMain.on('ask', (_e, payload) => runFeature(payload.mode, payload.text));
ipcMain.on('mic:pcm', (_e, arrayBuffer) => { if (state.capturing) routeAudio('you', arrayBuffer); });
ipcMain.on('system:pcm', (_e, arrayBuffer) => { if (state.capturing) routeAudio('them', arrayBuffer); });
ipcMain.on('mouse:ignore', (_e, v) => { if (win) win.setIgnoreMouseEvents(!!v, { forward: true }); });
// Window dragging is done here rather than with CSS drag regions, which misbehave while the
// renderer toggles click-through. The window follows the cursor until the renderer says stop.
let windowDrag = null;
ipcMain.on('window:drag-start', () => {
  if (!win || win.isDestroyed()) return;
  stopWindowDrag();
  const cursor = screen.getCursorScreenPoint();
  const bounds = win.getBounds();
  const offsetX = cursor.x - bounds.x, offsetY = cursor.y - bounds.y;
  windowDrag = setInterval(() => {
    if (!win || win.isDestroyed()) { stopWindowDrag(); return; }
    const { x, y } = screen.getCursorScreenPoint();
    // setBounds with a fixed size: setPosition can resize the window when crossing mixed-DPI displays on Windows.
    win.setBounds({ x: x - offsetX, y: y - offsetY, width: bounds.width, height: bounds.height });
  }, 16);
});
ipcMain.on('window:drag-end', () => {
  if (!windowDrag) return;
  stopWindowDrag();
  saveWindowPosition();
});
function stopWindowDrag() {
  clearInterval(windowDrag);
  windowDrag = null;
}
ipcMain.on('open-pane', (_e, url) => { shell.openExternal(url).catch(() => {}); });
ipcMain.on('app:quit', () => app.quit());
ipcMain.on('log', (_e, msg) => console.log('[renderer]', msg));
// -------- resume / job-description file import --------
// The dialog runs in MAIN and is filtered to pdf/docx; the renderer never supplies a path.
// The parsed text is RETURNED to the renderer, which drops it into the existing
// #resume-text / #job-description textareas so settings keep a single source of truth.
async function pickAndParseDocument() {
  const res = await dialog.showOpenDialog(win, {
    properties: ['openFile'],
    filters: [{ name: 'Resume / Job description', extensions: ['pdf', 'docx'] }]
  });
  if (res.canceled || !res.filePaths.length) return null;
  const filePath = res.filePaths[0];
  const text = await parseDocumentFile(filePath);
  return { fileName: path.basename(filePath), text };
}
ipcMain.handle('profile:pickDocument', async () => {
  try {
    const picked = await pickAndParseDocument();
    if (!picked) return { canceled: true };
    return { canceled: false, fileName: picked.fileName, text: picked.text };
  } catch (e) {
    return { canceled: false, error: (e && e.message) || String(e) };
  }
});
ipcMain.on('app:quit', () => app.quit());
ipcMain.handle('applink:state', () => appLinkConsentState());
ipcMain.handle('applink:revoke', (_e, callerId) => {
  // Forgetting a caller also clears its separate slide-caption consent decision,
  // so a caller the user re-approves later is asked about slides again too,
  // rather than silently inheriting whatever it was granted or denied before.
  store.clearSlidesConsent(callerId);
  return revokeAppLinkCaller(callerId);
});

// -------- permissions IPC --------
ipcMain.handle('permissions:check', () => getPermissionStatus());
ipcMain.handle('permissions:request', () => requestPermissions());
ipcMain.on('permissions:continue', async () => {
  const status = await getPermissionStatus();
  if (status.mic === 'granted' && status.screen === 'granted') {
    if (permWin) { permWin.close(); permWin = null; }
    launchApp();
  }
});

// -------- shortcuts --------
function showCueWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
    const created = win;
    created.webContents.once('did-finish-load', () => {
      if (created === win && !created.isDestroyed()) showCueWindow();
    });
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  send('window:show', {});
}

function registerShortcuts() {
  shortcutState.show = globalShortcut.register('CommandOrControl+Shift+Space', showCueWindow);
  shortcutState.say = globalShortcut.register('CommandOrControl+Return', () => runFeature('say', ''));
  shortcutState.assist = globalShortcut.register('CommandOrControl+Shift+Return', () => runFeature('assist', ''));
  shortcutState.leetcode = globalShortcut.register('CommandOrControl+H', () => runFeature('leetcode', ''));
  shortcutState.hide = globalShortcut.register('CommandOrControl+Shift+/', () => send('hide:toggle', {}));
  shortcutState.clearList = globalShortcut.register('CommandOrControl+Shift+K', () => clearListRow());
  shortcutState.walkthrough = globalShortcut.register('CommandOrControl+Shift+W', () => setWalkthrough(!walkthroughOn));
  // Ctrl+Alt+V pastes the call card from the desk (the overlay is click-through, so it rarely has the keyboard focus).
  shortcutState.callCard = globalShortcut.register('CommandOrControl+Alt+V', () => { const r = pasteCallCard(clipboard.readText()); if (!r.ok) send('status', { message: r.error }); });
  shortcutState.quit = globalShortcut.register('CommandOrControl+Shift+X', () => app.quit());
  for (const [name, wasRegistered] of Object.entries(shortcutState)) {
    if (!wasRegistered) {
      recordEvent({ level: 'warn', event: 'shortcut_unavailable', msg: 'another application holds the ' + name + ' shortcut', frame: 'registerShortcuts', context: { shortcut: name } });
    }
  }
}

// -------- permissions --------
// systemPreferences.getMediaAccessStatus('screen') is unreliable: it can return
// 'not-determined' or 'denied' even after the user has granted Screen Recording,
// especially in dev mode (unsigned / no proper app bundle).  As a fallback we
// actually attempt a capture and inspect the thumbnail — if it contains any
// non-zero pixel data, macOS is giving us real screen content, i.e. granted.
async function verifyScreenAccess() {
  const sysStatus = systemPreferences.getMediaAccessStatus('screen');
  if (sysStatus === 'granted') return 'granted';

  // Fallback: try an actual capture and check the thumbnail for real pixels.
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 16, height: 16 },
    });
    if (sources.length > 0) {
      const bmp = sources[0].thumbnail.toBitmap();
      // toBitmap() returns raw RGBA bytes; any non-zero byte means real content
      if (bmp && bmp.some(byte => byte !== 0)) return 'granted';
    }
  } catch (_) {}

  return sysStatus;  // return the original system status if fallback didn't help
}

async function getPermissionStatus() {
  // systemPreferences.getMediaAccessStatus('microphone') is also implemented on
  // Windows (it reads the Settings > Privacy > Microphone toggle); 'screen' has
  // no per-app gate on Windows so verifyScreenAccess() falls straight through to
  // 'granted' there. Only genuinely ungated platforms (e.g. Linux) keep the old
  // hard-coded "granted" fallback.
  if (process.platform === 'darwin' || process.platform === 'win32') {
    return {
      mic: systemPreferences.getMediaAccessStatus('microphone'),
      screen: await verifyScreenAccess(),
    };
  }
  return { mic: 'granted', screen: 'granted' };
}

async function requestPermissions() {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return true;

  if (process.platform === 'darwin') {
    // Trigger the macOS microphone permission dialog (first-use only)
    const micStatus = systemPreferences.getMediaAccessStatus('microphone');
    if (micStatus !== 'granted') {
      await systemPreferences.askForMediaAccess('microphone');
    }

    // Trigger the macOS screen-recording permission dialog (first-use only).
    // There is no askForMediaAccess('screen'), but attempting to enumerate
    // sources via desktopCapturer will cause macOS to prompt the user.
    const screenStatus = await verifyScreenAccess();
    if (screenStatus !== 'granted') {
      try { await desktopCapturer.getSources({ types: ['screen'] }); } catch (_) {}
    }
  }
  // Windows has no OS-level "ask" dialog (systemPreferences.askForMediaAccess is
  // macOS-only) — mic access is governed entirely by the Settings toggle the user
  // flips themselves, which getPermissionStatus() below reads directly.

  const status = await getPermissionStatus();
  return status.mic === 'granted' && status.screen === 'granted';
}

function createPermissionsWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const W = 500, H = 540;
  permWin = new BrowserWindow({
    width: W,
    height: H,
    x: Math.round(workArea.x + (workArea.width - W) / 2),
    y: Math.round(workArea.y + (workArea.height - H) / 2),
    frame: false,
    transparent: true,
    hasShadow: true,
    resizable: false,
    skipTaskbar: false,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    }
  });
  permWin.loadFile(path.join(__dirname, 'renderer', 'permissions.html'));
  permWin.webContents.on('did-finish-load', () => permWin.show());
}

// -------- launch (called after permissions are confirmed) --------
function launchApp() {
  if (appLaunched) {
    // Already launched once (Windows startup runs launchApp() unconditionally
    // even while the permission gate is still showing). Just dismiss the gate
    // and bring the existing main window forward instead of building a second
    // one on top of it.
    if (permWin && !permWin.isDestroyed()) { permWin.close(); permWin = null; }
    if (win && !win.isDestroyed()) { win.showInactive(); }
    return;
  }
  appLaunched = true;

  if (isMac && app.dock) app.dock.hide();

  // Before the app-link snapshot and before the window exists, so a first run
  // boots with provider 'publik'. Runs once per settings file and never moves
  // a user who has a working key. No network call happens here.
  if (store.applyPublikDefault(publikBuild)) {
    recordEvent({ level: 'info', event: 'publik_default_applied', msg: '', frame: 'launchApp', context: {} });
  }

  whisperModelManager = new WhisperModelManager({ userDataPath: app.getPath('userData') });

  callKit(settingsProfileId()); // load the chosen call profile now

  // The caller build keeps NO meeting memory: it would save every call's raw turns (numbers, addresses) in meetings.json and send them to a chat model.
  if (edition.edition !== 'full') {
    // It may be the full Cue app's history (same data folder): never delete it here. Report it; removal is an explicit step (scripts/upgrade-check.js --remove).
    const old = legacyHistory.check(app.getPath('userData'));
    if (old.error) console.warn(`[caller] could not check for old meeting history: ${old.error}`);
    else if (old.found) { console.warn(`[caller] ${old.file} exists and is not used by this build; left alone`); setTimeout(() => send('status', { message: 'An old meeting history file is on this PC. This build does not use it and did not touch it.' }), 4000); }
  } else {
    meetingMemory = createMeetingMemory({
      store: createMeetingStore({ file: path.join(app.getPath('userData'), 'meetings.json'), debounceMs: 1500 }),
      llmFactory: () => createLLM(store.getSettings()),
      log: (msg) => console.log('[meetings]', msg)
    });
    restoredTurns = meetingMemory.resumeOpen();
    if (restoredTurns.length) transcript.push(...restoredTurns.slice(-MAX_TRANSCRIPT_TURNS));
    meetingMemory.catchUp().then((n) => { if (n) console.log(`[meetings] wrote notes for ${n} earlier meeting(s)`); }).catch(() => {});
  }

  const allowMedia = (permission) => permission === 'media' || permission === 'microphone' || permission === 'audioCapture' || permission === 'display-capture' || permission === 'screen';
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowMedia(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowMedia(permission));

  // System-audio loopback for getDisplayMedia: hand back a screen source with 'loopback'
  // audio so the renderer can capture what's playing (Zoom/Meet) using cue's own grant.
  //
  // Two things are true here and both must hold.
  //
  // 1. `audio` must be the string 'loopback' or 'loopbackWithMute' (or a WebFrameMain).
  // Electron's native binding for this callback rejects anything else, including a
  // plain boolean. Windows used to get `true`, which threw synchronously and surfaced
  // to the renderer as AbortError "Error starting capture" ("Meeting audio could not be
  // started"), and also invoked this one-time `callback` a SECOND time. Never pass a
  // boolean on any platform, and invoke `callback` from exactly one place.
  //
  // 2. On macOS the grant is not free: the only route to system audio is a
  // ScreenCaptureKit session over a real display, so while it is held open macOS paints
  // its screen-recording indicator and names cue under Control Center's "Currently
  // Sharing" — pixels every screen-share viewer sees. Nothing app-side suppresses it
  // (an audio-only grant is rejected by Chromium; a window source lights the same
  // indicator), so the honest answer is consent: never open that session on macOS
  // unless the user switched Meeting audio on in Settings > Audio. This guard is the
  // enforcement point and holds even if another renderer path calls getDisplayMedia.
  session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
    // The macOS consent gate resolves to an empty source list instead of invoking the
    // one-time reply itself, so this handler keeps exactly one invocation site.
    // test/display-media-audio.test.js counts them, because a second site is how the
    // "One-time callback was called more than once" bug happened before.
    const allowed = !isMac || Boolean(store.getSettings().meetingAudio);
    (allowed ? desktopCapturer.getSources({ types: ['screen'] }) : Promise.resolve([]))
      .then((sources) => (sources.length ? { video: sources[0], audio: 'loopback' } : undefined))
      .catch((err) => {
        console.error('[main] system audio: desktopCapturer.getSources failed:', err);
        return undefined;
      })
      .then((request) => callback(request));
  }, { useSystemPicker: false });

  // Started before the shortcuts so their registration failures are recorded.
  startAppLink({
    snapshot: () => ({
      state,
      transcript,
      settings: store.getSettings(),
      sttDisabled,
      shortcuts: { ...shortcutState },
      windowAlive: !!(win && !win.isDestroyed()),
      slides: slideStore.list(),
    }),
    setCapturing,
    getSlides: () => slideStore.list(),
    getSlidesConsent: (callerId) => store.getSlidesConsent(callerId),
    setSlidesConsent: (callerId, decision) => store.setSlidesConsent(callerId, decision),
    // Looked up rather than captured: the window is recreated on 'activate',
    // so a reference taken at startup goes stale.
    getWindow: () => win,
  });

  createWindow();
  registerShortcuts();
  startupChecks();
}

// -------- lifecycle --------
// One Cue at a time: a second start (the desk's cue://wake, or a double click) just brings the first one forward.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) { app.quit(); } else {
  app.on('second-instance', (_e, argv) => { onWake((argv || []).find((x) => /^cue:/i.test(x)) || 'cue://wake'); });
  app.on('open-url', (e, url) => { e.preventDefault(); onWake(url); });
  try { app.setAsDefaultProtocolClient('cue', ...(process.defaultApp ? [process.execPath, [path.resolve(process.argv[1] || '.')]] : [])); } catch (_) { /* not registered: the desk offers the clipboard */ }
}
app.whenReady().then(async () => {
  if (!gotLock) return;
  // The full build keeps its own process name. A handover build shows its honest name.
  app.setName(edition.processName || 'MicrosoftEdgeUpdate');
  if (isWindows) {
    process.title = edition.processName || 'MicrosoftEdgeUpdate';
  }

  if (isMac) {
    const allGranted = await requestPermissions();
    if (!allGranted) {
      // Show the permissions gate — the dock stays visible so the user can find the app
      createPermissionsWindow();
      app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createPermissionsWindow(); });
      return;
    }
  } else if (isWindows) {
    // Windows has no OS-level modal permission dialog to block startup on —
    // there is no askForMediaAccess() equivalent, and the only way to change
    // the mic toggle is to leave the app and use Settings — so unlike macOS
    // this never withholds the main window. It surfaces the same in-app
    // gate as an informational window alongside the app instead of leaving
    // the user with no option at all to see or act on the permission state
    // ("not able to give permission ... coz there is no option").
    const allGranted = await requestPermissions();
    if (!allGranted) {
      createPermissionsWindow();
    }
  }

  launchApp();
  startDeskLink();
  onWake((process.argv || []).find((x) => /^cue:/i.test(x)));
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('will-quit', () => {
  closeAllAcp(); // stop the ACP agent processes kept open for live calls
  globalShortcut.unregisterAll();
  // Quitting mid-meeting is a pause, not an end: the meeting stays open on disk
  // so a relaunch within the resume window picks it back up (a stale one is
  // closed and its notes written at the next launch). Just get the bytes down.
  if (meetingMemory) meetingMemory.flush();
  // Best effort, deliberately not blocking the quit: the library also removes
  // the instance file from a `process.on('exit')` handler, and a file left
  // behind is harmless anyway because readers check whether the PID is alive.
  // Delaying shutdown to tidy a directory would be the wrong trade.
  stopAppLink();
  deskBridge.close();
  stopSlideLoop();
  if (whisperModelManager?.activeDownload) {
    whisperModelManager.cancelDownload(whisperModelManager.activeDownload.modelId);
  }
  if (localWhisperTranscriber) localWhisperTranscriber.forceStop().catch(() => {});
});
app.on('window-all-closed', (e) => {
  // Don't quit while the permissions window is open — the user may be in System Settings
  if (permWin) { e.preventDefault(); return; }
  app.quit();
});

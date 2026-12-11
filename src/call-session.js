// call-session.js — Cue's note taker. A call ends after CALL_END_MS of silence
// (or when listening stops); then, in the background, one model call writes the
// notes, Cue saves them per day (markdown + JSON for the prospects table),
// learns from the lines that worked or lost them, and copies the day's files to
// the shared folder. Never runs during a call: live suggestions stay fast.

const realFs = require('fs');
const path = require('path');
const { scrubTurns, scrubContactRecord } = require('./note-scrub');
const { currentCall } = require('./call-mode');
const notes = require('./call-notes');
const memory = require('./call-memory');
const lineStats = require('./line-stats');
const { PATTERNS } = require('./call-patterns');

const CALL_END_MS = 30000; // longer than the 25 s gap that splits two dials
const NOTES_TIMEOUT_MS = 90000;
const PERSONAL_DATA_RE = /[\w.+-]+@[\w-]+\.\w+|\b(at|@)\s*\w+\s*(dot|\.)\s*(com|net|org)\b|\+?\d[\d\s().-]{6,}\d/i;

const dayKey = (ts) => new Date(ts).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
const todayText = (ts) => new Date(ts).toLocaleString('en-US', { timeZone: 'America/Chicago', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' (Central time)';

function withTimeout(promise, ms, setTimer, clearTimer) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimer(() => rej(new Error('notes timed out')), ms); })])
    .finally(() => clearTimer(t));
}

// Objections grouped by kind for the summary ("busy", "how much", ...).
const OBJECTION_LABEL = { priceObjection: 'too expensive', howMuch: 'how much', sendInfo: 'send me info', busy: 'busy / call later', notInterested: 'not interested', bookedOut: 'booked out / enough work', referrals: 'all referrals / word of mouth', hasSite: 'already have a site', whoIsThis: 'who is this / sales call', partner: 'ask my partner', scripted: 'sounds scripted', notNow: 'not right now', howPay: 'how do I pay', textCampaign: 'is this an ad / text campaign', stop: 'take me off the list' };
function objectionKind(said) {
  const t = String(said).toLowerCase();
  const k = Object.keys(PATTERNS).find((key) => PATTERNS[key].test(t));
  return k ? OBJECTION_LABEL[k] : t.slice(0, 60);
}

function countTop(items, n) {
  const m = new Map();
  for (const i of items) m.set(i, (m.get(i) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}

/** One screen: dials, connects, bookings, top objections, best and worst lines. */
function renderSummary(session, { startTs, endTs } = {}) {
  const n = session.length;
  const connects = session.filter((s) => s.note.reached === 'owner' || s.note.reached === 'gatekeeper').length;
  const owners = session.filter((s) => s.note.reached === 'owner').length;
  const by = (o) => session.filter((s) => s.note.outcome === o);
  const booked = by('booked'), callbacks = by('callback'), previews = by('preview_text');
  const objections = countTop(session.flatMap((s) => s.note.objections.map((o) => objectionKind(o.said))), 5);
  const best = countTop(session.flatMap((s) => s.note.worked), 3);
  const worst = countTop(session.flatMap((s) => s.note.lost), 3);
  const t = (ts) => (ts ? new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' }) : '?');
  const who = (s) => [s.note.business || 'Unknown', s.note.nextStep.when].filter(Boolean).join(', ');
  const out = [`### Session ${t(startTs)} to ${t(endTs)}`, ''];
  out.push(`**${n} calls heard · ${connects} reached a person (${owners} owner) · ${booked.length} booked · ${callbacks.length} callbacks · ${previews.length} preview videos to text**`, '');
  if (booked.length) out.push(`- **Booked:** ${booked.map(who).join('; ')}`);
  if (callbacks.length) out.push(`- **Call back:** ${callbacks.map(who).join('; ')}`);
  if (previews.length) out.push(`- **Text a preview video:** ${previews.map(who).join('; ')}`);
  const dnc = session.filter((s) => s.note.dnc);
  if (dnc.length) out.push(`- **Do not contact again:** ${dnc.map((s) => s.note.contact || s.note.business || 'unknown').join('; ')}`);
  if (objections.length) out.push(`- **Top objections:** ${objections.map(([k, c]) => `${k} (${c})`).join(', ')}`);
  if (best.length) out.push(`- **Best lines:** ${best.map(([l, c]) => `"${l}"${c > 1 ? ` x${c}` : ''}`).join(' · ')}`);
  if (worst.length) out.push(`- **Lines that lost them:** ${worst.map(([l, c]) => `"${l}"${c > 1 ? ` x${c}` : ''}`).join(' · ')}`);
  out.push('', '_Calls with no answer at all (only ringing) are not heard, so they are not counted._', '');
  return out.join('\n');
}

/** Readable copy of what Cue learned, regenerated after each call. */
function renderLearnedMd(stats, learned) {
  const out = ['# What Cue learned from calls', '', 'Course lines are never changed; they collect counts. My own lines that worked or lost them are dated lessons.', ''];
  const rows = Object.entries(stats).sort((a, b) => (b[1].worked - b[1].lost) - (a[1].worked - a[1].lost));
  if (rows.length) out.push('## Ready lines', ...rows.map(([l, s]) => `- worked ${s.worked}, lost ${s.lost} (first ${s.first}, last ${s.last}): "${l}"`), '');
  if (learned.length) out.push('## Lessons', ...memory.topLessons(learned, 200).map((e) => `- ${memory.lessonLine(e)}`), '');
  return out.join('\n');
}

function createCallNotes({
  callsDir, memDir, notesLLM, fallbackLLM, getContext = () => ({}), sync = () => {}, exportNote = null, exportFile = null, getListRef = null, system = notes.NOTES_SYSTEM, filePrefix = '',
  fs = realFs, now = Date.now, log = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, endAfterMs = CALL_END_MS
}) {
  let timer = null;
  let latest = [];
  const noted = new Set();
  let queue = Promise.resolve();
  let session = [];
  let sessionStart = null;

  const appendFile = (file, text, header) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (header && !fs.existsSync(file)) fs.writeFileSync(file, header);
    fs.appendFileSync(file, text);
  };

  async function writeNote(rawTurns, list) {
    // Phone numbers and e-mail addresses never reach the notes model or the readable notes (the structured record keeps the list's phone for matching).
    const turns = scrubTurns(rawTurns);
    const quick = notes.quickNote(turns);
    let note = quick, model = quick ? 'rules' : '';
    if (!note) {
      const ctx = getContext();
      const prompt = notes.buildNotesPrompt(turns, { today: todayText(turns[0].ts || now()), callList: ctx.callList || '' });
      for (const make of [notesLLM, fallbackLLM]) {
        const llm = make && make();
        if (!llm || !llm.ready) continue;
        try {
          const text = await withTimeout(llm.stream({ system, turns: [{ role: 'user', text: prompt }], maxTokens: notes.NOTES_MAX_TOKENS, onToken: () => {} }), NOTES_TIMEOUT_MS, setTimer, clearTimer);
          note = notes.parseNotes(text, turns);
          if (note) note = scrubContactRecord(note);
          if (note) { model = llm.providerName || llm.provider || 'model'; break; }
          log('notes: reply was not usable JSON');
        } catch (e) { log('notes failed on ' + (llm.provider || '?') + ': ' + (e && e.message)); }
      }
      if (!note) note = { ...notes.quickNote(turns.slice(0, 1)), summary: ['Notes could not be written; transcript kept in Cue.'] };
    }
    const startTs = turns[0].ts || now(), endTs = turns[turns.length - 1].ts || now();
    // The call list row this call was made to was read when the call closed (finish), so a card cleared since cannot change it.
    note = scrubContactRecord(note);
    if (list && list.list_business) note = { ...note, business: list.list_business };
    const date = dayKey(startTs);
    const mdFile = path.join(callsDir, `${filePrefix}${date}.md`), jsonFile = path.join(callsDir, `${filePrefix}${date}.jsonl`);
    appendFile(mdFile, notes.renderNoteMd(note, { startTs, endTs, lines: turns.length, model }) + '\n', `# Calls, ${new Date(startTs).toLocaleDateString('en-US', { timeZone: 'America/Chicago', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}\n\n`);
    appendFile(jsonFile, JSON.stringify(notes.toProspectRecord(note, { startTs, date, list })) + '\n');
    learn(note, date);
    session.push({ note, startTs, endTs });
    sync([mdFile, jsonFile]);
    // The shared folder (Google Drive for desktop): one record + one readable note per call. A failure never loses the local note.
    if (exportNote) { try { exportNote({ note, startTs, endTs, lines: turns.length, model, list }); } catch (e) { log('notes: could not write to the shared folder: ' + (e && e.message)); } }
    log(`notes: ${note.business || 'unknown'} ${note.outcome} (${model})`);
    return note;
  }

  function learn(note, date) {
    const ctx = getContext();
    const ready = lineStats.readyLines(ctx.profileText || '', ctx.extraLines || []);
    const { stats, unmatched } = lineStats.addCall(lineStats.loadStats(memDir, { fs }), note, ready, date);
    lineStats.saveStats(memDir, stats, { fs });
    const fresh = [
      ...unmatched.worked.map((t) => ({ kind: 'worked', text: t + (note.outcome === 'booked' ? ' [call booked]' : '') })),
      ...unmatched.lost.map((t) => ({ kind: 'avoid', text: t })),
      ...note.objections.map((o) => ({ kind: 'objection', text: o.said }))
    ].filter((l) => !PERSONAL_DATA_RE.test(l.text));
    const learned = memory.mergeLessons(memory.loadLearned(memDir, { fs }), fresh, now());
    memory.saveLearned(memDir, learned, { fs });
    fs.writeFileSync(path.join(memDir, 'learned.md'), renderLearnedMd(stats, learned));
  }

  function finish(transcript) {
    const turns = currentCall((transcript || []).filter((t) => t && t.text));
    if (!turns.some((t) => t.channel === 'them')) return queue; // nobody answered, or only me talking
    const key = String(turns[0].ts || turns[0].text);
    if (noted.has(key)) return queue;
    noted.add(key);
    const snapshot = turns.map((t) => ({ ...t }));
    let list = null; try { list = getListRef ? getListRef(turns[0].ts) : null; } catch (_) { list = null; }
    if (list) list = { ...list };
    queue = queue.then(() => writeNote(snapshot, list)).catch((e) => log('notes error: ' + (e && e.message)));
    return queue;
  }

  return {
    /** New listening session: the summary counts calls from here. */
    startSession() { session = []; sessionStart = now(); },
    /** After every transcript turn: the call ends after endAfterMs of silence. */
    onTurn(transcript) {
      latest = transcript;
      if (timer) clearTimer(timer);
      timer = setTimer(() => { timer = null; finish(latest); }, endAfterMs);
    },
    /** Listening stopped or the transcript is cleared: note the call in progress now. */
    finishNow(transcript) {
      if (timer) { clearTimer(timer); timer = null; }
      return finish(transcript || latest);
    },
    /** Waits for pending notes, then saves and returns the session summary (null if no calls). */
    async endSession(transcript) {
      await this.finishNow(transcript);
      await queue;
      if (!session.length) return null;
      const endTs = now();
      const md = renderSummary(session, { startTs: sessionStart || session[0].startTs, endTs });
      const file = path.join(callsDir, `${filePrefix}${dayKey(endTs)}-summary.md`);
      appendFile(file, md + '\n', `# Session summaries, ${dayKey(endTs)}\n\n`);
      sync([file]);
      if (exportFile) { try { exportFile(file); } catch (e) { log('notes: could not write the summary to the shared folder: ' + (e && e.message)); } }
      session = [];
      return { markdown: md, file };
    },
    idle: () => queue
  };
}

module.exports = { CALL_END_MS, createCallNotes, renderSummary, renderLearnedMd, objectionKind };

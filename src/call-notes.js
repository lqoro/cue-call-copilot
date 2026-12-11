// call-notes.js — the notes Cue writes after each cold call: prompt, parsing,
// and the markdown / JSON layouts. Pure functions; call-session.js runs them.
// Runs only after a call ended, never while live suggestions are needed.

const { scrubText } = require('./note-scrub');
const { formatCallTranscript } = require('./call-mode');

const NOTES_TURN_WINDOW = 120;
const NOTES_MAX_TOKENS = 900;
const REACHED = ['owner', 'gatekeeper', 'voicemail', 'wrong_number', 'unclear'];
const INTEREST = ['hot', 'warm', 'cold'];
const OUTCOMES = ['booked', 'callback', 'preview_text', 'no', 'unclear'];

// The notes instructions for one profile (see call-profiles.js: about, goal).
const GENERIC_FOLLOWUP = 'followup_text = a short friendly text that fits the outcome (under 300 characters, no prices unless they were quoted); "" if they said stop. ';
function notesSystem({ about = 'a salesperson; "Customer" is the person who answered', goal = 'booked = a meeting time agreed; callback = I am to call back; no = they declined or asked me to stop', followup = GENERIC_FOLLOWUP } = {}) {
  return 'You write short notes about a finished phone call. "Me" is ' + about + '. ' +
  'Use only what is in the transcript and the call list; never invent names, times or facts. ' +
  'If something is not in the call, use "" or []. Do not use tools. Reply with JSON only, no prose, in exactly this shape:\n' +
  '{"business":"","contact":"","reached":"owner|gatekeeper|voicemail|wrong_number|unclear",' +
  '"summary":["3 to 5 short lines"],"pains":["their needs or problems, in their words"],' +
  '"objections":[{"said":"what they said","handled":"what I said back"}],' +
  '"interest":"hot|warm|cold","outcome":"booked|callback|preview_text|no|unclear","dnc":false,' +
  '"next_step":{"what":"","when":""},"followup_text":"",' +
  '"worked":["my exact line that moved them forward or kept them talking"],"lost":["my exact line after which they pushed back or ended the call"]}\n' +
  'Rules: business = their business name as said, matched to the call list if it is there. contact = the person\'s first name if said. ' +
  'outcome: ' + goal + '. dnc = true only if they said stop, do not call, take me off, or that they never filled anything out and want no calls. ' +
  'next_step.when = the exact day, date and time, like "Tue Dec 1, 10:00 AM", worked out from today\'s date; "" if none. ' +
  followup +
  'worked and lost: up to 3 each, quoted word for word from my lines only.';
}
const NOTES_SYSTEM = notesSystem();

function buildNotesPrompt(turns, { today = '', callList = '' } = {}) {
  return (
    (today ? `Today is ${today}.\n` : '') +
    (callList ? `Call list (businesses I am calling today):\n${callList}\n\n` : '') +
    'Transcript:\n' + formatCallTranscript(turns, NOTES_TURN_WINDOW) + '\n\nJSON:'
  );
}

function extractJson(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

const str = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v, n, max = 200) => (Array.isArray(v) ? v.map((x) => str(x, max)).filter(Boolean).slice(0, n) : []);
const oneOf = (v, allowed, dflt) => (allowed.includes(v) ? v : dflt);
const plainWords = (t) => String(t).toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);

// A "worked"/"lost" line must really be one of my lines (models mislabel customer lines).
function isMyLine(line, turns) {
  const probe = plainWords(line).slice(0, 5).join(' ');
  return !!probe && turns.some((t) => t.channel !== 'them' && plainWords(t.text).join(' ').includes(probe));
}

/** Model reply -> a validated note, or null when the reply is not usable. */
function parseNotes(text, turns) {
  const d = extractJson(text);
  if (!d || typeof d !== 'object') return null;
  const mine = (l) => isMyLine(l, turns || []);
  const next = d.next_step && typeof d.next_step === 'object' ? d.next_step : {};
  return {
    business: str(d.business, 120),
    contact: str(d.contact, 80),
    reached: oneOf(d.reached, REACHED, 'unclear'),
    summary: list(d.summary, 5),
    pains: list(d.pains, 5),
    objections: (Array.isArray(d.objections) ? d.objections : []).slice(0, 6)
      .map((o) => ({ said: str(o && o.said, 200), handled: str(o && o.handled, 250) })).filter((o) => o.said),
    interest: oneOf(d.interest, INTEREST, 'cold'),
    outcome: oneOf(d.outcome, OUTCOMES, 'unclear'),
    dnc: d.dnc === true,
    nextStep: { what: str(next.what, 200), when: str(next.when, 80) },
    followupText: str(d.followup_text, 320),
    worked: list(d.worked, 3).filter(mine),
    lost: list(d.lost, 3).filter(mine)
  };
}

const VOICEMAIL_RE = /\b(leave (me |us )?a (message|voicemail)|after the (tone|beep)|not available|can'?t come to the phone|voice ?mail|mailbox)\b/i;

/**
 * Notes without a model, for calls too short to need one (voicemail, a hello
 * and a hang-up). Returns null when the call is long enough for the model.
 */
function quickNote(turns) {
  const them = turns.filter((t) => t.channel === 'them');
  const themText = them.map((t) => t.text).join(' ');
  const base = { dnc: false, business: '', contact: '', summary: [], pains: [], objections: [], interest: 'cold', nextStep: { what: '', when: '' }, followupText: '', worked: [], lost: [] };
  if (VOICEMAIL_RE.test(themText) && turns.length <= 4) {
    return { ...base, reached: 'voicemail', outcome: 'no', summary: ['Went to voicemail.'], nextStep: { what: 'Call again', when: '' } };
  }
  if (turns.length < 3) {
    return { ...base, reached: them.length ? 'unclear' : 'unclear', outcome: 'unclear', summary: [`Short call, ${turns.length} line(s) heard.`] };
  }
  return null;
}

const OUTCOME_LABEL = { booked: 'Booked', callback: 'Callback', preview_text: 'Text the preview video', no: 'No', unclear: 'Unclear' };
const REACHED_LABEL = { owner: 'Picked up (owner)', gatekeeper: 'Gatekeeper', voicemail: 'Voicemail', wrong_number: 'Wrong number', unclear: 'Unclear' };

function timeOfDay(ts) {
  return new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' });
}

/** One call as markdown, appended to the day's file. */
function renderNoteMd(note, { startTs, endTs, lines = 0, model = '' } = {}) {
  const who = [note.business || 'Unknown business', note.contact].filter(Boolean).join(', ');
  const out = [`## ${timeOfDay(startTs)} · ${who}`, ''];
  if (note.dnc) out.push('- **DO NOT CONTACT:** they asked not to be called again.');
  out.push(`- **Reached:** ${REACHED_LABEL[note.reached]} · **Interest:** ${note.interest} · **Outcome:** ${OUTCOME_LABEL[note.outcome]}`);
  if (note.nextStep.what || note.nextStep.when) out.push(`- **Next step:** ${[note.nextStep.what, note.nextStep.when].filter(Boolean).join(', ')}`);
  if (note.summary.length) out.push('- **Summary:**', ...note.summary.map((s) => `  - ${s}`));
  if (note.pains.length) out.push(`- **Pain points:** ${note.pains.join('; ')}`);
  if (note.objections.length) out.push('- **Objections:**', ...note.objections.map((o) => `  - "${o.said}"${o.handled ? ` → ${o.handled}` : ''}`));
  if (note.worked.length) out.push(`- **Worked:** ${note.worked.map((l) => `"${l}"`).join(' · ')}`);
  if (note.lost.length) out.push(`- **Lost them:** ${note.lost.map((l) => `"${l}"`).join(' · ')}`);
  if (note.followupText) out.push(`- **Follow-up text (draft, not sent):** ${note.followupText}`);
  const mins = startTs && endTs ? Math.max(1, Math.round((endTs - startTs) / 60000)) : null;
  out.push(`- _${lines} lines${mins ? `, about ${mins} min` : ''}${model ? `, notes by ${model}` : ''}_`, '');
  return out.join('\n');
}

const STAGE_SUGGESTION = { booked: 'Booked', callback: 'Callback', preview_text: 'Preview requested', no: 'Called - no', unclear: 'Called' };

/** One call as a JSON record for a tracker to import (no phone number). */
function toProspectRecord(note, { startTs, date, list = null }) {
  const stage = note.reached === 'voicemail' ? 'Voicemail' : note.reached === 'gatekeeper' ? 'Gatekeeper' : STAGE_SUGGESTION[note.outcome];
  return {
    date, called_at: new Date(startTs).toISOString(),
    business: note.business, owner_name: note.contact, reached: note.reached,
    outcome: note.outcome, interest: note.interest, stage_suggestion: note.dnc ? 'Do not contact' : stage, do_not_contact: !!note.dnc,
    next_step: note.nextStep.what, next_follow_up_when: note.nextStep.when,
    notes: [...note.summary, ...(note.pains.length ? ['Pains: ' + note.pains.join('; ')] : [])].join(' '),
    objections: note.objections.map((o) => o.said), followup_text_draft: note.followupText,
    // Which of my lines won, which lost them, and how each objection was answered (the learner reads these).
    // No numbers or contact details: phone numbers and long digit runs are taken out.
    worked: note.worked.map(scrubText), lost: note.lost.map(scrubText),
    objection_answers: note.objections.map((o) => ({ said: scrubText(o.said), handled: scrubText(o.handled) })),
    // Which row of the call list this call was (the list's own id and priority; never a phone number).
    ...(list ? { list_id: list.list_id, list_row: list.list_row } : {}),
    // Only a call made from a pasted call card: the phone it carried, so the call can be matched to the desk's record.
    ...(list && list.list_phone ? { phone: list.list_phone } : {})
  };
}

module.exports = {
  NOTES_SYSTEM, notesSystem, NOTES_MAX_TOKENS, buildNotesPrompt, parseNotes, quickNote, renderNoteMd, toProspectRecord,
  isMyLine, OUTCOME_LABEL, REACHED_LABEL
};

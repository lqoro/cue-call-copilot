// call-mode.js — live customer-call coaching: the prompt, plus the scheduler
// that fires a reply the moment the customer finishes a sentence.
// Pure module (no Electron) so the headless tests and the benchmark use the
// exact same code the app runs.

// Replies must be speakable in one breath. ~60 tokens is ~2 sentences; the cap
// keeps time-to-last-token low on every provider.
const CALL_MAX_TOKENS = 90;
// How many recent turns the model sees. Older turns only add latency.
const CALL_TURN_WINDOW = 10;
// Wait this long after a customer turn before replying, so a customer who
// pauses mid-thought and finishes ("...I don't know / ...about the price")
// produces one reply, not two.
const DEFAULT_SETTLE_MS = 250;

// Default playbook, used only when there is no call brief at all.
// Overridable in settings as `callContext` (offer, price, objections, tone).
const DEFAULT_CALL_CONTEXT =
  'I am a salesperson cold calling business owners. The cold call has ONE job: earn a short meeting. Never pitch the full offer on the first call. ' +
  'Always offer two specific times for the meeting. Ask about their business, let them talk, use their own numbers, then tie it to the fix. ' +
  'Never invent results, prices, guarantees or customer stories. If I am asked something I cannot truthfully answer, say I will confirm it in the meeting.';

// Cue keeps one transcript across back-to-back dials (and restores it at start-up),
// so the current call is the turns after the last silence of CALL_GAP_MS or more:
// hanging up, dialing and ringing take longer than any pause inside one call.
const CALL_GAP_MS = 25000;
function currentCall(turns, gapMs = CALL_GAP_MS) {
  const list = Array.isArray(turns) ? turns : [];
  let start = list.length;
  while (start > 0) {
    const prev = list[start - 1], next = list[start];
    if (next && Number.isFinite(prev.ts) && Number.isFinite(next.ts) && next.ts - prev.ts >= gapMs) break;
    start--;
  }
  return list.slice(start);
}

function formatCallTranscript(turns, limit = CALL_TURN_WINDOW) {
  return turns.slice(-limit).map((t) => (t.channel === 'them' ? 'Customer: ' : 'Me: ') + t.text).join('\n');
}

// memoryBlock: the call profile plus lessons from past calls (call-memory.js).
// It replaces the built-in playbook; callContext from settings is added on top
// as the user's own per-campaign notes.
// The booked walkthrough call is not a cold call: these rules replace the cold-call ones above them.
const WALKTHROUGH_RULES = '\n\nTHIS IS THE BOOKED WALKTHROUGH CALL, not a cold call. The owner already agreed to look. Follow the WALKTHROUGH section of my profile and ignore the cold-call rules above about asking for a meeting and about holding back the price. ' +
  'One question at a time, they talk most. A vague answer: "How do you mean?". A recap uses only their own words and numbers, then "Did I get that right?". Never turn their numbers into lost money, never promise results. ' +
  'Say the price once, at the price step or when they ask, then stop. "Let me think about it": ask "What part?", then set a callback time, no link. A question I cannot answer from my profile (refunds, taxes, legal): say I will check and get back to them, never guess. Never take card numbers.';

function buildCallSystem(callContext, aiRules, memoryBlock, { walkthrough = false } = {}) {
  const memory = (memoryBlock || '').trim();
  const own = (callContext || '').trim();
  const context = memory ? memory + (own ? '\n\nMy notes for this campaign:\n' + own : '') : (own || DEFAULT_CALL_CONTEXT);
  const rules = (aiRules || '').trim();
  return (
    'You are cue, a silent real-time coach whispering to a salesperson DURING a live phone call. ' +
    'Reply in plain English. The last line of the transcript is the customer speaking now.\n\n' +
    'Write the exact words I should say next, in first person, ready to read aloud.\n' +
    '• 1 to 2 short sentences, under 35 words. Spoken style, contractions, no lists, no markdown, no em dashes, no emojis.\n' +
    '• Answer what the customer just said first, then move the call toward the next step (a question or the meeting ask).\n' +
    '• Objection ("not interested", "too expensive", "send me an email", "I\'m busy"): acknowledge in a few words, one soft reframe, then a low-pressure question or two meeting times.\n' +
    '• Buying signal or question about price/process: answer briefly and truthfully, then ask for the meeting.\n' +
    '• Only if the customer is angry or clearly says stop / do not call / take me off your list: reply with a short polite sign-off and say nothing else. "I\'m busy" or "call me later" is NOT a stop: offer a quick callback with two times.\n' +
    '• Never make up names, facts, results, prices or steps. Use only names said in the call or given in my profile.\n' +
    '• If the transcript is unclear or cut off, output a short clarifying question.\n' +
    '• Output only the words to say. No quotes, no labels, no explanation.\n\n' +
    (walkthrough ? WALKTHROUGH_RULES.slice(2) + '\n\n' : '') +
    'About me and the call:\n' + context +
    (rules ? '\n\nExtra style rules from me:\n' + rules : '')
  );
}

// Spoken replies must not carry em/en dashes (they read as robotic and the
// small models emit them despite the rule). Applied to each streamed token.
// Quote marks are dropped too: some models wrap the line in quotes.
function cleanSpokenToken(text) {
  return String(text).replace(/\s*[\u2014\u2013]\s*/g, ', ').replace(/[\u201c\u201d"]/g, '');
}

function buildCallUser(turns, { slots = '' } = {}) {
  const t = formatCallTranscript(currentCall(turns));
  return 'Call so far:\n' + (t || '(call just started)') + (slots ? '\n\n' + slots : '') + '\n\nWhat do I say next?';
}

/**
 * Fires `run()` after the customer's latest turn settles. One reply in flight
 * at a time; a customer turn arriving mid-reply queues exactly one follow-up
 * (never a backlog). Timer and clock are injectable for deterministic tests.
 */
class AutoReplyScheduler {
  constructor({ run, settleMs = DEFAULT_SETTLE_MS, isEnabled = () => true, setTimer = setTimeout, clearTimer = clearTimeout }) {
    this.run = run;
    this.settleMs = settleMs;
    this.isEnabled = isEnabled;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.timer = null;
    this.running = false;
    this.queued = false;
  }

  /** Call for every new transcript turn. Only customer ("them") turns trigger. */
  onTurn(turn) {
    if (!turn || turn.channel !== 'them' || !this.isEnabled()) return;
    if (this.running) { this.queued = true; return; }
    this._arm();
  }

  cancel() {
    if (this.timer) this.clearTimer(this.timer);
    this.timer = null;
    this.queued = false;
  }

  _arm() {
    if (this.timer) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => { this.timer = null; this._fire(); }, this.settleMs);
  }

  async _fire() {
    this.running = true;
    try {
      await this.run();
    } catch (error) {
      console.log('[auto-reply] run failed:', error && error.message);
    } finally {
      this.running = false;
      if (this.queued && this.isEnabled()) { this.queued = false; this._arm(); }
      else this.queued = false;
    }
  }
}

module.exports = {
  currentCall, CALL_GAP_MS,
  CALL_MAX_TOKENS,
  CALL_TURN_WINDOW,
  DEFAULT_SETTLE_MS,
  DEFAULT_CALL_CONTEXT,
  formatCallTranscript,
  buildCallSystem,
  buildCallUser,
  cleanSpokenToken,
  AutoReplyScheduler
};

// desk-outcome.js — what Cue suggests as the call's outcome, from this call's own turns, by plain rules (no model, nothing sent anywhere).
// Only a code and a number of days ever leave this file (src/desk-bridge.js); the desk shows them on its own buttons.
const { VOICEMAIL_HEARD } = require('./call-card');

const CODES = ['no_answer', 'voicemail', 'interested', 'not_now', 'not_interested', 'do_not_contact', 'wrong_number', 'unsure'];
// The words on the desk's buttons (the same words Cue shows).
const LABELS = {
  no_answer: 'No answer', voicemail: 'Left voicemail', interested: 'Talked: interested', not_now: 'Talked: not now',
  not_interested: 'Not interested', do_not_contact: 'Do not contact', wrong_number: 'Wrong number', unsure: 'Not sure'
};
const DNC = /\b(?:take me off|remove me|stop calling|do not call|don'?t call (?:me|us|again|here)|never call|put (?:me|us) on (?:your|the) do not call|(?:no|not) more calls|quit calling)\b/i;
const WRONG = /\b(?:wrong number|you have the wrong|you(?:'ve| have) got the wrong|no one (?:here )?by that name|nobody by that name|this is not a business|not a business)\b/i;
const NOT_INTERESTED = /\b(?:not interested|no thanks|no thank you|we(?:'re| are) (?:good|all set|fine)|i(?:'m| am) (?:good|all set)|don'?t need (?:it|that|any|this|anything)|not looking|we don'?t need|no need)\b/i;
const NOT_NOW = /\b(?:call (?:me )?back|call (?:me )?later|try (?:me )?(?:again|later)|not a good time|bad time|busy (?:right )?now|in the middle of|(?:i'?m|we'?re) (?:on|with) a (?:job|customer)|next week|tomorrow|after (?:lunch|the holidays)|next month)\b/i;
const INTERESTED = /\b(?:send (?:me|it|that|us)|tell me more|sounds (?:good|great|interesting)|i(?:'d| would) like|we(?:'d| would) like|interested|go ahead|show me|how much|what does it cost|text me|email me|that could work|sure,? (?:send|why not|go))\b/i;

function followUpDays(code, text) {
  if (code === 'not_interested' || code === 'do_not_contact' || code === 'wrong_number' || code === 'unsure') return null;
  if (/\btomorrow\b/i.test(text)) return 1;
  if (/\bnext week\b/i.test(text)) return 7;
  if (/\bnext month\b/i.test(text)) return 30;
  return { no_answer: 1, voicemail: 3, interested: 2, not_now: 7 }[code];
}

/** turns: this call's real turns [{channel,text}]. limits: the card's limit codes. -> { outcome, followUpDays } */
function suggestOutcome(turns, limits) {
  const t = (Array.isArray(turns) ? turns : []).filter((x) => x && !x.practice && x.text);
  const them = t.filter((x) => x.channel === 'them').map((x) => String(x.text));
  const theirs = them.join(' . ');
  let code = 'unsure';
  if (!t.length || !them.length) code = 'no_answer';
  else if (DNC.test(theirs)) code = 'do_not_contact';
  else if (WRONG.test(theirs)) code = 'wrong_number';
  else if (VOICEMAIL_HEARD.test(theirs)) code = (limits || []).includes('no_voicemail') ? 'no_answer' : 'voicemail';
  else if (NOT_INTERESTED.test(theirs) && !INTERESTED.test(theirs)) code = 'not_interested';
  else if (NOT_NOW.test(theirs)) code = 'not_now';
  else if (INTERESTED.test(theirs)) code = 'interested';
  else if (NOT_INTERESTED.test(theirs)) code = 'not_interested';
  return { outcome: code, followUpDays: followUpDays(code, theirs) };
}

module.exports = { suggestOutcome, CODES, LABELS };

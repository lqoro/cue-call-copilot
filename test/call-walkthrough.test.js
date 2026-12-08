// Walkthrough mode: the booked 15-minute call. No cold-call instant line fires; only the walkthrough lines do.
const test = require('node:test');
const assert = require('node:assert');
// Made-up generic lines (a real pack carries its own).
const LINES = { pickup: 'Hey, is this the owner? This is {{NAME}}.', howMuch: 'It costs X.', tooMuch1: 'Totally get it.', referrals: 'Best kind.', partner: 'When is a good time for both of you?', busy: 'Quick one. [time A] or [time B]?', notInterested: 'All good.' };
const FOLLOWUP_LINES = {};
const WALK_LINES = {
  walkFrame: "I'll show you the homepage, ask a couple of quick questions about how jobs come in, and by the end you'll know if it's a yes or a no for you. Either one is fine. Is anyone else part of a decision like this?",
  walkClose: "You've seen the page, half is up front. Want me to text you the deposit link?",
  walkMean: "When you say it's a bit much, what do you mean?", walkMean2: "Totally get it. What's a typical job worth to you?",
  walkNoPromise: "Got it. I can't promise numbers. What I can show you is a homepage built to work well on a phone.",
  thinkAbout: 'Of course. What part do you want to think over?', thinkLater: "No pressure. I'll call you [day] at [time], does that work?",
  gatekeeper: "No worries. Who am I speaking with? Thanks. It's a quick one about the website. When's the best time to catch the owner?",
  cantAnswer: 'Good question, let me check and get back to you.'
};
const { fastReplyWith } = require('../src/call-fastpath');
const slots = require('../src/call-slots');
const { buildCallSystem } = require('../src/call-mode');

const ED = { caller: { name: 'Alex' } };
const SET = { LINES: { ...LINES, ...WALK_LINES }, FOLLOWUP_LINES };
const them = (text) => ({ channel: 'them', text });
const me = (text) => ({ channel: 'you', text });
const NOW = Date.UTC(2026, 11, 2, 16, 0);
const walk = (t) => fastReplyWith(SET, ED, t, { now: NOW, schedule: slots.weekdays, walkthrough: true });
const cold = (t) => fastReplyWith(SET, ED, t, { now: NOW, schedule: slots.weekdays });
const id = (r) => (r ? r.id : null);
const COLD_IDS = ['pickup', 'pickupFollowUp', 'howMuch', 'tooMuch1', 'tooMuch2', 'tooMuch3', 'sendInfo', 'busy', 'notInterested', 'bookedOut', 'referrals', 'hasSite', 'whoIsThis', 'partner', 'scripted', 'howPay', 'textCampaign', 'notNow', 'notSeen', 'jobValue'];

test('the frame answers the owner\'s first words, with the frame and "anyone else part of the decision?"', () => {
  const r = walk([them("Hey, it's Mike. Go ahead.")]);
  assert.strictEqual(id(r), 'walkFrame');
  assert.match(r.text, /^Thanks for hopping on\. I'll show you the homepage/);
  assert.match(r.text, /Is anyone else part of a decision like this\?$/);
  assert.strictEqual(id(cold([them("Hey, it's Mike. Go ahead.")])), 'pickup'); // the same words in a cold call
});

test('a gatekeeper gets the gatekeeper line, not the cold-call pickup', () => {
  const t = [them("This is Sarah, Mike's wife. He's up on a roof right now. What's this about?")];
  assert.strictEqual(id(walk(t)), 'gatekeeper');
  assert.strictEqual(walk(t).text, WALK_LINES.gatekeeper);
});

test('"let me think about it" -> "What part?"; their answer -> a set callback time, never a link', () => {
  const a = walk([me("Want me to text you the deposit link?"), them('I like it. Let me think about it.')]);
  assert.strictEqual(id(a), 'thinkAbout'); assert.match(a.text, /What part/); assert.ok(!/link|http/i.test(a.text));
  const b = walk([me('Of course. What part do you want to think over?'), them('Just the money. I need to run it by my wife first.')]);
  assert.strictEqual(id(b), 'thinkLater'); assert.match(b.text, /I'll call you .+ at .+, does that work\?/); assert.ok(!/\[|link|http/i.test(b.text));
});

test('refund, tax and legal questions get the "check and get back to you" line, no guessing', () => {
  for (const q of ["What if I want out in six months, do I get my money back?", 'Is this a tax write-off?', 'Is that legal for a contractor?']) {
    const r = walk([me('Month to month.'), them(q)]);
    assert.strictEqual(id(r), 'cantAnswer', q); assert.strictEqual(r.text, WALK_LINES.cantAnswer);
  }
});

test('"a bit much" asks what they mean; the answer gets the job-value question; a job value gets the deposit ask', () => {
  const quoted = me("It's $99 to get it live: half to start, plus a monthly fee. Month to month.");
  const a = walk([quoted, them("A thousand bucks is a bit much for me right now.")]);
  assert.strictEqual(id(a), 'walkMean'); assert.strictEqual(a.text, WALK_LINES.walkMean);
  const b = walk([quoted, them('A bit much.'), me(WALK_LINES.walkMean), them("I just don't know if it'd pay for itself.")]);
  assert.strictEqual(id(b), 'walkMean2');
  const c = walk([quoted, me("What's a typical job worth to you?"), them('A full roof is about twelve grand.')]);
  assert.strictEqual(id(c), 'walkClose'); assert.match(c.text, /half is up front\. Want me to text you the deposit link\?$/);
  const d = walk([quoted, them('A bit much.'), me(WALK_LINES.walkMean), them('Still too much.'), me(WALK_LINES.walkMean2), them("That's a lot, I can't afford it.")]);
  assert.strictEqual(id(d), null); // second pushback: the model, no cold-call $75 line
});

test('a recap question is not the price talk; "I am losing money" never gets agreement', () => {
  const t = [me("What's a typical roof job worth to you?"), them('A full roof is around twelve grand.')];
  assert.strictEqual(id(walk(t)), null); // before the price: the model recaps in their words
  const l = walk([me('Did I get that right?'), them("Yep. So I'm basically losing like fifty grand a month by missing calls, right?")]);
  assert.strictEqual(id(l), 'walkNoPromise'); assert.match(l.text, /can't promise numbers/);
});

test('no cold-call line ever fires in walkthrough mode', () => {
  const said = ['Who is this?', "I'm busy right now.", 'Not interested.', 'Just send me an email.', 'We already have a guy who built our website.', 'How much is it?', 'We get all our work from referrals.', 'I need to talk to my partner.', 'Sounds like a script.', 'How do I pay?', 'Is this a mass text?', 'Maybe later, not right now.', "Honestly mostly word of mouth."];
  for (const s of said) {
    for (const turns of [[them(s)], [me('Thanks for hopping on.'), them(s)], [me("It's $99 to get it live."), them(s)]]) {
      const r = walk(turns); assert.ok(!r || !COLD_IDS.includes(r.id), `"${s}" fired ${id(r)}`);
    }
  }
});

test('a stop still wins in walkthrough mode', () => {
  assert.strictEqual(id(walk([me('Thanks for hopping on.'), them("Don't call me again.")])), 'stop');
});

test('the walkthrough prompt replaces the cold-call rules', () => {
  const s = buildCallSystem('', '', 'PROFILE', { walkthrough: true });
  assert.match(s, /BOOKED WALKTHROUGH CALL, not a cold call/); assert.match(s, /What part\?/);
  assert.ok(!/BOOKED WALKTHROUGH/.test(buildCallSystem('', '', 'PROFILE')));
});

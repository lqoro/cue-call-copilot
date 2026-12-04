// call-patterns.js — what a customer's last line means (stop, price, busy, ...).
// Plain English patterns, shared by every profile; the lines to say come from the profiles.

// One pattern per category, tested on the customer's last line (lower case).
const PATTERNS = {
  stop: /\b(take (me|us|my number) off|remove (me|us|my number)|(don'?t|do not|stop) call(ing)?( me| us| here)?( again| anymore)?|put (me|us) on (your|the) do not call)\b/,
  priceObjection: /\b(too (much|expensive|high|steep|pricey)|that'?s (a lot|steep|expensive|too much)|(a lot|too much) (of money|for a website)|can(?:'?t| ?not) afford|cheaper|discount|come down|lower (the )?price|best (you can do|price)|can you do (it for )?(\$?\d+|like|any|less|better|one|two|three|four|five|six|a hundred)|(go|do) any lower|not (paying|spending) (that|\$?\d+|seven fifty|a thousand|a grand|one thousand)|out of (my|our) budget)\b/,
  howMuch: /\b(how much|what('?s| does| do you| would)? (it|that|this|something like that)? ?(cost|run|charge)|what do you charge|what('?s| is) the (price|cost)|pricing)\b/,
  sendInfo: /\b(send (me |us )?(an? )?(email|info|information|something|details|it over)|email (me|us|it)|text me (the )?(info|details|information))\b/,
  busy: /\b(i'?m (busy|slammed|driving|on a (job|roof|call)|in a meeting)|we'?re slammed|call (me |us )?(back )?later|bad time|can'?t talk|in the middle of)\b/,
  notInterested: /\b(not interested|no thanks|no thank you|not looking for)\b/,
  // "Booked out" and "all referrals" are objections of their own.
  bookedOut: /\b(plenty of work|enough work|too busy to take|booked (out|up|solid)|(all|got) the work (we|i) (need|can handle)|(don'?t|do not) need (any )?more (work|jobs|customers))\b/,
  referrals: /\b((all|mostly|just) (word of mouth|referrals)|word of mouth is (plenty|enough)|(get|got) (all|most) of (our|my) (work|jobs) from (referrals|word of mouth))\b/,
  hasSite: /\b((already )?(have|got) (a|our|my) (website|site|web ?guy|guy (who|that) (does|did|built))|(we|i) (already )?(have|got) one|someone (does|did|built) (our|my) (website|site))\b/,
  whoIsThis: /\b(who is this|who'?s this|who are you|how did you get (my|this|our) number|where did you get (my|this|our) number|is this a (sales|scam|telemarketing)|sales call|what is this (about|regarding)|what'?s this about)\b/,
  partner: /\b(my (wife|husband|partner|business partner)|run it by|talk (it over )?(to|with) my|ask my)\b/,
  scripted: /\b(sound(s|ing)? (so )?(scripted|like a robot|like a recording)|reading (off )?(a|from a) script)\b/,
  howPay: /\b(how (do|can|would|should) (i|we) pay|do you take (cards?|credit|debit|apple pay|checks?|cash|venmo|zelle)|can i pay (by|with|over)|pay (you )?over the phone|where do i (pay|send))\b/,
  textCampaign: /\b(text campaign|(is this|is that|this is) (an? )?(ad|advert|advertisement|spam|mass text|robo ?call|bot|recording)|mass text|automated (text|message))\b/,
  notNow: /\b(not right now|maybe later|not at the moment|not this (year|month|time)|after the (holidays|new year|season)|maybe next (year|month|season))\b/
};

module.exports = { PATTERNS };

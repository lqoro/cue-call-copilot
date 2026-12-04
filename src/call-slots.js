// call-slots.js — two real open call times for "later today at X or tomorrow at Y",
// from the clock and a schedule (America/Chicago). The full build uses the owner's own
// schedule (src/schedule-owner.js); a handover build (build.json "schedule": "weekdays")
// uses Monday to Friday, 9:00 to 5:30. Slots are on the half hour, at least 45 minutes
// from now, and the last one starts at 5:30 PM.

const edition = require('./edition');

const TZ = 'America/Chicago';
const LAST_START = 17 * 60 + 30; // last slot starts 5:30 PM
const LEAD_MIN = 45;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parts(ts) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ts));
  const g = (t) => f.find((p) => p.type === t).value;
  return { dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(g('weekday')), minutes: Number(g('hour')) * 60 + Number(g('minute')), day: `${g('year')}-${g('month')}-${g('day')}` };
}

/** Free windows [from, to) in minutes after midnight for a day of the week. */
const weekdays = (dow) => (dow >= 1 && dow <= 5 ? [[9 * 60, 17 * 60 + 30]] : []);
// 'owner' = the owner's own schedule (an optional module a handover zip leaves out); anything else = weekdays.
const ownerSchedule = () => { try { return require('./schedule-owner'); } catch (e) { if (e.code === 'MODULE_NOT_FOUND') return weekdays; throw e; } };
const scheduleFor = () => (edition.schedule === 'owner' ? ownerSchedule() : weekdays);
function windows(dow, sched = scheduleFor()) { return sched(dow); }
const startsIn = (dow, sched) => windows(dow, sched).flatMap(([a, b]) => { const out = []; for (let m = Math.ceil(a / 30) * 30; m + 10 <= b && m <= LAST_START; m += 30) out.push(m); return out; });

function say(minutes) {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  if (h === 12 && m === 0) return 'noon';
  const h12 = h > 12 ? h - 12 : h;
  return m ? `${h12}:${String(m).padStart(2, '0')}` : String(h12);
}
const dayWord = (offset, dow) => (offset === 0 ? 'later today' : offset === 1 ? 'tomorrow' : DAYS[dow]);

/** {a, b}: spoken phrases, e.g. "later today at 3:30" and "tomorrow at noon". */
function openSlots(now = Date.now(), sched) {
  const p = parts(now);
  const out = [];
  for (let offset = 0; offset <= 7 && out.length < 2; offset++) {
    const dow = (p.dow + offset) % 7;
    const all = startsIn(dow, sched).filter((m) => offset > 0 || m >= p.minutes + LEAD_MIN);
    if (!all.length) continue;
    if (offset === 0) {
      out.push(`${dayWord(0, dow)} at ${say(all[0])}`);
      continue;
    }
    // first offer on a new day: its first free time (a round time inside the window).
    const pick = all.find((m) => m % 60 === 0) || all[0];
    out.push(`${dayWord(offset, dow)} at ${say(pick)}`);
  }
  // Only tomorrow left today (late evening): offer two different times tomorrow.
  if (out.length < 2) out.push(out[0]);
  return { a: out[0], b: out[1] };
}

/** Fills [time A] / [time B] in an instant line. */
const fillSlots = (text, now, sched) => { const s = openSlots(now, sched); return String(text).replace(/\[time A\]/g, s.a).replace(/\[time B\]/g, s.b); };

/** One line for the model, each turn. */
const slotsNote = (now) => { const s = openSlots(now); return `My open times for a call: A = ${s.a}, B = ${s.b}. When I offer a time, say these as "${s.a} or ${s.b}" (never any other time, never a bracket). If they give a window, pick ONE exact time inside it that I'm free.`; };

module.exports = { openSlots, fillSlots, slotsNote, windows, weekdays };

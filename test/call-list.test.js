// The call list: CSV reading (phone column dropped), "I'm going to call ..." matching, the picker, reload, the note record.
// Fictional businesses only. Runs in the repo and inside the zip.
const test = require('node:test');
const assert = require('node:assert');
const cl = require('../src/call-list');

const PHONE = '(469) 555-0142';
const HEAD = 'priority,business,owner_first_name,trade,city,phone,google_rating,site_problem,review_detail,video_file,preview_page,status';
const csv = (...lines) => '﻿' + [HEAD, ...lines].join('\r\n') + '\r\n';
const R = (p, b, o, t, c, st = 'user already texted the video on 2026-11-30', extra = {}) =>
  `${p},"${b}",${o},${t},${c},${PHONE},4.8,"${extra.problem || 'The call button opens a contact page'}","${extra.review || 'Pat said they fixed it the same day, no pressure'}",${b.toLowerCase().replace(/[^a-z]+/g, '-')}.mp4,https://previews.example.com/${p}/,"${st}"`;
const LIST = csv(
  R(1, 'Lone Star Roofing & Construction LLC', 'Dale', 'Roofing', 'Plano', 'replied: yes send it again'),
  R(2, 'Lonestar Air Heating and Cooling', 'Marcus', 'HVAC', 'Frisco'),
  R(3, 'Kimball Services', 'Ron', 'Roofing', 'Frisco', 'replied: "what does it cost?"'),
  R(4, 'Kimble & Sons Fencing', '', 'Fence', 'Allen'),
  R(5, 'Top-Grade Exteriors', '', 'Exteriors', 'Prosper'),
  R(6, 'DFX Handyman & Contractors LLC', 'Victor', 'Handyman', 'McKinney'),
  R(7, '90 Roofing & Contracting, LLC', 'Sebastian', 'Roofing', 'Melissa', 'never contacted'),
  R(8, 'Apex Roofing of Anna', 'Mike', 'Roofing', 'Anna'),
  R(9, 'Zenith Roofing', 'Mike', 'Roofing', 'Celina'),
  R(10, 'Gone Fishing Roofing', 'Gus', 'Roofing', 'Aubrey', 'do not contact: said stop'),
  R(11, 'Tall Pines Plumbing', 'Gail', 'Plumbing', 'Lucas', 'booked: Thursday 2pm')
);
const rows = cl.loadRows(LIST).rows;
const q = (text) => cl.matchRows(text, rows);
const top = (text) => { const m = q(text); return { status: m.status, ids: m.matches.map((x) => x.row.priority) }; };

test('CSV: quotes, commas, a BOM and CRLF; the phone column is dropped and do-not-contact rows are left out', () => {
  assert.strictEqual(rows.length, 10);
  assert.ok(!rows.some((r) => r.business.startsWith('Gone Fishing')));
  assert.strictEqual(cl.loadRows(LIST).dropped, 1);
  const dump = JSON.stringify(rows);
  assert.ok(!dump.includes('555') && !/\(\d{3}\)/.test(dump), 'no phone number anywhere in memory');
  assert.ok(!Object.keys(rows[0]).some((k) => /phone/i.test(k)));
  assert.strictEqual(rows[6].business, '90 Roofing & Contracting, LLC'); // a comma inside quotes
  assert.deepStrictEqual(cl.parseCsv('a,"b ""x"" c",d\n1,"two\nlines",3\n'), [['a', 'b "x" c', 'd'], ['1', 'two\nlines', '3']]);
});

test('status kinds: new, texted, replied, booked', () => {
  const k = (p) => rows.find((r) => r.priority === p).kind;
  assert.deepStrictEqual([k(1), k(2), k(7), k(11)], ['replied', 'texted', 'new', 'booked']);
  assert.strictEqual(rows.find((r) => r.priority === 2).textedOn, '2026-11-30');
  assert.match(rows.find((r) => r.priority === 3).reply, /what does it cost/);
});

test('match: exact, partial, owner first name, spelled letters, run-together words, number words', () => {
  assert.deepStrictEqual(top('Kimball Services'), { status: 'clear', ids: [3] });
  assert.deepStrictEqual(top('Apex Roofing'), { status: 'clear', ids: [8] });
  assert.deepStrictEqual(top('zenith'), { status: 'clear', ids: [9] });
  assert.deepStrictEqual(top('Ron'), { status: 'clear', ids: [3] });          // the only Ron
  assert.deepStrictEqual(top('Dale'), { status: 'clear', ids: [1] });
  assert.deepStrictEqual(top('d f x handyman'), { status: 'clear', ids: [6] }); // spelled out
  assert.deepStrictEqual(top('top grade exteriors'), { status: 'clear', ids: [5] }); // "Top-Grade"
  assert.deepStrictEqual(top('ninety roofing'), { status: 'clear', ids: [7] }); // "90"
  assert.deepStrictEqual(top('Victor'), { status: 'clear', ids: [6] });
});

test('match: similar names and shared first names are never picked silently', () => {
  const lone = top('Lone Star');
  assert.strictEqual(lone.status, 'ambiguous'); assert.ok(lone.ids.includes(1) && lone.ids.includes(2));
  const kim = top('Kim');
  assert.notStrictEqual(kim.status, 'clear');
  const mike = top('Mike');
  assert.strictEqual(mike.status, 'ambiguous'); assert.deepStrictEqual([...mike.ids].sort(), [8, 9]);
  assert.ok(q('Lone Star').matches.length <= 3);
});

test('match: noisy speech-engine spellings still land on the right row (or ask), never on a wrong one', () => {
  const tries = [['kimbal services', 3], ['Kimble services', 3], ['Kimball service', 3], ['apex roofing of ana', 8], ['zenith roofin', 9], ['sebastian', 7], ['marcus', 2], ['lonestar air', 2], ['tall pine plumbing', 11]];
  let ok = 0;
  for (const [text, id] of tries) { const m = top(text); if ((m.status === 'clear' && m.ids[0] === id) || (m.status === 'ambiguous' && m.ids.includes(id))) ok++; assert.ok(!(m.status === 'clear' && m.ids[0] !== id), `${text} picked ${m.ids}`); }
  assert.ok(ok >= 8, `${ok} of ${tries.length}`);
});

test('no match: nothing close, or only generic words', () => {
  for (const t of ['Blue Whale Seafood', 'roofing', 'construction and services', 'xyzzy']) assert.strictEqual(q(t).status, 'none', t);
  assert.strictEqual(q('Gone Fishing Roofing').status, 'none'); // do-not-contact rows are not on the list
});

test('what he says: a call announcement is a trigger, other uses of "call" are not', () => {
  const say = (t) => { const i = cl.parseIntent(t); return i ? i.query : null; };
  assert.strictEqual(say("I'm going to call Kimball Services"), 'Kimball Services');
  assert.strictEqual(say('okay calling Apex Roofing now'), 'Apex Roofing');
  assert.strictEqual(say('next one is Zenith Roofing'), 'Zenith Roofing');
  assert.strictEqual(say("up next is Ron"), 'Ron');
  assert.strictEqual(say('Alright, going to call Dale real quick'), 'Dale');
  for (const t of ["I'm going to call it a day", 'I will call you back tomorrow', 'let me call it quits', 'I need to call my wife', "I'm going to call them", 'call me later', 'next one is it', 'we can call that a win', 'what do you call that', 'calling it a night', 'I called him yesterday and he said no'])
    assert.strictEqual(say(t), null, t);
});

test('choosing between close matches: "the first one", "number two", the name, none of those', () => {
  const items = q('Lone Star').matches;
  assert.strictEqual(cl.parseChoice('the first one', items).index, 0);
  assert.strictEqual(cl.parseChoice('number two', items).index, 1);
  assert.strictEqual(cl.parseChoice('second', items).index, 1);
  assert.ok(cl.parseChoice('none of those', items).clear);
  const named = cl.parseChoice('the air one heating', items);
  assert.ok(named === null || named.index === items.findIndex((x) => x.row.priority === 2));
  assert.strictEqual(cl.parseChoice('so how is your day going today my friend ok', items), null);
  assert.strictEqual(cl.parseChoice('third', items), null); // only two choices
});

test('the picker (type to search) finds by business or owner, with partial words', () => {
  assert.deepStrictEqual(cl.searchRows(rows, 'ki').map((r) => r.priority).sort((a, b) => a - b), [3, 4]);
  assert.strictEqual(cl.searchRows(rows, 'victor')[0].priority, 6);
  assert.strictEqual(cl.searchRows(rows, 'plumb')[0].priority, 11);
  assert.deepStrictEqual(cl.searchRows(rows, 'zzz'), []);
  assert.deepStrictEqual(cl.searchRows(rows, '  '), []);
  assert.ok(cl.searchRows(rows, 'roofing').length <= 6);
});

test('the list file is read again when it changes, and a missing file is not an error', () => {
  const files = { '/l.csv': { text: csv(R(1, 'First Roofing', 'Ann', 'Roofing', 'Plano')), mtimeMs: 1 } };
  const fs = { statSync: (p) => { if (!files[p]) throw new Error('ENOENT'); return { size: files[p].text.length, mtimeMs: files[p].mtimeMs }; }, readFileSync: (p) => files[p].text };
  let path = '/missing.csv';
  const store = cl.createCallListStore({ file: () => path, fs });
  assert.strictEqual(store.refresh().changed, true); assert.strictEqual(store.count(), 0); assert.strictEqual(store.error(), 'missing');
  assert.strictEqual(store.refresh().changed, false);
  path = '/l.csv';
  assert.strictEqual(store.refresh().changed, true); assert.strictEqual(store.count(), 1);
  assert.strictEqual(store.refresh().changed, false, 'unchanged file is not read again');
  files['/l.csv'] = { text: csv(R(1, 'First Roofing', 'Ann', 'Roofing', 'Plano'), R(2, 'Second Air', 'Bo', 'HVAC', 'Allen')), mtimeMs: 2 };
  assert.strictEqual(store.refresh().changed, true); assert.strictEqual(store.count(), 2);
  assert.strictEqual(store.search('second air').status, 'clear');
  assert.strictEqual(cl.createCallListStore({ file: () => null, fs }).refresh().error, 'no list');
});

test('what Cue is told: only the chosen row, follow-up wording only where a message was already sent, never a phone number', () => {
  const ctx = (p) => cl.rowContext(rows.find((r) => r.priority === p));
  const follow = ctx(2), first = ctx(7), replied = ctx(3);
  assert.match(follow, /follow-up call/i); assert.match(follow, /2026-11-30/); assert.match(follow, /Frisco/); assert.match(follow, /call button opens a contact page/);
  assert.doesNotMatch(first, /follow-up call/i); assert.match(first, /first call/i); assert.match(first, /nothing has been sent/);
  assert.match(replied, /THEY REPLIED/); assert.match(replied, /what does it cost/);
  assert.match(ctx(4), /not known/); // no owner name: never invent one
  assert.match(follow, /Use only these facts/);
  for (const c of [follow, first, replied, ctx(5)]) { assert.ok(!c.includes('555') && !/\(\d{3}\)/.test(c)); assert.doesNotMatch(c, /Lone Star|Zenith|Apex/); }
  assert.doesNotMatch(follow, /previews\.example\.com/, 'the preview address is not in the prompt to be read aloud');
  assert.match(cl.cardText(rows[2]), /^Ready: Kimball Services, Ron, Roofing, Frisco/);
  assert.ok(!cl.cardText(rows[2]).includes('555'));
});

test('a chosen row belongs to the next call only; the note carries the list id and row, no phone number', () => {
  const sel = cl.createSelection();
  const row = rows[2];
  sel.select(row, 1000);
  assert.strictEqual(sel.rowFor(null), row, 'chosen before the call starts');
  sel.callStarted(5000);
  assert.strictEqual(sel.rowFor(5000), row);
  assert.strictEqual(sel.rowFor(99999), null, 'a later dial is another call');
  assert.deepStrictEqual(sel.refFor(5000), { list_id: row.id, list_row: 3, list_business: 'Kimball Services' });
  assert.strictEqual(sel.refFor(99999), null);
  sel.select(rows[0], 6000); assert.strictEqual(sel.current().row, rows[0]);
  assert.strictEqual(sel.undo(), row, 'undo goes back to the one before');
  sel.clear(7000); assert.strictEqual(sel.current(), null);
  assert.strictEqual(sel.rowFor(null), null);

  const { buildExport } = require('../src/drive-sync');
  const note = { business: 'something the model heard', contact: 'Ron', reached: 'owner', outcome: 'callback', interest: 'warm', dnc: false, nextStep: { what: 'call back', when: 'Thursday' }, summary: ['Asked the price.'], pains: [], objections: [], worked: [], lost: [], followupText: '' };
  const out = buildExport(note, { startTs: Date.parse('2026-12-02T16:00:00Z'), endTs: Date.parse('2026-12-02T16:03:00Z'), list: sel.refFor(5000) || cl.listRef(row) }, { callerId: 'alex', version: '9.9.9' });
  assert.strictEqual(out.record.list_id, row.id); assert.strictEqual(out.record.list_row, 3);
  const json = JSON.stringify(out.record);
  assert.ok(!json.includes('555') && !/\(\d{3}\)/.test(json) && !json.includes('previews.example'));
});

const FX = require('./helpers/fixture');
const fxCfg = require('../src/profile-pack').validate(JSON.parse(require('fs').readFileSync(FX.FILE, 'utf8'))).pack.callList;
const mk = (trade, business = 'Acme', cfg = fxCfg, kind = 'texted') => cl.rowContext({ id: 'a', priority: 1, business, owner: 'Sam', trade, city: 'Plano', rating: '', problem: '', review: '', video: '', page: '', status: kind, kind, textedOn: '2026-12-01', reply: '' }, cfg);

test('without a profile pack the row context is generic: facts from the row only, no per-trade rules', () => {
  const c = mk('Roofing', 'Acme', {});
  assert.match(c, /follow-up call/); assert.match(c, /Trade and city: Roofing, Plano/); assert.match(c, /Use only these facts/);
  assert.doesNotMatch(c, /Typical|not a (trade|business) we call|small orders|licensed/i);
  assert.match(mk('Roofing', 'Acme', {}, 'new'), /nothing has been sent/);
});

test('a profile pack adds per-trade rules: a job word, a warning for small trades, and businesses never pitched; its wording replaces the default', () => {
  assert.match(mk('Gadget repair'), /Typical order here: one gadget order\./);
  assert.match(mk('Gadget repair'), /never state a number for them/);
  assert.match(mk('Handyman', 'Bob Handyman'), /small orders: do not push/);
  assert.doesNotMatch(mk('Gadget repair', 'Acme'), /\$\d/);
  for (const [trade, business] of [['Restaurant', 'Joes Cafe'], ['Barber', 'Fade Barber Shop'], ['Dentist', 'Smile Dental']]) {
    const c = mk(trade, business);
    assert.match(c, /not a business we call/, trade); assert.doesNotMatch(c, /Typical order/, trade);
  }
  assert.match(mk('Gadget repair'), /a sample was already sent on 2026-12-01/); // the pack's own wording
  assert.match(mk('Gadget repair', 'Acme', fxCfg, 'new'), /no sample has been sent yet/);
  assert.doesNotMatch(mk('Gadget repair'), /not a business we call/);
});

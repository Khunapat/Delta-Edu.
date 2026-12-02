// A confirm card never shows a day, a time or a person the sender did not type.
//   - Words the AI says it copied (date_text, end_date_text, time_text, due_text, a postpone's
//     date_text, people names) count only when they are in the message (saidIn); else the bot asks.
//   - A day that has just passed this year is asked, never moved to next year.
// Clock: Wed 2 Dec 2026, 09:00 Bangkok.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat, postbacks } from './helpers.js';
import { saidIn, dayQuestion, parseThaiDate, parseDateInMessage, parseDateRange } from '../src/dates.js';

const NOW = new Date('2026-12-02T02:00:00Z');
const T = '2026-12-02';
const item = (o) => ({ kind: 'none', title: '', people: [], date_text: '', date: '', end_date_text: '', end_date: '', time_text: '', time: '', end_time: '', brand: '', state: '', detail: '', ...o });
const upd = (o) => ({ intent: 'update_task', update: { task_id: '', candidates: [], action: 'none', date_text: '', date: '', reason: '', people: [], ...o } });
const task = (o) => ({ title: 'Flyer', owners: [], due_text: '', due_date: '', stream: '', priority: 'med', ...o });
const kv = async (w, pre) => (await w.db.all('Kv')).filter((r) => r.key.startsWith(pre)).map((r) => JSON.parse(r.value));
const lastItem = async (w) => (await kv(w, 'item:')).sort((a, b) => a.created - b.created).at(-1);
const lastDraft = async (w) => (await kv(w, 'draft:')).sort((a, b) => a.created - b.created).at(-1);

// ---------------------------------------------------------------- the helpers
test('saidIn: copied words count only when the message has them; the message decides what is around them', () => {
  const yes = [
    ['Friday', 'meeting on friday at 9 pm', 'Friday'], ['9 pm', 'FRIDAY,  9PM', '9 pm'], ['9PM', 'friday 9 pm', '9PM'],
    ['วันศุกร์', 'ประชุมวันศุกร์ 3 ทุ่ม', 'วันศุกร์'], ['3 ทุ่ม', 'ประชุมวันศุกร์ ๓ทุ่ม', '3 ทุ่ม'], ['10 ธ.ค.', 'วันที่ ๑๐ ธค นะ', '10 ธ.ค.'],
    ['next week', 'sometime Next  Week', 'next week'], ['Kiak', '@Kiak does the slides', 'Kiak'], ['Kiakky', "P'Kiakky and me", 'Kiakky'],
    ['at 9', 'tomorrow at 9', 'at 9'], ['20/11', 'due 20/11', '20/11'],
    // A shortened copy can't change the day: what the message has around the words comes along.
    ['friday', 'move it to next friday', 'next friday'], ['5 Jan', 'on 5 Jan 2028 please', '5 Jan 2028'], ['ศุกร์', 'เลื่อนไปศุกร์หน้า', 'ศุกร์หน้า'], ['20/11', 'due 20/11/2027', '20/11/2027'],
    ['10 Dec', 'on 10 Dec 0900', '10 Dec'], // a clock time after the day is not a year
  ];
  for (const [words, message, want] of yes) assert.equal(saidIn(words, message), want, `${words} in "${message}"`);
  const no = [
    ['Friday', 'plan a meeting next week at 9'], ['9 pm', 'next week at 9'], ['9 pm', 'at 19 pm'], ['fri', 'ask my friend'], ['tomorrow', 'flyer for Kiak'],
    ['nine pm', 'at 9'], ['Best', 'the best flyer ever'.replace('best', 'bestest')], ['Sunday', 'from Friday'], ['', 'anything'], ['Friday', ''], ['วันเสาร์', 'ประชุมวันศุกร์'],
  ];
  for (const [words, message] of no) assert.equal(saidIn(words, message), '', `${words} not in "${message}"`);
});

test('a day that has just passed this year is a question, not next year; a written year and a far day are taken', () => {
  const p = parseThaiDate('on 1 Dec', T);
  assert.deepEqual(p, { ambiguous: true, passed: '2026-12-01', word: '1 dec', options: [{ date: '2027-12-01', label: 'Yes, 1 Dec 2027' }] });
  assert.equal(dayQuestion(p), '1 Dec has passed. Do you mean 1 Dec 2027?');
  assert.ok(p.options[0].label.length <= 20, 'fits a LINE button');
  assert.equal(parseThaiDate('1/12', T).passed, '2026-12-01');
  assert.equal(parseThaiDate('nov 20', T).passed, '2026-11-20');
  assert.equal(parseThaiDate('20 พ.ย.', T).passed, '2026-11-20');
  assert.equal(parseThaiDate('1 Dec 2027', T).date, '2027-12-01', 'the year was written');
  assert.equal(parseThaiDate('1/12/2027', T).date, '2027-12-01');
  assert.equal(parseThaiDate('10 Jan', T).date, '2027-01-10', 'January typed in December is the coming January');
  assert.equal(parseThaiDate('3/1', T).date, '2027-01-03');
  assert.equal(parseThaiDate('2 Dec', T).date, '2026-12-02', 'today is not passed');
  assert.equal(parseDateInMessage('open house on 1 Dec', T).passed, '2026-12-01');
  assert.equal(parseDateRange('from 28 Nov to 3 Dec', T), null, 'a range that starts on a passed day is not taken as next year');
  assert.deepEqual(parseDateRange('28 Dec to 2 Jan', T), { date: '2026-12-28', end: '2027-01-02' }, 'a new-year range still works');
  assert.equal(dayQuestion({ word: 'next week', options: [] }), 'Which day is "next week"?');
});

// ---------------------------------------------------------------- items
test('item: a day and time the AI made up ("Friday", "9 pm" for "next week at 9") are dropped and asked', async () => {
  for (const where of ['direct', 'group']) {
    const w = await makeWorld({ now: NOW });
    w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Meeting', people: ['@me', 'Kiak'], date_text: 'Friday', date: '2026-12-04', time_text: '9 pm', time: '21:00' }) });
    const text = 'plan a meeting with Kiak next week at 9';
    const r = where === 'group' ? await w.say('Jai', text) : await w.dm('Jai', text);
    const d = await lastItem(w);
    assert.deepEqual([d.date, d.time], ['', ''], `${where}: nothing guessed`);
    assert.doesNotMatch(flat(r), /Fri 4 Dec|21:00/);
    assert.match(flat(r), /Missing info/);
    assert.match(r.at(-1).text, /^Which day is "next week"\?/, 'the words that ARE in the message are asked about');
    // After the day: "at 9" is asked am or pm (never taken from the AI).
    const pick = postbacks(r).find((x) => x.startsWith('a=ids'));
    const next = await w.tap('Jai', pick, undefined, where);
    assert.match(next.at(-1).text, /"at 9": 9 am or 9 pm\?/);
    assert.equal((await lastItem(w)).time, '');
  }
});

test('item: the AI\'s own date, last day, time in words and people count only with words that were typed', async () => {
  const w = await makeWorld({ now: NOW });
  // A date for words nobody typed.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Sync', people: ['@me'], date_text: 'the second Tuesday', date: '2026-12-08' }) });
  await w.dm('Jai', 'plan a sync for me soon');
  assert.equal((await lastItem(w)).date, '');
  // An invented last day and an invented clock time in words.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Camp', people: ['@me'], date_text: 'Friday', end_date_text: 'Sunday', end_date: '2026-12-06', time_text: 'nine pm', time: '21:00' }) });
  let r = await w.dm('Jai', 'camp for me on Friday at 9');
  let d = await lastItem(w);
  assert.deepEqual([d.date, d.end, d.time], ['2026-12-04', '', ''], 'the day was typed; the last day and "nine pm" were not');
  assert.doesNotMatch(JSON.stringify(r[0]), /Sun 6 Dec|21:00/, 'not on the card');
  assert.match(r.at(-1).text, /"at 9": 9 am or 9 pm\?/);
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Camp', people: ['@me'], date_text: 'Friday', time_text: '9 tonight' }) });
  await w.dm('Jai', 'camp for me on Friday at 9');
  assert.equal((await lastItem(w)).time, '', '"9 tonight" was not typed');
  // Invented people: only the names in the message are kept.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Planning', people: ['@me', 'Best', 'Kiak'], date_text: 'Friday', time_text: '9 pm' }) });
  r = await w.dm('Jai', 'plan a meeting for me on Friday at 9 pm');
  assert.deepEqual((await lastItem(w)).people, ['Jai']);
  assert.doesNotMatch(flat(r), /Best|Kiak/);
  // A class tutor nobody named: asked.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'class', title: 'Thermo I', people: ['Kiak'], date_text: 'Friday', time_text: '7 pm', brand: 'Uni' }) });
  r = await w.dm('Jai', 'add a Thermo I class on Friday 7 pm');
  assert.deepEqual((await lastItem(w)).people, []);
  assert.match(r.at(-1).text, /Who teaches "Thermo I"\?/);
  // Typed as an alias, answered as the nickname: counts. The sender's own name is the same as "@me":
  // since round 3 it counts only when the message puts the sender in it ("me", "we", "let's" …).
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Slides', people: ['Jai', 'Kiak'], date_text: 'Friday', time_text: '9 pm' }) });
  await w.dm('Jai', 'meeting with Kiakky on Friday 9 pm');
  assert.deepEqual((await lastItem(w)).people, ['Kiak']);
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Slides', people: ['Jai', 'Kiak'], date_text: 'Friday', time_text: '9 pm' }) });
  await w.dm('Jai', 'meeting for me with Kiakky on Friday 9 pm');
  assert.deepEqual((await lastItem(w)).people, ['Jai', 'Kiak']);
  // A name that is not on the team list is said back only when it was typed.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Slides', people: ['@me', 'Somchai'], date_text: 'Friday', time_text: '9 pm' }) });
  assert.doesNotMatch(flat(await w.dm('Jai', 'slides meeting for me on Friday 9 pm')), /Somchai/);
  assert.equal(w.client.pushes.length, 0);
});

test('item: a faithful copy still works (English, Thai, other case and spacing, a shortened copy)', async () => {
  const cases = [
    ['plan a meeting for me on Friday at 9 pm', { date_text: 'Friday', time_text: '9 pm' }, ['2026-12-04', '21:00']],
    ['นัดประชุมให้ฉัน วันศุกร์ 3 ทุ่ม', { date_text: 'วันศุกร์', time_text: '3 ทุ่ม' }, ['2026-12-04', '21:00']],
    ['นัดประชุมให้ฉัน วันศุกร์ 3 ทุ่ม', { date_text: 'Friday', time_text: '9 pm' }, ['2026-12-04', '21:00']], // translated by the AI: dropped, our parser reads the Thai
    ['meeting for me FRIDAY,  9PM', { date_text: 'friday', time_text: '9 pm' }, ['2026-12-04', '21:00']],
    ['meeting for me next friday 7 pm', { date_text: 'friday', time_text: '7 pm' }, ['2026-12-11', '19:00']], // "next" comes along
    ['meeting for me on 5 Jan 2028 at 7 pm', { date_text: '5 Jan', time_text: '7 pm' }, ['2028-01-05', '19:00']], // so does the year
    ['meeting for me on 10 Jan at 7 pm', { date_text: '10 Jan', time_text: '7 pm' }, ['2027-01-10', '19:00']], // the coming January: no question
  ];
  for (const [text, words, want] of cases) {
    const w = await makeWorld({ now: NOW });
    w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Meeting', people: ['@me'], ...words }) });
    const r = await w.dm('Jai', text);
    const d = await lastItem(w);
    assert.deepEqual([d.date, d.time], want, text);
    assert.match(flat(r), /Ready ✓/, text);
    assert.equal(r.length, 1, `nothing to ask: ${text}`);
  }
});

test('item: "on 1 Dec" typed on 2 Dec is asked ("has passed. Do you mean 1 Dec 2027?"); Yes sets it; a written year is taken', async () => {
  const w = await makeWorld({ now: NOW });
  for (const copied of ['1 Dec', '']) { // whether or not the AI copied the words
    w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Review', people: ['@me'], date_text: copied, date: '2027-12-01', time_text: '9 pm' }) });
    const r = await w.dm('Jai', 'review meeting for me on 1 Dec at 9 pm');
    const d = await lastItem(w);
    assert.equal(d.date, '', 'not moved to next year');
    assert.doesNotMatch(flat(r), /1 Dec 2027 ·|Ready ✓/);
    assert.equal(r.at(-1).text, '1 Dec has passed. Do you mean 1 Dec 2027?');
    assert.deepEqual(r.at(-1).quickReply.items.map((i) => i.action.label), ['Yes, 1 Dec 2027', 'Pick a date']);
    const yes = postbacks(r).find((x) => x.startsWith('a=ids'));
    const card = await w.tap('Jai', yes);
    assert.equal((await lastItem(w)).date, '2027-12-01');
    assert.match(card[0].altText, /Wed 1 Dec 2027 · 21:00$/, 'the card prints the year');
  }
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Review', people: ['@me'], date_text: '1 Dec 2027', time_text: '9 pm' }) });
  const r = await w.dm('Jai', 'review meeting for me on 1 Dec 2027 at 9 pm');
  assert.equal((await lastItem(w)).date, '2027-12-01');
  assert.equal(r.length, 1, 'no question when the year was written');
  // "1/12" and a milestone behave the same.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'milestone', title: 'Open house', date_text: '1/12' }) });
  assert.match(flat(await w.dm('Jai', 'milestone: open house on 1/12')), /1 Dec has passed\. Do you mean 1 Dec 2027\?/);
  assert.equal((await lastItem(w)).date, '');
  assert.equal(w.provider.calls.length, 4, 'no AI for the buttons');
});

test('item: "from 28 Nov to 3 Dec" typed on 2 Dec asks about the first day and keeps the last day for the answer', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Camp', people: ['@me'], date_text: '28 Nov', end_date_text: '3 Dec', time_text: '9 am' }) });
  const r = await w.dm('Jai', 'camp for me from 28 Nov to 3 Dec at 9 am');
  let d = await lastItem(w);
  assert.deepEqual([d.date, d.end], ['', ''], 'not 28 Nov 2027 to 3 Dec 2027 by itself');
  assert.equal(r.at(-1).text, '28 Nov has passed. Do you mean 28 Nov 2027?');
  await w.tap('Jai', postbacks(r).find((x) => x.startsWith('a=ids')));
  d = await lastItem(w);
  assert.deepEqual([d.date, d.end], ['2027-11-28', '2027-12-03'], 'the last day follows the day that was picked');
  // A last day before the first is never dropped silently (round 3: it is asked, see round3b.test.js).
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Retreat', people: ['@me'], date_text: '11 Dec', end_date_text: '10 Dec', time_text: '9 pm' }) });
  assert.match(flat(await w.dm('Jai', 'retreat for me from 11 Dec to 10 Dec at 9 pm')), /The end is before the start\. Which is right\?/);
});

// ---------------------------------------------------------------- task drafts
test('task draft: a made-up due day or owner is dropped and asked; a faithful one is used', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next({ intent: 'create_tasks', tasks: [task({ owners: ['Kiak'], due_text: 'Friday', due_date: '2026-12-04' })] });
  let r = await w.dm('Jai', 'new task: flyer for Kiak next week');
  assert.equal((await lastDraft(w)).tasks[0].due, '');
  assert.doesNotMatch(flat(r), /Fri 4 Dec|Ready ✓/);
  assert.match(r.at(-1).text, /^Which day is "next week"\?/);
  // No day typed at all, the AI says "tomorrow" / gives its own date.
  for (const t of [task({ owners: ['Kiak'], due_text: 'tomorrow', due_date: '2026-12-03' }), task({ owners: ['Kiak'], due_text: 'before the launch', due_date: '2026-12-10' })]) {
    w.provider.next({ intent: 'create_tasks', tasks: [t] });
    r = await w.dm('Jai', 'new task: flyer for Kiak');
    assert.equal((await lastDraft(w)).tasks[0].due, '');
    assert.match(r.at(-1).text, /^When is "Flyer" due\?/);
  }
  // An owner nobody typed.
  w.provider.next({ intent: 'create_tasks', tasks: [task({ owners: ['Best'], due_text: 'Friday' })] });
  r = await w.dm('Jai', 'new task: flyer by Friday');
  assert.deepEqual((await lastDraft(w)).tasks[0].owners, []);
  assert.match(r.at(-1).text, /^Who does "Flyer"\?/);
  // Faithful: day, alias, "me" answered as the sender's nickname, a tag in the group.
  w.provider.next({ intent: 'create_tasks', tasks: [task({ owners: ['Kiak', 'Jai'], due_text: 'Friday', due_date: '2026-12-09' })] });
  r = await w.dm('Jai', 'new task: flyer for Kiakky and me by Friday');
  let t = (await lastDraft(w)).tasks[0];
  assert.deepEqual([t.owners, t.due], [['Kiak', 'Jai'], '2026-12-04'], 'our parser reads the typed day; the AI\'s own date is not used');
  assert.match(flat(r), /Ready ✓/);
  w.provider.next({ intent: 'create_tasks', tasks: [task({ owners: ['Kiak'], due_text: 'friday' })] });
  await w.say('Jai', '@x make the flyer by next friday', true, [{ index: 7, length: 2, userId: 'Ukiak', type: 'user' }]);
  t = (await lastDraft(w)).tasks[0];
  assert.deepEqual([t.owners, t.due], [['Kiak'], '2026-12-11'], 'the tagged teammate, and "next friday" not "friday"');
  assert.equal(w.client.pushes.length, 0);
});

test('task draft: "by 1 Dec" typed on 2 Dec is asked, never due in 364 days; Yes sets it', async () => {
  const w = await makeWorld({ now: NOW });
  for (const copied of ['1 Dec', '']) {
    w.provider.next({ intent: 'create_tasks', tasks: [task({ owners: ['Kiak'], due_text: copied, due_date: '2027-12-01' })] });
    const r = await w.dm('Jai', 'new task: flyer for Kiak by 1 Dec');
    assert.equal((await lastDraft(w)).tasks[0].due, '');
    assert.doesNotMatch(flat(r), /in 364 days|Ready ✓/);
    assert.equal(r.at(-1).text, '1 Dec has passed. Do you mean 1 Dec 2027?');
    await w.tap('Jai', postbacks(r).find((x) => x.startsWith('a=dsd')));
    assert.equal((await lastDraft(w)).tasks[0].due, '2027-12-01');
  }
  w.provider.next({ intent: 'create_tasks', tasks: [task({ owners: ['Kiak'], due_text: '1 Dec 2027' })] });
  const r = await w.dm('Jai', 'new task: flyer for Kiak by 1 Dec 2027');
  assert.equal((await lastDraft(w)).tasks[0].due, '2027-12-01');
  assert.match(flat(r), /Ready ✓/);
});

// ---------------------------------------------------------------- postpone
test('postpone: an invented day never moves a task; the typed day does; a passed day is asked (also without the AI)', async () => {
  const w = await makeWorld({ now: NOW });
  const [mine] = await w.team.createTasks([{ title: 'Budget sheet', owners: ['Jai'], due: '2026-12-05' }], 'Jai');
  const [other] = await w.team.createTasks([{ title: 'Thermo I syllabus', owners: ['Best'], due: '2026-12-06' }], 'Jai');
  const due = async (t) => (await w.team.task(t.id)).due;

  // Own task, no day typed: the AI's "next friday" (and its own date) is not applied.
  w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text: 'next friday', date: '2026-12-11' }));
  let r = await w.dm('Jai', 'can you move the budget sheet a bit');
  assert.equal(await due(mine), '2026-12-05', 'unchanged');
  assert.match(r.at(-1).text, /Move "Budget sheet" to which day\?/);
  // "to next week" typed, the AI says "friday": the typed words are asked about.
  w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text: 'friday', date: '2026-12-04' }));
  r = await w.dm('Jai', 'can you shift the budget sheet into next week');
  assert.equal(await due(mine), '2026-12-05');
  assert.match(r.at(-1).text, /Which day is "next week"\?/);
  // Words nobody typed plus the AI's own date: nothing.
  w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text: 'the 20th maybe', date: '2026-12-20' }));
  await w.dm('Jai', 'the budget sheet needs more time, can you shift it');
  assert.equal(await due(mine), '2026-12-05');
  // Someone else's task: the card to confirm does not show a guessed day.
  w.provider.next(upd({ task_id: other.id, action: 'postpone', date_text: 'friday', date: '2026-12-04' }));
  r = await w.dm('Jai', "can you move Best's syllabus a bit");
  assert.match(r[0].altText, /Move "Thermo I syllabus" \(Best\) to another day\?/);
  assert.doesNotMatch(flat(r), /Fri 4 Dec/);
  // Giving a task to someone nobody named: asked.
  w.provider.next(upd({ task_id: mine.id, action: 'assign', people: ['Best'] }));
  r = await w.dm('Jai', 'can someone else take the budget sheet');
  assert.match(r.at(-1).text, /Who should take "Budget sheet"\?/);
  assert.equal((await w.team.task(mine.id)).owner, 'Jai');

  // Faithful: it moves ("next" comes along with a shortened copy).
  w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text: 'friday', date: '2026-12-04' }));
  await w.dm('Jai', 'could you please shift the budget sheet over to next friday');
  assert.equal(await due(mine), '2026-12-11');

  // A passed day: asked; without the AI too ("push … to 1 dec" is the no-AI shortcut).
  const calls = w.provider.calls.length;
  r = await w.dm('Jai', 'push budget sheet to 1 dec');
  assert.equal(w.provider.calls.length, calls, 'no AI call');
  assert.equal(await due(mine), '2026-12-11', 'not moved to 1 Dec 2027');
  assert.equal(r.at(-1).text, '1 Dec has passed. Do you mean 1 Dec 2027?');
  await w.tap('Jai', postbacks(r).find((x) => x.startsWith('a=tps')));
  assert.equal(await due(mine), '2027-12-01', 'only after the Yes');
  w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text: '1 Dec', date: '2027-12-01' }));
  r = await w.dm('Jai', 'could you please shift the budget sheet over to 1 Dec');
  assert.equal(r.at(-1).text, '1 Dec has passed. Do you mean 1 Dec 2027?');
  assert.equal(w.client.pushes.length, 0);
});

// ---------------------------------------------------------------- typed meeting notes
test('typed meeting notes: due words and the meeting day count only when the notes have them; a passed day is the day it was held', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next({
    is_meeting: true, title: 'Launch sync', date_text: '20 Nov', attendees: ['Jai'], summary: 'Synced.', decisions: [],
    action_items: [
      { title: 'Flyer', owners: ['Kiak'], due_text: 'Friday', due_date: '2026-12-04' },       // typed
      { title: 'Price list', owners: ['Best'], due_text: 'Monday', due_date: '2026-12-07' },   // not typed
      { title: 'Room', owners: ['Kiak'], due_text: '1 Dec', due_date: '2027-12-01' },          // typed, passed
      { title: 'Poster', owners: ['Jai'], due_text: '', due_date: '' },                         // "Jai" not typed, but the sender
    ],
    open_questions: [],
  });
  const r = await w.dm('Jai', 'meeting notes: we met on 20 Nov. Kiak does the flyer by Friday, Best the price list, Kiak books the room by 1 Dec, I make the poster.');
  const [m] = await kv(w, 'meeting:');
  assert.equal(m.date, '2026-11-20', 'filed under the day it was held, not today');
  assert.deepEqual(m.actions.map((a) => a.due), ['2026-12-04', '', '', '']);
  const d = await lastDraft(w);
  assert.deepEqual(d.tasks.map((t) => [t.title, t.owners.join(), t.due]), [['Flyer', 'Kiak', '2026-12-04'], ['Price list', 'Best', ''], ['Room', 'Kiak', ''], ['Poster', 'Jai', '']]);
  assert.match(r.at(-1).text, /1 Dec has passed\. Do you mean 1 Dec 2027\?/);
  // An invented meeting day: no day (round 3: not today either); the card asks "When was this meeting?".
  w.provider.next({ is_meeting: true, title: 'Quick sync', date_text: 'yesterday', attendees: [], summary: 'Synced.', decisions: ['Keep the price'], action_items: [], open_questions: [] });
  assert.match(flat(await w.dm('Jai', 'meeting notes: we agreed to keep the price as it is for now.')), /When was this meeting\?/);
  assert.equal((await kv(w, 'meeting:')).find((x) => x.title === 'Quick sync').date, '');
});

// Second review round: the never-guess guards that were still open, the decision lines on the group
// meeting card, and "@Delta, team". Every case here is a message a person could really type, with an
// AI answer that is wrong in the way the reviewers found. Clock: Wed 2 Dec 2026, 09:00 Bangkok.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat, postbacks } from './helpers.js';
import { saidIn, pinsDay, parseThaiDate, parseDateInMessage, parseDayAfterTo, parseTimes, parseTimesInMessage } from '../src/dates.js';
import { stripMentions } from '../src/bot.js';

const NOW = new Date('2026-12-02T02:00:00Z');
const T = '2026-12-02';
const item = (o) => ({ kind: 'none', title: '', people: [], date_text: '', date: '', end_date_text: '', end_date: '', time_text: '', time: '', end_time: '', brand: '', state: '', detail: '', ...o });
const upd = (o) => ({ intent: 'update_task', update: { task_id: '', candidates: [], action: 'none', date_text: '', date: '', reason: '', people: [], ...o } });
const task = (o) => ({ title: 'Flyer', owners: [], due_text: '', due_date: '', stream: '', priority: 'med', ...o });
const meeting = (o) => item({ kind: 'meeting', title: 'Sync', people: ['@me'], ...o });
const kv = async (w, pre) => (await w.db.all('Kv')).filter((r) => r.key.startsWith(pre)).map((r) => JSON.parse(r.value));
const lastItem = async (w) => (await kv(w, 'item:')).sort((a, b) => a.created - b.created).at(-1);
const lastDraft = async (w) => (await kv(w, 'draft:')).sort((a, b) => a.created - b.created).at(-1);
const labels = (m) => (m.quickReply?.items || []).map((i) => i.action.label);

async function budgetWorld() {
  const w = await makeWorld({ now: NOW });
  const [mine] = await w.team.createTasks([{ title: 'Budget sheet', owners: ['Jai'], due: '2026-12-05' }], 'Jai');
  const [other] = await w.team.createTasks([{ title: 'Thermo I syllabus', owners: ['Best'], due: '2026-12-06' }], 'Jai');
  const due = async (t) => (await w.team.task(t.id)).due;
  return { w, mine, other, due };
}

// ---------------------------------------------------------------- 6. postpone: a day in the reason is not the new day
test('postpone: a day that stands in the reason never moves the task; the bot asks (1:1 and group)', async () => {
  const messages = [
    'the client call on 10 Dec was cancelled, so please postpone my budget sheet',
    'Tomorrow I am away so can you postpone the budget sheet for me',
    'Best said on Monday that numbers are late, please delay my budget sheet a little',
    'postpone the budget sheet, I only get the numbers by Friday',
    'เลื่อน budget sheet หน่อย ลูกค้าจะส่งข้อมูลวันศุกร์',
    'please postpone my budget sheet, I am away Monday to Friday',
  ];
  for (const where of ['direct', 'group']) {
    const { w, mine, due } = await budgetWorld();
    for (const text of messages) {
      const before = w.provider.calls.length;
      w.provider.next(upd({ task_id: mine.id, action: 'postpone' })); // the AI is right: no new day was typed
      const r = where === 'group' ? await w.say('Jai', text) : await w.dm('Jai', text);
      assert.equal(w.provider.calls.length - before, 1, `one AI call: ${text}`);
      assert.equal(await due(mine), '2026-12-05', `${where}: not moved by "${text}"`);
      assert.match(r.at(-1).text, /Move "Budget sheet" to which day\?/, text);
      assert.doesNotMatch(flat(r), /Moved/);
    }
    assert.equal(w.client.pushes.length, 0);
    // "away Monday to Friday" has the shape of "move it to Friday": the day is offered as a button, and only a tap moves the task.
    assert.deepEqual(labels(w.client.lastReply().at(-1)), ['Fri 4 Dec', 'Pick a date']);
  }
});

test('postpone: "move it to friday" with no copied words is offered as a button, never applied; the tap moves it', async () => {
  const { w, mine, other, due } = await budgetWorld();
  assert.deepEqual(parseDayAfterTo('move it to friday please', T), { date: '2026-12-04', word: 'friday' });
  assert.equal(parseDayAfterTo('shift it into next week', T).ambiguous, true);
  assert.equal(parseDayAfterTo('I need to talk to Best on Monday', T), null, 'the day must come right after "to"');
  assert.equal(parseDayAfterTo('postpone my budget sheet', T), null);

  w.provider.next(upd({ task_id: mine.id, action: 'postpone' }));
  let r = await w.say('Jai', 'move the budget sheet to friday please');
  assert.equal(await due(mine), '2026-12-05', 'nothing moved yet');
  assert.match(r.at(-1).text, /Move "Budget sheet" to which day\?/);
  assert.deepEqual(labels(r.at(-1)), ['Fri 4 Dec', 'Pick a date']);
  await w.tap('Jai', postbacks(r).find((d) => d.startsWith('a=tps')), undefined, 'group');
  assert.equal(await due(mine), '2026-12-04', 'the tap is the yes');
  // "into next week": which day is asked, with our own two options.
  w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text: 'friday', date: '2026-12-04' }));
  r = await w.dm('Jai', 'can you shift the budget sheet into next week');
  assert.match(r.at(-1).text, /Which day is "next week"\?/);
  assert.equal(await due(mine), '2026-12-04');
  // Someone else's task: the confirm card never shows the offered day.
  w.provider.next(upd({ task_id: other.id, action: 'postpone' }));
  r = await w.dm('Jai', "the call on 10 Dec is off, postpone Best's syllabus");
  assert.match(r[0].altText, /Move "Thermo I syllabus" \(Best\) to another day\?/);
  assert.doesNotMatch(flat(r), /10 Dec/);
  assert.equal(await due(other), '2026-12-06');
});

// ---------------------------------------------------------------- 7. vague words: the AI's own date is a guess
test('pinsDay: only words with one day number pin a day, and only the day the AI gave', () => {
  assert.equal(pinsDay('the 20th', '2026-12-20', T), true);
  assert.equal(pinsDay('20th of next month', '2027-01-20', T), true);
  assert.equal(pinsDay('วันที่ 20', '2026-12-20', T), true);
  for (const [words, date] of [['next month', '2027-01-04'], ['soon', '2026-12-09'], ['asap', '2026-12-02'], ['more time', '2026-12-12'], ['a bit later', '2026-12-08'],
    ['mid December', '2026-12-15'], ['after the exam', '2026-12-20'], ['10', '2026-12-20'], ['Dec', '2026-12-20'], ['in 2 months', '2027-02-02'], ['the 20th', '2026-12-21'],
    ['the 20th', '2026-11-20'], ['the 20th', '2027-06-20'], ['the 20th', ''], ['', '2026-12-20'], ['2 pm', '2026-12-02']]) {
    assert.equal(pinsDay(words, date, T), false, `${words} / ${date}`);
  }
});

test('vague date words ("next month", "more time", "a bit later"): an own task is never moved, a confirm card shows no day', async () => {
  const { w, mine, other, due } = await budgetWorld();
  for (const [text, date_text, date] of [
    ['the budget sheet has to slip to next month, can you shift it', 'next month', '2027-01-04'],
    ['the budget sheet needs more time, can you shift it', 'more time', '2026-12-12'],
    ['can you move the budget sheet a bit later', 'a bit later', '2026-12-08'],
  ]) {
    for (const where of ['direct', 'group']) {
      w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text, date }));
      const r = where === 'group' ? await w.say('Jai', text) : await w.dm('Jai', text);
      assert.equal(await due(mine), '2026-12-05', `${where}: not moved by "${date_text}"`);
      assert.match(r.at(-1).text, /Move "Budget sheet" to which day\?/);
      assert.ok(r.at(-1).quickReply, 'with the date picker');
    }
  }
  w.provider.next(upd({ task_id: other.id, action: 'postpone', date_text: 'next month', date: '2027-01-04' }));
  const card = await w.dm('Jai', "move Best's syllabus to next month");
  assert.match(card[0].altText, /Move "Thermo I syllabus" \(Best\) to another day\?/);
  assert.doesNotMatch(flat(card), /4 Jan/);
  await w.tap('Jai', postbacks(card).find((d) => d.startsWith('a=uy')));
  assert.equal(await due(other), '2026-12-06', 'Yes asks for the day; nothing is moved on the AI\'s date');
  assert.match(w.client.lastReply().at(-1).text, /Move "Thermo I syllabus" to which day\?/);
  // Words that pin one day are still taken: "the 20th".
  w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text: 'the 20th', date: '2026-12-20' }));
  await w.say('Jai', 'can you move the budget sheet to the 20th');
  assert.equal(await due(mine), '2026-12-20');
  // … but not when the AI's date is another day.
  w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text: 'the 22nd', date: '2026-12-23' }));
  await w.say('Jai', 'can you move the budget sheet to the 22nd');
  assert.equal(await due(mine), '2026-12-20');
  assert.equal(w.client.pushes.length, 0);
});

test('vague date words on a task draft and a meeting: no guessed day on the card; the day is asked', async () => {
  const w = await makeWorld({ now: NOW });
  for (const [words, date] of [['asap', '2026-12-02'], ['soon', '2026-12-09'], ['next month', '2027-01-04']]) {
    w.provider.next({ intent: 'create_tasks', tasks: [task({ owners: ['Kiak'], due_text: words, due_date: date })] });
    const r = await w.dm('Jai', `new task: flyer for Kiak ${words}`);
    assert.equal((await lastDraft(w)).tasks[0].due, '', `no due date from "${words}"`);
    assert.match(r.at(-1).text, /When is "Flyer" due\?/);
  }
  for (const [words, date, shown] of [['next month', '2027-01-04', /4 Jan/], ['soon', '2026-12-08', /8 Dec/], ['mid December', '2026-12-15', /15 Dec/], ['after the exam', '2026-12-20', /20 Dec/]]) {
    w.provider.next({ intent: 'add_item', item: meeting({ date_text: words, date }) });
    const r = await w.dm('Jai', `plan a sync for me ${words}`);
    assert.equal((await lastItem(w)).date, '', `no day from "${words}"`);
    assert.doesNotMatch(flat(r), shown);
    assert.equal(r.at(-1).text, `Which day is "${words}"?`);
    assert.deepEqual(labels(r.at(-1)), ['Pick a date']);
  }
  // A decision needs no day: "soon" is said and left empty, and Save still works.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'decision', title: 'Thermo I price', people: ['Best'], date_text: 'soon', date: '2026-12-09', state: 'open' }) });
  const dec = await w.dm('Jai', 'add a decision: Thermo I price, Best decides soon');
  assert.equal((await lastItem(w)).date, '');
  assert.match(dec.find((m) => m.type === 'text').text, /"soon" is not a day I can read, so "Decide by" is empty/);
  assert.match((await w.tap('Jai', `a=iok&k=${(await lastItem(w)).id}`))[0].altText, /saved/i);
  // A piece of the first day's words as the "last day" plus the AI's own end date: no range.
  for (const frag of ['10', 'Dec']) {
    w.provider.next({ intent: 'add_item', item: meeting({ date_text: '10 Dec', date: '2026-12-10', end_date_text: frag, end_date: '2026-12-20' }) });
    const r = await w.dm('Jai', 'plan a sync for me on 10 Dec');
    const d = await lastItem(w);
    assert.equal(d.date, '2026-12-10');
    assert.equal(d.end, '', `no last day from "${frag}"`);
    assert.doesNotMatch(flat(r), /20 Dec/);
  }
  // Number words are read by our own parser, not taken from the AI.
  assert.equal(parseThaiDate('in two weeks', T).date, '2026-12-16');
  assert.equal(parseThaiDate('in a week', T).date, '2026-12-09');
  assert.equal(parseThaiDate('in three days', T).date, '2026-12-05');
  assert.equal(parseThaiDate('a week from today', T).date, '2026-12-09');
  assert.deepEqual(parseTimes('friday at nine pm'), ['21:00']);
  assert.deepEqual(parseTimes('nine thirty am'), ['09:30']);
  w.provider.next({ intent: 'add_item', item: meeting({ date_text: 'in two weeks', date: '2026-12-25', time_text: 'nine pm', time: '22:00' }) });
  await w.dm('Jai', 'plan a sync for me in two weeks at nine pm');
  assert.deepEqual([(await lastItem(w)).date, (await lastItem(w)).time], ['2026-12-16', '21:00'], 'ours, not the AI\'s');
});

test('typed meeting notes: "next month" / "soon" give an action no due date', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next({ is_meeting: true, title: 'Launch sync', date_text: '', attendees: [], summary: 'Launch.', decisions: [],
    action_items: [{ title: 'Flyer', owners: ['Kiak'], due_text: 'next month', due_date: '2027-01-04' }, { title: 'Price list', owners: ['Best'], due_text: 'soon', due_date: '2026-12-09' }, { title: 'Room', owners: ['Kiak'], due_text: 'the 20th', due_date: '2026-12-20' }], open_questions: [] });
  const r = await w.dm('Jai', 'meeting notes: launch sync. Kiak makes the flyer next month, Best needs the price list soon, Kiak books the room by the 20th.');
  const [m] = await kv(w, 'meeting:');
  assert.deepEqual(m.actions.map((a) => a.due), ['', '', '2026-12-20']);
  assert.deepEqual((await lastDraft(w)).tasks.map((t) => t.due), ['', '', '2026-12-20']);
  assert.doesNotMatch(flat(r), /4 Jan|9 Dec/);
});

// ---------------------------------------------------------------- 8. meeting notes: invented people
test('typed meeting notes: an attendee or owner the notes do not name is on neither card and not in the saved meeting', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next({ is_meeting: true, title: 'Launch sync', date_text: '', attendees: ['Jai', 'Best', 'Kiak'], summary: 'Quick sync about the launch.', decisions: [],
    action_items: [{ title: 'Flyer', owners: ['Best'], due_text: '', due_date: '' }, { title: 'Price list', owners: ['Kiak'], due_text: '', due_date: '' }], open_questions: [] });
  const r = await w.dm('Jai', 'meeting notes: quick sync about the launch. Someone needs to make the flyer and the price list is needed.');
  assert.match(r[0].altText, /^Meeting summary/);
  assert.doesNotMatch(flat(r.slice(0, 2)), /Best|Kiak/, 'no invented name on the meeting card or the task card');
  assert.match(flat(r[0]), /No owner yet/);
  const [m] = await kv(w, 'meeting:');
  // Round 3: the writer is an attendee only when the notes say "I / we / me" (or their name).
  assert.deepEqual(m.attendees, [], 'nobody named, not even the sender');
  assert.deepEqual(m.actions.map((a) => a.owners), [[], []]);
  const d = await lastDraft(w);
  assert.deepEqual(d.tasks.map((t) => t.owners), [[], []]);
  assert.deepEqual(d.tasks.map((t) => t.action), ['?: Flyer', '?: Price list'], 'the task is tied to the line as it is saved');
  assert.match(r.at(-1).text, /Who does "Flyer"\?/);
  // No day in the notes: one tap on Today, then Save.
  const day = await w.tap('Jai', postbacks(r).find((p) => p.startsWith('a=mdy') && p.endsWith(T)));
  await w.tap('Jai', postbacks(day).find((p) => p.startsWith('a=mok')));
  const doc = Object.entries((await w.store.snapshot()).docs).find(([p]) => p.startsWith('meetings/'))[1];
  assert.equal(doc.attendees, '');
  assert.equal(doc.actions, '?: Flyer\n?: Price list');

  // Named in the notes (nickname, alias): kept. A guest who is not on the team list is listed, not an attendee (round 3).
  w.provider.next({ is_meeting: true, title: 'Launch sync', date_text: '', attendees: ['Best', 'Kiakky', 'Pim'], summary: 's', decisions: [],
    action_items: [{ title: 'Flyer', owners: ['Kiakky'], due_text: '', due_date: '' }, { title: 'Notes', owners: ['me'], due_text: '', due_date: '' }], open_questions: [] });
  await w.dm('Jai', 'meeting notes: me, Best, Kiakky and Pim. Kiakky makes the flyer, I write up the notes.');
  const m2 = (await kv(w, 'meeting:')).sort((a, b) => a.created - b.created).at(-1);
  assert.deepEqual(m2.attendees, ['Best', 'Kiak']);
  assert.deepEqual(m2.unknown, ['Pim']);
  assert.deepEqual(m2.actions.map((a) => a.owners), [['Kiak'], ['Jai']]);

  // A voice note has no text to compare with: the names are taken as heard (the card still has to be confirmed).
  await w.dm('Jai', 'meeting');
  w.provider.next({ is_meeting: true, title: 'Voice sync', date_text: '', attendees: ['Best', 'Kiak'], summary: 's', decisions: [], action_items: [{ title: 'Flyer', owners: ['Best'], due_text: '', due_date: '' }], open_questions: [] });
  await w.bot.handle({ type: 'message', replyToken: 'r', source: { type: 'user', userId: 'Ujai' }, message: { type: 'audio', id: 'a1' } });
  const m3 = (await kv(w, 'meeting:')).sort((a, b) => a.created - b.created).at(-1);
  assert.deepEqual([m3.attendees, m3.actions[0].owners], [['Best', 'Kiak'], ['Best']]);
});

// ---------------------------------------------------------------- 9. a shortened copy can't change the day
test('saidIn: "tomorrow" from "the day after tomorrow", "Friday" from "Friday next week" keep what stands around them', async () => {
  for (const [words, message, want, date] of [
    ['tomorrow', 'meeting the day after tomorrow at 9 pm', 'day after tomorrow', '2026-12-04'],
    ['Friday', 'meeting on Friday next week at 9 pm', 'Friday next week', '2026-12-11'],
    ['Friday', 'meeting on Friday of next week', 'Friday of next week', '2026-12-11'],
    ['friday', 'next week on friday please', 'next week on friday', '2026-12-11'],
    ['Friday', 'a week from Friday', 'a week from Friday', '2026-12-11'],
    ['friday', 'on friday this week', 'friday this week', '2026-12-04'],
    ['tomorrow', 'see you tomorrow', 'tomorrow', '2026-12-03'],
  ]) {
    assert.equal(saidIn(words, message), want, `${words} in "${message}"`);
    assert.equal(parseThaiDate(saidIn(words, message), T).date, date, `${want} -> ${date}`);
    assert.equal(parseThaiDate(message, T).date, date, 'the message read by our own parser gives the same day');
  }
  // "Friday after next" is asked: people mean different Fridays by it.
  const p = parseThaiDate(saidIn('Friday', 'on Friday after next'), T);
  assert.equal(p.ambiguous, true);
  assert.deepEqual(p.options.map((o) => o.date), ['2026-12-11', '2026-12-18']);

  const { w, mine, due } = await budgetWorld();
  w.provider.next({ intent: 'add_item', item: meeting({ date_text: 'tomorrow', date: '2026-12-03', time_text: '9 pm', time: '21:00' }) });
  await w.dm('Jai', 'plan a sync for me the day after tomorrow at 9 pm');
  assert.equal((await lastItem(w)).date, '2026-12-04');
  w.provider.next({ intent: 'add_item', item: meeting({ date_text: 'Friday', date: '2026-12-04', time_text: '9 pm', time: '21:00' }) });
  await w.dm('Jai', 'plan a sync for me on Friday next week at 9 pm');
  assert.equal((await lastItem(w)).date, '2026-12-11');
  w.provider.next({ intent: 'create_tasks', tasks: [task({ owners: ['Kiak'], due_text: 'tomorrow', due_date: '2026-12-03' })] });
  await w.dm('Jai', 'new task: flyer for Kiak by the day after tomorrow');
  assert.equal((await lastDraft(w)).tasks[0].due, '2026-12-04');
  w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text: 'tomorrow', date: '2026-12-03' }));
  await w.say('Jai', 'can you shift the budget sheet to the day after tomorrow');
  assert.equal(await due(mine), '2026-12-04');
  w.provider.next(upd({ task_id: mine.id, action: 'postpone', date_text: 'Friday', date: '2026-12-04' }));
  await w.say('Jai', 'can you shift the budget sheet to Friday next week');
  assert.equal(await due(mine), '2026-12-11', 'not a week early');
});

// ---------------------------------------------------------------- 10. "whole team" is not the sender alone
test('a meeting "with the whole team" / "with everyone": never a card for the sender alone; the people are asked', async () => {
  const w = await makeWorld({ now: NOW });
  for (const [text, people] of [
    ['sync with the whole team on Friday 9 pm', ['Jai', 'Best', 'Kiak']],
    ['sync with the whole team on Friday 9 pm', ['@me', 'Best', 'Kiak']],
    ['sync with the whole team on Friday 9 pm', ['@me']],
    ['sync with the whole team on Friday 9 pm', ['@me', 'whole team']],
    ['sync with everyone on Friday 9 pm', ['@me', 'everyone']],
    ['ประชุมทั้งทีม Friday 9 pm', ['@me']],
  ]) {
    w.provider.next({ intent: 'add_item', item: meeting({ people, date_text: 'Friday', date: '2026-12-04', time_text: '9 pm', time: '21:00' }) });
    const r = await w.dm('Jai', text);
    const d = await lastItem(w);
    assert.deepEqual(d.people, [], `${text} / ${people}: nobody filled in`);
    assert.doesNotMatch(flat(r[0]), /Ready ✓/);
    assert.doesNotMatch(flat(r), /not on the team list/, '"whole team" is not reported as an unknown name');
    assert.match(r.at(-1).text, /Who is in it\? Tap the people, or "Whole team"\./);
    assert.ok(labels(r.at(-1)).includes('Whole team'));
  }
  // One tap on "Whole team" writes everyone out by name; Save stores them.
  const d = await lastItem(w);
  const card = await w.tap('Jai', `a=ipa&k=${d.id}`);
  assert.match(flat(card[0]), /Ready ✓/);
  await w.tap('Jai', `a=iok&k=${d.id}`);
  assert.equal((await w.store.snapshot()).docs[`meetings/${d.id}`].attendees, 'Jai, Best, Kiak');
  // A meeting that names people is as before (round 3: the sender only when the message says me / we / let's).
  w.provider.next({ intent: 'add_item', item: meeting({ people: ['@me', 'Kiak'], date_text: 'Friday', date: '2026-12-04', time_text: '9 pm', time: '21:00' }) });
  await w.dm('Jai', "let's sync with Kiak on Friday 9 pm");
  assert.deepEqual((await lastItem(w)).people, ['Jai', 'Kiak']);
  w.provider.next({ intent: 'add_item', item: meeting({ people: ['@me', 'Kiak'], date_text: 'Friday', date: '2026-12-04', time_text: '9 pm', time: '21:00' }) });
  await w.dm('Jai', 'sync with Kiak on Friday 9 pm');
  assert.deepEqual((await lastItem(w)).people, ['Kiak']);
});

// ---------------------------------------------------------------- 11. a blocker reason the AI made up
test('blocked: a reason the sender did not type is not saved, logged or pushed; the bot asks what is in the way', async () => {
  const { w, mine, other } = await budgetWorld();
  w.provider.next(upd({ task_id: mine.id, action: 'blocked', reason: 'waiting for Best to send the numbers' }));
  let r = await w.dm('Jai', 'hmm I am stuck with the budget sheet honestly');
  let t = await w.team.task(mine.id);
  assert.equal(t.status, 'todo', 'not blocked on a made-up reason');
  assert.equal(w.client.pushes.length, 0, 'no group push naming Best');
  assert.match(r.at(-1).text, /What's blocking "Budget sheet"\?/);
  assert.doesNotMatch(JSON.stringify(await w.db.all('Log')), /waiting for Best/);
  await w.dm('Jai', 'no numbers from the client yet');
  t = await w.team.task(mine.id);
  assert.deepEqual([t.status, t.blocker], ['blocked', 'no numbers from the client yet'], 'the typed answer is the reason');
  assert.equal(w.client.pushes.length, 1);
  await w.team.updateTask(mine.id, { status: 'todo', blocker: '' });
  w.client.pushes.length = 0;

  // No shared word at all: asked too.
  w.provider.next(upd({ task_id: mine.id, action: 'blocked', reason: 'missing pricing data' }));
  r = await w.say('Jai', 'ugh the budget sheet is going nowhere');
  assert.match(r.at(-1).text, /What's blocking "Budget sheet"\?/);
  assert.equal((await w.team.task(mine.id)).status, 'todo');
  await w.db.kvDel('await:Ujai');

  // The sender's own reason (also a fair shortening, a typed name, a Thai message): kept as before.
  for (const [text, reason] of [
    ['the budget sheet is blocked, waiting for Best to send the numbers', 'waiting for Best to send the numbers'],
    ["can't go on with the budget sheet, the client has not replied", 'client has not replied'],
    ['budget sheet ติดอยู่ รอ Best ส่งตัวเลข', 'waiting for Best to send the numbers'],
  ]) {
    w.provider.next(upd({ task_id: mine.id, action: 'blocked', reason }));
    await w.say('Jai', text);
    t = await w.team.task(mine.id);
    assert.deepEqual([t.status, t.blocker], ['blocked', reason], text);
    await w.team.updateTask(mine.id, { status: 'todo', blocker: '' });
  }
  // Someone else's task: the confirm card shows no made-up reason.
  w.provider.next(upd({ task_id: other.id, action: 'blocked', reason: 'waiting for Kiak' }));
  r = await w.dm('Jai', "mark Best's syllabus as stuck");
  assert.match(r[0].altText, /Mark "Thermo I syllabus" \(Best\) blocked\?/);
  assert.doesNotMatch(flat(r), /Kiak/);
  assert.match(flat(r), /I'll ask what is in the way next/);
});

// ---------------------------------------------------------------- 12. a clock time in the topic
test('a clock time that belongs to the topic is not the meeting\'s time: "What time?" is asked', async () => {
  for (const [text, want] of [
    ['plan a sync for me on Friday about the 7 pm class', []],
    ['plan a sync for me on Friday to talk about moving the 9 pm session', []],
    ['sync about the 19:00 class on friday', []],
    ['plan a sync for me on Friday', []],
    ['meeting with Kiak on Friday 7 pm', ['19:00']],
    ['sync tomorrow 3 pm about pricing', ['15:00']],
    ['sync at 7 pm about the class', ['19:00']],
    ['7 pm sync with Kiak tomorrow', ['19:00']],
    ['sync 9 pm tomorrow with Best', ['21:00']],
    ['sync friday 7-9 pm with Best', ['19:00', '21:00']],
    ['class 19:00-21:00 on 10 Dec', ['19:00', '21:00']],
    ['meeting from 7 pm to 9 pm about slides', ['19:00', '21:00']],
    ['ประชุมพรุ่งนี้ 3 ทุ่ม', ['21:00']],
    ['make a meeting for me, Jai and Kiak from 10 Dec to 11 Dec at 9 pm', ['21:00']],
  ]) assert.deepEqual(parseTimesInMessage(text, T), want, text);

  const w = await makeWorld({ now: NOW });
  for (const time_text of ['', '8 pm']) { // nothing copied, or words that are not in the message
    w.provider.next({ intent: 'add_item', item: meeting({ date_text: 'Friday', date: '2026-12-04', time_text, time: time_text ? '20:00' : '' }) });
    const r = await w.dm('Jai', 'plan a sync for me on Friday about the 7 pm class');
    assert.equal((await lastItem(w)).time, '', `time_text "${time_text}"`);
    assert.match(r[0].altText, /Sync · Fri 4 Dec$/);
    assert.equal(r.at(-1).text, 'What time?');
  }
  w.provider.next({ intent: 'add_item', item: meeting({ date_text: 'Friday', date: '2026-12-04' }) });
  await w.dm('Jai', 'plan a sync for me on Friday 7 pm about the class');
  assert.equal((await lastItem(w)).time, '19:00', 'right after the day: it says when');
});

// ---------------------------------------------------------------- 14. "@Delta, team" and a bare "@Delta"
test('group: "@Delta, team", "@Delta: my tasks" are commands and a bare "@Delta" gets the help card: no AI call', async () => {
  const w = await makeWorld({ now: NOW });
  assert.equal(stripMentions('@Delta, team', [], 'Delta'), 'team');
  assert.equal(stripMentions('@Delta: my tasks', [], 'Delta'), 'my tasks');
  assert.equal(stripMentions('@Delta - help', [], 'Delta'), 'help');
  assert.equal(stripMentions('@Delta', [], 'Delta'), '');
  assert.equal(stripMentions('@Delta , team', [{ index: 0, length: 6, isSelf: true }], 'Delta'), 'team', 'after a real mention too');
  for (const [text, alt] of [['@Delta, team', /Team tasks/], ['@Delta: my tasks', /No open tasks/], ['@Delta - help', /How to use Delta/], ['@Delta', /How to use Delta/], ['@Delta ', /How to use Delta/], ['@Delta,', /How to use Delta/]]) {
    const r = await w.say('Jai', text, false);
    assert.match(r[0].altText, alt, text);
  }
  // A real LINE mention with nothing after it.
  await w.bot.handle({ type: 'message', replyToken: 'r', source: { type: 'group', groupId: w.group, userId: 'Ujai' }, message: { type: 'text', text: '@Delta', mention: { mentionees: [{ index: 0, length: 6, isSelf: true, type: 'user' }] } } });
  assert.match(w.client.lastReply()[0].altText, /How to use Delta/);
  assert.equal(w.provider.calls.length, 0, 'no AI call for any of them');
  assert.equal(w.client.pushes.length, 0);
  // A bare "@Delta" does not eat the meeting-notes wait.
  await w.say('Jai', 'meeting');
  await w.say('Jai', '@Delta', false);
  assert.equal((await w.db.kvGet('await:Ujai', null))?.type, 'meeting');
  assert.equal(w.provider.calls.length, 0);
  // Real text after the name still goes to the AI, without the comma.
  await w.db.kvDel('await:Ujai');
  w.provider.next({ intent: 'other', answer: 'hi' });
  await w.say('Jai', '@Delta, how are you', false);
  assert.match(w.provider.calls[0].text, /MESSAGE:\nhow are you$/);
});

// ---------------------------------------------------------------- 15. "3 Dec 10 am" is not the year 2010
test('a number after "3 Dec" is a year only when it can\'t be a time or a count', async () => {
  for (const [text, date] of [['meeting on 3 Dec 10 am', '2026-12-03'], ['3 Dec 19.00', '2026-12-03'], ['5 Dec 20 slides', '2026-12-05'], ['5 Dec 20 copies', '2026-12-05'],
    ['3 Dec 30 min', '2026-12-03'], ['3 Dec 10:00', '2026-12-03'], ['3 Dec 1900-2100', '2026-12-03'], ['10 Dec 2026 0900', '2026-12-10'], ['5 ธ.ค. 3 ทุ่ม', '2026-12-05'],
    ['on 3 Dec 27', '2027-12-03'], ['3 Dec 27, 9 pm', '2027-12-03'], ['on 3 Dec 27 at 9 pm', '2027-12-03'], ['5 Dec 20 for Kiak', '2026-12-05'], ['20 พ.ย. 70', '2027-11-20'], ['3 Dec 2027', '2027-12-03'], ['Dec 5, 2027', '2027-12-05'], ['20 พ.ย. 2570', '2027-11-20']]) {
    assert.equal(parseThaiDate(text, T).date, date, text);
  }
  assert.equal(parseDateInMessage('sync for me on 3 Dec 10 am', T).date, '2026-12-03');
  const w = await makeWorld({ now: NOW });
  for (const date_text of ['', '3 Dec 10 am', '3 Dec']) {
    w.provider.next({ intent: 'add_item', item: meeting({ date_text, date: date_text ? '2026-12-03' : '' }) });
    const r = await w.dm('Jai', 'sync for me on 3 Dec 10 am');
    const d = await lastItem(w);
    assert.deepEqual([d.date, d.time], ['2026-12-03', '10:00'], `date_text "${date_text}"`);
    assert.doesNotMatch(flat(r), /already passed/);
  }
  w.provider.next({ intent: 'create_tasks', tasks: [task({ owners: ['Kiak'] })] });
  await w.dm('Jai', 'new task: flyer for Kiak by 5 Dec 20 copies');
  assert.equal((await lastDraft(w)).tasks[0].due, '2026-12-05');
});

// ---------------------------------------------------------------- 5. decision lines on the group meeting card
test('group meeting card: with someone in the group who may not view Decisions, the decided lines are not written out', async () => {
  const AI = { is_meeting: true, title: 'Pricing', date_text: '', attendees: [], summary: 'Talked about prices.', decisions: ['Cap groups at 12 students', 'Early-bird ends in January'], action_items: [], open_questions: [] };
  const DECIDED = /Cap groups at 12|Early-bird ends/;
  const w = await makeWorld({ now: NOW });
  await w.setRole('Kiak', 'tutor'); // Decisions: none, and Kiak is in the team group

  // Typed notes and a voice note, both in the group.
  w.provider.next(AI);
  let r = await w.say('Jai', 'meeting notes: we agreed to cap groups at 12 students and that early-bird ends in January');
  assert.match(r[0].altText, /^Meeting summary · to save: Pricing/);
  assert.doesNotMatch(flat(r), DECIDED, 'the card to save');
  assert.match(flat(r), /2 decided lines not shown here: not everyone in this group may see decisions\. Save puts them on the board; to read them first, tap Cancel and send the notes in our 1:1 chat\./);
  // No day in the notes: the day is asked first (round 3); the card it brings back still hides the lines.
  const day = await w.tap('Jai', postbacks(r).find((d) => d.startsWith('a=mdy') && d.endsWith(T)), undefined, 'group');
  assert.doesNotMatch(flat(day), DECIDED, 'the card after the day is picked');
  const saved = await w.tap('Jai', postbacks(day).find((d) => d.startsWith('a=mok')), undefined, 'group');
  assert.match(saved[0].altText, /^Meeting saved/);
  assert.doesNotMatch(flat(saved), DECIDED, 'the saved card');
  assert.match(flat(saved), /2 decided lines saved \(Decisions page on the board\)\. Not shown here/);
  // They are saved all the same, for the partners.
  const docs = (await w.store.snapshot()).docs;
  const [path, doc] = Object.entries(docs).find(([p]) => p.startsWith('meetings/'));
  assert.match(doc.decisions, DECIDED);
  assert.equal(docs[`decisions/${path.split('/')[1]}-0`].title, 'Cap groups at 12 students');
  await w.say('Jai', 'meeting');
  w.provider.next(AI);
  await w.bot.handle({ type: 'message', replyToken: 'r', source: { type: 'group', groupId: w.group, userId: 'Ujai' }, message: { type: 'audio', id: 'a1' } });
  assert.match(w.client.lastReply()[0].altText, /^Meeting summary/);
  assert.doesNotMatch(flat(w.client.lastReply()), DECIDED, 'a voice note in the group');
  // The same group already refuses "@Delta decisions".
  assert.match((await w.say('Jai', 'decisions'))[0].text, /Decisions aren't for everyone in this group/);

  // The partner's own 1:1 chat shows them, and so does a group where everyone may see Decisions.
  w.provider.next(AI);
  assert.match(flat(await w.dm('Jai', 'meeting notes: we agreed to cap groups at 12 students and that early-bird ends in January')), /Cap groups at 12 students/);
  await w.setRole('Kiak', 'partner');
  w.provider.next(AI);
  r = await w.say('Jai', 'meeting notes: we agreed to cap groups at 12 students and that early-bird ends in January');
  assert.match(flat(r), /Cap groups at 12 students/);
  assert.doesNotMatch(flat(r), /not shown here/);
});

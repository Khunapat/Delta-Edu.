// Fixes after the review of the "all-in-one helper": the 1:1 shortcut never guesses, "meeting: …"
// can plan a meeting, times and days are asked instead of taken from the AI, draft cards and
// confirm cards are role-checked, and the Log never keeps phone numbers, emails or note text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, serveBoard, flat, postbacks } from './helpers.js';
import { describe, logDetail, taskChange } from '../src/activity.js';
import { parseTimes, parseDateRange, parseThaiDate, parseDateInMessage, looseTime, clock12 } from '../src/dates.js';
import { SCHEMA, contextBlock, systemPrompt } from '../src/ai/brain.js';
import { buildKnowledge } from '../src/knowledge.js';
import { command, ownUpdate } from '../src/rules.js';
import { normalizeRoles, PARTNER } from '../src/roles.js';
import { preparePage } from '../src/board/routes.js';
import { inlineNotes } from '../src/bot.js';

const item = (o) => ({ kind: 'none', title: '', people: [], date_text: '', date: '', end_date_text: '', end_date: '', time_text: '', time: '', end_time: '', brand: '', state: '', detail: '', ...o });
const upd = (o) => ({ intent: 'update_task', update: { task_id: '', candidates: [], action: 'none', date_text: '', date: '', reason: '', people: [], ...o } });
const docsOf = async (w, coll) => Object.entries((await w.store.snapshot()).docs).filter(([p]) => p.startsWith(coll + '/')).map(([p, d]) => ({ id: p.split('/')[1], ...d }));
const drafts = async (w) => (await w.db.all('Kv')).filter((r) => r.key.startsWith('item:')).map((r) => JSON.parse(r.value));
const snap = async (w) => JSON.stringify((await w.team.tasks()).map((t) => [t.title, t.status, t.due, t.blocker || '', t.owner]));

// ---- 1 / 15: the 1:1 shortcut is only for a plain update of the sender's own task ----
test('1:1: questions, other people\'s tasks and things to add go to the AI; no task changes, no push', async () => {
  const w = await makeWorld();
  await w.team.createTasks([{ title: 'Budget sheet', owners: ['Jai'], due: '2026-11-22' }], 'Jai');
  await w.team.createTasks([{ title: 'Thermo I syllabus', owners: ['Best'], due: '2026-11-25' }], 'Jai');
  const before = await snap(w);
  const asks = {
    Jai: [
      'why is the flyer blocked?', 'why is Kiak blocked?', "mark Best's SAT plan done", 'note: the printer wants the files sent as PDF',
      'make a meeting with Kiak on Friday 9 pm to review the completed worksheets', 'plan a meeting on Friday 9 pm about the blocked flyer',
      'what happened, who moved the SAT plan to friday?', 'when will the price list be done',
    ],
    Best: [
      'why kiak got blocked, what happened', 'why one of our team got blocked', 'who moved the marketing plan to blocked',
      'mark the marketing plan done', 'what is Kiak waiting for', 'move the pricing meeting to Friday', 'Kiak finished the flyer',
    ],
  };
  for (const [who, list] of Object.entries(asks)) {
    for (const text of list) {
      const calls = w.provider.calls.length;
      w.provider.next({ intent: 'question', answer: 'Here is what I know.' });
      const r = await w.dm(who, text);
      assert.equal(w.provider.calls.length, calls + 1, `the AI reads: ${text}`);
      assert.match(flat(r), /Here is what I know/, text);
      assert.equal(await snap(w), before, `no task changed: ${text}`);
    }
  }
  assert.equal(w.client.pushes.length, 0, 'nothing pushed to the group');
  assert.ok(!(await w.db.recentLog(400)).some((r) => ['blocked', 'done', 'postpone'].includes(r.action)), 'no update rows in the log');

  // Two own tasks: a word they share with someone else's task ("SAT") is not a match.
  await w.team.createTasks([{ title: 'SAT worksheet', owners: ['Jai'], due: '2026-11-23' }], 'Jai');
  const two = await snap(w);
  w.provider.next({ intent: 'question', answer: 'Here is what I know.' });
  await w.dm('Jai', "mark Best's SAT plan done");
  assert.equal(await snap(w), two);
});

test('1:1: plain own updates still work without the AI; "done" with several tasks asks which', async () => {
  const w = await makeWorld();
  const [budget] = await w.team.createTasks([{ title: 'Budget sheet', owners: ['Jai'], due: '2026-11-22' }], 'Jai');
  assert.match((await w.dm('Jai', 'push to friday'))[0].altText, /^📅 Moved: Budget sheet/);
  assert.equal((await w.team.task(budget.id)).due, '2026-11-20');
  await w.dm('Jai', 'blocked, waiting for Best');
  assert.deepEqual([(await w.team.task(budget.id)).status, (await w.team.task(budget.id)).blocker], ['blocked', 'blocked, waiting for Best']);
  assert.match((await w.dm('Jai', 'unblocked'))[0].altText, /Budget sheet/);
  const [sat] = await w.team.createTasks([{ title: 'SAT worksheet', owners: ['Jai'], due: '2026-11-23' }], 'Jai');
  const which = await w.dm('Jai', 'done');
  assert.match(flat(which), /Which task is done\?/);
  assert.equal(postbacks(which).filter((d) => d.startsWith('a=pick')).length, 2);
  assert.match((await w.dm('Jai', 'sat worksheet done'))[0].altText, /^✓ Done: SAT worksheet/);
  assert.equal((await w.team.task(sat.id)).status, 'done');
  assert.equal(w.provider.calls.length, 0, 'no AI for any of these');

  assert.deepEqual(ownUpdate('slides done'), { action: 'done', words: ['slides'] });
  assert.deepEqual(ownUpdate('blocked, waiting for Best', { others: ['Best'] }), { action: 'blocked', words: [] });
  assert.equal(ownUpdate('Best is blocked on the plan', { others: ['Best'] }), null);
  assert.equal(ownUpdate('is the flyer done'), null);
  assert.equal(ownUpdate('give the flyer to Kiak, the draft is done', { others: ['Kiak'] }), null);
});

// ---- 2: "meeting: …" can plan a meeting; "new meeting" asks ----
test('"meeting: me and Kiak on Friday at 9 pm" plans a meeting; notes keep their own forms', async () => {
  assert.equal(inlineNotes('meeting: me and Kiak on Friday at 9 pm'), null);
  assert.equal(inlineNotes('meeting notes: pricing'), 'pricing');
  assert.equal(inlineNotes('minutes: pricing'), 'pricing');
  assert.match(inlineNotes('meeting: we agreed to start Thermo I in January'), /agreed/);
  assert.match(inlineNotes('meeting: Thermo I starts in January. Kiak makes the slides.'), /Kiak/);
  assert.match(inlineNotes('meeting: pricing\nKiak makes the slides'), /slides/);
  assert.equal(command('new meeting').cmd, 'meeting_new');
  assert.equal(command('meeting').cmd, 'meeting');

  const w = await makeWorld();
  for (const where of ['dm', 'say']) {
    w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Meeting', people: ['@me', 'Kiak'], date_text: 'Friday', time_text: '9 pm' }) });
    const r = await w[where]('Jai', 'meeting: me and Kiak on Friday at 9 pm');
    const call = w.provider.calls.at(-1);
    assert.ok(call.schema.properties.item && !call.schema.properties.is_meeting, `${where}: the chat reader, not the notes reader`);
    assert.match(r[0].altText, /^New meeting to confirm: Meeting · Fri 20 Nov · 21:00/);
  }
  const ask = await w.dm('Jai', 'new meeting');
  assert.match(ask[0].text, /To plan a meeting, type it in one line/);
  assert.deepEqual(ask[0].quickReply.items.map((i) => i.action.text), ['meeting notes', 'meetings']);
  assert.equal(await w.db.kvGet('await:Ujai', null), null, 'the next message is not taken as notes');
  assert.match((await w.say('Jai', 'new meeting'))[0].text, /"@Delta meeting with Kiak on Friday 7 pm"/);
  // Waiting for notes ("meeting" first): "meeting: …" is the notes, whatever it looks like.
  await w.dm('Jai', 'meeting');
  w.provider.next({ is_meeting: false, title: '', date_text: '', attendees: [], summary: '', decisions: [], action_items: [], open_questions: [] });
  const no = await w.dm('Jai', 'meeting: pricing');
  assert.ok(w.provider.calls.at(-1).schema.properties.is_meeting);
  assert.match(flat(no), /doesn't look like meeting notes.*To plan a meeting, type it in one line/);
});

// ---- 3: am or pm is asked, never taken from the AI ----
test('"at 9": the bot asks 9 am or 9 pm; words that say the half of the day are read by us', async () => {
  assert.deepEqual(looseTime('at 9'), { word: 'at 9', options: ['09:00', '21:00'] });
  assert.deepEqual(looseTime('9 tonight'), { time: '21:00' });
  assert.deepEqual(looseTime('8 in the evening'), { time: '20:00' });
  assert.deepEqual(looseTime('9 in the morning'), { time: '09:00' });
  assert.deepEqual(looseTime('at 15'), { time: '15:00' });
  assert.equal(looseTime('after lunch'), null);
  assert.equal(looseTime('2 hours'), null);
  assert.deepEqual([clock12('09:00'), clock12('21:30'), clock12('00:00'), clock12('12:00')], ['9 am', '9:30 pm', '12 am', '12 pm']);

  const w = await makeWorld();
  for (const aiTime of ['21:00', '09:00']) {
    w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Sync', people: ['@me'], date_text: 'tomorrow', time_text: 'at 9', time: aiTime }) });
    const r = await w.dm('Jai', 'meeting sync for me tomorrow at 9');
    assert.match(r[0].altText, /^New meeting to confirm: Sync · Tue 17 Nov$/, 'no time on the card yet');
    assert.equal(r.at(-1).text, '"at 9": 9 am or 9 pm?');
    assert.deepEqual(r.at(-1).quickReply.items.map((i) => i.action.label), ['9 am', '9 pm', 'Pick time', 'No time yet']);
    const picked = await w.tap('Jai', postbacks(r).find((d) => d.startsWith('a=its') && d.endsWith('21:00')));
    assert.match(picked[0].altText, /Sync · Tue 17 Nov · 21:00$/);
    assert.equal(picked.length, 1);
    await w.tap('Jai', postbacks(r).find((d) => d.startsWith('a=ix')));
  }
  const cases = [['9 tonight', '', /· 21:00$/], ['nine pm', '21:00', /· 21:00$/], ['after lunch', '13:00', /Tue 17 Nov$/], ['in the evening', '18:00', /Tue 17 Nov$/]];
  for (const [words, aiTime, want] of cases) {
    w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Sync', people: ['@me'], date_text: 'tomorrow', time_text: words, time: aiTime }) });
    const r = await w.dm('Jai', `meeting sync for me tomorrow ${words}`);
    assert.match(r[0].altText, want, words);
    if (!/21:00/.test(r[0].altText)) assert.equal(r.at(-1).text, 'What time?', words);
  }
  assert.match(SCHEMA.properties.item.properties.time.description, /never choose am or pm yourself/);
});

// ---- 4: a why-question never gets the Team card ----
test('why-question + team_status with no answer: the history card from the log, not the Team card', async () => {
  const w = await makeWorld();
  await w.team.createTasks([{ title: 'Marketing plan', owners: ['Kiak'], due: '2026-11-20' }, { title: 'Budget sheet', owners: ['Jai'], due: '2026-11-22' }], 'Jai');
  await w.dm('Kiak', 'marketing plan blocked, waiting for the price list');
  await w.dm('Jai', 'budget sheet done');
  for (const text of ['why Kiak got blocked, what happened', 'who moved the marketing plan']) {
    const calls = w.provider.calls.length;
    w.provider.next({ intent: 'team_status', answer: '' });
    const r = await w.say('Best', text);
    assert.equal(w.provider.calls.length, calls + 1, 'one AI call, no second one');
    assert.match(r[0].altText, /^What the history says: Kiak marked "Marketing plan" blocked/, text);
    assert.doesNotMatch(flat(r[0]), /Team tasks|Budget sheet/);
  }
  // Changed with the fix: nothing in the log or the tasks about it used to show the latest
  // (unrelated) entries as if they were the answer. Now it says so. Still never the Team card.
  w.provider.next({ intent: 'team_status', answer: '' });
  const none = await w.say('Best', 'why is the venue not booked');
  assert.equal(none[0].type, 'text');
  assert.match(none[0].text, /^I can't find anything about that in the tasks or the history\./);
  assert.doesNotMatch(flat(none), /Team tasks|Budget sheet|Marketing plan/);
  assert.match(SCHEMA.properties.answer.description, /ALWAYS filled for a why \/ who \/ when \/ what-happened message/);
});

// ---- 5: the confirm card never names a day the AI chose for unclear words ----
test('confirm card: "next week" is "another day", then the day is asked', async () => {
  const w = await makeWorld();
  const [flyer] = await w.team.createTasks([{ title: 'Flyer', owners: ['Kiak'], due: '2026-11-23' }], 'Best');
  w.provider.next(upd({ task_id: flyer.id, action: 'postpone', date_text: 'next week', date: '2026-11-25' }));
  const ask = await w.say('Best', "postpone Kiak's flyer to next week");
  assert.equal(ask[0].altText, 'Move "Flyer" (Kiak) to another day?');
  assert.match(flat(ask), /I'll ask for the day next/);
  assert.match(flat(await w.tap('Best', postbacks(ask)[0], undefined, 'group')), /Which day is \\"next week\\"\?/);
  assert.equal((await w.team.task(flyer.id)).due, '2026-11-23');
  // Words our parser reads are named; a past day is not.
  w.provider.next(upd({ task_id: flyer.id, action: 'postpone', date_text: 'friday', date: '2026-11-27' }));
  assert.equal((await w.say('Best', "postpone Kiak's flyer to friday"))[0].altText, 'Move "Flyer" (Kiak) to Fri 20 Nov?');
  w.provider.next(upd({ task_id: flyer.id, action: 'postpone', date_text: 'last friday', date: '2026-11-13' }));
  assert.equal((await w.say('Best', "postpone Kiak's flyer to last friday"))[0].altText, 'Move "Flyer" (Kiak) to another day?');
});

// ---- 6: days are never taken from the topic, the past, or a reversed range ----
test('item days: topic words, "last friday" and a last day before the first are asked or said, not guessed', async () => {
  const t = '2026-11-16';
  assert.equal(parseDateInMessage("plan a meeting about today's class feedback and the Monday post", t), null);
  assert.equal(parseDateInMessage('write the Monday post', t), null);
  assert.equal(parseDateInMessage('meeting with Best tomorrow 3pm about pricing', t).date, '2026-11-17');
  assert.equal(parseDateInMessage('IGCSE worksheet by Thursday', t).date, '2026-11-19');
  assert.equal(parseDateInMessage('sync 10-11 Dec', t).date, '2026-12-11');
  assert.equal(parseThaiDate('last friday', t).date, '2026-11-13');
  assert.equal(parseThaiDate('yesterday', t).date, '2026-11-15');
  assert.equal(parseThaiDate('friday', t).date, '2026-11-20');

  const w = await makeWorld();
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Sync', people: ['@me'] }) });
  let r = await w.dm('Jai', "plan a meeting for me about today's class feedback and the Monday post");
  assert.match(flat(r), /No date yet · pick one/);
  assert.match(flat(r), /Which day is \\"Sync\\"\?/);

  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Retro', people: ['@me'], date_text: 'last friday', date: '2026-11-20' }) });
  r = await w.dm('Jai', 'retro meeting for me last friday');
  assert.match(flat(r), /That day has already passed, so I left the date empty/);
  assert.match(flat(r), /No date yet · pick one/);

  const reversed = [
    item({ kind: 'meeting', title: 'Retreat', people: ['@me'], date_text: '11 Dec', end_date_text: '10 Dec', time_text: '9 pm' }),
    item({ kind: 'meeting', title: 'Retreat', people: ['@me'] }), // the AI copied no day words
  ];
  for (const it of reversed) {
    w.provider.next({ intent: 'add_item', item: it });
    r = await w.dm('Jai', 'retreat for me from 11 Dec to 10 Dec at 9 pm');
    // Changed in round 3: a last day before the first is asked (no day until it is answered), never dropped.
    assert.match(r[0].altText, /Retreat · 21:00$/);
    assert.match(flat(r), /The end is before the start\. Which is right\?/);
  }
  w.provider.next({ intent: 'add_item', item: item({ kind: 'milestone', title: 'Open house', date_text: '10 Nov' }) });
  // Changed with the fix: this used to be taken as 10 Nov of NEXT year with only a remark. Now it is asked.
  r = await w.dm('Jai', 'milestone: open house on 10 Nov');
  assert.match(flat(r), /10 Nov has passed\. Do you mean 10 Nov 2027\?/);
  assert.match(flat(r), /No date yet · pick one/);
  assert.doesNotMatch(flat(r), /That day has passed this year, so I took/);

  // Tasks follow the same rule: "the Monday post" is not a due date.
  w.provider.next({ intent: 'create_tasks', tasks: [{ title: 'Write the Monday post', owners: ['@me'], due_text: '', due_date: '', stream: 'Both', priority: 'med' }] });
  r = await w.dm('Jai', 'new task: I write the Monday post');
  assert.match(flat(r), /When is \\"Write the Monday post\\" due\?/);
});

// ---- 7 / 12 / 14: cards are for people who may change the thing ----
test('draft card: every button is role-checked and only works in its own chat', async () => {
  const w = await makeWorld();
  await w.setRole('Kiak', 'tutor'); // meetings: view only; decisions: none
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Partner sync', people: ['@me', 'Best'], date_text: 'friday', time_text: '9 pm' }) });
  const card = await w.say('Jai', 'partner sync for me and Best friday 9 pm');
  const data = postbacks(card);
  const [d0] = await drafts(w);
  const id = d0.id;
  const taps = [[`a=ips&k=${id}&n=Kiak`], [`a=idt&k=${id}`, { date: '2026-12-25' }], [`a=itm&k=${id}`, { time: '03:00' }], [`a=its&k=${id}&v=03:00`], [`a=int&k=${id}`], [`a=ipp&k=${id}`], [data.find((d) => d.startsWith('a=ix'))], [data.find((d) => d.startsWith('a=iok'))]];
  for (const [d, params] of taps) {
    assert.match(flat(await w.tap('Kiak', d, params, 'group')), /Your role can't add meetings\. Ask a partner/, d);
  }
  assert.deepEqual((await drafts(w))[0], d0, 'the draft is as Jai left it');
  // From another chat (Best's 1:1) the card does not exist.
  assert.match(flat(await w.tap('Best', `a=ix&k=${id}`)), /already saved or cancelled/);
  assert.equal((await drafts(w)).length, 1);
  // Another partner in the group may adjust and save it.
  await w.tap('Best', `a=itm&k=${id}`, { time: '20:00' }, 'group');
  await w.tap('Best', data.find((d) => d.startsWith('a=iok')), undefined, 'group');
  const [m] = await docsOf(w, 'meetings');
  assert.deepEqual([m.date, m.time, m.attendees], ['2026-11-20', '20:00', 'Jai, Best']);

  // Task cards too: a role that may only view tasks cannot change or cancel someone's draft.
  await w.store.write({ op: 'set', path: 'settings/roles', data: { roles: [...normalizeRoles(null), { id: 'viewer', name: 'Viewer', color: '#111111', pages: { tasks: 'view' } }] } });
  await w.setRole('Kiak', 'viewer');
  w.provider.next({ intent: 'create_tasks', tasks: [{ title: 'Price list', owners: ['Best'], due_text: 'friday', due_date: '', stream: 'Both', priority: 'med' }] });
  const task = await w.say('Jai', 'Best: price list by friday');
  for (const d of postbacks(task).filter((x) => /^a=(dx|dok|dnd)/.test(x))) assert.match(flat(await w.tap('Kiak', d, undefined, 'group')), /Your role can't add or change tasks/, d);
  assert.equal((await w.db.all('Kv')).filter((r) => r.key.startsWith('draft:')).length, 1);
  await w.tap('Jai', postbacks(task).find((x) => x.startsWith('a=dok')), undefined, 'group');
  assert.equal((await w.team.tasks())[0].title, 'Price list');
});

test('confirm card: a tap by someone who may not change the task leaves it for the asker', async () => {
  const w = await makeWorld();
  await w.setRole('Kiak', 'tutor');
  const [plan] = await w.team.createTasks([{ title: 'SAT plan', owners: ['Best'], due: '2026-11-25' }], 'Jai');
  w.provider.next(upd({ task_id: plan.id, action: 'done' }));
  const ask = await w.say('Jai', "mark Best's SAT plan done");
  const [yes, cancel] = postbacks(ask);
  for (const d of [yes, cancel]) assert.match(flat(await w.tap('Kiak', d, undefined, 'group')), /This isn't your task\..*still there for Jai/);
  assert.equal((await w.team.task(plan.id)).status, 'todo');
  assert.match(flat(await w.tap('Jai', yes)), /already answered/, 'not from another chat');
  assert.match((await w.tap('Jai', yes, undefined, 'group'))[0].altText, /^✓ Done: SAT plan/);
  assert.equal((await w.team.task(plan.id)).status, 'done');
  assert.match(flat(await w.tap('Jai', yes, undefined, 'group')), /already answered/);
});

// ---- 8: a failed write keeps the draft ----
test('Save: when the board write fails the draft stays and a second tap saves it', async () => {
  const w = await makeWorld();
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Pricing', people: ['@me'], date_text: 'friday', time_text: '7 pm' }) });
  const card = await w.dm('Jai', 'pricing meeting for me friday 7 pm');
  const ok = postbacks(card).find((d) => d.startsWith('a=iok'));
  const write = w.store.write.bind(w.store);
  const err = console.error;
  console.error = () => {};
  try {
    w.store.write = async () => { throw new Error('Sheets 503'); };
    assert.match(flat(await w.tap('Jai', ok)), /I couldn't save that just now\. Tap Save again in a minute\./);
  } finally { w.store.write = write; console.error = err; }
  assert.equal((await docsOf(w, 'meetings')).length, 0);
  assert.equal((await drafts(w)).length, 1, 'the draft is kept');
  assert.match((await w.tap('Jai', ok))[0].altText, /^Meeting saved: Pricing/);
  assert.equal((await docsOf(w, 'meetings')).length, 1);
  assert.match(flat(await w.tap('Jai', ok)), /already saved or cancelled/);
});

// ---- 9: am/pm on both ends ----
test('parseTimes: "10 am-2 pm" and "7.30pm-9pm" keep the end time; a class gets its hours', async () => {
  const cases = { '10 am-2 pm': ['10:00', '14:00'], '7.30pm-9pm': ['19:30', '21:00'], '7pm-9pm': ['19:00', '21:00'], '7pm–9pm': ['19:00', '21:00'], 'from 7pm-9pm on friday': ['19:00', '21:00'], '10 am to 2 pm': ['10:00', '14:00'], '9-11 pm': ['21:00', '23:00'], '10-11 Dec at 9pm': ['21:00'] };
  for (const [text, want] of Object.entries(cases)) assert.deepEqual(parseTimes(text), want, text);
  const w = await makeWorld();
  w.provider.next({ intent: 'add_item', item: item({ kind: 'class', title: 'Thermodynamics I', people: ['Kiak'], date_text: 'friday', time_text: '7pm-9pm', end_time: '', brand: 'Uni' }) });
  const card = await w.dm('Jai', 'add a Thermodynamics I class friday 7pm-9pm, Kiak teaches');
  assert.match(card[0].altText, /Fri 20 Nov · 19:00–21:00/);
  await w.tap('Jai', postbacks(card).find((d) => d.startsWith('a=iok')));
  const [c] = await docsOf(w, 'classes');
  assert.deepEqual([c.time, c.end, c.hours], ['19:00', '21:00', 2]);
});

// ---- 10 / 13: the Log never keeps phone numbers, emails or a note's text ----
test('Log: phone numbers and emails are masked when written; a note typed in LINE leaves no text', async () => {
  const change = logDetail(taskChange({ title: 'Marketing plan', owner: 'Kiak', status: 'doing' }, { title: 'Marketing plan', owner: 'Kiak', status: 'blocked', blocker: 'waiting for 081-234-5678 / a@b.co' }));
  assert.equal(JSON.parse(change).reason, 'waiting for [phone] / [email]');
  assert.equal(describe({ time: '2026-12-02T10:02:00.000Z', who: 'Jai', chat: 'direct', action: 'item_saved', detail: logDetail({ kind: 'note', title: '' }) }).text, 'added a note');

  const w = await makeWorld();
  const [t] = await w.team.createTasks([{ title: 'Flyer', owners: ['Jai'], due: '2026-11-20' }], 'Jai');
  await w.dm('Jai', 'blocked, call the printer 0812345678 or mail shop@example.com');
  assert.equal((await w.team.task(t.id)).status, 'blocked');
  const b = await serveBoard(w);
  try {
    await b.login('Ubest');
    await b.call('/api/board/write', { method: 'POST', body: { op: 'update', path: `tasks/${t.id}`, data: { blocker: 'ask 081-234-5678 / a.b@example.com' } } });
  } finally { b.close(); }
  w.provider.next({ intent: 'add_item', item: item({ kind: 'note', detail: 'the supplier discount is 37 percent, call 081-234-5678 or mail a@b.co' }) });
  const card = await w.dm('Jai', 'note: the supplier discount is 37 percent, call 081-234-5678 or mail a@b.co');
  await w.tap('Jai', postbacks(card).find((d) => d.startsWith('a=iok')));
  assert.match((await docsOf(w, 'notes'))[0].body, /37 percent/, 'the note itself is on the board');
  w.provider.next({ intent: 'question', answer: 'ok' });
  await w.dm('Jai', 'who has the number 081-234-5678, is it shop@example.com');

  const log = await w.db.recentLog(400);
  const all = flat(log);
  assert.doesNotMatch(all, /0812345678|081-234-5678|shop@example\.com|a\.b@example\.com|a@b\.co/, 'no phone numbers, no emails');
  assert.doesNotMatch(all, /supplier|37 percent/, 'no note text');
  assert.equal(log.find((r) => r.action === 'ai:add_item').detail, '(note)');
  assert.deepEqual(JSON.parse(log.find((r) => r.action === 'item_saved').detail), { kind: 'note' });
  assert.match(log.find((r) => r.action === 'blocked').detail, /call the printer \[phone\] or mail \[email\]/);
  assert.match(log.find((r) => r.action === 'ai:question').detail, /who has the number \[phone\]/);
  assert.match(flat(await w.dm('Jai', 'activity')), /added a note/);
  // A title the person gave is kept.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'note', title: 'Printer', detail: 'PDF only' }) });
  await w.tap('Jai', postbacks(await w.dm('Jai', 'note printer: PDF only')).find((d) => d.startsWith('a=iok')));
  assert.equal(JSON.parse((await w.db.recentLog(400)).filter((r) => r.action === 'item_saved').at(-1).detail).title, 'Printer');
});

// ---- 11: the "today" card in the group ----
test('"today" in the group: meetings only when everyone there may see the Meetings page', async () => {
  const w = await makeWorld();
  await w.store.write({ op: 'set', path: 'settings/roles', data: { roles: [...normalizeRoles(null), { id: 'helper', name: 'Helper', color: '#111111', pages: { tasks: 'edit', classes: 'view' } }] } });
  await w.setRole('Kiak', 'helper');
  await w.store.write({ op: 'set', path: 'meetings/p1', data: { title: 'Partner-only: tutor pay', date: '2026-11-16', time: '19:00', attendees: 'Jai, Best', status: 'planned', notes: '' } });
  assert.match(flat(await w.say('Jai', 'meetings')), /aren't for everyone in this group/);
  assert.doesNotMatch(flat(await w.say('Jai', 'today')), /Partner-only|Meetings today/);
  w.provider.next({ intent: 'brief' });
  assert.doesNotMatch(flat(await w.say('Jai', 'what should I do first')), /Partner-only|Meetings today/);
  assert.match(flat(await w.dm('Jai', 'today')), /Partner-only: tutor pay/, '1:1 is unchanged');
});

// ---- 16: an unclear teammate task offers that teammate's tasks ----
test('"mark Kiak\'s task done": Kiak\'s tasks are offered, and the pick still needs a Yes', async () => {
  const w = await makeWorld();
  const [flyer, form] = await w.team.createTasks([
    { title: 'SAT flyer', owners: ['Kiak'], due: '2026-11-20' }, { title: 'Enrollment form', owners: ['Kiak'], due: '2026-11-21' },
    { title: 'Price list', owners: ['Jai'], due: '2026-11-22' }, { title: 'Budget sheet', owners: ['Jai'], due: '2026-11-23' },
  ], 'Jai');
  w.provider.next({ ...upd({ action: 'done' }), clarify: "Which of Kiak's tasks?" });
  const which = await w.say('Jai', "mark Kiak's task done");
  assert.equal(which[0].text, "Which of Kiak's tasks is done?");
  assert.deepEqual(which[0].quickReply.items.map((i) => i.action.displayText), ['SAT flyer', 'Enrollment form'], "not Jai's own tasks");
  const confirm = await w.tap('Jai', postbacks(which)[0], undefined, 'group');
  assert.equal(confirm[0].altText, 'Mark "SAT flyer" (Kiak) done?');
  assert.equal((await w.team.task(flyer.id)).status, 'todo');
  await w.tap('Jai', postbacks(confirm)[0], undefined, 'group');
  assert.equal((await w.team.task(flyer.id)).status, 'done');

  // The AI's own list of what could be meant wins; one task left = the confirm card at once.
  w.provider.next(upd({ action: 'blocked', reason: 'waiting for Best', candidates: [form.id] }));
  assert.equal((await w.dm('Jai', "Kiak's form is blocked, waiting for Best"))[0].altText, 'Mark "Enrollment form" (Kiak) blocked?');
  // A name in the reason is not the task's owner: the sender's own tasks are offered.
  w.provider.next(upd({ action: 'blocked', reason: 'waiting for Kiak' }));
  const own = await w.say('Jai', 'this one is blocked, waiting for Kiak');
  assert.deepEqual(own[0].quickReply.items.map((i) => i.action.displayText), ['Price list', 'Budget sheet']);
  // Handing over: the new owner's name does not choose the pool either.
  w.provider.next(upd({ action: 'assign', people: ['Kiak'] }));
  assert.match((await w.dm('Jai', 'give it to Kiak'))[0].text, /^Which task goes to Kiak\?/);
  // A teammate with nothing open.
  w.provider.next(upd({ action: 'done' }));
  assert.equal((await w.dm('Jai', "mark Best's task done"))[0].text, 'Best has no open tasks.');
  assert.ok(SCHEMA.properties.update.required.includes('candidates'));
  assert.match(systemPrompt({ botName: 'Delta', chat: 'direct' }), /update\.candidates/);
});

// ---- 17 / 18: who is in the meeting, and an existing meeting is not moved by adding one ----
test('meeting drafts: the asker is told when they are not in it; a planned meeting with the same name is pointed out', async () => {
  const w = await makeWorld();
  await w.store.write({ op: 'set', path: 'meetings/p1', data: { title: 'Pricing sync', date: '2026-11-19', time: '15:00', attendees: 'Jai, Best', status: 'planned', notes: '' } });
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Pricing sync', people: ['Best'], date_text: 'Friday', time_text: '4pm' }) });
  const r = await w.dm('Jai', 'pricing sync with Best on Friday 4pm');
  assert.match(flat(r), /Jai, you are not in this meeting yet\. Tap \\"People\\" to add yourself\./);
  assert.match(flat(r), /There is already a planned meeting \\"Pricing sync\\" on Thu 19 Nov · 15:00\. To move or cancel it, edit it on the board/);
  assert.equal(r.length, 2, 'the card and one message with the remarks');
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Tutor sync', people: ['@me', 'Best'], date_text: 'Friday', time_text: '4pm' }) });
  assert.equal((await w.dm('Jai', "let's do a tutor sync with Best on Friday 4pm")).length, 1, 'nothing to remark');
  // "move the pricing sync ..." read as a task update with no task: no task picker, the board is named.
  await w.team.createTasks([{ title: 'Price list', owners: ['Jai'], due: '2026-11-22' }], 'Jai');
  w.provider.next(upd({ action: 'postpone', date_text: 'Friday', date: '2026-11-20' }));
  const moved = await w.say('Jai', 'move the pricing sync to Friday 4pm');
  assert.match(moved[0].text, /^"Pricing sync" \(Thu 19 Nov · 15:00\) is a planned meeting\. I can't move or cancel meetings from chat yet: edit it on the board, Meetings page\.$/);
  assert.equal((await w.team.tasks())[0].due, '2026-11-22');
  const p = systemPrompt({ botName: 'Delta', chat: 'group' });
  assert.match(p, /"meeting with Best" or "a meeting for Jai and Kiak" lists only the people named/);
  assert.match(p, /cannot be done from chat yet: intent other/);
  assert.match(p, /Never use add_item or update_task for it/);
});

// ---- 19: "10 of December" ----
test('"from 10 of December to 11 of December on 9 pm": read by our own parser', async () => {
  const t = '2026-12-02';
  for (const s of ['10 of December', '10th of December', 'the 10th of December', '10 of Dec']) assert.equal(parseThaiDate(s, t)?.date, '2026-12-10', s);
  const ASK = 'make an appointment meeting for me Jai Kiak from 10 of December to 11 of December on 9 pm';
  assert.deepEqual(parseDateRange(ASK, t), { date: '2026-12-10', end: '2026-12-11' });
  const w = await makeWorld({ now: new Date('2026-12-02T02:00:00Z') });
  const wrong = { date: '2026-12-09', end_date: '2026-12-13', time: '09:00' };
  for (const it of [item({ kind: 'meeting', title: 'Meeting', people: ['@me', 'Jai', 'Kiak'], date_text: '10 of December', end_date_text: '11 of December', time_text: '9 pm', ...wrong }), item({ kind: 'meeting', title: 'Meeting', people: ['@me', 'Jai', 'Kiak'], ...wrong })]) {
    w.provider.next({ intent: 'add_item', item: it });
    const r = await w.say('Jai', ASK);
    assert.match(r[0].altText, /^New meeting to confirm: Meeting · Thu 10 Dec to Fri 11 Dec · 21:00$/);
    assert.equal(r.length, 1);
  }
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Meeting', people: ['@me'] }) });
  assert.match(flat(await w.dm('Jai', 'make a meeting for me')), /Which day is the meeting\?/);
});

// ---- 20: the AI knows what time it is ----
test('AI context: NOW is given, and today\'s meetings and classes that are over are marked', async () => {
  const ctx = contextBlock({ today: '2026-12-02', now: '18:30', sender: 'Jai', members: [], streams: [], tasks: [], milestones: [] });
  assert.match(ctx, /^TODAY: 2026-12-02 \(Wednesday, Wed 2 Dec\)\nNOW: 18:30 \(Bangkok time, 24 h\)\nCALENDAR:/);
  assert.doesNotMatch(contextBlock({ today: '2026-12-02', sender: 'Jai', members: [], streams: [], tasks: [], milestones: [] }), /NOW:/);
  assert.match(systemPrompt({ botName: 'Delta', chat: 'direct' }), /skip anything today whose time is before NOW/);
  const docs = {
    'meetings/a': { title: 'Morning stand-up', date: '2026-12-02', time: '09:00', attendees: 'Jai, Best', status: 'planned' },
    'meetings/b': { title: 'Evening sync', date: '2026-12-02', time: '20:00', attendees: 'Jai', status: 'planned' },
    'meetings/c': { title: 'Camp', date: '2026-12-02', end: '2026-12-03', time: '08:00', attendees: '', status: 'planned' },
    'classes/c1': { course: 'Thermodynamics I', date: '2026-12-02', time: '10:00', end: '12:00', tutor: 'Kiak', brand: 'Uni' },
  };
  const k = buildKnowledge(docs, { today: '2026-12-02', now: '18:30', pages: PARTNER.pages });
  assert.match(k, /09:00 Morning stand-up · attendees: Jai, Best \(earlier today\)/);
  assert.match(k, /20:00 Evening sync · attendees: Jai\n|20:00 Evening sync · attendees: Jai$/m);
  assert.match(k, /Camp · attendees: nobody picked yet$/m, 'a meeting of several days is not over; nobody picked is never called everyone');
  assert.match(k, /Thermodynamics I \(Uni\) tutor Kiak \(earlier today\)/);
  assert.doesNotMatch(buildKnowledge(docs, { today: '2026-12-02', pages: PARTNER.pages }), /earlier today/);

  const w = await makeWorld(); // 09:00 Bangkok
  w.provider.next({ intent: 'question', answer: 'ok' });
  await w.dm('Jai', 'when is my next meeting');
  assert.match(w.provider.calls.at(-1).text, /\nNOW: 09:00 \(Bangkok time, 24 h\)\n/);
});

// ---- 21: the demo page asks LINE for nothing ----
test('/board?demo=1: no LINE SDK and no LIFF id on the page; the real page keeps both', async () => {
  const html = '<!DOCTYPE html><html><head></head><body>\n<script>\nwindow.page = 1;\n</script></body></html>';
  const real = preparePage(html, { liffId: '1234-abc' }).html;
  const demo = preparePage(html, { liffId: '1234-abc', demo: true }).html;
  assert.match(real, /static\.line-scdn\.net\/liff/);
  assert.match(real, /"liffId":"1234-abc"/);
  assert.doesNotMatch(demo, /line-scdn|1234-abc|liff\.line\.me/);
  assert.match(demo, /<script src="\/board\/client\.js"><\/script>/);
  const w = await makeWorld();
  const b = await serveBoard(w); // liffId '1-x'
  try {
    const page = async (q) => (await fetch(`${b.base}/board${q}`)).text();
    assert.match(await page(''), /line-scdn/);
    for (const q of ['?demo=1', '?demo=1&role=tutor']) assert.doesNotMatch(await page(q), /line-scdn|"liffId":"1-x"/, q);
    assert.match(await page('?demo=true'), /line-scdn/, 'only ?demo=1 is demo mode (as in board/client.js)');
  } finally { b.close(); }
});

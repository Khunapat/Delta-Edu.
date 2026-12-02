// The "all-in-one helper": activity (who did what), adding meetings / classes / decisions /
// milestones / notes by typing, updating someone else's task with a confirm, and a quoted photo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, serveBoard, flat, postbacks } from './helpers.js';
import { describe, visibleActivity, logDetail, taskChange } from '../src/activity.js';
import { parseTime, parseTimes, parseDateRange, parseThaiDate, formatStamp, formatWhen } from '../src/dates.js';
import { TUTOR, PARTNER } from '../src/roles.js';
import { SCHEMA, CALENDAR_DAYS, contextBlock, systemPrompt } from '../src/ai/brain.js';
import { buildKnowledge } from '../src/knowledge.js';
import { command } from '../src/rules.js';
import { plannedMeetings, isFor } from '../src/meetings.js';
import { imageMime } from '../src/media.js';

const item = (o) => ({ kind: 'none', title: '', people: [], date_text: '', date: '', end_date_text: '', end_date: '', time_text: '', time: '', end_time: '', brand: '', state: '', detail: '', ...o });
const MEETING_ASK = 'make a meeting for me, Jai and Kiak from 10 Dec to 11 Dec at 9 pm';
const docsOf = async (w, coll) => Object.entries((await w.store.snapshot()).docs).filter(([p]) => p.startsWith(coll + '/')).map(([p, d]) => ({ id: p.split('/')[1], ...d }));
const row = (o) => ({ time: '2026-12-02T10:02:00.000Z', who: 'Best', chat: 'board', action: 'board_update', detail: '', ...o });

// ---- A. activity -------------------------------------------------------------
test('activity: a Log row becomes who / where / what, with the page a role needs', () => {
  const blocked = describe(row({ detail: logDetail(taskChange({ title: 'Marketing plan', owner: 'Pure', status: 'doing' }, { title: 'Marketing plan', owner: 'Pure', status: 'blocked', blocker: '' })) }));
  assert.deepEqual(blocked, { at: '2026-12-02T10:02:00.000Z', who: 'Best', where: 'board', text: 'moved "Marketing plan" (Pure) to Blocked, no reason given', page: 'tasks' });
  const why = describe(row({ who: 'Pure', chat: 'direct', action: 'blocked', detail: logDetail({ title: 'Marketing plan', owner: 'Pure', reason: 'waiting for the price list' }) }));
  assert.equal(why.where, 'LINE 1:1');
  assert.equal(why.text, 'marked "Marketing plan" blocked: waiting for the price list');
  const many = describe(row({ detail: logDetail(taskChange(
    { title: 'Flyer', owner: 'Pure', status: 'todo', due: '2026-12-04' },
    { title: 'SAT flyer', owner: 'Kiak', status: 'doing', due: '2026-12-08' },
  )) }));
  assert.equal(many.text, 'renamed "Flyer" to "SAT flyer"; moved "SAT flyer" (Kiak) from To do to Doing; moved the due date of "SAT flyer" from Fri 4 Dec to Tue 8 Dec; gave "SAT flyer" to Kiak (was Pure)');
  assert.equal(describe(row({ chat: 'group', action: 'assign', detail: logDetail({ title: 'Flyer', from: 'Pure', to: 'Kiak' }) })).where, 'LINE group');
  assert.equal(describe(row({ action: 'board_item', detail: logDetail({ coll: 'decisions', op: 'create', title: 'Thermo I price' }) })).page, 'decisions');
  assert.equal(describe(row({ action: 'board_item', detail: logDetail({ coll: 'milestones', op: 'delete', title: 'Launch' }) })).text, 'deleted the milestone "Launch"');
  assert.equal(describe(row({ action: 'team:setAccess', detail: 'Mew tutor' })).text, "changed Mew's role to tutor");
});

test('activity: old rows still read; private and noise rows never appear', () => {
  assert.equal(describe(row({ detail: 'Marketing plan' })).text, 'edited "Marketing plan"');
  assert.equal(describe(row({ action: 'board_create', detail: 'Marketing plan' })).text, 'added the task "Marketing plan"');
  assert.equal(describe(row({ chat: 'direct', action: 'postpone', detail: 'IGCSE worksheet -> 2026-11-27' })).text, 'moved "IGCSE worksheet" to Fri 27 Nov');
  assert.equal(describe(row({ chat: 'direct', action: 'blocked', detail: 'IGCSE worksheet: waiting for the past papers' })).text, 'marked "IGCSE worksheet" blocked: waiting for the past papers');
  assert.equal(describe(row({ chat: 'group', action: 'create_tasks', detail: 'A | B' })).text, 'added 2 tasks: "A", "B"');
  assert.equal(describe(row({ chat: 'direct', action: 'meeting_saved', detail: 'Thermo I launch' })).page, 'meetings');
  for (const r of [
    row({ chat: 'direct', action: 'ai:question', detail: 'why is Pure blocked, call me 0812345678' }),
    row({ chat: 'link', action: 'link' }),
    row({ chat: 'Cteam', action: 'register_group' }),
    row({ chat: 'direct', action: 'meeting_read', detail: 'Thermo (text)' }),
    row({ who: 'bot', chat: 'Ujai', action: 'push_skipped', detail: 'digest 90% 280/300' }),
    row({ action: 'something_new', detail: 'x' }),
    row({ time: '', detail: 'x' }),
  ]) assert.equal(describe(r), null, r.action);
});

test('activity: filtered by role pages; emails and phone numbers are masked', () => {
  const rows = [
    row({ detail: logDetail({ title: 'Call the printer 0812345678', status: ['todo', 'doing'] }) }),
    row({ action: 'board_item', detail: logDetail({ coll: 'decisions', op: 'create', title: 'Thermo I price' }) }),
    row({ action: 'board_item', detail: logDetail({ coll: 'meetings', op: 'update', title: 'Partner sync' }) }),
    row({ chat: 'direct', action: 'item_saved', detail: logDetail({ kind: 'note', title: 'mail pure@example.com' }) }),
    row({ chat: 'direct', action: 'ai:question', detail: 'secret question' }),
    row({ action: 'board_item', detail: logDetail({ coll: 'classes', op: 'create', title: 'Thermo I' }) }),
  ];
  const partner = visibleActivity(rows, PARTNER.pages);
  assert.equal(partner.length, 5);
  assert.ok(!flat(partner).includes('0812345678') && !flat(partner).includes('pure@example.com'));
  assert.match(flat(partner), /\[phone\]/);
  assert.match(flat(partner), /\[email\]/);
  assert.doesNotMatch(flat(partner), /secret question/);
  // The default Tutor role: no decisions, no notes (it may view meetings).
  const tutor = visibleActivity(rows, TUTOR.pages);
  assert.deepEqual(tutor.map((x) => x.page), ['tasks', 'meetings', 'classes']);
  // A role without the Meetings page sees no meeting rows either.
  const narrow = visibleActivity(rows, { ...TUTOR.pages, meetings: 'none' });
  assert.deepEqual(narrow.map((x) => x.page), ['tasks', 'classes']);
  assert.equal(visibleActivity(rows, PARTNER.pages, { max: 2 }).length, 2, 'the newest ones');
  assert.equal(visibleActivity(rows, {}).length, 0);
});

test('"activity" command: a card with who, what, when and where, without the AI', async () => {
  const w = await makeWorld();
  await w.team.createTasks([{ title: 'Marketing plan', owners: ['Kiak'], due: '2026-11-20' }], 'Jai');
  await w.dm('Kiak', 'blocked, waiting for the price list');
  w.setNow('2026-11-16T10:02:00Z');
  await w.dm('Kiak', 'unblocked');
  await w.dm('Kiak', 'marketing plan done');
  for (const word of ['activity', 'history', 'log', 'recent', 'updates', 'what happened', "what's new", 'What happened?']) assert.equal(command(word)?.cmd, 'activity', word);
  const r = await w.dm('Jai', 'activity');
  assert.equal(w.provider.calls.length, 0, 'no AI');
  assert.match(r[0].altText, /^What happened lately: Kiak marked "Marketing plan" done/);
  const s = flat(r);
  assert.match(s, /marked \\"Marketing plan\\" blocked: blocked, waiting for the price list/);
  assert.match(s, /unblocked \\"Marketing plan\\"/);
  assert.match(s, /Mon 16 Nov 17:02/, 'Bangkok time');
  assert.match(s, /in the LINE 1:1/);
  assert.ok(s.indexOf('done') < s.indexOf('unblocked'), 'newest first');
  // In the group: the same card (everyone here may see tasks).
  assert.match((await w.say('Best', 'activity'))[0].altText, /^What happened lately/);
});

test('"why is Kiak blocked?": the board change is logged with who and what, the AI gets it, and the answer is not the Team card', async () => {
  const w = await makeWorld();
  const [t] = await w.team.createTasks([{ title: 'Marketing plan', owners: ['Kiak'], due: '2026-11-20' }], 'Jai');
  const b = await serveBoard(w);
  try {
    await b.login('Ubest');
    w.setNow('2026-11-16T10:02:00Z');
    await b.call('/api/board/write', { method: 'POST', body: { op: 'update', path: `tasks/${t.id}`, data: { status: 'blocked' } } });
    await b.call('/api/board/write', { method: 'POST', body: { op: 'set', path: 'finance/f1', data: { date: '2026-11-16', type: 'expense', amount: 4321, note: 'Ads 98765' } } });
    await b.call('/api/board/write', { method: 'POST', body: { op: 'set', path: 'notes/n1', data: { title: 'Private', body: 'bank 123-4-56789-0' } } });
  } finally { b.close(); }
  const log = await w.db.recentLog();
  assert.ok(!flat(log).includes('4321') && !flat(log).includes('123-4-56789-0'), 'money and note bodies are never logged');
  assert.equal(log.filter((r) => r.chat === 'board').length, 1, 'finance and notes writes leave no row');

  w.bot.knowledge = async ({ pages }) => buildKnowledge((await w.store.snapshot()).docs, { today: '2026-11-16', pages });
  w.provider.next({ intent: 'team_status', answer: 'Best moved "Marketing plan" to Blocked on the board today at 17:02. No reason was recorded: ask Best.' });
  const r = await w.say('Jai', 'why Kiak got blocked, what happened');
  assert.equal(r[0].type, 'text', 'an answer, not the Team status card');
  assert.match(r[0].text, /Best moved/);
  const sent = w.provider.calls.at(-1).text;
  assert.match(sent, /RECENT ACTIVITY \(when \| who \| where \| what\), newest last:/);
  assert.match(sent, /Mon 16 Nov 17:02 \| Best \| board \| moved "Marketing plan" \(Kiak\) to Blocked, no reason given/);
  assert.match(sent, new RegExp(`${t.id} \\| Marketing plan \\| Kiak`), 'open tasks carry their id');
  assert.doesNotMatch(sent, /4321|98765|finance|ai:/i, 'never finance, never what people typed to the AI');
  // An explicit ask for the overview still gets the card.
  w.provider.next({ intent: 'team_status' });
  assert.equal((await w.say('Jai', 'how is everyone doing'))[0].type, 'flex');
});

test('prompt and schema: add_item, any-task updates, activity questions, what-can-you-do, a long calendar', () => {
  assert.ok(SCHEMA.properties.intent.enum.includes('add_item'));
  assert.ok(SCHEMA.required.includes('item'));
  assert.deepEqual(SCHEMA.properties.item.properties.kind.enum, ['meeting', 'class', 'decision', 'milestone', 'note', 'none']);
  for (const f of ['title', 'people', 'date_text', 'date', 'end_date_text', 'end_date', 'time_text', 'time', 'end_time', 'brand', 'state', 'detail']) assert.ok(SCHEMA.properties.item.required.includes(f), f);
  assert.ok(SCHEMA.properties.update.properties.action.enum.includes('assign'));
  assert.ok(SCHEMA.properties.update.required.includes('people'));
  assert.ok(CALENDAR_DAYS >= 45);
  const ctx = contextBlock({ today: '2026-11-16', sender: 'Jai', members: [], streams: [], tasks: [], milestones: [], activity: [] });
  assert.match(ctx, /2026-12-31 Thursday/, 'the calendar reaches 45+ days ahead');
  assert.match(ctx, /RECENT ACTIVITY[^\n]*\n\(nothing recorded yet\)/);
  const p = systemPrompt({ botName: 'Delta', chat: 'group' });
  assert.match(p, /intent add_item/);
  // Changed with the fix: the two prompt rules that disagreed ("RECENT ACTIVITY plus DATA" vs "ONLY from DATA
  // and KNOWLEDGE") are one rule now.
  assert.match(p, /RECENT ACTIVITY says who did it, when and where/);
  assert.match(p, /answer is never empty/);
  assert.match(p, /team_status = ONLY an explicit ask for the whole team overview/);
  assert.match(p, /concrete short list/);
  assert.match(p, /\(from the photo, not team data\)/);
  assert.match(p, /reply to it and tag you/);
});

// ---- B. times and ranges ------------------------------------------------------
test('parseTime: clock words in English and Thai; a bare number is never a time', () => {
  const cases = {
    '9 pm': '21:00', '9pm': '21:00', '21:00': '21:00', '9.30 pm': '21:30', noon: '12:00', '12 am': '00:00', '9 a.m.': '09:00',
    '3 ทุ่ม': '21:00', 'บ่าย 2': '14:00', '9 โมง': '09:00', 'บ่าย 2 โมงครึ่ง': '14:30', '5 โมงเย็น': '17:00', '๓ ทุ่ม': '21:00',
    'at 9': '', '10 Dec': '', '10/12': '', '9.30': '', 'I am Jai': '', '13 pm': '', '': '',
  };
  for (const [text, want] of Object.entries(cases)) assert.equal(parseTime(text), want, text);
  assert.deepEqual(parseTimes('9-11 pm'), ['21:00', '23:00']);
  assert.deepEqual(parseTimes('from 7 pm to 9 pm'), ['19:00', '21:00']);
  assert.deepEqual(parseTimes('19:00-21:00'), ['19:00', '21:00']);
  assert.deepEqual(parseTimes('11-1 pm'), ['11:00', '13:00']);
  assert.equal(parseTime(MEETING_ASK), '21:00');
  // "SAT" is the exam, never Saturday, with or without a time next to it.
  assert.equal(parseThaiDate('SAT mock at 9 pm', '2026-11-16'), null);
  assert.equal(parseTime('SAT mock at 9 pm'), '21:00');
  assert.equal(parseDateRange('SAT to sunday', '2026-11-16'), null);
});

test('parseDateRange: two days, never a guess', () => {
  const t = '2026-11-16';
  assert.deepEqual(parseDateRange('from 10 Dec to 11 Dec', t), { date: '2026-12-10', end: '2026-12-11' });
  assert.deepEqual(parseDateRange(MEETING_ASK, t), { date: '2026-12-10', end: '2026-12-11' });
  assert.deepEqual(parseDateRange('10-11 Dec', t), { date: '2026-12-10', end: '2026-12-11' });
  assert.deepEqual(parseDateRange('28 Dec to 2 Jan', t), { date: '2026-12-28', end: '2027-01-02' });
  assert.deepEqual(parseDateRange('friday until sunday', t), { date: '2026-11-20', end: '2026-11-22' });
  for (const s of ['10 Dec', 'add a meeting to plan the SAT launch on 10 Dec', 'move to friday', '9-11 pm on 10 Dec', '11 Dec to 10 Dec', '']) assert.equal(parseDateRange(s, t), null, s);
  assert.equal(formatWhen({ date: '2026-12-10', end: '2026-12-11', time: '21:00' }, t), 'Thu 10 Dec to Fri 11 Dec · 21:00');
  assert.equal(formatStamp('2026-12-02T10:02:00Z'), 'Wed 2 Dec 17:02');
});

// ---- B. adding things by typing ----------------------------------------------
test(`"${MEETING_ASK}": a draft card first, Save writes a planned meeting`, async () => {
  const w = await makeWorld();
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Meeting', people: ['@me', 'Jai', 'Kiakky'], date_text: '10 Dec', date: '2026-12-09', end_date_text: '11 Dec', end_date: '2026-12-13', time_text: '9 pm', time: '09:00' }) });
  const card = await w.say('Jai', MEETING_ASK);
  assert.match(card[0].altText, /^New meeting to confirm: Meeting · Thu 10 Dec to Fri 11 Dec · 21:00/, 'our parsers decide, not the AI dates');
  assert.match(flat(card), /Jai, Kiak"/, 'the sender, Jai and Kiak: once each');
  assert.equal(card.length, 1, 'nothing missing: no question');
  assert.equal((await docsOf(w, 'meetings')).length, 0, 'nothing saved before the tap');
  const kv = (await w.db.all('Kv')).find((r) => r.key.startsWith('item:'));
  const draft = JSON.parse(kv.value);
  assert.deepEqual([draft.people, draft.date, draft.end, draft.time], [['Jai', 'Kiak'], '2026-12-10', '2026-12-11', '21:00']);
  const labels = [];
  JSON.stringify(card, (k, v) => { if (v && v.type && v.label && k === 'action') labels.push(`${v.label}:${v.type}${v.mode ? ':' + v.mode : ''}`); return v; });
  assert.deepEqual(labels, ['Save:postback', 'Date:datetimepicker:date', 'Time:datetimepicker:time', 'People:postback', 'Cancel:postback']);

  const pushes = w.client.pushes.length;
  const saved = await w.tap('Kiak', postbacks(card).find((d) => d.startsWith('a=iok')), undefined, 'group');
  assert.match(saved[0].altText, /^Meeting saved: Meeting · Thu 10 Dec to Fri 11 Dec · 21:00/);
  const [m] = await docsOf(w, 'meetings');
  assert.equal(m.id, draft.id);
  assert.deepEqual(
    [m.title, m.date, m.end, m.time, m.end_time, m.attendees, m.status, m.notes, m.decisions, m.actions, m.source],
    ['Meeting', '2026-12-10', '2026-12-11', '21:00', '', 'Jai, Kiak', 'planned', '', '', '', 'line'],
  );
  assert.ok(m.created && m.updated);
  assert.equal(w.client.pushes.length, pushes, 'no pushes on save');
  assert.match(flat(await w.tap('Kiak', postbacks(card).find((d) => d.startsWith('a=iok')), undefined, 'group')), /already saved or cancelled/);
  assert.match(flat(await w.dm('Jai', 'activity')), /added the meeting \\"Meeting\\" \(Thu 10 Dec to Fri 11 Dec · 21:00\)/);
});

test('add_item: when the AI misses the date and time words, our parsers still read the message; Open board link on save', async () => {
  const w = await makeWorld();
  w.cfg.board.liffId = '2000000000-abcdefgh';
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Launch planning', people: ['@me', 'Kiak'] }) });
  const card = await w.dm('Best', 'make a meeting for me and Kiak from 10 Dec to 11 Dec at 9 pm about launch planning');
  assert.match(card[0].altText, /Launch planning · Thu 10 Dec to Fri 11 Dec · 21:00/);
  const saved = await w.tap('Best', postbacks(card).find((d) => d.startsWith('a=iok')));
  assert.match(flat(saved), /See it on the board: Meetings page/);
  assert.match(flat(saved), /https:\/\/liff\.line\.me\/2000000000-abcdefgh/);
  assert.equal((await docsOf(w, 'meetings'))[0].attendees, 'Best, Kiak');
});

test('add_item: an unknown person is listed and left out; a missing date and time are asked, never guessed', async () => {
  const w = await makeWorld();
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Pricing', people: ['Somchai', 'Kiak'], date: '2026-11-20', time: '10:00' }) });
  const r = await w.dm('Jai', 'set up a pricing meeting with Somchai and Kiak');
  assert.match(flat(r), /Somchai is not on the team list, so I left that name out/);
  assert.match(flat(r), /No date yet · pick one/, 'an AI date without date words is not used');
  assert.match(flat(r), /Which day is \\"Pricing\\"\?/);
  const data = postbacks(r);
  const ok = data.find((d) => d.startsWith('a=iok'));
  assert.match(flat(await w.tap('Jai', ok)), /Which day is/, 'Save without a day asks again');
  assert.equal((await docsOf(w, 'meetings')).length, 0);
  assert.match(flat(await w.tap('Jai', data.find((d) => d.startsWith('a=idt')), { date: '2026-11-10' })), /has passed/);
  const dated = await w.tap('Jai', data.find((d) => d.startsWith('a=idt')), { date: '2026-11-20' });
  assert.match(dated[0].altText, /Pricing · Fri 20 Nov$/);
  assert.match(flat(dated), /What time\?/);
  assert.deepEqual(dated.at(-1).quickReply.items.map((i) => i.action.label), ['Pick time', 'No time yet']);
  assert.equal(dated.at(-1).quickReply.items[0].action.mode, 'time');
  // "What time?" is asked once: Save now keeps "no time yet".
  const saved = await w.tap('Jai', ok);
  assert.match(saved[0].altText, /^Meeting saved: Pricing/);
  const [m] = await docsOf(w, 'meetings');
  assert.deepEqual([m.attendees, m.date, m.end, m.time, m.status], ['Kiak', '2026-11-20', '', '', 'planned']);
});

test('add_item: the Time, People and Cancel buttons; an unclear day is a question', async () => {
  const w = await makeWorld();
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Partner sync', people: ['Best'], date_text: 'next week', date: '2026-11-27' }) });
  const r = await w.dm('Jai', 'partner sync with Best next week');
  assert.match(flat(r), /Which day is \\"next week\\"\?/);
  const pick = postbacks(r).find((d) => d.startsWith('a=ids') && d.endsWith('2026-11-27'));
  const card = await w.tap('Jai', pick);
  assert.match(card[0].altText, /Fri 27 Nov/);
  const data = postbacks(card);
  const timed = await w.tap('Jai', data.find((d) => d.startsWith('a=itm')), { time: '19:30' });
  assert.match(timed[0].altText, /Fri 27 Nov · 19:30$/);
  assert.equal(timed.length, 1);
  const people = await w.tap('Jai', data.find((d) => d.startsWith('a=ipp')));
  assert.deepEqual(people[0].quickReply.items.map((i) => i.action.label), ['Jai', '✓ Best', 'Kiak', 'Whole team'], 'a meeting also offers the whole team');
  const toggled = await w.tap('Jai', postbacks(people).find((d) => d.includes('n=Kiak')));
  assert.match(flat(toggled), /Now: Best, Kiak/);
  assert.match(flat(await w.tap('Jai', data.find((d) => d.startsWith('a=ix')))), /Cancelled/);
  assert.match(flat(await w.tap('Jai', data.find((d) => d.startsWith('a=iok')))), /already saved or cancelled/);
  assert.equal((await docsOf(w, 'meetings')).length, 0);
});

test('add_item: a role that cannot edit the page is refused, at the start and at Save', async () => {
  const w = await makeWorld();
  await w.setRole('Kiak', 'tutor'); // Tutor: meetings view only, no decisions
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Tutor meetup', people: ['@me'], date_text: 'friday', time_text: '7 pm' }) });
  assert.match(flat(await w.dm('Kiak', 'meeting for me on friday 7 pm')), /Your role can't add meetings\. Ask a partner/);
  assert.ok(!(await w.db.all('Kv')).some((r) => r.key.startsWith('item:')), 'no draft');
  w.provider.next({ intent: 'add_item', item: item({ kind: 'decision', title: 'Max 12 students', state: 'agreed' }) });
  assert.match(flat(await w.say('Kiak', 'we decided max 12 students')), /Your role can't add decisions/);
  // A tutor may add a class (Classes: edit). A partner's draft tapped by a tutor is refused at Save.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Partner sync', people: ['@me'], date_text: 'friday', time_text: '7 pm' }) });
  const card = await w.say('Jai', 'partner sync for me friday 7 pm');
  assert.match(flat(await w.tap('Kiak', postbacks(card).find((d) => d.startsWith('a=iok')), undefined, 'group')), /Your role can't add meetings/);
  assert.equal((await docsOf(w, 'meetings')).length, 0);
});

test('add_item: class, decision, milestone and note are saved with the board\'s field names', async () => {
  const w = await makeWorld();
  await w.setRole('Kiak', 'tutor');
  // class: one tutor from the team list; hours from the two times; a tutor may add it
  w.provider.next({ intent: 'add_item', item: item({ kind: 'class', title: 'Thermodynamics I', people: ['Kiakky'], date_text: 'friday', time_text: '7 pm to 9 pm', brand: 'uni' }) });
  let card = await w.dm('Kiak', 'add a Thermodynamics I class on friday 7 pm to 9 pm, Kiakky teaches');
  assert.match(card[0].altText, /^New class to confirm: Thermodynamics I · Fri 20 Nov · 19:00–21:00/);
  assert.match(flat(card), /Tutor: Kiak/);
  await w.tap('Kiak', postbacks(card).find((d) => d.startsWith('a=iok')));
  const [c] = await docsOf(w, 'classes');
  assert.deepEqual([c.date, c.time, c.end, c.course, c.brand, c.tutor, c.hours, c.status, c.source], ['2026-11-20', '19:00', '21:00', 'Thermodynamics I', 'Uni', 'Kiak', 2, 'planned', 'line']);
  assert.match(flat(await w.dm('Kiak', 'my classes')), /Thermodynamics I/, 'the classes card reads it');

  // class with nobody named and no brand: tutor and brand are asked, not guessed
  w.provider.next({ intent: 'add_item', item: item({ kind: 'class', title: 'Study skills', people: ['Somchai'], date_text: 'friday', time_text: '10:00' }) });
  card = await w.dm('Jai', 'add a study skills class friday 10:00 with Somchai');
  assert.match(flat(card), /Who teaches \\"Study skills\\"\?/);
  const ok = postbacks(card).find((d) => d.startsWith('a=iok'));
  assert.match(flat(await w.tap('Jai', ok)), /Who teaches/);
  const brandQ = await w.tap('Jai', postbacks(card).find((d) => d.startsWith('a=ips') && d.includes('n=Best')));
  assert.match(flat(brandQ), /Uni or a LITE class\?/);
  await w.tap('Jai', postbacks(brandQ).find((d) => d.startsWith('a=ibr') && d.endsWith('v=LITE')));
  await w.tap('Jai', ok);
  const study = (await docsOf(w, 'classes')).find((x) => x.course === 'Study skills');
  assert.deepEqual([study.tutor, study.brand, study.time, study.end, study.hours], ['Best', 'LITE', '10:00', '', '']);

  // decision: open unless the message says agreed; the day is "decide by"
  w.provider.next({ intent: 'add_item', item: item({ kind: 'decision', title: 'Thermo I price', people: ['Best'], date_text: 'friday', state: 'open' }) });
  card = await w.say('Jai', 'add a decision: Thermo I price, Best decides by friday');
  assert.match(flat(card), /Decide by Fri 20 Nov/);
  await w.tap('Jai', postbacks(card).find((d) => d.startsWith('a=iok')), undefined, 'group');
  w.provider.next({ intent: 'add_item', item: item({ kind: 'decision', title: 'Max 12 students per group', state: 'agreed' }) });
  await w.tap('Jai', postbacks(await w.dm('Jai', 'we decided max 12 students per group')).find((d) => d.startsWith('a=iok')));
  const ds = await docsOf(w, 'decisions');
  const price = ds.find((d) => d.title === 'Thermo I price');
  assert.deepEqual([price.area, price.status, price.owner, price.due, price.outcome, price.source], ['', 'open', 'Best', '2026-11-20', '', 'line']);
  assert.equal(ds.find((d) => d.title.startsWith('Max 12')).status, 'agreed');
  assert.match(flat(await w.dm('Jai', 'decisions')), /Thermo I price/);

  // milestone: needs a day; lands in the Milestones tab
  w.provider.next({ intent: 'add_item', item: item({ kind: 'milestone', title: 'Brand launch', date_text: '15 Dec' }) });
  card = await w.dm('Jai', 'milestone: brand launch on 15 Dec');
  await w.tap('Jai', postbacks(card).find((d) => d.startsWith('a=iok')));
  const ms = await w.team.milestones();
  assert.deepEqual([ms[0].title, ms[0].date, ms[0].stream, ms[0].done], ['Brand launch', '2026-12-15', 'Both', false]);

  // note: title and body
  w.provider.next({ intent: 'add_item', item: item({ kind: 'note', title: 'Printer', detail: 'The printer wants files as PDF' }) });
  card = await w.dm('Jai', 'note: the printer wants files as PDF');
  assert.equal(card.length, 1);
  await w.tap('Jai', postbacks(card).find((d) => d.startsWith('a=iok')));
  const [n] = await docsOf(w, 'notes');
  assert.deepEqual([n.title, n.body], ['Printer', 'The printer wants files as PDF']);
  // nothing clear to add: ask, save nothing
  w.provider.next({ intent: 'add_item', item: item({ kind: 'decision' }), clarify: 'What did you decide?' });
  assert.match(flat(await w.dm('Jai', 'add a decision')), /What did you decide\?/);
});

// ---- B5. planned meetings in LINE --------------------------------------------
const plan = (w, id, data) => w.store.write({ op: 'set', path: `meetings/${id}`, data: { title: 'Partner sync', date: '2026-11-16', time: '19:00', attendees: 'Kiak, Best', status: 'planned', notes: '', ...data } });

test('"meetings": planned meetings in the next 14 days; held meetings and far ones are left out', async () => {
  const w = await makeWorld();
  await plan(w, 'a', { title: 'Partner sync', date: '2026-11-18' });
  await plan(w, 'b', { title: 'Tutor camp', date: '2026-11-14', end: '2026-11-17', time: '', attendees: '' });
  await plan(w, 'c', { title: 'Far away', date: '2026-12-20' });
  await plan(w, 'd', { title: 'Old notes', date: '2026-11-17', status: undefined });
  for (const word of ['meetings', 'upcoming meetings', 'my meetings', 'next meeting']) assert.equal(command(word)?.cmd, 'meetings', word);
  assert.equal(command('meeting').cmd, 'meeting', 'the notes flow keeps its word');
  const r = await w.say('Jai', 'meetings');
  assert.equal(w.provider.calls.length, 0);
  assert.match(r[0].altText, /^Meetings · next 14 days: Tutor camp Sat 14 Nov to Tue 17 Nov, Partner sync Wed 18 Nov · 19:00$/);
  assert.doesNotMatch(flat(r), /Far away|Old notes/);
  // Changed with the fix: a meeting with nobody listed used to count as "for everyone".
  assert.match(flat(r), /Nobody picked yet/, 'the team-wide list says nobody is picked (not "Everyone")');
  assert.doesNotMatch(flat(r), /Everyone/);
  const mine = await w.dm('Jai', 'my meetings');
  assert.match(mine[0].altText, /Jai's meetings · 14 days: You have no meetings/, 'nobody picked yet is in nobody\'s personal list');
  assert.doesNotMatch(flat(mine), /Partner sync|Tutor camp/);
  const kiak = await w.dm('Kiak', 'my meetings');
  assert.match(kiak[0].altText, /Kiak's meetings · 14 days: Partner sync/);
  assert.doesNotMatch(flat(kiak), /Tutor camp/);
  const members = await w.team.members();
  for (const m of members) assert.equal(isFor({ attendees: '' }, m), false, `${m.nickname}: nobody listed matches nobody`);
  assert.equal(isFor({ attendees: 'Kiakky, Best' }, members.find((m) => m.nickname === 'Kiak')), true, 'an alias still matches');
  assert.equal(isFor({ attendees: 'Kiakky, Best' }, members.find((m) => m.nickname === 'Jai')), false);
  assert.deepEqual(plannedMeetings((await w.store.snapshot()).docs, '2026-11-18', '2026-11-18').map((m) => m.id), ['a']);
});

test('planned meetings: in the 08:00 DM for attendees, the Monday post, the "today" card and the AI knowledge', async () => {
  const w = await makeWorld();
  await plan(w, 'a', {});
  await plan(w, 'b', { title: 'Camp review', date: '2026-11-19', time: '', attendees: 'Jai' });
  await w.scheduler.tick({ now: new Date('2026-11-16T01:30:00Z'), force: 'morning' });
  const to = w.client.pushes.map((p) => p.to).sort();
  assert.deepEqual(to, ['Ubest', 'Ukiak'], 'only the people in today\'s meeting (it is a reason to send the DM)');
  assert.match(flat(w.client.pushes[0]), /Meetings today/);
  assert.match(flat(w.client.pushes[0]), /19:00 · Partner sync/);
  w.client.pushes.length = 0;
  await w.scheduler.tick({ now: new Date('2026-11-16T02:30:00Z'), force: 'monday' });
  const mon = flat(w.client.pushes.find((p) => p.to === 'Cteam'));
  assert.match(mon, /Meetings this week/);
  assert.match(mon, /Mon 16 Nov · 19:00 · Partner sync · Kiak, Best/);
  assert.match(mon, /Thu 19 Nov · Camp review · Jai/);
  assert.match(flat(await w.dm('Kiak', 'today')), /Meetings today/);
  assert.doesNotMatch(flat(await w.dm('Jai', 'today')), /Meetings today/);
  const docs = (await w.store.snapshot()).docs;
  const k = buildKnowledge(docs, { today: '2026-11-16', pages: PARTNER.pages });
  assert.match(k, /Upcoming meetings, planned \(2\):\n- 2026-11-16 19:00 Partner sync · attendees: Kiak, Best\n- 2026-11-19 \(no time yet\) Camp review · attendees: Jai/);
  assert.doesNotMatch(buildKnowledge(docs, { today: '2026-11-16', pages: { ...TUTOR.pages, meetings: 'none' } }), /Partner sync/);
});

// ---- B6. any task -------------------------------------------------------------
test('update someone else\'s task: creator or admin, after a confirm card; others are refused', async () => {
  const w = await makeWorld();
  await w.setRole('Kiak', 'tutor');
  const [flyer, plan2] = await w.team.createTasks([
    { title: 'SAT flyer', owners: ['Kiak'], due: '2026-11-20' },
    { title: 'Marketing plan', owners: ['Best'], due: '2026-11-25' },
  ], 'Jai');
  const upd = (o) => ({ intent: 'update_task', update: { task_id: '', action: 'none', date_text: '', date: '', reason: '', people: [], ...o } });

  w.provider.next(upd({ task_id: flyer.id, action: 'done' }));
  const ask = await w.say('Jai', "mark Kiak's flyer as finished");
  assert.match(ask[0].altText, /^Mark "SAT flyer" \(Kiak\) done\?$/);
  assert.deepEqual(postbacks(ask).map((d) => d.slice(0, 4)), ['a=uy', 'a=un']);
  assert.equal((await w.team.task(flyer.id)).status, 'todo', 'nothing changes before Yes');
  const yes = postbacks(ask)[0];
  assert.match(flat(await w.tap('Kiak', postbacks(ask)[1], undefined, 'group')), /nothing changed/);
  assert.match(flat(await w.tap('Jai', yes, undefined, 'group')), /already answered/);

  w.provider.next(upd({ task_id: flyer.id, action: 'done' }));
  const again = await w.dm('Jai', "mark Kiak's flyer as finished");
  assert.match((await w.tap('Jai', postbacks(again)[0]))[0].altText, /^✓ Done: SAT flyer/);
  assert.equal((await w.team.task(flyer.id)).status, 'done');

  // Not the owner, the creator or an admin: refused, in the group and in 1:1, with no card.
  for (const where of ['say', 'dm']) {
    w.provider.next(upd({ task_id: plan2.id, action: 'done' }));
    const no = await w[where]('Kiak', 'the marketing plan is finished');
    assert.match(flat(no), /This isn't your task\. The owner or an admin can update it\./);
  }
  assert.equal((await w.team.task(plan2.id)).status, 'todo');

  // Own task in the group: straight away, as in 1:1.
  w.provider.next(upd({ task_id: plan2.id, action: 'postpone', date_text: 'next friday', date: '2026-11-27' }));
  assert.match((await w.say('Best', 'push my marketing plan to next friday'))[0].altText, /^📅 Moved: Marketing plan/);
  assert.equal((await w.team.task(plan2.id)).due, '2026-11-27');

  // Unclear which task: ask, never guess.
  w.provider.next(upd({ action: 'done' }));
  assert.match(flat(await w.dm('Jai', 'that one is finished')), /Which task is done\?/);
});

test('assign by typing: people from the team list, a confirm card, then the new owner gets the usual DM', async () => {
  const w = await makeWorld();
  const [flyer] = await w.team.createTasks([{ title: 'SAT flyer', owners: ['Kiak'], due: '2026-11-20' }], 'Jai');
  const upd = (o) => ({ intent: 'update_task', update: { task_id: flyer.id, action: 'assign', date_text: '', date: '', reason: '', people: [], ...o } });
  w.provider.next(upd({ people: ['Somchai'] }));
  assert.match(flat(await w.say('Jai', 'give the flyer to Somchai')), /Somchai is not on the team list\. Who should take \\"SAT flyer\\"\?/);
  w.provider.next(upd({ people: ['Best'] }));
  const ask = await w.say('Jai', 'give the flyer to Best');
  assert.match(ask[0].altText, /^Give "SAT flyer" to Best\? Now: Kiak\.$/);
  assert.equal((await w.team.task(flyer.id)).owner, 'Kiak');
  w.client.pushes.length = 0;
  const done = await w.tap('Jai', postbacks(ask)[0], undefined, 'group');
  assert.match(done[0].altText, /^👤 Handed over: SAT flyer · Now with Best/);
  assert.equal((await w.team.task(flyer.id)).owner, 'Best');
  assert.deepEqual(w.client.pushes.map((p) => p.to), ['Ubest']);
  assert.match(flat(await w.dm('Jai', 'activity')), /gave \\"SAT flyer\\" to Best \(was Kiak\)/);
});

// ---- B7. a photo someone replied to ---------------------------------------------
const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(64, 1)]);
const ask = (w, who, text, { quoted, where = 'direct', mention = true } = {}) => w.bot.handle({
  type: 'message', replyToken: 'r',
  source: where === 'group' ? { type: 'group', groupId: w.group, userId: w.uid[who] } : { type: 'user', userId: w.uid[who] },
  message: {
    type: 'text', text: where === 'group' && mention ? `@Delta ${text}` : text, quotedMessageId: quoted,
    mention: where === 'group' && mention ? { mentionees: [{ index: 0, length: 6, isSelf: true, type: 'user' }] } : undefined,
  },
}).then(() => w.client.lastReply());

test('quoted photo: attached to the same AI call when Delta is asked; any failure carries on without it', async () => {
  const w = await makeWorld();
  w.client.content = { q1: JPEG, q2: new Error('gone'), q3: Buffer.from('just some text bytes'), q4: Buffer.concat([JPEG, Buffer.alloc(4 * 1024 * 1024)]) };
  assert.equal(imageMime(JPEG), 'image/jpeg');
  w.provider.next({ intent: 'question', answer: 'A whiteboard with the Thermo I schedule. (from the photo, not team data)' });
  const r = await ask(w, 'Jai', 'what do you see', { quoted: 'q1', where: 'group' });
  assert.match(flat(r), /from the photo, not team data/);
  assert.equal(w.provider.calls.length, 1, 'one AI call, not two');
  const call = w.provider.calls[0];
  const images = call.parts.filter((p) => p.inlineData);
  assert.equal(images.length, 1);
  assert.deepEqual([images[0].inlineData.mimeType, images[0].inlineData.data], ['image/jpeg', JPEG.toString('base64')]);
  assert.match(call.text, /QUOTED PHOTO: attached/);

  for (const quoted of ['q2', 'q3', 'q4', undefined]) {
    w.provider.next({ intent: 'other', answer: 'Reply to a photo and tag me, then I can look at it.' });
    const out = await ask(w, 'Jai', 'what do you see', { quoted });
    assert.match(flat(out), /Reply to a photo/, String(quoted));
    const last = w.provider.calls.at(-1);
    assert.equal(last.parts.filter((p) => p.inlineData).length, 0, `${quoted}: nothing attached`);
    assert.doesNotMatch(last.text, /QUOTED PHOTO/);
  }
  // Group chatter without @Delta, and commands, never fetch the photo.
  const fetched = w.client.contentCalls;
  const calls = w.provider.calls.length;
  await ask(w, 'Best', 'nice photo', { quoted: 'q1', where: 'group', mention: false });
  await ask(w, 'Best', 'my tasks', { quoted: 'q1' });
  assert.equal(w.client.contentCalls, fetched);
  assert.equal(w.provider.calls.length, calls);
});

// ---- A6. the board's activity feed ------------------------------------------------
test('GET /api/board/activity: signed-in members only, newest first, filtered by role, no LINE ids', async () => {
  const w = await makeWorld();
  await w.setRole('Kiak', 'tutor');
  const [t] = await w.team.createTasks([{ title: 'Marketing plan', owners: ['Kiak'], due: '2026-11-20' }], 'Jai');
  const b = await serveBoard(w);
  try {
    assert.equal((await b.call('/api/board/activity')).status, 401);
    await b.login('Ubest');
    const post = (body) => b.call('/api/board/write', { method: 'POST', body });
    await post({ op: 'set', path: 'tasks/new1', data: { title: 'Price list', owner: 'Jai', due: '2026-11-21', notify: false } });
    await post({ op: 'update', path: `tasks/${t.id}`, data: { status: 'blocked', blocker: 'Waiting for the price list' } });
    await post({ op: 'set', path: 'decisions/d1', data: { title: 'Thermo I price', status: 'open' } });
    await post({ op: 'set', path: 'meetings/m1', data: { title: 'Partner sync', date: '2026-11-18', status: 'planned' } });
    await post({ op: 'update', path: 'meetings/m1', data: { time: '19:00' } });
    await post({ op: 'set', path: 'classes/c1', data: { course: 'Thermodynamics I', date: '2026-11-20', tutor: 'Kiak' } });
    await post({ op: 'set', path: 'milestones/ms1', data: { title: 'Brand launch', date: '2026-12-15' } });
    await post({ op: 'set', path: 'finance/f1', data: { amount: 4321, note: 'Ads' } });
    await post({ op: 'delete', path: 'tasks/new1' });
    await w.dm('Kiak', 'unblocked');
    w.provider.next({ intent: 'question', answer: 'ok' });
    await w.dm('Jai', 'who is Ukiak 0812345678');

    b.raw.length = 0;
    const partner = (await b.call('/api/board/activity')).json.items;
    assert.deepEqual(Object.keys(partner[0]).sort(), ['at', 'page', 'text', 'where', 'who']);
    assert.deepEqual(partner.map((x) => `${x.who} · ${x.where} · ${x.text}`), [
      'Kiak · LINE 1:1 · unblocked "Marketing plan"',
      'Best · board · deleted the task "Price list"',
      'Best · board · added the milestone "Brand launch"',
      'Best · board · added the class "Thermodynamics I"',
      'Best · board · edited the meeting "Partner sync"',
      'Best · board · added the meeting "Partner sync"',
      'Best · board · added the decision "Thermo I price"',
      'Best · board · moved "Marketing plan" (Kiak) to Blocked: Waiting for the price list',
      'Best · board · added the task "Price list" for Jai, due Sat 21 Nov',
    ]);
    await b.login('Ukiak');
    const tutor = (await b.call('/api/board/activity')).json.items;
    assert.ok(tutor.length && tutor.every((x) => x.page !== 'decisions'), 'a tutor never gets decision rows');
    assert.doesNotMatch(flat(tutor), /Thermo I price/);
    const all = b.raw.join('\n');
    assert.doesNotMatch(all, /Ukiak|Ubest|Ujai|Cteam|0812345678|4321/, 'no LINE ids, nothing typed to the AI, no money');
  } finally { b.close(); }
});

// ---- "Nobody picked yet" is not "the whole team" --------------------------------
test('add_item meeting: with nobody on the list it asks "Who is in it?"; Save waits; "Whole team" fills in everyone by name', async () => {
  const w = await makeWorld();
  // Every named person is unknown: they are left out, and the people are asked.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Pricing', people: ['Somchai', 'Nong'], date_text: '18 Nov', time_text: '7 pm' }) });
  const r = await w.dm('Jai', 'plan a pricing meeting with Somchai and Nong on 18 Nov at 7 pm');
  assert.match(flat(r), /Somchai, Nong are not on the team list, so I left them out/);
  assert.match(flat(r), /Missing info/);
  assert.doesNotMatch(flat(r), /Ready ✓/);
  assert.match(flat(r), /Who is in it\? Pick people/);
  assert.match(r.at(-1).text, /^Who is in it\?/);
  assert.deepEqual(r.at(-1).quickReply.items.map((i) => i.action.label), ['Jai', 'Best', 'Kiak', 'Whole team']);
  const data = postbacks(r);
  const save = data.find((d) => d.startsWith('a=iok'));
  // Save with nobody: asked again, nothing written.
  const again = await w.tap('Jai', save);
  assert.match(again.at(-1).text, /^Who is in it\?/);
  assert.equal((await docsOf(w, 'meetings')).length, 0);
  // "Whole team": every current member, by name.
  const whole = await w.tap('Jai', data.find((d) => d.startsWith('a=ipa')));
  assert.match(flat(whole), /Ready ✓/);
  assert.match(flat(whole), /Jai, Best, Kiak/);
  assert.equal(whole.length, 1, 'day and time were given: nothing left to ask');
  const saved = await w.tap('Jai', save);
  assert.match(saved[0].altText, /^Meeting saved: Pricing · Wed 18 Nov · 19:00/);
  assert.equal((await docsOf(w, 'meetings'))[0].attendees, 'Jai, Best, Kiak');
  assert.equal(w.provider.calls.length, 1, 'no AI for the buttons');
  assert.equal(w.client.pushes.length, 0, 'and no push');
});

test('add_item meeting: nobody named at all, or everyone unticked, is asked too; the Whole team button is role- and chat-checked', async () => {
  const w = await makeWorld();
  w.provider.next({ intent: 'add_item', item: item({ kind: 'meeting', title: 'Launch', people: [], date_text: '18 Nov', time_text: '7 pm' }) });
  const r = await w.say('Jai', 'plan a meeting about launch on 18 Nov at 7 pm');
  assert.match(r.at(-1).text, /^Who is in it\?/);
  const data = postbacks(r);
  const whole = data.find((d) => d.startsWith('a=ipa'));
  // Another chat, and a role that can't add meetings: refused, the draft is unchanged.
  assert.match(flat(await w.tap('Jai', whole)), /already saved or cancelled/, 'not from the 1:1 chat');
  await w.setRole('Kiak', 'tutor');
  assert.match(flat(await w.tap('Kiak', whole, undefined, 'group')), /Your role can't add meetings/);
  const id = new URLSearchParams(whole).get('k');
  assert.deepEqual((await w.db.kvGet('item:' + id)).people, []);
  // Pick one person, untick them again, then Save: asked, not saved.
  await w.tap('Jai', data.find((d) => d.startsWith('a=ips') && d.includes('n=Best')), undefined, 'group');
  const none = await w.tap('Jai', data.find((d) => d.startsWith('a=ips') && d.includes('n=Best')), undefined, 'group');
  assert.match(none.at(-1).text, /^Nobody yet \(tap to add\)/);
  assert.doesNotMatch(flat(none), /Now: -/);
  const asked = await w.tap('Jai', data.find((d) => d.startsWith('a=iok')), undefined, 'group');
  assert.match(asked.at(-1).text, /^Who is in it\?/);
  assert.equal((await docsOf(w, 'meetings')).length, 0);
  // A class's picker has no "Whole team"; a decision can still be saved with nobody named.
  w.provider.next({ intent: 'add_item', item: item({ kind: 'decision', title: 'Max 12 students', state: 'agreed' }) });
  const dec = await w.dm('Jai', 'we decided max 12 students per group');
  assert.match(flat(dec), /Ready ✓/);
  assert.doesNotMatch(flat(await w.tap('Jai', postbacks(dec).find((d) => d.startsWith('a=ipp')))), /Whole team/);
  assert.equal(w.provider.calls.length, 2);
  assert.equal(w.client.pushes.length, 0);
});

test('a planned meeting with no attendees (as the board may save it): in nobody\'s 08:00 DM or "today", still in "meetings" and the Monday post', async () => {
  const w = await makeWorld();
  await plan(w, 'bd1', { title: 'No people sync', attendees: '' });
  await w.scheduler.tick({ now: new Date('2026-11-16T01:30:00Z'), force: 'morning' });
  assert.equal(w.client.pushes.length, 0, 'no push for anyone');
  for (const who of ['Jai', 'Best', 'Kiak']) {
    assert.doesNotMatch(flat(await w.dm(who, 'today')), /No people sync/);
    assert.doesNotMatch(flat(await w.dm(who, 'my meetings')), /No people sync/);
  }
  const all = await w.dm('Jai', 'meetings');
  assert.match(flat(all), /No people sync/);
  assert.match(flat(all), /Nobody picked yet/);
  await w.scheduler.tick({ now: new Date('2026-11-16T02:30:00Z'), force: 'monday' });
  assert.match(flat(w.client.pushes.find((p) => p.to === 'Cteam')), /Mon 16 Nov · 19:00 · No people sync · nobody picked yet/);
  // With a name it is that person's again (control).
  await plan(w, 'bd1', { title: 'No people sync', attendees: 'Jai' });
  w.client.pushes.length = 0;
  await w.scheduler.tick({ now: new Date('2026-11-16T01:40:00Z'), force: 'morning' });
  assert.deepEqual(w.client.pushes.map((p) => p.to), ['Ujai']);
});

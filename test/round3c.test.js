// Third review round (part C, the outside reviewer's check of parts A and B): phone numbers next to
// money words, IGCSE code lists, 11-digit mobiles, the push cost when LINE can't count, group cards
// by page, history questions vs. real requests, questions that must not change a task, and more
// never-guess guards (meeting days, negations, topic times, "US", reversed times, pay numbers).
// Clock: Thu 3 Dec 2026, 09:00 Bangkok. Pay bands here are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat, postbacks } from './helpers.js';
import { scrub, maskForGroup } from '../src/privacy.js';
import { parsePay } from '../src/rules.js';

const NOW = new Date('2026-12-03T02:00:00Z');

// ---------------------------------------------------------------- the mask
test('mask: a phone number next to a money word or sign is still a phone number', () => {
  const masked = {
    'โอน 500 บาท 0812345678': 'โอน 500 บาท [phone]',
    'pay 500 baht 0812345678 (promptpay)': 'pay 500 baht [phone] (promptpay)',
    'PromptPay 0812345678 ฿': 'PromptPay [phone] ฿',
    'deposit ฿0812345678': 'deposit ฿[phone]',
    '0812345678 บาท': '[phone] บาท',
    '0812345678 baht': '[phone] baht',
    '$0812345678': '$[phone]',
    'EUR 0812345678': 'EUR [phone]',
    'thb 0812345678': 'thb [phone]',
    '66812345678 baht': '[phone] baht',
    'call Pure USD 2025550100': 'call Pure USD [phone]',
  };
  for (const [s, want] of Object.entries(masked)) assert.equal(scrub(s), want, s);
  const group = maskForGroup([{ type: 'text', text: 'โอน 500 บาท 0812345678' }]);
  assert.equal(group[0].text, 'โอน 500 บาท [phone]');
  // Amounts stay amounts.
  for (const s of ['THB 123456789', '฿123456789', '$1234567890', 'USD 1234567890', '฿2500000000', '123,456,789 baht', 'THB 15000'])
    assert.equal(scrub(s), s, `money: ${s}`);
});

test('mask: IGCSE paper code lists and 4-digit lists stay whole', () => {
  for (const s of ['IGCSE 0580 0606 0620', 'codes 0478 0417 0455', '0580 0606 0620 0625', '0800 0915 1032', 'papers 0580, 0606 and 0620'])
    assert.equal(scrub(s), s, `unchanged: ${s}`);
  // Real domestic numbers with a leading 0 are still masked.
  for (const s of ['020 7946 0958', '(020) 7946 0958', '0161 496 0000']) assert.equal(scrub(`call ${s} now`), 'call [phone] now', s);
});

test('mask: 11-digit mobiles with or without groups (UK 07…, China 1…)', () => {
  for (const s of ['07700900123', '13800138000', '07700 900123', '138 0013 8000', '07700-900123'])
    assert.equal(scrub(`call ${s} now`), 'call [phone] now', s);
  for (const s of ['SAT 140 1500 1550', '150 1450 1500', 'ids 12345678901234']) assert.equal(scrub(s), s, `unchanged: ${s}`);
});

// ---------------------------------------------------------------- the push budget
test('push budget: LINE down, no count cached, a small team: a group push still costs at least 5', async () => {
  const w = await makeWorld({ now: NOW }); // a team of 3
  w.client.getGroupMemberCount = async () => { throw new Error('down'); };
  assert.ok(await w.line.recipients('Cgroup') >= 5, 'people not on the Members tab may be in the group');
});

// ---------------------------------------------------------------- the pay command
test('pay: a clock time, "x 2", "1h30", "or" and a label said twice never fill a field by guess', async () => {
  const p = (s) => { const r = parsePay(s); return [r.students, r.hours, r.price]; };
  assert.deepEqual(p('pay 10 students 2h 300 at 7pm'), [10, 2, 300], 'a clock time is not a price');
  assert.deepEqual(p('pay 10 students 2h 300 at 7 pm'), [10, 2, 300]);
  assert.deepEqual(p('pay 10 students 2h at 300 from 19:00'), [10, 2, 300]);
  assert.deepEqual(p('pay 10 students 10h 300 x 2'), [10, 10, null], '"x 2" after a bare 300: which is the price? asked');
  assert.deepEqual(p('pay 10 students 1h30 at 300'), [10, 1.5, 300], '1h30 is an hour and a half');
  assert.deepEqual(p('pay 10 students 1h 30m at 300'), [10, 1.5, 300]);
  assert.deepEqual(p('pay 10 students 10h price 300 or 350'), [10, 10, null]);
  assert.deepEqual(p('pay 10 or 12 students 10h 300'), [null, 10, null], 'two gaps, one bare number: asked');
  assert.deepEqual(p('pay 10 students 10h 300 baht 350 baht'), [10, 10, null]);
  assert.deepEqual(p('pay 5 students 2h 300 baht, 4 students 2h 300 baht'), [null, 2, 300], 'two groups: the students are asked');
  // Still read as before.
  for (const [s, want] of [['pay 10 students 10h 300', [10, 10, 300]], ['pay 6 students 2h x300', [6, 2, 300]], ['pay 6 students 2h at 300', [6, 2, 300]],
    ['pay 10 10 300', [10, 10, 300]], ['pay 6 students 2h 300 baht', [6, 2, 300]], ['pay 6 students 1.5h 300', [6, 1.5, 300]]]) assert.deepEqual(p(s), want, s);

  const w = await makeWorld({ now: NOW });
  await w.store.write({ op: 'set', path: 'settings/pay', data: { bands: [{ from: 1, to: null, tutor: 50 }] } });
  let r = flat(await w.dm('Kiak', 'pay 10 students 2h 300 at 7pm'));
  assert.match(r, /THB 3,000/, 'priced at 300, not 7');
  r = flat(await w.dm('Kiak', 'pay 10 students 10h 300 x 2'));
  assert.match(r, /I need the price/);
});

test('pay: zero or a negative amount is said as the problem, not asked as missing', async () => {
  const w = await makeWorld({ now: NOW });
  await w.store.write({ op: 'set', path: 'settings/pay', data: { bands: [{ from: 1, to: null, tutor: 50 }] } });
  const r = await w.dm('Kiak', 'pay 10 students -10h 300');
  assert.match(r[0].text, /^The hours must be more than 0\. e\.g\. "pay 10 students 10h 300"/);
  assert.equal(w.provider.calls.length, 0, 'no AI');
});

// ---------------------------------------------------------------- history questions vs. real requests
const ct = (tasks) => ({ intent: 'create_tasks', tasks });
const item = (o) => ({ intent: 'add_item', item: { kind: 'none', title: '', people: [], date_text: '', date: '', end_date_text: '', end_date: '', time_text: '', time: '', end_time: '', brand: '', state: '', detail: '', ...o } });
const upd = (o) => ({ intent: 'update_task', update: { task_id: '', candidates: [], action: 'none', date_text: '', date: '', reason: '', people: [], ...o } });
const task = (o) => ({ owners: ['Kiak'], due_text: 'Friday', due_date: '2026-12-04', stream: 'Uni', priority: 'med', ...o });
const kv = async (w, pre) => (await w.db.all('Kv')).filter((r) => r.key.startsWith(pre)).map((r) => JSON.parse(r.value));
const lastItem = async (w) => (await kv(w, 'item:')).sort((a, b) => a.created - b.created).at(-1);

test('history: "who booked" / "what happened" inside a request is not a history question', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next(ct([task({ title: 'Call the parents who booked the trial' })]));
  let r = await w.say('Jai', 'Kiak: call the parents who booked the trial, due Friday');
  assert.match(r[0].altText, /^New task to confirm/, flat(r).slice(0, 200));
  w.provider.next(ct([task({ title: 'Write up what happened at the open day' })]));
  r = await w.dm('Jai', 'add task: Kiak writes up what happened at the open day, due Friday');
  assert.match(r[0].altText, /^New task to confirm/);
  w.provider.next(ct([task({ title: 'Email students who signed up', owners: ['Best'] })]));
  r = await w.dm('Jai', 'Best to email the students who signed up, by Friday');
  assert.match(r[0].altText, /^New task to confirm/);
  w.provider.next(item({ kind: 'meeting', title: 'Sign-up review', people: ['@me', 'Kiak'], date_text: '10 Dec', date: '2026-12-10', time_text: '9 pm', time: '21:00' }));
  r = await w.dm('Jai', 'make a meeting for me and Kiak on 10 Dec at 9 pm to review who signed up');
  const d = await lastItem(w);
  assert.equal(d?.kind, 'meeting', flat(r).slice(0, 200));
  assert.equal(d.date, '2026-12-10');
  // Real history questions still are.
  const [t] = await w.team.createTasks([{ title: 'Sample worksheet', owners: ['Kiak'], due: '2026-12-05' }], 'Jai');
  w.provider.next(upd({ task_id: t.id, action: 'done' }));
  r = await w.dm('Jai', 'Kiak, who marked the sample worksheet done?');
  assert.equal((await w.team.task(t.id)).status, 'todo', 'never marked done');
  w.provider.next(upd({ task_id: t.id, action: 'done' }));
  r = await w.dm('Jai', 'so did Kiak finish the sample worksheet');
  assert.equal((await w.team.task(t.id)).status, 'todo');
});

test('a question never changes a task by itself: the Yes / Cancel card is shown', async () => {
  const w = await makeWorld({ now: NOW });
  const [t] = await w.team.createTasks([{ title: 'Flyer draft', owners: ['Best'], due: '2026-12-05' }], 'Best');
  for (const q of ['have I finished the flyer draft?', 'so did I finish the flyer draft?', 'is the flyer draft done?', 'flyer draft เสร็จหรือยัง', 'เมื่อไหร่ flyer draft เสร็จ']) {
    w.provider.next(upd({ task_id: t.id, action: 'done' }));
    const r = await w.dm('Best', q);
    assert.equal((await w.team.task(t.id)).status, 'todo', `not done by: ${q}`);
    assert.doesNotMatch(flat(r), /✓ Done/, q);
  }
  w.provider.next(upd({ task_id: t.id, action: 'postpone', date_text: 'Friday', date: '2026-12-04' }));
  let r = await w.dm('Best', 'has the flyer draft been moved to Friday?');
  assert.equal((await w.team.task(t.id)).due, '2026-12-05', 'not moved');
  // The card offers it: Yes does it.
  w.provider.next(upd({ task_id: t.id, action: 'done' }));
  r = await w.dm('Best', 'is the flyer draft done?');
  assert.equal(r[0].altText, 'Mark "Flyer draft" (Best) done?');
  assert.match(flat(r), /Now: To do/);
  await w.tap('Best', postbacks(r).find((d) => d.startsWith('a=uy')));
  assert.equal((await w.team.task(t.id)).status, 'done');
  // A plain update still works at once.
  const [t2] = await w.team.createTasks([{ title: 'Poster', owners: ['Best'], due: '2026-12-05' }], 'Best');
  w.provider.next(upd({ task_id: t2.id, action: 'done' }));
  await w.dm('Best', 'the poster for the open day is finished, mark it off');
  assert.equal((await w.team.task(t2.id)).status, 'done');
});

// ---------------------------------------------------------------- meeting minutes: the day, people, action dues
const mt = (o) => ({ is_meeting: true, title: 'Prep', date_text: '', attendees: [], summary: 's', decisions: [], action_items: [], open_questions: [], ...o });
const lastMeeting = async (w) => (await kv(w, 'meeting:')).sort((a, b) => a.created - b.created).at(-1);

test('minutes: a future, negated or second day is never the meeting day; the card asks', async () => {
  const w = await makeWorld({ now: NOW }); // Thu 3 Dec
  for (const [text, o] of [
    ['meeting notes: Kiak and I agreed to meet again next Monday', { date_text: 'next Monday', attendees: ['Kiak', '@me'] }],
    ['meeting notes: Kiak and I met on Monday, next one on Friday', { date_text: 'Friday', attendees: ['Kiak', '@me'] }],
    ['meeting notes: not today, it was on Tuesday with Kiak', { date_text: 'today', attendees: ['Kiak'] }],
    ['meeting notes: Kiak and I, 10 Dec plan agreed', { date_text: '10 Dec', attendees: ['Kiak', '@me'] }],
  ]) {
    w.provider.next(mt(o));
    const r = await w.dm('Jai', text);
    const m = await lastMeeting(w);
    assert.equal(m.date, '', `${text} -> ${m.date}`);
    assert.match(flat(r), /When was this meeting\?/, text);
  }
  // A day said as the day it was held still counts.
  w.provider.next(mt({ date_text: 'Monday', attendees: ['Kiak', '@me'] }));
  await w.dm('Jai', 'meeting notes: Kiak and I met on Monday and agreed the price');
  assert.equal((await lastMeeting(w)).date, '2026-11-30');
  w.provider.next(mt({ date_text: 'today', attendees: ['Kiak', '@me'], action_items: [{ title: 'Print sheets', owners: ['Kiak'], due_text: 'Friday', due_date: '2026-12-04' }] }));
  await w.dm('Jai', 'meeting notes: today Kiak and I met. Kiak prints sheets by Friday');
  assert.equal((await lastMeeting(w)).date, '2026-12-03', 'a due day is not a second meeting day');
});

test('minutes: an action line never keeps a due day the notes rule out', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next(mt({ date_text: 'today', attendees: ['Kiak', '@me'], action_items: [{ title: 'Print sheets', owners: ['Kiak'], due_text: 'Monday', due_date: '2026-12-07' }] }));
  const r = await w.dm('Jai', 'meeting notes: today Kiak and I met. Kiak prints sheets by Friday, not Monday');
  const m = await lastMeeting(w);
  assert.equal(m.actions[0].due, '', 'not Mon 7 Dec');
  await w.tap('Jai', postbacks(r).find((d) => d.startsWith('a=mok')));
  const saved = Object.entries((await w.store.snapshot()).docs).find(([p]) => p.startsWith('meetings/'))[1];
  assert.doesNotMatch(saved.actions, /2026-12-07/);
});

test('minutes and planning: a person the message rules out, or "US", never joins', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next(mt({ date_text: 'today', attendees: ['Kiak', 'Best'] }));
  await w.dm('Jai', 'meeting notes: today Kiak met the printer, Best not there. price agreed');
  assert.deepEqual((await lastMeeting(w)).attendees, ['Kiak']);
  w.provider.next(mt({ date_text: 'today', attendees: ['Kiak', '@me'] }));
  await w.dm('Jai', 'meeting notes: today Kiak and US partner talked');
  assert.deepEqual((await lastMeeting(w)).attendees, ['Kiak'], '"US" is the country');
  for (const text of ['meeting with Kiak but not Best on 10 Dec at 9 pm', 'meeting with Kiak on 10 Dec at 9 pm, without Best']) {
    w.provider.next(item({ kind: 'meeting', title: 'Sync', people: ['Kiak', 'Best'], date_text: '10 Dec', date: '2026-12-10', time_text: '9 pm', time: '21:00' }));
    await w.dm('Jai', text);
    assert.deepEqual((await lastItem(w)).people, ['Kiak'], text);
  }
  w.provider.next(item({ kind: 'meeting', title: 'US trip', people: ['@me', 'Kiak'], date_text: 'Friday', date: '2026-12-04', time_text: '9 pm', time: '21:00' }));
  await w.dm('Jai', 'meeting with Kiak about the US trip on Friday at 9 pm');
  assert.deepEqual((await lastItem(w)).people, ['Kiak']);
  w.provider.next(item({ kind: 'meeting', title: 'Sync', people: ['@me', 'Kiak'], date_text: 'Friday', date: '2026-12-04', time_text: '9 pm', time: '21:00' }));
  await w.dm('Jai', 'Us two, Kiak and me: sync on Friday at 9 pm');
  assert.deepEqual((await lastItem(w)).people, ['Jai', 'Kiak'], 'lower-case or sentence-start "us" / "me" is the sender');
});

// ---------------------------------------------------------------- days and times
test('postpone "from Friday to Monday": the old due day is not a second choice', async () => {
  const w = await makeWorld({ now: NOW });
  const [t] = await w.team.createTasks([{ title: 'Flyer draft', owners: ['Jai'], due: '2026-12-04' }], 'Jai');
  w.provider.next(upd({ task_id: t.id, action: 'postpone', date_text: 'Monday', date: '2026-12-07' }));
  const r = await w.say('Jai', 'move the flyer draft from Friday to Monday');
  assert.equal((await w.team.task(t.id)).due, '2026-12-07', flat(r).slice(0, 200));
  // Two new days are still asked.
  w.provider.next(upd({ task_id: t.id, action: 'postpone', date_text: 'Tuesday', date: '2026-12-08' }));
  const r2 = await w.dm('Jai', 'move the flyer draft to Tuesday or Wednesday');
  assert.equal((await w.team.task(t.id)).due, '2026-12-07');
  assert.match(r2.at(-1).text, /^Which day: Tue 8 Dec or Wed 9 Dec\?/);
});

test('"a 7 pm meeting" / "9 pm call" is the time of the meeting being added', async () => {
  for (const [text, tt, time] of [
    ['set up a 7 pm meeting with me and Kiak on Friday', '7 pm', '19:00'],
    ['book a 9 pm call with me and Kiak on Friday', '9 pm', '21:00'],
    ['me and Kiak, Friday 9 pm meeting', '9 pm', '21:00'],
    ['plan the 9 pm session for me and Kiak on Friday', '9 pm', '21:00'],
  ]) {
    const w = await makeWorld({ now: NOW });
    w.provider.next(item({ kind: 'meeting', title: 'Sync', people: ['@me', 'Kiak'], date_text: 'Friday', date: '2026-12-04', time_text: tt, time }));
    const r = await w.dm('Jai', text);
    assert.equal((await lastItem(w)).time, time, `${text}: ${flat(r).slice(0, 120)}`);
  }
  // Still a topic after "about".
  const w = await makeWorld({ now: NOW });
  w.provider.next(item({ kind: 'meeting', title: 'Sync', people: ['@me', 'Kiak'], date_text: 'Friday', date: '2026-12-04', time_text: '7 pm', time: '19:00' }));
  await w.dm('Jai', 'sync for me and Kiak on Friday about the 7 pm class');
  assert.equal((await lastItem(w)).time, '');
});

test('a day or time the message rules out ("any day but Monday", "Monday doesn\'t work", "not at 7 pm") is never saved', async () => {
  for (const text of ['meeting with Kiak at 9 pm, any day but Monday', "meeting with Kiak at 9 pm, Kiak can't do Monday", "meeting with Kiak at 9 pm, Monday doesn't work", 'นัดประชุมกับ Kiak 3 ทุ่ม วันจันทร์ไม่ได้']) {
    const w = await makeWorld({ now: NOW });
    w.provider.next(item({ kind: 'meeting', title: 'Sync', people: ['Kiak'], date_text: text.includes('วันจันทร์') ? 'วันจันทร์' : 'Monday', date: '2026-12-07', time_text: text.includes('ทุ่ม') ? '3 ทุ่ม' : '9 pm', time: '21:00' }));
    await w.dm('Jai', text);
    assert.equal((await lastItem(w)).date, '', text);
  }
  for (const text of ['meeting with Kiak on Friday, not at 7 pm', "meeting with Kiak on Friday, 7 pm doesn't work"]) {
    const w = await makeWorld({ now: NOW });
    w.provider.next(item({ kind: 'meeting', title: 'Sync', people: ['Kiak'], date_text: 'Friday', date: '2026-12-04', time_text: '7 pm', time: '19:00' }));
    await w.dm('Jai', text);
    assert.equal((await lastItem(w)).time, '', text);
  }
});

test('a reversed time range ("from 9 pm to 7 pm") is asked, never cut', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next(item({ kind: 'meeting', title: 'Sync', people: ['Kiak'], date_text: '10 Dec', date: '2026-12-10', time_text: '9 pm', time: '21:00', end_time: '19:00' }));
  const r = await w.dm('Jai', 'meeting on 10 Dec from 9 pm to 7 pm with Kiak');
  const d = await lastItem(w);
  assert.equal(d.time, '');
  const q = r.at(-1);
  assert.match(q.text, /The end is before the start\. Which is right\?/);
  assert.deepEqual(q.quickReply.items.map((i) => i.action.label), ['7 pm to 9 pm', 'Only 9 pm', 'Only 7 pm', 'Pick time']);
  await w.tap('Jai', q.quickReply.items[0].action.data);
  const after = await lastItem(w);
  assert.deepEqual([after.time, after.end_time], ['19:00', '21:00']);
});

test('history: "to today" / "from yesterday" name a due day, not when it happened', async () => {
  const { historyRange } = await import('../src/dates.js');
  const T = '2026-12-03';
  assert.equal(historyRange('who moved the flyer to today?', T), null);
  assert.equal(historyRange('why is the task due today blocked?', T), null);
  assert.equal(historyRange('who moved the meeting from yesterday?', T), null);
  assert.equal(historyRange('what did Best do today?', T).label, 'today');
  const w = await makeWorld({ now: new Date('2026-12-01T02:00:00Z') });
  const [t] = await w.team.createTasks([{ title: 'Flyer', owners: ['Best'], due: '2026-12-05' }], 'Best');
  w.provider.next(upd({ task_id: t.id, action: 'postpone', date_text: '3 Dec', date: '2026-12-03' }));
  await w.dm('Best', 'move the flyer to 3 Dec');
  assert.equal((await w.team.task(t.id)).due, '2026-12-03');
  w.setNow(NOW);
  w.provider.next({ intent: 'question', answer: 'Best moved the Flyer to today, on 1 Dec.' });
  const r = await w.dm('Jai', 'who moved the flyer to today?');
  assert.match(flat(r), /Best/);
  assert.doesNotMatch(flat(r), /Nothing about that today/);
});

// ---------------------------------------------------------------- group cards by page
const { normalizeRoles } = await import('../src/roles.js');
async function roleWorld({ extra = [], tutorPages = null, kiak = 'tutor' } = {}) {
  const w = await makeWorld({ now: NOW });
  const roles = normalizeRoles(null);
  if (tutorPages) roles[1].pages = { ...roles[1].pages, ...tutorPages };
  await w.store.write({ op: 'set', path: 'settings/roles', data: { roles: [...roles, ...extra] } });
  await w.setRole('Kiak', kiak);
  return w;
}
const NO_TASKS = { id: 'nt', name: 'No tasks', color: '#111111', pages: { meetings: 'view', team: 'view' } };

test('group without Meetings for everyone: the meeting card hides title, people, summary, questions and actions', async () => {
  const w = await roleWorld({ tutorPages: { meetings: 'none' } });
  w.provider.next(mt({ title: 'Salary talk', date_text: 'today', attendees: ['Jai', 'Best'], summary: 'We talked about the secret salary plan', open_questions: ['Fire someone?'],
    action_items: [{ title: 'Draft the salary sheet', owners: ['Best'], due_text: 'Friday', due_date: '2026-12-04' }] }));
  const r = await w.say('Jai', 'meeting notes: today Jai and Best talked about the secret salary plan, Best drafts the salary sheet by Friday');
  assert.doesNotMatch(flat(r), /Salary talk|secret salary|Fire someone|salary sheet/i);
  assert.match(flat(r), /Details hidden in the group: not everyone here can see Meetings/);
  assert.ok(postbacks(r).some((d) => d.startsWith('a=mok')), 'Save is still there');
  const saved = await w.tap('Jai', postbacks(r).find((d) => d.startsWith('a=mok')), undefined, 'group');
  assert.doesNotMatch(flat(saved), /Salary talk|secret salary|Fire someone|salary sheet/i);
  // In 1:1 the card shows it all.
  w.provider.next(mt({ title: 'Salary talk', date_text: 'today', attendees: ['Jai', 'Best'], summary: 'We talked about the secret salary plan' }));
  assert.match(flat(await w.dm('Jai', 'meeting notes: today Jai and Best talked about the secret salary plan')), /Salary talk/);
});

test('group without Tasks for everyone: today, my tasks and task cards are not shown there', async () => {
  const w = await roleWorld({ extra: [NO_TASKS], kiak: 'nt' });
  const [t] = await w.team.createTasks([{ title: 'Secret refund list', owners: ['Jai'], due: '2026-12-03' }], 'Jai');
  for (const cmd of ['today', 'my tasks']) {
    const r = await w.say('Jai', cmd);
    assert.doesNotMatch(flat(r), /Secret refund list/, cmd);
    assert.match(flat(r), /aren't for everyone in this group/, cmd);
  }
  w.provider.next({ intent: 'brief' });
  assert.doesNotMatch(flat(await w.say('Jai', 'what is on today for me')), /Secret refund list/);
  w.provider.next(upd({ task_id: t.id, action: 'done' }));
  let r = await w.say('Jai', 'the secret refund list is finished');
  assert.doesNotMatch(flat(r), /Secret refund list/);
  assert.equal((await w.team.task(t.id)).status, 'todo', 'done in 1:1 or on the board instead');
  w.provider.next(ct([task({ title: 'Secret payroll export', owners: ['Jai'] })]));
  r = await w.say('Jai', 'new task for me: secret payroll export by Friday');
  assert.doesNotMatch(flat(r), /Secret payroll export/);
  // Meeting action items: no task cards in that group.
  w.provider.next(mt({ title: 'Ops', date_text: 'today', attendees: ['Jai'], action_items: [{ title: 'Fire the cleaner', owners: ['Jai'], due_text: '', due_date: '' }] }));
  r = await w.say('Jai', 'meeting notes: today I said Fire the cleaner');
  assert.ok(!r.some((m) => /^New task/.test(m.altText || '')), 'no task draft');
  // 1:1 is as before.
  assert.match(flat(await w.dm('Jai', 'my tasks')), /Secret refund list/);
});

test('1:1 blocked / done: the reply never says the group will see it when the group may not see Tasks', async () => {
  const w = await roleWorld({ extra: [NO_TASKS], kiak: 'nt' });
  const [t] = await w.team.createTasks([{ title: 'Flyer', owners: ['Jai'], due: '2026-12-05' }], 'Jai');
  const before = w.client.pushes.length;
  let r = await w.tap('Jai', `a=tbr&t=${t.id}&r=${encodeURIComponent('No time, need help')}`);
  assert.doesNotMatch(flat(r), /ask the group/);
  assert.match(flat(r), /Not posted in the group: not everyone there can see Tasks/);
  assert.equal(w.client.pushes.length, before);
  r = await w.tap('Jai', `a=td&t=${t.id}`);
  assert.doesNotMatch(flat(r), /The group will see it/);
  assert.deepEqual(await w.db.kvGet('group_notices', []), [], 'no ✓ line queued');
  // Everyone may see Tasks: as before.
  const v = await makeWorld({ now: NOW });
  const [u] = await v.team.createTasks([{ title: 'Flyer', owners: ['Jai'], due: '2026-12-05' }], 'Jai');
  r = await v.tap('Jai', `a=tbr&t=${u.id}&r=${encodeURIComponent('No time, need help')}`);
  assert.match(flat(r), /ask the group who can help/);
});

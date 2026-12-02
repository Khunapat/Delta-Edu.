// Third review round (part B): restricted content in a mixed-role group, history questions that
// must stay read-only, never-guess for negated days / topic times / "@me", reversed day ranges, and
// meeting minutes without a day or with names not on the team. Clock: Thu 3 Dec 2026, 09:00 Bangkok.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat, postbacks } from './helpers.js';
import { normalizeRoles } from '../src/roles.js';
import { parseTimesInMessage, unsaidDays, historyRange } from '../src/dates.js';

const NOW = new Date('2026-12-03T02:00:00Z');
const T = '2026-12-03';
const item = (o) => ({ intent: 'add_item', item: { kind: 'none', title: '', people: [], date_text: '', date: '', end_date_text: '', end_date: '', time_text: '', time: '', end_time: '', brand: '', state: '', detail: '', ...o } });
const upd = (o) => ({ intent: 'update_task', update: { task_id: '', candidates: [], action: 'none', date_text: '', date: '', reason: '', people: [], ...o } });
const kv = async (w, pre) => (await w.db.all('Kv')).filter((r) => r.key.startsWith(pre)).map((r) => JSON.parse(r.value));
const lastItem = async (w) => (await kv(w, 'item:')).sort((a, b) => a.created - b.created).at(-1);
const labels = (m) => (m.quickReply?.items || []).map((i) => i.action.label);

/** Kiak gets a custom role: `tl` sees Tasks but not the Timeline, `tn` the reverse. */
async function rolesWorld(role) {
  const w = await makeWorld({ now: NOW });
  const roles = [...normalizeRoles(null),
    { id: 'tl', name: 'Tasks only', color: '#111111', pages: { tasks: 'edit', meetings: 'view', team: 'view' } },
    { id: 'tn', name: 'Timeline only', color: '#222222', pages: { timeline: 'edit', meetings: 'view', team: 'view' } }];
  await w.store.write({ op: 'set', path: 'settings/roles', data: { roles } });
  if (role) await w.setRole('Kiak', role);
  return w;
}

// ---------------------------------------------------------------- B1: restricted content in a mixed group
test('B1 group with a tutor: a decision or a note typed by a partner is not echoed on the draft or saved card', async () => {
  const w = await makeWorld({ now: NOW });
  await w.setRole('Kiak', 'tutor'); // no Decisions, no Notes
  w.provider.next(item({ kind: 'decision', title: 'Secret price 900', detail: 'Thermo I at 900 a head', state: 'agreed' }));
  let r = await w.say('Jai', 'we decided Secret price 900');
  assert.doesNotMatch(flat(r), /Secret price|900 a head/);
  assert.match(flat(r), /Details hidden in the group: not everyone here can see Decisions\. Open it in 1:1 or on the board\./);
  assert.ok(postbacks(r).some((d) => d.startsWith('a=iok')), 'the buttons are still there');
  r = await w.tap('Jai', postbacks(r).find((d) => d.startsWith('a=iok')), undefined, 'group');
  assert.match(r[0].altText, /^Decision saved/);
  assert.doesNotMatch(flat(r), /Secret price|900 a head/);
  assert.match(flat(r), /Details hidden in the group/);
  assert.equal(Object.values((await w.store.snapshot()).docs).find((d) => d.status === 'agreed').title, 'Secret price 900', 'saved as typed');

  w.provider.next(item({ kind: 'note', title: 'Bank login', detail: 'The bank wants the form by Friday' }));
  r = await w.say('Jai', 'note: Bank login, the bank wants the form by Friday');
  assert.doesNotMatch(flat(r), /Bank login|bank wants/);
  assert.match(flat(r), /not everyone here can see Notes/);

  // In 1:1 (or a group where everyone may see Decisions) the title is shown as before.
  w.provider.next(item({ kind: 'decision', title: 'Secret price 900', state: 'agreed' }));
  r = await w.dm('Jai', 'we decided Secret price 900');
  assert.match(flat(r), /Secret price 900/);
  await w.setRole('Kiak', 'partner');
  w.provider.next(item({ kind: 'decision', title: 'Secret price 900', state: 'agreed' }));
  r = await w.say('Jai', 'we decided Secret price 900');
  assert.match(flat(r), /Secret price 900/);
  assert.doesNotMatch(flat(r), /Details hidden/);
});

test('B1 custom roles: a milestone card in the group follows the Timeline page, not Tasks', async () => {
  for (const [role, hidden] of [['tl', true], ['tn', false]]) {
    const w = await rolesWorld(role);
    w.provider.next(item({ kind: 'milestone', title: 'Launch day', date_text: '15 Dec', date: '2026-12-15' }));
    let r = await w.say('Jai', 'milestone: Launch day on 15 Dec');
    assert.equal(/Launch day/.test(flat(r)), !hidden, role);
    assert.equal(/not everyone here can see Timeline/.test(flat(r)), hidden, role);
    r = await w.tap('Jai', postbacks(r).find((d) => d.startsWith('a=iok')), undefined, 'group');
    assert.match(r[0].altText, /^Milestone saved/);
    assert.equal(/Launch day/.test(flat(r)), !hidden, `${role}: saved card`);
  }
});

test('B1 AI context: tasks need Tasks, milestones need Timeline (custom roles, group)', async () => {
  for (const [role, tasks, ms] of [['tl', true, false], ['tn', false, true]]) {
    const w = await rolesWorld(role);
    await w.team.createTasks([{ title: 'Flyer draft', owners: ['Best'], due: '2026-12-05' }], 'Jai');
    await w.db.insert('Milestones', { id: 'm1', title: 'Brand launch', date: '2026-12-15', stream: 'Uni', done: '' });
    w.provider.next({ intent: 'question', answer: 'ok' });
    await w.say('Jai', 'what is coming up?');
    const ctx = w.provider.calls.at(-1).text;
    assert.equal(/Flyer draft/.test(ctx), tasks, `${role}: tasks`);
    assert.equal(/Brand launch/.test(ctx), ms, `${role}: milestones`);
    // 1:1: the member's own role decides (Kiak with "tl" gets no milestones).
    w.provider.next({ intent: 'question', answer: 'ok' });
    await w.dm('Kiak', 'what is coming up?');
    assert.equal(/Brand launch/.test(w.provider.calls.at(-1).text), ms, `${role}: 1:1 milestones`);
  }
});

test('B1 Monday post: a block is left out when someone in the group cannot view its page', async () => {
  for (const [role, tasks, ms] of [['tl', true, false], ['tn', false, true], [null, true, true]]) {
    const w = await rolesWorld(role);
    await w.team.createTasks([{ title: 'Flyer draft', owners: ['Best'], due: '2026-12-04' }], 'Jai');
    await w.db.insert('Milestones', { id: 'm1', title: 'Brand launch', date: '2026-12-05', stream: 'Uni', done: '' });
    await w.scheduler.tick({ force: 'monday' });
    const post = flat(w.client.pushes.at(-1)?.messages || []);
    assert.equal(/Flyer draft/.test(post), tasks, `${role}: tasks`);
    assert.equal(/Due this week/.test(post), tasks, `${role}: task counts`);
    assert.equal(/Brand launch/.test(post), ms, `${role}: milestones`);
  }
  // The Friday wrap-up and the overdue tag are tasks only: no post at all without Tasks for everyone.
  const w = await rolesWorld('tn');
  await w.team.createTasks([{ title: 'Late flyer', owners: ['Best'], due: '2026-11-20' }], 'Jai');
  const before = w.client.pushes.length;
  await w.scheduler.tick({ force: 'friday' });
  await w.scheduler.overdueTag(await w.team.members(), await w.team.tasks(), T);
  assert.equal(w.client.pushes.length, before);
});

// ---------------------------------------------------------------- B2: history questions are read-only
test('B2 a history question never runs a write intent, whatever the AI says', async () => {
  const cases = [
    upd({ action: 'done' }), upd({ action: 'postpone', date_text: 'Friday', date: '2026-12-04' }), upd({ action: 'blocked', reason: 'worksheet' }),
    upd({ action: 'unblock' }), upd({ action: 'start' }), upd({ action: 'assign', people: ['Kiak'] }),
    { intent: 'create_tasks', tasks: [{ title: 'Sample worksheet', owners: ['Best'], due_text: '', due_date: '', stream: '', priority: 'med' }] },
    item({ kind: 'note', title: 'Sample worksheet', detail: 'done' }), item({ kind: 'meeting', title: 'Sample worksheet', people: ['Best'], date_text: 'Friday', date: '2026-12-04' }),
  ];
  for (const where of ['direct', 'group']) {
    for (const out of cases) {
      const w = await makeWorld({ now: NOW });
      const [t] = await w.team.createTasks([{ title: 'Sample worksheet', owners: ['Jai'], due: '2026-12-05' }], 'Jai');
      await w.db.log('Best', 'direct', 'done', JSON.stringify({ title: 'Sample worksheet', owner: 'Jai' }));
      if (out.update) out.update.task_id = t.id;
      w.provider.next({ ...out, answer: '' });
      const q = 'Who marked Sample worksheet done?';
      const r = where === 'group' ? await w.say('Jai', q) : await w.dm('Jai', q);
      const now = await w.team.task(t.id);
      const label = `${where} ${out.intent} ${out.update?.action || out.item?.kind || ''}`;
      assert.equal(now.status, 'todo', label);
      assert.equal(now.due, '2026-12-05', label);
      assert.equal(now.owner, 'Jai', label);
      assert.equal((await w.team.tasks()).length, 1, label);
      assert.equal((await kv(w, 'item:')).length + (await kv(w, 'draft:')).length + (await kv(w, 'upd:')).length, 0, label);
      assert.match(r[0].altText || r[0].text, /What the history says/, label);
      assert.match(flat(r), /marked \\"Sample worksheet\\" \(Jai\) done/, label);
    }
  }
  // Thai and "did …" questions are history questions too.
  const w = await makeWorld({ now: NOW });
  const [t] = await w.team.createTasks([{ title: 'Sample worksheet', owners: ['Jai'], due: '2026-12-05' }], 'Jai');
  for (const q of ['ใครทำ Sample worksheet เสร็จ', 'did Best finish the Sample worksheet?']) {
    w.provider.next({ ...upd({ task_id: t.id, action: 'done' }), answer: '' });
    await w.dm('Jai', q);
    assert.equal((await w.team.task(t.id)).status, 'todo', q);
  }
});

test('B2 a history question with today / yesterday / a day reads only that day (Bangkok time)', async () => {
  const w = await makeWorld({ now: new Date('2026-12-01T05:00:00Z') });
  await w.team.createTasks([{ title: 'Flyer', owners: ['Best'], due: '2026-12-08' }], 'Jai');
  await w.db.log('Best', 'direct', 'start', JSON.stringify({ title: 'Flyer', owner: 'Best' }));
  w.setNow('2026-12-02T16:59:00Z'); // 23:59 on Wed 2 Dec in Bangkok
  await w.db.log('Best', 'direct', 'postpone', JSON.stringify({ title: 'Flyer', owner: 'Best', from: '2026-12-05', to: '2026-12-08' }));
  w.setNow(NOW);

  w.provider.next({ intent: 'question', answer: '' });
  let r = await w.dm('Jai', 'what did Best do today?');
  assert.match(flat(r), /Nothing from Best today\. Last: moved \\"Flyer\\" from Sat 5 Dec to Tue 8 Dec on Wed 2 Dec/);
  assert.doesNotMatch(flat(r), /started/);

  w.provider.next({ intent: 'question', answer: 'Best started the Flyer on 1 Dec.' }); // the AI's answer is not used for a dated history question
  r = await w.dm('Jai', 'what did Best do yesterday?');
  assert.match(flat(r), /moved \\"Flyer\\"/);
  assert.doesNotMatch(flat(r), /started/);

  w.provider.next({ intent: 'question', answer: '' });
  r = await w.dm('Jai', 'what did Best do on 1 Dec?');
  assert.match(flat(r), /started \\"Flyer\\"/);
  assert.doesNotMatch(flat(r), /moved/);

  w.provider.next({ intent: 'question', answer: '' });
  r = await w.dm('Jai', 'what did Best do this week?');
  assert.match(flat(r), /started/);
  assert.match(flat(r), /moved/);

  assert.deepEqual(historyRange('what did Best do today?', T), { from: T, to: T, label: 'today' });
  assert.deepEqual(historyRange('what happened last week', T), { from: '2026-11-23', to: '2026-11-29', label: 'last week' });
  assert.equal(historyRange('why is the Monday post blocked?', T), null, 'a topic, not a day');
});

// ---------------------------------------------------------------- B3: never guess the wrong field
test('B3 a negated day never counts; two days named means the bot asks which', async () => {
  const w = await makeWorld({ now: NOW });
  assert.equal(unsaidDays('Make a meeting with Kiak on Friday, not Monday', T), `Make a meeting with Kiak on Friday,${' '.repeat(11)}`);
  for (const text of ['Make a meeting with Kiak on Friday, not Monday', 'Make a meeting with Kiak on Friday instead of Monday', 'meeting with Kiak Friday, except Monday']) {
    w.provider.next(item({ kind: 'meeting', title: 'Sync', people: ['Kiak'], date_text: 'Monday', date: '2026-12-07' }));
    await w.dm('Jai', text);
    assert.equal((await lastItem(w)).date, '2026-12-04', text);
  }
  w.provider.next(item({ kind: 'meeting', title: 'Sync', people: ['Kiak'], date_text: 'Friday', date: '2026-12-04' }));
  let r = await w.dm('Jai', 'Make a meeting with Kiak on Friday or Monday');
  assert.equal((await lastItem(w)).date, '');
  assert.match(r.at(-1).text, /Which day: Fri 4 Dec or Mon 7 Dec\?/);
  assert.deepEqual(labels(r.at(-1)), ['Fri 4 Dec', 'Mon 7 Dec', 'Pick a date']);

  // Postpone and due days follow the same rule.
  const [t] = await w.team.createTasks([{ title: 'Budget sheet', owners: ['Jai'], due: '2026-12-05' }], 'Jai');
  w.provider.next(upd({ task_id: t.id, action: 'postpone', date_text: 'Monday', date: '2026-12-07' }));
  r = await w.dm('Jai', 'postpone the budget sheet to Friday, not Monday');
  assert.equal((await w.team.task(t.id)).due, '2026-12-05', 'the AI copied the negated day: dropped, not moved');
  assert.deepEqual(labels(r.at(-1)), ['Fri 4 Dec', 'Pick a date'], 'the day after "to" is a button, as usual');
  w.provider.next(upd({ task_id: t.id, action: 'postpone', date_text: 'Monday', date: '2026-12-07' }));
  r = await w.dm('Jai', 'postpone the budget sheet to Monday or Tuesday');
  assert.equal((await w.team.task(t.id)).due, '2026-12-05', 'not moved');
  assert.match(r.at(-1).text, /Which day: Mon 7 Dec or Tue 8 Dec\?/);
  assert.deepEqual(labels(r.at(-1)), ['Mon 7 Dec', 'Tue 8 Dec', 'Pick a date']);
  w.provider.next({ intent: 'create_tasks', tasks: [{ title: 'Slides', owners: ['Kiak'], due_text: 'Monday', due_date: '2026-12-07', stream: '', priority: 'med' }] });
  r = await w.dm('Jai', 'new task: Kiak slides by Friday, not Monday');
  assert.equal((await kv(w, 'draft:')).at(-1).tasks[0].due, '2026-12-04');
});

test('B3 a time that describes the topic is not the meeting time; "for Kiak" is Kiak only', async () => {
  const w = await makeWorld({ now: NOW });
  assert.deepEqual(parseTimesInMessage('Make a meeting for Kiak on Friday about the 7 pm class', T), []);
  assert.deepEqual(parseTimesInMessage('meeting about the 9 am session on Friday', T), []);
  assert.deepEqual(parseTimesInMessage('meeting on Friday at 7 pm', T), ['19:00']);
  assert.deepEqual(parseTimesInMessage('meeting 7 pm on Friday', T), ['19:00']);
  assert.deepEqual(parseTimesInMessage('meeting Friday from 7 to 9 pm', T), ['19:00', '21:00']);

  w.provider.next(item({ kind: 'meeting', title: 'Class prep', people: ['@me', 'Kiak'], date_text: 'Friday', date: '2026-12-04', time_text: '7 pm', time: '19:00' }));
  const r = await w.dm('Jai', 'Make a meeting for Kiak on Friday about the 7 pm class');
  const d = await lastItem(w);
  assert.equal(d.time, '');
  assert.deepEqual(d.people, ['Kiak']);
  assert.match(r.at(-1).text, /What time\?/);
  for (const [text, people] of [['meeting for me and Kiak on Friday', ['Jai', 'Kiak']], ["let's meet with Kiak on Friday", ['Jai', 'Kiak']], ['เราประชุมกับ Kiak Friday', ['Jai', 'Kiak']], ['meeting for Kiak on Friday', ['Kiak']]]) {
    w.provider.next(item({ kind: 'meeting', title: 'Sync', people: ['@me', 'Kiak'], date_text: 'Friday', date: '2026-12-04' }));
    await w.dm('Jai', text);
    assert.deepEqual((await lastItem(w)).people, people, text);
  }
});

test('B3 a reversed day range is asked, never saved as a guess', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next(item({ kind: 'meeting', title: 'Camp', people: ['@me'], date_text: '11 Dec', date: '2026-12-11', end_date_text: '10 Dec', end_date: '2026-12-10' }));
  let r = await w.dm('Jai', 'meeting for me from 11 Dec to 10 Dec');
  let d = await lastItem(w);
  assert.equal(d.date, '');
  assert.match(r.at(-1).text, /The end is before the start\. Which is right\?/);
  assert.deepEqual(labels(r.at(-1)), ['10 Dec to 11 Dec', 'Only 11 Dec', 'Only 10 Dec', 'Pick a date']);
  r = await w.tap('Jai', postbacks(r).find((x) => x.startsWith('a=iok')));
  assert.match(flat(r), /The end is before the start/, 'Save asks again');
  assert.equal(Object.keys((await w.store.snapshot()).docs).filter((p) => p.startsWith('meetings/')).length, 0);
  const swap = w.client.lastReply().at(-1).quickReply.items[0].action.data;
  await w.tap('Jai', swap);
  d = await lastItem(w);
  assert.deepEqual([d.date, d.end], ['2026-12-10', '2026-12-11']);
});

// ---------------------------------------------------------------- B4: meeting minutes
test('B4 minutes: no day in the notes is asked; names not on the team are not attendees', async () => {
  const w = await makeWorld({ now: NOW });
  w.provider.next({ is_meeting: true, title: 'Worksheet', date_text: '', attendees: ['Pat', 'Kiak'], summary: 'Pat discussed the worksheet', decisions: [], action_items: [], open_questions: [] });
  let r = await w.dm('Jai', 'meeting notes: Pat and Kiak discussed the worksheet');
  let m = (await kv(w, 'meeting:')).at(-1);
  assert.equal(m.date, '');
  assert.deepEqual(m.attendees, ['Kiak']);
  assert.match(flat(r), /When was this meeting\?/);
  assert.match(flat(r), /Not on the team list: Pat/);
  assert.ok(!postbacks(r).some((x) => x.startsWith('a=mok')), 'no Save before a day is set');
  const today = postbacks(r).find((x) => x.startsWith('a=mdy') && x.endsWith(T));
  assert.ok(postbacks(r).some((x) => x.startsWith('a=mdy') && x.endsWith('2026-12-02')), 'Yesterday');
  assert.ok(JSON.stringify(r).includes('"mode":"date"'), 'Pick a day');
  // An old card with Save tapped anyway: still asked.
  r = await w.tap('Jai', `a=mok&m=${m.id}`);
  assert.match(flat(r), /When was this meeting\?/);
  r = await w.tap('Jai', today);
  assert.ok(postbacks(r).some((x) => x.startsWith('a=mok')));
  r = await w.tap('Jai', postbacks(r).find((x) => x.startsWith('a=mok')));
  assert.match(r[0].altText, /^Meeting saved/);
  const saved = Object.entries((await w.store.snapshot()).docs).find(([p]) => p.startsWith('meetings/'))[1];
  assert.equal(saved.date, T);
  assert.equal(saved.attendees, 'Kiak');

  // A day said in the notes is used; an unknown owner of an action keeps "?".
  w.provider.next({ is_meeting: true, title: 'Prep', date_text: 'yesterday', attendees: ['Kiak'], summary: 'Prep', decisions: [], action_items: [{ title: 'Print sheets', owners: ['Pat'], due_text: '', due_date: '' }], open_questions: [] });
  r = await w.dm('Jai', 'meeting notes: yesterday with Kiak. Pat prints the sheets.');
  m = (await kv(w, 'meeting:')).sort((a, b) => a.created - b.created).at(-1);
  assert.equal(m.date, '2026-12-02');
  assert.deepEqual(m.actions[0].owners, []);
});

// ---------------------------------------------------------------- B5: group size after joins and leaves
test('B5 memberJoined / memberLeft: the group size is asked again before the next push; no reply, no push', async () => {
  const w = await makeWorld({ now: NOW });
  const forgot = [];
  const orig = w.line.forgetGroupSize.bind(w.line);
  w.line.forgetGroupSize = (id) => { forgot.push(id); return orig(id); };
  const replies = w.client.replies.length;
  for (const type of ['memberJoined', 'memberLeft']) {
    await w.bot.handle({ type, replyToken: 'r', source: { type: 'group', groupId: w.group }, [type === 'memberJoined' ? 'joined' : 'left']: { members: [{ type: 'user', userId: 'Unew' }] } });
  }
  await w.bot.handle({ type: 'memberJoined', replyToken: 'r', source: { type: 'room', roomId: 'Rroom' }, joined: { members: [] } });
  assert.deepEqual(forgot, [w.group, w.group, 'Rroom']);
  assert.equal(w.client.replies.length, replies);
  assert.equal(w.client.pushes.length, 0);
});

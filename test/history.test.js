// A why / who / when / what-happened message that the AI leaves without an answer is answered by
// the bot itself from the Log and the task list, whatever intent the AI chose; only when nothing
// matches does it say so. Real asks (a task, a note, a question back) are never hijacked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat } from './helpers.js';
import { subjects, logDetail, visibleActivity } from '../src/activity.js';
import { systemPrompt } from '../src/ai/brain.js';
import { normalizeRoles } from '../src/roles.js';

const item = (o) => ({ kind: 'none', title: '', people: [], date_text: '', date: '', end_date_text: '', end_date: '', time_text: '', time: '', end_time: '', brand: '', state: '', detail: '', ...o });
const NO_UPDATE = { task_id: '', candidates: [], action: 'none', date_text: '', date: '', reason: '', people: [] };
const OLD = /There's nothing about this in the team data yet/;
const CANT = /^I can't find anything about that in the tasks or the history\. Type "activity" to see the latest changes\.$/;

/** Kiak blocked "Marketing plan" (LINE 1:1), Jai finished "Budget sheet". */
async function world() {
  const w = await makeWorld();
  await w.team.createTasks([{ title: 'Marketing plan', owners: ['Kiak'], due: '2026-11-20' }, { title: 'Budget sheet', owners: ['Jai'], due: '2026-11-22' }], 'Jai');
  await w.dm('Kiak', 'marketing plan blocked, waiting for the price list');
  await w.dm('Jai', 'budget sheet done');
  w.client.pushes.length = 0;
  return w;
}
const EMPTY = {
  question: { intent: 'question', answer: '' },
  other: { intent: 'other', answer: '' },
  team_status: { intent: 'team_status', answer: '' },
  my_tasks: { intent: 'my_tasks', answer: '' },
  brief: { intent: 'brief', answer: '' },
  'update_task (no action)': { intent: 'update_task', update: NO_UPDATE },
  'create_tasks (no tasks)': { intent: 'create_tasks', tasks: [] },
  'add_item (no kind)': { intent: 'add_item', item: item({}) },
};

test('history question + empty answer: every intent answers from the log when a row matches (1:1 and group)', async () => {
  for (const [name, out] of Object.entries(EMPTY)) {
    for (const where of ['direct', 'group']) {
      const w = await world();
      w.provider.next(out);
      const r = where === 'group' ? await w.say('Best', 'why is Kiak blocked?') : await w.dm('Best', 'why is Kiak blocked?');
      assert.equal(w.provider.calls.length, 1, `${name} / ${where}: one AI call, no second one`);
      assert.equal(w.client.pushes.length, 0, 'no push');
      assert.equal(r[0].type, 'flex', `${name} / ${where}`);
      assert.match(r[0].altText, /^What the history says: Kiak marked "Marketing plan" blocked: marketing plan blocked, waiting for the price list/, `${name} / ${where}`);
      const card = flat(r[0]); // (in the group a queued ✓ line may ride along as a second message)
      assert.match(card, /NOW/);
      assert.match(card, /\\"Marketing plan\\" \(Kiak\): Blocked: marketing plan blocked, waiting for the price list · due Fri 20 Nov/, 'and how it stands now');
      assert.doesNotMatch(card, /Team tasks|Budget sheet/, 'not the Team card, not unrelated rows');
      assert.doesNotMatch(flat(r), OLD);
    }
  }
});

test('history question + empty answer: every intent says so when nothing matches, never the Team card or the old sentence', async () => {
  for (const [name, out] of Object.entries(EMPTY)) {
    for (const where of ['direct', 'group']) {
      const w = await world();
      w.provider.next(out);
      const r = where === 'group' ? await w.say('Best', 'why is the venue not booked') : await w.dm('Best', 'why is the venue not booked');
      assert.equal(r[0].type, 'text', `${name} / ${where}`);
      assert.match(r[0].text, CANT, `${name} / ${where}`);
      assert.equal(w.provider.calls.length, 1);
    }
  }
});

test('history fallback: other wordings, the sender, an alias, Thai; a named task wins over a person', async () => {
  const w = await world();
  const ask = async (who, text, out = EMPTY.question) => { w.provider.next(out); return w.dm(who, text); };
  for (const text of ['who moved the marketing plan to blocked', 'who blocked the marketing plan', 'when was the marketing plan blocked', 'who is blocking the marketing plan', 'what happened to the marketing plan', 'ทำไม Kiak ติด', 'why is Kiakky stuck']) {
    assert.match((await ask('Best', text))[0].altText, /^What the history says: Kiak marked "Marketing plan" blocked/, text);
  }
  assert.match((await ask('Kiak', 'why am I blocked?'))[0].altText, /^What the history says: Kiak marked "Marketing plan" blocked/, 'I = the sender');
  const fin = await ask('Best', 'when did Jai finish the budget sheet');
  assert.match(fin[0].altText, /^What the history says: Jai marked "Budget sheet" done/);
  assert.doesNotMatch(flat(fin), /Marketing plan/);
  const did = await ask('Best', 'what did Kiak do today', EMPTY.team_status);
  assert.match(did[0].altText, /^What the history says · today: Kiak marked "Marketing plan" blocked/, 'the prompt\'s own example is not the Team card');
  // Names nothing in particular: the entries of that day (round 3: "today" reads only today's rows).
  const all = await ask('Best', 'what happened today', EMPTY.other);
  assert.match(all[0].altText, /^What happened · today: Jai marked "Budget sheet" done \/ Kiak marked/);
  const lately = await ask('Best', 'what happened lately', EMPTY.other);
  assert.match(lately[0].altText, /^What happened lately: Jai marked "Budget sheet" done \/ Kiak marked/);
  // The log is empty and the question names nothing.
  const fresh = await makeWorld();
  fresh.provider.next(EMPTY.question);
  assert.equal((await fresh.dm('Jai', 'what happened today'))[0].text, 'Nothing in the history today.');
  fresh.provider.next(EMPTY.question);
  assert.match((await fresh.dm('Jai', 'what happened lately'))[0].altText, /^What happened lately: nothing recorded yet/);
});

test('history fallback: "SAT" is the exam, never Saturday; a title word never matches a day or a reason in another row', async () => {
  const w = await makeWorld();
  await w.team.createTasks([{ title: 'SAT plan', owners: ['Kiak'], due: '2026-11-25' }, { title: 'Room booking', owners: ['Jai'], due: '2026-11-18' }, { title: 'Flyer', owners: ['Best'] }], 'Jai');
  await w.dm('Jai', 'push room booking to 21 Nov'); // the row reads: moved "Room booking" from Wed 18 Nov to Sat 21 Nov
  await w.dm('Best', 'flyer blocked, waiting for the SAT plan');
  assert.match(JSON.stringify(visibleActivity(await w.db.recentLog(50), (await w.team.memberByName('Jai')).pages)), /Sat 21 Nov/);
  w.provider.next(EMPTY.question);
  const r = await w.dm('Best', 'who moved the SAT plan');
  assert.doesNotMatch(flat(r), /Room booking|Flyer/, 'no row that only has "Sat" as a day or "SAT plan" in a reason');
  assert.equal(r[0].type, 'text');
  assert.match(r[0].text, /^"SAT plan" \(Kiak\): To do · due Wed 25 Nov\nThe history has nothing on who changed it or when\.$/);
});

test('history fallback: a task whose history is gone still answers from the task list; contacts are masked in the group', async () => {
  const w = await makeWorld();
  await w.db.insert('Tasks', { id: 'tk1', title: 'Venue booking', owner: 'Kiak', status: 'blocked', blocker: 'call 081-234-5678 or somchai.test@example.com', stream: 'Both', due: '2026-11-20' });
  w.provider.next(EMPTY.other);
  const r = await w.say('Best', 'why is Kiak blocked?');
  assert.equal(r[0].type, 'text');
  assert.match(r[0].text, /^"Venue booking" \(Kiak\): Blocked: call \[phone\] or \[email\] · due Fri 20 Nov\nThe history has nothing on who changed it or when\.$/);
  w.provider.next(EMPTY.other);
  assert.match((await w.dm('Best', 'why is Kiak blocked?'))[0].text, /081-234-5678/, '1:1 is not masked');
  // Blocked with no reason on record.
  await w.db.update('Tasks', 'id', 'tk1', { blocker: '' });
  w.provider.next(EMPTY.question);
  assert.match((await w.dm('Best', 'why is the venue booking stuck'))[0].text, /Blocked, no reason given/);
});

test('history fallback never takes over a real ask or a question back, and non-history questions are not "nothing in the data"', async () => {
  const w = await world();
  // The AI answered, or asked back: that is what is said.
  w.provider.next({ intent: 'question', answer: 'Kiak is waiting for the price list.' });
  assert.equal((await w.dm('Best', 'why is Kiak blocked?'))[0].text, 'Kiak is waiting for the price list.');
  w.provider.next({ intent: 'update_task', update: NO_UPDATE, clarify: 'Which task do you mean?' });
  assert.equal((await w.dm('Best', 'why not move it?'))[0].text, 'Which task do you mean?');
  w.provider.next({ intent: 'team_status', answer: 'Kiak marked it blocked this morning.' });
  assert.equal((await w.say('Best', 'why is Kiak blocked?'))[0].text, 'Kiak marked it blocked this morning.');
  // A task or a note whose text has "why" in it is still a task or a note.
  w.provider.next({ intent: 'create_tasks', tasks: [{ title: 'Find out why the flyer is late', owners: ['Kiak'], due_text: 'Friday', due_date: '2026-11-20', stream: 'Both', priority: 'med' }] });
  assert.match((await w.dm('Best', 'new task: Kiak: find out why the flyer is late by Friday'))[0].altText, /^New task to confirm: Find out why the flyer is late/);
  w.provider.next({ intent: 'add_item', item: item({ kind: 'note', title: 'Price', detail: 'Ask Best why the price changed' }) });
  assert.match((await w.dm('Jai', 'note: ask Best why the price changed'))[0].altText, /^New note to confirm: Price/);
  // The whole-team ask is still the Team card (by its content, not only its type).
  const calls = w.provider.calls.length;
  assert.match((await w.say('Jai', 'who is doing what'))[0].altText, /^Team tasks$/);
  assert.equal(w.provider.calls.length, calls, '"who is doing what" is a command: no AI at all');
  w.provider.next({ intent: 'team_status' });
  assert.match((await w.say('Jai', 'how is everyone doing'))[0].altText, /^Team tasks$/);
  w.provider.next({ intent: 'team_status', answer: '' });
  assert.match((await w.say('Jai', 'who is working on what right now'))[0].altText, /^Team tasks$/, 'not a history question');
  // Not a history question and no answer: the bot does not claim the data has nothing.
  for (const text of ['what price did we set for Thermo I', 'when is the next Thermo class', 'ok cool']) {
    w.provider.next({ intent: 'question', answer: '' });
    const r = await w.dm('Best', text);
    assert.equal(r[0].text, "Sorry, I couldn't get an answer for that. Try asking it another way.", text);
    assert.doesNotMatch(flat(r), OLD);
  }
  // The other intents keep their own question when it is not a history question.
  w.provider.next({ intent: 'create_tasks', tasks: [] });
  assert.match((await w.dm('Best', 'please add something for the launch'))[0].text, /What is the task, who does it/);
  assert.equal(w.client.pushes.length, 0);
});

test('history fallback follows the role: without the Tasks page no task rows and nobody else\'s tasks', async () => {
  const w = await world();
  await w.store.write({ op: 'set', path: 'settings/roles', data: { roles: [...normalizeRoles(null), { id: 'guest', name: 'Guest', color: '#111111', pages: { dashboard: 'view' } }] } });
  await w.setRole('Best', 'guest');
  w.provider.next(EMPTY.question);
  const dm = await w.dm('Best', 'why is Kiak blocked?');
  assert.match(dm[0].text, CANT, '1:1: a role without Tasks sees neither the row nor Kiak\'s task');
  assert.doesNotMatch(flat(dm), /Marketing plan|price list/);
  // In the group everyone reads the answer: with such a member there, a partner's question gets nothing either.
  w.provider.next(EMPTY.question);
  const group = await w.say('Jai', 'why is Kiak blocked?');
  assert.match(group[0].text, CANT);
  assert.doesNotMatch(flat(group), /Marketing plan|price list/);
});

test('subjects(): what a Log row is about (titles and people), from new and old rows; never days or reasons', () => {
  const row = (action, detail, who = 'Best') => ({ time: '2026-11-16T03:00:00Z', who, chat: 'board', action, detail });
  assert.deepEqual(subjects(row('postpone', logDetail({ title: 'Room booking', owner: 'Jai', from: '2026-11-18', to: '2026-11-21' }))), { titles: ['Room booking'], people: ['Best', 'Jai'] });
  assert.deepEqual(subjects(row('blocked', logDetail({ title: 'Flyer', owner: 'Kiak', reason: 'waiting for the SAT plan' }))), { titles: ['Flyer'], people: ['Best', 'Kiak'] });
  assert.deepEqual(subjects(row('assign', logDetail({ title: 'Flyer', from: 'Kiak', to: 'Jai' }))), { titles: ['Flyer'], people: ['Best', 'Jai', 'Kiak'] });
  assert.deepEqual(subjects(row('board_update', logDetail({ title: 'SAT flyer', owner: 'Kiak', rename: ['Flyer', 'SAT flyer'], owners: ['Pure', 'Kiak'] }))), { titles: ['SAT flyer', 'Flyer', 'SAT flyer'], people: ['Best', 'Kiak', 'Pure', 'Kiak'] });
  assert.deepEqual(subjects(row('create_tasks', logDetail({ titles: ['A plan', 'B plan'] }))).titles, ['A plan', 'B plan']);
  // Old plain-text rows.
  assert.deepEqual(subjects(row('postpone', 'Room booking -> 2026-11-21')).titles, ['Room booking']);
  assert.deepEqual(subjects(row('blocked', 'Flyer: waiting for the SAT plan')).titles, ['Flyer']);
  assert.deepEqual(subjects(row('create_tasks', 'A plan | B plan')).titles, ['A plan', 'B plan']);
  assert.deepEqual(subjects(row('done', 'Budget sheet')).titles, ['Budget sheet']);
  assert.deepEqual(subjects(row('team:setAccess', 'Kiak tutor')), { titles: [], people: ['Best', 'Kiak'] });
});

test('prompt: one rule for team facts names DATA, KNOWLEDGE and RECENT ACTIVITY together; the history rule points at it', () => {
  for (const chat of ['group', 'direct']) {
    const p = systemPrompt({ botName: 'Delta', chat });
    const facts = p.split('\n').filter((l) => /come ONLY from/.test(l));
    assert.equal(facts.length, 1);
    assert.match(facts[0], /DATA, KNOWLEDGE and RECENT ACTIVITY/);
    assert.doesNotMatch(p, /ONLY from DATA and KNOWLEDGE\.|RECENT ACTIVITY plus DATA/);
    assert.match(p, /intent question, and answer is never empty\. It is a team fact \(see TEAM FACTS\)/);
    assert.match(p, /provisional or open are not final/);
    assert.match(p, /team_status = ONLY an explicit ask for the whole team overview/);
  }
});

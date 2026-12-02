// Tasks and decisions remember the meeting they came from (Tasks column "meeting",
// decisions/<id>.meeting), so the board can show the flow Meeting -> Decisions -> Tasks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat, postbacks } from './helpers.js';
import { BoardStore, taskToDoc, docToTaskCols, meetingId } from '../src/board/store.js';
import { Db, MemoryBackend, SCHEMA } from '../src/sheets.js';
import { normalizeRoles } from '../src/roles.js';

const AI_MEETING = {
  is_meeting: true, title: 'Thermo I launch', date_text: '', attendees: ['J', 'Kiakky'],
  summary: 'Planned the first Thermodynamics I cohort.',
  decisions: ['Start Thermo I in January', 'Classes on Saturday mornings'],
  action_items: [
    { title: 'Thermo I lesson 1 slides', owners: ['Kiakky'], due_text: 'friday', due_date: '2026-11-20' },
    { title: 'Post the class schedule', owners: ['Best'], due_text: 'tomorrow', due_date: '2026-11-17' },
  ],
  open_questions: [],
};

async function readMeeting(w, who = 'Jai') {
  w.provider.next(AI_MEETING);
  const r = await w.dm(who, 'meeting notes: Thermo I in January, Saturday mornings. Kiak does lesson 1 slides by friday, Best posts the schedule tomorrow.');
  const save = postbacks(r).find((d) => d.startsWith('a=mok'));
  const id = new URLSearchParams(save).get('m');
  return { r, save, id, cancel: postbacks(r).find((d) => d.startsWith('a=mx')), confirm: postbacks(r).find((d) => d.startsWith('a=dok')) };
}

test('meeting column: an older Sheet gets "meeting" appended after "parent"; old rows read as no meeting', async () => {
  assert.deepEqual(SCHEMA.Tasks.slice(-2), ['parent', 'meeting']);
  const old = SCHEMA.Tasks.slice(0, -1); // a Sheet from before meetings were linked (has parent)
  const backend = new MemoryBackend({ Tasks: [old, ['t1', 'Old task']] });
  const db = new Db(backend, { ttlMs: 0 });
  await db.init(SCHEMA);
  assert.deepEqual(backend.tabs.Tasks[0], [...old, 'meeting'], 'appended at the end, nothing renamed');
  assert.equal((await db.all('Tasks'))[0].meeting, '');
  assert.equal(backend.tabs.Tasks[1][1], 'Old task', 'rows untouched');
});

test('meeting column: board doc <-> Sheet round-trip, a column not extra; junk ids dropped', async () => {
  const cols = docToTaskCols({ title: 'x', meeting: ' mt1 ' });
  assert.equal(cols.meeting, 'mt1');
  assert.equal(cols.extra, '', 'meeting is a column, not extra');
  assert.equal(docToTaskCols({ title: 'x', meeting: '../meetings/x' }).meeting, '');
  assert.equal(docToTaskCols({ title: 'x' }).meeting, '');
  assert.equal(taskToDoc({ title: 'x', meeting: 'mt1' }).meeting, 'mt1');
  assert.equal(taskToDoc({ title: 'x' }).meeting, '', 'missing column = no meeting');
  assert.equal(taskToDoc({ title: 'x', extra: '{"meeting":"mt0"}' }).meeting, 'mt0', 'kept from extra when the column is empty');
  assert.equal(meetingId('a b'), '');

  const w = await makeWorld();
  const store = new BoardStore({ db: w.db, team: w.team, now: () => new Date('2026-11-16T03:00:00Z') });
  await store.write({ op: 'set', path: 'tasks/t1', data: { title: 'Slides', owner: 'Kiak', meeting: 'mt1' } });
  assert.equal((await w.db.all('Tasks')).find((r) => r.id === 't1').meeting, 'mt1');
  assert.equal((await store.get('tasks/t1')).meeting, 'mt1');
  await store.write({ op: 'update', path: 'tasks/t1', data: { meeting: '' } });
  assert.equal((await store.get('tasks/t1')).meeting, '', 'unlinking clears the column');
  // A meeting id that doesn't exist is fine (the board just doesn't show the chip).
  await store.write({ op: 'update', path: 'tasks/t1', data: { meeting: 'gone' } });
  assert.equal((await store.get('tasks/t1')).meeting, 'gone');
  assert.equal((await w.team.task('t1')).meeting, 'gone');
});

test('LINE meeting: confirmed action items carry the meeting id; saved decisions carry it too', async () => {
  const w = await makeWorld();
  const { save, id, confirm } = await readMeeting(w);
  assert.ok(id);
  await w.tap('Jai', confirm);
  const tasks = await w.team.tasks();
  const linked = tasks.filter((t) => t.meeting === id);
  assert.deepEqual(linked.map((t) => t.title).sort(), ['Post the class schedule', 'Thermo I lesson 1 slides']);
  assert.equal(linked.find((t) => t.title.startsWith('Thermo')).owner, 'Kiak');

  assert.match((await w.tap('Jai', save))[0].altText, /^Meeting saved/);
  const docs = (await w.store.snapshot()).docs;
  assert.ok(docs[`meetings/${id}`], 'meeting saved under the same id the tasks point at');
  assert.equal(docs[`meetings/${id}`].taskIds, undefined, 'tasks point to the meeting, not the other way');
  assert.deepEqual([0, 1].map((i) => docs[`decisions/${id}-${i}`].meeting), [id, id]);
  assert.equal(docs[`decisions/${id}-0`].title, 'Start Thermo I in January');
  for (const t of linked) assert.equal(docs[`tasks/${t.id}`].meeting, id, 'board task docs carry it');

  // A task typed 1:1 has no meeting.
  w.provider.next({ intent: 'create_tasks', tasks: [{ title: 'Book the room', owners: ['me'], due_text: 'friday', due_date: '2026-11-20', stream: 'Uni', priority: 'med' }] });
  const r = await w.dm('Jai', 'book the room friday, me');
  await w.tap('Jai', postbacks(r).find((d) => d.startsWith('a=dok')));
  assert.equal((await w.team.tasks()).find((t) => t.title === 'Book the room').meeting, '');
});

test('LINE meeting: a task keeps its action line ("action"), also after its title is changed on the card', async () => {
  const w = await makeWorld();
  const { r, save, id, confirm } = await readMeeting(w);
  const dti = postbacks(r).find((d) => d.startsWith('a=dti') && new URLSearchParams(d).get('i') === '0');
  assert.ok(dti, 'title button on the draft card');
  await w.tap('Jai', dti);
  await w.dm('Jai', 'Prepare Thermo slides week 1');
  await w.tap('Jai', confirm);
  await w.tap('Jai', save);
  const docs = (await w.store.snapshot()).docs;
  const lines = docs[`meetings/${id}`].actions.split('\n');
  assert.equal(lines[0], 'Kiak: Thermo I lesson 1 slides (2026-11-20)');
  const tasks = Object.values(docs).filter((d) => d.meeting === id && d.title);
  const edited = tasks.find((t) => t.title === 'Prepare Thermo slides week 1');
  assert.ok(edited, 'title changed on the card');
  assert.equal(edited.action, lines[0], 'still points at its line on the meeting');
  assert.equal(tasks.find((t) => t.title === 'Post the class schedule').action, lines[1]);
  // a board edit keeps it (shallow merge); a task typed 1:1 has none
  await w.store.write({ op: 'update', path: Object.keys(docs).find((p) => docs[p] === edited), data: { status: 'doing' } });
  assert.equal(Object.values((await w.store.snapshot()).docs).find((d) => d.title === 'Prepare Thermo slides week 1').action, lines[0]);
  const plain = await w.team.createTasks([{ title: 'x', owners: [] }], 'Jai');
  assert.equal(plain[0].extra, '');
});

test('LINE meeting: cancelling the meeting card leaves the confirmed tasks valid (dangling id is harmless)', async () => {
  const w = await makeWorld();
  const { id, cancel, confirm } = await readMeeting(w);
  await w.tap('Jai', confirm);
  assert.match(flat(await w.tap('Jai', cancel)), /Meeting summary cancelled/);
  const docs = (await w.store.snapshot()).docs;
  assert.equal(docs[`meetings/${id}`], undefined);
  assert.equal(Object.keys(docs).filter((p) => p.startsWith('decisions/')).length, 0);
  const linked = Object.entries(docs).filter(([p, d]) => p.startsWith('tasks/') && d.meeting === id);
  assert.equal(linked.length, 2, 'tasks keep the id; the board ignores the missing meeting');
  // still editable like any task
  const [path] = linked[0];
  await w.store.write({ op: 'update', path, data: { status: 'doing' } });
  assert.equal((await w.store.get(path)).status, 'doing');
  assert.equal((await w.store.get(path)).meeting, id);
});

test('roles: a role without the Meetings page still sees tasks with a meeting id, not the meeting', async () => {
  const w = await makeWorld();
  const { save, id, confirm } = await readMeeting(w);
  await w.tap('Jai', confirm);
  await w.tap('Jai', save);
  await w.store.write({ op: 'set', path: 'settings/roles', data: { roles: [...normalizeRoles(null), { id: 'helper', name: 'Helper', color: '#111111', pages: { tasks: 'edit' } }] } });
  await w.setRole('Kiak', 'helper');
  const kiak = (await w.team.members()).find((m) => m.nickname === 'Kiak');
  const docs = (await w.store.snapshot(kiak)).docs;
  assert.equal(docs[`meetings/${id}`], undefined, 'no meeting');
  assert.equal(Object.keys(docs).filter((p) => p.startsWith('decisions/')).length, 0, 'no decisions');
  const linked = Object.values(docs).filter((d) => d.meeting === id && d.title);
  assert.equal(linked.length, 2, 'the linked tasks are there, with the id');

  // Tutor (meetings: view, decisions: none) sees the meeting but not its decisions.
  await w.setRole('Kiak', 'tutor');
  const tutor = (await w.team.members()).find((m) => m.nickname === 'Kiak');
  const t = (await w.store.snapshot(tutor)).docs;
  assert.ok(t[`meetings/${id}`]);
  assert.equal(t[`decisions/${id}-0`], undefined);
});

test('a tutor saving a meeting: decisions are not recorded, tasks still link (role has no decisions edit)', async () => {
  const w = await makeWorld();
  await w.setRole('Kiak', 'tutor');
  const { save, id, confirm } = await readMeeting(w, 'Kiak');
  await w.tap('Kiak', confirm);
  await w.tap('Kiak', save);
  const docs = (await w.store.snapshot()).docs;
  assert.ok(docs[`meetings/${id}`]);
  assert.equal(Object.keys(docs).filter((p) => p.startsWith('decisions/')).length, 0);
  assert.equal((await w.team.tasks()).filter((t) => t.meeting === id).length, 2);
});

test('members on the board carry aliases (for matching task owners), never LINE ids', async () => {
  const w = await makeWorld();
  const docs = (await w.store.snapshot()).docs;
  assert.deepEqual(docs['members/m-kiak'].aliases, ['Kiakky']);
  assert.deepEqual(docs['members/m-jai'].aliases, ['J']);
  assert.doesNotMatch(JSON.stringify(docs['members/m-kiak']), /Ukiak/);
});

test('"0 open": owners typed in the Sheet as an alias, @name or with an honorific count for that member', async () => {
  const w = await makeWorld();
  const row = (id, owner) => ({ id, title: 'Task ' + id, owner, status: 'todo', stream: 'Uni' });
  await w.db.insert('Tasks', [row('a', 'Kiakky'), row('b', '@best'), row("c", "P'Kiak & J"), row('d', ' Khun Best , Mew'), row('e', ''), row('f', 'kiak / Kiak')]);
  const docs = (await w.store.snapshot()).docs;
  assert.equal(docs['tasks/a'].owner, 'Kiak', 'alias -> nickname');
  assert.equal(docs['tasks/b'].owner, 'Best', 'leading @ and case ignored');
  assert.equal(docs['tasks/c'].owner, 'Kiak, Jai', 'honorific ignored, & splits');
  assert.equal(docs['tasks/d'].owner, 'Best, Mew', 'someone not on the team list stays as typed');
  assert.equal(docs['tasks/e'].owner, 'Unassigned');
  assert.equal(docs['tasks/f'].owner, 'Kiak', 'no duplicates');
  const open = (nick) => Object.entries(docs).filter(([p, d]) => p.startsWith('tasks/') && d.owner.split(', ').includes(nick)).length;
  assert.deepEqual([open('Kiak'), open('Best'), open('Jai')], [3, 2, 1]);
  // The bot's own write path maps the same way.
  assert.equal(await w.store.ownerNicknames('kiakky & @J'), 'Kiak, Jai');
});

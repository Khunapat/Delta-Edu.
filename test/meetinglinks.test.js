// Tasks and decisions remember the meeting they came from (Tasks column "meeting",
// decisions/<id>.meeting), so the board can show the flow Meeting -> Decisions -> Tasks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat, postbacks } from './helpers.js';
import { BoardStore, taskToDoc, docToTaskCols, meetingId } from '../src/board/store.js';
import { Db, MemoryBackend, SCHEMA } from '../src/sheets.js';
import { normalizeRoles } from '../src/roles.js';

const AI_MEETING = {
  is_meeting: true, title: 'Thermo I launch', date_text: 'today', attendees: ['J', 'Kiakky'],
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
  // The day is said in the notes ("today"): a meeting card without one asks for it before Save.
  const r = await w.dm(who, 'meeting notes: today we planned Thermo I in January, Saturday mornings. Kiak does lesson 1 slides by friday, Best posts the schedule tomorrow.');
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

// Changed with the fix: a default tutor (Meetings view only) can no longer save minutes at all
// (test/roles.test.js). This is the custom role that may: Meetings edit, Decisions none.
test('a role with Meetings edit but no Decisions saves minutes: no decision documents, the decided lines are not shown back, tasks still link', async () => {
  const w = await makeWorld();
  await w.store.write({ op: 'set', path: 'settings/roles', data: { roles: [...normalizeRoles(null), { id: 'scribe', name: 'Scribe', color: '#111111', pages: { dashboard: 'view', meetings: 'edit', tasks: 'edit' } }] } });
  await w.setRole('Kiak', 'scribe');
  const DECIDED = /Start Thermo I in January|Classes on Saturday mornings/;
  const { r, save, id, confirm } = await readMeeting(w, 'Kiak');
  assert.match(r[0].altText, /^Meeting summary/);
  assert.doesNotMatch(flat(r), DECIDED, 'the card to confirm does not show the decided lines');
  assert.match(flat(r), /2 decided lines kept for the partners/);
  await w.tap('Kiak', confirm);
  const saved = await w.tap('Kiak', save);
  assert.match(saved[0].altText, /^Meeting saved/);
  assert.doesNotMatch(flat(saved), DECIDED, 'nor the saved card');
  const docs = (await w.store.snapshot()).docs;
  assert.match(docs[`meetings/${id}`].decisions, DECIDED, 'the lines are kept in the meeting for a partner to record');
  assert.equal(Object.keys(docs).filter((p) => p.startsWith('decisions/')).length, 0, 'no decision documents');
  assert.equal((await w.team.tasks()).filter((t) => t.meeting === id).length, 2);
  const kiak = (await w.team.members()).find((m) => m.nickname === 'Kiak');
  const mine = (await w.store.snapshot(kiak)).docs[`meetings/${id}`];
  assert.ok(mine && !('decisions' in mine), 'their own board view has the meeting without the field');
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

// ---- One action line = one task, whether it is made on the board or confirmed in LINE ----
test('action line id: the server\'s actionTaskId gives the same ids as the board page\'s copy (shared vectors)', async () => {
  const { actionTaskId, sameLine } = await import('../src/meetings.js');
  const line = 'Kiak: Make the flyer (2026-12-05)';
  // The same values are pinned for the page's function in test/boardflow.test.js.
  assert.equal(actionTaskId('g1', line, 0), 'masw41tp0ygr');
  assert.equal(actionTaskId('g1', '  kiak:  make the FLYER (2026-12-05) ', 0), 'masw41tp0ygr', 'case and spacing do not count');
  assert.equal(actionTaskId('g1', line), 'masw41tp0ygr');
  assert.equal(actionTaskId('tsxaaoxa', 'Kiak: ทำสไลด์ Thermo', 0), 'mao3l0kuj3s8', 'a Thai line');
  assert.equal(actionTaskId('g1', 'Best: Call the venue', 1), 'maxsw1seazgm');
  const ids = [['g1', line, 0], ['g2', line, 0], ['g1', line, 1], ['g1', 'Jai: Send the recap', 0], ['g1', 'Kiak: Send the recap', 0]].map((a) => actionTaskId(...a));
  assert.equal(new Set(ids).size, ids.length, 'meeting, owner and n all change the id');
  for (const id of ids) assert.match(id, /^ma[a-z0-9]{10}$/);
  assert.equal(sameLine('  Kiak:  Make   the FLYER '), 'kiak: make the flyer');
});

test('board "Make task" first, then Confirm in LINE: one task for the line, and LINE says it is already there', async () => {
  const { actionTaskId } = await import('../src/meetings.js');
  const w = await makeWorld();
  const { save, id, confirm } = await readMeeting(w);
  await w.tap('Jai', save);
  const lines = (await w.store.get(`meetings/${id}`)).actions.split('\n');
  assert.deepEqual(lines, ['Kiak: Thermo I lesson 1 slides (2026-11-20)', 'Best: Post the class schedule (2026-11-17)']);
  // Best makes the first line a task on the board (the page writes it with "create" at the line's id).
  const made = await w.store.write({ op: 'create', path: `tasks/${actionTaskId(id, lines[0], 0)}`, data: { title: 'Thermo I lesson 1 slides', owner: 'Kiak', due: '2026-11-20', meeting: id, action: lines[0] } }, { by: 'Best' });
  assert.equal(made.after.meeting, id);
  // Jai then confirms the task cards in LINE.
  const r = await w.tap('Jai', confirm);
  assert.match(r[0].altText, /^Added 1 task$/);
  assert.match(flat(r), /Already a task on the board: \\"Thermo I lesson 1 slides\\"\. I didn't add it again\./);
  const rows = (await w.db.all('Tasks')).filter((t) => t.meeting === id);
  assert.deepEqual(rows.map((t) => [t.id, t.title, t.source]).sort(), [
    [actionTaskId(id, lines[0], 0), 'Thermo I lesson 1 slides', 'board'],
    [actionTaskId(id, lines[1], 0), 'Post the class schedule', 'line'],
  ].sort(), 'one row per line; the LINE one has the line\'s own id too');
  assert.deepEqual((await w.db.all('Log')).filter((x) => x.action === 'create_tasks').map((x) => JSON.parse(x.detail).titles), [['Post the class schedule']]);
});

test('Confirm in LINE first, then a stale board saves the same line: the board\'s create is refused (409), still one task', async () => {
  const { actionTaskId } = await import('../src/meetings.js');
  const w = await makeWorld();
  const { save, id, confirm } = await readMeeting(w);
  await w.tap('Jai', save);
  await w.tap('Jai', confirm);
  const lines = (await w.store.get(`meetings/${id}`)).actions.split('\n');
  assert.deepEqual((await w.db.all('Tasks')).map((t) => t.id).sort(), lines.map((l) => actionTaskId(id, l, 0)).sort());
  await assert.rejects(
    w.store.write({ op: 'create', path: `tasks/${actionTaskId(id, lines[0], 0)}`, data: { title: 'Thermo I lesson 1 slides', owner: 'Kiak', meeting: id, action: lines[0] } }, { by: 'Best' }),
    (e) => e.status === 409 && e.message === 'exists',
  );
  assert.equal((await w.db.all('Tasks')).length, 2);
  // Everything already made on the board: Confirm adds nothing and says so (no empty "Added 0 tasks" card).
  const v = await makeWorld();
  const again = await readMeeting(v);
  await v.tap('Jai', again.save);
  const ls = (await v.store.get(`meetings/${again.id}`)).actions.split('\n');
  for (const l of ls) await v.store.write({ op: 'create', path: `tasks/${actionTaskId(again.id, l, 0)}`, data: { title: l.replace(/^[^:]+: | \(.*$/g, ''), owner: l.split(':')[0], meeting: again.id, action: l } }, { by: 'Best' });
  const r = await v.tap('Jai', again.confirm);
  assert.equal(r.length, 1);
  assert.match(r[0].text, /^Already tasks on the board: .*I didn't add them again\.$/);
  assert.equal((await v.db.all('Tasks')).length, 2);
  // A task that is not from a meeting keeps a random id.
  v.provider.next({ intent: 'create_tasks', tasks: [{ title: 'Flyer', owners: ['Kiak'], due_text: 'friday', due_date: '2026-11-20', stream: 'Both', priority: 'med' }] });
  const card = await v.dm('Jai', 'new task: Kiak makes the flyer by friday');
  await v.tap('Jai', postbacks(card).find((d) => d.startsWith('a=dok')));
  assert.equal((await v.db.all('Tasks')).find((t) => t.title === 'Flyer').id.length, 8, 'a random id, not a line id');
});

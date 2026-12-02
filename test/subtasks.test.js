import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat } from './helpers.js';
import { BoardStore, taskToDoc, docToTaskCols } from '../src/board/store.js';
import { Db, MemoryBackend, SCHEMA } from '../src/sheets.js';
import { withFamily } from '../src/team.js';
import { contextBlock } from '../src/ai/brain.js';
import * as F from '../src/flex.js';
import { readFileSync } from 'node:fs';

async function boardWorld() {
  const w = await makeWorld();
  w.store = new BoardStore({ db: w.db, team: w.team, now: () => new Date('2026-11-16T03:00:00Z') });
  return w;
}
const texts = (msgs) => { const out = []; JSON.stringify(msgs, (k, v) => { if (k === 'text' && typeof v === 'string') out.push(v); return v; }); return out; };

test('subtasks: parent is a real Tasks column; older Sheets get it appended', async () => {
  assert.equal(SCHEMA.Tasks.at(-2), 'parent');
  const old = SCHEMA.Tasks.slice(0, -2);
  const backend = new MemoryBackend({ Tasks: [old, ['t1', 'Old task']] });
  const db = new Db(backend, { ttlMs: 0 });
  await db.init(SCHEMA);
  assert.deepEqual(backend.tabs.Tasks[0], [...old, 'parent', 'meeting'], 'columns added at the end, nothing renamed');
  assert.equal((await db.all('Tasks'))[0].parent, '');
});

test('subtasks: parent round-trips between board and Sheet, not into extra', async () => {
  const cols = docToTaskCols({ title: 'x', parent: ' p1 ' });
  assert.equal(cols.parent, 'p1');
  assert.equal(cols.extra, '', 'parent is a column, not extra');
  assert.equal(taskToDoc({ title: 'x', parent: 'p1' }).parent, 'p1');
  assert.equal(taskToDoc({ title: 'x' }).parent, '', 'missing column = no parent');

  const w = await boardWorld();
  await w.store.write({ op: 'set', path: 'tasks/p1', data: { title: 'Thermo I launch', stream: 'Uni' } });
  await w.store.write({ op: 'set', path: 'tasks/c1', data: { title: 'Lesson 1 slides', parent: 'p1', stream: 'Uni', owner: 'Unassigned', status: 'todo', priority: 'med', due: '' } });
  assert.equal((await w.db.all('Tasks')).find((r) => r.id === 'c1').parent, 'p1');
  assert.equal((await w.store.get('tasks/c1')).parent, 'p1');
  assert.equal((await w.store.get('tasks/p1')).parent, '');
  // a bot-made task can be moved under a parent and back out
  const [t] = await w.team.createTasks([{ title: 'Worked examples', owners: ['Kiak'] }], 'Jai');
  assert.equal((await w.team.task(t.id)).parent, '');
  await w.store.write({ op: 'update', path: `tasks/${t.id}`, data: { parent: 'p1' } });
  assert.equal((await w.team.task(t.id)).parent, 'p1');
  await w.store.write({ op: 'update', path: `tasks/${t.id}`, data: { parent: '' } });
  assert.equal((await w.team.task(t.id)).parent, '');
});

test('subtasks: the server rejects self, loops and unknown parents with 400', async () => {
  const w = await boardWorld();
  await w.store.write({ op: 'set', path: 'tasks/a', data: { title: 'A' } });
  await w.store.write({ op: 'set', path: 'tasks/b', data: { title: 'B', parent: 'a' } });
  await w.store.write({ op: 'set', path: 'tasks/c', data: { title: 'C', parent: 'b' } });
  const is400 = (re) => (e) => e.status === 400 && re.test(e.message);
  await assert.rejects(w.store.write({ op: 'update', path: 'tasks/a', data: { parent: 'a' } }), is400(/own parent/));
  await assert.rejects(w.store.write({ op: 'update', path: 'tasks/a', data: { parent: 'b' } }), is400(/already a subtask/), 'A -> B -> A');
  await assert.rejects(w.store.write({ op: 'update', path: 'tasks/a', data: { parent: 'c' } }), is400(/already a subtask/), 'deeper loop');
  await assert.rejects(w.store.write({ op: 'set', path: 'tasks/d', data: { title: 'D', parent: 'nope' } }), is400(/no longer exists/));
  assert.equal(await w.store.get('tasks/d'), null, 'nothing saved');
  assert.equal((await w.store.get('tasks/a')).parent, '');
  // other edits to a subtask are fine (parent unchanged)
  await w.store.write({ op: 'update', path: 'tasks/c', data: { status: 'doing' } });
  assert.equal((await w.store.get('tasks/c')).parent, 'b');
});

test('subtasks: two opposite parent writes at the same time cannot make a loop', async () => {
  const w = await boardWorld();
  await w.store.write({ op: 'set', path: 'tasks/x', data: { title: 'X' } });
  await w.store.write({ op: 'set', path: 'tasks/y', data: { title: 'Y' } });
  const res = await Promise.allSettled([
    w.store.write({ op: 'update', path: 'tasks/x', data: { parent: 'y' } }),
    w.store.write({ op: 'update', path: 'tasks/y', data: { parent: 'x' } }),
  ]);
  assert.deepEqual(res.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.equal(res[1].reason.status, 400);
  const rows = Object.fromEntries((await w.db.all('Tasks', { fresh: true })).map((r) => [r.id, r.parent]));
  assert.deepEqual([rows.x, rows.y], ['y', ''], 'no loop in the Sheet');
  // a failed task write does not block the next one
  await w.store.write({ op: 'update', path: 'tasks/y', data: { title: 'Y2' } });
  assert.equal((await w.store.get('tasks/y')).title, 'Y2');
});

test('subtasks: deleting a parent leaves its subtasks as normal tasks', async () => {
  const w = await boardWorld();
  await w.store.write({ op: 'set', path: 'tasks/p', data: { title: 'Parent' } });
  await w.store.write({ op: 'set', path: 'tasks/k', data: { title: 'Kid', parent: 'p' } });
  await w.store.write({ op: 'delete', path: 'tasks/p' });
  assert.equal((await w.store.get('tasks/k')).parent, '', 'board sees no parent');
  const kid = await w.team.task('k');
  assert.equal(kid.parent, '');
  assert.equal(kid._parentTitle, '');
  // the child can still be edited, and given a new parent
  await w.store.write({ op: 'update', path: 'tasks/k', data: { title: 'Kid 2' } });
  await w.store.write({ op: 'set', path: 'tasks/q', data: { title: 'New parent' } });
  await w.store.write({ op: 'update', path: 'tasks/k', data: { parent: 'q' } });
  assert.equal((await w.team.task('k'))._parentTitle, 'New parent');
});

test('subtasks: team.tasks() gives parent title and subtask counts from one read', async () => {
  const w = await boardWorld();
  await w.store.write({ op: 'set', path: 'tasks/p', data: { title: 'Thermo I launch' } });
  await w.store.write({ op: 'set', path: 'tasks/s1', data: { title: 'Slides', parent: 'p', status: 'done' } });
  await w.store.write({ op: 'set', path: 'tasks/s2', data: { title: 'Worksheet', parent: 'p' } });
  await w.store.write({ op: 'set', path: 'tasks/s3', data: { title: 'Quiz', parent: 'p' } });
  const before = w.backend.calls;
  const list = await w.team.tasks();
  assert.equal(w.backend.calls - before, 1, 'one Sheet read for the whole list');
  const by = Object.fromEntries(list.map((x) => [x.id, x]));
  assert.deepEqual([by.p._subDone, by.p._subTotal, by.p._parentTitle], [1, 3, '']);
  assert.equal(by.s2._parentTitle, 'Thermo I launch');
  assert.equal(by.s2._subTotal, 0);
  // self-parent typed by hand in the Sheet counts as none
  assert.equal(withFamily([{ id: 'x', title: 'X', parent: 'x' }])[0].parent, '');
});

test('subtasks: LINE cards show "part of" on a subtask and "Subtasks 2/3 done" on a parent', async () => {
  const today = '2026-11-16';
  const parent = { id: 'p', title: 'Thermo I launch', owner: 'Kiak', stream: 'Uni', status: 'doing', due: '2026-11-20', _subDone: 2, _subTotal: 3 };
  const kid = { id: 'k', title: 'Lesson 1 slides', owner: 'Kiak', stream: 'Uni', status: 'todo', due: '2026-11-18', parent: 'p', _parentTitle: 'Thermo I launch' };
  const plain = { id: 'z', title: 'Flyer', owner: 'Pure', stream: 'LITE', status: 'todo', due: '' };

  assert.ok(texts(F.taskBubble(kid, today)).includes('↳ part of Thermo I launch'));
  assert.ok(texts(F.taskBubble(parent, today)).includes('Subtasks 2/3 done'));
  assert.doesNotMatch(flat(F.taskBubble(plain, today)), /part of|Subtasks/);

  assert.ok(texts(F.resultMessage({ kind: 'done', task: { ...kid, status: 'done' }, today })).includes('↳ part of Thermo I launch'));
  assert.ok(texts(F.resultMessage({ kind: 'postpone', task: parent, today })).includes('Subtasks 2/3 done'));

  const digest = F.digestMessages({ greeting: 'Good morning', today, sections: [{ label: 'Due soon', tasks: [parent, kid, plain] }], actionable: [] });
  const dt = texts(digest);
  assert.ok(dt.some((x) => /^Uni · .* · Subtasks 2\/3 done$/.test(x)), 'parent line in the digest');
  assert.ok(dt.includes('↳ part of Thermo I launch'), 'subtask line in the digest');
});

test('subtasks: the bot\'s own task cards and the AI context carry the parent', async () => {
  const w = await boardWorld();
  await w.store.write({ op: 'set', path: 'tasks/p', data: { title: 'Thermo I launch', owner: 'Jai', notify: false } });
  await w.store.write({ op: 'set', path: 'tasks/k', data: { title: 'Lesson 1 slides', owner: 'Jai', parent: 'p', notify: false } });
  const mine = flat(await w.dm('Jai', 'my tasks'));
  assert.match(mine, /↳ part of Thermo I launch/);
  assert.match(mine, /Subtasks 0\/1 done/);
  assert.match(flat(await w.tap('Jai', 'a=td&t=k')), /↳ part of Thermo I launch/, 'done card');

  const ctx = contextBlock({ today: '2026-11-16', sender: 'Jai', members: await w.team.members(), streams: [], tasks: await w.team.tasks(), milestones: [] });
  assert.match(ctx, /Lesson 1 slides \(part of Thermo I launch\) \| Jai/);
});

// ---- The board page's side of the contract: run its own code against a small db stub ----
const PAGE = readFileSync(new URL('../board/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** Source of the block that starts at `marker`, up to its matching closing brace (skips strings and comments). */
function pageBlock(marker) {
  const at = PAGE.indexOf(marker);
  assert.ok(at >= 0, `board page has ${marker}`);
  let i = PAGE.indexOf('{', at), depth = 0, q = '';
  for (; i < PAGE.length; i++) {
    const c = PAGE[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = ''; continue; }
    if (c === '/' && PAGE[i + 1] === '/') i = PAGE.indexOf('\n', i);
    else if (c === '/' && PAGE[i + 1] === '*') i = PAGE.indexOf('*/', i) + 1;
    else if (c === '"' || c === "'" || c === '`') q = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return PAGE.slice(at, i + 1);
  }
  throw new Error('unclosed ' + marker);
}
function pageEnv(tasks) {
  const writes = [];
  const doc = (p) => ({ update: async (d) => { writes.push(['update', p, d]); }, delete: async () => { writes.push(['delete', p]); } });
  const env = {
    writes,
    state: { sel: new Set(), tasks, db: { doc, collection: (c) => ({ add: async (d) => { writes.push(['add', c, d]); } }) } },
    write: async (fn) => { await fn(); return true; },
    childrenOf: (id) => tasks.filter((x) => x.parent === id),
    taskMap: () => new Map(tasks.map((x) => [x.id, x])),
    stamp: () => 'now', toast: () => {}, render: () => {}, subWord: (n) => (n === 1 ? 'subtask' : 'subtasks'),
  };
  return env;
}
const run = (src, env, name) => new Function(...Object.keys(env), `${src}\nreturn ${name};`)(...Object.values(env));

test('board page: deleting a task clears each subtask\'s parent before the delete', async () => {
  const tasks = [{ id: 'p', parent: '' }, { id: 'k1', parent: 'p' }, { id: 'k2', parent: 'p' }, { id: 'z', parent: '' }];
  const env = pageEnv(tasks);
  const deleteTasks = run(pageBlock('async function deleteTasks(ids)'), env, 'deleteTasks');
  assert.equal(await deleteTasks(['p']), true);
  assert.deepEqual(env.writes, [
    ['update', 'tasks/k1', { parent: '', updated: 'now' }],
    ['update', 'tasks/k2', { parent: '', updated: 'now' }],
    ['delete', 'tasks/p'],
  ]);
  // a subtask deleted together with its parent is not updated first
  const env2 = pageEnv([{ id: 'p', parent: '' }, { id: 'k1', parent: 'p' }]);
  await run(pageBlock('async function deleteTasks(ids)'), env2, 'deleteTasks')(['p', 'k1']);
  assert.deepEqual(env2.writes, [['delete', 'tasks/p'], ['delete', 'tasks/k1']]);
});

test('board page: quick-create sends the contract body; the edit form sends parent "" for none', async () => {
  const parent = { id: 'p', title: 'Thermo I launch', stream: 'LITE', parent: '' };
  const env = pageEnv([parent]);
  Object.assign(env, { t: parent, iNew: { value: '  Lesson 1 slides ', focus() {} }, iWho: { value: '' } });
  const create = run(pageBlock('const create = async () =>').replace(/^const create = /, 'const create = ') + ';', env, 'create');
  await create();
  assert.equal(env.writes.length, 1);
  const [op, coll, body] = env.writes[0];
  assert.deepEqual([op, coll], ['add', 'tasks']);
  assert.deepEqual({ title: body.title, parent: body.parent, stream: body.stream, owner: body.owner, status: body.status, priority: body.priority, due: body.due },
    { title: 'Lesson 1 slides', parent: 'p', stream: 'LITE', owner: '', status: 'todo', priority: 'med', due: '' });

  // edit form: the body always carries the picked parent, and the picker starts at "" (None)
  assert.match(pageBlock('function openTaskDialog(t, preset)'), /const body = \{[^}]*\bparent, updated:stamp\(\) \}/);
  const pf = pageBlock('function parentField(initial, selfId, onChange)');
  assert.match(pf, /let val = [^;]*\? initial : "";/);
  assert.match(pf, /get: \(\) => val/);
  // only a changed parent is cycle-checked, like the server (an old loop never blocks a save)
  assert.match(pageBlock('function openTaskDialog(t, preset)'), /parent !== \(t\.parent\|\|""\) && \(parent === t\.id \|\| descendantIds/);
});

test('board page: no null children in replaceChildren, phones don\'t auto-focus the link search', () => {
  for (const line of PAGE.split('\n').filter((l) => l.includes('replaceChildren(') && /: null\b/.test(l))) {
    assert.match(line, /\.filter\(Boolean\)/, 'replaceChildren prints null as text: ' + line.trim().slice(0, 80));
  }
  assert.match(pageBlock('function subtaskPanel(t, pendingParent)'), /if \(!on && wideFinePointer\(\)\) link\.input\.focus\(\)/);
  assert.match(PAGE, /@media \(max-width:860px\),\(pointer:coarse\)\{\.sub-add \.tpick-list\{position:static/);
});

test('board page: every inline script parses', () => {
  const scripts = [...PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 1);
  for (const src of scripts) assert.doesNotThrow(() => new Function(src));
});

// Board page, outside review round 3: Record decision with two editors, the sidebar after a resize,
// motion (bars once, reduced motion followed live) and Make task from an agreed decision.
// The page is one inline script; these tests run its helpers on their own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PAGE = readFileSync(fileURLToPath(new URL('../board/index.html', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
/** Source of the block that starts at `marker`, up to its matching closing brace. */
function block(marker) {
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
function lineOf(marker) {
  const at = PAGE.indexOf(marker);
  assert.ok(at >= 0, `board page has ${marker}`);
  return PAGE.slice(at, PAGE.indexOf('\n', at));
}
/** The page's lines from `from` up to (not including) `to`. */
function between(from, to) {
  const a = PAGE.indexOf(from), b = PAGE.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `board page has ${from} ... ${to}`);
  return PAGE.slice(a, b);
}
const run = (src, env, names) => new Function(...Object.keys(env), `${src}\nreturn {${names}};`)(...Object.values(env));
const str = (v) => (typeof v === 'string' ? v.trim() : (typeof v === 'number' ? String(v) : ''));
const lines = (s) => String(s || '').split('\n').map((x) => x.replace(/^\s*[-•*]\s*/, '').trim()).filter(Boolean);
const clone = (x) => JSON.parse(JSON.stringify(x));

// ---------- C1: Record decision, two editors with the same starting view ----------

/** A server holding decisions, like the board store: create() refuses a document that is there (code "exists"). */
function server(start) {
  const docs = new Map(start.map((d) => [d.id, clone(d)]));
  return { docs, list: () => [...docs.values()].map(clone) };
}
/** One browser: its own copy of the decisions (what it saw when the page loaded), the page's recordDecision on top.
    Like client.js, a refused create reloads the list before the error reaches the page. */
function editor(srv, meetings, opts = {}) {
  const state = { decisions: srv.list(), tasks: [], meetings, members: [] };
  const sent = [], toasts = [], shown = [];
  let gate = null;
  const db = {
    doc: (p) => ({
      create: async (d) => {
        sent.push(['create', p]);
        if (gate) await gate;
        const id = p.split('/')[1];
        if (srv.docs.has(id)) { state.decisions = srv.list(); throw Object.assign(new Error('exists'), { code: 'exists' }); }
        srv.docs.set(id, { id, ...clone(d) });
      },
      set: async (d) => { sent.push(['set', p]); srv.docs.set(p.split('/')[1], { id: p.split('/')[1], ...clone(d) }); },
    }),
    collection: (c) => ({ add: async (d) => { const id = 'r' + srv.docs.size; sent.push(['add', c + '/' + id]); srv.docs.set(id, { id, ...clone(d) }); } }),
  };
  state.db = db;
  const env = { state, str, lines, isDate: () => false, memberByName: () => null, hasOwner: () => false, canEdit: () => true, stamp: () => 'now',
    meetPanel: null, toast: (m) => toasts.push(m), console: { warn() {} } };
  const src = [
    block('const sameText = (a,b) =>') + ';',
    lineOf('const actionKey ='),
    block('function parseAction(line, fromLine)'),
    block('function splitNames(s)'),
    block('function decOfMeeting(d, m)'),
    block('function actionTaskId(meetingId, line, n)'),
    lineOf('const DEC_TRIES ='),
    block('function decisionId(m, x, n)'),
    block('function meetingLinks(m)'),
    'const recording = new Set();',
    lineOf('const writable ='),
    block('async function recordDecision(m, x, show)'),
  ].join('\n');
  const fns = run(src, env, 'recordDecision, meetingLinks, decisionId');
  return { state, sent, toasts, shown, ...fns, hold() { let open; gate = new Promise((r) => { open = r; }); return () => { gate = null; open(); }; },
    record: (m, i) => fns.recordDecision(m, fns.meetingLinks(m).decLines.find((x) => x.i === i), (d) => shown.push(d.id)) };
}
const G1 = { id: 'g1', title: 'Weekly partners meeting', date: '2026-12-01', decisions: 'Open SAT\nPrice the LITE course' };
const forG1 = (srv) => [...srv.docs.values()].filter((d) => d.meeting === 'g1');

test('C1 Record decision: two editors, the usual id free -> one decision, the second sees "Already recorded"', async () => {
  const srv = server([]);
  const a = editor(srv, [G1]), b = editor(srv, [G1]);
  assert.equal(await a.record(G1, 1), true);
  assert.equal(await b.record(G1, 1), true, 'the line is done for the second editor too');
  assert.equal(forG1(srv).length, 1);
  assert.deepEqual(a.sent, [['create', 'decisions/g1-1']], 'written with create, never set');
  assert.deepEqual(b.sent, [['create', 'decisions/g1-1']]);
  assert.deepEqual(b.toasts, ['Already recorded']);
  assert.deepEqual(b.shown, ['g1-1'], 'the existing decision is shown');
  assert.deepEqual(a.toasts, ['Decision recorded']);
});

test('C1 Record decision: the usual id holds another decision -> both editors ask for the same fallback id, one row', async () => {
  // g1-0 belongs to another meeting's decision: both editors see that and step to the fallback id
  const other = { id: 'g1-0', title: 'Something else', meeting: 'g2', status: 'agreed' };
  const srv = server([other]);
  const a = editor(srv, [G1]), b = editor(srv, [G1]);
  // the two clicks cross: both checks pass before either write lands
  const openA = a.hold(), openB = b.hold();
  const pa = a.record(G1, 0), pb = b.record(G1, 0);
  openA(); await pa; openB(); await pb;
  const mine = forG1(srv);
  assert.equal(mine.length, 1, 'one decision for the line, not two');
  assert.equal(srv.docs.get('g1-0').title, 'Something else', 'the other decision is never painted over');
  assert.equal(a.sent[0][1], b.sent[0][1], 'the same id in both browsers');
  assert.equal(a.sent[0][1], 'decisions/' + a.decisionId(G1, { text: 'Open SAT', i: 0 }, 1));
  assert.match(a.sent[0][1], /^decisions\/md[0-9a-z]{10}$/);
  assert.ok(a.sent.every((s) => s[0] === 'create') && b.sent.every((s) => s[0] === 'create'));
  assert.deepEqual(b.toasts, ['Already recorded']);
  assert.deepEqual(b.shown, [mine[0].id]);
  // the fallback id counts as this line's: the line is recorded (also after the decision is retitled)
  srv.docs.get(mine[0].id).title = 'Open SAT in January';
  const c = editor(srv, [G1]);
  assert.deepEqual(c.meetingLinks(G1).decLines.map((x) => x.i), [1]);
});

test('C1 Record decision: the fallback id holds a DIFFERENT decision (not in this view) -> the next suffix', async () => {
  const srv = server([{ id: 'g1-0', title: 'Something else', meeting: 'g2' }]);
  const probe = editor(srv, [G1]);
  const id1 = probe.decisionId(G1, { text: 'Open SAT', i: 0 }, 1), id2 = probe.decisionId(G1, { text: 'Open SAT', i: 0 }, 2);
  assert.notEqual(id1, id2);
  const a = editor(srv, [G1]);
  // someone else's decision lands on id1 after this page loaded
  srv.docs.set(id1, { id: id1, title: 'Another meeting thing', meeting: 'g7' });
  assert.equal(await a.record(G1, 0), true);
  assert.deepEqual(a.sent.map((s) => s[1]), ['decisions/' + id1, 'decisions/' + id2]);
  assert.equal(srv.docs.get(id1).title, 'Another meeting thing');
  assert.equal(srv.docs.get(id2).title, 'Open SAT');
  assert.deepEqual(a.toasts, ['Decision recorded']);
});

test('C1 Record decision: ids are fixed (no random, no clock); a failed save frees the button', async () => {
  const src = block('function decisionId(m, x, n)');
  assert.doesNotMatch(src, /random|Date|crypto/i);
  const srv = server([]);
  const a = editor(srv, [G1]);
  assert.equal(a.decisionId(G1, { text: 'Open SAT', i: 0 }, 0), 'g1-0');
  const long = { id: 'x'.repeat(90), decisions: 'A' };
  assert.match(a.decisionId(long, { text: 'A', i: 0 }, 0), /^md[0-9a-z]{10}$/, 'an id too long for the usual form');
  // two lines with the same words get different fallback ids
  assert.notEqual(a.decisionId(G1, { text: 'Same', i: 0 }, 1), a.decisionId(G1, { text: 'Same', i: 1 }, 1));
  a.state.db.doc = () => ({ create: async () => { throw Object.assign(new Error('Could not save'), { code: 'failed' }); } });
  assert.equal(await a.record(G1, 1), false);
  assert.deepEqual(a.toasts, ["Couldn't save: Could not save"]);
  assert.equal(await a.record(G1, 1), false, 'still failing, but tried again: the button was freed');
  assert.equal(a.toasts.length, 2);
  // the meeting page hands recordDecision a way to show the decision that was already there
  assert.match(block('function openMeetingRead(m0)'), /recordDecision\(m, x, \(d\) => openDecDialog\(d, \{back\}\)\)/);
});

// ---------- C2: the sidebar after the phone menu strip ----------

test('C2 menu pill: after the phone strip, a wider window gets a pill as wide as the menu (no sideways scroll)', () => {
  const pill = { style: {}, animate() {} };
  const box = { offsetHeight: 400, scrollLeft: 0, scrollTo() {}, content: 534, clientWidth: 358, offsetWidth: 358 };
  // the pill is absolute, inset 0: it is the menu's width unless a width is set, and a set width widens what scrolls
  Object.defineProperty(box, 'scrollWidth', { get: () => Math.max(box.content, pill.style.width ? parseFloat(pill.style.width) : box.clientWidth) });
  pill.parentElement = box;
  const arrows = { 'nav-l': {}, 'nav-r': {} };
  const $ = (id) => (id === 'nav-pill' ? pill : id === 'nav' ? box : arrows[id]);
  const env = { $, REDUCE: true, MOTION: { pill: 170 }, anim: () => null };
  const src = ['let pillRect = null;', block('function slidePill(target, instant)'), block('function navArrows()')].join('\n');
  const { slidePill } = run(src, env, 'slidePill');
  const target = { offsetLeft: 120, offsetTop: 0, offsetWidth: 90, offsetHeight: 36 };
  slidePill(target, true);
  assert.equal(pill.style.width, '534px', 'the phone strip: the pill reaches the last item');
  // widen to the desktop sidebar: the menu is 199 px and its items fit
  Object.assign(box, { content: 199, clientWidth: 199, offsetWidth: 199 });
  slidePill({ offsetLeft: 0, offsetTop: 40, offsetWidth: 199, offsetHeight: 36 }, true);
  assert.equal(pill.style.width, '199px');
  assert.equal(box.scrollWidth, box.clientWidth, 'nothing to scroll sideways');
  // the page measures again on every width change
  assert.match(PAGE, /new ResizeObserver\(\(\)=>\{[^\n]*slidePill\(document\.querySelector\("#nav a\.on"\), true\)/);
});

// ---------- C3: motion ----------

/** The page's motion block on fake DOM nodes; matchMedia can be switched like the OS setting. */
function motion({ reduce = false } = {}) {
  const calls = [], listeners = [];
  const mq = { matches: reduce, addEventListener: (t, fn) => { if (t === 'change') listeners.push(fn); } };
  const running = [];
  const doc = { getAnimations: () => running.slice() };
  const win = { matchMedia: () => mq };
  const frames = [];
  const env = { window: win, matchMedia: win.matchMedia, document: doc, performance: { now: () => 0 }, requestAnimationFrame: (f) => frames.push(f),
    $: () => ({}), console };
  const src = between('  // ---------- motion ----------', '  // On phones the menu is one strip');
  const rest = [block('function countUp(el, dur)'), between('  // A freshly shown view', '  // ---------- live status ----------')].join('\n');
  const M = run(src + '\n' + rest, env, 'enter, countUp, get REDUCE(){ return REDUCE; }');
  /** A bar element with a value (its inline style). */
  const bar = (style) => ({ style, getAttribute: (k) => (k === 'style' ? style : null), animate: (kf, o) => { calls.push(['bar', style]); const a = { finish() { a.done = true; } }; running.push(a); return a; } });
  const root = (id, bars) => ({ id, animate: () => { calls.push(['page', id]); return null; },
    querySelectorAll: (sel) => (/pbar|qbar|hbar|ffill|\.bar/.test(sel) && !/gauge/.test(sel) && /\.tstat \.pbar i/.test(sel) ? bars : []) });
  return { M, calls, bar, root, flip: (on) => { mq.matches = on; listeners.forEach((fn) => fn({ matches: on })); }, running, frames, listeners };
}

test('C3 bars grow in once a visit (or when the value changed), not on every page switch', () => {
  const w = motion();
  const bars = () => [w.bar('width:40%'), w.bar('width:75%')];
  w.M.enter(w.root('v-dashboard', bars()));
  assert.equal(w.calls.filter((c) => c[0] === 'bar').length, 2, 'first time shown: they grow');
  w.calls.length = 0;
  w.M.enter(w.root('v-tasks', []));
  w.M.enter(w.root('v-dashboard', bars()));
  assert.deepEqual(w.calls.filter((c) => c[0] === 'bar'), [], 'back on the page: shown as they are');
  assert.deepEqual(w.calls.filter((c) => c[0] === 'page'), [['page', 'v-tasks'], ['page', 'v-dashboard']], 'the quick page fade stays');
  w.calls.length = 0;
  w.M.enter(w.root('v-dashboard', [w.bar('width:40%'), w.bar('width:80%')]));
  assert.deepEqual(w.calls.filter((c) => c[0] === 'bar'), [['bar', 'width:80%']], 'only the bar whose value changed');
});

test('C3 reduced motion is followed live: turning it on stops running motion and the next switches; off brings it back', () => {
  const w = motion();
  assert.equal(w.M.REDUCE, false);
  w.M.enter(w.root('v-dashboard', [w.bar('width:10%')]));
  assert.equal(w.running.length, 1);
  assert.equal(w.listeners.length >= 1, true, 'the page listens to the setting');
  w.flip(true);
  assert.equal(w.M.REDUCE, true);
  assert.equal(w.running[0].done, true, 'a running bar jumps to its end');
  w.calls.length = 0;
  w.M.enter(w.root('v-finance', [w.bar('width:50%')]));
  assert.deepEqual(w.calls, [], 'no page fade, no bars');
  // a count-up already on its way shows the real number at the next frame
  const el = { textContent: '1,250' };
  const w2 = motion();
  w2.M.countUp(el, 380);
  assert.equal(el.textContent, '0');
  w2.flip(true);
  w2.frames.shift()(100);
  assert.equal(el.textContent, '1,250');
  assert.equal(w2.frames.length, 0, 'and stops');
  w.flip(false);
  assert.equal(w.M.REDUCE, false);
  // slideSeg, slidePill and the theme switch read the live value
  assert.match(block('function slideSeg(seg, btn, instant)'), /REDUCE/);
  const theme = between('$("theme-btn").addEventListener("click"', '// ---------- motion ----------');
  assert.match(theme, /if \(!document\.startViewTransition \|\| REDUCE\)/);
  assert.doesNotMatch(theme, /matchMedia/);
  assert.doesNotMatch(PAGE, /const REDUCE =/);
});

// ---------- C4: Make task from an agreed decision ----------

function decTask({ editTasks = true, meetings = [G1] } = {}) {
  const opened = [];
  const state = { meetings, decisions: [], tasks: [] };
  const env = { state, str, canEdit: (p) => (p === 'tasks' ? editTasks : true), openTaskDialog: (t, preset) => opened.push([t, preset]),
    h: (tag, attrs, ...kids) => ({ tag, attrs, kids }) };
  const src = [block('function decOfMeeting(d, m)'), block('function decisionTask(d, back)'), block('function decTaskBtn(d')].join('\n');
  return { opened, ...run(src, env, 'decisionTask, decTaskBtn') };
}

test('C4 Make task from an agreed decision: the Add task dialog with its title and its meeting', () => {
  const w = decTask();
  const back = () => {};
  w.decisionTask({ id: 'g1-1', title: 'Price the LITE course', status: 'agreed', meeting: 'g1' }, back);
  assert.deepEqual(w.opened, [[null, { title: 'Price the LITE course', meeting: 'g1', back }]]);
  // a decision from an older bot build (no meeting field, id <meeting>-<n>) still finds its meeting
  w.decisionTask({ id: 'g1-0', title: 'Open SAT', status: 'agreed', meeting: '' }, back);
  assert.equal(w.opened[1][1].meeting, 'g1');
  // no meeting (or one that was deleted): From meeting stays None
  w.decisionTask({ id: 'dx', title: 'Hire a tutor', status: 'agreed', meeting: 'gone' }, null);
  assert.equal(w.opened[2][1].meeting, '');
  // a long title is cut to what a task title takes
  w.decisionTask({ id: 'dy', title: 'x'.repeat(170), status: 'agreed', meeting: '' }, null);
  assert.equal(w.opened[3][1].title.length, 140);
  // the button: only for an agreed decision, only for someone who can edit Tasks
  assert.equal(w.decTaskBtn({ id: 'a', title: 'A', status: 'open' }), null);
  assert.equal(w.decTaskBtn({ id: 'a', title: 'A', status: 'dropped' }), null);
  const btn = w.decTaskBtn({ id: 'a', title: 'A', status: 'agreed' });
  assert.equal(btn.tag, 'button');
  assert.ok(btn.kids.includes('Make task'));
  const ro = decTask({ editTasks: false });
  assert.equal(ro.decTaskBtn({ id: 'a', title: 'A', status: 'agreed' }), null);
  ro.decisionTask({ id: 'a', title: 'A', status: 'agreed' });
  assert.deepEqual(ro.opened, []);
});

test('C4 Make task: in the decision dialog (even for a role that only views Decisions) and on the meeting page', () => {
  const dlg = block('function openDecDialog(d, preset)');
  assert.match(dlg, /decTaskBtn\(d, /);
  // roOpts drops "extra" for a view-only Decisions role: the Make task button is added after it
  assert.match(dlg, /const opts = roOpts\("decisions"/);
  const read = block('function openMeetingRead(m0)');
  assert.match(read, /decTaskBtn\(d, back\)/);
  // the task schema has no decision column: the link is the meeting only
  assert.doesNotMatch(block('function decisionTask(d, back)'), /decision:/);
  assert.doesNotMatch(block('function cleanTask(id,d)'), /decision/);
});

// ---------- Review round 3: reduced motion reaches ::before / ::after ----------

test('R3 reduced motion: the reduce rule also stops ::before / ::after (banner slabs, the live dot ping)', () => {
  const at = PAGE.indexOf('@media (prefers-reduced-motion: reduce){');
  assert.ok(at >= 0, 'a reduced-motion block');
  const css = block('@media (prefers-reduced-motion: reduce){');
  const rule = css.match(/\{([^{}]*)\{([^{}]*)\}/);
  const sel = rule[1].split(',').map((s) => s.trim());
  for (const s of ['*', '*::before', '*::after']) assert.ok(sel.includes(s), `reduce rule covers ${s}: ${rule[1]}`);
  assert.match(rule[2], /animation:none !important/);
  assert.match(rule[2], /transition:none !important/);
  // every endless animation in the page sits on an element or on its ::before / ::after
  const endless = [...PAGE.matchAll(/^([^\n{}]*)\{[^{}]*\binfinite\b/gm)].map((m) => m[1]);
  assert.ok(endless.length >= 3, 'the page has its endless animations');
  for (const s of endless) assert.doesNotMatch(s, /::(?!before|after)[a-z-]+/, `endless animation on ${s}`);
});

// ---------- Review round 3: Make task in the decision dialog keeps typed edits ----------

/** openDecDialog with the page's own Make task helpers; elements are plain objects, the store is in memory. */
function decDialog(d0, { editDecisions = true } = {}) {
  const state = { meetings: [G1], decisions: [clone(d0)], tasks: [], members: [], meName: 'Alex', db: null };
  const shown = [], toasts = [], writes = [];
  let overlay = null;
  const el = (tag, attrs, kids) => ({ tag, attrs: attrs || {}, kids, value: '', disabled: false, classList: { remove() {}, add() {} } });
  state.db = { doc: (p) => ({ update: async (b) => { writes.push([p, clone(b)]); const x = state.decisions.find((y) => 'decisions/' + y.id === p); Object.assign(x, clone(b)); } }),
    collection: () => ({ add: async () => {} }) };
  const env = {
    state, str, toast: (m) => toasts.push(m), stamp: () => 'now',
    canEdit: (p) => (p === 'decisions' ? editDecisions : true), canView: () => true,
    $: (id) => (id === 'overlay' ? overlay : null),
    h: (tag, attrs, ...kids) => el(tag, attrs, kids),
    inputEl: (type, v) => Object.assign(el('input'), { value: v == null ? '' : String(v) }),
    areaEl: (v) => Object.assign(el('textarea'), { value: v || '' }),
    selectEl: (o, v) => Object.assign(el('select'), { value: v || '' }),
    meetingSelect: (v) => ({ el: el('select'), shown: v || '', get: () => v || '' }),
    field: (label, input) => ({ label, input }),
    people: () => [], AREAS: ['Operations'], DSTATUS: { open: 'Open', agreed: 'Agreed', dropped: 'Dropped' },
    roOpts: (page, o) => o, openAgreeDialog: () => {},
    write: async (fn, msg) => { await fn(); toasts.push(msg); return true; },
    modal: (title, fields, save, opts) => { overlay = {}; shown.push({ title, fields, save, opts, kind: 'decision' }); },
    openTaskDialog: (t, preset) => { overlay = {}; shown.push({ kind: 'task', t, preset }); },
  };
  const src = [block('function decOfMeeting(d, m)'), block('function decisionTask(d, back)'), block('function decTaskBtn(d'),
    block('function openDecDialog(d, preset)')].join('\n');
  const w = run(src, env, 'openDecDialog');
  const input = (dlg, label) => dlg.fields.kids.find((f) => f && f.label === label).input;
  const makeTask = (dlg) => [].concat(dlg.opts.extra).find((b) => b && b.kids && b.kids.includes('Make task'));
  const closeAll = () => { overlay = null; };
  return { ...w, state, shown, toasts, writes, input, makeTask, closeAll };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test('R3 Make task in the decision dialog: typed edits are saved first, not thrown away', async () => {
  const w = decDialog({ id: 'g1-1', title: 'Run an open-house week', area: 'Operations', status: 'agreed', owner: '', due: '', outcome: 'Old outcome', meeting: 'g1' });
  w.openDecDialog(w.state.decisions[0]);
  const dlg = w.shown[0];
  w.input(dlg, 'Outcome').value = 'Open house runs 10-14 Feb, Bam leads';
  w.input(dlg, 'What do we need to decide?').value = 'Run an open-house week in Feb';
  w.makeTask(dlg).attrs.onclick({ stopPropagation() {} });
  await settle(); await settle();
  assert.equal(w.writes.length, 1, 'the decision is saved before the task dialog opens');
  assert.equal(w.state.decisions[0].outcome, 'Open house runs 10-14 Feb, Bam leads');
  const task = w.shown.find((x) => x.kind === 'task');
  assert.ok(task, 'then the Add task dialog');
  assert.equal(task.preset.title, 'Run an open-house week in Feb', 'the task gets the title as typed');
  // Cancel in Add task: the decision opens again with what was typed
  w.closeAll(); task.preset.back();
  const again = w.shown.at(-1);
  assert.equal(again.kind, 'decision');
  assert.equal(w.input(again, 'Outcome').value, 'Open house runs 10-14 Feb, Bam leads');
});

test('R3 Make task in the decision dialog: nothing changed -> no save; a failed save keeps the dialog', async () => {
  const d = { id: 'g1-1', title: 'Run an open-house week', area: 'Operations', status: 'agreed', owner: '', due: '', outcome: 'Old', meeting: 'g1' };
  const w = decDialog(d);
  w.openDecDialog(w.state.decisions[0]);
  w.makeTask(w.shown[0]).attrs.onclick({ stopPropagation() {} });
  await settle(); await settle();
  assert.equal(w.writes.length, 0, 'unchanged: no write');
  assert.equal(w.shown.at(-1).kind, 'task');
  // title cleared: the save says why and the task dialog does not open
  const v = decDialog(d);
  v.openDecDialog(v.state.decisions[0]);
  v.input(v.shown[0], 'What do we need to decide?').value = '  ';
  v.makeTask(v.shown[0]).attrs.onclick({ stopPropagation() {} });
  await settle(); await settle();
  assert.equal(v.writes.length, 0);
  assert.equal(v.shown.at(-1).kind, 'decision');
  assert.ok(v.toasts.includes('Add a title first'));
  // status moved away from agreed, then Make task: saved, and the bot says why there is no task
  const u = decDialog(d);
  u.openDecDialog(u.state.decisions[0]);
  u.input(u.shown[0], 'Status').value = 'open';
  u.makeTask(u.shown[0]).attrs.onclick({ stopPropagation() {} });
  await settle(); await settle();
  assert.equal(u.writes.length, 1);
  assert.equal(u.shown.at(-1).kind, 'decision');
  assert.ok(u.toasts.some((m) => /agreed/i.test(m)), u.toasts.join(' | '));
});

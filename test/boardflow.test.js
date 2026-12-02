// Board page (board/index.html): menu order, the Board | Calendar | Timeline switch, the meeting flow
// (decisions, linked tasks, action items -> tasks), quick page switches and open-task counts by alias.
// The page is one inline script; these tests run its helpers on their own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A Windows checkout may hold the page with CRLF line ends: read it as LF, so the checks below mean the same everywhere.
const PAGE = readFileSync(fileURLToPath(new URL('../board/index.html', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
/** Source of the block that starts at `marker`, up to its matching closing brace (skips strings, regexes are kept simple). */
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
const run = (src, env, names) => new Function(...Object.keys(env), `${src}\nreturn {${names}};`)(...Object.values(env));
const str = (v) => (typeof v === 'string' ? v.trim() : (typeof v === 'number' ? String(v) : ''));
const lines = (s) => String(s || '').split('\n').map((x) => x.replace(/^\s*[-•*]\s*/, '').trim()).filter(Boolean);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

/** The name helpers with a team list. */
function names(members) {
  const state = { members, tasks: [], meetings: [], decisions: [] };
  const src = [
    block('const ownersOf = (t) =>') + ';',
    block('function normName(s)'),
    block('function nameIndex()'),
    'const memberByName = (name) => nameIndex().get(normName(name)) || null;',
    block('const personKey = (name) =>') + ';',
    block('const hasOwner = (t, o) =>') + ';',
  ].join('\n');
  return { state, ...run(src, { state, nameIdxOf: null, nameIdx: new Map() }, 'ownersOf, normName, memberByName, hasOwner') };
}

test('board menu: Meetings > Decisions > Tasks > Timeline > Classes > Finance, then the rest', () => {
  const nav = [...PAGE.matchAll(/<a href="#(\w+)" data-view="\1" title="[^"]+">/g)].map((m) => m[1]);
  assert.deepEqual(nav, ['dashboard', 'meetings', 'decisions', 'tasks', 'timeline', 'classes', 'finance', 'brands', 'notes', 'feedback', 'team']);
  assert.match(PAGE, /const VIEWS = \["dashboard","meetings","decisions","tasks","timeline","classes","finance","brands","notes","feedback","team"\]/);
  // the switch sits on both pages; its buttons follow what the role may open
  for (const id of ['tk-seg', 'tl-seg']) {
    const seg = PAGE.slice(PAGE.indexOf(`id="${id}"`), PAGE.indexOf('</div>', PAGE.indexOf(`id="${id}"`)));
    assert.deepEqual([...seg.matchAll(/data-mode="(\w+)">(\w+)</g)].map((m) => m[1] + ':' + m[2]), ['board:Board', 'calendar:Calendar', 'line:Timeline']);
  }
  assert.match(block('function applyPerms()'), /\.vseg button\[data-mode="board"\]', canView\("tasks"\)/);
  // one filter (state.f) for the Tasks board, the calendar and the timeline
  assert.match(block('function tlItems(withClasses)'), /if \(!matchesFilters\(t\)\) return;/);
  assert.match(block('function renderTimeline(today)'), /fillTaskFilters\(\$\("tf-stream"\), \$\("tf-owner"\)\)/);
  assert.match(block('function renderBoard(today)'), /fillTaskFilters\(\$\("f-stream"\), \$\("f-owner"\)\)/);
});

test('board "0 open": owner names match nicknames and aliases (case, spaces, @, Khun/P\'/K.); others stay separate', () => {
  const { ownersOf, normName, memberByName, hasOwner } = names([
    { nickname: 'Jai', aliases: ['Jay'] }, { nickname: 'Best', aliases: ['Bestie'] }, { nickname: 'Kiak', aliases: [] }, { nickname: 'Khunapat', aliases: [] },
  ]);
  assert.deepEqual(ownersOf({ owner: "Khun Best & P'Kiak" }), ['Khun Best', "P'Kiak"]);
  assert.deepEqual(ownersOf({ owner: 'Best/Kiak and Jai, ' }), ['Best', 'Kiak', 'Jai']);
  assert.deepEqual(ownersOf({ owner: '' }), ['Unassigned']);
  for (const n of ['@jai ', ' JAI', 'jay', 'Khun Jai', "P'Jai", 'p’ jai', 'K. Jai', 'k.jai']) assert.equal(memberByName(n)?.nickname, 'Jai', n);
  assert.equal(memberByName('bestie')?.nickname, 'Best');
  assert.equal(memberByName('Khunapat')?.nickname, 'Khunapat', 'a name starting with "khun" is not cut');
  assert.equal(normName('Khunapat'), 'khunapat');
  assert.equal(memberByName('Somchai'), null);
  assert.equal(hasOwner({ owner: '@jai, bestie' }, 'Jai'), true);
  assert.equal(hasOwner({ owner: '@jai, bestie' }, 'Best'), true);
  assert.equal(hasOwner({ owner: 'Somchai' }, 'somchai '), true);
  assert.equal(hasOwner({ owner: 'Somchai' }, 'Jai'), false);
  // the Team page puts unknown owners under "Not on the team list" and counts aliases for their member
  const members = block('function renderMembers(today, roles, byRole)');
  assert.match(members, /if \(memberByName\(n\)\) return false;/);
  assert.match(block('function workload(name, open, today)'), /hasOwner\(t,name\)/);
});

/** One whole line of the page's script (for one-line helpers written as arrows). */
function lineOf(marker) {
  const at = PAGE.indexOf(marker);
  assert.ok(at >= 0, `board page has ${marker}`);
  return PAGE.slice(at, PAGE.indexOf('\n', at));
}
/** parseAction, meetingLinks, recordDecision and the Make-task save from the page, on a team of Jai, Kiak, Pure (+ Best when asked). */
function meetingHelpers(members = [{ nickname: 'Jai', aliases: [] }, { nickname: 'Kiak', aliases: ['Kiakky'] }, { nickname: 'Pure', aliases: [] }], extra = {}) {
  const N = names(members);
  const state = Object.assign(N.state, { decisions: [], tasks: [], meetings: [] }, extra.state || {});
  const env = { state, str, lines, isDate, memberByName: N.memberByName, hasOwner: N.hasOwner, canEdit: () => true, stamp: () => 'now',
    write: extra.write || (async (fn) => { await fn(); return true; }), meetPanel: null };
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
    block('function alike(a, b)'),
    block('function sameItem(a, b)'),
    block('function editedActions(m, actions)'),
    'const recording = new Set();',
    'const writable = () => !!state.db;',
    block('async function recordDecision(m, x, show)'),
    'const meetingById = (id) => (id ? state.meetings.find((m) => m.id === id) || null : null);',
    lineOf('const ACTION_TAKEN ='),
    lineOf('const ACTION_CHANGED ='),
    block('async function makeActionTask(body)'),
  ].join('\n');
  env.toast = extra.toast || (() => {});
  env.console = { warn() {} };
  return { state, ...run(src, env, 'parseAction, meetingLinks, sameText, recordDecision, recording, actionTaskId, decisionId, makeActionTask, alike, sameItem, editedActions, actionKey') };
}

test('board meeting flow: action lines -> task presets; decisions and tasks linked by meeting id', () => {
  const { state, parseAction, meetingLinks, sameText } = meetingHelpers();
  assert.deepEqual(parseAction('Jai: SAT Math flyer (2026-12-10)'), { title: 'SAT Math flyer', owner: 'Jai', due: '2026-12-10' });
  assert.deepEqual(parseAction('Kiak, Pure: Call the venue'), { title: 'Call the venue', owner: 'Kiak, Pure', due: '' });
  assert.deepEqual(parseAction('?: Draft the welcome email (2026-12-01)'), { title: 'Draft the welcome email', owner: '', due: '2026-12-01' });
  assert.deepEqual(parseAction('Ask about pricing: SAT or GED'), { title: 'Ask about pricing: SAT or GED', owner: '', due: '' }, 'a sentence keeps its colon');
  assert.deepEqual(parseAction('Call at 10:30'), { title: 'Call at 10:30', owner: '', due: '' });
  assert.ok(sameText(' SAT  math Flyer', 'sat math flyer'));

  state.tasks = [{ id: 't1', title: 'SAT Math flyer', owner: 'Jai', meeting: 'g1', status: 'doing' }, { id: 't2', title: 'Other', meeting: 'g2' }, { id: 't3', title: 'Call the venue', meeting: '' }];
  state.decisions = [{ id: 'g1-0', title: 'Open SAT Math in January', meeting: 'g1' }, { id: 'd9', title: 'Price the LITE course', meeting: '' }];
  const L = meetingLinks({ id: 'g1', decisions: 'Open SAT Math in January\n- Price the LITE course', actions: 'Jai: SAT Math flyer (2026-12-10)\nKiak, Pure: Call the venue' });
  assert.deepEqual(L.tasks.map((t) => t.id), ['t1']);
  assert.deepEqual(L.decs.map((d) => d.id), ['g1-0']);
  assert.deepEqual(L.decLines, [{ text: 'Price the LITE course', i: 1 }], 'a decision with the same title on another meeting (or none) is not this one');
  assert.deepEqual(L.actions.map((a) => a.title), ['Call the venue'], 'only tasks linked to this meeting count as made');
});

test('board meeting flow: an owner prefix is cut only when it is people (bot lines: always; typed lines: team names)', () => {
  const { parseAction } = meetingHelpers();
  // typed on the board: a label that isn't a team name stays in the title ("SAT" is the exam)
  for (const line of ['Note: check the room', 'Venue: book the hall', 'SAT: book venue', 'Budget: ask Best for numbers', 'Somchai: book the room'])
    assert.deepEqual(parseAction(line), { title: line, owner: '', due: '' }, line);
  assert.deepEqual(parseAction('kiakky & @Jai: Prepare slides'), { title: 'Prepare slides', owner: 'Kiak, Jai', due: '' }, 'aliases and @ are team names');
  // written by the bot ("owners: title"): owners not on the team list are still cut, but aren't owners
  assert.deepEqual(parseAction("P' Ploy: call venue", true), { title: 'call venue', owner: '', due: '' });
  assert.deepEqual(parseAction('Ajarn Somchai, Kiak: book room (2026-12-04)', true), { title: 'book room', owner: 'Kiak', due: '2026-12-04' });
  assert.deepEqual(parseAction('?: Ask about pricing: SAT or GED', true), { title: 'Ask about pricing: SAT or GED', owner: '', due: '' }, 'only the first ": "');
  assert.deepEqual(parseAction('No prefix at all', true), { title: 'No prefix at all', owner: '', due: '' });
});

test('board meeting flow: each task covers one action line; same title for two people; edited titles still count', () => {
  const { state, meetingLinks } = meetingHelpers();
  // two people with the same job: only Kiak's is a task, Jai's stays listed
  state.tasks = [{ id: 'a3', title: 'Prepare slides', owner: 'Kiak', meeting: 'm1' }];
  let L = meetingLinks({ id: 'm1', source: 'board', actions: 'Kiak: Prepare slides\nJai: Prepare slides' });
  assert.deepEqual(L.actions.map((a) => a.line), ['Jai: Prepare slides']);
  // a task can't cover two lines, even with no owners on the lines
  state.tasks = [{ id: 'a4', title: 'Prepare slides', owner: 'Kiak', meeting: 'm1' }];
  L = meetingLinks({ id: 'm1', source: 'board', actions: 'Prepare slides\nPrepare slides' });
  assert.equal(L.actions.length, 1);
  // LINE: the title was changed on the draft card, the task keeps its line ("action")
  state.tasks = [{ id: 'b1', title: 'Prepare Thermo slides week 1', owner: 'Best', meeting: 'm2', action: 'Best: Write Thermo slides' }];
  L = meetingLinks({ id: 'm2', source: 'line', actions: 'Best: Write Thermo slides\nKiak: Post the schedule (2026-12-05)' });
  assert.deepEqual(L.actions.map((a) => a.line), ['Kiak: Post the schedule (2026-12-05)']);
  // LINE: an owner not on the team list still matches the task made in LINE by its title
  state.tasks = [{ id: 'b2', title: 'call venue', owner: 'Pure', meeting: 'm3' }];
  assert.deepEqual(meetingLinks({ id: 'm3', source: 'line', actions: "P' Ploy: call venue" }).actions, []);
});

test('board meeting flow: decision lines are recorded once (changed title, old bot decisions, double click)', async () => {
  const writes = [];
  let release; const gate = new Promise((r) => { release = r; });
  const { state, meetingLinks, recordDecision } = meetingHelpers(undefined, {
    state: { db: {
      doc: (p) => ({ create: async (d) => { await gate; writes.push(['create', p, d]); } }),
      collection: (c) => ({ add: async (d) => { writes.push(['add', c, d]); } }) } },
  });
  // m1-0 was saved by the bot and later retitled: line 0 is recorded; 2 lines -> 2 decisions in the list count
  state.decisions = [{ id: 'm1-0', title: 'Open SAT in January', meeting: 'm1' }];
  const m1 = { id: 'm1', title: 'Weekly', date: '2026-12-01', decisions: 'Open SAT in Jan\nPrice the LITE course' };
  let L = meetingLinks(m1);
  assert.deepEqual(L.decLines, [{ text: 'Price the LITE course', i: 1 }]);
  assert.equal(L.decs.length + L.decLines.length, 2);
  assert.equal(await (release(), recordDecision(m1, { text: 'Open SAT in Jan', i: 0 })), false, 'recorded line: nothing written');
  assert.equal(writes.length, 0);
  // a double click while the first write is on its way writes once
  const [a, b] = await Promise.all([recordDecision(m1, { text: 'Price the LITE course', i: 1 }), recordDecision(m1, { text: 'Price the LITE course', i: 1 })]);
  assert.deepEqual([a, b], [true, false]);
  assert.deepEqual(writes.map((w) => w[1]), ['decisions/m1-1']);
  // a decision saved by an older bot build (no meeting field, id <meeting>-<n>) counts for its meeting
  state.decisions = [{ id: 'g1-0', title: 'Open SAT Math in January', meeting: '' }, { id: 'g10-0', title: 'Other meeting', meeting: '' }];
  const g1 = { id: 'g1', title: 'Old', date: '2026-11-01', decisions: 'Open SAT Math in January' };
  L = meetingLinks(g1);
  assert.deepEqual([L.decs.map((d) => d.id), L.decLines], [['g1-0'], []]);
  assert.equal(await recordDecision(g1, { text: 'Open SAT Math in January', i: 0 }), false);
  assert.equal(writes.length, 1);
});

test('board meeting flow: Record decision and Make task send the contract bodies', async () => {
  const writes = [];
  const { recordDecision, decisionId } = meetingHelpers(undefined, { state: { decisions: [{ id: 'g1-0', title: 'Open SAT', meeting: 'g2' }], db: {
    doc: (p) => ({ create: async (d) => { writes.push(['create', p, d]); } }),
    collection: (c) => ({ add: async (d) => { writes.push(['add', c, d]); } }) } } });
  const m = { id: 'g1', title: 'Weekly partners meeting', date: '2026-12-01', decisions: 'Open SAT\nPrice the LITE course' };
  assert.equal(await recordDecision(m, { text: 'Price the LITE course', i: 1 }), true);
  assert.deepEqual(writes.at(-1), ['create', 'decisions/g1-1', { title: 'Price the LITE course', area: 'Meeting', status: 'agreed', outcome: 'Weekly partners meeting · 2026-12-01',
    owner: '', due: '', meeting: 'g1', source: 'board', created: 'now', updated: 'now' }]);
  // the id the bot would use is held by another meeting's decision: the line's fixed fallback id instead of overwriting
  assert.equal(await recordDecision(m, { text: 'Open SAT', i: 0 }), true);
  assert.deepEqual(writes.at(-1).slice(0, 2), ['create', 'decisions/' + decisionId(m, { text: 'Open SAT', i: 0 }, 1)]);

  // Make task opens the task dialog prefilled with the meeting and its line; the dialog saves both
  const read = block('function openMeetingRead(m0)');
  assert.match(read, /openTaskDialog\(null, \{title:a\.title, owner:a\.owner, due:a\.due, meeting:m\.id, action:a\.line, back\}\)/);
  assert.match(read, /"Record decision"/);
  assert.match(read, /disabled:recording\.has\(/, 'the button is off while its write is on its way');
  assert.match(read, /"Add task from this meeting"/);
  const dlg = block('function openTaskDialog(t, preset)');
  assert.match(dlg, /meeting:preset\.meeting\|\|""/);
  assert.match(dlg, /if \(isNew && t\.action && body\.meeting === t\.meeting\) body\.action = t\.action;/);
  assert.match(dlg, /body\.meeting = iMeet && \(isNew \|\| iMeet\.get\(\) !== iMeet\.shown\) \? iMeet\.get\(\) : \(t\.meeting\|\|""\);/);
  assert.match(dlg, /field\("From meeting",iMeet\.el,true\)/);
  assert.match(block('function openDecDialog(d, preset)'), /field\("From meeting",iMeet\.el,true\)/);
  assert.match(block('function cleanTask(id,d)'), /action: str\(d\.action\)/);
  // chips on kanban cards, deadline rows and decision cards
  assert.match(block('function renderBoard(today)'), /meetChip\(t, !selMode\)/);
  assert.match(block('function renderDeadlines(today)'), /meetChip\(t, true\)/);
  assert.match(block('function renderDecisions(today)'), /meetChip\(d, true\)/);
});

test('board motion: page switches are instant (no exit wait, no blur, no staggered reveal), pill <= 180ms', () => {
  const route = block('function route()');
  assert.doesNotMatch(route, /await|blur|\.finished/);
  assert.match(route, /renderNow\(\)/);
  const enter = block('function enter(root)');
  assert.doesNotMatch(enter, /blur|delay/);
  const motion = PAGE.match(/const MOTION = \{ pill:(\d+), enter:(\d+), bars:(\d+), count:(\d+) \};/);
  assert.ok(motion, 'MOTION constants');
  assert.ok(Number(motion[1]) <= 180 && Number(motion[2]) <= 150, motion[0]);
  assert.match(block('function slidePill(target, instant)'), /duration:MOTION\.pill/);
  assert.match(block('function slideSeg(seg, btn, instant)'), /duration:MOTION\.pill/);
  assert.match(enter, /if \(REDUCE\) return;/);
  // numbers count up on the first page only; a page switch shows the real numbers at once
  assert.match(enter, /if \(!counted\)\{ counted = true; root\.querySelectorAll\(.*countUp\(el, MOTION\.count\)\); \}/);
  assert.equal((enter.match(/countUp\(/g) || []).length, 1);
  assert.match(PAGE, /@media \(prefers-reduced-motion: reduce\)\{\*,\*::before,\*::after\{transition:none !important;animation:none !important\}/);
});

/** The page's meeting helpers, with today fixed. */
function meetEnv(today = '2026-12-02') {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const src = [
    block('function parseISO(s)'), 'const isDate = (s) => !!parseISO(s);',
    block('function fmtDate(s)'), block('function cleanTime(v)'), block('function cleanMeet(id,d)'),
    lineOf('const meetLast = (m) =>'), lineOf('const meetUpcoming = (m, today) =>'), lineOf('const meetNeedsNotes = (m, today) =>'),
    block('function dowDate(s)'), block('function meetWhen(m)'),
  ].join('\n');
  return run(src, { str, MONTHS, DAYS, todayISO: () => today }, 'cleanTime, cleanMeet, meetLast, meetUpcoming, meetNeedsNotes, dowDate, meetWhen');
}

test('board meetings: cleanMeet keeps time, end date, end time and status; old documents are held meetings', () => {
  const { cleanMeet, cleanTime, meetWhen, meetUpcoming, meetNeedsNotes, meetLast } = meetEnv();
  // the document the bot saves for "meeting for me, Jai and Kiak from 10 Dec to 11 Dec at 9 pm"
  const m = cleanMeet('g9', { title: 'Planning', date: '2026-12-10', end: '2026-12-11', time: '21:00', end_time: '', attendees: 'Jai, Kiak', status: 'planned', notes: '', decisions: '', actions: '', source: 'line', created: 'c', updated: 'u' });
  assert.deepEqual(m, { id: 'g9', date: '2026-12-10', end: '2026-12-11', time: '21:00', end_time: '', status: 'planned', title: 'Planning', attendees: 'Jai, Kiak', notes: '', decisions: '', actions: '', source: 'line', created: 'c' });
  assert.equal(meetWhen(m), 'Thu 10 Dec to Fri 11 Dec · 21:00');
  assert.equal(meetLast(m), '2026-12-11');
  assert.equal(meetUpcoming(m, '2026-12-02'), true);
  assert.equal(meetUpcoming(m, '2026-12-11'), true, 'still upcoming on its last day');
  assert.equal(meetUpcoming(m, '2026-12-12'), false);
  assert.equal(meetNeedsNotes(m, '2026-12-11'), false);
  assert.equal(meetNeedsNotes(m, '2026-12-12'), true, 'planned and its day has passed: "Add the notes"');
  // a meeting saved before there was a status: held, with its notes, never under Upcoming
  const old = cleanMeet('g1', { title: 'Weekly', date: '2026-12-20', notes: 'n', decisions: 'd', actions: 'a' });
  assert.deepEqual([old.status, old.end, old.time, old.end_time], ['held', '', '', '']);
  assert.equal(meetUpcoming(old, '2026-12-02'), false);
  assert.equal(meetNeedsNotes(old, '2026-12-25'), false);
  assert.equal(cleanMeet('x', { status: 'held' }).status, 'held');
  assert.equal(cleanMeet('x', { status: 'Planned' }).status, 'held', 'only the exact word "planned" plans a meeting');
  // bad values are dropped, never guessed
  const bad = cleanMeet('x', { date: '2026-12-10', end: '2026-12-09', time: '9pm', end_time: '25:00', status: 'planned' });
  assert.deepEqual([bad.end, bad.time, bad.end_time], ['', '', '']);
  assert.equal(cleanMeet('x', { date: '2026-12-10', end: '2026-12-10' }).end, '', 'an end on the same day is one day');
  assert.equal(cleanMeet('x', { date: '', end: '2026-12-10' }).end, '');
  assert.deepEqual(['9:05', '21:00', '00:00', '23:59', '24:00', '9', '', null, '09:5'].map(cleanTime), ['09:05', '21:00', '00:00', '23:59', '', '', '', '', '']);
  assert.equal(meetWhen(cleanMeet('x', { date: '2026-12-10', time: '9:00', end_time: '10:30' })), 'Thu 10 Dec · 09:00 to 10:30');
  assert.equal(meetWhen(cleanMeet('x', { date: '2027-01-04' })), 'Mon 4 Jan 2027');
  assert.equal(meetWhen(cleanMeet('x', {})), 'No date yet');
});

test('board calendar: a meeting is never hidden behind long tasks; without a rank the rows are as before', () => {
  const { laneAssign } = run([lineOf('const itemTime = (it) =>'), block('function laneAssign(list, rank)')].join('\n'), {}, 'laneAssign');
  const week = () => [
    { kind: 'task', a: 0, b: 6, id: 'long1' }, { kind: 'task', a: 0, b: 5, id: 'long2' }, { kind: 'task', a: 1, b: 4, id: 'long3' },
    { kind: 'meet', a: 3, b: 4, g: { time: '21:00' }, id: 'meeting' }, { kind: 'lesson', a: 3, b: 3, c: { time: '10:00' }, id: 'class' },
  ];
  const lanes = (list) => Object.fromEntries(list.map((x) => [x.id, x.lane]));
  let list = week();
  assert.equal(laneAssign(list), 5);
  assert.deepEqual(lanes(list), { long1: 0, long2: 1, long3: 2, meeting: 3, class: 4 }, 'no rank: by start day, longest first (a meeting here would fall under "+n more")');
  list = week();
  laneAssign(list, { meet: 0, lesson: 1, ms: 1, task: 1 });
  assert.equal(lanes(list).meeting, 0, 'desktop: the meeting gets the first row');
  list = week();
  laneAssign(list, { meet: 0, lesson: 1, ms: 2, task: 3 });
  assert.deepEqual([lanes(list).meeting, lanes(list).class], [0, 1], 'phone: meetings, then classes, then tasks');
  // bars in one row never overlap
  for (const rank of [undefined, { meet: 0, lesson: 1, ms: 2, task: 3 }]) {
    list = week(); laneAssign(list, rank);
    for (const x of list) for (const y of list) if (x !== y && x.lane === y.lane) assert.ok(x.b < y.a || y.b < x.a, `${x.id} and ${y.id} share a row`);
  }
  const cal = block('function renderCalendar(today)');
  assert.match(cal, /laneAssign\(list, compact \? RANK_COMPACT : RANK_FULL\)/);
  assert.match(cal, /if \(compact\)\{ row\.append\(h\("i",\{class:"cal-bar "/, 'phones: bars without text, the day cell takes the tap');
  assert.match(block('function renderLine(today)'), /const n = laneAssign\(its\);/);
});

test('board activity: "5 min ago", "3 h ago", then the day and time in Bangkok', () => {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const tzDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(d);
  const src = [block('function parseISO(s)'), block('function fmtDate(s)'), block('function dowDate(s)'), block('function relTime(at)')].join('\n');
  const { relTime } = run(src, { MONTHS, DAYS, TZ: 'Asia/Bangkok', tzDay, todayISO: () => '2026-12-02' }, 'relTime');
  const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
  assert.equal(relTime(ago(0.2)), 'just now');
  assert.equal(relTime(ago(5.5)), '5 min ago');
  assert.equal(relTime(ago(59.5)), '59 min ago');
  assert.equal(relTime(ago(61)), '1 h ago');
  assert.equal(relTime(ago(23 * 60 + 30)), '23 h ago');
  assert.equal(relTime('2026-11-30T10:02:00.000Z'), 'Mon 30 Nov 17:02');
  assert.equal(relTime('2026-11-30T18:30:00.000Z'), 'Tue 1 Dec 01:30', 'the Bangkok day, not UTC');
  assert.equal(relTime(''), '');
  assert.equal(relTime('not a date'), '');
  // the card shows who, what, when and where; a row is text only (no HTML from the server)
  const card = block('function renderActivity()');
  assert.match(card, /h\("b",null,who\), " "\+x\.text\)/);
  assert.match(card, /relTime\(x\.at\)/);
  assert.match(card, /h\("span",\{class:"where"/);
  assert.doesNotMatch(card, /innerHTML/);
  assert.doesNotMatch(PAGE.slice(PAGE.indexOf('\n<script>\n')), /innerHTML|insertAdjacentHTML|document\.write/);
});

// ---------- one task per action line (Make task) ----------

test('board Make task: the id comes from the meeting and the action line, the same in every browser', () => {
  const { actionTaskId } = meetingHelpers();
  const line = 'Kiak: Make the flyer (2026-12-05)';
  assert.equal(actionTaskId('g1', line, 0), 'masw41tp0ygr', 'a fixed vector: a copy of this function anywhere must give the same id');
  assert.equal(actionTaskId('g1', '  kiak:  make the FLYER (2026-12-05) ', 0), 'masw41tp0ygr', 'case and spacing do not count');
  assert.equal(actionTaskId('g1', line), actionTaskId('g1', line, 0));
  assert.equal(actionTaskId('tsxaaoxa', 'Kiak: ทำสไลด์ Thermo', 0), 'mao3l0kuj3s8', 'a Thai line: UTF-16 code units, no locale');
  assert.equal(actionTaskId('g1', 'Best: Call the venue', 1), 'maxsw1seazgm');
  const ids = [['g1', line, 0], ['g2', line, 0], ['g1', line, 1], ['g1', line, 2], ['g1', 'Jai: Send the recap', 0], ['g1', 'Kiak: Send the recap', 0], ['g1', '', 0], ['', '', 0]].map((a) => actionTaskId(...a));
  for (const id of ids) assert.match(id, /^ma[a-z0-9]{10}$/);
  assert.equal(new Set(ids).size, ids.length, 'another meeting, another owner or another n: another id');
  // the store accepts these ids as they are
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{1,80}$/);
  // spread: many lines, no two the same
  const seen = new Set();
  for (let i = 0; i < 20000; i++) seen.add(actionTaskId('m' + (i % 50), 'Owner: task number ' + i, 0));
  assert.equal(seen.size, 20000);
  // pure arithmetic: nothing random, nothing from the browser
  assert.doesNotMatch(block('function actionTaskId(meetingId, line, n)'), /crypto|random|Date|locale/i);
});

/** A board with meeting g1 and a db that records what Make task sends; create(id) fails with "exists" for ids in `taken`. */
function makeTaskWorld({ actions = 'Jai: Send the recap\nKiak: Send the recap', tasks = [], taken = [], fail = null } = {}) {
  const sent = [], toasts = [];
  const db = {
    doc: (p) => ({
      create: async (d) => {
        sent.push(['create', p, d]);
        if (fail) throw fail;
        if (taken.includes(p)) throw Object.assign(new Error('exists'), { code: 'exists' });
      },
      set: async (d) => { sent.push(['set', p, d]); },
    }),
    collection: (c) => ({ add: async (d) => { sent.push(['add', c, d]); } }),
  };
  const H = meetingHelpers(undefined, { state: { db, tasks, meetings: [{ id: 'g1', title: 'Weekly', source: 'line', actions, decisions: '' }] }, toast: (m) => toasts.push(m) });
  const body = (action, extra) => ({ title: 'Send the recap', owner: 'Jai', status: 'todo', meeting: 'g1', action, ...extra });
  return { ...H, sent, toasts, body };
}

test('board Make task: two editors saving the same action line write the same id with "create"', async () => {
  const a = makeTaskWorld(), b = makeTaskWorld();
  assert.equal(await a.makeActionTask(a.body('Jai: Send the recap')), true);
  assert.equal(await b.makeActionTask(b.body('Jai: Send the recap', { title: 'Recap for parents' })), true);
  assert.equal(a.sent.length, 1);
  assert.deepEqual([a.sent[0][0], a.sent[0][1]], ['create', 'tasks/' + a.actionTaskId('g1', 'Jai: Send the recap', 0)]);
  assert.equal(b.sent[0][1], a.sent[0][1], 'the second browser asks for the very same document, even with a changed title');
  assert.equal(a.sent[0][2].action, 'Jai: Send the recap');
  assert.deepEqual(a.toasts, ['Task added']);
  // the same words for another person are another line: another id
  const c = makeTaskWorld();
  await c.makeActionTask(c.body('Kiak: Send the recap', { owner: 'Kiak' }));
  assert.notEqual(c.sent[0][1], a.sent[0][1]);
});

test('board Make task: the server says the task exists -> "Someone already made this a task", the dialog closes, nothing else is written', async () => {
  const id = 'tasks/' + meetingHelpers().actionTaskId('g1', 'Jai: Send the recap', 0);
  const w = makeTaskWorld({ taken: [id] });
  assert.equal(await w.makeActionTask(w.body('Jai: Send the recap')), true, 'true closes the dialog; the meeting opens again with the fresh list');
  assert.deepEqual(w.toasts, ['Someone already made this a task']);
  assert.deepEqual(w.sent.map((x) => x[0]), ['create'], 'no second try under a random id');
  // any other failure keeps the dialog open and says why
  const down = makeTaskWorld({ fail: Object.assign(new Error('Could not save'), { code: 'failed' }) });
  assert.equal(await down.makeActionTask(down.body('Jai: Send the recap')), false);
  assert.deepEqual(down.toasts, ["Couldn't save: Could not save"]);
  // not connected: nothing is sent
  const off = makeTaskWorld();
  off.state.db = null;
  assert.equal(await off.makeActionTask(off.body('Jai: Send the recap')), false);
  assert.deepEqual(off.toasts, ["The board isn't connected yet."]);
});

test('board Make task: a line that got its task while the dialog was open sends no write', async () => {
  const w = makeTaskWorld();
  // the list refreshed under the open dialog: someone made this line a task (random id from LINE, changed title)
  w.state.tasks = [{ id: 'tsline01', title: 'Recap to all parents', owner: 'Jai', meeting: 'g1', action: 'Jai: Send the recap' }];
  assert.equal(await w.makeActionTask(w.body('Jai: Send the recap')), true);
  assert.deepEqual(w.sent, []);
  assert.deepEqual(w.toasts, ['Someone already made this a task']);
  // the other line is still free
  assert.equal(await w.makeActionTask(w.body('Kiak: Send the recap', { owner: 'Kiak' })), true);
  assert.deepEqual(w.sent.map((x) => x[0]), ['create']);
});

test('board Make task: two lines with the same words get two ids (n = 0, then 1); a task moved off the meeting never blocks its line', async () => {
  const twice = 'Best: Call the venue\nBest: Call the venue';
  const first = makeTaskWorld({ actions: twice });
  const id0 = first.actionTaskId('g1', 'Best: Call the venue', 0), id1 = first.actionTaskId('g1', 'Best: Call the venue', 1);
  await first.makeActionTask(first.body('Best: Call the venue'));
  assert.equal(first.sent[0][1], 'tasks/' + id0);
  // the first one is on the board: the second line gets the next id, the same for everyone who sees the same list
  for (let i = 0; i < 2; i++) {
    const next = makeTaskWorld({ actions: twice, tasks: [{ id: id0, title: 'Call the venue', owner: 'Best', meeting: 'g1', action: 'Best: Call the venue' }] });
    await next.makeActionTask(next.body('Best: Call the venue'));
    assert.equal(next.sent[0][1], 'tasks/' + id1);
  }
  // both made: nothing more to make
  const done = makeTaskWorld({ actions: twice, tasks: [id0, id1].map((id) => ({ id, title: 'Call the venue', owner: 'Best', meeting: 'g1', action: 'Best: Call the venue' })) });
  assert.equal(await done.makeActionTask(done.body('Best: Call the venue')), true);
  assert.deepEqual(done.sent, []);
  // the made task was set to "From meeting: None": the line is open again and gets the next id, not a refusal forever
  const moved = makeTaskWorld({ actions: 'Best: Call the venue', tasks: [{ id: id0, title: 'Call the venue', owner: 'Best', meeting: '', action: 'Best: Call the venue' }] });
  assert.equal(await moved.makeActionTask(moved.body('Best: Call the venue')), true);
  assert.equal(moved.sent[0][1], 'tasks/' + id1);
});

test('board Make task: an action line longer than 300 characters is made once (the task keeps its first 300)', async () => {
  const LONG = 'Kiak: ' + 'Write the full lesson plan for the first Thermodynamics cohort and share it with the team. '.repeat(4) + 'Then book the room.';
  assert.ok(LONG.length > 301);
  const first = makeTaskWorld({ actions: LONG });
  const cut = first.actionKey(LONG);
  assert.equal(cut.length, 300);
  // the dialog sends the cut line; the id comes from it
  assert.equal(await first.makeActionTask(first.body(cut, { owner: 'Kiak' })), true);
  const id = first.actionTaskId('g1', cut, 0);
  assert.deepEqual(first.sent.map((x) => [x[0], x[1]]), [['create', 'tasks/' + id]]);
  // the task is on the board (title cut to 140 by the dialog): the whole line counts as made, so no Make task and no second write
  const made = { id, title: LONG.slice(6, 146), owner: 'Kiak', meeting: 'g1', action: cut };
  const again = makeTaskWorld({ actions: LONG, tasks: [made] });
  const L = again.meetingLinks(again.state.meetings[0]);
  assert.deepEqual(L.actions, [], 'the line has left "Action items not yet tasks"');
  assert.equal(L.lines[0].by, made);
  for (let i = 0; i < 2; i++) assert.equal(await again.makeActionTask(again.body(cut, { owner: 'Kiak' })), true);
  assert.deepEqual(again.sent, [], 'a second and third Make task send nothing');
  assert.deepEqual(again.toasts, ['Someone already made this a task', 'Someone already made this a task']);
  // a task made in LINE keeps the same 300 characters under a random id: it covers the line too
  const bot = makeTaskWorld({ actions: LONG, tasks: [{ ...made, id: 'tsline02' }] });
  assert.deepEqual(bot.meetingLinks(bot.state.meetings[0]).actions, []);
  // two long lines that differ only after character 300 are two lines with the same kept words: ids n = 0 and n = 1
  const two = makeTaskWorld({ actions: LONG + ' A\n' + LONG + ' B', tasks: [made] });
  assert.equal(two.meetingLinks(two.state.meetings[0]).actions.length, 1);
  assert.equal(await two.makeActionTask(two.body(cut, { owner: 'Kiak' })), true);
  assert.deepEqual(two.sent.map((x) => x[1]), ['tasks/' + two.actionTaskId('g1', cut, 1)]);
  // one place cuts the line, and every check uses it
  assert.match(lineOf('const actionKey ='), /=> str\(line\)\.slice\(0,300\);/);
  for (const fn of ['function meetingLinks(m)', 'async function makeActionTask(body)', 'function editedActions(m, actions)', 'function openTaskDialog(t, preset)']) {
    assert.doesNotMatch(block(fn), /slice\(0, ?300\)/, fn + ': the cut is actionKey, not its own copy');
  }
  assert.match(block('function meetingLinks(m)'), /sameText\(t\.action, actionKey\(a\.line\)\)/);
  assert.match(block('function openTaskDialog(t, preset)'), /action:preset\.meeting && preset\.action \? actionKey\(preset\.action\) : ""/);
});

test('board Make task: a line edited or taken out of the meeting is not "already a task": the dialog stays open, nothing is sent', async () => {
  const CHANGED = 'This action item was changed in the meeting. Cancel to see the meeting as it is now.';
  // Make task was opened for "Jai: Draft budget"; the meeting was then reworded under the open dialog
  const reworded = makeTaskWorld({ actions: 'Jai: Draft budget v2\nKiak: Send the recap' });
  assert.equal(await reworded.makeActionTask(reworded.body('Jai: Draft budget')), false, 'false keeps the dialog and what was typed');
  assert.deepEqual(reworded.sent, []);
  assert.deepEqual(reworded.toasts, [CHANGED]);
  // the line was taken out
  const removed = makeTaskWorld({ actions: 'Kiak: Send the recap' });
  assert.equal(await removed.makeActionTask(removed.body('Jai: Draft budget')), false);
  assert.deepEqual([removed.sent, removed.toasts], [[], [CHANGED]]);
  const empty = makeTaskWorld({ actions: '' });
  assert.equal(await empty.makeActionTask(empty.body('Jai: Draft budget')), false);
  assert.deepEqual([empty.sent, empty.toasts], [[], [CHANGED]]);
  // still there and covered by a task: the old answer, and the dialog closes
  const taken = makeTaskWorld({ actions: 'Jai: Draft budget', tasks: [{ id: 'tsline03', title: 'Budget', owner: 'Jai', meeting: 'g1', action: 'Jai: Draft budget' }] });
  assert.equal(await taken.makeActionTask(taken.body('Jai: Draft budget')), true);
  assert.deepEqual([taken.sent, taken.toasts], [[], ['Someone already made this a task']]);
  // still there and free (case and spacing aside): made as before
  const free = makeTaskWorld({ actions: '- jai:  draft BUDGET' });
  assert.equal(await free.makeActionTask(free.body('Jai: Draft budget')), true);
  assert.deepEqual(free.sent.map((x) => x[0]), ['create']);
  // the meeting itself is gone: the task is still made (a missing meeting counts as none)
  const gone = makeTaskWorld();
  gone.state.meetings = [];
  assert.equal(await gone.makeActionTask(gone.body('Jai: Draft budget')), true);
  assert.deepEqual(gone.sent.map((x) => x[0]), ['create']);
  assert.match(PAGE, new RegExp('const ACTION_CHANGED = "' + CHANGED.replace(/\./g, '\\.') + '";'));
});

test('board meeting edit: which tasks follow an edited action line (editedActions)', () => {
  const venue = { id: 'ma2ok1evyio6', title: 'Phone the venue instead', owner: 'Kiak', meeting: 'g1', action: 'Kiak: Call the venue' };
  const recap = { id: 'tsline04', title: 'Send the recap', owner: 'Jai', meeting: 'g1' }; // an older task: linked by its title only
  const H = meetingHelpers(undefined, { state: { tasks: [venue, recap] } });
  const m = { id: 'g1', source: 'board', actions: 'Kiak: Call the venue\nJai: Send the recap\nPure: Print the forms' };
  const follow = (actions, meeting = m) => H.editedActions(meeting, actions).map((x) => [x.task.id, x.action]);
  // nothing changed, or only the order, case, spacing or bullets: nothing to write
  assert.deepEqual(follow(m.actions), []);
  assert.deepEqual(follow('- pure: print the forms\n- Jai:  Send the recap\n- Kiak: Call the venue'), []);
  // words added, a typo fixed, a due date added, the owner changed: the task follows
  assert.deepEqual(follow('Kiak: Call the venue on Friday\nJai: Send the recap\nPure: Print the forms'), [['ma2ok1evyio6', 'Kiak: Call the venue on Friday']]);
  assert.deepEqual(follow('Kiak: Call the venue (2026-12-05)\nJai: Send the recap\nPure: Print the forms'), [['ma2ok1evyio6', 'Kiak: Call the venue (2026-12-05)']]);
  assert.deepEqual(follow('Pure: Call the venue\nJai: Send the recap\nPure: Print the forms'), [['ma2ok1evyio6', 'Pure: Call the venue']]);
  const typo = { ...m, actions: 'Kiak: Call teh venu\nJai: Send the recap' };
  H.state.tasks = [{ ...venue, action: 'Kiak: Call teh venu' }, recap];
  assert.deepEqual(follow('Kiak: Call the venue\nJai: Send the recap', typo), [['ma2ok1evyio6', 'Kiak: Call the venue']]);
  H.state.tasks = [venue, recap];
  // an edit and a new line in one save, in any order: the edited line keeps the task, the new line is free
  assert.deepEqual(follow('Best: Book the hall\nKiak: Call the venue on Friday\nJai: Send the recap\nPure: Print the forms'), [['ma2ok1evyio6', 'Kiak: Call the venue on Friday']]);
  // a task linked by its title follows too, and now remembers its line
  assert.deepEqual(follow('Kiak: Call the venue\nJai: Send the recap to all parents\nPure: Print the forms'), [['tsline04', 'Jai: Send the recap to all parents']]);
  // a line with no task was edited: nothing to write
  assert.deepEqual(follow('Kiak: Call the venue\nJai: Send the recap\nPure: Print the forms twice'), []);
  // another item in its place, or the line taken out: a new item, the task does not follow (its Make task stays)
  assert.deepEqual(follow('Pure: Order the banner\nJai: Send the recap\nPure: Print the forms'), []);
  assert.deepEqual(follow('Kiak: Call the parents\nJai: Send the recap\nPure: Print the forms'), []);
  assert.deepEqual(follow('Kiak: Email the venue about Friday\nJai: Send the recap\nPure: Print the forms'), []);
  assert.deepEqual(follow('Jai: Send the recap\nPure: Print the forms'), []);
  assert.deepEqual(follow(''), []);
  // the made line is taken out and a line like it is edited: the edited line is the other one, the task stays behind
  const pair = { id: 'g1', source: 'board', actions: 'Kiak: Send the recap\nJai: Send the recap' };
  H.state.tasks = [{ id: 'makiak000001', title: 'Send the recap', owner: 'Kiak', meeting: 'g1', action: 'Kiak: Send the recap' }];
  assert.deepEqual(follow('Jai: Send the recap today', pair), []);
  assert.deepEqual(follow('Kiak: Send the recap today\nJai: Send the recap', pair), [['makiak000001', 'Kiak: Send the recap today']]);
  // a long line: the task keeps the first 300 characters of the new wording
  const long = 'Kiak: Call the venue ' + 'and ask about the projector '.repeat(12);
  H.state.tasks = [venue];
  const out = follow(long + '\nJai: Send the recap');
  assert.deepEqual(out, [['ma2ok1evyio6', long.trim().slice(0, 300)]]);
  // the same item: spelling fixed, or words only added or only taken away (case and spacing aside)
  for (const [a, b] of [['Call the venue', 'call  the VENUE'], ['Flyer', 'Flyers'], ['Call teh venu', 'Call the venue'], ['Call the venu about the prise', 'Call the venue about the price'],
    ['Call the venue', 'Call the venue on Friday'], ['Send the recap to all parents', 'Send the recap'], ['Print 20 forms', 'Print 30 forms'], ['Venue: call', 'call venue:']]) {
    assert.equal(H.sameItem(a, b), true, a + ' / ' + b);
    assert.equal(H.sameItem(b, a), true, b + ' / ' + a);
  }
  // another item
  for (const [a, b] of [['Draft budget', 'Draft flyer'], ['Call the venue', 'Call the parents'], ['Book the hall', 'Book the room'], ['Call the venue', 'Order the banner'], ['Call Kiak', 'Call Jai'], ['', 'Call'], ['', '']]) {
    assert.equal(H.sameItem(a, b), false, a + ' / ' + b);
  }
  assert.equal(H.alike('Call the venue', 'call  the VENUE'), 1);
  assert.equal(H.alike('abcd', 'abxd'), 0.75);
  assert.equal(H.alike('', 'Call'), 0);
  // a pasted page of text is compared by the part a task keeps (300 characters), so it cannot freeze the page
  const page = 'Plan the open house. '.repeat(400);
  const t0 = Date.now();
  assert.equal(H.alike(page, page + ' More.'), 1);
  assert.equal(H.sameItem(page, 'x' + page), true);
  assert.ok(Date.now() - t0 < 500, 'quick on ' + page.length + ' characters');
});

test('board meeting edit: saving an edited action line updates its task, so the line stays made and Make task adds nothing', async () => {
  const meeting = () => ({ id: 'g1', title: 'Partner sync', date: '2026-11-30', status: 'held', attendees: 'Jai, Kiak', source: 'board', notes: '',
    decisions: '', actions: 'Kiak: Call the venue\nJai: Send the recap' });
  const venue = () => ({ id: 'ma2ok1evyio6', title: 'Phone the venue instead', owner: 'Kiak', status: 'todo', meeting: 'g1', action: 'Kiak: Call the venue' });
  const actField = (dlg) => dlg.fields.kids.find((e) => e.attrs['data-field'] === 'Action items (one per line)').kids[0];
  const edit = async (w, text) => { w.openMeetingDialog(w.state.meetings[0]); const dlg = w.shown.at(-1); actField(dlg).value = text; return dlg.onSave(); };
  const EDITED = 'Kiak: Call the venue on Friday\nJai: Send the recap';

  const w = meetingDialogs(PARTNER, { meetings: [meeting()], tasks: [venue()] });
  assert.equal(await edit(w, EDITED), true);
  assert.deepEqual(w.sent.map((x) => [x[0], x[1]]), [['update', 'meetings/g1'], ['update', 'tasks/ma2ok1evyio6']]);
  assert.deepEqual(w.sent[1][2], { action: 'Kiak: Call the venue on Friday' }, 'only the remembered line: no owner, status or date, so nobody is messaged');
  // what the board shows once both writes are in: the edited line is covered, only the other line offers Make task
  const H = meetingHelpers(undefined, { state: { db: { doc: () => ({ create: async () => { throw new Error('no write expected'); } }) },
    meetings: [{ ...meeting(), actions: EDITED }], tasks: [{ ...venue(), ...w.sent[1][2] }] } });
  assert.deepEqual(H.meetingLinks(H.state.meetings[0]).actions.map((a) => a.line), ['Jai: Send the recap']);
  assert.equal(await H.makeActionTask({ title: 'Call the venue on Friday', owner: 'Kiak', meeting: 'g1', action: 'Kiak: Call the venue on Friday' }), true, 'covered: no second task');

  // nothing reworded: one write, as before
  const same = meetingDialogs(PARTNER, { meetings: [meeting()], tasks: [venue()] });
  await edit(same, 'Kiak: Call the venue\nJai: Send the recap\nPure: Print the forms');
  assert.deepEqual(same.sent.map((x) => x[1]), ['meetings/g1']);
  // the page has a newer meeting than the dialog was opened with (the dialog still shows "venu"): the stored lines are what the tasks were made from
  const newer = meetingDialogs(PARTNER, { meetings: [{ ...meeting(), actions: 'Kiak: Call the venu\nJai: Send the recap' }], tasks: [] });
  newer.openMeetingDialog(newer.state.meetings[0]);
  newer.state.meetings = [meeting()];
  newer.state.tasks = [venue()];
  actField(newer.shown.at(-1)).value = EDITED;
  await newer.shown.at(-1).onSave();
  assert.deepEqual(newer.sent.map((x) => [x[1], x[2].action]), [['meetings/g1', undefined], ['tasks/ma2ok1evyio6', 'Kiak: Call the venue on Friday']]);
  // a role that keeps the minutes but may not change tasks: the meeting is saved, no task write is tried
  const minutes = meetingDialogs({ meetings: 'edit', decisions: 'none', tasks: 'view' }, { meetings: [meeting()], tasks: [venue()] });
  assert.equal(await edit(minutes, EDITED), true);
  assert.deepEqual(minutes.sent.map((x) => x[1]), ['meetings/g1']);
  // the meeting write fails: nothing is written to the task
  const down = meetingDialogs(PARTNER, { meetings: [meeting()], tasks: [venue()] }, { write: async () => false });
  assert.equal(await edit(down, EDITED), false);
  assert.deepEqual(down.sent, []);
  // the meeting is saved but the task write fails: the dialog closes and says so
  const failing = meetingDialogs(PARTNER, { meetings: [meeting()], tasks: [venue()] });
  const doc0 = failing.state.db.doc;
  failing.state.db.doc = (p) => (p.startsWith('tasks/') ? { update: async () => { failing.sent.push(['failed', p]); throw new Error('Could not save'); } } : doc0(p));
  assert.equal(await edit(failing, EDITED), true, 'the meeting is saved: the dialog closes');
  assert.deepEqual(failing.sent.map((x) => [x[0], x[1]]), [['update', 'meetings/g1'], ['failed', 'tasks/ma2ok1evyio6']]);
  assert.deepEqual(failing.toasts, ["Meeting saved, but the task of an edited action item didn't follow it: Could not save"]);
  const dlgSrc = block('function openMeetingDialog(m, preset)');
  assert.match(dlgSrc, /if \(!await write\(\(\)=>state\.db\.doc\('meetings\/'\+m\.id\)\.update\(body\), "Meeting saved"\)\) return false;\n\s*for \(const f of follow\)/, 'tasks follow only after the meeting is saved');
});

test('board Make task: only a task made from an action line uses create; every other new task keeps add', () => {
  const dlg = block('function openTaskDialog(t, preset)');
  assert.match(dlg, /if \(isNew && t\.action && body\.meeting === t\.meeting\) body\.action = t\.action;\n\s*if \(isNew\)\{\n\s*body\.created = stamp\(\);\n\s*if \(body\.action\) return makeActionTask\(body\);[^\n]*\n\s*return write\(\(\)=>state\.db\.collection\('tasks'\)\.add\(body\), preset\.parent \? "Subtask added" : "Task added"\);/);
  // create: a task from an action line, and a decision from a decision line (round 3); nowhere else
  assert.equal((PAGE.match(/\.create\(/g) || []).length, 2, 'create is used in two places');
  assert.match(block('async function recordDecision(m, x, show)'), /state\.db\.doc\('decisions\/'\+id\)\.create\(body\)/);
  assert.match(block('async function makeActionTask(body)'), /state\.db\.doc\('tasks\/'\+actionTaskId\(body\.meeting, body\.action, n\)\)\.create\(body\)/);
  assert.match(PAGE, /const ACTION_TAKEN = "Someone already made this a task";/);
});

// ---------- meetings for a role without Decisions view ----------

/** A stand-in for the page's h(): a plain tree we can search (no browser). */
function fakeH(tag, attrs, ...kids) {
  const el = { tag, attrs: attrs || {}, kids: kids.flat(Infinity).filter((k) => k != null && k !== false), value: '', textContent: '',
    classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {}, focus() {} };
  el.replaceChildren = (...k) => { el.kids = k; };
  return el;
}
const treeText = (el) => (typeof el === 'string' ? [el] : [el.textContent, ...Object.values(el.attrs).filter((v) => typeof v === 'string'), ...el.kids.flatMap(treeText)]).filter(Boolean);
const treeFind = (el, fn, out = []) => { if (typeof el !== 'string') { if (fn(el)) out.push(el); el.kids.forEach((k) => treeFind(k, fn, out)); } return out; };

/** openMeetingRead and openMeetingDialog from the page, for a role with these page levels. */
function meetingDialogs(pages, { meetings, decisions = [], tasks = [] }, extra = {}) {
  const level = (p) => pages[p] || 'none';
  const N = names([{ nickname: 'Jai', aliases: [] }, { nickname: 'Kiak', aliases: [] }]);
  const state = Object.assign(N.state, { meetings, decisions, tasks, meName: 'Kiak' });
  const shown = [], sent = [], toasts = [];
  state.db = {
    doc: (p) => ({ update: async (d) => { sent.push(['update', p, d]); }, delete: async () => { sent.push(['delete', p]); } }),
    collection: (c) => ({ add: async (d) => { sent.push(['add', c, d]); } }),
  };
  const input = (value) => Object.assign(fakeH('input'), { value: value == null ? '' : String(value) });
  const env = {
    state, str, lines, isDate, h: fakeH, $: () => null, memberByName: N.memberByName, hasOwner: N.hasOwner, ownersOf: N.ownersOf,
    canView: (p) => level(p) !== 'none', canEdit: (p) => level(p) === 'edit', stamp: () => 'now', todayISO: () => '2026-12-02',
    meetingById: (id) => state.meetings.find((m) => m.id === id) || null,
    write: extra.write || (async (fn) => { await fn(); return true; }), toast: (m) => toasts.push(m),
    modal: (title, fields, onSave, opts) => shown.push({ title, fields, onSave, opts: opts || {} }),
    STATUS: { todo: 'To do', doing: 'In progress', blocked: 'Blocked', done: 'Done' }, DSTATUS: { open: 'Open', agreed: 'Agreed', dropped: 'Dropped' },
    avatar: (n) => fakeH('span', { title: n }), icon: () => fakeH('svg'), fmtDate: (s) => s, isOverdue: () => false,
    meetWhen: (m) => m.date, meetNeedsNotes: (m, today) => m.status === 'planned' && m.date < today,
    openDecDialog() {}, openTaskDialog() {}, recordDecision() {},
    inputEl: (type, value) => input(value), areaEl: (value) => input(value || ''),
    selectEl: (options, value) => input(value), peoplePick: (current) => ({ get: () => current || '' }),
    field: (label, el) => fakeH('div', { 'data-field': label }, el), pickField: (label) => fakeH('div', { 'data-field': label }),
  };
  const src = [
    block('const sameText = (a,b) =>') + ';', lineOf('const actionKey ='), block('function parseAction(line, fromLine)'), block('function splitNames(s)'),
    block('function decOfMeeting(d, m)'), block('function actionTaskId(meetingId, line, n)'), lineOf('const DEC_TRIES ='), block('function decisionId(m, x, n)'),
    block('function meetingLinks(m)'), block('function alike(a, b)'), block('function sameItem(a, b)'), block('function editedActions(m, actions)'),
    block('function cleanTime(v)'),
    'const recording = new Set(); let meetPanel = null;',
    block('function decisionTask(d, back)'), block('function decTaskBtn(d'),
    block('function openMeetingRead(m0)'), block('function openMeetingDialog(m, preset)'),
  ].join('\n');
  return { state, shown, sent, toasts, ...run(src, env, 'openMeetingRead, openMeetingDialog') };
}
const TUTOR = { meetings: 'view', decisions: 'none', tasks: 'edit' };
const MINUTES = { meetings: 'edit', decisions: 'none', tasks: 'edit' }; // a custom role: keeps the minutes, can't open Decisions
const PARTNER = { meetings: 'edit', decisions: 'edit', tasks: 'edit' };
// an older server (or a cached page) might still send the lines: the page must not draw them either way
const HELD = { id: 'g1', title: 'Partner sync', date: '2026-11-30', status: 'held', attendees: 'Jai, Kiak', source: 'board', notes: 'Short notes',
  decisions: 'Refund 80 percent before class two\nRaise the sample price in March', actions: 'Kiak: Draft the quiz' };

test('board meeting dialog without Decisions view: no Decisions section, no decision text, no "Record decision"', () => {
  const decs = [{ id: 'g1-0', title: 'Refund 80 percent before class two', status: 'agreed', meeting: 'g1' }];
  for (const [name, pages] of [['tutor', TUTOR], ['minutes-taker', MINUTES]]) {
    const w = meetingDialogs(pages, { meetings: [HELD], decisions: decs });
    w.openMeetingRead(HELD);
    const { fields, opts } = w.shown.at(-1);
    const text = treeText(fields).join('\n');
    assert.doesNotMatch(text, /Refund|Raise the sample price|Decisions|Record decision|Not recorded/, name);
    assert.deepEqual(treeFind(fields, (e) => e.attrs['data-sec'] === 'decisions'), [], name + ': no Decisions section, not even an empty one');
    assert.match(text, /Kiak: Draft the quiz/, name + ': action items and notes are still there');
    assert.match(text, /Short notes/);
    assert.equal(!!opts.extra, pages.meetings === 'edit', name + ': Edit only with Meetings edit');
  }
  // a partner sees the recorded decision, the line not recorded yet, and its button
  const p = meetingDialogs(PARTNER, { meetings: [HELD], decisions: decs });
  p.openMeetingRead(HELD);
  const text = treeText(p.shown.at(-1).fields).join('\n');
  assert.match(text, /Refund 80 percent before class two/);
  assert.match(text, /Raise the sample price in March/);
  assert.match(text, /Record decision/);
  assert.equal(treeFind(p.shown.at(-1).fields, (e) => e.attrs['data-sec'] === 'decisions').length, 1);
  // the code has no branch left that prints the raw lines
  const read = block('function openMeetingRead(m0)');
  assert.doesNotMatch(read, /lines\(m\.decisions\)/);
  assert.match(read, /const decItems = !seeDec \? \[\]/);
  assert.match(read, /!seeDec \|\| \(planned && !decItems\.length\) \? null : sec\("Decisions",/);
  // the Meetings list counts decisions only for roles that can open Decisions
  const list = block('function renderMeetings(today)');
  assert.doesNotMatch(list, /lines\(m\.decisions\)/);
  assert.match(list, /const flow = \[canView\("decisions"\) \? d\+" decision"\+\(d===1\?"":"s"\) : "",/);
});

test('board meeting dialog without Decisions view: editing or adding a meeting never sends a decisions field', async () => {
  // the server sends this role the meeting without its decisions; the stored lines must survive an edit
  const stripped = { ...HELD, decisions: '' };
  const w = meetingDialogs(MINUTES, { meetings: [stripped] });
  w.openMeetingDialog(stripped);
  let dlg = w.shown.at(-1);
  assert.equal(dlg.title, 'Edit meeting');
  const labels = (f) => treeFind(f, (e) => e.attrs['data-field']).map((e) => e.attrs['data-field']);
  assert.ok(!labels(dlg.fields).includes('Decisions (one per line)'), 'no Decisions field to fill in');
  assert.ok(labels(dlg.fields).includes('Action items (one per line)') && labels(dlg.fields).includes('Notes'));
  assert.doesNotMatch(treeText(dlg.fields).join('\n'), /decided/, 'the hint does not ask for decisions');
  assert.equal(await dlg.onSave(), true);
  assert.deepEqual([w.sent[0][0], w.sent[0][1]], ['update', 'meetings/g1']);
  assert.ok(!('decisions' in w.sent[0][2]), 'update: no decisions key, so the server keeps what is stored');
  assert.deepEqual(Object.keys(w.sent[0][2]).sort(), ['actions', 'attendees', 'date', 'end', 'end_time', 'notes', 'status', 'time', 'title', 'updated']);
  // even if an old server still sent the lines, they are not shown in the form and not sent back
  w.openMeetingDialog(HELD);
  dlg = w.shown.at(-1);
  assert.doesNotMatch(treeText(dlg.fields).join('\n') + JSON.stringify(treeFind(dlg.fields, (e) => e.tag === 'input').map((e) => e.value)), /Refund|Raise the sample price/);
  await dlg.onSave();
  assert.ok(!('decisions' in w.sent[1][2]));
  // a new meeting by this role
  w.openMeetingDialog(null, { status: 'held' });
  dlg = w.shown.at(-1);
  dlg.fields.kids.find((e) => e.attrs['data-field'] === 'Title').kids[0].value = 'Tutor sync';
  assert.equal(await dlg.onSave(), true);
  assert.deepEqual([w.sent[2][0], w.sent[2][1]], ['add', 'meetings']);
  assert.ok(!('decisions' in w.sent[2][2]), 'add: no decisions key');
  assert.equal(w.sent[2][2].title, 'Tutor sync');
  // a tutor (Meetings view) gets no edit dialog at all
  const t = meetingDialogs(TUTOR, { meetings: [stripped] });
  t.openMeetingDialog(stripped);
  assert.equal(t.shown.length, 0);
  // a partner still edits the decisions
  const p = meetingDialogs(PARTNER, { meetings: [HELD] });
  p.openMeetingDialog(HELD);
  assert.ok(labels(p.shown.at(-1).fields).includes('Decisions (one per line)'));
  await p.shown.at(-1).onSave();
  assert.equal(p.sent[0][2].decisions, HELD.decisions);
  assert.match(treeText(p.shown.at(-1).fields).join('\n'), /Held: write what was decided and who does what, one per line\./);
});

test('board meeting read view: an agreed decision has Make task (Tasks edit only), opening Add task with its title and meeting', () => {
  const decs = [{ id: 'g1-0', title: 'Refund 80 percent before class two', status: 'agreed', meeting: 'g1' }, { id: 'g1-1', title: 'Raise the sample price in March', status: 'open', meeting: 'g1' }];
  const p = meetingDialogs(PARTNER, { meetings: [HELD], decisions: decs });
  p.openMeetingRead(HELD);
  const rows = treeFind(p.shown.at(-1).fields, (e) => e.attrs['data-dec']);
  const btns = (row) => treeFind(row, (e) => e.tag === 'button' && e.kids.includes('Make task'));
  assert.deepEqual(rows.map((r) => [r.attrs['data-dec'], btns(r).length]), [['g1-0', 1], ['g1-1', 0]], 'agreed only');
  // a role that can view Decisions but only view Tasks gets no button
  const v = meetingDialogs({ meetings: 'view', decisions: 'view', tasks: 'view' }, { meetings: [HELD], decisions: decs });
  v.openMeetingRead(HELD);
  assert.equal(treeFind(v.shown.at(-1).fields, (e) => e.tag === 'button' && e.kids.includes('Make task')).length, 0);
});

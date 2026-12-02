// Board page (board/index.html): menu order, the Board | Calendar | Timeline switch, the meeting flow
// (decisions, linked tasks, action items -> tasks), quick page switches and open-task counts by alias.
// The page is one inline script; these tests run its helpers on their own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../board/index.html', import.meta.url), 'utf8');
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
  const nav = [...PAGE.matchAll(/<a href="#(\w+)" data-view="\1">/g)].map((m) => m[1]);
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

/** parseAction, meetingLinks and recordDecision from the page, on a team of Jai, Kiak, Pure (+ Best when asked). */
function meetingHelpers(members = [{ nickname: 'Jai', aliases: [] }, { nickname: 'Kiak', aliases: ['Kiakky'] }, { nickname: 'Pure', aliases: [] }], extra = {}) {
  const N = names(members);
  const state = Object.assign(N.state, { decisions: [], tasks: [], meetings: [] }, extra.state || {});
  const env = { state, str, lines, isDate, memberByName: N.memberByName, hasOwner: N.hasOwner, canEdit: () => true, stamp: () => 'now',
    write: extra.write || (async (fn) => { await fn(); return true; }), meetPanel: null };
  const src = [
    block('const sameText = (a,b) =>') + ';',
    block('function parseAction(line, fromLine)'),
    block('function splitNames(s)'),
    block('function decOfMeeting(d, m)'),
    block('function meetingLinks(m)'),
    'const recording = new Set();',
    block('async function recordDecision(m, x)'),
  ].join('\n');
  return { state, ...run(src, env, 'parseAction, meetingLinks, sameText, recordDecision, recording') };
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
      doc: (p) => ({ set: async (d) => { writes.push(['set', p, d]); } }),
      collection: (c) => ({ add: async (d) => { writes.push(['add', c, d]); } }) } },
    write: async (fn) => { await gate; await fn(); return true; },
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
  const { recordDecision } = meetingHelpers(undefined, { state: { decisions: [{ id: 'g1-0', title: 'Open SAT', meeting: 'g2' }], db: {
    doc: (p) => ({ set: async (d) => { writes.push(['set', p, d]); } }),
    collection: (c) => ({ add: async (d) => { writes.push(['add', c, d]); } }) } } });
  const m = { id: 'g1', title: 'Weekly partners meeting', date: '2026-12-01', decisions: 'Open SAT\nPrice the LITE course' };
  assert.equal(await recordDecision(m, { text: 'Price the LITE course', i: 1 }), true);
  assert.deepEqual(writes.at(-1), ['set', 'decisions/g1-1', { title: 'Price the LITE course', area: 'Meeting', status: 'agreed', outcome: 'Weekly partners meeting · 2026-12-01',
    owner: '', due: '', meeting: 'g1', source: 'board', created: 'now', updated: 'now' }]);
  // the id the bot would use is held by another meeting's decision: a new id instead of overwriting
  assert.equal(await recordDecision(m, { text: 'Open SAT', i: 0 }), true);
  assert.equal(writes.at(-1)[0], 'add');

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
  assert.match(PAGE, /@media \(prefers-reduced-motion: reduce\)\{\*\{transition:none !important;animation:none !important\}/);
});

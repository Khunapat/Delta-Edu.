// The board for outside reviewers and on phones: demo mode (/board?demo=1) shows made-up data and never
// talks to the server, and the page keeps the things a reviewer and a phone need (static checks, no browser).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { preparePage } from '../src/board/routes.js';

// LF whatever the checkout: a Windows clone may hold these files with CRLF line ends.
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const PAGE = read('../board/index.html');
const CLIENT = read('../board/client.js');
const SCRIPT = PAGE.slice(PAGE.indexOf('\n<script>\n'));
const CSS = PAGE.slice(PAGE.indexOf('<style>'), PAGE.indexOf('</style>'));

/** client.js run with ?demo=1: every document and activity row it serves. */
async function demoDump(role) {
  const window = { DELTA_BOARD: { liffId: '' }, addEventListener() {}, dispatchEvent() { return true; } };
  const ctx = {
    window, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, URL,
    sessionStorage: { getItem: () => null, setItem() {} }, crypto: { getRandomValues: (a) => a.fill(3) },
    location: { href: 'https://x/board?demo=1' + (role ? '&role=' + role : '') },
    CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o?.detail; } },
    document: { hidden: false, addEventListener() {}, getElementById: () => null, createElement: () => ({ style: {}, append() {} }), body: { appendChild() {} } },
    fetch: async () => { throw new Error('demo mode must not use the network'); },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(CLIENT, ctx);
  const db = await window.claude.use('db');
  const user = await window.claude.use('user');
  const docs = {};
  for (const coll of ['tasks', 'milestones', 'classes', 'decisions', 'meetings', 'notes', 'members', 'finance', 'research', 'settings']) {
    const snap = await db.collection(coll).get();
    snap.forEach((d) => { docs[coll + '/' + d.id] = d.data(); });
  }
  return { docs, activity: await user.activity(), me: await user.me() };
}

test('demo data is made up: no real team names, emails, phone numbers, LINE ids, links or Thai', async () => {
  const { docs, activity, me } = await demoDump();
  const all = JSON.stringify({ docs, activity, me });
  assert.ok(Object.keys(docs).length > 50, 'a full sample board');
  // the real team, the founder's other names and the old brand name never appear in the sample
  assert.doesNotMatch(all, /\b(Jai|Best|Kiak|Pure|Khunapat|Al ?Dent[eé])\b/i);
  assert.doesNotMatch(all, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, 'no email');
  assert.doesNotMatch(all, /(\+66|\b0)\d[\d -]{7,}\d/, 'no phone number');
  assert.doesNotMatch(all, /\b[UCR][0-9a-f]{32}\b/, 'no LINE user, group or room id');
  assert.doesNotMatch(all, /https?:\/\/|docs\.google|liff\.line/i, 'no links (Sheets, LIFF)');
  assert.doesNotMatch(all, /[฀-๿]/, 'no Thai');
  assert.doesNotMatch(all, /line_user_id|idToken|secret/i);
  const names = Object.entries(docs).filter(([p]) => p.startsWith('members/')).map(([, m]) => m.nickname).sort();
  assert.deepEqual(names, ['Alex', 'Bam', 'Chai', 'Dao', 'Fern']);
  assert.equal(me.name, 'Alex');
  // every name used on tasks, classes, meetings and activity is one of the sample people
  const people = new Set(names.concat(['Unassigned']));
  const used = [];
  for (const [p, d] of Object.entries(docs)) {
    if (p.startsWith('tasks/')) used.push(...d.owner.split(', '));
    if (p.startsWith('classes/')) used.push(d.tutor);
    if (p.startsWith('meetings/')) used.push(...d.attendees.split(', '));
    if (p.startsWith('finance/')) used.push(d.by);
  }
  used.push(...activity.map((a) => a.who));
  assert.deepEqual([...new Set(used)].filter((n) => !people.has(n)), []);
  // the sample says it is a sample
  assert.match(docs['notes/n1'].body, /sample data/);
  assert.ok(docs['settings/pay'].bands.length >= 2 && docs['settings/pay'].bands.every((b) => b.tutor > 0 && b.tutor < 100), 'made-up pay bands for the calculator');
  // dates are counted from today, so the sample never looks stale
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
  assert.ok(Object.entries(docs).some(([p, d]) => p.startsWith('classes/') && d.date === today));
  assert.ok(Object.entries(docs).some(([p, d]) => p.startsWith('meetings/') && d.status === 'planned' && d.date > today && d.end > d.date));
  assert.ok(Object.entries(docs).some(([p, d]) => p.startsWith('meetings/') && d.status === 'planned' && d.date < today), 'a planned meeting whose day has passed ("Add the notes")');
});

test('demo mode in client.js: decided by ?demo=1 alone, before any request; the sample is only built in demo mode', () => {
  assert.match(CLIENT, /q\.get\('demo'\) === '1' \? \{ role: q\.get\('role'\) === 'tutor' \? 'tutor' : 'partner' \} : null/);
  // each path to the server stops first when demo is on
  assert.match(CLIENT, /async function http\(url, opts\) \{\n {4}if \(DEMO\) throw new Error/);
  assert.match(CLIENT, /async function load\(\) \{\n {4}if \(DEMO\) \{ status\(true\); return true; \}/);
  assert.match(CLIENT, /async function write\(op, path, data\) \{\n {4}if \(DEMO\) return demoWrite\(op, path, data\);/);
  assert.match(CLIENT, /async function teamOp\(body\) \{\n {4}if \(DEMO\) return demoTeam\(body \|\| \{\}\);/);
  assert.match(CLIENT, /if \(DEMO\) \{ demoStart\(\); status\(true\); return db; \}\n {8}me = await signIn\(\);/, 'demo never reaches sign-in (LIFF)');
  assert.equal((CLIENT.match(/\bfetch\(/g) || []).length, 1, 'client.js has one fetch, inside http()');
  assert.equal((CLIENT.match(/demoData\(/g) || []).length, 2, 'the sample is built in one place, from demoStart only');
  assert.match(CLIENT, /window\.fetch = \(input, init\) => \(\/\\\/api\\\/board/);
  assert.doesNotMatch(CLIENT, /[฀-๿]|NORSE|Norse/);
});

test('board page: demo ribbon, and the page itself never calls the server in demo mode', () => {
  assert.match(PAGE, /<div class="demo-ribbon hidden" id="demo-ribbon" role="note">Demo · sample data · nothing is saved<\/div>/);
  assert.equal(PAGE.split('id="demo-ribbon"').length - 1, 1, 'one ribbon');
  assert.match(SCRIPT, /const DEMO = !!\(window\.claude && window\.claude\.demo\);/);
  assert.match(SCRIPT, /if \(DEMO\)\{ \$\("demo-ribbon"\)\.classList\.remove\("hidden"\); document\.body\.classList\.add\("demo-on"\); \}/);
  // one fetch in the page, behind the demo check
  assert.equal((SCRIPT.match(/\bfetch\(/g) || []).length, 1);
  assert.match(SCRIPT, /function api\(path, opts\)\{\n {4}if \(DEMO\) return Promise\.reject\(new Error\("Demo mode: nothing is sent to the server"\)\);\n {4}return fetch\("\/api\/board\/"\+path, opts\);\n {2}\}/);
  assert.doesNotMatch(SCRIPT, /XMLHttpRequest|sendBeacon|new WebSocket|EventSource|liff\./, 'no other way out of the page');
  assert.match(SCRIPT, /if \(DEMO\)\{ \/\/ who I am comes from client\.js/);
  assert.match(SCRIPT, /if \(DEMO\)\{ \/\/ the sample team lives in client\.js/);
});

test('board page hard requirements: logo text, title, one main script on its own line, English only', () => {
  assert.equal(PAGE.split('<b>DELTA_EDU</b></div>').length, 2, 'sidebar logo text the server swaps for the wordmark');
  assert.match(PAGE, /<div class="logo"><b>DELTA_EDU<\/b><\/div>/);
  assert.match(PAGE, /<title>δelta Edu\. Board<\/title>/);
  const lines = PAGE.split('\n');
  assert.equal(lines.filter((l) => l === '<script>').length, 1, 'exactly one line that is just <script>');
  assert.equal((PAGE.match(/<script[\s>]/g) || []).length, 1, 'and no other script in the page');
  assert.doesNotMatch(PAGE, /[฀-๿]/, 'no Thai');
  assert.doesNotMatch(PAGE, /NORSE/i);
  // the way the server serves it: config, then client.js, right before the main script
  const { html, missing } = preparePage(PAGE, { liffId: '' });
  assert.deepEqual(missing, []);
  assert.ok(html.includes('<script src="/board/client.js"></script>\n<script>\n(function(){'));
  assert.doesNotThrow(() => new Function(SCRIPT.slice('\n<script>\n'.length, SCRIPT.indexOf('</script>'))));
});

test('board page: planned meetings on the calendar (own legend entry), Upcoming list, dialog fields, dashboard', () => {
  assert.match(PAGE, /<span id="lg-meet"><i class="sw" style="background:var\(--meet\);[^"]*"><\/i>Meeting<\/span>/);
  assert.match(SCRIPT, /tog\("\.go-meet, #lg-meet", canView\("meetings"\)\);/, 'only for roles that can open Meetings');
  assert.match(SCRIPT, /if \(withClasses && canView\("meetings"\) && !fs\) state\.meetings\.forEach/);
  assert.match(SCRIPT, /items\.push\(\{kind:"meet", s:g\.date, e:meetLast\(g\), g, title:g\.title, stream:"Both"\}\);/, 'a range spans its days');
  assert.match(SCRIPT, /else if \(it\.kind === "meet"\) openMeetingRead\(it\.g\);/, 'clicking opens the meeting');
  assert.match(PAGE, /<h2>Upcoming<\/h2><span class="meta" id="meet-up-meta"><\/span><\/div><ul class="list" id="meet-up"><\/ul>/);
  assert.match(PAGE, /<h2>Past meetings \/ notes<\/h2>/);
  assert.ok(PAGE.indexOf('id="meet-up-card"') < PAGE.indexOf('id="meet-past-card"'));
  assert.match(SCRIPT, /"Add the notes"/);
  for (const label of ['"End date (optional)"', '"Time"', '"Until (optional)"', '"Status"']) assert.ok(SCRIPT.includes('field(' + label), 'meeting dialog has ' + label);
  assert.match(SCRIPT, /selectEl\(\[\["planned","Planned"\],\["held","Held"\]\]/);
  assert.match(SCRIPT, /end:iEnd\.value\|\|"", time:cleanTime\(iTime\.value\), end_time:cleanTime\(iUntil\.value\), status:iStatus\.value,/);
  assert.match(PAGE, /<h2>Coming up<\/h2>/);
  assert.match(SCRIPT, /\["classes-week",\["classes","meetings"\]\]/);
});

test('board page: Recent activity card (who, what, when, where), asked at most once a minute, never in the way', () => {
  assert.match(PAGE, /<section class="card span2 rowspan2" id="activity-card">\s*<div class="card-head"><h2>Recent activity<\/h2>/);
  assert.match(PAGE, /<ul class="list" id="act-list"><li class="empty">Nothing yet<\/li><\/ul>/);
  assert.match(SCRIPT, /\["activity-card","dashboard"\]/);
  assert.match(SCRIPT, /const ACT_EVERY = 60000/);
  assert.match(SCRIPT, /if \(!u \|\| typeof u\.activity !== "function" \|\| actBusy \|\| Date\.now\(\) - actAt < ACT_EVERY\) return;/);
  assert.match(SCRIPT, /if \(ok && state\.view === "dashboard" && !document\.hidden\) loadActivity\(\);/, 'again when the board gets new data');
  assert.match(SCRIPT, /renderActivity\(\); loadActivity\(\);/, 'on open');
  assert.match(SCRIPT, /list\.append\(h\("li",\{class:"empty"\},"Nothing yet"\)\); return;/);
  assert.doesNotMatch(SCRIPT.slice(SCRIPT.indexOf('function loadActivity()'), SCRIPT.indexOf('function relTime(at)')), /await /, 'drawing never waits for the list');
  assert.match(CLIENT, /team: teamOp, activity \}/);
});

test('board page on a phone: arrows are SVG or CSS shapes with 40px targets, compact month, day sheet, kanban tabs', () => {
  // no arrow, chevron or symbol glyph that a phone font may not have
  const glyphs = PAGE.match(/[‹›←-⇿■-◿☑✕✖]|\u{1F5D1}/gu) || [];
  assert.deepEqual(glyphs, [], 'text arrows and symbols left in the page');
  for (const id of ['i-chev-l', 'i-chev-r', 'i-arrow-r', 'i-sub', 'i-x', 'i-tick', 'i-trash']) assert.ok(PAGE.includes(`<symbol id="${id}"`), id);
  for (const id of ['cal-prev', 'cal-next', 'fin-prev', 'fin-next', 'tl-prev', 'tl-next', 'nav-l', 'nav-r']) {
    assert.match(PAGE, new RegExp(`<button class="[^"]*" id="${id}" type="button" aria-label="[^"]+"( hidden)?><svg class="ic"><use href="#i-chev-[lr]"/></svg></button>`), id);
  }
  assert.match(CSS, /\.icon-btn\{width:40px;height:40px;/);
  assert.match(CSS, /\.modal-x\{flex:none;width:40px;height:40px;/);
  assert.match(CSS, /select\{-webkit-appearance:none;appearance:none;[^}]*background-image:url\("data:image\/svg\+xml,/);
  const touch = CSS.slice(CSS.indexOf('@media (max-width:860px),(pointer:coarse){\n  .btn.sm{min-height:40px}'));
  assert.ok(touch.startsWith('@media'), 'touch rules');
  for (const rule of ['.seg button{min-height:40px}', '.filters select,.mrow .ctrl select,.sub-add select{min-height:40px}', '.kpi .go{width:40px;height:40px;', 'details.past summary,.acc-list summary{min-height:40px}']) assert.ok(touch.includes(rule), rule);
  assert.match(CSS, /\.nav a\{min-height:40px;min-width:40px;justify-content:center\}/);
  assert.match(CSS, /\.nav-arrow\{position:absolute;[^}]*width:40px;min-height:40px;/);
  assert.match(CSS, /details\.past summary::-webkit-details-marker\{display:none\}/, 'no second arrow on iPhones');
  assert.match(SCRIPT, /\["From "\+fmtDate\(t\.start\)\+" ", arrowIc\(\), " Due "\+fmtDate\(t\.due\)\]/);
  // compact month: decided by the same media query as the CSS, 7 columns that fit, a tap opens the day
  assert.match(SCRIPT, /const calCompact = \(\) => !!\(window\.matchMedia && matchMedia\("\(max-width:700px\)"\)\.matches\);/);
  assert.match(CSS, /\.cal\.compact\{min-width:0\}/);
  assert.match(SCRIPT, /if \(calCompact\(\) && a === b\) openDaySheet\(a\);/);
  assert.match(SCRIPT, /"data-add":"task",onclick:\(\)=>openTaskDialog\(null, \{start:dI, due:dI\}\)\}, icon\("#i-plus"\), "Add task"\)/);
  // dialogs: close button, and on phones the title and the Save row stay in sight
  assert.match(SCRIPT, /h\("button",\{class:"modal-x",type:"button","aria-label":"Close",title:"Close",onclick:close\}, icon\("#i-x"\)\)/);
  assert.match(CSS, /\.modal\{max-height:calc\(100vh - 20px\);max-height:calc\(100dvh - 20px\);overflow-y:auto;/);
  assert.match(CSS, /\.modal-actions\{position:sticky;bottom:0;/);
  // kanban: one column per screen with snap, four tabs to jump
  assert.match(CSS, /#board\{grid-template-columns:repeat\(4,calc\(100% - 40px\)\);gap:10px;scroll-snap-type:x mandatory;/);
  assert.match(PAGE, /<div class="col-tabs" id="col-tabs" role="tablist" aria-label="Jump to a column"><\/div>\s*<div class="board" id="board"><\/div>/);
  // Tasks and Timeline stay two pages
  assert.match(PAGE, /<section id="v-tasks" class="view hidden">/);
  assert.match(PAGE, /<section id="v-timeline" class="view hidden">/);
});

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
const run = (src, env, names) => new Function(...Object.keys(env), `${src}\nreturn {${names}};`)(...Object.values(env));

test('board timeline on a phone: Earlier / Later go grey and off at the ends, and when nothing scrolls', () => {
  const els = { tl: { scrollWidth: 640, clientWidth: 298, scrollLeft: 236 }, 'tl-prev': { disabled: false }, 'tl-next': { disabled: false } };
  const { tlArrows } = run(block('function tlArrows()'), { $: (id) => els[id] }, 'tlArrows');
  const at = (x) => { els.tl.scrollLeft = x; tlArrows(); return [els['tl-prev'].disabled, els['tl-next'].disabled]; };
  assert.deepEqual(at(236), [false, false], 'in the middle both work');
  assert.deepEqual(at(342), [false, true], 'at the end Later is off');
  assert.deepEqual(at(339.5), [false, true], 'a part pixel short of the end still counts as the end');
  assert.deepEqual(at(0), [true, false], 'at the start Earlier is off');
  assert.deepEqual(at(106), [false, false], 'and both come back');
  els.tl.scrollWidth = 298;
  assert.deepEqual(at(0), [true, true], 'nothing to scroll: both off');
  assert.match(SCRIPT, /lineFresh = false;\n\s*tlArrows\(\);\n\s*\}/, 'set after every draw');
  assert.match(SCRIPT, /\$\("tl"\)\.addEventListener\("scroll", tlArrows, \{passive:true\}\);/, 'and while it scrolls');
  assert.match(CSS, /\.icon-btn:disabled\{opacity:\.35;cursor:default;/, 'a greyed look');
});

test('board toast on a phone: never on the Select-tasks bar (demo or not), and never takes a tap', () => {
  assert.match(CSS, /\n\.toast\{position:fixed;bottom:18px;[^}]*pointer-events:none\}/);
  // a long message ("This action item was changed in the meeting. …") takes up to 90% of the screen before it wraps, not half of it
  assert.match(CSS, /\n\.toast\{[^}]*left:50%;transform:translateX\(-50%\);[^}]*width:max-content;max-width:90vw;[^}]*\}/);
  const rule = 'body.bulk-on .toast,body:has(#overlay) .toast{bottom:auto;top:calc(10px + env(safe-area-inset-top, 0px))}';
  const at = CSS.indexOf(rule);
  assert.ok(at > 0, 'the rule is there');
  // demo mode has nothing at the bottom of the screen any more, so no demo offsets for the toast or the bar
  assert.doesNotMatch(CSS, /body\.demo-on \.toast|body\.demo-on \.bulk/);
  const phones = CSS.lastIndexOf('@media', at);
  assert.ok(CSS.slice(phones, at).startsWith('@media (max-width:860px){'), 'only where the bar sits at the bottom of the screen');
  assert.equal(CSS.split('body.bulk-on .toast').length - 1, 1, 'no second rule that puts it back at the bottom');
  assert.match(CSS, /\n {2}\.bulk\{position:fixed;top:auto;left:16px;right:16px;bottom:calc\(12px/);
});

test('board Team page: role chips wrap on a phone; a sideways chip row fades at the edge that hides chips', () => {
  const phone = CSS.slice(CSS.indexOf('@media (max-width:700px){\n  .mrow,.mrow.mng{'));
  const end = phone.indexOf('\n}\n');
  assert.ok(end > 0 && phone.slice(0, end).includes('\n  .rlist{flex-wrap:wrap;overflow-x:visible;padding-bottom:0}\n  .rlist .rrow{max-width:100%;min-height:40px;'), 'chips wrap at phone width, each at most one row wide');
  assert.match(CSS, /\.rlist\.more,\.re-list\.more\{[^}]*mask-image:linear-gradient\(to right,#000 calc\(100% - 28px\),transparent\)\}/);
  assert.match(CSS, /\.rlist\.more-l,\.re-list\.more-l\{[^}]*mask-image:linear-gradient\(to left,#000 calc\(100% - 28px\),transparent\)\}/);
  assert.match(CSS, /\.rlist\.more\.more-l,\.re-list\.more\.more-l\{[^}]*mask-image:linear-gradient\(to right,transparent,#000 28px,#000 calc\(100% - 28px\),transparent\)\}/);
  const { edgeFade } = run(block('function edgeFade(el)'), {}, 'edgeFade');
  const el = (scrollWidth, clientWidth, scrollLeft) => { const on = new Set(); return { scrollWidth, clientWidth, scrollLeft, on, classList: { toggle: (c, v) => (v ? on.add(c) : on.delete(c)) } }; };
  const cls = (e) => { edgeFade(e); return [...e.on].sort().join(' '); };
  assert.equal(cls(el(586, 298, 0)), 'more', 'more to the right');
  assert.equal(cls(el(586, 298, 120)), 'more more-l', 'more on both sides');
  assert.equal(cls(el(586, 298, 288)), 'more-l', 'more to the left only');
  assert.equal(cls(el(298, 298, 0)), '', 'everything in sight (or wrapped): no fade');
  assert.match(SCRIPT, /list\.scrollLeft = keepX; edgeFade\(list\);\n\s*list\.addEventListener\("scroll", \(\)=>edgeFade\(list\), \{passive:true\}\);/, 'the Team strip keeps its place and fades');
  assert.match(SCRIPT, /const fadeList = \(\) => edgeFade\(list\);/, 'the role editor uses the same fade');
});

test('board Team page in demo mode: the sample store hands over the new list, so the page never adds the person a second time', async () => {
  const src = block('async function teamOp(body, okMsg, local)');
  const world = (DEMO) => {
    const calls = { local: 0, team: [], api: [], toasts: [] };
    const state = { user: { team: async (b) => { calls.team.push(b); return { ok: true }; } } };
    const env = {
      DEMO, state, canManage: () => true, toast: (m) => calls.toasts.push(m), render() {}, reloadData: async () => {},
      api: async (path, opts) => { calls.api.push(path); return { ok: true, json: async () => ({ ok: true }) }; },
    };
    return { calls, teamOp: run('let teamBusy = false;\n' + src, env, 'teamOp').teamOp };
  };
  const demo = world(true);
  assert.equal(await demo.teamOp({ op: 'addMember', nickname: 'Gus', roleId: 'tutor' }, 'Gus added as Tutor', () => { demo.calls.local++; }), true);
  assert.deepEqual([demo.calls.local, demo.calls.team.length, demo.calls.api.length], [0, 1, 0], 'demo: one in-memory change, no second copy, no request');
  assert.deepEqual(demo.calls.toasts, ['Gus added as Tutor']);
  const real = world(false);
  assert.equal(await real.teamOp({ op: 'addMember', nickname: 'Gus', roleId: 'tutor' }, 'Gus added as Tutor', () => { real.calls.local++; }), true);
  assert.deepEqual([real.calls.local, real.calls.team.length, real.calls.api], [1, 0, ['team']], 'signed in: the change shows at once, then the data reloads');
  // and the add itself never lists a nickname that is already there
  assert.match(SCRIPT, /if \(memberOf\(nickname\)\) return; \/\/ the fresh list got here first: never the same person twice\n\s*state\.members = state\.members\.concat\(/);
});

test('board Recent activity: client.js keeps the last list when a refresh fails, so the card never falls back to "Nothing yet"', () => {
  assert.match(CLIENT, /let lastActivity = \[\];/);
  assert.match(CLIENT, /if \(r\.ok && r\.body && Array\.isArray\(r\.body\.items\)\) lastActivity = clean\(r\.body\.items\)\.slice\(0, 30\);/);
  assert.match(CLIENT, /else if \(r\.status === 401 \|\| r\.status === 403\) lastActivity = \[\];/);
});

/** One CSS rule's declarations, by its exact selector (the first rule with it, or the one inside `within`). */
function cssRule(selector, within = CSS) {
  const at = within.indexOf('\n' + selector + '{') >= 0 ? within.indexOf('\n' + selector + '{') + 1 : within.indexOf(selector + '{');
  assert.ok(at >= 0, 'CSS has ' + selector);
  return within.slice(at + selector.length + 1, within.indexOf('}', at));
}

test('board demo ribbon: part of the page (first row of the sidebar / phone header), never a layer over content', () => {
  // where it sits: the first thing in the sidebar, before the logo; nothing of it is left at the end of the body
  assert.match(PAGE, /<aside class="side">\n {4}<div class="demo-ribbon hidden" id="demo-ribbon" role="note">Demo · sample data · nothing is saved<\/div>\n {4}<div class="logo"><b>DELTA_EDU<\/b><\/div>/);
  assert.ok(PAGE.indexOf('id="demo-ribbon"') < PAGE.indexOf('<div class="main">'), 'inside the page shell');
  // in the flow: no fixed or absolute position, no offsets, no stacking, on any width
  const rules = [...CSS.matchAll(/([^{}\n]*\.demo-ribbon[^{}]*)\{([^}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
  assert.deepEqual(rules.map((r) => r[0]), ['.demo-ribbon', '.side > .demo-ribbon'], 'the base rule and the phone row');
  for (const [sel, body] of rules) assert.doesNotMatch(body, /position\s*:|bottom\s*:|top\s*:|left\s*:|right\s*:|z-index|inset|transform|float/, sel);
  assert.match(cssRule('.demo-ribbon'), /^flex:none;/);
  // phones: one full-width row above the logo and the menu strip, inside the sticky header
  const phone = CSS.slice(CSS.indexOf('@media (max-width:860px){\n  .side > .demo-ribbon{'));
  assert.ok(phone.startsWith('@media (max-width:860px){\n  .side > .demo-ribbon{flex:1 1 100%;'), 'a row of its own');
  // the same colours in light and dark (dark text on the ribbon would not be readable): fixed, about 6.7:1
  assert.match(cssRule('.demo-ribbon'), /background:#7A4E00;color:#FFF6DC/);
  assert.doesNotMatch(CSS, /\[data-ui="dark"\][^{]*\.demo-ribbon/);
  // nothing else is moved out of its way any more
  assert.doesNotMatch(CSS, /body\.demo-on/);
  // a short desktop window: the sidebar scrolls on its own instead of cutting off its last rows
  assert.match(CSS, /@media \(min-width:861px\)\{ \.side\{overflow-y:auto\} \}/);
  // the page still switches it on only in demo mode
  assert.match(SCRIPT, /if \(DEMO\)\{ \$\("demo-ribbon"\)\.classList\.remove\("hidden"\); document\.body\.classList\.add\("demo-on"\); \}/);
});

test('board menu: every link has a name on every width (hidden text on phones, never display:none) and a tooltip', () => {
  const nav = PAGE.slice(PAGE.indexOf('<nav class="nav" id="nav">'), PAGE.indexOf('</nav>'));
  const links = [...nav.matchAll(/<a ([^>]*)>(.*?)<\/a>/g)];
  assert.equal(links.length, 11);
  for (const [, attrs, inner] of links) {
    const m = attrs.match(/^href="#(\w+)" data-view="\1" title="([^"]+)"$/);
    assert.ok(m, 'href, data-view, title: ' + attrs);
    const label = inner.match(/^<svg class="ic"><use href="#i-[\w-]+"\/><\/svg><span class="lbl">([^<]+)<\/span>(<span class="badge num" id="b-\w+">0<\/span>)?$/);
    assert.ok(label, 'icon, then the name as text: ' + inner);
    assert.equal(m[2], label[1], 'the tooltip says the same as the name');
    assert.ok(label[1].trim().length >= 4);
    // the name is the text itself: an aria-label would hide the count badge ("Tasks 9") on wide screens
    assert.doesNotMatch(attrs + inner, /aria-label|aria-hidden/);
  }
  assert.equal(new Set(links.map((l) => l[1].match(/title="([^"]+)"/)[1])).size, 11, '11 different names');
  // phones show icons only: the label is clipped for the eye but stays in the accessibility tree
  assert.doesNotMatch(CSS, /span\.lbl\{[^}]*display\s*:\s*none/);
  assert.doesNotMatch(CSS, /span\.lbl\{[^}]*visibility\s*:\s*hidden/);
  const phone = CSS.slice(CSS.indexOf('@media (max-width:560px){\n  .kpis{'));
  const end = phone.indexOf('\n}\n');
  const hide = cssRule('.nav a span.lbl', phone.slice(0, end));
  for (const part of ['position:absolute', 'width:1px', 'height:1px', 'overflow:hidden', 'clip-path:inset(50%)', 'white-space:nowrap']) assert.ok(hide.includes(part), part);
  const on = cssRule('.nav a.on span.lbl', phone.slice(0, end));
  for (const part of ['position:static', 'width:auto', 'height:auto', 'overflow:visible', 'clip-path:none']) assert.ok(on.includes(part), 'the current page shows its name: ' + part);
  assert.equal(CSS.split('.nav a span.lbl{').length - 1, 1, 'only on phones: wide screens show every name');
  // the clipped label is measured from its link, so it never adds sideways scroll to the strip
  assert.match(CSS, /\n\.nav a\{[^}]*position:relative/);
});

test('demo store: a tutor gets every meeting without its decisions; the partner keeps them', async () => {
  const partner = await demoDump();
  const tutor = await demoDump('tutor');
  const lines = partner.docs['meetings/g1'].decisions.split('\n');
  assert.equal(lines.length, 2);
  const meetings = Object.entries(tutor.docs).filter(([p]) => p.startsWith('meetings/'));
  assert.equal(meetings.length, Object.keys(partner.docs).filter((p) => p.startsWith('meetings/')).length, 'the same meetings');
  for (const [p, m] of meetings) assert.ok(!('decisions' in m), p);
  assert.equal(Object.keys(tutor.docs).filter((p) => p.startsWith('decisions/')).length, 0);
  const all = JSON.stringify(tutor);
  for (const line of lines) assert.ok(!all.includes(line), 'not in anything a tutor is given: ' + line);
  assert.equal(tutor.docs['meetings/g1'].notes, partner.docs['meetings/g1'].notes);
  assert.equal(tutor.docs['meetings/g1'].actions, partner.docs['meetings/g1'].actions);
  // one rule, written once
  assert.match(CLIENT, /const blindMeeting = \(path\) => path\.split\('\/'\)\[0\] === 'meetings' && !canDo\('decisions'\);/);
  assert.match(CLIENT, /next\[p\] = blindMeeting\(p\) \? withoutDecisions\(v\) : v;/);
  assert.match(CLIENT, /if \(op !== 'delete' && blindMeeting\(path\)\) data = withoutDecisions\(data\);/);
  assert.match(CLIENT, /if \(op === 'create' && before != null\) throw demoError\('exists', 'exists'\);/);
});

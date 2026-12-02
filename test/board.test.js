import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeWorld, flat, serveBoard } from './helpers.js';
import { BoardStore, deepMerge, taskToDoc, docToTaskCols } from '../src/board/store.js';
import { BoardAuth, COOKIE } from '../src/board/auth.js';
import { boardRouter, preparePage, PAGE_TEXT } from '../src/board/routes.js';
import { makeApp } from '../src/app.js';
import { readFileSync } from 'node:fs';
import { PAGES } from '../src/roles.js';

async function boardWorld() {
  const w = await makeWorld();
  w.store = new BoardStore({ db: w.db, team: w.team, now: () => new Date('2026-11-16T03:00:00Z') });
  return w;
}

test('board store: tasks are the same rows the bot uses, both ways', async () => {
  const w = await boardWorld();
  const [t] = await w.team.createTasks([{ title: 'Thermo I slides', owners: ['Kiak'], due: '2026-11-20' }], 'Jai');
  const snap = await w.store.snapshot();
  assert.equal(snap.docs[`tasks/${t.id}`].title, 'Thermo I slides');
  assert.equal(snap.docs[`tasks/${t.id}`].owner, 'Kiak');

  // created on the board, with an alias and a field the Sheet has no column for
  await w.store.write({ op: 'set', path: 'tasks/web1', data: { title: 'SAT deck', owner: 'Kiakky, J', status: 'todo', due: '2026-11-25', priority: 'high', assigned: { Kiak: 'x' } } }, { by: 'Non' });
  const row = await w.team.task('web1');
  assert.equal(row.owner, 'Kiak, Jai', 'aliases become team nicknames');
  assert.equal(row.created_by, 'Non');
  assert.equal(row.source, 'board');
  assert.deepEqual(JSON.parse(row.extra), { assigned: { Kiak: 'x' } });

  // bot bookkeeping survives a board edit; moving the date resets reminders; done stamps done_at
  await w.team.updateTask('web1', { reminded: 'r5:2026-11-25' });
  await w.store.write({ op: 'update', path: 'tasks/web1', data: { due: '2026-11-27' } });
  assert.equal((await w.team.task('web1')).reminded, '', 'reminders start again for the new date');
  await w.store.write({ op: 'update', path: 'tasks/web1', data: { status: 'done' } });
  assert.ok((await w.team.task('web1')).done_at);
  assert.equal((await w.store.get('tasks/web1')).assigned.Kiak, 'x');

  await w.store.write({ op: 'delete', path: 'tasks/web1' });
  assert.equal(await w.team.task('web1'), null);
});

test('board store: other documents live in the Board tab; update deep-merges; long ones are split', async () => {
  const w = await boardWorld();
  await w.store.write({ op: 'set', path: 'bmc/main', data: { blocks: { segments: [{ id: 'a', text: 'นักวิ่ง' }] } } });
  await w.store.write({ op: 'update', path: 'bmc/main', data: { blocks: { channels: [{ id: 'b', text: 'ร้านกีฬา' }] } } });
  const bmc = await w.store.get('bmc/main');
  assert.deepEqual(Object.keys(bmc.blocks).sort(), ['channels', 'segments'], 'saving one block keeps the others');

  const big = 'ก'.repeat(100_000);
  await w.store.write({ op: 'set', path: 'sources/s1', data: { name: 'import', rows: [[big]] } });
  assert.equal((await w.db.all('Board')).filter((r) => r.path === 'sources/s1').length, 3, '100k chars -> 3 parts');
  assert.equal((await w.store.get('sources/s1')).rows[0][0].length, 100_000);
  await w.store.write({ op: 'set', path: 'sources/s1', data: { name: 'small' } });
  assert.equal((await w.db.all('Board')).filter((r) => r.path === 'sources/s1').length, 1, 'leftover parts cleared');

  await w.store.write({ op: 'set', path: 'milestones/m1', data: { title: 'Prototype ready', date: '2026-12-01', done: false } });
  assert.equal((await w.db.all('Milestones'))[0].title, 'Prototype ready');

  await assert.rejects(w.store.write({ op: 'set', path: '../x', data: {} }), /bad path/);
  await assert.rejects(w.store.write({ op: 'update', path: 'meta/none', data: { a: 1 } }), /not found/);
  assert.deepEqual(deepMerge({ a: { b: 1, c: [1] } }, { a: { c: [2] } }), { a: { b: 1, c: [2] } });
});

test('board store: read-only members list (no LINE ids, no contacts); etag changes with data', async () => {
  const w = await boardWorld();
  await w.setRole('Kiak', 'tutor');
  const a = await w.store.snapshot();
  const members = Object.entries(a.docs).filter(([p]) => p.startsWith('members/')).map(([, d]) => d);
  const partner = { roleId: 'partner', roleName: 'Partner', roleColor: '#0B5C03', admin: true, manage: true, linked: true, lineName: 'x', picture: '' };
  assert.deepEqual(members, [
    { nickname: 'Jai', aliases: ['J'], label: 'admin', ...partner },
    { nickname: 'Best', aliases: [], label: 'founder', ...partner },
    { nickname: 'Kiak', aliases: ['Kiakky'], label: 'tutor', roleId: 'tutor', roleName: 'Tutor', roleColor: '#3E7CB1', admin: false, manage: false, linked: true, lineName: 'x', picture: '' },
  ]);
  assert.doesNotMatch(JSON.stringify(a.docs), /Ujai|Ubest|Ukiak/, 'LINE user ids never reach the browser');
  await assert.rejects(w.store.write({ op: 'set', path: 'members/m-jai', data: { nickname: 'X' } }), (e) => e.status === 403);
  assert.deepEqual(Object.keys(a.docs).filter((p) => p.startsWith('contacts/')), [], 'contacts are never sent');
  await assert.rejects(w.store.write({ op: 'set', path: 'contacts/c1', data: { nick: 'Jai', email: 'x' } }), (e) => e.status === 403);
  await w.store.write({ op: 'set', path: 'notes/n1', data: { title: 'hello' } });
  const b = await w.store.snapshot();
  assert.notEqual(a.etag, b.etag);
});

test('task mapping: Unassigned and notify convert; unknown fields go to extra', () => {
  const cols = docToTaskCols({ title: 'x', owner: 'Unassigned', notify: false, notified: { d5: false } });
  assert.equal(cols.owner, '');
  assert.equal(cols.notify, 'no');
  assert.equal(JSON.parse(cols.extra).notified.d5, false);
  const doc = taskToDoc({ title: 'x', owner: '', notify: 'yes', extra: '{"assigned":{"A":1}}' });
  assert.equal(doc.owner, 'Unassigned');
  assert.equal(doc.notify, true);
  assert.equal(doc.assigned.A, 1);
});

test('board auth: only linked members; signed cookie; tampering and expiry rejected', async () => {
  const w = await makeWorld();
  let now = Date.parse('2026-11-16T03:00:00Z');
  const auth = new BoardAuth({ secret: 's3cret', channelId: '123', team: w.team, now: () => now, verify: async (t) => ({ sub: t }) });
  await assert.rejects(auth.login('Ustranger'), (e) => e.status === 403);
  const { cookie, member } = await auth.login('Ukiak');
  assert.equal(member.nickname, 'Kiak');
  const req = (c) => ({ headers: { cookie: `${COOKIE}=${c}` } });
  assert.equal((await auth.member(req(cookie))).nickname, 'Kiak');
  const [body, mac] = cookie.split('.');
  // The cookie holds no LINE id: only a keyed hash and the expiry (anyone can base64-decode it).
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
  assert.deepEqual(Object.keys(payload).sort(), ['exp', 'sid', 'v']);
  assert.ok(!JSON.stringify(payload).includes('Ukiak') && !Buffer.from(body, 'base64url').toString().includes('kiak'), 'no LINE id, no name');
  const forged = Buffer.from(JSON.stringify({ ...payload, exp: payload.exp + 1e9 })).toString('base64url');
  assert.equal(await auth.member(req(`${forged}.${mac}`)), null, 'forged payload (later expiry, old signature)');
  assert.equal(await auth.member(req(`${body}.x${mac.slice(1)}`)), null, 'bad signature');
  // A cookie from before this change (it held the LINE id), validly signed: refused, sign in again.
  assert.equal(await auth.member(req(auth.sign({ uid: 'Ukiak', nick: 'Kiak', exp: now + 1e9 }))), null, 'old cookie shape');
  // An empty session id never matches a member who is not linked.
  await w.db.update('Members', 'nickname', 'Best', { line_user_id: '' });
  assert.equal(await auth.member(req(auth.sign({ v: 2, sid: '', exp: now + 1e9 }))), null, 'empty sid');
  assert.equal(await auth.member(req(auth.sign({ v: 2, sid: auth.sidOf(''), exp: now + 1e9 }))), null, 'hash of no id');
  assert.equal(auth.sidOf(''), '');
  now += 31 * 86400_000;
  assert.equal(await auth.member(req(cookie)), null, 'expired');
  const off = new BoardAuth({ secret: '', channelId: '', team: w.team });
  await assert.rejects(off.login('x'), (e) => e.status === 503);
});

test('page: our runtime loads before the board script; the page is English and δelta Edu.', () => {
  const real = readFileSync(new URL('../board/index.html', import.meta.url), 'utf8');
  const { html, missing } = preparePage(real, { liffId: '200-abc' });
  assert.deepEqual(missing, [], 'every replacement still matches the page');
  for (const [from] of PAGE_TEXT) assert.ok(!html.includes(from));
  assert.ok(html.indexOf('/board/client.js') < html.indexOf('window.claude.use'));
  assert.match(html, /window\.DELTA_BOARD=\{"liffId":"200-abc"\}/);
  assert.match(html, /<title>δelta Edu\. Board<\/title>/);
  assert.doesNotMatch(real, /NORSE|Norse|[\u0E00-\u0E7F]/, 'no NORSE leftovers or Thai UI text');
  for (const coll of ['tasks', 'classes', 'decisions', 'meetings', 'milestones', 'notes', 'members', 'settings/pay', 'research/config']) {
    assert.ok(real.includes(`'${coll}`), `page uses ${coll}`);
  }
});

async function serve(w, { verify = async (t) => ({ sub: t }) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'board-'));
  writeFileSync(join(dir, 'index.html'), '<!DOCTYPE html><html><body>\n<script>\nwindow.page = 1;\n</script></body></html>');
  const auth = new BoardAuth({ secret: 's', channelId: 'c', team: w.team, linker: w.bot, verify });
  const changes = [];
  const board = boardRouter({
    store: w.store, auth, init: async () => {}, liffId: '1-x', pageFile: join(dir, 'index.html'),
    onChange: async (c) => { changes.push(c); await w.bot.boardChanged(c); },
  });
  const app = makeApp({ cfg: { ...w.cfg, line: { channelSecret: 'x', channelAccessToken: 't' } }, init: async () => {}, bot: w.bot, scheduler: w.scheduler, board });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body && JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    let json = null;
    try { json = await r.json(); } catch { /* 304 / html */ }
    return { status: r.status, json, etag: r.headers.get('etag') };
  };
  return { base, call, changes, close: () => server.close(), logout: () => { cookie = ''; } };
}

test('board routes: page, sign-in, data with ETag, writes', async () => {
  const w = await boardWorld();
  const s = await serve(w);
  try {
    const page = await fetch(`${s.base}/board`).then((r) => r.text());
    assert.match(page, /src="\/board\/client\.js"/);
    assert.match(page, /static\.line-scdn\.net\/liff/);
    assert.equal((await s.call('/api/board/data')).status, 401, 'not signed in');
    assert.equal((await s.call('/api/board/login', { method: 'POST', body: { idToken: 'Ustranger' } })).status, 403);
    const login = await s.call('/api/board/login', { method: 'POST', body: { idToken: 'Ujai' } });
    assert.equal(login.status, 200);
    assert.deepEqual(login.json.member, {
      nickname: 'Jai', admin: true, manage: true, roleId: 'partner', roleName: 'Partner',
      pages: Object.fromEntries(PAGES.map((p) => [p, 'edit'])), lineName: 'x', picture: '',
    });
    const d1 = await s.call('/api/board/data');
    assert.equal(d1.status, 200);
    assert.equal((await s.call('/api/board/data', { headers: { 'if-none-match': d1.etag } })).status, 304, 'unchanged');
    const wr = await s.call('/api/board/write', { method: 'POST', body: { op: 'set', path: 'meta/sales', data: { target: 5000 } } });
    assert.equal(wr.status, 200);
    assert.equal(wr.json.doc.target, 5000);
    const d2 = await s.call('/api/board/data', { headers: { 'if-none-match': d1.etag } });
    assert.equal(d2.status, 200);
    assert.equal(d2.json.docs['meta/sales'].target, 5000);
    assert.equal((await s.call('/api/board/write', { method: 'POST', body: { op: 'nuke', path: 'meta/sales' } })).status, 400);
    s.logout();
    assert.equal((await s.call('/api/board/write', { method: 'POST', body: { op: 'delete', path: 'meta/sales' } })).status, 401);
  } finally { s.close(); }
});

test('board edits reach LINE: new owner gets a DM, done -> group ✓, blocked -> group 🚧 card', async () => {
  const w = await boardWorld();
  const s = await serve(w);
  try {
    await s.call('/api/board/login', { method: 'POST', body: { idToken: 'Ujai' } });
    const pushes = () => w.client.pushes.length;
    await s.call('/api/board/write', { method: 'POST', body: { op: 'set', path: 'tasks/b1', data: { title: 'Record intro video', owner: 'Kiak', status: 'todo', due: '2026-11-20' } } });
    const dm = w.client.pushes.at(-1);
    assert.equal(dm.to, 'Ukiak', 'Kiak told in a private chat');
    assert.match(flat(dm), /Jai gave you a new task/);
    assert.match(flat(dm), /Record intro video/);
    assert.match((await w.team.task('b1')).reminded, /a:Kiak/, 'morning digest will not repeat it');

    const n = pushes();
    await s.call('/api/board/write', { method: 'POST', body: { op: 'update', path: 'tasks/b1', data: { title: 'Record intro video v2' } } });
    assert.equal(pushes(), n, 'no new owner, no message');

    await s.call('/api/board/write', { method: 'POST', body: { op: 'update', path: 'tasks/b1', data: { status: 'blocked', blocker: 'mic is broken' } } });
    const card = w.client.pushes.at(-1);
    assert.equal(card.to, 'Cteam');
    assert.match(card.messages[0].altText, /🚧 Blocked: Record intro video v2 · Kiak is blocked/);

    await s.call('/api/board/write', { method: 'POST', body: { op: 'update', path: 'tasks/b1', data: { status: 'done' } } });
    assert.deepEqual(await w.db.kvGet('group_notices'), ['✓ Kiak · Record intro video v2']);
    assert.equal(s.changes.length, 4);
  } finally { s.close(); }
});

test('board: "Notify in LINE: Off" means no new-task DM, and the morning digest does not list it as new', async () => {
  const w = await boardWorld();
  const s = await serve(w);
  try {
    await s.call('/api/board/login', { method: 'POST', body: { idToken: 'Ujai' } });
    await s.call('/api/board/write', { method: 'POST', body: { op: 'set', path: 'tasks/q1', data: { title: 'Quiet task', owner: 'Kiak', status: 'todo', due: '2026-11-30', notify: false } } });
    assert.equal(w.client.pushes.length, 0, 'no DM');
    assert.match((await w.team.task('q1')).reminded, /a:Kiak/);
    await w.scheduler.tick({ now: new Date('2026-11-16T01:30:00Z'), force: 'morning' });
    assert.doesNotMatch(JSON.stringify(w.client.pushes), /Quiet task/, 'not in the digest as new');
    // switching it on and adding an owner messages that owner as usual
    await s.call('/api/board/write', { method: 'POST', body: { op: 'update', path: 'tasks/q1', data: { notify: true, owner: 'Kiak, Best' } } });
    assert.deepEqual(w.client.pushes.map((p) => p.to), ['Ubest']);
  } finally { s.close(); }
});

test('board sign-in: someone in the team group who has not linked taps their name; strangers see no names', async () => {
  const w = await boardWorld();
  w.client.groupMembers = new Map([['Cteam', new Set(['Ujai', 'Ubest', 'Ukiak', 'Unewkiak'])]]);
  await w.db.update('Members', 'nickname', 'Kiak', { line_user_id: '' }); // Kiak hasn't linked yet
  const s = await serve(w);
  try {
    const first = await s.call('/api/board/login', { method: 'POST', body: { idToken: 'Unewkiak' } });
    assert.equal(first.status, 403);
    assert.equal(first.json.code, 'not_linked');
    assert.deepEqual(first.json.choices, ['Kiak']);
    const stranger = await s.call('/api/board/login', { method: 'POST', body: { idToken: 'Ustranger' } });
    assert.deepEqual(stranger.json.choices, [], 'not in the team group: no names');
    assert.equal((await s.call('/api/board/link', { method: 'POST', body: { idToken: 'Ustranger', nickname: 'Kiak' } })).status, 403);
    const linked = await s.call('/api/board/link', { method: 'POST', body: { idToken: 'Unewkiak', nickname: 'Kiak' } });
    assert.equal(linked.status, 200);
    assert.equal(linked.json.member.nickname, 'Kiak');
    assert.equal(linked.json.member.roleId, 'partner');
    assert.equal((await w.team.memberByName('Kiak')).line_user_id, 'Unewkiak', 'the bot can DM Kiak now too');
    assert.equal((await s.call('/api/board/data')).status, 200, 'signed in');
    const taken = await s.call('/api/board/link', { method: 'POST', body: { idToken: 'Ustranger2', nickname: 'Best' } });
    assert.equal(taken.status, 403);
  } finally { s.close(); }
});

test('"board" in chat or group gives a button that opens the board in LINE', async () => {
  const w = await makeWorld();
  assert.match(flat(await w.dm('Jai', 'board')), /web board isn't switched on/, 'no LIFF yet');
  w.bot.cfg = { ...w.cfg, board: { liffId: '2001-Ab' } };
  const r = await w.say('Best', 'dashboard');
  assert.match(flat(r), /"uri":"https:\/\/liff\.line\.me\/2001-Ab"/);
});

test('brand: the δelta Edu. wordmark replaces the sidebar text; favicon and logo files are served', async () => {
  const real = readFileSync(new URL('../board/index.html', import.meta.url), 'utf8');
  const logoSvg = readFileSync(new URL('../brand/delta-logo.svg', import.meta.url), 'utf8');
  const { html, missing } = preparePage(real, { liffId: 'x', logoSvg });
  assert.deepEqual(missing, []);
  assert.ok(!html.includes('<b>DELTA_EDU</b></div>'));
  assert.match(html, /<b class="delta-wm"><svg [^>]*aria-label="δelta Edu\."/);
  assert.match(html, /<link rel="icon" href="\/brand\/icon\.svg"/);
  const w = await boardWorld();
  const s = await serve(w);
  try {
    const r = await fetch(`${s.base}/brand/icon.svg`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /svg/);
    assert.equal((await fetch(`${s.base}/brand/line-profile.png`)).status, 200);
  } finally { s.close(); }
});

test('board: moving a task to Blocked asks what is in the way (drag and dialog); link previews get a title', () => {
  const page = readFileSync(new URL('../board/index.html', import.meta.url), 'utf8');
  assert.match(page, /if \(st === "blocked"\) \{ openBlockedDialog\(t\); return; \}/, 'drag onto Blocked opens the reason dialog');
  assert.match(page, /body\.status === "blocked" && !body\.blocker/, 'saving as Blocked needs a reason');
  assert.match(page, /function openBlockedDialog\(t\)[\s\S]{0,900}update\(\{status:"blocked", blocker/, 'the dialog saves status and reason together');
  assert.match(page, /<meta property="og:title" content="δelta Edu\. Board">/);
  assert.match(page, /<meta name="description" content="The δelta Edu\. team board/);
});

test('board edit to Blocked: the group card says what is blocking, who marked it, and has an Unblocked button', async () => {
  const w = await makeWorld();
  const [t] = await w.team.createTasks([{ title: 'Marketing plan for SAT', owners: ['Kiak'], due: '2026-12-14', stream: 'LITE' }], 'Jai');
  const jai = await w.team.memberByName('Jai');
  await w.bot.boardChanged({ path: `tasks/${t.id}`, before: { owner: 'Kiak', status: 'todo' }, after: {}, member: jai });
  await w.team.updateTask(t.id, { status: 'blocked', blocker: '' });
  await w.bot.boardChanged({ path: `tasks/${t.id}`, before: { owner: 'Kiak', status: 'todo' }, after: { status: 'blocked' }, member: jai });
  let card = w.client.pushes.at(-1);
  assert.equal(card.to, 'Cteam');
  assert.match(card.messages[0].altText, /Kiak is blocked · marked by Jai · who can help/);
  assert.match(flat(card), /No reason given yet/);
  assert.match(flat(card), /"data":"a=tu&t=/, 'Unblocked button');
  await w.team.updateTask(t.id, { status: 'todo' });
  await w.team.updateTask(t.id, { status: 'blocked', blocker: 'Waiting for the price list' });
  const kiak = await w.team.memberByName('Kiak');
  await w.bot.boardChanged({ path: `tasks/${t.id}`, before: { owner: 'Kiak', status: 'todo' }, after: { status: 'blocked' }, member: kiak });
  card = w.client.pushes.at(-1);
  assert.match(card.messages[0].altText, /Kiak is blocked · who can help/, 'no "marked by" when the owner did it');
  assert.match(flat(card), /🚧 Waiting for the price list/);
});

// ---- The session cookie holds no LINE id; unlinking or re-linking ends the session ----
test('board session: the cookie has no LINE user id; unlink, re-link and removal end it; a rename does not', async () => {
  const w = await makeWorld();
  const LINE_ID = 'U0123456789abcdef0123456789abcdef'; // LINE's shape (made up)
  await w.db.update('Members', 'nickname', 'Kiak', { line_user_id: LINE_ID });
  const s = await serveBoard(w);
  try {
    const post = (path, body, cookie = '') => fetch(s.base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
    const r = await post('/api/board/login', { idToken: LINE_ID });
    assert.equal(r.status, 200);
    const setCookie = r.headers.get('set-cookie');
    const bodyText = await r.text();
    assert.doesNotMatch(setCookie + bodyText, /U[0-9a-f]{32}/, 'no LINE id in the Set-Cookie header or the answer');
    const cookie = setCookie.split(';')[0];
    const value = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
    const decoded = Buffer.from(value.split('.')[0], 'base64url').toString();
    assert.doesNotMatch(decoded, /U[0-9a-f]{32}|Kiak/i, 'the payload anyone can decode has no LINE id and no name');
    assert.deepEqual(Object.keys(JSON.parse(decoded)).sort(), ['exp', 'sid', 'v']);
    const get = (path, c = cookie) => fetch(s.base + path, { headers: { cookie: c } });
    assert.equal((await get('/api/board/me')).status, 200);

    // Renamed in the Sheet, same LINE account: still signed in, as the new name.
    await w.db.update('Members', 'nickname', 'Kiak', { nickname: 'Kiaky' });
    const me = await get('/api/board/me');
    assert.equal(me.status, 200);
    assert.equal((await me.json()).member.nickname, 'Kiaky');
    await w.db.update('Members', 'nickname', 'Kiaky', { nickname: 'Kiak' });

    // Unlinked (line_user_id cleared in the Members tab): the old session is refused everywhere.
    await w.db.update('Members', 'nickname', 'Kiak', { line_user_id: '' });
    assert.equal((await get('/api/board/me')).status, 401);
    assert.equal((await get('/api/board/data')).status, 401);
    assert.equal((await post('/api/board/write', { op: 'set', path: 'tasks/zz', data: { title: 'x' } }, cookie)).status, 401);

    // Re-linked to another LINE account: the old cookie stays dead, a new sign-in works.
    const OTHER = 'Ufedcba9876543210fedcba9876543210';
    await w.db.update('Members', 'nickname', 'Kiak', { line_user_id: OTHER });
    assert.equal((await get('/api/board/me')).status, 401, 'old cookie after a re-link');
    const again = await post('/api/board/login', { idToken: OTHER });
    assert.equal(again.status, 200);
    const fresh = again.headers.get('set-cookie').split(';')[0];
    assert.doesNotMatch(again.headers.get('set-cookie'), /U[0-9a-f]{32}/);
    assert.equal((await get('/api/board/me', fresh)).status, 200);

    // Removed on the Team page: refused.
    await w.team.removeMember('Kiak', { by: 'Jai' });
    assert.equal((await get('/api/board/me', fresh)).status, 401);
  } finally { s.close(); }
});

test('board link: the cookie set by "That\'s me" has no LINE id either', async () => {
  const w = await makeWorld();
  const NEW_ID = 'U00112233445566778899aabbccddeeff';
  await w.db.update('Members', 'nickname', 'Kiak', { line_user_id: '' });
  const s = await serveBoard(w);
  try {
    const r = await fetch(`${s.base}/api/board/link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ idToken: NEW_ID, nickname: 'Kiak' }) });
    assert.equal(r.status, 200);
    const setCookie = r.headers.get('set-cookie');
    assert.doesNotMatch(setCookie + await r.text(), /U[0-9a-f]{32}/);
    const value = decodeURIComponent(setCookie.split(';')[0].split('=').slice(1).join('='));
    assert.doesNotMatch(Buffer.from(value.split('.')[0], 'base64url').toString(), /U[0-9a-f]{32}/);
    assert.equal((await fetch(`${s.base}/api/board/me`, { headers: { cookie: setCookie.split(';')[0] } })).status, 200);
  } finally { s.close(); }
});

// ---- A CRLF checkout (Windows without .gitattributes) is prepared the same way ----
test('page: a CRLF copy of the board page is prepared the same way as the LF one', () => {
  const lf = readFileSync(new URL('../board/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const crlf = lf.replace(/\n/g, '\r\n');
  const logoSvg = readFileSync(new URL('../brand/delta-logo.svg', import.meta.url), 'utf8');
  for (const opts of [{ liffId: '200-abc', logoSvg }, { liffId: '200-abc', logoSvg, demo: true }, { liffId: '200-abc' }]) {
    const a = preparePage(lf, opts);
    const b = preparePage(crlf, opts);
    assert.deepEqual(b.missing, []);
    assert.equal(b.html.replace(/\r\n/g, '\n'), a.html, 'same page once line ends are normalised');
    assert.equal(b.html.split('<script src="/board/client.js"></script>').length, 2, 'client.js once');
    assert.ok(b.html.includes('<script src="/board/client.js"></script>\n<script>\r\n'), 'right before the main script');
  }
});

// ---- "create": set only when the document is not there yet (two editors, one task) ----
test('board store: create writes once; the second create of the same id gets 409 "exists" and changes nothing', async () => {
  const w = await boardWorld();
  const first = await w.store.write({ op: 'create', path: 'tasks/ma1234567890', data: { title: 'Make the flyer', owner: 'Jai', meeting: 'g1', action: 'Jai: Make the flyer' } }, { by: 'Jai' });
  assert.equal(first.before, null);
  assert.equal(first.after.title, 'Make the flyer');
  await assert.rejects(
    w.store.write({ op: 'create', path: 'tasks/ma1234567890', data: { title: 'Make the flyer (again)', owner: 'Best' } }, { by: 'Best' }),
    (e) => e.status === 409 && e.message === 'exists',
  );
  const rows = (await w.db.all('Tasks')).filter((r) => r.id === 'ma1234567890');
  assert.equal(rows.length, 1, 'one row');
  assert.equal(rows[0].title, 'Make the flyer', 'the first data is kept');
  assert.equal(rows[0].created_by, 'Jai');

  // Two at the same moment: exactly one passes (tasks, and a Board-tab document).
  for (const path of ['tasks/ma0000000001', 'decisions/same-id', 'milestones/ms-same']) {
    const out = await Promise.allSettled(['first', 'second'].map((title) => w.store.write({ op: 'create', path, data: { title, date: '2026-12-01' } }, { by: 'Jai' })));
    assert.deepEqual(out.map((x) => x.status).sort(), ['fulfilled', 'rejected'], path);
    assert.equal(out.find((x) => x.status === 'rejected').reason.status, 409, path);
    assert.equal((await w.store.get(path)).title, out.find((x) => x.status === 'fulfilled').value.after.title, `${path}: the winner's data`);
  }
  assert.equal((await w.db.all('Tasks')).filter((r) => r.id === 'ma0000000001').length, 1);
  assert.equal((await w.db.all('Board')).filter((r) => r.path === 'decisions/same-id').length, 1);

  // After a delete the id is free again; set and update still replace and merge.
  await w.store.write({ op: 'delete', path: 'tasks/ma1234567890' });
  await w.store.write({ op: 'create', path: 'tasks/ma1234567890', data: { title: 'Made again' } }, { by: 'Best' });
  await w.store.write({ op: 'set', path: 'tasks/ma1234567890', data: { title: 'Replaced' } }, { by: 'Best' });
  await w.store.write({ op: 'update', path: 'tasks/ma1234567890', data: { due: '2026-12-01' } }, { by: 'Best' });
  const t = await w.store.get('tasks/ma1234567890');
  assert.equal(t.title, 'Replaced');
  assert.equal(t.due, '2026-12-01');

  // A row that lost its title in the Sheet still holds its id: create says exists, set never adds a second row.
  await w.db.insert('Tasks', { id: 'ghost1', title: '' });
  await assert.rejects(w.store.write({ op: 'create', path: 'tasks/ghost1', data: { title: 'Ghost' } }, { by: 'Jai' }), (e) => e.status === 409);
  await w.store.write({ op: 'set', path: 'tasks/ghost1', data: { title: 'Ghost' } }, { by: 'Jai' });
  assert.equal((await w.db.all('Tasks')).filter((r) => r.id === 'ghost1').length, 1, 'no second row with the same id');

  // The roles document always exists; bad data and protected paths answer as for set.
  await assert.rejects(w.store.write({ op: 'create', path: 'settings/roles', data: { roles: [] } }, { by: 'Jai' }), (e) => e.status === 409);
  await assert.rejects(w.store.write({ op: 'create', path: 'tasks/arr', data: [] }, { by: 'Jai' }), (e) => e.status === 400);
  await assert.rejects(w.store.write({ op: 'create', path: 'members/m-x', data: { nickname: 'x' } }, { by: 'Jai' }), (e) => e.status === 403);
});

test('board routes: two editors create the same task id -> 200 then 409 { error: "exists" }, one row, one Log line, role-checked', async () => {
  const w = await boardWorld();
  await w.setRole('Kiak', 'tutor');
  const a = await serveBoard(w);
  const b = await serveBoard(w);
  try {
    await a.login('Ujai');
    await b.login('Ubest');
    const body = (by) => ({ op: 'create', path: 'tasks/ma9f3k2x7q1b', data: { title: `Book the room (${by})`, owner: 'Kiak', meeting: 'g1', action: 'Kiak: Book the room' } });
    const r1 = await a.call('/api/board/write', { method: 'POST', body: body('Jai') });
    const r2 = await b.call('/api/board/write', { method: 'POST', body: body('Best') });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.doc.title, 'Book the room (Jai)');
    assert.equal(r2.status, 409);
    assert.deepEqual(r2.json, { error: 'exists' });
    const rows = (await w.db.all('Tasks')).filter((r) => r.id === 'ma9f3k2x7q1b');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, 'Book the room (Jai)', "the second editor's copy did not replace the first");
    assert.equal((await w.db.all('Log')).filter((r) => r.action === 'board_create').length, 1, 'the refused create is not logged');
    assert.equal(w.client.pushes.filter((p) => p.to === 'Ukiak').length, 1, 'one new-task DM');

    // Same role rules as set: a tutor can't create a decision; nobody creates a member.
    await b.login('Ukiak');
    assert.equal((await b.call('/api/board/write', { method: 'POST', body: { op: 'create', path: 'decisions/x1', data: { title: 'Price' } } })).status, 403);
    assert.equal((await a.call('/api/board/write', { method: 'POST', body: { op: 'create', path: 'members/m-x', data: {} } })).status, 403);
    assert.equal((await a.call('/api/board/write', { method: 'POST', body: { op: 'create', path: 'tasks/arr', data: [1] } })).status, 400);
  } finally { a.close(); b.close(); }
});

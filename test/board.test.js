import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeWorld, flat } from './helpers.js';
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
  const forged = Buffer.from(JSON.stringify({ uid: 'Ujai', nick: 'Jai', exp: now + 1e9 })).toString('base64url');
  assert.equal(await auth.member(req(`${forged}.${mac}`)), null, 'forged payload');
  assert.equal(await auth.member(req(`${body}.x${mac.slice(1)}`)), null, 'bad signature');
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

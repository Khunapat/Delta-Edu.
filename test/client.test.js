// board/client.js runs in the browser; here it runs in a small fake window so we can
// check the Live/Reconnecting signal and that a failed save is undone on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../board/client.js', import.meta.url), 'utf8');

function browser(server, { liff = null, ...opts2 } = {}) {
  const events = [];
  const made = [];
  const listeners = {};
  const window = {
    ...(opts2.windowFetch ? { fetch: opts2.windowFetch } : {}),
    DELTA_BOARD: { liffId: liff ? '1-x' : '' },
    history: { replaceState: (st, t, url) => { ctx.replaced = url; } },
    liff,
    addEventListener: (t, f) => { (listeners[t] ||= []).push(f); },
    dispatchEvent: (e) => { events.push(e); (listeners[e.type] || []).forEach((f) => f(e)); return true; },
  };
  const json = (status, body, etag) => ({ status, ok: status >= 200 && status < 300, json: async () => body, headers: { get: (h) => (h === 'ETag' ? etag || null : null) } });
  const ctx = {
    window, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, sessionStorage: { getItem: () => null, setItem: () => {} },
    crypto: { getRandomValues: (a) => a.fill(7) }, location: { href: opts2.href || 'https://x/board' }, URL,
    CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o?.detail; } },
    document: {
      hidden: false, addEventListener: () => {},
      getElementById: (id) => made.filter((e) => e.id === id && !e.removed).at(-1) || null,
      createElement: () => { const e = { style: {}, kids: [], append(...k) { this.kids.push(...k); }, appendChild(k) { this.kids.push(k); }, remove() { this.removed = true; } }; made.push(e); return e; },
      body: { appendChild() {} },
    },
    fetch: async (url, opts = {}) => server(url, opts, json),
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const statuses = () => events.filter((e) => e.type === 'delta-board-status').map((e) => e.detail.ok);
  return { window, statuses, made, ctx };
}

test('board client: each refresh reports ok / not ok for the Live light', async () => {
  let down = false;
  const b = browser(async (url, opts, json) => {
    if (url.endsWith('/me')) return json(200, { member: { nickname: 'Jai' } });
    if (url.endsWith('/data')) { if (down) throw new Error('network'); return json(200, { docs: {}, etag: 'e1' }); }
    return json(404, {});
  });
  const db = await b.window.claude.use('db');
  assert.ok(db);
  assert.deepEqual(b.statuses(), [true]);
  down = true;
  await db.collection('tasks').add({ title: 'x' }).catch(() => {});
  assert.equal(b.statuses().at(-1), false, 'a failed refresh says not ok');
});

test('board client: a save the server refuses is undone, so the screen matches the Sheet', async () => {
  const b = browser(async (url, opts, json) => {
    if (url.endsWith('/me')) return json(200, { member: { nickname: 'Jai' } });
    if (url.endsWith('/data')) return json(200, { docs: { 'tasks/t1': { title: 'A', status: 'todo' } }, etag: 'e1' });
    if (url.endsWith('/write')) return json(500, { error: 'Could not save' });
    return json(404, {});
  });
  const db = await b.window.claude.use('db');
  const seen = [];
  db.doc('tasks/t1').onSnapshot((s) => seen.push(s.data()?.status));
  await new Promise((r) => setTimeout(r, 5));
  await assert.rejects(db.doc('tasks/t1').update({ status: 'done' }), /Could not save/);
  const snap = await db.doc('tasks/t1').get();
  assert.equal(snap.data().status, 'todo');
  assert.deepEqual(seen, ['todo', 'done', 'todo'], 'shown at once, then put back');
});

test('board client: first sign-in shows "Who are you?" name buttons; a tap links and opens the board', async () => {
  const calls = [];
  const liff = { init: async () => {}, isLoggedIn: () => true, getIDToken: () => 'tok', login() {}, logout() {} };
  const b = browser(async (url, opts, json) => {
    calls.push([url, opts.body]);
    if (url.endsWith('/me')) return json(401, {});
    if (url.endsWith('/login')) return json(403, { error: 'Tap your name to link this LINE account (once).', code: 'not_linked', choices: ['Kiak', 'Pure'] });
    if (url.endsWith('/link')) return json(200, { member: { nickname: 'Kiak' } });
    if (url.endsWith('/data')) return json(200, { docs: {}, etag: 'e' });
    return json(404, {});
  }, { liff });
  const pending = b.window.claude.use('db');
  await new Promise((r) => setTimeout(r, 10));
  const buttons = b.made.filter((e) => e.type === 'button');
  assert.deepEqual(buttons.map((x) => x.textContent), ['Kiak', 'Pure']);
  await buttons[0].onclick();
  const db = await pending;
  assert.ok(db, 'board opens after the tap');
  const link = calls.find(([u]) => u.endsWith('/link'));
  assert.deepEqual(JSON.parse(link[1]), { idToken: 'tok', nickname: 'Kiak' });
});

test('board client: after LINE sign-in the login parameters are removed from the address, the #page is kept', async () => {
  const liff = { init: async () => {}, isLoggedIn: () => true, getIDToken: () => 'tok', login() {}, logout() {} };
  const b = browser(async (url, opts, json) => {
    if (url.endsWith('/me')) return json(401, {});
    if (url.endsWith('/login')) return json(200, { member: { nickname: 'Jai' } });
    if (url.endsWith('/data')) return json(200, { docs: {}, etag: 'e' });
    return json(404, {});
  }, { liff, href: 'https://x/board?code=abc&state=s1&liffClientId=1-x&liffRedirectUri=https%3A%2F%2Fx%2Fboard&keep=1#classes' });
  assert.ok(await b.window.claude.use('db'));
  assert.equal(b.ctx.replaced, '/board?keep=1#classes');
});

test('board client: me() gives the role and LINE profile, can() checks pages, team() posts and reloads', async () => {
  let role = { nickname: 'Kiak', admin: false, manage: false, roleId: 'tutor', roleName: 'Tutor', pages: { tasks: 'edit', meetings: 'view', finance: 'none' }, lineName: 'Kiak K.', picture: 'https://p/k' };
  const posted = [];
  let loads = 0;
  const b = browser(async (url, opts, json) => {
    if (url.endsWith('/me')) return json(200, { member: role });
    if (url.endsWith('/data')) { loads++; return json(200, { docs: {}, etag: 'e' + loads }); }
    if (url.endsWith('/team')) {
      posted.push(JSON.parse(opts.body));
      if (!role.manage) return json(403, { error: 'Only partners can manage the team' });
      return json(200, { ok: true });
    }
    return json(404, {});
  });
  const user = await b.window.claude.use('user');
  const me = await user.me();
  assert.equal(me.name, 'Kiak', 'old pages read .name');
  assert.equal(me.roleId, 'tutor');
  assert.equal(me.lineName, 'Kiak K.');
  assert.equal(me.picture, 'https://p/k');
  assert.ok(!('line_user_id' in me));
  assert.equal(await user.can(), true, 'no page: like before');
  assert.equal(await user.can('tasks', 'edit'), true);
  assert.equal(await user.can('meetings', 'edit'), false);
  assert.equal(await user.can('finance'), false);
  await assert.rejects(user.team({ op: 'setAccess', nickname: 'Kiak', roleId: 'partner' }), /Only partners/);
  role = { ...role, manage: true, roleId: 'partner', pages: { finance: 'edit' } };
  const before = loads;
  assert.equal(JSON.stringify(await user.team({ op: 'addMember', nickname: 'Pim', roleId: 'tutor' })), '{"ok":true}');
  assert.ok(loads > before, 'data reloaded');
  assert.equal((await user.me()).roleId, 'partner', 'my own role refreshed');
  assert.equal(posted.at(-1).op, 'addMember');
});

test('board client: activity() asks GET /api/board/activity, keeps only the five fields, and gives [] when it fails', async () => {
  const asked = [];
  let mode = 'ok';
  const b = browser(async (url, opts, json) => {
    if (url.endsWith('/me')) return json(200, { member: { nickname: 'Kiak', pages: { tasks: 'edit' } } });
    if (url.endsWith('/data')) return json(200, { docs: {}, etag: 'e' });
    if (url.endsWith('/activity')) {
      asked.push(opts.method || 'GET');
      if (mode === 'down') throw new Error('network');
      if (mode === 'refused') return json(401, { error: 'Not signed in' });
      return json(200, { items: [
        { at: '2026-12-02T10:02:00.000Z', who: 'Pure', where: 'board', text: 'moved "Marketing plan" to Blocked, no reason given', page: 'tasks', line_user_id: 'Uabc' },
        { at: '2026-12-02T09:00:00.000Z', who: 'Jai', where: 'LINE group', text: 'marked "Flyer" done', page: 'tasks' },
        { who: 'x' }, null,
      ] });
    }
    return json(404, {});
  });
  const user = await b.window.claude.use('user');
  const items = await user.activity();
  assert.deepEqual(JSON.parse(JSON.stringify(items)), [
    { at: '2026-12-02T10:02:00.000Z', who: 'Pure', where: 'board', text: 'moved "Marketing plan" to Blocked, no reason given', page: 'tasks' },
    { at: '2026-12-02T09:00:00.000Z', who: 'Jai', where: 'LINE group', text: 'marked "Flyer" done', page: 'tasks' },
  ], 'newest first as sent; rows without text dropped; nothing but at, who, where, text, page');
  assert.deepEqual(asked, ['GET']);
  mode = 'refused';
  assert.equal((await user.activity()).length, 0);
  mode = 'down';
  assert.equal((await user.activity()).length, 0);
  assert.equal(b.window.claude.demo, null, 'not demo mode');
});

test('board client: a failed activity refresh keeps the last list that arrived; an empty answer or a refusal clears it', async () => {
  let mode = 'down';
  const row = (text) => ({ at: '2026-12-02T10:02:00.000Z', who: 'Pure', where: 'board', text, page: 'tasks' });
  const b = browser(async (url, opts, json) => {
    if (url.endsWith('/me')) return json(200, { member: { nickname: 'Kiak', pages: { tasks: 'edit' } } });
    if (url.endsWith('/data')) return json(200, { docs: {}, etag: 'e' });
    if (url.endsWith('/activity')) {
      if (mode === 'down') throw new Error('network');
      if (mode === 'error') return json(500, { error: 'Could not read the log' });
      if (mode === 'odd') return json(200, { nothing: true });
      if (mode === 'refused') return json(401, { error: 'Not signed in' });
      if (mode === 'forbidden') return json(403, { error: 'Not on the team' });
      if (mode === 'empty') return json(200, { items: [] });
      return json(200, { items: [row('added the task "Flyer"'), row('marked "Flyer" done')] });
    }
    return json(404, {});
  });
  const user = await b.window.claude.use('user');
  const texts = async () => Array.from(await user.activity(), (x) => x.text); // a plain array of this realm
  assert.deepEqual(await texts(), [], 'nothing read yet and no connection: []');
  mode = 'ok';
  const first = await user.activity();
  assert.equal(first.length, 2);
  for (const bad of ['down', 'error', 'odd']) {
    mode = bad;
    assert.deepEqual(await texts(), ['added the task "Flyer"', 'marked "Flyer" done'], bad + ': the earlier rows stay');
  }
  first[0].text = 'changed by the page';
  first.length = 0;
  assert.deepEqual(await texts(), ['added the task "Flyer"', 'marked "Flyer" done'], 'the page cannot change the kept list');
  mode = 'empty';
  assert.deepEqual(await texts(), [], 'a real empty answer is empty');
  mode = 'down';
  assert.deepEqual(await texts(), [], 'and stays empty after it');
  for (const refusal of ['refused', 'forbidden']) {
    mode = 'ok';
    assert.equal((await user.activity()).length, 2);
    mode = refusal;
    assert.deepEqual(await texts(), [], refusal + ': the kept list is dropped');
    mode = 'down';
    assert.deepEqual(await texts(), [], refusal + ': and does not come back');
  }
});

/** client.js in demo mode: any use of fetch is counted (and fails). */
function demoBrowser(query, extra = {}) {
  const calls = [];
  const b = browser(async (url) => { calls.push(url); throw new Error('no network in demo mode'); }, { href: 'https://x/board' + query, ...extra });
  return { ...b, calls };
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const listOf = (db, coll) => new Promise((res) => db.collection(coll).onSnapshot((snap) => res(snap.docs.map((d) => ({ id: d.id, ...d.data() })))));

test('board client demo mode: ?demo=1 serves sample data from memory with no sign-in and no API call', async () => {
  const liffCalls = [];
  const liff = new Proxy({}, { get: (t, k) => (...a) => { liffCalls.push(k); return Promise.resolve(); } });
  const b = demoBrowser('?demo=1#tasks', { liff });
  assert.deepEqual(plain(b.window.claude.demo), { role: 'partner' });
  const db = await b.window.claude.use('db');
  const user = await b.window.claude.use('user');
  const me = await user.me();
  assert.equal(me.name, 'Alex');
  assert.equal(me.roleId, 'partner');
  assert.equal(me.manage, true);
  assert.equal(await user.can('finance', 'edit'), true);
  // every page has something to show
  for (const coll of ['tasks', 'milestones', 'classes', 'decisions', 'meetings', 'notes', 'members', 'finance']) {
    assert.ok((await listOf(db, coll)).length >= 3, coll + ' has sample rows');
  }
  for (const path of ['settings/pay', 'settings/budget', 'settings/roles', 'research/config', 'research/summary']) {
    assert.equal((await db.doc(path).get()).exists, true, path);
  }
  const tasks = await listOf(db, 'tasks');
  const meetings = await listOf(db, 'meetings');
  assert.ok(tasks.some((t) => t.status === 'blocked' && t.blocker), 'a blocked task with its reason');
  assert.ok(tasks.some((t) => t.parent), 'a subtask');
  const held = meetings.find((m) => m.status !== 'planned' && m.decisions && m.actions);
  assert.ok(held && tasks.filter((t) => t.meeting === held.id).length >= 2, 'a held meeting with decisions, action items and linked tasks');
  assert.ok((await listOf(db, 'decisions')).some((d) => d.meeting === held.id), 'and a decision recorded from it');
  const multi = meetings.find((m) => m.status === 'planned' && m.end > m.date);
  assert.ok(multi && /^\d\d:\d\d$/.test(multi.time), 'a planned meeting over several days, with a time');
  // activity: newest first, the five fields
  const act = await user.activity();
  assert.ok(act.length >= 8);
  assert.deepEqual(Object.keys(act[0]).sort(), ['at', 'page', 'text', 'where', 'who']);
  assert.ok(act.every((x, i) => i === 0 || act[i - 1].at >= x.at), 'newest first');
  assert.ok(act.some((x) => /LINE/.test(x.where)) && act.some((x) => x.where === 'board'));
  // a write shows at once, in memory, and lands in the activity list
  const seen = [];
  db.collection('tasks').onSnapshot((snap) => seen.push(snap.docs.length));
  await new Promise((r) => setTimeout(r, 5));
  const ref = await db.collection('tasks').add({ title: 'Reviewer test task', status: 'todo', owner: 'Alex' });
  await db.doc('tasks/' + ref.id).update({ status: 'blocked', blocker: 'Waiting for a key' });
  assert.deepEqual(seen, [tasks.length, tasks.length + 1, tasks.length + 1]);
  assert.equal((await db.doc('tasks/' + ref.id).get()).data().status, 'blocked');
  const after = await user.activity();
  assert.equal(after[0].text, 'moved "Reviewer test task" to Blocked: Waiting for a key');
  assert.equal(after[0].who, 'Alex');
  await db.doc('finance/f1').update({ amount: 999999 });
  assert.ok(!after.concat(await user.activity()).some((x) => /999999|finance/i.test(x.text)), 'money never shows in the activity list');
  await db.doc('tasks/' + ref.id).delete();
  assert.equal((await db.doc('tasks/' + ref.id).get()).exists, false);
  await assert.rejects(db.doc('members/m-alex').update({ roleId: 'tutor' }), /can't change/, 'the team list is read-only, like on the server');
  // the Team page works in memory
  assert.equal(JSON.stringify(await user.team({ op: 'addMember', nickname: 'Gus', roleId: 'tutor' })), '{"ok":true}');
  assert.ok((await listOf(db, 'members')).some((m) => m.nickname === 'Gus' && m.roleId === 'tutor'));
  await user.team({ op: 'setAccess', nickname: 'Gus', roleId: 'ops' });
  assert.equal((await listOf(db, 'members')).find((m) => m.nickname === 'Gus').roleName, 'Operations');
  await user.team({ op: 'removeMember', nickname: 'Gus' });
  assert.ok(!(await listOf(db, 'members')).some((m) => m.nickname === 'Gus'));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(b.calls, [], 'not one fetch');
  assert.deepEqual(liffCalls, [], 'LIFF is never touched');
  assert.equal(b.made.filter((e) => e.id === 'delta-overlay').length, 0, 'no sign-in screen');
  assert.equal(b.statuses().every(Boolean), true);
});

test('board client demo mode: &role=tutor gets the tutor view; the API guard blocks a stray call; demo needs exactly demo=1', async () => {
  const sent = [];
  const windowFetch = async (url) => { sent.push(String(url)); return { ok: true }; };
  const b = demoBrowser('?demo=1&role=tutor', { windowFetch });
  assert.deepEqual(plain(b.window.claude.demo), { role: 'tutor' });
  const db = await b.window.claude.use('db');
  const user = await b.window.claude.use('user');
  const me = await user.me();
  assert.equal(me.name, 'Dao');
  assert.equal(me.manage, false);
  assert.deepEqual([me.pages.finance, me.pages.decisions, me.pages.notes, me.pages.feedback, me.pages.tasks, me.pages.meetings], ['none', 'none', 'none', 'none', 'edit', 'view']);
  for (const coll of ['finance', 'decisions', 'notes', 'research']) assert.equal((await listOf(db, coll)).length, 0, coll + ' is not sent to a tutor');
  for (const path of ['settings/pay', 'settings/budget']) assert.equal((await db.doc(path).get()).exists, false, path);
  assert.ok((await listOf(db, 'tasks')).length >= 3 && (await listOf(db, 'meetings')).length >= 3);
  assert.ok(!(await user.activity()).some((x) => x.page === 'decisions' || x.page === 'finance'), 'activity follows the role');
  await assert.rejects(db.doc('meetings/g2').update({ title: 'x' }), /can't change/);
  await assert.rejects(db.doc('settings/pay').set({ bands: [] }), /can't change/);
  await assert.rejects(user.team({ op: 'removeMember', nickname: 'Alex' }), /Only partners/);
  await db.doc('tasks/t5').update({ status: 'done' });
  assert.equal((await db.doc('tasks/t5').get()).data().status, 'done');
  // a call to the board API from the page fails before the network; other requests are left alone
  await assert.rejects(b.window.fetch('/api/board/me'), /Demo mode/);
  await assert.rejects(b.window.fetch('https://x/api/board/team', { method: 'POST' }), /Demo mode/);
  await assert.rejects(b.window.fetch({ url: '/api/board/data' }), /Demo mode/);
  await b.window.fetch('/brand/icon.svg');
  assert.deepEqual(sent, ['/brand/icon.svg']);
  assert.deepEqual(b.calls, []);

  // anything but demo=1 is the real board: it asks the server who is signed in
  for (const q of ['', '?demo=0', '?demo=true', '?role=tutor', '?xdemo=1']) {
    const asked = [];
    const real = browser(async (url, opts, json) => { asked.push(url); return url.endsWith('/me') ? json(200, { member: { nickname: 'Jai' } }) : json(200, { docs: {}, etag: 'e' }); }, { href: 'https://x/board' + q });
    assert.equal(real.window.claude.demo, null, q);
    await real.window.claude.use('db');
    assert.deepEqual(asked, ['/api/board/me', '/api/board/data'], q);
  }
});

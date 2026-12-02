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

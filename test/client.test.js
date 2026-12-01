// board/client.js runs in the browser; here it runs in a small fake window so we can
// check the Live/Reconnecting signal and that a failed save is undone on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../board/client.js', import.meta.url), 'utf8');

function browser(server) {
  const events = [];
  const listeners = {};
  const window = {
    DELTA_BOARD: { liffId: '' },
    addEventListener: (t, f) => { (listeners[t] ||= []).push(f); },
    dispatchEvent: (e) => { events.push(e); (listeners[e.type] || []).forEach((f) => f(e)); return true; },
  };
  const json = (status, body, etag) => ({ status, ok: status >= 200 && status < 300, json: async () => body, headers: { get: (h) => (h === 'ETag' ? etag || null : null) } });
  const ctx = {
    window, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, sessionStorage: { getItem: () => null, setItem: () => {} },
    crypto: { getRandomValues: (a) => a.fill(7) }, location: { href: 'https://x/board' },
    CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o?.detail; } },
    document: { hidden: false, addEventListener: () => {}, getElementById: () => null, createElement: () => ({ style: {}, append() {}, appendChild() {} }), body: { appendChild() {} } },
    fetch: async (url, opts = {}) => server(url, opts, json),
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const statuses = () => events.filter((e) => e.type === 'delta-board-status').map((e) => e.detail.ok);
  return { window, statuses };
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

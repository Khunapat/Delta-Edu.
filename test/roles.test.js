// Roles (like Discord): partners see and change everything and manage the team; tutors
// (the default for new people) get tasks, classes, timeline and a read-only view of meetings
// and the team, but never money, notes, decisions or feedback. Checked on the server.
// One rule for decision text: without Decisions view a member never gets a meeting's
// "decisions" lines (snapshot, write answers, AI knowledge, LINE meeting cards), and the
// meeting-notes flow in LINE needs Meetings edit, like the board.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, serveBoard, flat, postbacks } from './helpers.js';
import { Db, MemoryBackend, SCHEMA } from '../src/sheets.js';
import { Team } from '../src/team.js';
import {
  PAGES, BUILT_IN, normalizeRoles, validateRoles, roleOf, can, pageOfPath, canView, canWrite, leastPages, slugRole, withRole,
} from '../src/roles.js';
import { buildKnowledge } from '../src/knowledge.js';

const TUTOR_HIDDEN = ['finance/f1', 'settings/budget', 'settings/pay', 'notes/n1', 'decisions/d1', 'research/summary', 'research/config', 'meta/sales'];
const TUTOR_SEES = ['tasks/t1', 'milestones/m1', 'classes/c1', 'meetings/mt1', 'settings/roles', 'members/m-jai'];

/** Jai and Best partners, Kiak a tutor; one document on every page (made-up numbers). */
async function rolesWorld() {
  const w = await makeWorld();
  await w.setRole('Kiak', 'tutor');
  const put = (path, data) => w.store.write({ op: 'set', path, data });
  await put('tasks/t1', { title: 'Thermo I slides', owner: 'Kiak' });
  await put('milestones/m1', { title: 'Launch', date: '2026-12-01' });
  await put('classes/c1', { date: '2026-11-18', time: '18:00', course: 'Thermodynamics I', brand: 'Uni', tutor: 'Kiak', students: 6 });
  await put('meetings/mt1', { title: 'Kick-off', date: '2026-11-15', notes: 'Talked about the launch', decisions: 'Refund 80 percent before class two\nRaise the LITE price in March' });
  await put('finance/f1', { type: 'expense', amount: 1111, note: 'Ads boost' });
  await put('settings/budget', { monthly: 2222 });
  await put('settings/pay', { bands: [{ upTo: 10, share: 0.5 }] });
  await put('notes/n1', { title: 'Partner note', text: 'Secret partner plan' });
  await put('decisions/d1', { title: 'Refund policy', status: 'agreed', outcome: 'Full refund before class 2' });
  await put('research/summary', { total: 3, questions: [{ title: 'Liked the class?', type: 'choice', n: 3, options: [{ label: 'Yes', count: 3 }] }] });
  await put('research/config', { formUrl: 'https://example.com/form' });
  await put('meta/sales', { target: 5000 });
  await w.db.insert('Board', { path: 'contacts/c1', part: 0, json: JSON.stringify({ nick: 'Pim', email: 'pim@example.com', tel: '0812345678' }), updated: '' });
  return w;
}
const member = (w, nick) => w.team.memberByName(nick);

// ---------------------------------------------------------------- model
test('roles model: built-ins always there; tutor editable, partner locked; lenient reading', () => {
  const base = normalizeRoles(null);
  assert.deepEqual(base.map((r) => r.id), ['partner', 'tutor']);
  assert.ok(PAGES.every((p) => base[0].pages[p] === 'edit'));
  assert.equal(base[0].manage, true);
  assert.equal(base[0].locked, true);
  assert.deepEqual(base[1].pages, BUILT_IN[1].pages);
  assert.equal(base[1].pages.finance, 'none');
  assert.equal(base[1].pages.tasks, 'edit');

  const read = normalizeRoles({ roles: [
    { id: 'partner', name: 'Boss', pages: { tasks: 'none' } },        // ignored: partner is fixed
    { id: 'tutor', name: 'Teacher', color: '#123456', pages: { finance: 'view', bogus: 'edit' } },
    { id: 'ta', name: 'Assistant', color: 'red', pages: { tasks: 'view', notes: 'admin' }, manage: true },
    { id: 'Bad Id', name: 'x' }, { id: 'ta', name: 'dup' }, null,
  ] });
  assert.deepEqual(read.map((r) => r.id), ['partner', 'tutor', 'ta']);
  assert.equal(read[0].name, 'Partner');
  assert.equal(read[0].pages.tasks, 'edit');
  assert.equal(read[1].name, 'Teacher');
  assert.equal(read[1].pages.finance, 'view');
  assert.equal(read[1].pages.tasks, 'none', 'a saved tutor uses its saved pages; missing = none');
  assert.equal(read[2].manage, false, 'only partners manage');
  assert.equal(read[2].pages.notes, 'none', 'unknown level = none');
  assert.match(read[2].color, /^#[0-9A-F]{6}$/i);
  assert.equal(slugRole('  Head Tutor! '), 'head-tutor');
});

test('roles model: strict save checks', () => {
  const [P, T] = normalizeRoles(null);
  const ok = validateRoles([P, T, { name: 'Head Tutor', color: '#AA22CC', pages: { tasks: 'edit', finance: 'view' }, manage: true }]);
  assert.deepEqual(ok.map((r) => r.id), ['partner', 'tutor', 'head-tutor'], 'id from the name');
  assert.equal(ok[2].manage, false);
  assert.equal(ok[2].pages.notes, 'none', 'missing pages = none');
  const bad = (list, re) => assert.throws(() => validateRoles(list), (e) => e.status === 400 && re.test(e.message));
  bad([T], /Partner role can't be removed/);
  bad([{ ...P, pages: { ...P.pages, finance: 'view' } }, T], /Partner role can't be changed/);
  bad([{ ...P, name: 'Owner' }, T], /Partner role can't be changed/);
  bad([P], /Tutor role can't be deleted/);
  bad([P, T, { id: 'x', name: 'X', color: '#zzzzzz', pages: {} }], /colour/);
  bad([P, T, { id: 'x', name: 'X', color: '#111111', pages: { salaries: 'view' } }], /Unknown page/);
  bad([P, T, { id: 'x', name: 'X', color: '#111111', pages: { tasks: 'admin' } }], /none, view or edit/);
  bad([P, T, { id: 'x', name: 'X', color: '#111111' }, { id: 'x', name: 'Y', color: '#111111' }], /Two roles have the id/);
  bad([P, T, { id: 'tutor', name: 'Tutor 2', color: '#111111' }], /Two roles have the id/);
  bad([P, T, { id: 'UP', name: 'X', color: '#111111' }], /role id/);
  bad([P, T, { name: '', color: '#111111' }], /needs a name/);
  bad('nope', /No roles/);
});

test('roles model: a member\'s role, page checks and the document -> page map', () => {
  const roles = normalizeRoles({ roles: [{ id: 'tutor', name: 'Tutor', color: '#3E7CB1', pages: BUILT_IN[1].pages }, { id: 'viewer', name: 'Viewer', color: '#111111', pages: { tasks: 'view' } }] });
  assert.equal(roleOf({ access: 'partner' }, roles).id, 'partner');
  assert.equal(roleOf({ access: 'Viewer' }, roles).id, 'viewer', 'case does not matter');
  assert.equal(roleOf({ access: '' }, roles).id, 'tutor', 'empty = tutor');
  assert.equal(roleOf({ access: 'deleted-role' }, roles).id, 'tutor', 'a deleted role falls back to tutor');
  const legacy = withRole({ nickname: 'Old', role: 'admin', access: '' }, roles);
  assert.equal(legacy.admin, true, 'a legacy row (no access yet) with role text "admin" still counts for the bot');
  assert.equal(legacy.manage, false);
  assert.equal(withRole({ nickname: 'Mew', role: 'admin', access: 'tutor' }, roles).admin, false, 'with a role set, only partners are admins');
  assert.equal(withRole({ nickname: 'Mew', role: 'Admin assistant', access: '' }, roles).admin, false, 'only the exact word');
  const tutor = withRole({ access: 'tutor' }, roles);
  assert.ok(can(tutor, 'tasks', 'edit') && can(tutor, 'meetings') && !can(tutor, 'meetings', 'edit') && !can(tutor, 'finance'));
  assert.equal(pageOfPath('settings/pay'), 'finance');
  assert.equal(pageOfPath('settings/budget'), 'finance');
  assert.equal(pageOfPath('milestones/x'), 'timeline');
  assert.equal(pageOfPath('research/summary'), 'feedback');
  assert.equal(pageOfPath('members/m-jai'), 'team');
  assert.equal(pageOfPath('settings/roles'), 'team');
  assert.equal(pageOfPath('meta/x'), null);
  assert.ok(canView(tutor, 'settings/roles') && !canWrite(tutor, 'settings/roles'));
  assert.ok(!canView(withRole({ access: 'partner' }, roles), 'contacts/c1'), 'contacts: nobody');
  assert.ok(canView(withRole({ access: 'partner' }, roles), 'meta/x') && !canView(tutor, 'meta/x'));
  const least = leastPages([withRole({ access: 'partner' }, roles), tutor, withRole({ access: 'viewer' }, roles)]);
  assert.equal(least.tasks, 'view');
  assert.equal(least.classes, 'none');
  assert.equal(leastPages([withRole({ access: 'partner' }, roles)]).notes, 'edit');
});

// ---------------------------------------------------------------- migration
test('migration: on an existing Sheet everyone listed becomes a partner once; later people are tutors', async () => {
  const backend = new MemoryBackend({
    Members: [['nickname', 'aliases', 'role', 'line_user_id'], ['Jai', '', 'admin', 'Ujai'], ['Best', '', 'founder', ''], ['Kiak', '', 'tutor', ''], ['Pure', '', '', '']],
  });
  const db = new Db(backend, { ttlMs: 0 });
  await db.init(SCHEMA);
  assert.ok((await db.table('Members')).header.includes('access'), 'new columns appended');
  assert.ok((await db.table('Members')).header.includes('line_name'));
  assert.ok((await db.table('Members')).header.includes('line_picture'));
  const team = new Team(db);
  assert.equal(await team.migrateAccess(), 4);
  assert.deepEqual((await team.members()).map((m) => [m.nickname, m.roleId, m.role]), [
    ['Jai', 'partner', 'admin'], ['Best', 'partner', 'founder'], ['Kiak', 'partner', 'tutor'], ['Pure', 'partner', ''],
  ]);
  await db.insert('Members', { nickname: 'Pim', role: 'tutor' }); // typed into the Sheet later
  await db.update('Members', 'nickname', 'Best', { access: '' });
  assert.equal(await team.migrateAccess(), 0, 'only once');
  assert.equal((await team.memberByName('Pim')).roleId, 'tutor');
  assert.equal((await team.memberByName('Pim')).admin, false);
});

test('seeding: TEAM_SEED people are partners', async () => {
  const w = await makeWorld({ link: false, seed: 'Jai:admin, Best:founder, Kiak, Pure' });
  assert.deepEqual((await w.team.members()).map((m) => m.roleId), ['partner', 'partner', 'partner', 'partner']);
  assert.ok((await w.team.members()).every((m) => m.manage && m.admin));
});

// ---------------------------------------------------------------- snapshot + writes
test('snapshot: a tutor never receives money, notes, decisions, feedback, other settings or contacts', async () => {
  const w = await rolesWorld();
  const tutor = (await w.store.snapshot(await member(w, 'Kiak'))).docs;
  for (const p of TUTOR_HIDDEN) assert.ok(!(p in tutor), `tutor must not get ${p}`);
  for (const p of TUTOR_SEES) assert.ok(p in tutor, `tutor gets ${p}`);
  assert.ok(!Object.keys(tutor).some((p) => p.startsWith('contacts/')));
  assert.doesNotMatch(JSON.stringify(tutor), /1111|2222|Secret partner plan|Refund policy|pim@example|0812345678/);

  const partner = (await w.store.snapshot(await member(w, 'Jai'))).docs;
  for (const p of [...TUTOR_HIDDEN, ...TUTOR_SEES]) assert.ok(p in partner, `partner gets ${p}`);
  assert.ok(!Object.keys(partner).some((p) => p.startsWith('contacts/')), 'contacts: not even partners');
  assert.deepEqual(partner['settings/roles'].roles.map((r) => r.id), ['partner', 'tutor'], 'built-ins when never saved');

  // a custom role with only the Tasks page sees nothing else (not even the team list)
  await w.store.write({ op: 'set', path: 'settings/roles', data: { roles: [...normalizeRoles(null), { id: 'viewer', name: 'Viewer', color: '#111111', pages: { tasks: 'view' } }] } });
  await w.setRole('Best', 'viewer');
  const viewer = (await w.store.snapshot(await member(w, 'Best'))).docs;
  assert.deepEqual([...new Set(Object.keys(viewer).map((p) => p.split('/')[0]))], ['tasks']);
  const etags = await Promise.all(['Jai', 'Kiak', 'Best'].map(async (n) => (await w.store.snapshot(await member(w, n))).etag));
  assert.equal(new Set(etags).size, 3, 'ETag over what each person sees');
});

test('writes: a role may only change pages it can edit', async () => {
  const w = await rolesWorld();
  const kiak = await member(w, 'Kiak');
  const refused = async (path, data = { x: 1 }, op = 'set') => assert.rejects(
    w.store.write({ op, path, data }, { by: 'Kiak', member: kiak }), (e) => e.status === 403 && /Your role can't change this/.test(e.message), path);
  for (const p of ['finance/f2', 'settings/pay', 'settings/budget', 'notes/n2', 'decisions/d2', 'research/config', 'meta/x', 'settings/roles']) await refused(p);
  await refused('meetings/mt1', { title: 'Edited' }, 'update'); // meetings: view only
  await refused('notes/n1', undefined, 'delete');
  await w.store.write({ op: 'set', path: 'tasks/k1', data: { title: 'My worksheet', owner: 'Kiak' } }, { by: 'Kiak', member: kiak });
  await w.store.write({ op: 'update', path: 'classes/c1', data: { students: 7 } }, { by: 'Kiak', member: kiak });
  await w.store.write({ op: 'set', path: 'milestones/m2', data: { title: 'Mock exam', date: '2026-12-10' } }, { by: 'Kiak', member: kiak });
  assert.equal((await w.team.task('k1')).created_by, 'Kiak');
  const jai = await member(w, 'Jai');
  await w.store.write({ op: 'set', path: 'notes/n2', data: { title: 'ok' } }, { by: 'Jai', member: jai });
  await assert.rejects(w.store.write({ op: 'set', path: 'contacts/c2', data: { nick: 'A' } }, { by: 'Jai', member: jai }), (e) => e.status === 403);
});

// ---------------------------------------------------------------- HTTP: /me, data, write, team ops
test('board API: /me and /login carry the role and LINE profile; data and writes follow the role; never LINE ids', async () => {
  const w = await rolesWorld();
  const s = await serveBoard(w, { verify: async (t) => ({ sub: t, name: t === 'Ukiak' ? 'Kiak K. 🌱' : undefined, picture: t === 'Ukiak' ? 'https://profile.line-scdn.net/kiak' : undefined }) });
  try {
    const login = await s.login('Ukiak');
    assert.equal(login.status, 200);
    assert.deepEqual(login.json.member, {
      nickname: 'Kiak', admin: false, manage: false, roleId: 'tutor', roleName: 'Tutor', pages: { ...BUILT_IN[1].pages },
      lineName: 'Kiak K. 🌱', picture: 'https://profile.line-scdn.net/kiak',
    });
    assert.deepEqual((await s.call('/api/board/me')).json.member, login.json.member);
    const data = await s.call('/api/board/data');
    for (const p of TUTOR_HIDDEN) assert.ok(!(p in data.json.docs), p);
    assert.equal(data.json.docs['members/m-kiak'].lineName, 'Kiak K. 🌱');
    assert.equal(data.json.docs['members/m-kiak'].picture, 'https://profile.line-scdn.net/kiak');
    const no = await s.call('/api/board/write', { method: 'POST', body: { op: 'set', path: 'finance/f9', data: { amount: 1 } } });
    assert.equal(no.status, 403);
    assert.equal(no.json.error, "Your role can't change this");
    assert.equal((await s.call('/api/board/write', { method: 'POST', body: { op: 'update', path: 'tasks/t1', data: { status: 'doing' } } })).status, 200);
    assert.equal((await s.call('/api/board/team', { method: 'POST', body: { op: 'setAccess', nickname: 'Kiak', roleId: 'partner' } })).status, 403, 'tutors cannot promote themselves');
    assert.equal((await w.team.memberByName('Kiak')).roleId, 'tutor');

    await s.login('Ujai');
    assert.equal((await s.call('/api/board/data')).json.docs['settings/pay'] != null, true);
    for (const text of s.raw) assert.doesNotMatch(text, /Ujai|Ubest|Ukiak|line_user_id|0812345678|pim@example/, 'no LINE ids or contacts in any payload');
  } finally { s.close(); }
});

test('team API: partners change roles, add and remove people; the last partner is protected', async () => {
  const w = await makeWorld({ seed: 'Jai:admin, Best:founder, Kiak:tutor' });
  const s = await serveBoard(w);
  const team = (body) => s.call('/api/board/team', { method: 'POST', body });
  try {
    await s.login('Ujai');
    assert.equal((await team({ op: 'setAccess', nickname: 'Kiak', roleId: 'tutor' })).json.ok, true);
    assert.equal((await w.team.memberByName('Kiak')).roleId, 'tutor');
    assert.equal((await w.team.memberByName('Kiak')).role, 'tutor', 'the free-text label is untouched');
    assert.equal((await team({ op: 'setAccess', nickname: 'Kiak', roleId: 'nope' })).status, 400);
    assert.equal((await team({ op: 'setAccess', nickname: 'Nobody', roleId: 'tutor' })).status, 404);
    assert.equal((await team({ op: 'fly' })).status, 400);

    // add
    assert.equal((await team({ op: 'addMember', nickname: 'Pim', roleId: 'tutor', label: 'SAT tutor' })).json.ok, true);
    const pim = await w.team.memberByName('Pim');
    assert.deepEqual([pim.roleId, pim.role, pim.line_user_id], ['tutor', 'SAT tutor', '']);
    for (const [nickname, re] of [['pim', /already on the team/], ['J', /already/], ['', /1 to 30/], ['x'.repeat(31), /1 to 30/], ['A, B', /commas/]]) {
      if (nickname === 'J') await w.db.update('Members', 'nickname', 'Jai', { aliases: 'j' });
      const r = await team({ op: 'addMember', nickname, roleId: 'tutor' });
      assert.equal(r.status, 400, nickname);
      assert.match(r.json.error, re);
    }
    assert.equal((await team({ op: 'addMember', nickname: 'Mew', roleId: 'ghost' })).status, 400);
    const seen = await s.call('/api/board/data');
    assert.equal(seen.json.docs['members/m-pim'].label, 'SAT tutor');

    // last partner
    await team({ op: 'setAccess', nickname: 'Best', roleId: 'tutor' });
    const last = await team({ op: 'setAccess', nickname: 'Jai', roleId: 'tutor' });
    assert.equal(last.status, 400);
    assert.match(last.json.error, /last partner/);
    assert.equal((await team({ op: 'removeMember', nickname: 'Jai' })).status, 400, 'not yourself');
    await team({ op: 'setAccess', nickname: 'Best', roleId: 'partner' });
    assert.equal((await team({ op: 'setAccess', nickname: 'Jai', roleId: 'tutor' })).json.ok, true, 'fine when another partner is left');
    // Jai is a tutor now: no more team changes
    assert.equal((await team({ op: 'setAccess', nickname: 'Jai', roleId: 'partner' })).status, 403);
    assert.equal((await s.call('/api/board/me')).json.member.manage, false);

    await s.login('Ubest');
    const lastRemove = await team({ op: 'removeMember', nickname: 'Best' });
    assert.equal(lastRemove.status, 400);
    assert.equal((await team({ op: 'removeMember', nickname: 'Pim' })).json.ok, true);
    assert.equal(await w.team.memberByName('Pim'), null);
    assert.equal((await team({ op: 'removeMember', nickname: 'Pim' })).status, 404);
  } finally { s.close(); }
});

test('team API: saving roles changes what people see; deleted roles fall back to tutor', async () => {
  const w = await rolesWorld();
  const s = await serveBoard(w);
  const team = (body) => s.call('/api/board/team', { method: 'POST', body });
  try {
    await s.login('Ujai');
    const roles = (await s.call('/api/board/data')).json.docs['settings/roles'].roles;
    const tutor = roles.find((r) => r.id === 'tutor');
    const next = [roles[0], { ...tutor, name: 'Teacher', pages: { ...tutor.pages, notes: 'view' } }, { name: 'Marketing', color: '#C2577F', pages: { feedback: 'edit', dashboard: 'view' } }];
    assert.equal((await team({ op: 'saveRoles', roles: next })).json.ok, true);
    const saved = (await s.call('/api/board/data')).json.docs['settings/roles'];
    assert.deepEqual(saved.roles.map((r) => r.id), ['partner', 'tutor', 'marketing']);
    assert.equal(saved.by, 'Jai');
    const kiak = await w.team.memberByName('Kiak');
    assert.equal(kiak.roleName, 'Teacher');
    assert.ok('notes/n1' in (await w.store.snapshot(kiak)).docs, 'tutor pages changed');

    assert.equal((await team({ op: 'setAccess', nickname: 'Kiak', roleId: 'marketing' })).json.ok, true);
    assert.ok('research/summary' in (await w.store.snapshot(await w.team.memberByName('Kiak'))).docs);
    for (const bad of [[next[1], next[2]], [{ ...roles[0], pages: {} }, next[1]], [roles[0]], [roles[0], next[1], { name: 'X', color: 'blue' }]]) {
      assert.equal((await team({ op: 'saveRoles', roles: bad })).status, 400);
    }
    // delete "marketing": Kiak reads as tutor again (no Sheet rewrite needed)
    assert.equal((await team({ op: 'saveRoles', roles: [roles[0], next[1]] })).json.ok, true);
    assert.equal((await w.team.memberByName('Kiak')).roleId, 'tutor');
    assert.equal((await w.db.all('Members')).find((m) => m.nickname === 'Kiak').access, 'marketing');
    // a tutor can't save roles, even through a plain write
    await s.login('Ukiak');
    assert.equal((await team({ op: 'saveRoles', roles: next })).status, 403);
    assert.equal((await s.call('/api/board/write', { method: 'POST', body: { op: 'set', path: 'settings/roles', data: { roles: next } } })).status, 403);
  } finally { s.close(); }
});

// ---------------------------------------------------------------- LINE profiles
test('LINE profile: saved on link, on board sign-in and each morning (https pictures only, no pushes)', async () => {
  const w = await makeWorld({ link: false });
  w.client.profiles = { Ujai: { displayName: 'Jai ☕', pictureUrl: 'https://profile.line-scdn.net/jai' }, Ubest: { displayName: 'Best B', pictureUrl: 'http://insecure/x.png' } };
  await w.dm('Jai', 'admin c0de1234');
  await w.dm('Jai', 'I am Jai');
  await w.say('Jai', 'use this group');
  await w.dm('Best', 'I am Best');
  const row = async (n) => (await w.db.all('Members')).find((m) => m.nickname === n);
  assert.deepEqual([(await row('Jai')).line_name, (await row('Jai')).line_picture], ['Jai ☕', 'https://profile.line-scdn.net/jai']);
  assert.deepEqual([(await row('Best')).line_name, (await row('Best')).line_picture], ['Best B', ''], 'http picture dropped');

  // Board sign-in: the verified ID token's name and picture win; missing claims keep what is there
  const s = await serveBoard(w, { verify: async (t) => (t === 'tok-jai' ? { sub: 'Ujai', name: 'Jai <new>', picture: 'https://profile.line-scdn.net/jai2' } : { sub: t }) });
  try {
    const r = await s.login('tok-jai');
    assert.equal(r.json.member.lineName, 'Jai new', 'no angle brackets');
    assert.equal(r.json.member.picture, 'https://profile.line-scdn.net/jai2');
    await s.login('Ubest');
    assert.equal((await row('Best')).line_name, 'Best B');
  } finally { s.close(); }

  // Each morning: refreshed with getProfile (free), failures ignored, no pushes for it
  w.client.profiles = { Ujai: new Error('LINE down'), Ubest: { displayName: 'Best (new)', pictureUrl: 'https://profile.line-scdn.net/best' } };
  const pushes = w.client.pushes.length;
  const out = await w.scheduler.tick({ now: new Date('2026-11-16T01:30:00Z'), force: 'morning' });
  assert.equal(out.ran[0].profiles, 1);
  assert.equal((await row('Best')).line_picture, 'https://profile.line-scdn.net/best');
  assert.equal((await row('Jai')).line_name, 'Jai new', 'kept when LINE fails');
  assert.equal(w.client.pushes.length, pushes, 'no pushes (nothing due)');
});

// ---------------------------------------------------------------- bot
test('bot: a tutor can\'t use "pay" or "decisions"; classes still work; partners can', async () => {
  const w = await rolesWorld();
  assert.match(flat(await w.dm('Kiak', 'pay 7 students 10h 200')), /Your role can't see pay/);
  assert.match(flat(await w.dm('Kiak', 'decisions')), /Your role can't see decisions/);
  assert.doesNotMatch(flat(await w.dm('Kiak', 'decisions')), /Refund policy/);
  assert.match(flat(await w.dm('Kiak', 'classes')), /Thermodynamics I/);
  assert.doesNotMatch(flat(await w.dm('Jai', 'pay 7 students 10h 200')), /Your role/);
  assert.match(flat(await w.dm('Jai', 'decisions')), /Refund policy/);
  assert.equal(w.provider.calls.length, 0, 'no AI for commands');
});

// Changed with the fix: this test used to expect a view-only tutor to save minutes from LINE.
test('bot: a tutor (Meetings view only) can\'t use the meeting-notes flow: refused at "meeting", when notes arrive, and at Save / Cancel', async () => {
  const w = await rolesWorld();
  const NO = /Your role can't add meeting notes/;
  // 1. The command: refused, nothing is awaited.
  assert.match(flat(await w.dm('Kiak', 'meeting')), NO);
  assert.equal(await w.db.kvGet('await:Ukiak', null), null);
  assert.match(flat(await w.dm('Kiak', 'new meeting')), NO);
  assert.doesNotMatch(flat(await w.dm('Kiak', 'new meeting')), /Send notes/);
  // 2. Notes arriving: no AI call, no download.
  assert.match(flat(await w.dm('Kiak', 'meeting notes: we agreed to use the new worksheet')), NO);
  assert.match(flat(await w.say('Kiak', 'meeting notes: we agreed to use the new worksheet')), NO);
  await w.bot.handle({ type: 'message', replyToken: 'r', source: { type: 'user', userId: 'Ukiak' }, message: { type: 'image', id: 'p1' } });
  assert.doesNotMatch(flat(w.client.lastReply()), /type "meeting" first/, 'the notes flow is not offered');
  assert.equal(w.provider.calls.length, 0, 'no AI call spent on notes that can\'t be saved');
  assert.equal(w.client.contentCalls || 0, 0, 'nothing downloaded');

  // 3. A partner's card in the group: the tutor can neither cancel nor save it, from the group or from 1:1.
  w.provider.next({ is_meeting: true, title: 'Partner sync', date_text: 'today', attendees: ['Jai'], summary: 'Synced.', decisions: ['Use the new worksheet'], action_items: [], open_questions: [] });
  const card = await w.say('Jai', 'meeting notes: today we agreed to use the new worksheet');
  const save = postbacks(card).find((d) => d.startsWith('a=mok'));
  const cancel = postbacks(card).find((d) => d.startsWith('a=mx'));
  const id = new URLSearchParams(save).get('m');
  assert.match(flat(await w.tap('Kiak', cancel, undefined, 'group')), NO);
  assert.match(flat(await w.tap('Kiak', save, undefined, 'group')), NO);
  assert.match(flat(await w.tap('Kiak', save)), /already saved or cancelled/, 'from another chat: not this card\'s chat');
  assert.ok(await w.db.kvGet('meeting:' + id, null), 'the card is still there');
  assert.equal((await w.store.snapshot()).docs[`meetings/${id}`], undefined, 'nothing saved by the tutor');
  assert.match(flat(await w.tap('Best', save)), /already saved or cancelled/, 'a partner in another chat neither');

  // The partner saves: the meeting and its decision are recorded.
  const saved = await w.tap('Jai', save, undefined, 'group');
  assert.match(saved[0].altText, /^Meeting saved/);
  const docs = (await w.store.snapshot()).docs;
  assert.equal(docs[`meetings/${id}`].decisions, 'Use the new worksheet');
  assert.equal(docs[`decisions/${id}-0`].title, 'Use the new worksheet');
  assert.match((await w.db.all('Log')).filter((r) => r.action === 'meeting_saved').map((r) => r.who).join(), /^Jai$/);
  assert.equal(await w.db.kvGet('meeting:' + id, null), null);
});

test('decision text follows Decisions view: stripped from a meeting in the snapshot, the API, the write answer; never wiped by such a member', async () => {
  const w = await rolesWorld();
  const TEXT = /Refund 80 percent|Raise the LITE price/;
  const kiak = await member(w, 'Kiak');
  const jai = await member(w, 'Jai');
  const forTutor = await w.store.snapshot(kiak);
  const forPartner = await w.store.snapshot(jai);
  assert.ok(forTutor.docs['meetings/mt1'], 'the meeting itself is viewable');
  assert.ok(!('decisions' in forTutor.docs['meetings/mt1']), 'without its decisions field');
  assert.equal(forTutor.docs['meetings/mt1'].notes, 'Talked about the launch');
  assert.match(forPartner.docs['meetings/mt1'].decisions, TEXT);
  assert.notEqual(forTutor.etag, forPartner.etag);
  assert.match((await w.store.snapshot()).docs['meetings/mt1'].decisions, TEXT, 'the bot (no member) still reads it');

  const s = await serveBoard(w);
  try {
    await s.login('Ukiak');
    const data = await s.call('/api/board/data');
    assert.equal(data.status, 200);
    assert.doesNotMatch(s.raw.join('\n'), TEXT, 'never in what the server sends a tutor');
    assert.equal((await s.call('/api/board/write', { method: 'POST', body: { op: 'update', path: 'meetings/mt1', data: { title: 'x' } } })).status, 403, 'view only');

    // A custom role: Meetings edit, Decisions none. It may edit the meeting; the stored lines stay.
    await w.store.write({ op: 'set', path: 'settings/roles', data: { roles: [...normalizeRoles(null), { id: 'scribe', name: 'Scribe', color: '#111111', pages: { dashboard: 'view', meetings: 'edit', tasks: 'edit' } }] } });
    await w.setRole('Kiak', 'scribe');
    const upd = await s.call('/api/board/write', { method: 'POST', body: { op: 'update', path: 'meetings/mt1', data: { title: 'Kick-off (renamed)', decisions: '' } } });
    assert.equal(upd.status, 200);
    assert.equal(upd.json.doc.title, 'Kick-off (renamed)');
    assert.ok(!('decisions' in upd.json.doc), 'the answer carries no decisions');
    assert.match((await w.store.get('meetings/mt1')).decisions, TEXT, 'update with decisions "" did not wipe them');
    const set = await s.call('/api/board/write', { method: 'POST', body: { op: 'set', path: 'meetings/mt1', data: { title: 'Kick-off', date: '2026-11-15', notes: 'New notes' } } });
    assert.equal(set.status, 200);
    const stored = await w.store.get('meetings/mt1');
    assert.match(stored.decisions, TEXT, 'a replace keeps them too');
    assert.equal(stored.notes, 'New notes');
    const other = await s.call('/api/board/write', { method: 'POST', body: { op: 'set', path: 'meetings/mt1', data: { title: 'Kick-off', date: '2026-11-15', decisions: 'Something made up' } } });
    assert.equal(other.status, 200);
    assert.match((await w.store.get('meetings/mt1')).decisions, TEXT, 'and can\'t be replaced by a member who can\'t see them');
    // A new meeting of their own keeps what they typed (the LINE minutes flow needs that); still not sent back.
    const mine = await s.call('/api/board/write', { method: 'POST', body: { op: 'create', path: 'meetings/mine1', data: { title: 'Tutor sync', date: '2026-11-16', decisions: 'Use the new worksheet' } } });
    assert.equal(mine.status, 200);
    assert.ok(!('decisions' in mine.json.doc));
    assert.equal((await w.store.get('meetings/mine1')).decisions, 'Use the new worksheet');
    assert.doesNotMatch(s.raw.join('\n'), TEXT);
    // Deleting stays allowed with Meetings edit; a partner's edit changes the field as before.
    assert.equal((await s.call('/api/board/write', { method: 'POST', body: { op: 'delete', path: 'meetings/mine1' } })).status, 200);
    await s.login('Ujai');
    const byPartner = await s.call('/api/board/write', { method: 'POST', body: { op: 'update', path: 'meetings/mt1', data: { decisions: 'Refund 80 percent before class two' } } });
    assert.equal(byPartner.json.doc.decisions, 'Refund 80 percent before class two');
  } finally { s.close(); }
});

test('AI knowledge follows the role: tutor in 1:1, least privileged member in the group', async () => {
  const w = await rolesWorld();
  w.bot.knowledge = async (o = {}) => buildKnowledge((await w.store.snapshot()).docs, { today: '2026-11-16', ...o });
  const ask = async (fn) => { w.provider.next({ intent: 'other', answer: 'ok' }); await fn(); return w.provider.calls.at(-1).text; };

  const partnerDm = await ask(() => w.dm('Jai', 'what did we decide about refunds?'));
  assert.match(partnerDm, /Secret partner plan/);
  assert.match(partnerDm, /Refund policy/);
  assert.match(partnerDm, /Feedback form/);

  const tutorDm = await ask(() => w.dm('Kiak', 'what did we decide about refunds?'));
  assert.doesNotMatch(tutorDm, /Secret partner plan|Refund policy|Feedback form|1111|2222/);
  assert.match(tutorDm, /Thermodynamics I \(Uni\) tutor Kiak/, 'classes are fine for tutors');
  assert.match(tutorDm, /Kick-off/, 'meetings are viewable');
  assert.match(tutorDm, /Talked about the launch/);
  assert.doesNotMatch(tutorDm, /Refund 80 percent|Raise the LITE price/, 'but not the decisions written in the meeting');
  assert.match(partnerDm, /Refund 80 percent before class two/, 'a partner gets them');
  assert.match(tutorDm, /Thermo I slides/, 'tasks are viewable');

  // In the group even a partner's question is answered with what the tutor may see
  const group = await ask(() => w.say('Jai', 'what did we decide about refunds?'));
  assert.doesNotMatch(group, /Secret partner plan|Refund policy|Feedback form|Refund 80 percent|Raise the LITE price/);
  assert.match(group, /Kick-off/);
  assert.match(group, /Thermo I slides/);

  // Everyone a partner: the group gets everything again
  await w.setRole('Kiak', 'partner');
  const all = await ask(() => w.say('Jai', 'what did we decide?'));
  assert.match(all, /Refund policy/);
  assert.match(all, /Refund 80 percent before class two/);
  // buildKnowledge itself: tutor pages strip the field, no pages (the bot's own use) keep everything.
  const docs = (await w.store.snapshot()).docs;
  assert.doesNotMatch(buildKnowledge(docs, { today: '2026-11-16', pages: BUILT_IN[1].pages }), /Refund 80 percent/);
  assert.match(buildKnowledge(docs, { today: '2026-11-16' }), /Refund 80 percent/);
});

test('AI: a role without the Tasks page sends no team tasks to the AI', async () => {
  const w = await rolesWorld();
  await w.store.write({ op: 'set', path: 'settings/roles', data: { roles: [...normalizeRoles(null), { id: 'guest', name: 'Guest', color: '#111111', pages: { dashboard: 'view' } }] } });
  await w.setRole('Best', 'guest');
  w.bot.knowledge = async (o = {}) => buildKnowledge((await w.store.snapshot()).docs, { today: '2026-11-16', ...o });
  w.provider.next({ intent: 'other', answer: 'ok' });
  await w.dm('Best', 'what is everyone doing?');
  const text = w.provider.calls.at(-1).text;
  assert.doesNotMatch(text, /Thermo I slides|Launch|Kick-off|Thermodynamics I \(/);
});

test('group: decisions are not shown where a tutor reads along; the Monday post leaves out feedback', async () => {
  const w = await rolesWorld();
  w.scheduler.research = { progressLine: async () => 'Feedback form: 3 new responses', sync: async () => ({}) };
  assert.match(flat(await w.say('Jai', 'decisions')), /aren't for everyone in this group/);
  assert.match(flat(await w.dm('Jai', 'decisions')), /Refund policy/, '1:1 is fine');
  assert.match(flat(await w.say('Jai', 'classes')), /Thermodynamics I/, 'tutors may see classes');
  await w.scheduler.tick({ now: new Date('2026-11-16T02:30:00Z'), force: 'monday' });
  assert.doesNotMatch(flat(w.client.pushes.at(-1)), /3 new responses/);
  await w.setRole('Kiak', 'partner');
  assert.match(flat(await w.say('Jai', 'decisions')), /Refund policy/, 'all partners: fine in the group');
  await w.scheduler.tick({ now: new Date('2026-11-16T02:30:00Z'), force: 'monday' });
  assert.match(flat(w.client.pushes.at(-1)), /3 new responses/);
});

// ---------------------------------------------------------------- review fixes
test('group: unlinked people on the list and people LINE counts but nobody linked lower what the group sees', async () => {
  const w = await rolesWorld();
  await w.setRole('Kiak', 'partner'); // all three linked people are partners; LINE counts 3 in the group
  w.scheduler.research = { progressLine: async () => 'Feedback form: 3 new responses', sync: async () => ({}) };
  w.bot.knowledge = async (o = {}) => buildKnowledge((await w.store.snapshot()).docs, { today: '2026-11-16', ...o });
  const ask = async () => { w.provider.next({ intent: 'other', answer: 'ok' }); await w.say('Jai', 'what did we note?'); return w.provider.calls.at(-1).text; };
  assert.match(await ask(), /Secret partner plan/, 'only partners in the group: everything');

  // A new tutor is on the list and already in the group, but hasn't tapped their name yet.
  await w.team.addMember({ nickname: 'Newbie', roleId: 'tutor' });
  w.client.getGroupMemberCount = async () => ({ count: 4 });
  assert.doesNotMatch(await ask(), /Secret partner plan|Refund policy|Feedback form/);
  assert.match(flat(await w.say('Jai', 'decisions')), /aren't for everyone in this group/);
  await w.scheduler.tick({ now: new Date('2026-11-16T02:30:00Z'), force: 'monday' });
  assert.doesNotMatch(flat(w.client.pushes.at(-1)), /3 new responses/);
  // Even with LINE's count matching the linked people, an unlinked tutor on the list counts.
  w.client.getGroupMemberCount = async () => ({ count: 3 });
  assert.doesNotMatch(await ask(), /Secret partner plan/);

  // Newbie removed from the list but still in the LINE group (4 people, 3 linked): treated as a tutor.
  await w.team.removeMember('Newbie', { by: 'Jai' });
  w.client.getGroupMemberCount = async () => ({ count: 4 });
  assert.doesNotMatch(await ask(), /Secret partner plan/);
  assert.match(flat(await w.say('Jai', 'decisions')), /aren't for everyone in this group/);
  // LINE can't say how many: the safe side.
  w.client.getGroupMemberCount = async () => { throw new Error('offline'); };
  assert.doesNotMatch(await ask(), /Secret partner plan/);
  w.client.getGroupMemberCount = async () => ({ count: 3 });
  assert.match(flat(await w.say('Jai', 'decisions')), /Refund policy/, 'back to three linked partners');
});

test('team: a nickname typed with spaces in the Sheet can still be changed and removed; a miss is an error', async () => {
  const w = await makeWorld();
  await w.db.insert('Members', { nickname: 'Mew ', aliases: '', role: 'tutor', access: 'tutor', line_user_id: 'Umew' });
  const s = await serveBoard(w);
  const team = (body) => s.call('/api/board/team', { method: 'POST', body });
  try {
    await s.login('Ujai');
    assert.equal((await team({ op: 'setAccess', nickname: 'Mew', roleId: 'partner' })).json.ok, true);
    assert.equal((await w.team.memberByName('Mew')).roleId, 'partner');
    assert.equal((await team({ op: 'removeMember', nickname: 'Mew' })).json.ok, true);
    assert.equal(await w.team.memberByName('Mew'), null, 'really gone (with the LINE link)');
    assert.equal(await w.team.memberByUserId('Umew'), null);
    // The row vanished between reading and writing: no false "ok".
    const realRemove = w.db.remove.bind(w.db);
    w.db.remove = async () => 0;
    const r = await team({ op: 'removeMember', nickname: 'Kiak' });
    assert.equal(r.status, 409);
    w.db.remove = realRemove;
    const realUpdate = w.db.update.bind(w.db);
    w.db.update = async () => null;
    assert.equal((await team({ op: 'setAccess', nickname: 'Kiak', roleId: 'tutor' })).status, 409);
    w.db.update = realUpdate;
  } finally { s.close(); }
});

test('team: nicknames that share a board id are refused; ones typed in the Sheet get their own id', async () => {
  const w = await makeWorld();
  for (const nickname of ['Jai.', '.Jai', 'Kiak!']) {
    await assert.rejects(w.team.addMember({ nickname, roleId: 'tutor' }), /too close to/, nickname);
  }
  await w.db.insert('Members', [{ nickname: 'Pure', access: 'tutor' }, { nickname: 'Pure.', access: 'partner' }]);
  const { docs } = await w.store.snapshot();
  assert.equal(docs['members/m-jai'].nickname, 'Jai');
  assert.deepEqual([docs['members/m-pure'].nickname, docs['members/m-pure'].roleId], ['Pure', 'tutor']);
  assert.deepEqual([docs['members/m-pure-2'].nickname, docs['members/m-pure-2'].roleId], ['Pure.', 'partner']);
});

test('bot: a role without the Tasks page gets no "team" list and can\'t add or change tasks from LINE', async () => {
  const w = await rolesWorld();
  await w.store.write({ op: 'set', path: 'settings/roles', data: { roles: [...normalizeRoles(null), { id: 'outsider', name: 'Outsider', color: '#111111', pages: { dashboard: 'view' } }] } });
  const [secret] = await w.team.createTasks([{ title: 'TASKSECRET pricing', owners: ['Best'], due: '2026-11-20' }], 'Best');
  const [own] = await w.team.createTasks([{ title: 'Kiak own task', owners: ['Kiak'], due: '2026-11-20' }], 'Jai');
  await w.setRole('Kiak', 'outsider');
  const team = flat(await w.dm('Kiak', 'team'));
  assert.match(team, /Your role can't see the team's tasks/);
  assert.doesNotMatch(team, /TASKSECRET/);
  assert.match(flat(await w.dm('Kiak', 'new task: make slides by Friday')), /can't add or change tasks/);
  assert.match(flat(await w.tap('Kiak', `a=td&t=${own.id}`)), /can't add or change tasks/);
  assert.equal((await w.team.task(own.id)).status, 'todo');
  assert.equal(w.provider.calls.length, 0, 'no AI spent');
  // A tutor (Tasks: edit) still gets it; partners too.
  await w.setRole('Kiak', 'tutor');
  assert.match(flat(await w.dm('Kiak', 'team')), /TASKSECRET/);
  assert.equal((await w.team.task(secret.id)).status, 'todo');
});

test('migration: a failure part-way is finished on the next start (nobody left a tutor)', async () => {
  const backend = new MemoryBackend({
    Members: [['nickname', 'aliases', 'role', 'line_user_id'], ['Jai', '', 'admin', 'Ujai'], ['Best', '', 'founder', ''], ['Kiak', '', 'tutor', ''], ['Pure', '', '', '']],
  });
  const db = new Db(backend, { ttlMs: 0 });
  await db.init(SCHEMA);
  const team = new Team(db);
  const setRow = backend.setRow.bind(backend);
  let memberWrites = 0;
  backend.setRow = async (tab, ...rest) => {
    if (tab === 'Members' && ++memberWrites === 2) throw new Error('429 quota');
    return setRow(tab, ...rest);
  };
  await assert.rejects(team.migrateAccess(), /429/);
  assert.equal((await team.memberByName('Jai')).roleId, 'partner');
  assert.equal((await team.memberByName('Best')).roleId, 'tutor', 'half done');
  await team.migrateAccess(); // the retry
  assert.deepEqual((await team.members()).map((m) => m.roleId), ['partner', 'partner', 'partner', 'partner']);
  await db.insert('Members', { nickname: 'Pim' });
  assert.equal(await team.migrateAccess(), 0, 'done once');
  assert.equal((await team.memberByName('Pim')).roleId, 'tutor');
});

test('bot: a tutor whose label says "Admin assistant" is not a bot admin', async () => {
  const w = await makeWorld();
  await w.team.addMember({ nickname: 'Mew', roleId: 'tutor', label: 'Admin assistant' });
  const mew = await w.team.memberByName('Mew');
  assert.deepEqual([mew.roleId, mew.admin, mew.manage], ['tutor', false, false]);
  await w.dm('Umew', 'I am Mew');
  assert.ok((await w.team.memberByName('Mew')).line_user_id);
  const [t] = await w.team.createTasks([{ title: 'Best pricing sheet', owners: ['Best'], due: '2026-11-20' }], 'Best');
  assert.match(flat(await w.tap('Umew', `a=td&t=${t.id}`)), /isn't your task/);
  assert.equal((await w.team.task(t.id)).status, 'todo');
});

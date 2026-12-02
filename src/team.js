// Team data on top of the Sheet: members, tasks, milestones.
// Contact fields (email, phone, line_id) are read here but never leave the
// server in a group chat; cards use nicknames only.

import { randomBytes } from 'node:crypto';
import { normalizeDate, todayKey } from './dates.js';
import { loadRoles, withRole, leastPages } from './roles.js';
import { withLock } from './lock.js';
import { slug } from './board/store.js';

export const STATUSES = ['todo', 'doing', 'blocked', 'done'];
export const STATUS_LABEL = { todo: 'To do', doing: 'Doing', blocked: 'Blocked', done: 'Done' };
export const PRIORITIES = ['high', 'med', 'low'];

// δelta Edu. has two brands: δelta Edu. (university, "Uni") and δelta Edu. LITE
// (international secondary: SAT, GED, IGCSE, A-Level). A task's "stream" column
// holds its brand tag; team-wide work is "Both".
export const BRANDS = ['Uni', 'LITE', 'Both'];
export const DEFAULT_BRAND = 'Both';
/** "uni" / "university" / "thermo" -> Uni, "lite" / "sat" / "igcse" -> LITE, "both" -> Both; '' when unclear. */
export function normBrand(s) {
  const v = String(s || '').trim().toLowerCase();
  if (!v) return '';
  if (/^(both|all|general|team|ทั้งสอง)$/.test(v)) return 'Both';
  if (/\blite\b|\bsat\b|\bged\b|igcse|a-?level|high ?school|secondary|มัธยม/.test(v)) return 'LITE';
  if (/^uni$|universit|\bdelta( edu\.?)?$|δelta|thermo|chem(ical)? eng|\bche\b|calculus|มหาลัย|มหาวิทยาลัย/.test(v)) return 'Uni';
  return '';
}

export const newId = () => randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').toLowerCase();

const HONORIFIC = /^(พี่|น้อง|คุณ|p'|p\.|k\.|khun|kru|ครู)\s*/i;
export function normName(s) {
  return String(s || '').trim().replace(/^@/, '').replace(HONORIFIC, '').replace(/\s+/g, '').toLowerCase();
}
export const splitList = (s) => String(s || '').split(/[,،]/).map((x) => x.trim()).filter(Boolean);
export const ownersOf = (t) => splitList(t.owner);

export class Team {
  constructor(db, { timeZone = 'Asia/Bangkok', now = () => new Date() } = {}) {
    this.db = db;
    this.tz = timeZone;
    this.now = now;
    this.locks = new Map();
  }

  today() { return todayKey(this.tz, this.now()); }
  stamp() { return this.now().toISOString(); }

  // ---- members ----
  /**
   * Members with their role (src/roles.js): roleId, roleName, roleColor, pages, manage, admin.
   * `role` stays the free-text label from the Sheet (founder, tutor…).
   */
  async members() {
    const [rows, roles] = await Promise.all([this.db.all('Members'), this.roles()]);
    // sheetNick: the cell exactly as typed ("Mew " with a space), the key for Sheet updates.
    return rows.filter((m) => m.nickname.trim()).map((m) => withRole({
      ...m, nickname: m.nickname.trim(), sheetNick: m.nickname, aliases: splitList(m.aliases),
    }, roles));
  }
  /** Change one Members row (found by its cell as typed). Throws 409 when the row is gone. */
  async updateMember(m, patch) {
    const r = await this.db.update('Members', 'nickname', m.sheetNick ?? m.nickname, patch);
    if (!r) throw httpError(409, `${m.nickname} changed in the Sheet meanwhile. Reload and try again.`);
    return r;
  }
  /**
   * What the group chat may be told: everyone there reads the answer, so for each page the
   * lowest level among everyone on the team list (linked or not: a new tutor is in the
   * group before they tap their name). When LINE says the group has more people than are
   * linked (someone not on the list, or someone removed from it), or the count is unknown,
   * the Tutor role is the floor too.
   */
  async groupPages({ members = null, groupSize = null } = {}) {
    const [list, roles] = await Promise.all([members || this.members(), this.roles()]);
    const linked = list.filter((m) => m.line_user_id).length;
    const strangers = !Number.isFinite(groupSize) || groupSize > linked;
    const tutor = roles.find((r) => r.id === 'tutor');
    return leastPages(strangers ? [...list, { pages: tutor.pages }] : list);
  }
  async roles() { return loadRoles(this.db); }
  async memberByUserId(uid) { return uid ? (await this.members()).find((m) => m.line_user_id === uid) || null : null; }
  /** Nickname or alias, ignoring พี่/น้อง/คุณ, case and spaces. */
  async memberByName(name) {
    const n = normName(name);
    if (!n) return null;
    return (await this.members()).find((m) => normName(m.nickname) === n || m.aliases.some((a) => normName(a) === n)) || null;
  }
  /**
   * First start only. Each entry: "Nick[/alias/alias][:role]", e.g. "Best:founder" or "Jai/เจ:admin".
   * The people in TEAM_SEED are the partners (access = partner).
   */
  async seedMembers(seed) {
    if (!seed?.length || (await this.members()).length) return 0;
    const rows = seed.map((s) => {
      const [names, role = ''] = s.split(':').map((x) => x.trim());
      const [nick, ...aliases] = names.split('/').map((x) => x.trim()).filter(Boolean);
      return { nickname: nick || '', aliases: aliases.join(', '), role, access: 'partner' };
    }).filter((r) => r.nickname);
    await this.db.insert('Members', rows);
    return rows.length;
  }
  /**
   * Once, when roles arrive on an existing Sheet: if nobody has an "access" yet, everyone
   * already on the list is a partner (the founding team). After that, new people are tutors.
   * Who to migrate is decided once and kept in Kv, so a failure part-way (Sheets quota, a
   * timeout) is finished on the next start instead of leaving the rest as tutors.
   */
  async migrateAccess() {
    if (await this.db.kvGet('roles_migrated', false)) return 0;
    let todo = await this.db.kvGet('roles_migrate_todo', null);
    if (!Array.isArray(todo)) {
      const rows = (await this.db.all('Members')).filter((m) => m.nickname.trim());
      todo = rows.some((m) => String(m.access || '').trim()) ? [] : rows.map((m) => m.nickname);
      if (todo.length) await this.db.kvSet('roles_migrate_todo', todo);
    }
    let n = 0;
    for (const nick of todo) {
      // Idempotent: a row done before a failure (or changed since) is left as it is.
      const r = await this.db.update('Members', 'nickname', nick, (cur) => (String(cur.access || '').trim() ? {} : { access: 'partner' }));
      if (r) n++;
    }
    await this.db.kvSet('roles_migrated', true);
    if (todo.length) await this.db.kvDel('roles_migrate_todo');
    return n;
  }

  /**
   * LINE name and picture for the board. `undefined` keeps what is there; the picture must be
   * an https address (anything else is cleared). Writes only when something changed.
   */
  async saveProfile(nickname, { lineName, picture } = {}) {
    const patch = {};
    if (lineName !== undefined) patch.line_name = cleanLineName(lineName);
    if (picture !== undefined) patch.line_picture = cleanPicture(picture);
    if (!Object.keys(patch).length) return false;
    const cur = (await this.db.all('Members')).find((m) => m.nickname.trim() === nickname);
    if (!cur || Object.entries(patch).every(([k, v]) => (cur[k] || '') === v)) return false;
    await this.db.update('Members', 'nickname', cur.nickname, patch);
    return true;
  }

  // ---- team admin (board Team page, partners only; checks in src/board/routes.js) ----
  /** Give someone a role. The last partner can't stop being one. */
  async setAccess(nickname, roleId) {
    return withLock(this.locks, 'members-admin', async () => {
      const [members, roles] = await Promise.all([this.members(), this.roles()]);
      const m = members.find((x) => x.nickname === String(nickname || ''));
      if (!m) throw httpError(404, `"${nickname}" isn't on the team list`);
      const role = roles.find((r) => r.id === roleId);
      if (!role) throw httpError(400, 'That role no longer exists');
      if (m.roleId === 'partner' && roleId !== 'partner' && members.filter((x) => x.roleId === 'partner').length <= 1) {
        throw httpError(400, `${m.nickname} is the last partner. Make someone else a partner first.`);
      }
      await this.updateMember(m, { access: roleId });
      return { ok: true };
    });
  }

  /** New person on the team list (they link from LINE by tapping their name). */
  async addMember({ nickname, roleId, label = '' } = {}) {
    return withLock(this.locks, 'members-admin', async () => {
      const nick = String(nickname ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
      if (!nick || nick.length > 30) throw httpError(400, 'The nickname needs 1 to 30 characters');
      if (/[,،]/.test(nick)) throw httpError(400, 'No commas in a nickname');
      const [members, roles] = await Promise.all([this.members(), this.roles()]);
      const n = normName(nick);
      const low = nick.toLowerCase();
      const taken = members.find((m) => [m.nickname, ...m.aliases].some((a) => a.toLowerCase() === low || normName(a) === n));
      if (taken) throw httpError(400, `"${nick}" is already on the team list (${taken.nickname})`);
      // The board keys people by slug (members/m-<slug>): "Jai." and "Jai" would share one.
      const same = members.find((m) => slug(m.nickname) === slug(nick));
      if (same) throw httpError(400, `"${nick}" is too close to ${same.nickname}. Pick a more different nickname.`);
      if (!roles.some((r) => r.id === roleId)) throw httpError(400, 'Pick a role');
      const role = String(label ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 40);
      await this.db.insert('Members', { nickname: nick, aliases: '', role, access: roleId });
      return { ok: true };
    });
  }

  /** Take someone off the team list (their LINE link goes with the row). */
  async removeMember(nickname, { by = '' } = {}) {
    return withLock(this.locks, 'members-admin', async () => {
      const members = await this.members();
      const m = members.find((x) => x.nickname === String(nickname || ''));
      if (!m) throw httpError(404, `"${nickname}" isn't on the team list`);
      if (by && m.nickname === by) throw httpError(400, "You can't remove yourself. Ask another partner.");
      if (m.roleId === 'partner' && members.filter((x) => x.roleId === 'partner').length <= 1) {
        throw httpError(400, `${m.nickname} is the last partner and can't be removed`);
      }
      const gone = await this.db.remove('Members', 'nickname', m.sheetNick ?? m.nickname);
      if (!gone) throw httpError(409, `${m.nickname} changed in the Sheet meanwhile. Reload and try again.`);
      return { ok: true };
    });
  }
  /** Link a LINE user to a nickname from the team list. */
  async link(name, uid) {
    const m = await this.memberByName(name);
    if (!m) return { ok: false, reason: 'unknown' };
    if (m.line_user_id && m.line_user_id !== uid) return { ok: false, reason: 'taken', member: m };
    const already = await this.memberByUserId(uid);
    if (already && already.nickname !== m.nickname) {
      await this.updateMember(already, { line_user_id: '', linked_at: '' });
    }
    await this.updateMember(m, { line_user_id: uid, linked_at: this.stamp() });
    return { ok: true, member: { ...m, line_user_id: uid } };
  }

  // ---- tasks ----
  /**
   * Every task. `parent` is the parent task's id ('' when none, or when that task was
   * deleted). Cards read the computed `_parentTitle`, `_subDone` and `_subTotal`
   * (not Sheet columns), so no extra Sheet reads are needed per task.
   */
  async tasks() {
    const list = (await this.db.all('Tasks')).filter((t) => t.id && t.title).map((t) => ({
      ...t,
      status: STATUSES.includes(t.status) ? t.status : 'todo',
      priority: PRIORITIES.includes(t.priority) ? t.priority : 'med',
      due: normalizeDate(t.due),
      start: normalizeDate(t.start),
      stream: t.stream || DEFAULT_BRAND,
      parent: String(t.parent || '').trim(),
      meeting: String(t.meeting || '').trim(),
    }));
    return withFamily(list);
  }
  async task(id) { return (await this.tasks()).find((t) => t.id === id) || null; }
  async openTasksOf(nickname) {
    return (await this.tasks()).filter((t) => t.status !== 'done' && ownersOf(t).includes(nickname)).sort(byDue);
  }
  /** Brand tags in use: Uni, LITE, Both first, then any others people typed. */
  async streams() {
    const set = new Set([...BRANDS, ...(await this.tasks()).map((t) => t.stream).filter(Boolean)]);
    return [...BRANDS, ...[...set].filter((s) => !BRANDS.includes(s)).sort((a, b) => a.localeCompare(b))];
  }

  async createTasks(drafts, by, source = 'line') {
    const stamp = this.stamp();
    const rows = drafts.map((d) => ({
      id: d.id || newId(), // a task made from a meeting's action line brings its own id (meetings.js actionTaskId)
      title: d.title.trim(),
      owner: d.owners.join(', '),
      stream: d.stream || DEFAULT_BRAND,
      status: 'todo',
      priority: PRIORITIES.includes(d.priority) ? d.priority : 'med',
      start: d.start || this.today(),
      due: d.due || '',
      blocker: '',
      notify: 'yes',
      created: stamp,
      updated: stamp,
      created_by: by || '',
      done_at: '',
      source,
      reminded: '',
      overdue_tagged: '',
      // The meeting the task came from (an action item in meeting notes), '' = none.
      meeting: String(d.meeting || '').trim(),
      // The meeting's action line it was made from (board doc field "action"), kept when the title is edited.
      extra: d.meeting && d.action ? JSON.stringify({ action: String(d.action).slice(0, 300) }) : '',
    }));
    await this.db.insert('Tasks', rows);
    return rows;
  }

  async updateTask(id, patch) {
    return this.db.update('Tasks', 'id', id, (cur) => {
      const p = typeof patch === 'function' ? patch(cur) : patch;
      const next = { ...p, updated: this.stamp() };
      if (p.status === 'done' && cur.status !== 'done') next.done_at = this.stamp();
      if (p.status && p.status !== 'done') next.done_at = '';
      if (p.status && p.status !== 'blocked' && p.blocker === undefined) next.blocker = '';
      if (p.due !== undefined && p.due !== cur.due) { next.reminded = ''; next.overdue_tagged = ''; }
      return next;
    });
  }

  async milestones() {
    return (await this.db.all('Milestones')).filter((m) => m.title).map((m) => ({
      ...m, date: normalizeDate(m.date), done: /^(yes|true|1|done|✓)$/i.test(m.done),
    }));
  }
}

/** Clear parents that don't exist (or point at the task itself); add parent title and subtask counts. */
export function withFamily(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const t of tasks) if (t.parent && (t.parent === t.id || !byId.has(t.parent))) t.parent = '';
  const kids = new Map();
  for (const t of tasks) if (t.parent) kids.set(t.parent, [...(kids.get(t.parent) || []), t]);
  return tasks.map((t) => {
    const subs = kids.get(t.id) || [];
    return {
      ...t,
      _parentTitle: t.parent ? byId.get(t.parent).title : '',
      _subTotal: subs.length,
      _subDone: subs.filter((x) => x.status === 'done').length,
    };
  });
}

const httpError = (status, message) => Object.assign(new Error(message), { status });

/** A LINE display name for the board: no control characters or angle brackets, at most 60. */
export function cleanLineName(s) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
}
/** A LINE profile picture: https only (anything else -> ''). */
export function cleanPicture(s) {
  const v = String(s ?? '').trim();
  return /^https:\/\/[^\s"'<>()\\]+$/.test(v) && v.length <= 500 ? v : '';
}

export function byDue(a, b) {
  return (a.due || '9999').localeCompare(b.due || '9999') || a.title.localeCompare(b.title);
}

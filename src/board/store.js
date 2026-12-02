// The web board's data, kept in the team Sheet so the bot and the board share it.
//
//   tasks/<id>       <-> Tasks tab       (same rows the bot reads and writes;
//                                        `parent` = id of the parent task, '' = none;
//                                        `meeting` = id of the meeting it came from, '' = none)
//   milestones/<id>  <-> Milestones tab
//   anything else    <-> Board tab       (one row per document: path, JSON in parts)
//   members/m-<nick>  read-only, from the Members tab (role, aliases, LINE name and picture; never ids or contacts)
//   settings/roles    the roles (src/roles.js): always there, built-ins when never saved
//
// Roles: snapshot(member) gives only the documents that member's role may see, and
// write(..., { member }) refuses pages the role can't edit. The bot's own calls (no member) see all.
// A member who may not view Decisions gets meetings without their "decisions" field, and a
// meeting they edit keeps the stored field (roles.js forReader).
//
// The board page talks in documents (like a tiny Firestore): set, create (set only when the
// document does not exist yet, else 409 "exists"), update (shallow merge), delete. Fields the
// Sheet has no column for (e.g. a task's "assigned" map) are kept as JSON in the row's "extra" column.
// Writes to one document run one at a time (all task writes share one lock), so two "create"
// calls for the same id can't both pass. The locks are in-process: Cloud Run runs one instance.

import { createHash } from 'node:crypto';
import { normalizeDate } from '../dates.js';
import { withLock } from '../lock.js';
import { cut } from '../privacy.js';
import { normName } from '../team.js';
import { ROLES_PATH, canView, canWrite, forReader, hiddenPath, normalizeRoles, seesDecisions, validateRoles } from '../roles.js';

const PART = 45000;                 // a Sheet cell holds 50,000 characters
const MAX_DOC = 900_000;            // one document (e.g. an imported table) at most ~0.9 MB
const PATH = /^[A-Za-z][A-Za-z0-9_-]{0,40}\/[A-Za-z0-9_-]{1,80}$/;

const TASK_COLS = ['title', 'owner', 'stream', 'status', 'priority', 'start', 'due', 'blocker', 'notify', 'created', 'updated', 'parent', 'meeting'];
const MS_COLS = ['title', 'date', 'stream', 'done', 'updated'];
const STATUSES = new Set(['todo', 'doing', 'blocked', 'done']);
const PRIOS = new Set(['high', 'med', 'low']);

const str = (v) => (v == null ? '' : String(v).trim());
const parseExtra = (s) => { try { const o = JSON.parse(s || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } };
const yes = (v) => /^(yes|true|1|done|✓)$/i.test(String(v ?? ''));

/** A meeting id as kept on a task or decision: the id part of meetings/<id>, else ''. */
export function meetingId(v) { const s = str(v); return /^[A-Za-z0-9_-]{1,80}$/.test(s) ? s : ''; }

export function validPath(path) { return typeof path === 'string' && PATH.test(path); }

/** Sheet row -> board task. */
export function taskToDoc(row) {
  const extra = parseExtra(row.extra);
  return {
    ...extra,
    title: row.title, owner: row.owner || 'Unassigned', stream: row.stream || 'Both',
    status: STATUSES.has(row.status) ? row.status : 'todo', priority: PRIOS.has(row.priority) ? row.priority : 'med',
    start: normalizeDate(row.start), due: normalizeDate(row.due), blocker: row.blocker || '',
    notify: row.notify === '' ? false : yes(row.notify), created: row.created || '', updated: row.updated || '',
    parent: str(row.parent),
    // The meeting it came from. A meeting that no longer exists is just not shown (no error).
    meeting: str(row.meeting) || meetingId(extra.meeting),
  };
}

/** Board task -> Sheet columns (only the columns the board owns; bot columns are left alone). */
export function docToTaskCols(doc) {
  const extra = {};
  for (const [k, v] of Object.entries(doc)) if (!TASK_COLS.includes(k) && k !== 'id') extra[k] = v;
  const owner = str(doc.owner);
  return {
    title: cut(str(doc.title), 200), owner: /^unassigned$/i.test(owner) ? '' : owner, stream: str(doc.stream) || 'Both',
    status: STATUSES.has(doc.status) ? doc.status : 'todo', priority: PRIOS.has(doc.priority) ? doc.priority : 'med',
    start: normalizeDate(doc.start), due: normalizeDate(doc.due), blocker: cut(str(doc.blocker), 300),
    notify: doc.notify === false ? 'no' : 'yes', created: str(doc.created), updated: str(doc.updated) || new Date().toISOString(),
    parent: str(doc.parent),
    meeting: meetingId(doc.meeting),
    extra: Object.keys(extra).length ? JSON.stringify(extra) : '',
  };
}

export function msToDoc(row) {
  return { ...parseExtra(row.extra), title: row.title, date: normalizeDate(row.date), stream: row.stream || 'Both', done: yes(row.done), updated: row.updated || '' };
}
export function docToMsCols(doc) {
  const extra = {};
  for (const [k, v] of Object.entries(doc)) if (!MS_COLS.includes(k) && k !== 'id') extra[k] = v;
  return {
    title: str(doc.title).slice(0, 200), date: normalizeDate(doc.date), stream: str(doc.stream) || 'Both', done: doc.done ? 'yes' : '',
    updated: str(doc.updated) || new Date().toISOString(), extra: Object.keys(extra).length ? JSON.stringify(extra) : '',
  };
}

export class BoardStore {
  /** `team` supplies members (for the default contact list) and the bot's task rules. */
  constructor({ db, team, now = () => new Date() }) {
    this.db = db;
    this.team = team;
    this.now = now;
    this.locks = new Map();
  }

  /**
   * Every document the board shows: { docs: { path: data }, etag }. With a member, only what
   * their role may see (the ETag is over those documents only).
   */
  async snapshot(member = null) {
    const [tasks, ms, board, members] = await Promise.all([
      this.db.all('Tasks'), this.db.all('Milestones'), this.db.all('Board'), this.team.members(),
    ]);
    const docs = {};
    const ids = new Set(tasks.filter((r) => r.id && r.title).map((r) => r.id));
    for (const r of tasks) {
      if (!r.id || !r.title) continue;
      const doc = taskToDoc(r);
      if (doc.parent && (doc.parent === r.id || !ids.has(doc.parent))) doc.parent = ''; // deleted parent = no parent
      // Owners as team nicknames: a cell typed in the Sheet as "Kiakky", "@best" or "P'Kiak & Jai"
      // would otherwise count as someone not on the team (and the real person shows "0 open").
      doc.owner = canonOwner(doc.owner, members) || 'Unassigned';
      docs[`tasks/${r.id}`] = doc;
    }
    for (const r of ms) if (r.id && r.title) docs[`milestones/${r.id}`] = msToDoc(r);
    const parts = new Map();
    for (const r of board) {
      if (!validPath(r.path) || hiddenPath(r.path)) continue; // contacts/*: never sent anywhere
      const list = parts.get(r.path) || [];
      list.push([Number(r.part) || 0, r.json || '']);
      parts.set(r.path, list);
    }
    for (const [path, list] of parts) {
      try { docs[path] = JSON.parse(list.sort((a, b) => a[0] - b[0]).map((x) => x[1]).join('')); } catch { /* half-written: skip */ }
    }
    // Roles: always the full list (partner and tutor even when never saved).
    const saved = docs[ROLES_PATH] || {};
    docs[ROLES_PATH] = { roles: normalizeRoles(saved), updated: str(saved.updated), by: str(saved.by) };
    // Read-only team list for pickers and the Team page: never LINE ids or contacts.
    // Two nicknames with one slug ("Jai" and "Jai." typed in the Sheet) get -2, -3… so nobody is overwritten.
    for (const m of members) {
      const base = `members/m-${slug(m.nickname)}`;
      let path = base;
      for (let i = 2; docs[path]; i++) path = `${base}-${i}`;
      docs[path] = memberDoc(m);
    }
    if (member) {
      for (const p of Object.keys(docs)) {
        if (!canView(member, p)) delete docs[p];
        else docs[p] = forReader(p, docs[p], member.pages); // no decision text without the Decisions page
      }
    }
    const etag = createHash('sha1').update(JSON.stringify(docs)).digest('hex').slice(0, 16);
    return { docs, etag };
  }

  /** "Bonny, เจ" -> "Bonnie, Jai" when the names are on the team list (aliases too); others kept as typed. */
  async ownerNicknames(owner) {
    return canonOwner(owner, await this.team.members());
  }

  /** A subtask's parent must exist, must not be the task itself, and must not sit under the task (no loops). */
  async checkParent(id, parent) {
    if (parent === id) throw httpError(400, "A task can't be its own parent");
    const rows = (await this.db.all('Tasks', { fresh: true })).filter((r) => r.id && r.title);
    const byId = new Map(rows.map((r) => [r.id, r]));
    if (!byId.has(parent)) throw httpError(400, 'That parent task no longer exists');
    // Walk up from the new parent: reaching this task means the parent is one of its subtasks.
    const seen = new Set();
    for (let cur = parent; cur && byId.has(cur) && !seen.has(cur); cur = str(byId.get(cur).parent)) {
      if (cur === id) throw httpError(400, `"${byId.get(parent).title}" is already a subtask of this task, so it can't be its parent`);
      seen.add(cur);
    }
  }

  async get(path) {
    return (await this.snapshot()).docs[path] ?? null;
  }

  /**
   * Apply one write. op: 'set' (replace), 'create' (like set, but 409 "exists" when the document
   * is already there: two people can't both make it), 'update' (shallow merge, doc must exist),
   * 'delete'. Returns { before, after } so callers can react (e.g. notify new owners).
   */
  async write({ op, path, data = {} }, { by = '', member = null } = {}) {
    if (!validPath(path)) throw httpError(400, 'bad path');
    if (!['set', 'create', 'update', 'delete'].includes(op)) throw httpError(400, 'bad op');
    if (op !== 'delete' && (typeof data !== 'object' || data === null || Array.isArray(data))) throw httpError(400, 'bad data');
    const [coll, id] = path.split('/');
    if (coll === 'members') throw httpError(403, 'The team list comes from the Members tab in the Sheet');
    if (hiddenPath(path)) throw httpError(403, 'Contacts are not kept on the board');
    // From the board (a signed-in member): only pages their role may edit.
    if (member && !canWrite(member, path)) throw httpError(403, "Your role can't change this");
    // A member who may not view Decisions edits a meeting: the stored decisions stay as they are
    // (their page never got them, so it must not be able to wipe them), and the answer has none.
    const blind = !!member && coll === 'meetings' && !seesDecisions(member.pages);
    // Task writes run one at a time, so the parent check and the row update see no other
    // task write in between (two opposite parent links can't both pass and make a loop), and a
    // "create" checks and inserts with nothing in between. Other documents: one write at a time
    // per document, for the same reason.
    const out = await withLock(this.locks, coll === 'tasks' ? 'tasks-write' : 'doc:' + path,
      () => this.applyWrite(op, path, coll, id, data, by, { keepDecisions: blind }));
    return blind ? { before: forReader(path, out.before, member.pages), after: forReader(path, out.after, member.pages) } : out;
  }

  /** Is there a row for this document, even one snapshot() skips (a task or milestone row with an id but no title)? */
  async rowExists(coll, id, before) {
    if (before) return true;
    if (coll === 'tasks') return (await this.db.all('Tasks', { fresh: true })).some((r) => r.id === id);
    if (coll === 'milestones') return (await this.db.all('Milestones', { fresh: true })).some((r) => r.id === id);
    return false;
  }

  async applyWrite(op, path, coll, id, data, by, { keepDecisions = false } = {}) {
    const before = await this.get(path);
    if (op === 'update' && !before) throw httpError(404, 'not found');
    const exists = await this.rowExists(coll, id, before);
    if (op === 'create') {
      if (exists) throw httpError(409, 'exists');
      op = 'set';
    }
    if (keepDecisions && before && op !== 'delete') {
      data = { ...data };
      delete data.decisions;
      if (op === 'set' && 'decisions' in before) data.decisions = before.decisions;
    }
    let after = op === 'delete' ? null : op === 'update' ? deepMerge(before, data) : { ...data };
    const stamp = this.now().toISOString();
    // Roles are checked strictly (partner locked, tutor kept, known pages only).
    if (path === ROLES_PATH && after) after = { roles: validateRoles(after.roles), updated: stamp, by };

    if (coll === 'tasks') {
      if (op === 'delete') await this.db.replaceRows('Tasks', (r) => r.id === id, []);
      else {
        const cols = docToTaskCols(after);
        cols.owner = await this.ownerNicknames(cols.owner);
        if (!cols.title) throw httpError(400, 'task needs a title');
        if (cols.parent && cols.parent !== (before?.parent || '')) await this.checkParent(id, cols.parent);
        if (exists) {
          // Through Team so the bot's rules apply (done_at, reminders reset when the date moves).
          // (Also for a row with this id that lost its title in the Sheet: never a second row.)
          await this.team.updateTask(id, cols);
        } else {
          await this.db.insert('Tasks', {
            id, ...cols, created: cols.created || stamp, created_by: by, source: 'board',
            done_at: cols.status === 'done' ? stamp : '', reminded: '', overdue_tagged: '',
          });
        }
      }
    } else if (coll === 'milestones') {
      await this.db.replaceRows('Milestones', (r) => r.id === id, op === 'delete' ? [] : [{ id, ...docToMsCols(after) }]);
    } else {
      let rows = [];
      if (op !== 'delete') {
        const json = JSON.stringify(after);
        if (json.length > MAX_DOC) throw httpError(413, 'too big');
        for (let i = 0; i * PART < json.length || i === 0; i++) rows.push({ path, part: i, json: json.slice(i * PART, (i + 1) * PART), updated: stamp });
      }
      await this.db.replaceRows('Board', (r) => r.path === path, rows);
    }
    return { before, after: op === 'delete' ? null : await this.get(path) };
  }
}

/** Like the original board's runtime: nested plain objects merge (one canvas block at a time); arrays and values replace. */
export function deepMerge(base, patch) {
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    const cur = out[k];
    out[k] = isPlain(v) && isPlain(cur) ? deepMerge(cur, v) : v;
  }
  return out;
}
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * An owner cell -> team nicknames joined by ", ". Names are split on , & / and "and"; each one
 * matching a nickname or alias (case, spaces, a leading @ and พี่/คุณ/P'/K./Khun ignored) becomes
 * the nickname; others are kept as typed (the board lists them under "Not on the team list").
 */
export function canonOwner(owner, members) {
  const names = String(owner || '').split(/\s*[,،&\/]\s*|\s+and\s+/i).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const n of names) {
    const k = normName(n);
    const m = k && members.find((x) => normName(x.nickname) === k || (x.aliases || []).some((a) => normName(a) === k));
    const nick = m ? m.nickname : n;
    if (!out.includes(nick)) out.push(nick);
  }
  return out.join(', ');
}

/** What the board may know about a member. */
export function memberDoc(m) {
  return {
    nickname: m.nickname, aliases: (m.aliases || []).map((a) => String(a).trim()).filter(Boolean).slice(0, 20),
    label: String(m.role || ''), roleId: m.roleId, roleName: m.roleName, roleColor: m.roleColor,
    admin: !!m.admin, manage: !!m.manage, linked: !!m.line_user_id,
    lineName: String(m.line_name || ''), picture: /^https:\/\//.test(m.line_picture || '') ? m.line_picture : '',
  };
}

export function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || createHash('sha1').update(String(s)).digest('hex').slice(0, 8); }
export function httpError(status, message) { return Object.assign(new Error(message), { status }); }

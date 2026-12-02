// Who may see and change what, like Discord roles.
//
// The roles live in one board document, settings/roles (Board tab):
//   { roles: [ { id, name, color, locked?, manage?, pages: { <page>: 'none'|'view'|'edit' } } ], updated, by }
// Two roles are always there:
//   partner  every page, may manage the team and the roles. Locked: can't be changed.
//   tutor    the default for new people: tasks, classes, timeline; no money, notes,
//            decisions or feedback. Its pages, name and colour can be changed; it can't be deleted.
// Partners add more roles on the board's Team page. A member's role is the Members tab
// column "access" (a role id); anything else (empty, a deleted role) means tutor.

export const PAGES = ['dashboard', 'brands', 'tasks', 'classes', 'finance', 'timeline', 'decisions', 'meetings', 'notes', 'feedback', 'team'];
export const LEVELS = { none: 0, view: 1, edit: 2 };
/** Each page's name as the board shows it ("not everyone here can see Decisions"). */
export const PAGE_NAMES = {
  dashboard: 'Dashboard', brands: 'Brands', tasks: 'Tasks', classes: 'Classes', finance: 'Finance', timeline: 'Timeline',
  decisions: 'Decisions', meetings: 'Meetings', notes: 'Notes', feedback: 'Feedback', team: 'Team',
};
export const ROLES_PATH = 'settings/roles';

const allPages = (level) => Object.fromEntries(PAGES.map((p) => [p, level]));

export const PARTNER = Object.freeze({
  id: 'partner', name: 'Partner', color: '#0B5C03', locked: true, manage: true, pages: Object.freeze(allPages('edit')),
});
export const TUTOR = Object.freeze({
  id: 'tutor', name: 'Tutor', color: '#3E7CB1', manage: false,
  pages: Object.freeze({
    dashboard: 'view', brands: 'view', tasks: 'edit', classes: 'edit', timeline: 'edit', meetings: 'view', team: 'view',
    finance: 'none', decisions: 'none', notes: 'none', feedback: 'none',
  }),
});
export const BUILT_IN = [PARTNER, TUTOR];

const COLOR = /^#[0-9A-Fa-f]{6}$/;
const ID = /^[a-z0-9-]{1,30}$/;
const MAX_ROLES = 30;

const copy = (r) => ({ ...r, pages: { ...r.pages } });
const cleanName = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();

/** "Head Tutor!" -> "head-tutor" (a-z, 0-9 and -, at most 30). */
export function slugRole(s) {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/g, '');
}

/** Every known page with a valid level; unknown keys dropped, missing ones 'none'. */
function cleanPages(pages) {
  const src = pages && typeof pages === 'object' ? pages : {};
  return Object.fromEntries(PAGES.map((p) => [p, Object.hasOwn(LEVELS, src[p]) ? src[p] : 'none']));
}

/**
 * The roles document (or null) -> the list to use: partner first (always the built-in one),
 * tutor second (its saved name, colour and pages), then the custom roles. Lenient: bad
 * entries are skipped or fixed, so a hand-edited Sheet never locks anyone out.
 */
export function normalizeRoles(doc) {
  const list = Array.isArray(doc) ? doc : Array.isArray(doc?.roles) ? doc.roles : [];
  const saved = list.find((r) => r && r.id === 'tutor');
  const tutor = copy(TUTOR);
  if (saved) {
    const name = cleanName(saved.name).slice(0, 30);
    if (name) tutor.name = name;
    if (COLOR.test(saved.color || '')) tutor.color = saved.color;
    if (saved.pages && typeof saved.pages === 'object') tutor.pages = cleanPages(saved.pages);
  }
  const out = [copy(PARTNER), tutor];
  const seen = new Set(['partner', 'tutor']);
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const id = String(r.id || '');
    if (!ID.test(id) || seen.has(id)) continue;
    const name = cleanName(r.name).slice(0, 30) || id;
    seen.add(id);
    out.push({ id, name, color: COLOR.test(r.color || '') ? r.color : '#7A8B75', manage: false, pages: cleanPages(r.pages) });
    if (out.length >= MAX_ROLES) break;
  }
  return out;
}

/**
 * Strict check for "save roles" from the board. Returns the clean list or throws (status 400)
 * with a short message saying what's wrong.
 */
export function validateRoles(list) {
  const bad = (msg) => { throw Object.assign(new Error(msg), { status: 400 }); };
  if (!Array.isArray(list) || !list.length) bad('No roles sent');
  if (list.length > MAX_ROLES) bad(`At most ${MAX_ROLES} roles`);
  const out = [];
  const ids = new Set();
  const names = new Set();
  for (const r of list) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) bad('Bad role');
    const name = cleanName(r.name);
    if (!name || name.length > 30) bad('Each role needs a name (up to 30 characters)');
    const id = r.id ? String(r.id) : slugRole(name);
    if (!ID.test(id)) bad(`"${name}": the role id must be a-z, 0-9 or - (up to 30)`);
    if (ids.has(id)) bad(`Two roles have the id "${id}"`);
    if (names.has(name.toLowerCase())) bad(`Two roles are called "${name}"`);
    ids.add(id); names.add(name.toLowerCase());
    if (!COLOR.test(String(r.color || ''))) bad(`"${name}": the colour must look like #1A2B3C`);
    const pages = r.pages ?? {};
    if (typeof pages !== 'object' || Array.isArray(pages)) bad(`"${name}": bad pages`);
    for (const [k, v] of Object.entries(pages)) {
      if (!PAGES.includes(k)) bad(`Unknown page "${k}"`);
      if (!Object.hasOwn(LEVELS, v)) bad(`"${name}" · ${k}: use none, view or edit`);
    }
    const clean = cleanPages(pages);
    if (id === 'partner') {
      const same = name === PARTNER.name && r.color === PARTNER.color && PAGES.every((p) => clean[p] === 'edit');
      if (!same) bad("The Partner role can't be changed");
      out.push(copy(PARTNER));
      continue;
    }
    out.push({ id, name, color: r.color, manage: false, pages: clean });
  }
  if (!ids.has('partner')) bad("The Partner role can't be removed");
  if (!ids.has('tutor')) bad("The Tutor role can't be deleted (it's the default for new people)");
  // Same order as normalizeRoles: partner, tutor, then the rest as sent.
  return [out.find((r) => r.id === 'partner'), out.find((r) => r.id === 'tutor'), ...out.filter((r) => r.id !== 'partner' && r.id !== 'tutor')];
}

const listOf = (roles) => (Array.isArray(roles) && roles[0]?.id === 'partner' ? roles : normalizeRoles(roles));

/** The role object for a member (Members tab "access"); unknown or empty -> tutor. */
export function roleOf(member, rolesDoc) {
  const roles = listOf(rolesDoc);
  const id = String(member?.access ?? member?.roleId ?? '').trim().toLowerCase();
  return roles.find((r) => r.id === id) || roles.find((r) => r.id === 'tutor');
}

/** Fields the server adds to a member: roleId, roleName, roleColor, pages, manage, admin. */
export function withRole(member, rolesDoc) {
  const r = roleOf(member, rolesDoc);
  const partner = r.id === 'partner';
  return {
    ...member, roleId: r.id, roleName: r.name, roleColor: r.color, pages: { ...r.pages }, manage: partner,
    // admin: the bot's old word (register the group, change anyone's task). Only partners, plus a
    // legacy row with no access yet whose role text is exactly "admin" (a label like "Admin
    // assistant" on a tutor gives nothing).
    admin: partner || (!String(member?.access ?? '').trim() && /^\s*admin\s*$/i.test(String(member?.role || ''))),
  };
}

export const atLeast = (have, want) => (LEVELS[have] ?? 0) >= (LEVELS[want] ?? 1);

/** May this member see (level 'view') or change ('edit') this page? */
export function can(member, page, level = 'view') {
  if (!member) return false;
  const pages = member.pages || roleOf(member, null).pages;
  return atLeast(pages[page], level);
}

/** The page a board document belongs to, or null when it has none (then only partners). */
export function pageOfPath(path) {
  const p = String(path || '');
  if (p === 'settings/budget' || p === 'settings/pay') return 'finance'; // the pay ladder is money
  if (p === ROLES_PATH) return 'team';
  const coll = p.split('/')[0];
  return {
    tasks: 'tasks', milestones: 'timeline', classes: 'classes', finance: 'finance', decisions: 'decisions',
    meetings: 'meetings', notes: 'notes', research: 'feedback', members: 'team',
  }[coll] || null;
}

/** May a reader with these pages ({ page: level }) read decision text? No pages = no. */
export const seesDecisions = (pages) => atLeast((pages || {}).decisions, 'view');

/**
 * A document as one reader may get it. The one rule for decision text: a meeting carries its
 * decisions as a "decisions" field, and a reader who may not view the Decisions page never
 * receives it (board snapshot, write answers, AI knowledge). Everything else is unchanged.
 * Decision words typed into a meeting's notes or summary can't be told apart and stay.
 */
export function forReader(path, doc, pages) {
  if (!doc || typeof doc !== 'object' || String(path || '').split('/')[0] !== 'meetings' || seesDecisions(pages) || !('decisions' in doc)) return doc;
  const { decisions, ...rest } = doc;
  return rest;
}

/** Documents that never go to the browser (who to call and how). */
export const hiddenPath = (path) => String(path || '').split('/')[0] === 'contacts';

export function canView(member, path) {
  if (!member || hiddenPath(path)) return false;
  const page = pageOfPath(path);
  return page ? can(member, page, 'view') : !!member.manage;
}

export function canWrite(member, path) {
  if (!member || hiddenPath(path)) return false;
  if (path === ROLES_PATH) return !!member.manage;
  const page = pageOfPath(path);
  return page ? can(member, page, 'edit') : !!member.manage;
}

/**
 * The pages everyone in a list may see: for each page the lowest level among them.
 * Used for the group chat, where every member reads the answer.
 */
export function leastPages(members) {
  const list = (members || []).filter(Boolean);
  const out = {};
  for (const p of PAGES) {
    let low = 'edit';
    for (const m of list) {
      const have = (m.pages || roleOf(m, null).pages)[p] || 'none';
      if (LEVELS[have] < LEVELS[low]) low = have;
    }
    out[p] = list.length ? low : 'none';
  }
  return out;
}

/** Roles document from the Board tab rows (JSON split in parts) -> role list. */
export async function loadRoles(db) {
  try {
    const rows = (await db.all('Board')).filter((r) => r.path === ROLES_PATH);
    if (!rows.length) return normalizeRoles(null);
    const json = rows.map((r) => [Number(r.part) || 0, r.json || '']).sort((a, b) => a[0] - b[0]).map((x) => x[1]).join('');
    return normalizeRoles(JSON.parse(json));
  } catch { return normalizeRoles(null); }
}

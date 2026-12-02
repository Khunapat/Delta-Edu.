// Who did what, when: the Sheet's Log tab turned into short English lines for the
// "activity" card, the board's "Recent activity" and the AI ("why is Pure blocked?").
//
// A Log row is { time, who, chat, action, detail }. New rows keep their detail as a small
// JSON object (logDetail); older rows hold plain text (a title, "Title -> 2026-11-20",
// "Title: reason") and are still read.
//
// Never shown: what people typed to the AI (ai:* rows), linking and setup rows, push
// bookkeeping. Never logged at all: money, pay, note bodies, phone numbers, emails (logDetail
// masks them before a row is written; they are masked again when a row is read).
// Each line belongs to a board page, so a role only sees activity of pages it may view.

import { formatDay, isDayKey } from './dates.js';
import { atLeast } from './roles.js';
import { scrub } from './knowledge.js';
import { STATUS_LABEL } from './team.js';

const WHERE = { board: 'board', group: 'LINE group', direct: 'LINE 1:1' };
/** Board collections whose creates / edits / deletes are logged (title only): collection -> [word, page]. */
export const LOGGED = {
  meetings: ['meeting', 'meetings'], decisions: ['decision', 'decisions'], classes: ['class', 'classes'], milestones: ['milestone', 'timeline'],
};
const ITEM_PAGE = { meeting: 'meetings', class: 'classes', decision: 'decisions', milestone: 'timeline', note: 'notes' };

const clip = (s, n) => { const v = String(s ?? '').replace(/\s+/g, ' ').trim(); return v.length > n ? v.slice(0, n - 1) + '…' : v; };

/**
 * The detail cell for a new Log row: a small JSON object, short enough for the cell (500).
 * Phone numbers and emails are masked here, so they never reach the Log tab.
 */
export function logDetail(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v == null || v === '') continue;
    out[k] = Array.isArray(v) ? v.map((x) => clip(scrub(x), 60)).slice(0, 6) : clip(scrub(v), k === 'reason' ? 160 : 90);
  }
  let s = JSON.stringify(out);
  if (s.length > 480 && out.reason) { out.reason = clip(out.reason, 60); s = JSON.stringify(out); }
  return s.length > 480 ? JSON.stringify({ title: clip(out.title || '', 80) }) : s;
}

/** A row's detail as an object: JSON rows as written, old rows as { text }. */
function readDetail(detail) {
  const s = String(detail ?? '').trim();
  if (s.startsWith('{')) {
    try { const o = JSON.parse(s); if (o && typeof o === 'object' && !Array.isArray(o)) return o; } catch { /* an old title that starts with { */ }
  }
  return { text: s };
}

const quote = (s) => `"${clip(s, 80)}"`;
const pair = (v) => (Array.isArray(v) && v.length === 2 ? [String(v[0] ?? ''), String(v[1] ?? '')] : null);

/** What happened to one task, from a row's detail. */
function taskText(action, d, row) {
  const year = String(row.time || '').slice(0, 4);
  const day = (k) => (isDayKey(k) ? formatDay(k, `${year}-01-01`) : String(k || ''));
  const title = d.title || d.text || '';
  if (!title) return '';
  const owner = String(d.owner || '');
  const name = quote(title) + (owner && owner !== row.who ? ` (${clip(owner, 40)})` : '');
  switch (action) {
    case 'done': return `marked ${name} done`;
    case 'start': return `started ${name}`;
    case 'unblock': return `unblocked ${name}`;
    case 'blocked': return d.reason ? `marked ${name} blocked: ${d.reason}` : `marked ${name} blocked, no reason given`;
    case 'postpone': return `moved ${name} ${isDayKey(d.from) ? `from ${day(d.from)} ` : ''}to ${day(d.to)}`;
    case 'assign': return `gave ${quote(title)} to ${d.to || 'nobody'}${d.from ? ` (was ${d.from})` : ''}`;
    case 'board_create': return `added the task ${quote(title)}${owner ? ` for ${clip(owner, 40)}` : ''}${isDayKey(d.due) ? `, due ${day(d.due)}` : ''}`;
    case 'board_delete': return `deleted the task ${quote(title)}`;
    case 'board_update': {
      const parts = [];
      const rename = pair(d.rename);
      const status = pair(d.status);
      const due = pair(d.due);
      const owners = pair(d.owners);
      if (rename) parts.push(`renamed ${quote(rename[0])} to ${quote(rename[1])}`);
      if (status) {
        const [from, to] = status.map((x) => STATUS_LABEL[x] || x);
        if (status[1] === 'blocked') parts.push(`moved ${name} to Blocked${d.reason ? `: ${d.reason}` : ', no reason given'}`);
        else if (status[1] === 'done') parts.push(`marked ${name} done`);
        else parts.push(`moved ${name} from ${from} to ${to}`);
      } else if (d.reason) parts.push(`changed what blocks ${name}: ${d.reason}`);
      if (due) {
        parts.push(!due[1] ? `removed the due date of ${quote(title)}` : !due[0] ? `set the due date of ${quote(title)} to ${day(due[1])}`
          : `moved the due date of ${quote(title)} from ${day(due[0])} to ${day(due[1])}`);
      }
      if (owners) parts.push(owners[1] ? `gave ${quote(title)} to ${owners[1]}${owners[0] ? ` (was ${owners[0]})` : ''}` : `took everyone off ${quote(title)}`);
      return parts.length ? parts.join('; ') : `edited ${name}`;
    }
    default: return '';
  }
}

/**
 * One Log row -> { at, who, where, text, page }, or null for rows that are private or noise.
 *   at     ISO time            who    nickname
 *   where  'board' | 'LINE group' | 'LINE 1:1'
 *   text   short English, e.g. 'moved "Marketing plan" to Blocked, no reason given'
 *   page   the board page a role needs to view to see it
 */
export function describe(row) {
  if (!row || !row.time || !row.who || Number.isNaN(Date.parse(row.time))) return null;
  const action = String(row.action || '');
  const where = WHERE[row.chat];
  if (!where || action.startsWith('ai:')) return null; // ai:* rows hold what people typed
  const d = readDetail(row.detail);
  let text = '';
  let page = 'tasks';
  if (['done', 'start', 'unblock', 'blocked', 'postpone', 'assign', 'board_create', 'board_update', 'board_delete'].includes(action)) {
    // Old rows: "Title -> 2026-11-20" (postpone) and "Title: reason" (blocked).
    if (d.text !== undefined && action === 'postpone') {
      const at = d.text.lastIndexOf(' -> ');
      text = taskText(action, at > 0 ? { title: d.text.slice(0, at), to: d.text.slice(at + 4) } : { title: d.text }, row);
    } else if (d.text !== undefined && action === 'blocked') {
      const at = d.text.indexOf(': ');
      text = taskText(action, at > 0 ? { title: d.text.slice(0, at), reason: d.text.slice(at + 2) } : { title: d.text }, row);
    } else text = taskText(action, d, row);
  } else if (action === 'create_tasks') {
    const titles = Array.isArray(d.titles) ? d.titles : String(d.text || '').split(' | ').filter(Boolean);
    if (titles.length) text = `added ${titles.length === 1 ? 'the task' : `${titles.length} tasks:`} ${titles.slice(0, 5).map(quote).join(', ')}`;
  } else if (action === 'meeting_saved') {
    const title = d.title || d.text;
    if (title) { text = `saved the meeting notes ${quote(title)}`; page = 'meetings'; }
  } else if (action === 'item_saved') {
    page = ITEM_PAGE[d.kind];
    if (page && d.title) text = `added the ${d.kind} ${quote(d.title)}${d.when ? ` (${clip(d.when, 60)})` : ''}`;
    else if (page && d.kind === 'note') text = 'added a note'; // a note without a title: its words are not logged
  } else if (action === 'board_item') {
    const kind = LOGGED[d.coll];
    const verb = { create: 'added', update: 'edited', delete: 'deleted' }[d.op];
    if (kind && verb && d.title) { text = `${verb} the ${kind[0]} ${quote(d.title)}`; page = kind[1]; }
  } else if (action.startsWith('team:')) {
    page = 'team';
    const s = String(d.text || '').trim();
    if (action === 'team:setAccess') {
      const at = s.lastIndexOf(' ');
      text = at > 0 ? `changed ${s.slice(0, at)}'s role to ${s.slice(at + 1)}` : '';
    } else if (action === 'team:addMember') text = s ? `added ${s.replace(/\s+\S+$/, '') || s} to the team list` : '';
    else if (action === 'team:removeMember') text = s ? `removed ${s} from the team list` : '';
    else if (action === 'team:saveRoles') text = 'changed the roles';
  }
  if (!text || !page) return null;
  return { at: new Date(row.time).toISOString(), who: clip(row.who, 40), where, text: scrub(text), page };
}

/**
 * What a Log row is about, for matching a question to it: the titles in it and the people in it
 * (who did it, the owner, who it was given to / taken from). Never its days or a blocker's
 * reason: "SAT plan" must not match a task moved to "Sat 21 Nov".
 */
export function subjects(row) {
  const d = readDetail(row?.detail);
  const action = String(row?.action || '');
  const team = action.startsWith('team:');
  // Old plain-text rows: "Title -> 2026-11-20" (postpone), "Title: reason" (blocked), "A | B" (create_tasks).
  const old = d.text === undefined || team ? []
    : action === 'postpone' ? [d.text.replace(/ -> [^>]*$/, '')]
      : action === 'blocked' ? [d.text.replace(/: .*$/s, '')]
        : action === 'create_tasks' ? d.text.split(' | ') : [d.text];
  const titles = [d.title, ...old, ...(Array.isArray(d.titles) ? d.titles : []), ...(pair(d.rename) || [])];
  const people = [row?.who, d.owner, ...(action === 'assign' ? [d.to, d.from] : []), ...(pair(d.owners) || []), team ? String(d.text || '').split(' ')[0] : ''];
  const clean = (list) => list.map((x) => String(x ?? '').trim()).filter(Boolean);
  return { titles: clean(titles), people: clean(people) };
}

/**
 * The rows a reader may see, oldest first (the order of the Log tab), at most `max` (the newest).
 * `pages` = { page: 'none'|'view'|'edit' } of the reader's role (in the group: of the least privileged member).
 * `keep(item, row)`: an extra filter on top of the role filter (never instead of it).
 */
export function visibleActivity(rows, pages, { max = 40, keep = null } = {}) {
  const out = [];
  for (const r of rows || []) {
    const item = describe(r);
    if (item && atLeast(pages?.[item.page], 'view') && (!keep || keep(item, r))) out.push(item);
  }
  return out.slice(-Math.max(1, max));
}

/** What changed between two versions of a board task, as a Log detail (null = nothing worth a line). */
export function taskChange(before, after) {
  const b = before || {}; const a = after || {};
  const owner = (t) => (/^unassigned$/i.test(String(t.owner || '')) ? '' : String(t.owner || ''));
  const d = { title: a.title, owner: owner(a) };
  if (b.title && a.title && b.title !== a.title) d.rename = [b.title, a.title];
  if ((b.status || 'todo') !== (a.status || 'todo')) d.status = [b.status || 'todo', a.status || 'todo'];
  if (a.status === 'blocked' && (d.status || (b.blocker || '') !== (a.blocker || ''))) d.reason = a.blocker || '';
  if ((b.due || '') !== (a.due || '')) d.due = [b.due || '', a.due || ''];
  if (owner(b) !== owner(a)) d.owners = [owner(b), owner(a)];
  return d;
}

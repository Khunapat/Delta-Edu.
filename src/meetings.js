// Planned meetings: board documents meetings/<id> with status "planned"
//   { title, date, end (last day, optional), time, end_time, attendees: "Jai, Kiak", status: "planned", ... }
// A meeting document without a status is a held meeting with its notes (the Meetings page's history).
// Attendees: "" means nobody is picked yet. That is not "the whole team": such a meeting is in
// nobody's personal list or 08:00 DM, and still shows in the team-wide lists ("meetings", the
// Monday post, the board). The whole team is written out by name (the "Whole team" button).
// Nothing here calls the AI or LINE: the bot, the scheduler and the knowledge text use these helpers.

import { isDayKey, isTime } from './dates.js';
import { normName, splitList } from './team.js';

const lastDay = (m) => (isDayKey(m.end) && m.end > m.date ? m.end : m.date);

/**
 * Planned meetings that touch from..to (inclusive; a meeting of several days counts on each),
 * soonest first. `member` ({ nickname, aliases }) keeps only the meetings that person is in.
 */
export function plannedMeetings(docs, from, to, { member = null } = {}) {
  return Object.entries(docs || {})
    .filter(([p, d]) => p.startsWith('meetings/') && d && d.status === 'planned' && isDayKey(d.date))
    .map(([p, d]) => ({
      id: p.split('/')[1], title: String(d.title || 'Meeting'), date: d.date, end: lastDay(d) > d.date ? lastDay(d) : '',
      time: isTime(d.time) ? d.time : '', end_time: isTime(d.end_time) ? d.end_time : '', attendees: String(d.attendees || ''),
    }))
    .filter((m) => m.date <= to && (m.end || m.date) >= from)
    .filter((m) => !member || isFor(m, member))
    .sort((a, b) => `${a.date} ${a.time || '99:99'}`.localeCompare(`${b.date} ${b.time || '99:99'}`) || a.title.localeCompare(b.title));
}

/**
 * The id of the task made from a meeting's action line: "ma" + 10 letters and digits, worked out
 * from the meeting id and the line (case and spacing don't count). The board page has the same
 * function (board/index.html actionTaskId) and the tests pin both to the same values, so the
 * board's "Make task" and a task card confirmed in LINE give one task per line, not two.
 * n > 0: a second task for a line whose first id is taken (two lines with the same words).
 */
export function actionTaskId(meetingId, line, n = 0) {
  const s = `${String(meetingId)}|${sameLine(line)}${n ? `|${n}` : ''}`;
  let h1 = 0xdeadbeef; let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `ma${((h2 >>> 0).toString(36).padStart(7, '0') + (h1 >>> 0).toString(36).padStart(7, '0')).slice(-10)}`;
}
/** An action line as compared: trimmed, lower case, single spaces. */
export const sameLine = (line) => String(line ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Is this person in the meeting? Nobody listed = nobody picked yet: it matches no one personally. */
export function isFor(meeting, member) {
  const names = splitList(meeting.attendees).map(normName);
  if (!names.length) return false;
  const mine = [member.nickname, ...(member.aliases || [])].map(normName);
  return names.some((n) => mine.includes(n));
}

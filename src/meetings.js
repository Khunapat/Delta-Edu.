// Planned meetings: board documents meetings/<id> with status "planned"
//   { title, date, end (last day, optional), time, end_time, attendees: "Jai, Kiak", status: "planned", ... }
// A meeting document without a status is a held meeting with its notes (the Meetings page's history).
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

/** Is this person in the meeting? Nobody listed = a meeting for everyone. */
export function isFor(meeting, member) {
  const names = splitList(meeting.attendees).map(normName);
  if (!names.length) return true;
  const mine = [member.nickname, ...(member.aliases || [])].map(normName);
  return names.some((n) => mine.includes(n));
}

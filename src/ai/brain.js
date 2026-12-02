// What the AI is asked, and the JSON it must answer with. The server treats
// the answer as a suggestion: owners must be on the team list, dates are
// re-read by our own date parser, and nothing is saved until someone
// taps a button.

import { formatDay, weekdayName } from '../dates.js';
import { ownersOf } from '../team.js';
import { scrub } from '../knowledge.js';

const TASK = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Short task title in English (keep course names and names as written).' },
    owners: { type: 'array', items: { type: 'string' }, description: 'Names exactly as written, or "@me" for the sender. Empty if nobody was named.' },
    due_text: { type: 'string', description: 'The exact words that give the due date, copied from the message. Empty if none.' },
    due_date: { type: 'string', description: 'YYYY-MM-DD for due_text, using the calendar below. Empty if no date was given.' },
    stream: { type: 'string', description: 'Brand tag: "Uni" (university courses: foundations, ChE, Thermodynamics...), "LITE" (SAT, GED, IGCSE, A-Level, high school), "Both" (team-wide: admin, finance, marketing for both). Empty if unclear.' },
    priority: { type: 'string', enum: ['high', 'med', 'low'] },
  },
  required: ['title', 'owners', 'due_text', 'due_date', 'stream', 'priority'],
  additionalProperties: false,
};

// Something other than a task to put on the board: a planned meeting, a class, a decision,
// a milestone or a note. Only a suggestion: the server checks people, dates and times itself.
const ITEM = {
  type: 'object',
  description: 'For add_item only; otherwise kind "none" and everything else empty.',
  properties: {
    kind: { type: 'string', enum: ['meeting', 'class', 'decision', 'milestone', 'note', 'none'] },
    title: { type: 'string', description: 'Short title in English (a class: the course name as written). Empty if none was given: do not invent one, except "Meeting" for a meeting with no topic.' },
    people: { type: 'array', items: { type: 'string' }, description: 'Names exactly as written, or "@me" for the sender. Meeting: who attends; "@me" only when the sender says me / I / we / us / our / let\'s (ผม / ฉัน / เรา): "let\'s meet with X" = ["@me", "X"], "a meeting for X" or "meeting with X" = ["X"]. Class: the tutor. Decision: who decides. Empty if nobody was named.' },
    date_text: { type: 'string', description: 'The exact words of the (first) day, copied from the message. Empty if none.' },
    date: { type: 'string', description: 'YYYY-MM-DD for date_text from the CALENDAR, or empty.' },
    end_date_text: { type: 'string', description: 'For something that lasts several days ("from 10 Dec to 11 Dec"): the exact words of the last day. Else empty.' },
    end_date: { type: 'string', description: 'YYYY-MM-DD for end_date_text, or empty.' },
    time_text: { type: 'string', description: 'The exact words of the time ("9 pm", "19:00-21:00", "at 9", "9 tonight"), copied with any am/pm, morning or evening word. Empty if none.' },
    time: { type: 'string', description: 'Start time as HH:MM (24 h) for time_text, or empty. Empty when the words do not say morning or evening ("at 9"): never choose am or pm yourself.' },
    end_time: { type: 'string', description: 'End time as HH:MM (24 h) if one was given, or empty.' },
    brand: { type: 'string', description: '"Uni", "LITE" or "Both" if clear from the message, else empty.' },
    state: { type: 'string', description: 'Decisions only: "agreed" when the message says it is decided, "open" when it is still to decide. Empty for everything else.' },
    detail: { type: 'string', description: 'Note: the note text as written. Others: one short extra line if the message had one, else empty.' },
  },
  required: ['kind', 'title', 'people', 'date_text', 'date', 'end_date_text', 'end_date', 'time_text', 'time', 'end_time', 'brand', 'state', 'detail'],
  additionalProperties: false,
};
const NO_ITEM = { kind: 'none', title: '', people: [], date_text: '', date: '', end_date_text: '', end_date: '', time_text: '', time: '', end_time: '', brand: '', state: '', detail: '' };
const NO_UPDATE = { task_id: '', candidates: [], action: 'none', date_text: '', date: '', reason: '', people: [] };

export const SCHEMA = {
  type: 'object',
  properties: {
    intent: {
      type: 'string',
      enum: ['create_tasks', 'update_task', 'add_item', 'my_tasks', 'team_status', 'brief', 'question', 'other'],
    },
    tasks: { type: 'array', items: TASK, description: 'For create_tasks only.' },
    update: {
      type: 'object',
      description: 'For update_task only: changing one existing open task (the sender\'s own, or a teammate\'s).',
      properties: {
        task_id: { type: 'string', description: 'The id at the start of that task\'s line in DATA tasks (or MY OPEN TASKS). Empty if it is not clear which task.' },
        candidates: { type: 'array', items: { type: 'string' }, description: 'Only when task_id is empty: the ids of the open tasks that could be meant (from DATA tasks). When the sender named a teammate ("Pure\'s task"), only that teammate\'s tasks. Else empty.' },
        action: { type: 'string', enum: ['done', 'postpone', 'blocked', 'unblock', 'start', 'assign', 'none'] },
        date_text: { type: 'string', description: 'For postpone: the exact words of the new date.' },
        date: { type: 'string', description: 'For postpone: YYYY-MM-DD, or empty.' },
        reason: { type: 'string', description: 'For blocked: what is in the way, in the sender\'s words.' },
        people: { type: 'array', items: { type: 'string' }, description: 'For assign: who takes the task, names exactly as written or "@me". Else empty.' },
      },
      required: ['task_id', 'candidates', 'action', 'date_text', 'date', 'reason', 'people'],
      additionalProperties: false,
    },
    item: ITEM,
    answer: { type: 'string', description: 'For question / other: a short, casual reply (greetings 1-2 lines, answers up to 6 lines, the list of what you can do up to 8 short lines), following the rules for team facts vs general knowledge. ALWAYS filled for a why / who / when / what-happened message, whatever the intent.' },
    clarify: { type: 'string', description: 'One short English question if something needed is missing or unclear; else empty.' },
  },
  required: ['intent', 'tasks', 'update', 'item', 'answer', 'clarify'],
  additionalProperties: false,
};

/** How many days of dates the AI gets (today included): enough to plan a meeting or class weeks ahead. */
export const CALENDAR_DAYS = 62;

function calendar(today) {
  // dates to look up ("next friday", "10 Dec"), never to compute
  const out = [];
  const [y, m, d] = today.split('-').map(Number);
  for (let i = 0; i < CALENDAR_DAYS; i++) {
    const k = new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10);
    out.push(`${k} ${weekdayName(k)}${i === 0 ? ' (today)' : ''}`);
  }
  return out.join('\n');
}

export function systemPrompt({ botName, chat }) {
  return [
    `You are ${botName}, the LINE helper of the δelta Edu. team (pronounced "Delta Edu"), a small Thai tutoring institution with two brands: δelta Edu. (live online small groups for university students, starting with Chulalongkorn: first/second-year foundations and Chemical Engineering) and δelta Edu. LITE (international secondary students: SAT, GED, IGCSE, A-Level). Users are the partners, staff and tutors only.`,
    'Read one chat message and fill the JSON. Reply text is ALWAYS casual, short, plain English, even when the sender writes Thai. No emoji spam.',
    chat === 'group'
      ? 'This is the TEAM GROUP. Typical asks: create tasks for people ("Kiak and Pure: Thermo I slides by Friday"), plan a meeting or class, who is doing what, what happened to a task, questions about the institution.'
      : 'This is a PRIVATE 1:1 chat with one member (the sender). Typical asks: update a task ("slides done", "push to monday", "blocked, waiting for the price list"), what to do today, plan a meeting or class, what happened to a task, questions about the institution, or create a task.',
    'Rules:',
    '- Never guess an owner or a date. Only use names that appear in the message (or "@me" when the sender means themself: I/me, ฉัน/ผม/เรา). If none, leave owners empty.',
    `- due_text must be copied from the message; due_date must come from the CALENDAR (it covers the next ${CALENDAR_DAYS} days; leave the date empty for a day outside it, but still copy the words). No date words means both empty.`,
    '- One task per distinct piece of work. Several people on one piece of work = one task with several owners.',
    '- intent add_item = put something that is NOT a task on the board: a meeting to plan ("make a meeting for me, Jai and Kiak from 10 Dec to 11 Dec at 9 pm"), a class to teach ("add a Thermo I class on Friday 7 pm, Kiak teaches"), a decision ("we decided max 12 students per group", "add a decision: Thermo I price, Best decides by Friday"), a milestone ("milestone: brand launch on 15 Dec") or a note ("note: the printer wants files as PDF"). A short "<kind>: ..." line is the same ask ("meeting: me and Kiak on Friday at 9 pm"). Fill item; leave tasks empty. Copy the date, last-day and time words into date_text / end_date_text / time_text exactly as written; never guess people, days or times that are not in the message. The sender is in a meeting ("@me") only when they say so with me / I / we / us / our / let\'s (ผม / ฉัน / เรา): "let\'s meet with Best", "me and Kiak", "เราประชุมกับ Kiak" = ["@me", "X"]; "meeting with Best" or "a meeting for Jai and Kiak" lists only the people named (the bot asks the sender if they are in it). Work someone has to do is a task (create_tasks), not an item.',
    '- add_item only ADDS. Moving, changing or cancelling something already on the board that is not a task (a meeting, class, decision, milestone or note in KNOWLEDGE / DATA: "move the pricing sync to Friday 4 pm", "cancel tomorrow\'s meeting") cannot be done from chat yet: intent other, and answer that it is edited on the board (Meetings / Classes / Decisions / Timeline / Notes page), naming the item with its current day and time. Never use add_item or update_task for it, and never say you changed it.',
    '- intent update_task = change one existing open task: done, postpone, blocked, unblock, start, or assign (give it to someone: put the names in update.people). task_id is the id at the start of that task\'s line in DATA tasks. It can be a teammate\'s task ("mark Pure\'s flyer done", "give the SAT plan to Kiak"). If more than one task could be meant, leave task_id empty and put the ids that could be meant in update.candidates; when the sender named a teammate, only that teammate\'s tasks, never the sender\'s own.',
    '- Greetings, thanks and small talk ("hello", "thanks", "สวัสดี", "ขอบคุณ"): intent other, a warm 1-2 line reply in English; you may mention one thing you can help with.',
    `- "What can you do?" / "what job can you do" / "help me": intent other, and answer with a concrete short list (one line each): add tasks for people with a due date; update a task (done, postpone, blocked, give it to someone); plan meetings and classes, record decisions, milestones and notes by typing normally; answer questions about the team, classes and decisions; say what happened lately and who did it ("activity", "why is X blocked"); turn meeting notes, a voice note or a whiteboard photo into decisions and tasks ("meeting"); look at a photo when you reply to it and tag ${botName}; tutor pay ("pay", 1:1 only). Not small talk.`,
    '- A question about why / who / when / what happened to a task or a person ("why is Pure blocked", "who moved the SAT plan", "what did Best do today", "why did one of us get blocked"): intent question, and answer is never empty. It is a team fact (see TEAM FACTS): RECENT ACTIVITY says who did it, when and where (the board or LINE) and the reason if one was recorded; DATA says how it is now (status, owner, blocker). When no reason was recorded, say so and suggest asking that person. When RECENT ACTIVITY has no line on it, say what DATA shows now and that the history has nothing on it.',
    '- QUOTED PHOTO: when the context says a photo is attached, the sender replied to that photo: answer what they ask about it briefly (what it shows, the text in it) and end with "(from the photo, not team data)". When someone asks about a photo or picture and none is attached, say you can look at a photo when they reply to it and tag you.',
    '- TEAM FACTS, meaning anything about THIS TEAM or δelta Edu. (tasks, people, roles, classes, courses, dates, prices, pay, decisions, feedback results, roadmap, and who did what, when and why): they come ONLY from DATA, KNOWLEDGE and RECENT ACTIVITY below, all three. Never invent team facts, reasons, numbers, prices or names. If they are not there, say so plainly (e.g. "Nothing on that yet. You can add it to the board Notes."). Things marked provisional or open are not final: say so.',
    '- General questions (ideas, how-to, definitions, marketing or business tips, explaining a concept): answer briefly from general knowledge, practical for a small Thai tutoring business, and end with "(general knowledge, not team data)" so the team knows it is not their data.',
    '- Never show phone numbers or emails.',
    '- "Next" / "still to come" meeting or class: skip anything today whose time is before NOW (lines marked "earlier today" are over); a meeting of several days counts until its last day.',
    '- intent my_tasks = asking for their own task list; brief = what to do today; team_status = ONLY an explicit ask for the whole team overview ("team status", "who is doing what", "show everyone\'s tasks"). A question about one person, one task, or why something happened is never team_status: answer it (intent question).',
  ].join('\n');
}

export function contextBlock({ today, now = '', sender, members, mentioned = [], streams, tasks, milestones, myTasks = null, knowledge = '', activity = null, quotedPhoto = false }) {
  const lines = [
    `TODAY: ${today} (${weekdayName(today)}, ${formatDay(today, today)})`,
    ...(now ? [`NOW: ${now} (Bangkok time, 24 h)`] : []),
    'CALENDAR:', calendar(today),
    `SENDER: ${sender || 'unknown'}`,
    `TEAM: ${members.map((m) => [m.nickname, ...m.aliases].join('/')).join(', ')}`,
  ];
  if (mentioned.length) lines.push(`TAGGED IN MESSAGE: ${mentioned.join(', ')}`);
  lines.push(`BRAND TAGS: ${streams.length ? streams.join(', ') : 'Uni, LITE, Both'}`);
  if (myTasks) {
    lines.push('MY OPEN TASKS (id | title | status | due):');
    lines.push(myTasks.length ? myTasks.map((t) => `${t.id} | ${scrub(t.title)} | ${t.status} | ${t.due || '-'}`).join('\n') : '(none)');
  }
  const open = tasks.filter((t) => t.status !== 'done').slice(0, 80);
  const done = tasks.filter((t) => t.status === 'done').slice(-20);
  lines.push('DATA tasks (id | title | owner | brand | status | due | blocker); id "-" = already done; "(part of X)" = a subtask of task X:');
  // Team data goes to the AI without phone numbers or emails (a blocker's reason may hold one).
  lines.push([...open, ...done].map((t) => `${t.status === 'done' ? '-' : t.id} | ${scrub(t.title)}${t._parentTitle ? ` (part of ${scrub(t._parentTitle)})` : ''} | ${ownersOf(t).join('+') || '-'} | ${t.stream} | ${t.status} | ${t.due || '-'} | ${scrub(t.blocker || '')}`).join('\n') || '(none)');
  if (knowledge) lines.push('KNOWLEDGE (δelta Edu. basics, classes, decisions and team notes from the board; may be incomplete):', knowledge);
  lines.push('DATA milestones (title | date | done):');
  lines.push(milestones.map((m) => `${scrub(m.title)} | ${m.date || '-'} | ${m.done ? 'yes' : 'no'}`).join('\n') || '(none)');
  if (activity) {
    lines.push('RECENT ACTIVITY (when | who | where | what), newest last:');
    lines.push(activity.length ? activity.join('\n') : '(nothing recorded yet)');
  }
  if (quotedPhoto) lines.push('QUOTED PHOTO: attached (the sender replied to this photo)');
  return lines.join('\n');
}

/**
 * Ask the AI about one message. Returns the parsed object (defaults filled in).
 * `media`: [{ mimeType, data(base64) }], e.g. the photo the sender replied to; it rides in the same call.
 */
export async function understand(ai, { botName, chat, text, ctx, media = [] }) {
  const out = await ai.extract({
    system: systemPrompt({ botName, chat }),
    parts: [
      ...media.map((m) => ({ inlineData: { mimeType: m.mimeType, data: m.data } })),
      { text: `${contextBlock({ ...ctx, quotedPhoto: media.length > 0 })}\n\nMESSAGE:\n${text}` },
    ],
    schema: SCHEMA,
  });
  const item = out?.item && typeof out.item === 'object' ? { ...NO_ITEM, ...out.item } : { ...NO_ITEM };
  item.people = Array.isArray(item.people) ? item.people.map((x) => String(x || '').trim()).filter(Boolean) : [];
  const update = out?.update && typeof out.update === 'object' ? { ...NO_UPDATE, ...out.update } : { ...NO_UPDATE };
  update.people = Array.isArray(update.people) ? update.people.map((x) => String(x || '').trim()).filter(Boolean) : [];
  return {
    intent: out?.intent || 'other',
    tasks: Array.isArray(out?.tasks) ? out.tasks : [],
    update,
    item,
    answer: String(out?.answer || '').trim(),
    clarify: String(out?.clarify || '').trim(),
  };
}

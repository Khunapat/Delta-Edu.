// Every card the bot sends, built by the real code (src/flex.js) with sample data.
// Used by scripts/preview-cards.mjs (look) and scripts/validate-cards.mjs (LINE's validator).
import * as F from '../../src/flex.js';
import { payout, ladderBands, thb } from '../../src/classes.js';

export const TODAY = '2026-11-16';
const today = TODAY;
export const tasks = [
  { id: 'a1', title: 'Thermo I lesson 1 slides', owner: 'Kiak, Best', stream: 'Uni', status: 'doing', priority: 'high', due: '2026-11-20' },
  { id: 'a2', title: 'Register the business', owner: 'Jai', stream: 'Both', status: 'blocked', priority: 'med', due: '2026-11-18', blocker: 'Needs a partner decision' },
  { id: 'a3', title: 'SAT 6 Days 7 Tests flyer', owner: 'Pure', stream: 'LITE', status: 'todo', priority: 'med', due: '2026-11-14' },
  { id: 'a4', title: 'Rename AlDenté social accounts', owner: 'Pure', stream: 'LITE', status: 'done', priority: 'low', due: '2026-11-13' },
  { id: 'a5', title: 'IGCSE Physics worksheet 1', owner: 'Kiak', stream: 'LITE', status: 'todo', priority: 'med', due: '2026-11-16' },
];
const members = [{ nickname: 'Best' }, { nickname: 'Jai' }, { nickname: 'Kiak' }, { nickname: 'Pure' }];
const draft = { id: 'd1', by: 'Jai', tasks: [{ title: 'Thermo I lesson 1 slides', owners: ['Kiak', 'Best'], due: '2026-11-20', stream: 'Uni', priority: 'med' }] };

/** [{ id, title, chat: 'direct'|'group', you?: string, messages: [...] }] in chat order. */
export function samples() {
  const open = tasks.filter((x) => x.status !== 'done');
  return [
    { id: 'linked', title: 'Linking (1:1)', chat: 'direct', you: 'I am Jai', messages: [
      F.infoMessage({ banner: 'welcome', title: 'Linked ✓', sub: 'Hi Jai 👋', lines: ['Your tasks and classes will be sent to this chat (at most once a day).'], buttons: [F.say('My tasks', 'my tasks'), F.say('Today', 'today')] }),
      F.helpMessage('direct', 'Delta'),
    ] },
    { id: 'morning', title: 'Morning reminder 08:00 (1:1, push)', chat: 'direct', messages: F.digestMessages({
      greeting: 'Good morning Kiak ☀️', today,
      classes: [{ date: today, time: '19:00', course: 'Thermodynamics I', brand: 'Uni', students: 6, hours: 2 }],
      sections: [{ label: '📌 Due today', tasks: [tasks[4]] }, { label: '⏰ Due soon', tasks: [tasks[0]] }, { label: '🔴 Overdue', tasks: [tasks[2]], color: '#C8462F' }],
      actionable: [{ ...tasks[2], _note: '2 days late' }, { ...tasks[0], _note: 'in 4 days' }],
    }) },
    { id: 'mine', title: 'My tasks (1:1)', chat: 'direct', you: 'my tasks', messages: F.taskListMessage(open.slice(0, 3), today) },
    { id: 'subtasks', title: 'Parent task and a subtask (1:1)', chat: 'direct', you: 'my tasks', messages: F.taskListMessage([
      { ...tasks[0], _subDone: 1, _subTotal: 3 },
      { ...tasks[4], id: 'a6', title: 'Thermo I lesson 1 worked examples', stream: 'Uni', parent: 'a1', _parentTitle: tasks[0].title },
    ], today) },
    { id: 'done', title: 'Done (1:1)', chat: 'direct', you: 'thermo slides done', messages: [
      F.resultMessage({ kind: 'done', task: { ...tasks[0], status: 'done' }, today, headline: 'Nice work! 🎉', note: 'The group will see it as a ✓', noteColor: '#5F6B5B', buttons: [F.say('My tasks', 'my tasks')] }),
    ] },
    { id: 'postpone', title: 'Postpone (1:1)', chat: 'direct', you: 'push the flyer to monday', messages: [
      F.resultMessage({ kind: 'postpone', task: { ...tasks[2], due: '2026-11-23' }, today, note: 'was Sat 14 Nov', noteColor: '#5F6B5B', buttons: [F.datePicker('Move again', 'a=tp&t=a3'), F.say('My tasks', 'my tasks')] }),
    ] },
    { id: 'blocked', title: 'Blocked (1:1)', chat: 'direct', you: 'blocked, needs a partner decision', messages: [
      F.resultMessage({ kind: 'blocked', task: tasks[1], today, headline: "Saved · I'll ask the group who can help", note: 'Needs a partner decision', buttons: [F.postback('Unblocked', 'a=tu&t=a2')] }),
    ] },
    { id: 'settings', title: 'Settings (1:1)', chat: 'direct', you: 'settings', messages: [F.usageMessage({
      ai: { label: 'Gemini 3.8-flash > 3.6-flash > 3.5-flash-lite', total: 23, resetText: 'at 15:00', models: [{ model: 'gemini-3.8-flash', used: 20, limit: 20, exhausted: true }, { model: 'gemini-3.6-flash', used: 3, limit: 20, exhausted: false }, { model: 'gemini-3.5-flash-lite', used: 0, limit: 500, exhausted: false }] },
      push: { used: 48, limit: 300 }, members: 4, linked: 4,
    })] },
    { id: 'meeting', title: 'Meeting notes (voice note / photo / text)', chat: 'group', you: '🎤 voice note 2:41', messages: [
      F.meetingMessage({
        id: 'mt1', title: 'Thermo I launch', date: today, attendees: ['Best', 'Jai', 'Kiak', 'Pure'], summary: 'Planned the first Thermodynamics I cohort and the LITE rename.',
        decisions: ['Start Thermo I in January', 'Max 12 students per group'],
        actions: [{ title: 'Thermo I lesson 1 slides', owners: ['Kiak'], due: '2026-11-20' }, { title: 'Post the class schedule', owners: ['Pure'], due: '2026-11-17' }, { title: 'Draft refund policy', owners: [], due: '' }],
        questions: ['Thermo I price?', 'Which day of the week?'],
      }, today),
    ] },
    { id: 'draft', title: 'New task from the group', chat: 'group', you: '@Delta Kiak and Best: Thermo I lesson 1 slides by Friday', messages: [F.draftMessage(draft, today)] },
    { id: 'created', title: 'Confirmed', chat: 'group', messages: [F.createdMessage([{ ...tasks[0], owner: 'Kiak, Best' }], today, 'Jai')] },
    { id: 'team', title: '@Delta team', chat: 'group', you: '@Delta team', messages: [F.teamMessage({ members, tasks, today })] },
    { id: 'blocked-group', title: 'Blocked line in the group (push)', chat: 'group', messages: [
      F.resultMessage({ kind: 'blocked', task: tasks[1], today, headline: 'Jai is blocked · who can help? 🙋', note: 'Needs a partner decision' }),
    ] },
    { id: 'notices', title: '✓ round-up (with a reply or 18:00)', chat: 'group', messages: [F.noticesMessage('✓ Kiak, Best · Thermo I lesson 1 slides\n✓ Pure · Rename AlDenté social accounts', 'Done today 🎉')] },
    { id: 'monday', title: 'Monday 09:00 plan (group, push)', chat: 'group', messages: [F.weeklyMessage({
      title: "This week's plan 💪", subtitle: 'Mon 16 Nov – Sun 22 Nov', today,
      stats: [{ label: 'Due this week', value: 3, color: '#0B5C03' }, { label: 'Carried over', value: 1, color: '#B7791F' }, { label: 'Blocked', value: 1, color: '#C8462F' }],
      sections: [
        { label: '📅 Due this week (3)', lines: ['Kiak: Thermo I lesson 1 slides (Fri 20 Nov), IGCSE Physics worksheet 1 (Mon 16 Nov)', 'Jai: Register the business (Wed 18 Nov)'] },
        { label: '🏁 Milestone', lines: ['Brand launch · Tue 15 Dec'] },
        { label: '🔴 Carried over (1)', color: '#C8462F', lines: ['SAT 6 Days 7 Tests flyer (Pure)'] },
      ],
    })] },
    { id: 'board', title: '@Delta board', chat: 'group', you: '@Delta board', messages: [F.infoMessage({
      title: 'δelta Edu. board', sub: 'Tasks · Classes · Decisions · Meetings · Timeline', lines: ['Same data as in LINE: changes on the board are announced here by Delta.'],
      buttons: [{ type: 'uri', label: 'Open board', uri: 'https://liff.line.me/2000000000-xxxxxxxx' }],
    })] },
    { id: 'classes', title: '@Delta classes', chat: 'group', you: '@Delta classes', messages: [F.classesMessage([
      { date: today, time: '19:00', course: 'Thermodynamics I', brand: 'Uni', tutor: 'Kiak', students: 6, hours: 2 },
      { date: '2026-11-17', time: '10:00', course: 'SAT Math (Intermediate)', brand: 'LITE', tutor: 'Best', students: 4, hours: 1.5 },
      { date: '2026-11-19', time: '13:00', course: 'IGCSE Physics 0625', brand: 'LITE', tutor: 'Kiak', students: 1, hours: 1 },
    ], today, { boardUri: 'https://liff.line.me/2000000000-xxxxxxxx' })] },
    { id: 'decisions', title: '@Delta decisions', chat: 'group', you: '@Delta decisions', messages: [F.decisionsMessage({
      open: [{ title: 'Thermo I price', area: 'Courses', owner: 'Best', due: '2026-11-25' }, { title: 'Refund rules', area: 'Courses' }],
      agreed: [{ title: 'Max 12 students per group', outcome: 'Partner meeting · 2026-11-14' }],
    }, today, { boardUri: 'https://liff.line.me/2000000000-xxxxxxxx' })] },
    { id: 'pay', title: 'Tutor pay (1:1, made-up ladder)', chat: 'direct', you: 'pay 7 students 10h 200', messages: [F.payMessage({
      students: 7, hours: 10, price: 200, fmt: thb,
      result: payout(ladderBands({ bands: [{ from: 1, to: 2, tutor: 50 }, { from: 3, to: 5, tutor: 55 }, { from: 6, to: null, tutor: 60 }] }), { students: 7, hours: 10, price: 200 }),
    })] },
    { id: 'help-group', title: '@Delta help', chat: 'group', you: '@Delta help', messages: [F.helpMessage('group', 'Delta')] },
    { id: 'activity', title: '@Delta activity (who did what)', chat: 'group', you: '@Delta activity', messages: [F.activityMessage([
      { at: '2026-11-16T10:02:00.000Z', who: 'Best', where: 'board', text: 'moved "SAT 6 Days 7 Tests flyer" (Pure) to Blocked, no reason given' },
      { at: '2026-11-16T08:40:00.000Z', who: 'Jai', where: 'LINE group', text: 'added the meeting "Partner sync" (Thu 10 Dec to Fri 11 Dec · 21:00)' },
      { at: '2026-11-16T03:15:00.000Z', who: 'Kiak', where: 'LINE 1:1', text: 'marked "Thermo I lesson 1 slides" done' },
      { at: '2026-11-15T12:05:00.000Z', who: 'Pure', where: 'board', text: 'moved the due date of "Rename AlDenté social accounts" from Fri 13 Nov to Wed 18 Nov' },
    ], { boardUri: 'https://liff.line.me/2000000000-xxxxxxxx' })] },
    { id: 'item-meeting', title: 'Meeting by typing (to confirm)', chat: 'group', you: '@Delta make a meeting for me, Jai and Kiak from 10 Dec to 11 Dec at 9 pm', messages: [
      F.itemDraftMessage({ id: 'i1', kind: 'meeting', by: 'Best', title: 'Meeting', people: ['Best', 'Jai', 'Kiak'], date: '2026-12-10', end: '2026-12-11', time: '21:00', end_time: '', brand: '', state: '', detail: '' }, today),
    ] },
    { id: 'item-class', title: 'Class by typing (something missing)', chat: 'direct', you: 'add a study skills class on friday', messages: [
      F.itemDraftMessage({ id: 'i2', kind: 'class', by: 'Jai', title: 'Study skills', people: [], date: '2026-11-20', end: '', time: '', end_time: '', brand: '', state: '', detail: '' }, today),
      F.textMsg('Who teaches "Study skills"?', F.quickReply(members.map((m) => F.postback(m.nickname, `a=ips&k=i2&n=${m.nickname}`)))),
    ] },
    { id: 'item-time', title: 'Asking the time once', chat: 'direct', messages: [
      F.textMsg('What time?', F.quickReply([F.timePicker('Pick time', 'a=itm&k=i2', { initial: '19:00' }), F.postback('No time yet', 'a=int&k=i2', 'No time yet')])),
    ] },
    { id: 'item-saved', title: 'Saved (decision, milestone, note look the same)', chat: 'group', messages: [
      F.itemDraftMessage({ id: 'i1', kind: 'meeting', by: 'Best', title: 'Meeting', people: ['Best', 'Jai', 'Kiak'], date: '2026-12-10', end: '2026-12-11', time: '21:00', end_time: '', brand: '', state: '', detail: '' }, today, { saved: true }),
      F.itemDraftMessage({ id: 'i3', kind: 'decision', by: 'Jai', title: 'Thermo I price', people: ['Best'], date: '2026-11-25', end: '', time: '', end_time: '', brand: '', state: 'open', detail: '' }, today),
      F.itemDraftMessage({ id: 'i4', kind: 'milestone', by: 'Jai', title: 'Brand launch', people: [], date: '2026-12-15', end: '', time: '', end_time: '', brand: 'Both', state: '', detail: '' }, today),
      F.itemDraftMessage({ id: 'i5', kind: 'note', by: 'Jai', title: 'Printer', people: [], date: '', end: '', time: '', end_time: '', brand: '', state: '', detail: 'The printer wants files as PDF' }, today),
    ] },
    { id: 'item-meeting-who', title: 'Meeting with nobody picked: asked before saving', chat: 'direct', you: 'plan a pricing meeting on 18 Nov at 7 pm', messages: [
      F.itemDraftMessage({ id: 'i6', kind: 'meeting', by: 'Jai', title: 'Pricing', people: [], date: '2026-11-18', end: '', time: '19:00', end_time: '', brand: '', state: '', detail: '' }, today),
      F.textMsg('Who is in it? Tap the people, or "Whole team".', F.quickReply([...members.map((m) => F.postback(m.nickname, `a=ips&k=i6&n=${m.nickname}`)), F.postback('Whole team', 'a=ipa&k=i6', 'Whole team')])),
    ] },
    { id: 'day-passed', title: 'A day that just passed is asked, never moved to next year', chat: 'direct', you: 'milestone: open house on 10 Nov', messages: [
      F.textMsg('10 Nov has passed. Do you mean 10 Nov 2027?', F.quickReply([F.postback('Yes, 10 Nov 2027', 'a=ids&k=i7&v=2027-11-10', 'Yes, 10 Nov 2027'), F.datePicker('Pick a date', 'a=idt&k=i7', { min: today })])),
    ] },
    { id: 'meeting-no-decisions', title: 'Meeting notes for a role without Decisions', chat: 'direct', you: 'meeting notes: …', messages: [
      F.meetingMessage({
        id: 'mt2', title: 'Tutor sync', date: today, attendees: ['Kiak'], summary: 'Synced on the worksheets.',
        decisions: ['Use the new worksheet', 'Mock test in week 3'], actions: [{ title: 'Print the worksheet', owners: ['Kiak'], due: '2026-11-20' }], questions: [],
      }, today, { showDecisions: false }),
    ] },
    { id: 'history', title: 'A why-question answered from the log (no AI answer)', chat: 'group', you: '@Delta why is Pure blocked?', messages: [F.activityMessage([
      { at: '2026-11-16T03:02:00.000Z', who: 'Pure', where: 'LINE 1:1', text: 'marked "Marketing plan" blocked: waiting for the price list' },
    ], { title: 'What the history says', now: ['"Marketing plan" (Pure): Blocked: waiting for the price list · due Fri 20 Nov'], boardUri: 'https://liff.line.me/2000000000-xxxxxxxx' })] },
    { id: 'meetings', title: '@Delta meetings', chat: 'group', you: '@Delta meetings', messages: [F.meetingsMessage([
      { title: 'Partner sync', date: today, end: '', time: '19:00', end_time: '20:00', attendees: 'Best, Jai, Kiak, Pure' },
      { title: 'Tutor camp', date: '2026-11-21', end: '2026-11-22', time: '', end_time: '', attendees: '' },
    ], today, { boardUri: 'https://liff.line.me/2000000000-xxxxxxxx' })] },
    { id: 'morning-meeting', title: 'Morning reminder with a meeting today', chat: 'direct', messages: F.digestMessages({
      greeting: 'Good morning Jai ☀️', today, sections: [], actionable: [],
      meetings: [{ title: 'Partner sync', date: today, end: '', time: '19:00', attendees: 'Best, Jai, Kiak, Pure' }],
    }) },
    { id: 'confirm-update', title: "Someone else's task: confirm first", chat: 'group', you: "@Delta mark Pure's flyer done", messages: [F.infoMessage({
      title: 'Mark "SAT 6 Days 7 Tests flyer" (Pure) done?', sub: 'Asked by Jai · nothing changes until you tap Yes',
      lines: ['LITE · due Sat 14 Nov'],
      buttons: [F.postback('Yes', 'a=uy&u=u1', 'Yes'), F.postback('Cancel', 'a=un&u=u1', 'Cancel')],
    })] },
    { id: 'assigned', title: 'Task handed over', chat: 'group', you: '@Delta give the flyer to Kiak', messages: [
      F.resultMessage({ kind: 'assign', task: { ...tasks[2], owner: 'Kiak' }, today, headline: 'Now with Kiak', note: 'was Pure', noteColor: '#5F6B5B' }),
    ] },
    { id: 'resting', title: 'AI quota used up', chat: 'group', messages: [F.infoMessage({
      tone: 'warn', title: 'AI is resting 😴', lines: ["The AI is resting (today's free quota is used up). It's back at 15:00 😴\nButtons and commands (my tasks, team, classes, done) still work."],
      buttons: [F.say('My tasks', '@Delta my tasks'), F.say('Team', '@Delta team')],
    })] },
  ];
}

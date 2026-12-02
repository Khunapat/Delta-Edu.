// Phone numbers and emails never go to the AI and never appear in the team group.
// These tests look at the FINAL request the AI provider would send and the FINAL message LINE
// would get (not at the helpers that build them). All contacts here are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat, postbacks } from './helpers.js';
import { GeminiProvider } from '../src/ai/gemini.js';
import { scrub, cut, label, maskForGroup, hasContact } from '../src/privacy.js';
import { scrub as scrubFromKnowledge } from '../src/knowledge.js';
import * as F from '../src/flex.js';

const EMAIL = 'somchai.test@example.com';
const PHONE = '081-234-5678';
const CONTACT = `call ${PHONE} or ${EMAIL}`;
/** Any trace of the two contacts (also the digits alone, and the part before the @). */
const LEAK = /081[\s.-]?234[\s.-]?5678|somchai\.test|@example\.com/i;
const at = (iso) => new Date(iso);

/**
 * The real Gemini provider with only the network call replaced: every request it would send
 * is kept in `sent` as { system, text, parts }. `answers` are the JSON objects it gets back.
 */
function realProvider(w, answers = []) {
  const p = new GeminiProvider({ apiKey: 'k', model: 'gemini-2.5-flash' });
  const sent = [];
  p.ai = {
    models: {
      generateContent: async ({ contents, config }) => {
        sent.push({
          system: config.systemInstruction,
          parts: contents.flatMap((c) => c.parts),
          text: contents.flatMap((c) => c.parts).map((x) => x.text || '').join('\n'),
          all: JSON.stringify({ contents, system: config.systemInstruction }),
        });
        return { text: JSON.stringify(answers.shift() || { intent: 'other', answer: 'ok' }) };
      },
    },
  };
  w.ai.provider = p;
  return sent;
}
const NOTES = { is_meeting: true, title: 'Venue call', date_text: '', attendees: [], summary: 'Talked about the venue.', decisions: [], action_items: [], open_questions: [] };

// ---------------------------------------------------------------- the pattern
test('scrub: emails and phone shapes are masked; ids, dates, times, amounts and postback strings are not', () => {
  assert.equal(scrubFromKnowledge, scrub, 'one scrub, re-exported by knowledge.js');
  const must = ['081-234-5678', '0812345678', '081 234 5678', '+66 81 234 5678', '+66812345678', '66812345678', '02-123-4567', '02 123 4567', '021234567',
    '08 1234 5678', '+66 8 1234 5678', '(081) 234-5678', '081.234.5678', '+1 415 555 2671', '+44 20 7946 0958', 'tel:0812345678', 'โทร0812345678', 'call 081-234-5678.', 'a.b@example.com'];
  for (const s of must) assert.doesNotMatch(scrub(s), /\d{4}|@/, `masked: ${s}`);
  // No list of groupings: any way a Thai number is grouped or separated, landlines and country forms.
  const shapes = ['053-123456', '053-123-456', '053 123 456', '(053) 123456', '074 123456', 'Tel.053-123456',
    '0812-345-678', '0812 345 678', '081 2345 678', '081-2345-678', '08-12345678', '0987 654 321', '081  234  5678', '081 - 234 - 5678', '081-234 -5678', '0 8 1234 5678',
    '081–234–5678', '081—234—5678', '081/234/5678', '(+66) 81 234 5678', '+66 (0) 81 234 5678', '(66) 81 234 5678', '+66(0)2 123 4567', '+66-81-234-5678', '+66 2 123 4567',
    '0-2123-4567', '0 2123 4567', '0-5312-3456', '662-123-4567', '0066 81 234 5678', '081_234_5678', '081‑234‑5678', '0 8 1 2 3 4 5 6 7 8',
    '๐๘๑-๒๓๔-๕๖๗๘', '+65 6123 4567', '+14155552671', '(0812345678)', '12 081-234-5678', '12/081-234-5678'];
  for (const s of shapes) assert.doesNotMatch(scrub(s), /\d{3}/, `masked: ${s} -> ${scrub(s)}`);
  assert.equal(scrub('(0812345678)'), '([phone])', 'a bracket around the number stays whole');
  assert.equal(scrub('081-234-5678,082-345-6789'), '[phone],[phone]');
  assert.equal(scrub('0812345678/0898765432'), '[phone]/[phone]', 'two numbers with a slash between them');
  assert.equal(scrub('081-234-5678 / 089-876-5432 / 053-123456'), '[phone] / [phone] / [phone]');
  assert.equal(scrub('call 081-234-5678 (0900-1700) or 053-123456 ext 12'), 'call [phone] (0900-1700) or [phone] ext 12', 'what follows a number is kept');
  const never = ['2026-11-20', '2026-12-10 to 2026-12-11', '20 Nov 2026 19:00-21:00', '09:00', '0900', '10 Dec 2026 0900', '06-12-2026', '06/12/2026 0900',
    '12000', '120000 THB', '1200000', '12,000,000', '12000000', 'pay 10 students 10h 300', 'a=tu&t=q3x9k2ab', 'a=dsd&d=abc12345&i=0&v=2026-11-20', 'a=its&k=ab12cd34&v=09:00',
    '08123456 | all-digit id | Kiak', '66123456 | id | x', 'https://liff.line.me/2000000000-abcdefgh', '1700000000000', 'created 1731722400000', '10 12 345 6789',
    'IGCSE 0620 31 2024 paper', '2026-11-16 Mon (today)', 'NOW: 09:00 (Bangkok time, 24 h)', '300 THB x 10 h x 12 students', 'room 302 0900-1030'];
  for (const s of never) assert.equal(scrub(s), s, `unchanged: ${s}`);
  // Amounts with a plus sign, time zones, and a day followed by clock times or years are not numbers to hide.
  const whole = ['+12000', 'profit +15000 THB', 'budget +1500000', '50000+12000', '+12000 15000', '+5000', 'Chapters 1+2 12 13 Dec', 'GMT+7 09 00', 'UTC+7 2026-12-05', 'Thermo +1 2026-12-05',
    'Mon 07 1900-2100', 'Mon 08 1900-2100', '2026-12-07 1900-2100', '2026-12-08 1900-2100', 'Dec 07 1900 2100', '05 2026-2027', '06 2026-2027',
    '06/12/2026 09:00', '06/12/2026 12 students', '08/12/2026 1900-2100', '08/12/2569 10', '06-12-26 1900', '08 Dec 2026 19:00', '0900-1030 12 students', '09.00-10.30', '07.30',
    '0.5 12000', '66 2500 3000', '66 12 345 6789', '2026-12-08 0900', '12/08 1900-2100', '2026-11-16T02:00:00.000Z', 'Wed 02 Dec 17:02', '12 / 300', 'due 2026-12-05 | 0 open', 'x+1 415 555 2671'];
  for (const s of whole) assert.equal(scrub(s), s, `unchanged: ${s}`);
  for (const s of ['note: ads budget +15000 for December', 'Revenue is +12000 THB this week; the meeting is Mon 07 1900-2100.']) assert.equal(hasContact(s), false, `no false hint: ${s}`);
  assert.equal(scrub('mail a@b.co or call +66 81 234 5678'), 'mail [email] or call [phone]');
  assert.equal(scrub(scrub(CONTACT)), scrub(CONTACT), 'running it twice changes nothing more');
  assert.equal(hasContact('see you at 9'), false);
  assert.equal(hasContact(CONTACT), true);
});

test('cut: a text is never shortened through the middle of a phone number or email', () => {
  assert.equal(cut('short', 20), 'short');
  assert.equal(cut('Ask the printer 081-234-5678 about it', 20), 'Ask the printer ', 'the number is whole or gone');
  assert.equal(cut(`${'x'.repeat(40)} accounts.${EMAIL} more`, 60), `${'x'.repeat(40)} accounts.`.slice(0, 41));
  assert.equal(cut('no contact here, just a long line of words', 10), 'no contact');
  assert.equal(cut('Ask the shop 0812-345-678 about it', 20), 'Ask the shop ', 'any grouping');
});

test('label: a button label is never empty and never shows part of a contact', () => {
  const title = `${EMAIL}: send the invoice`; // starts with a 24-character email
  assert.equal(cut(title, 20), '', 'cut() alone leaves nothing');
  assert.equal(label(title), '[email]: send the in');
  assert.equal(label('0812-345-678 0812-345-678'), '0812-345-678', 'a whole number (masked later in the group), never half of the next');
  assert.equal(label(''), 'Task');
  assert.equal(label('   '), 'Task');
  assert.equal(label('Print flyers'), 'Print flyers');
  for (const a of [F.postback(title, 'a=x', title), F.say(title, 'my tasks')]) {
    assert.ok(a.label.length >= 1 && a.label.length <= 20, `1-20 characters: "${a.label}"`);
    assert.doesNotMatch(a.label, /somchai|example/);
  }
});

test('maskForGroup: only what people read is masked; the input is not changed; limits hold', () => {
  const card = [
    { type: 'text', text: `Hi, ${CONTACT}`, quickReply: { items: [{ type: 'action', action: { type: 'postback', label: 'Mail a@b.co now pls!', data: 'a=td&t=0812345678', displayText: `Call ${PHONE} done` } }, { type: 'action', action: { type: 'message', label: 'Team', text: '@Delta team 0812345678' } }] } },
    { type: 'flex', altText: `Blocked: ${CONTACT}`, contents: { type: 'bubble', body: { type: 'box', layout: 'vertical', contents: [
      { type: 'text', text: `🚧 ${CONTACT}`, contents: [{ type: 'span', text: EMAIL }] },
      { type: 'image', url: 'https://example.com/brand/0812345678.png' },
      { type: 'box', layout: 'vertical', contents: [], action: { type: 'uri', label: 'Open board', uri: 'https://liff.line.me/2000000000-abcdefgh' } },
    ] } } },
    { type: 'textV2', text: `{m0} "${PHONE}" late`, substitution: { m0: { type: 'mention', mentionee: { type: 'user', userId: 'U0812345678abcdef0812345678abcdef' } } } },
  ];
  const before = JSON.stringify(card);
  const out = maskForGroup(card);
  assert.equal(JSON.stringify(card), before, 'the input is not mutated');
  assert.equal(out[0].text, 'Hi, call [phone] or [email]');
  const [pb, msg] = out[0].quickReply.items.map((i) => i.action);
  assert.equal(pb.data, 'a=td&t=0812345678', 'postback data untouched');
  assert.equal(pb.displayText, 'Call [phone] done');
  assert.ok(pb.label.length <= 20, `a masked label still fits LINE's 20 characters: "${pb.label}"`);
  assert.doesNotMatch(pb.label, /a@b\.co/);
  assert.equal(msg.text, '@Delta team 0812345678', 'the command a button types is never rewritten');
  assert.equal(out[1].altText, 'Blocked: call [phone] or [email]');
  const body = out[1].contents.body.contents;
  assert.equal(body[0].text, '🚧 call [phone] or [email]');
  assert.equal(body[0].contents[0].text, '[email]');
  assert.equal(body[1].url, 'https://example.com/brand/0812345678.png');
  assert.equal(body[2].action.uri, 'https://liff.line.me/2000000000-abcdefgh');
  assert.equal(out[2].text, '{m0} "[phone]" late');
  assert.equal(out[2].substitution.m0.mentionee.userId, 'U0812345678abcdef0812345678abcdef', 'mention ids untouched');
  // Nothing to mask: the copy equals the original.
  const plain = F.taskListMessage([{ id: 'ab12cd34', title: 'Thermo I slides', owner: 'Kiak', stream: 'Uni', status: 'todo', due: '2026-11-20' }], '2026-11-16');
  assert.deepEqual(maskForGroup(plain), plain);
  assert.ok(maskForGroup({ type: 'flex', altText: `${'x'.repeat(396)} a@b.co`, contents: {} }).altText.length <= 400);
});

// ---------------------------------------------------------------- the AI boundary
test('AI: a question with a phone number and an email reaches the provider masked (1:1 and @Delta in the group)', async () => {
  const w = await makeWorld();
  const sent = realProvider(w);
  const r = await w.dm('Jai', `can someone ${CONTACT} about the venue?`);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0].all, LEAK, 'the final 1:1 request');
  assert.match(sent[0].text, /MESSAGE:\ncan someone call \[phone\] or \[email\] about the venue\?/);
  assert.doesNotMatch(sent[0].system, LEAK);
  // The sender is told once, in the same reply; nothing is pushed.
  assert.equal(r.filter((m) => /hid a phone number or email/.test(m.text || '')).length, 1);
  assert.equal(w.client.pushes.length, 0);

  const g = await w.say('Jai', `who can ${CONTACT} today?`);
  assert.equal(sent.length, 2);
  assert.doesNotMatch(sent[1].all, LEAK, 'the final group request');
  assert.equal(g.filter((m) => /hid a phone number or email/.test(m.text || '')).length, 1);
  // The Log row (admin's eyes) is masked too, as before.
  assert.doesNotMatch(JSON.stringify(await w.db.all('Log')), LEAK);

  // No contact, no hint.
  assert.doesNotMatch(flat(await w.dm('Jai', 'what is the plan for the venue?')), /hid a phone number/);
});

test('AI: stored data with contacts (task title, blocker, note) reaches the provider masked', async () => {
  const w = await makeWorld();
  await w.db.insert('Tasks', { id: 'tk1', title: `Book venue ${PHONE}`, owner: 'Kiak', status: 'blocked', blocker: `mail ${EMAIL}`, stream: 'Both' });
  await w.store.write({ op: 'set', path: 'notes/n1', data: { title: 'Printer', body: `The printer: ${CONTACT}` } });
  const { buildKnowledge } = await import('../src/knowledge.js');
  w.bot.knowledge = async (o = {}) => buildKnowledge((await w.store.snapshot()).docs, { today: '2026-11-16', ...o });
  const sent = realProvider(w);
  await w.dm('Jai', 'why is Kiak blocked?');
  assert.match(sent[0].text, /Book venue \[phone\]/);
  assert.match(sent[0].text, /The printer: call \[phone\] or \[email\]/);
  assert.doesNotMatch(sent[0].all, LEAK);
});

test('AI: typed meeting notes reach the provider masked, by all three ways in', async () => {
  const w = await makeWorld();
  const sent = realProvider(w, [NOTES, NOTES, NOTES]);
  const notes = `we talked about the venue, ${CONTACT}, Kiak books it`;
  // 1. 1:1: "meeting", then the notes
  await w.dm('Jai', 'meeting');
  const r1 = await w.dm('Jai', notes);
  assert.match(r1[0].altText, /^Meeting summary/);
  // 2. group: "@Delta meeting notes: …"
  await w.say('Jai', `meeting notes: ${notes}`);
  // 3. group: "@Delta meeting", then "meeting notes: …" without a mention
  await w.say('Jai', 'meeting');
  await w.say('Jai', `meeting notes: ${notes}`, false);
  assert.equal(sent.length, 3);
  for (const [i, s] of sent.entries()) {
    assert.doesNotMatch(s.all, LEAK, `final meeting request ${i + 1}`);
    assert.match(s.text, /MEETING NOTES:\nwe talked about the venue, call \[phone\] or \[email\], Kiak books it/);
  }
  assert.equal(r1.filter((m) => /hid a phone number or email/.test(m.text || '')).length, 1, 'the hint, once');
  assert.equal(w.client.pushes.length, 0);
});

test('AI: media can\'t be masked and is passed on byte for byte (a quoted photo)', async () => {
  const w = await makeWorld();
  const sent = realProvider(w);
  // A JPEG whose base64 happens to spell a phone number: the bytes must not be touched.
  const data = '/9j/0812345678ab0812345678ab';
  w.client.content = { q1: Buffer.from(data, 'base64') };
  await w.bot.handle({ type: 'message', replyToken: 'r', source: { type: 'user', userId: 'Ujai' }, message: { type: 'text', text: 'what does this say?', quotedMessageId: 'q1' } });
  const inline = sent[0].parts.find((p) => p.inlineData);
  assert.equal(inline.inlineData.data, data);
  assert.equal(inline.inlineData.mimeType, 'image/jpeg');
});

// ---------------------------------------------------------------- the group boundary
test('group: a blocker with a phone number typed in 1:1 is masked in the group push; the 1:1 reply and the Sheet keep it', async () => {
  const w = await makeWorld();
  const [t] = await w.team.createTasks([{ title: 'Marketing plan', owners: ['Kiak'], due: '2026-11-20' }], 'Jai');
  const r = await w.dm('Kiak', `marketing plan blocked, waiting for the venue, ${CONTACT}`);
  assert.equal(w.provider.calls.length, 0, 'no AI for a plain update');
  assert.match(flat(r), /081-234-5678/, '1:1 chats are not masked');
  assert.match((await w.team.task(t.id)).blocker, /081-234-5678 or somchai\.test@example\.com/, 'the Sheet keeps what was typed');
  const push = w.client.pushes.find((p) => p.to === 'Cteam');
  assert.ok(push, 'the group is asked who can help');
  assert.doesNotMatch(flat(push), LEAK, 'the FINAL group push');
  assert.match(flat(push), /🚧 marketing plan blocked, waiting for the venue, call \[phone\] or \[email\]/);
  assert.match(push.messages[0].altText, /Blocked: Marketing plan/);
  assert.doesNotMatch(JSON.stringify(await w.db.all('Log')), LEAK);
  // The masked card still works: its postback data is intact and Unblocked can be tapped.
  const un = postbacks(push.messages).find((d) => d.startsWith('a=tu'));
  assert.equal(un, `a=tu&t=${t.id}`);
  await w.tap('Kiak', un, undefined, 'group');
  assert.equal((await w.team.task(t.id)).status, 'doing');
});

test('group: a blocker typed in the group, and one set on the board, are masked there', async () => {
  const w = await makeWorld();
  const [t] = await w.team.createTasks([{ title: `Call the venue ${PHONE}`, owners: ['Kiak'], due: '2026-11-20' }], 'Jai');
  await w.tap('Kiak', `a=tb&t=${t.id}`, undefined, 'group');
  const r = await w.say('Kiak', `nobody picks up, try ${EMAIL}`, false);
  assert.match(r[0].altText, /Blocked/);
  assert.doesNotMatch(flat(r), LEAK, 'the FINAL group reply (title, reason, alt text, button text)');
  assert.match(flat(r), /Call the venue \[phone\]/);
  assert.match(flat(r), /try \[email\]/);
  assert.equal(postbacks(r).find((d) => d.startsWith('a=tu')), `a=tu&t=${t.id}`);
  // Done from a masked group card still works.
  const mine = await w.say('Kiak', 'my tasks');
  assert.doesNotMatch(flat(mine), LEAK);
  await w.tap('Kiak', postbacks(mine).find((d) => d.startsWith('a=td')), undefined, 'group');
  assert.equal((await w.team.task(t.id)).status, 'done');
  assert.doesNotMatch(flat(w.client.lastReply()), LEAK);

  // Blocked on the board.
  const [b] = await w.team.createTasks([{ title: 'Flyer', owners: ['Best'] }], 'Jai');
  w.client.pushes.length = 0;
  const out = await w.store.write({ op: 'update', path: `tasks/${b.id}`, data: { status: 'blocked', blocker: `Printer says ${CONTACT}` } }, { by: 'Jai' });
  await w.bot.boardChanged({ path: `tasks/${b.id}`, ...out, member: await w.team.memberByName('Jai') });
  const push = w.client.pushes.find((p) => p.to === 'Cteam');
  assert.match(flat(push), /Printer says call \[phone\] or \[email\]/);
  assert.doesNotMatch(flat(push), LEAK);
});

test('group: what the AI says back (answer, task title, meeting lines) is masked in the group, not in 1:1', async () => {
  const w = await makeWorld();
  // An answer that repeats a contact (e.g. read from a photo).
  w.provider.next({ intent: 'other', answer: `Sure: ${CONTACT}` });
  assert.doesNotMatch(flat(await w.say('Jai', 'what is on the flyer?')), LEAK);
  w.provider.next({ intent: 'other', answer: `Sure: ${CONTACT}` });
  assert.match(flat(await w.dm('Jai', 'what is on the flyer?')), /081-234-5678/, '1:1 is sent as built');
  // A task draft card with a contact in the title.
  w.provider.next({ intent: 'create_tasks', tasks: [{ title: `Call the printer ${PHONE}`, owners: ['Kiak'], due_text: 'friday', due_date: '2026-11-20', stream: 'Both', priority: 'med' }] });
  const draft = await w.say('Jai', 'Kiak: call the printer by friday');
  assert.match(draft[0].altText, /New task to confirm: Call the printer \[phone\]/);
  assert.doesNotMatch(flat(draft), LEAK);
  // A meeting card with a contact in a decision, an action and the summary.
  w.provider.next({ is_meeting: true, title: 'Venue', date_text: '', attendees: [], summary: `Venue contact ${EMAIL}`, decisions: [`Use ${PHONE} for bookings`], action_items: [{ title: `Mail ${EMAIL}`, owners: ['Kiak'], due_text: '', due_date: '' }], open_questions: [] });
  const meeting = await w.say('Jai', 'meeting notes: we agreed on the venue, Kiak mails them');
  assert.match(meeting[0].altText, /^Meeting summary/);
  assert.doesNotMatch(flat(meeting), LEAK);
  assert.match(flat(meeting), /Use \[phone\] for bookings/);
});

test('group: team card, ✓ notice, Monday / Friday posts and the overdue tag are masked; mentions and the board link survive', async () => {
  const w = await makeWorld();
  w.setNow('2026-11-20T01:30:00Z'); // Fri 20 Nov
  await w.team.createTasks([
    { title: `Call venue ${PHONE}`, owners: ['Kiak'], due: '2026-11-17' },
    { title: `Mail ${EMAIL}`, owners: ['Best'], due: '2026-11-21' },
  ], 'Jai');
  const tasks = await w.team.tasks();
  await w.team.updateTask(tasks[1].id, { status: 'blocked', blocker: `no reply from ${EMAIL}` });
  const team = await w.say('Jai', 'team');
  assert.match(team[0].altText, /Team tasks/);
  assert.doesNotMatch(flat(team), LEAK);
  assert.match(flat(team), /no reply from \[email\]/);

  // Morning: the overdue tag (a textV2 with a mention) goes to the group.
  await w.scheduler.tick({ now: at('2026-11-20T01:30:00Z') });
  const tag = w.client.pushes.find((p) => p.to === 'Cteam' && p.messages[0].type === 'textV2');
  assert.match(tag.messages[0].text, /"Call venue \[phone\]"/);
  assert.equal(tag.messages[0].substitution.m0.mentionee.userId, 'Ukiak', 'the mention still points at the person');
  // The private 08:00 DM is not masked.
  assert.match(flat(w.client.pushes.filter((p) => p.to === 'Ukiak')), /081-234-5678/);

  // Friday wrap-up and Monday plan.
  await w.scheduler.tick({ force: 'friday' });
  await w.scheduler.tick({ force: 'monday' });
  const group = w.client.pushes.filter((p) => p.to === 'Cteam');
  assert.equal(group.length, 3);
  assert.match(flat(group), /Week wrap-up/);
  assert.match(flat(group), /This week's plan/);
  assert.doesNotMatch(flat(group), LEAK, 'no FINAL group push shows a contact');

  // A ✓ line queued from 1:1 rides on the next group reply: masked there.
  await w.dm('Kiak', 'call venue done');
  const next = await w.say('Jai', 'help');
  assert.match(flat(next), /Team updates/);
  assert.doesNotMatch(flat(next), LEAK);
  assert.match(flat(next), /Call venue \[phone\]/);

  // The board card: a 10-digit LIFF id in the link is not a phone number.
  w.cfg.board = { ...(w.cfg.board || {}), liffId: '2000000000-abcdefgh' };
  const board = await w.say('Jai', 'board');
  assert.match(flat(board), /"uri":"https:\/\/liff\.line\.me\/2000000000-abcdefgh"/);
});

test('group: a reply that became a push (slow AI, expired token) is masked too', async () => {
  const w = await makeWorld();
  w.client.replyMessage = async () => { throw Object.assign(new Error('Invalid reply token'), { status: 400 }); };
  w.provider.next({ intent: 'other', answer: `Try ${CONTACT}` });
  await w.say('Jai', 'who do we call?');
  const p = w.client.pushes.at(-1);
  assert.equal(p.to, 'Cteam');
  assert.match(flat(p), /Try call \[phone\] or \[email\]/);
  assert.doesNotMatch(flat(p), LEAK);
});

test('no half numbers: the "Which task?" button and a note\'s automatic title never show part of a contact', async () => {
  const w = await makeWorld();
  await w.team.createTasks([
    { title: 'Ask the printer 081-234-5678 for a quote', owners: ['Kiak'] },
    { title: 'Ask the venue about the room', owners: ['Kiak'] },
  ], 'Jai');
  w.provider.next({ intent: 'update_task', update: { task_id: '', candidates: [], action: 'done', date_text: '', date: '', reason: '', people: [] } });
  const which = await w.say('Kiak', 'one of mine is done');
  assert.match(which[0].text, /Which task is done\?/);
  const labels = which[0].quickReply.items.map((i) => i.action.label);
  assert.ok(labels.every((l) => l.length <= 20 && !/\d{3}/.test(l)), `no part of the number on a button: ${labels.join(' | ')}`);
  assert.doesNotMatch(flat(which), LEAK, 'nor in the text the button posts');

  // A note with no title is named after its first line: masked before it is shortened.
  w.provider.next({ intent: 'add_item', item: { kind: 'note', title: '', people: [], date_text: '', date: '', end_date_text: '', end_date: '', time_text: '', time: '', end_time: '', brand: '', state: '', detail: `The printer wants files as PDF, send them to accounts.${EMAIL} by noon` } });
  const note = await w.say('Jai', 'note: the printer wants files as PDF');
  assert.match(note[0].altText, /^New note to confirm/);
  assert.doesNotMatch(flat(note), LEAK);
  assert.doesNotMatch(note[0].altText, /somchai|accounts\.s/);
});

// ---------------------------------------------------------------- round 2: any grouping, both exits
test('both exits: a landline "053-123456" and a 4-3-3 mobile "0812-345-678" reach neither the AI nor the group', async () => {
  const SHAPES = /053[\s-]?123[\s-]?456|0812[\s-]?345[\s-]?678/;
  for (const number of ['053-123456', '0812-345-678', '081 2345 678', '(+66) 81 234 5678', '+66 (0) 81 234 5678', '081–234–5678', '081/234/5678']) {
    const w = await makeWorld();
    const [t] = await w.team.createTasks([{ title: 'Flyers', owners: ['Kiak'], due: '2026-11-20' }], 'Jai');
    // 1:1, no AI: the blocker goes to the group as a push.
    await w.dm('Kiak', `flyers blocked, call the printer ${number}`);
    assert.equal((await w.team.task(t.id)).blocker.includes(number), true, 'the Sheet keeps what was typed');
    const push = w.client.pushes.find((p) => p.to === 'Cteam');
    assert.ok(push, 'the group is asked who can help');
    assert.doesNotMatch(flat(push), /\d{3}[\s\-–/)]{1,3}\d{3}/, `the FINAL group push: ${number}`);
    assert.match(flat(push), /call the printer \[phone\]/);
    // Group, with the AI: the question, the stored blocker and the Log row all hold the number.
    const sent = realProvider(w, [{ intent: 'question', answer: `The printer is at ${number}` }]);
    const r = await w.say('Jai', `why is Kiak blocked? the printer is ${number}`);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].all.includes(number), false, `the FINAL AI request: ${number}`);
    assert.doesNotMatch(sent[0].all, SHAPES);
    assert.match(sent[0].text, /MESSAGE:\nwhy is Kiak blocked\? the printer is \[phone\]/);
    assert.equal(flat(r).includes(number), false, `the FINAL group reply: ${number}`);
    assert.match(flat(r), /The printer is at \[phone\]/);
  }
});

test('amounts and times are not hidden: no "[phone]" for "+15000" or "Mon 07 1900-2100", and no false hint', async () => {
  const w = await makeWorld();
  const sent = realProvider(w, [{ intent: 'other', answer: 'ok' }, { intent: 'other', answer: 'Revenue is +12000 THB this week; the meeting is Mon 07 1900-2100.' }]);
  const r = await w.dm('Jai', 'what about an ads budget of +15000 for December, and UTC+7 2026-12-05?');
  assert.match(sent[0].text, /MESSAGE:\nwhat about an ads budget of \+15000 for December, and UTC\+7 2026-12-05\?/);
  assert.doesNotMatch(flat(r), /hid a phone number/);
  const g = await w.say('Jai', 'how was the week?');
  assert.match(flat(g), /Revenue is \+12000 THB this week; the meeting is Mon 07 1900-2100\./);
});

test('the "I hid a phone number" hint and a queued ✓ notice never take the quick-reply buttons away (they stay on the LAST message)', async () => {
  const w = await makeWorld();
  const quick = (msgs) => msgs.map((m) => (m.quickReply ? m.quickReply.items.length : 0));
  const hint = (m) => /hid a phone number or email/.test(m.text || '');
  // 1:1: a new task with nobody on it -> the owner picker must be last.
  w.provider.next({ intent: 'create_tasks', tasks: [{ title: 'Call the printer', owners: [], due_text: '', due_date: '', stream: '', priority: 'med' }] });
  let r = await w.dm('Jai', 'new task: call the printer 081-234-5678');
  assert.equal(r.filter(hint).length, 1, 'the hint is there, once');
  assert.match(r.at(-1).text, /Who does "Call the printer"\?/);
  assert.ok(r.at(-1).quickReply.items.length >= 3, `the picker is on the last message: ${quick(r)}`);
  assert.ok(r.findIndex(hint) < r.length - 1);
  // 1:1: a meeting with no day -> the date picker must be last.
  w.provider.next({ intent: 'add_item', item: { kind: 'meeting', title: 'Vendor call', people: ['@me'], date_text: '', date: '', end_date_text: '', end_date: '', time_text: '', time: '', end_time: '', brand: '', state: '', detail: '' } });
  r = await w.dm('Jai', 'meeting: vendor call with me, their mail is a.b@example.com');
  assert.equal(r.filter(hint).length, 1);
  assert.match(r.at(-1).text, /Which day/);
  assert.ok(r.at(-1).quickReply, 'the date picker is on the last message');
  // Group: "Which task is blocked?" has no other way to answer than its buttons; a ✓ notice is queued too.
  await w.team.createTasks([{ title: 'Print flyers', owners: ['Kiak'] }, { title: 'Book the room', owners: ['Kiak'] }, { title: 'Old thing', owners: ['Jai'] }], 'Jai');
  await w.dm('Jai', 'old thing done'); // queues a ✓ line for the group
  w.provider.next({ intent: 'update_task', update: { task_id: '', candidates: [], action: 'blocked', date_text: '', date: '', reason: '', people: [] } });
  r = await w.say('Kiak', 'one of mine is blocked, the printer 081-234-5678 does not answer');
  assert.equal(r.length, 3, 'question + hint + notices');
  assert.equal(r.filter(hint).length, 1);
  assert.match(flat(r), /Team updates/);
  assert.match(r.at(-1).text, /Which task is blocked\?/);
  assert.deepEqual(quick(r), [0, 0, 2], 'only the last message has quick replies, and it has them');
  // Nothing to add: the reply is as before.
  w.provider.next({ intent: 'update_task', update: { task_id: '', candidates: [], action: 'done', date_text: '', date: '', reason: '', people: [] } });
  r = await w.say('Kiak', 'one of mine is finished');
  assert.deepEqual(quick(r), [2]);
});

test('"Which task?" buttons: a title that starts with a long email still gives a label LINE accepts', async () => {
  for (const where of ['direct', 'group']) {
    const w = await makeWorld();
    await w.team.createTasks([{ title: `${EMAIL}: send the invoice`, owners: ['Kiak'] }, { title: 'Print flyers', owners: ['Kiak'] }], 'Jai');
    let r;
    if (where === 'direct') r = await w.dm('Kiak', 'done'); // no AI
    else {
      w.provider.next({ intent: 'update_task', update: { task_id: '', candidates: [], action: 'done', date_text: '', date: '', reason: '', people: [] } });
      r = await w.say('Kiak', 'one of mine is done');
    }
    assert.match(r.at(-1).text, /Which task is done\?/);
    const labels = r.at(-1).quickReply.items.map((i) => i.action.label);
    assert.equal(labels.length, 2);
    for (const l of labels) {
      assert.ok(l.trim().length >= 1 && l.length <= 20, `${where}: 1-20 characters, got "${l}"`);
      assert.doesNotMatch(l, /somchai|example|@/, `${where}: no part of the address on a button`);
    }
    if (where === 'group') assert.doesNotMatch(flat(r), LEAK);
  }
});

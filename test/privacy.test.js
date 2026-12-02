// Phone numbers and emails never go to the AI and never appear in the team group.
// These tests look at the FINAL request the AI provider would send and the FINAL message LINE
// would get (not at the helpers that build them). All contacts here are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat, postbacks } from './helpers.js';
import { GeminiProvider } from '../src/ai/gemini.js';
import { scrub, cut, maskForGroup, hasContact } from '../src/privacy.js';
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
  const never = ['2026-11-20', '2026-12-10 to 2026-12-11', '20 Nov 2026 19:00-21:00', '09:00', '0900', '10 Dec 2026 0900', '06-12-2026', '06/12/2026 0900',
    '12000', '120000 THB', '1200000', '12,000,000', '12000000', 'pay 10 students 10h 300', 'a=tu&t=q3x9k2ab', 'a=dsd&d=abc12345&i=0&v=2026-11-20', 'a=its&k=ab12cd34&v=09:00',
    '08123456 | all-digit id | Kiak', '66123456 | id | x', 'https://liff.line.me/2000000000-abcdefgh', '1700000000000', 'created 1731722400000', '10 12 345 6789',
    'IGCSE 0620 31 2024 paper', '2026-11-16 Mon (today)', 'NOW: 09:00 (Bangkok time, 24 h)', '300 THB x 10 h x 12 students', 'room 302 0900-1030'];
  for (const s of never) assert.equal(scrub(s), s, `unchanged: ${s}`);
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

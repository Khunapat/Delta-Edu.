// Outside review, round 3 (part A): contacts that slipped past the mask, money read as a phone
// number, the pay command taking stray numbers, and the push budget under concurrent sends.
// Pay bands here are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld, flat } from './helpers.js';
import { scrub, hasContact, cut } from '../src/privacy.js';
import { command, parsePay } from '../src/rules.js';

// ------------------------------------------------------------------ A1: the mask
test('mask: domestic numbers with brackets, dashes, dots or spaces (9 to 15 digits in phone groups)', () => {
  const must = ['(202) 555-0100', '(202)555-0100', '(202) 555 0100', '(202).555.0100', '202-555-0100', '202.555.0100', '202 555 0100',
    '(020) 7946 0958', '020 7946 0958', '020-7946-0958', '(0161) 496 0000', '(030) 1234 5678', '1-202-555-0100', '1 (202) 555-0100', '1.202.555.0100'];
  for (const s of must) {
    assert.doesNotMatch(scrub(`call ${s} today`), /\d{3}/, `masked: ${s} -> ${scrub(`call ${s} today`)}`);
    assert.equal(scrub(`call ${s} today`), 'call [phone] today', `the whole number, brackets too: ${s}`);
  }
  assert.equal(scrub('US office (202) 555-0100, ext 12'), 'US office [phone], ext 12');
  assert.equal(hasContact('ring (202) 555-0100'), true);
  assert.equal(cut('Ring (202) 555-0100 now', 10), 'Ring ', 'never half a number');
});

test('mask: still whole: dates, times, clock ranges, amounts, lists of numbers', () => {
  const keep = ['1900-2100', '+15000', 'UTC+7', 'Mon 07 1900-2100', 'THB 15000', 'room 302 0900-1030', '10 12 345 6789', '66 12 345 6789', '66 2500 3000',
    'IGCSE 0620 31 2024 paper', '12 / 300', '300 THB x 10 h x 12 students', '2026-12-08 1900-2100', 'Dec 07 1900 2100', '05 2026-2027',
    '(12) 0900-1030', '(2) 1900 2100', 'pages 120-135 and 200-210', 'Chapter 3.1.2 page 120', '123,456,789', '12,000,000 THB',
    'v 1.200.300', '120 300 450', '1 202 555', '1 2026-12-08', 'scores 100 200 300 400', '2026 1200 1500', 'ids 123 456 789', 'SAT 650 700 1350', 'scores 400 550 1200'];
  for (const s of keep) assert.equal(scrub(s), s, `unchanged: ${s}`);
});

test('mask: emails with Thai or other non-ASCII letters', () => {
  assert.equal(scrub('ทีม@example.test'), '[email]');
  assert.equal(scrub('mail: ทีม@example.test ok'), 'mail: [email] ok');
  assert.equal(scrub('ครู.ทีม@ตัวอย่าง.ไทย.example'), '[email]', 'Thai domain too');
  assert.equal(scrub('josé.núñez@correo.example'), '[email]');
  assert.equal(scrub('写信 李@例子.测试 吧'), '写信 [email] 吧');
  assert.equal(scrub('a.b@example.com'), '[email]', 'ASCII as before');
  assert.equal(scrub('@Delta can you help'), '@Delta can you help', 'a mention is not an email');
  assert.equal(hasContact('ทีม@example.test'), true);
  assert.equal(cut('to ทีม@example.test now', 8), 'to ', 'never half an email');
});

test('mask: a number next to a currency word or sign is money, not a phone number', () => {
  const keep = ['THB 123456789', 'THB123456789', '123456789 THB', '123456789 baht', '123456789 บาท', '123456789บาท', '฿123456789', '฿ 123456789',
    '$1234567890', '$ 1234567890', 'USD 1234567890', '1234567890 USD', 'EUR 123456789', '€123456789', '£123456789', '123456789€',
    'budget 123,456,789', 'THB 123,456,789', '123,456,789 baht'];
  for (const s of keep) assert.equal(scrub(s), s, `money: ${s}`);
  // A phone number written in groups next to a currency word is still a phone number; so is a bare one without a currency word.
  assert.equal(scrub('THB 081-234-5678'), 'THB [phone]');
  assert.equal(scrub('thb 0812345678'), 'thb [phone]', 'phone-shaped (a leading 0) is never money (round 3 review)');
  assert.equal(scrub('pay 123456789 to me'), 'pay [phone] to me', 'a bare 9-10 digit run is still masked');
  assert.equal(scrub('THBX 123456789'), 'THBX [phone]', 'a currency word only as a whole word');
  assert.equal(scrub('call 0812345678 about 500 baht'), 'call [phone] about 500 baht');
});

test('mask: stays linear on long input (candidates are length-bound)', () => {
  const inputs = ['(202) '.repeat(20000), '202-555-'.repeat(20000), 'ท'.repeat(50000) + '@', 'a@' + 'ท'.repeat(50000), '฿ 1 '.repeat(20000), '1 2 3 '.repeat(20000)];
  for (const s of inputs) {
    const t0 = Date.now();
    scrub(s);
    assert.ok(Date.now() - t0 < 1500, `fast: ${s.slice(0, 12)}… took ${Date.now() - t0} ms`);
  }
});

// ------------------------------------------------------------------ A2: the pay command
test('pay: numbers that belong to other words never fill a field; the missing one is asked', async () => {
  const p = (s) => { const r = parsePay(s); return [r.students, r.hours, r.price]; };
  assert.deepEqual(p('pay 6 students 2h for cohort 12'), [6, 2, null]);
  assert.deepEqual(p('pay 6 students 2h room 4'), [6, 2, null]);
  assert.deepEqual(p('pay week 3 6 students 2h'), [6, 2, null]);
  assert.deepEqual(p('pay week 3 6 students 2h 300'), [6, 2, 300], 'the price after the labelled numbers');
  assert.deepEqual(p('pay 6 students 2h 300 for cohort 12'), [6, 2, 300]);
  assert.deepEqual(p('pay 6 students 2h format 3'), [6, 2, null], '"at" inside a word is not a label');
  assert.deepEqual(p('pay 6 students 300'), [6, null, null], 'one bare number, two gaps: which is it? asked');
  assert.deepEqual(p('pay 6 students 2h 300 12'), [6, 2, null], 'two bare numbers for one gap: asked');
  assert.deepEqual(p('pay 6 students 2h 300-400'), [6, 2, null], 'a range is not a price');
  assert.deepEqual(p('pay 6 students, 2h, 300'), [6, 2, 300], 'commas between the parts');
  assert.deepEqual(p('pay 6 students 2h 1,500'), [6, 2, 1500], 'thousands separator');
  // Labelled or in the price position: as before.
  for (const [s, want] of [['pay 10 students 10h 300', [10, 10, 300]], ['pay 10 10 300', [10, 10, 300]], ['pay 6 students 2h x300', [6, 2, 300]],
    ['pay 6 students 2h 300 baht', [6, 2, 300]], ['pay 6 students 2h ฿300', [6, 2, 300]], ['pay 6 students 2h price 300', [6, 2, 300]],
    ['pay 6 students 2h at 300', [6, 2, 300]], ['pay 6 students 2h @300', [6, 2, 300]], ['pay 6 students 2h thb 300', [6, 2, 300]],
    ['pay 6 students 12 hours at 350', [6, 12, 350]], ['pay 300 baht 6 students 2h', [6, 2, 300]], ['pay', [null, null, null]], ['pay 7 students', [7, null, null]]]) {
    assert.deepEqual(p(s), want, s);
  }
  assert.deepEqual(command('pay 6 students 12 hours at 350'), { cmd: 'pay', students: 6, hours: 12, price: 350 }, 'no extra fields when all is fine');

  const w = await makeWorld();
  await w.store.write({ op: 'set', path: 'settings/pay', data: { bands: [{ from: 1, to: null, tutor: 50 }] } });
  const r = flat(await w.dm('Kiak', 'pay 6 students 2h for cohort 12'));
  assert.match(r, /I need the price per student-hour/, 'the missing field is named');
  assert.doesNotMatch(r, /Tutor share|THB 144/, 'never computed from the cohort number');
  assert.equal(w.provider.calls.length, 0, 'no AI');
});

test('pay: a negative or zero amount is refused, never read as positive', async () => {
  const neg = parsePay('pay 6 students 2h -300');
  assert.equal(neg.price, null, 'not 300');
  assert.match(neg.problem, /price.*more than 0/i);
  assert.match(parsePay('pay 6 students 2h price -300').problem, /price.*more than 0/i);
  assert.match(parsePay('pay 6 students 2h 0').problem, /price.*more than 0/i);
  assert.equal(parsePay('pay 6 students 2h 0').price, null);
  assert.match(parsePay('pay 6 students -2h 300').problem, /hours.*more than 0/i);
  assert.equal(parsePay('pay 6 students -2h 300').hours, null);
  assert.match(parsePay('pay 0 students 2h 300').problem, /students.*more than 0/i);
  assert.match(parsePay('pay 10 10 -300').problem, /price.*more than 0/i);
  assert.match(parsePay('pay 6.5 students 2h 300').problem, /whole number/i);
  assert.equal(parsePay('pay 6 students 2h 300').problem, undefined);

  // Until the bot shows `problem`, the refused field is at least asked, never computed.
  const w = await makeWorld();
  await w.store.write({ op: 'set', path: 'settings/pay', data: { bands: [{ from: 1, to: null, tutor: 50 }] } });
  const r = flat(await w.dm('Kiak', 'pay 6 students 2h -300'));
  assert.doesNotMatch(r, /Tutor share|THB 3,600/, 'no pay card from -300');
  assert.match(r, /price/i);
});

// ------------------------------------------------------------------ A3: the push budget
const text = (t) => ({ type: 'text', text: t });

test('push budget: two pushes at the same time never cross the cap together', async () => {
  const w = await makeWorld();
  const key = w.line.monthKey();
  await w.db.kvSet(key, 269); // soft cap for non-essential pushes: 270 of 300
  const sent = await Promise.all([w.line.push('Ujai', text('a')), w.line.push('Ubest', text('b'))]);
  assert.deepEqual(sent.filter(Boolean).length, 1, 'only one fits under the cap');
  assert.equal(await w.db.kvGet(key), 270);
  assert.equal(w.client.pushes.length, 1);
  // Five at once with room for two.
  await w.db.kvSet(key, 268);
  const many = await Promise.all(['Ujai', 'Ubest', 'Ukiak', 'Ujai', 'Ubest'].map((to) => w.line.push(to, text('x'))));
  assert.equal(many.filter(Boolean).length, 2);
  assert.equal(await w.db.kvGet(key), 270);
  // A slow budget read that misses a push counted meanwhile: that push is still added.
  await w.db.kvSet(key, 269);
  const read = w.line.budget.bind(w.line);
  let release = null;
  w.line.budget = async () => {
    const b = await read();
    if (!release) await new Promise((r) => { release = r; });
    return b;
  };
  const slow = w.line.push('Ujai', text('slow'));
  while (!release) await new Promise((r) => setImmediate(r));
  assert.equal(await w.line.push('Ubest', text('fast')), true, 'sent and counted while the other one is still reading');
  release();
  assert.equal(await slow, false, 'its stale 269 is not trusted');
  assert.equal(await w.db.kvGet(key), 270);
  w.line.budget = read;
  // Essential pushes may use the last 10%, but never the limit itself.
  await w.db.kvSet(key, 299);
  const ess = await Promise.all([w.line.push('Ujai', text('e1'), { essential: true }), w.line.push('Ubest', text('e2'), { essential: true })]);
  assert.equal(ess.filter(Boolean).length, 1);
  assert.equal(await w.db.kvGet(key), 300);
});

test('push budget: a send that fails gives its reservation back; the error still reaches the caller', async () => {
  const w = await makeWorld();
  const key = w.line.monthKey();
  await w.db.kvSet(key, 268);
  const real = w.client.pushMessage.bind(w.client);
  w.client.pushMessage = async () => { throw new Error('LINE down'); };
  await assert.rejects(w.line.push('Ujai', text('a')), /LINE down/);
  assert.equal(await w.db.kvGet(key), 268, 'nothing counted for a failed send');
  w.client.pushMessage = real;
  assert.equal(await w.line.push('Ujai', text('b')), true);
  assert.equal(await w.line.push('Ubest', text('c')), true, 'the failed one left no reservation behind');
  assert.equal(await w.line.push('Ukiak', text('d')), false, 'cap reached');
  assert.equal(await w.db.kvGet(key), 270);
  // A failure racing with a send: the other one still goes out and is counted once.
  await w.db.kvSet(key, 269);
  let n = 0;
  w.client.pushMessage = async (r) => { if (n++ === 0) throw new Error('flaky'); return real(r); };
  const both = await Promise.allSettled([w.line.push('Ujai', text('e')), w.line.push('Ubest', text('f'))]);
  assert.equal(both[0].status, 'rejected');
  assert.equal(both[1].value, false, 'skipped while the first held the last place');
  assert.equal(await w.line.push('Ubest', text('g')), true, 'the place is free again');
  assert.equal(await w.db.kvGet(key), 270);
});

test('push budget: the group size is refreshed (6 h, or when told the group changed); unknown never means fewer', async () => {
  const w = await makeWorld();
  let size = 3; let asked = 0;
  w.client.getGroupMemberCount = async () => { asked++; return { count: size }; };
  assert.equal(await w.line.recipients('Cteam'), 3);
  size = 5;
  assert.equal(await w.line.recipients('Cteam'), 3, 'cached for a while');
  w.setNow(new Date('2026-11-16T08:30:00Z')); // 6.5 h later
  assert.equal(await w.line.recipients('Cteam'), 5, 'asked again after 6 hours');
  size = 6;
  w.line.forgetGroupSize('Cteam'); // a member joined (bot.js calls this on memberJoined / memberLeft)
  assert.equal(await w.line.recipients('Cteam'), 6);
  // LINE can't be asked: the larger of the last count and the team size.
  w.client.getGroupMemberCount = async () => { throw new Error('offline'); };
  w.setNow(new Date('2026-11-17T08:30:00Z'));
  assert.equal(await w.line.recipients('Cteam'), 6, 'the last count (6) is larger than the team (3)');
  const w2 = await makeWorld({ seed: 'Jai/J:admin, Best:founder, Kiak/Kiakky:tutor, Pure:ops, Mew:tutor' });
  w2.client.getGroupMemberCount = async () => ({ count: 2 });
  assert.equal(await w2.line.recipients('Cteam'), 2);
  w2.client.getGroupMemberCount = async () => { throw new Error('offline'); };
  w2.setNow(new Date('2026-11-17T08:30:00Z'));
  assert.equal(await w2.line.recipients('Cteam'), 5, 'the team (5) is larger than the last count (2)');
  w2.line.forgetGroupSize('Cnew');
  assert.equal(await w2.line.recipients('Cnew'), 5, 'never asked before: the team size');
  // The free uncached count (groupSize) also refreshes the cache.
  w2.client.getGroupMemberCount = async () => ({ count: 7 });
  assert.equal(await w2.line.groupSize('Cteam'), 7);
  w2.client.getGroupMemberCount = async () => { throw new Error('offline'); };
  assert.equal(await w2.line.recipients('Cteam'), 7);
  // A push to the grown group costs its new size.
  const w3 = await makeWorld();
  const key = w3.line.monthKey();
  await w3.line.push('Cteam', text('hi'));
  assert.equal(await w3.db.kvGet(key), 3);
  w3.client.getGroupMemberCount = async () => ({ count: 5 });
  w3.line.forgetGroupSize('Cteam');
  await w3.line.push('Cteam', text('hi again'));
  assert.equal(await w3.db.kvGet(key), 8);
});

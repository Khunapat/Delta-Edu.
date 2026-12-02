// Plain-text commands that never call the AI. The bot speaks English; the Thai
// words from the old bot still work as aliases (harmless, and some people type them).

import { normName } from './team.js';

const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ');

const LINK = /^(?:i am|i'm|im|this is|ฉันคือ|ผมคือ|เราคือ|หนูคือ)\s*[:：]?\s*(.+)$/i;

export function command(text) {
  const s = clean(text).toLowerCase().replace(/[?!.。]+$/, '');
  if (/^(?:admin|setup code|admin code)\s*[:：]?\s*([a-z0-9]{4,32})$/.test(s)) return { cmd: 'admin_code', code: /([a-z0-9]{4,32})$/.exec(s)[1] };
  if (LINK.test(s)) return { cmd: 'link', name: LINK.exec(clean(text))[1].trim() };
  if (/^(my tasks?|mine|tasks|งานฉัน|งานของฉัน)$/.test(s)) return { cmd: 'mine' };
  if (/^(team|team tasks|who'?s doing what|who is doing what|งานทีม)$/.test(s)) return { cmd: 'team' };
  if (/^(today|brief|my day|what'?s (on )?today|what should i do( today)?|วันนี้ทำอะไรดี)$/.test(s)) return { cmd: 'brief' };
  if (/^(settings?|usage|quota|ai|ตั้งค่า)$/.test(s)) return { cmd: 'settings' };
  if (/^(help|menu|how to( use)?|commands|วิธีใช้|เมนู)$/.test(s)) return { cmd: 'help' };
  if (/^(use this group|set this group|this is the team group|ใช้กลุ่มนี้)$/.test(s)) return { cmd: 'register_group' };
  if (/^(board|dashboard|open (the )?board|บอร์ด)$/.test(s)) return { cmd: 'board' };
  if (/^(meeting|meeting notes?|minutes|ประชุม|บันทึกประชุม)$/.test(s)) return { cmd: 'meeting' };
  // "new meeting" can mean either: plan one, or save notes of one. The bot asks (no AI).
  if (/^(new meeting|plan (a |the )?meeting|add (a )?meeting|schedule (a )?meeting|make (a )?meeting|นัดประชุม)$/.test(s)) return { cmd: 'meeting_new' };
  if (/^(meetings|upcoming meetings|my meetings|next meetings?|planned meetings|meeting list)$/.test(s)) return { cmd: 'meetings', mine: /^my /.test(s) };
  if (/^(activity|history|log|recent|recent activity|updates|what happened|what'?s new|whats new)$/.test(s)) return { cmd: 'activity' };
  if (/^(classes|class|schedule|my classes|class schedule|this week'?s classes|คลาส)$/.test(s)) return { cmd: 'classes', mine: /^my /.test(s) };
  if (/^(decisions|open decisions|decision list)$/.test(s)) return { cmd: 'decisions' };
  const pay = parsePay(s);
  if (pay) return { cmd: 'pay', ...pay };
  return null;
}

/**
 * "pay 10 students 10h 300" / "pay 10 10 300" / "pay" (show how) -> numbers for the
 * tutor pay calculator: students, hours, price per student-hour. Never guesses a
 * missing number: missing ones come back empty and the bot asks.
 *   - labelled: "6 students", "2h" / "2 hours", the price as "300 baht", "฿300", "thb 300",
 *     "price 300", "at 300", "@300", "x300"
 *   - unlabelled numbers fill the fields in order (students, hours, price) only when there is
 *     exactly one for each field still empty ("pay 10 10 300", "pay 6 students 2h 300"); with
 *     no label at all, the first ones in that order ("pay 10 10" = 10 students, 10 h)
 *   - a number that belongs to another word ("cohort 12", "week 3", "room 4", "3 weeks") or is
 *     part of a range ("300-400") never fills a field
 *   - zero, a negative number or part of a student: that field stays empty and `problem` says
 *     why ("The price must be more than 0.")
 *   - a clock time ("at 7pm", "19:00") is never a number here; "1h30" / "1h 30m" is 1.5 hours
 *   - never a guess between two numbers: "300 or 350", a label said twice with different numbers
 *     ("300 baht 350 baht", two groups of students), or a weak price label ("at 2", "x 2") next
 *     to another bare number ("300 x 2") leave that field empty, so the bot asks
 */
const PAY_NUM = String.raw`(-?\d+(?:\.\d+)?)`;
// The weak price labels ("at", "x", "@", "×") are kept apart: they lose to a bare number left over.
const PAY_LABELS = {
  students: [new RegExp(String.raw`${PAY_NUM}\s*(?:students?|ppl|people|kids|learners)(?![\p{L}])`, 'gdu')],
  hours: [new RegExp(String.raw`${PAY_NUM}\s*(?:h|hrs?|hours?)(?![\p{L}])`, 'gdu')],
  price: [
    new RegExp(String.raw`(?<![\p{L}])(?:thb|price)\s*[:=]?\s*${PAY_NUM}`, 'gdu'),
    new RegExp(String.raw`(?<![\p{L}])(?:at|x)\s*[:=]?\s*${PAY_NUM}`, 'gdu'),
    new RegExp(String.raw`(?:[฿])\s*${PAY_NUM}`, 'gdu'),
    new RegExp(String.raw`(?:[@×])\s*${PAY_NUM}`, 'gdu'),
    new RegExp(String.raw`${PAY_NUM}\s*(?:thb|baht|บาท|฿|\/\s*h(?:r|our)?|per)(?![\p{L}])`, 'gdu'),
  ],
};
const WEAK_PRICE = new Set([PAY_LABELS.price[1], PAY_LABELS.price[3]]);
// Words that may stand right before / after a bare number without owning it.
const PAY_FREE_BEFORE = new Set(['and', 'for', 'then', 'so', 'pay']);
const PAY_FREE_AFTER = new Set(['and', 'for', 'please', 'pls', 'thanks', 'thx', 'then']);
const PAY_NAMES = { students: 'number of students', hours: 'hours', price: 'price' };
const blank = (s, from, to) => `${s.slice(0, from)} ?${' '.repeat(Math.max(0, to - from - 2))}${s.slice(to)}`;

export function parsePay(s) {
  const m = /^(?:pay|tutor pay|calc(?:ulate)? pay)\b(.*)$/.exec(s);
  if (!m) return null;
  // Thousands commas go ("1,500"); other commas and the minus sign become plain separators.
  let rest = ` ${m[1].replace(/(\d),(?=\d{3}(?!\d))/g, '$1').replace(/[−–](?=\d)/g, '-').replace(/[,;]/g, ' ')} `;
  // A clock time is no number here: "at 7pm", "7 p.m.", "19:00", "7 o'clock".
  rest = rest.replace(/(?:\b(?:at|from|until|till|to|by)\s*)?(?:\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.|o['’]?clock)(?![\p{L}])|\b\d{1,2}:\d{2}\b)/gu, ' ? ');
  // "1h30", "1h 30m", "2 hours 15 min": hours and minutes are one number of hours.
  rest = rest.replace(/(\d+)\s*h(?:rs?|ours?)?(?:(\d{1,2})(?!\d)|\s*(\d{1,2})\s*m(?:ins?|inutes?)?(?![\p{L}\d]))/gu, (all, h, m1, m2) => {
    const min = Number(m1 ?? m2);
    return min < 60 ? ` ${Number(h) + Math.round((min / 60) * 100) / 100}h ` : ' ? ';
  });
  // A range or a choice is not one number: "300-400", "300 - 400", "300~400", "300 to 400",
  // "300 or 350" (but "10 -300" is a minus).
  rest = rest.replace(/\d+(?:\.\d+)?(?:-|\s+-\s+|\s*~\s*|\s+(?:to|or|หรือ)\s+)\d+(?:\.\d+)?/g, ' ? ');
  const out = { students: null, hours: null, price: null };
  let labelled = false; let weak = false;
  for (const [field, list] of Object.entries(PAY_LABELS)) {
    // Every place the label is said (by any of its forms), by where its number stands.
    const found = new Map();
    for (const re of list) {
      re.lastIndex = 0;
      for (const x of rest.matchAll(re)) {
        const at = x.indices[1][0];
        if (!found.has(at)) found.set(at, { n: Number(x[1]), from: x.index, to: x.index + x[0].length, weak: WEAK_PRICE.has(re) });
      }
    }
    if (!found.size) continue;
    labelled = true;
    const hits = [...found.values()];
    // The same number twice is fine; two different ones: which? asked.
    if (new Set(hits.map((h) => h.n)).size === 1) { out[field] = hits[0].n; weak = field === 'price' && hits.every((h) => h.weak); }
    for (const h of hits.sort((a, b) => b.from - a.from)) rest = blank(rest, h.from, h.to);
  }
  // What is left: bare numbers that no other word owns.
  const words = rest.trim().split(/\s+/).filter(Boolean);
  const isNum = (w) => /^-?\d+(?:\.\d+)?$/.test(w);
  const owns = (w, free) => w != null && /\p{L}/u.test(w) && !free.has(w.toLowerCase());
  const bare = words.filter((w, i) => isNum(w) && !owns(words[i - 1], PAY_FREE_BEFORE) && !owns(words[i + 1], PAY_FREE_AFTER)).map(Number);
  // "300 x 2": a weak price label next to a bare number left over: the price is not clear.
  if (weak && bare.length) { out.price = null; bare.length = 0; }
  const gaps = Object.keys(out).filter((k) => out[k] == null);
  if (labelled ? bare.length === gaps.length : bare.length <= gaps.length) {
    for (const k of gaps) if (bare.length) out[k] = bare.shift();
  }
  let problem;
  for (const k of Object.keys(out)) {
    const v = out[k];
    if (v == null) continue;
    const why = !(v > 0) ? `The ${PAY_NAMES[k]} must be more than 0.`
      : k === 'students' && !Number.isInteger(v) ? 'The number of students must be a whole number.' : '';
    if (why) { out[k] = null; problem ??= why; }
  }
  return problem ? { ...out, problem } : out;
}

/**
 * Updates people type about their own tasks: "slides done", "push to monday",
 * "blocked, waiting for Best". Returns the action, or null when unsure
 * (negations like "not done yet" go to the AI instead).
 */
export function detectUpdate(text) {
  const s = clean(text).toLowerCase();
  if (/\b(not|n't|never)\s+(yet\s+)?(done|finished|completed|blocked|started)|\bnot yet\b|(ยัง)?ไม่(ได้)?(เสร็จ|ติด|เลื่อน)/.test(s)) return null;
  if (/\bunblocked\b|no longer (blocked|stuck)|\bresolved\b|แก้ได้แล้ว|ไม่ติดแล้ว/.test(s)) return 'unblock';
  if (/\bblocked\b|\bstuck\b|waiting (for|on)\b|ติด(?!ต่อ|ตั้ง|ตาม)/.test(s)) return 'blocked';
  if (/\bpostpone|\bpush(ed)?\b.{0,40}\b(to|back|until)\b|\bmove(d)?\b.{0,40}\bto\b|\bdelay|\breschedule|\bneed more time\b|\bextend|เลื่อน/.test(s)) return 'postpone';
  if (/\bdone\b|\bfinished\b|\bcompleted?\b|\bsubmitted\b|\bsent\b|เสร็จ|เรียบร้อย/.test(s)) return 'done';
  if (/\bstarted\b|\bstarting\b|\bworking on\b|\bon it\b|\bin progress\b|เริ่ม(ทำ)?แล้ว|กำลังทำ/.test(s)) return 'start';
  return null;
}

// ---- is this a plain update of the sender's own task? --------------------------
// The 1:1 shortcut (no AI) is only for "slides done" / "push to monday" / "blocked, waiting for
// Best". Questions, other people's tasks, things to add and long messages go to the AI.
const QUESTION = /[?？]|^(?:(?:hey|hi|so|and|ok(?:ay)?|please|pls|delta)[\s,]+)*(?:why|who|whom|whose|what|when|where|which|how|is|are|was|were|has|have|had|do|does|did|can|could|will|would|should|shall|may|any(?:one|body)?|tell|show|list|explain)\b(?!['’]t)|\bhow come\b|\bwhat happened\b|ทำไม|ใคร|เมื่อไ[หร]|อะไร|ไหม|มั้ย|หรือยัง|รึยัง|หรือเปล่า|ยังไง/i;
/** A question (a "?", a question word first, or Thai หรือยัง / ไหม / เมื่อไหร่ …): asked, never an order to change something. */
export const isQuestion = (text) => QUESTION.test(clean(text));
/**
 * A polite request phrased as a question ("can you move the flyer to Friday?", "could you mark it
 * done"): an order, not a question. "can you tell me / check if …" stays a question.
 */
const POLITE = /^(?:(?:hey|hi|so|and|ok(?:ay)?|please|pls|delta|@delta)[\s,]+)*(?:(?:can|could|would|will)\s+(?:you|u|someone|somebody|anyone|we|i)|would you mind)\b(?!\s+(?:please\s+)?(?:tell|check|say|confirm|see|let me know)\b)/i;
export const asksOnly = (text) => isQuestion(text) && !POLITE.test(clean(text));
const ADD_OR_HAND_OVER = /^(?:(?:please|pls|let'?s|we|i|to)\s+)*(?:make|add|plan|create|set\s?up|schedule|book|arrange|organi[sz]e|new|record|log|save|write|remember|remind|meeting|class|decision|milestone|notes?|appointment|give|assign|reassign|hand|pass|transfer)\b|^(?:นัด|ประชุม|เพิ่ม|จด|โน้ต|บันทึก|มอบ|ฝาก)/i;
const POSSESSIVE = /(?<![\p{L}\d])(?!(?:it|that|this|there|here|what|who|he|she|let|everything|all|one)['’]s)\p{L}[\p{L}\d]*['’]s(?![\p{L}])|ของ/iu;
const BLOCK_WORD = /\bblocked\b|\bstuck\b|\bwaiting (?:for|on)\b|ติด(?!ต่อ|ตั้ง|ตาม)/i;
const FILLER = new Set([
  "i'm", 'im', 'am', 'all', 'still', 'got', 'get', 'yes', 'yep', 'yeah', 'ok', 'okay', 'hey', 'hi', "it's", 'its', 'this', 'that', 'one',
  'a', 'an', 'and', 'so', 'well', 'oh', 'yet', 'been', 'be', 'was', 'were', 'are', 'me', 'we', 'our', 'for', 'on', 'in', 'at', 'by', 'of',
  'with', 'will', 'need', 'more', 'time', 'day', 'days', 'week', 'weeks', 'month', 'end', 'today', 'tomorrow', 'tonight', 'coming', 'mark',
  'marked', 'set', 'as', 'up', 'from', 'due', 'date', 'deadline', 'extend', 'extended', 'unblocked', 'resolved', 'no', 'longer',
  'everything', 'delta', 'thanks', 'thank', 'you', 'am', 'pm', 'th', 'st', 'nd', 'rd', 'again', 'too', 'also', 'finally', 'weekend',
  'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'sept', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
]);

/**
 * A plain update of the sender's own task, or null (then the AI reads the message).
 *   { action, words }   words = what is left that could name the task ([] for "done", "push to monday",
 *                       "blocked, waiting for Best": then only a single open task can be meant)
 * `others` = nicknames and aliases of the other members: a message that names one of them is about
 * their work ("Kiak finished the flyer", "mark Best's plan done"), except in a blocker's reason.
 */
export function ownUpdate(text, { others = [] } = {}) {
  const raw = clean(text);
  const action = detectUpdate(raw);
  if (!action) return null;
  if (raw.length > 120 || raw.split(' ').length > 16) return null;
  if (QUESTION.test(raw) || ADD_OR_HAND_OVER.test(raw)) return null;
  // "blocked, waiting for Best's price list": what follows the block word is the reason, not the task.
  const cut = action === 'blocked' ? BLOCK_WORD.exec(raw) : null;
  const part = cut ? raw.slice(0, cut.index) : raw;
  if (POSSESSIVE.test(part)) return null;
  const names = others.map((n) => String(n || '').trim()).filter(Boolean).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (names.length && new RegExp(`(?<![\\p{L}\\d])@?(?:${names.join('|')})(?![\\p{L}\\d])`, 'iu').test(part)) return null;
  const words = part.toLowerCase().replace(STOP, ' ').split(/[^\p{L}\p{M}\p{N}'’]+/u)
    .map((w) => w.replace(/^['’]+|['’]+$/g, ''))
    .filter((w) => w.length >= 2 && !/^\d+$/.test(w) && !FILLER.has(w));
  return { action, words };
}
/** Does every word that is left belong to this task's title? ("pricing meeting" is not the task "Pricing sheet") */
export function namesTask(words, task) {
  const title = normName(task.title);
  return words.every((w) => title.includes(normName(w)));
}

const STOP = /\b(done|finished|completed?|submitted|sent|postponed?|push(ed)?|move(d)?|to|back|until|next|delay(ed)?|reschedule|blocked|stuck|waiting (for|on)|started|starting|working on|on it|in progress|already|please|the|is|it|my|i|have|has|just|now|task)\b|เสร็จแล้ว|เสร็จ|เลื่อน|ติด|แล้ว|ครับ|ค่ะ|นะ|งาน/g;

/** Which of `tasks` the text is about. Returns matching tasks, best first. */
export function matchTasks(text, tasks) {
  const s = normName(text);
  const scored = tasks.map((task) => {
    const title = normName(task.title);
    let score = 0;
    if (title && s.includes(title)) score = 100 + title.length;
    else {
      const rest = normName(String(text).toLowerCase().replace(STOP, ' '));
      if (rest.length >= 3 && title.includes(rest)) score = 80 + rest.length;
      for (const w of String(task.title).toLowerCase().split(/[\s,/()-]+/)) {
        if (w.length >= 3 && s.includes(normName(w))) score = Math.max(score, 10 + w.length);
      }
    }
    return { task, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  const top = scored[0].score;
  return scored.filter((x) => x.score >= top - 3).map((x) => x.task);
}

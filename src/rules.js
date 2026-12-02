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
 */
export function parsePay(s) {
  const m = /^(?:pay|tutor pay|calc(?:ulate)? pay)\b(.*)$/.exec(s);
  if (!m) return null;
  let rest = m[1].replace(/,/g, '');
  const take = (re) => { const x = re.exec(rest); if (!x) return null; rest = rest.replace(x[0], ' '); return Number(x[1]); };
  let students = take(/(\d+)\s*(?:students?|ppl|people|kids|learners)\b/);
  let hours = take(/(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)\b/);
  let price = take(/(?:thb|฿|price|at|@)\s*(\d+(?:\.\d+)?)/) ?? take(/(\d+(?:\.\d+)?)\s*(?:thb|baht|฿|\/h|per\b)/);
  // Unlabelled numbers fill the gaps in order: students, hours, price.
  const bare = rest.match(/\d+(?:\.\d+)?/g)?.map(Number) || [];
  if (students == null && bare.length) students = bare.shift();
  if (hours == null && bare.length) hours = bare.shift();
  if (price == null && bare.length) price = bare.shift();
  return { students, hours, price };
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
const QUESTION = /[?？]|^(?:(?:hey|hi|so|and|ok(?:ay)?|please|pls|delta)[\s,]+)*(?:why|who|whom|whose|what|when|where|which|how|is|are|was|were|do|does|did|can|could|will|would|should|shall|may|any(?:one|body)?|tell|show|list|explain)\b|\bhow come\b|\bwhat happened\b|ทำไม|ใคร|เมื่อไ[หร]|อะไร|ไหม|มั้ย|หรือยัง|รึยัง|หรือเปล่า|ยังไง/i;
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

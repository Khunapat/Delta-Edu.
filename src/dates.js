// Day-level dates for tasks and classes: keys are 'YYYY-MM-DD' in the team's time zone.
// parseDate() reads English ("friday", "next fri", "tomorrow", "20/11", "20 Nov",
// "in 3 days") and Thai ("ศุกร์หน้า", "พรุ่งนี้", "20 พ.ย.") and never guesses:
// "next week" (Friday or Sunday?) comes back as a question with options, and so does a day
// that has just passed this year ("1 Dec" typed on 2 Dec): it is asked, never moved to next year.
// Everything the bot shows is English: "Fri 20 Nov", "in 3 days".

const pad = (n) => String(n).padStart(2, '0');
const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
export const arabic = (s) => String(s).replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)));

export function makeKey(y, m, d) { return `${y}-${pad(m)}-${pad(d)}`; }
export function isDayKey(k) { return typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k) && !Number.isNaN(Date.parse(k + 'T00:00:00Z')); }
function utc(k) { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); }
function fromUtc(ms) { const d = new Date(ms); return makeKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); }
export function addDays(k, n) { return fromUtc(utc(k) + n * 86400000); }
/** b - a in whole days. */
export function diffDays(a, b) { return Math.round((utc(b) - utc(a)) / 86400000); }
/** 0 = Sunday ... 6 = Saturday */
export function dow(k) { return new Date(utc(k)).getUTCDay(); }
/** Monday of the week containing k. */
export function weekStart(k) { return addDays(k, -((dow(k) + 6) % 7)); }
export function daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

export function todayKey(timeZone = 'Asia/Bangkok', now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
/** Hour 0-23 and weekday in the given zone. */
export function zonedClock(timeZone = 'Asia/Bangkok', now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hour: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { hour: Number(parts.hour), weekday: wd };
}

/**
 * Accepts what people (or Sheets) put in a date cell: 2026-11-20, 20/11/2026,
 * 20/11/2569 (Buddhist year), 20-11-2026. Returns a key or ''.
 */
export function normalizeDate(v) {
  if (v === null || v === undefined) return '';
  const s = arabic(String(v)).trim();
  if (!s) return '';
  if (isDayKey(s)) return s;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) { const k = makeKey(+m[1], +m[2], +m[3]); return isDayKey(k) ? k : ''; }
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s);
  if (m) {
    let y = +m[3];
    if (y < 100) y += y > 50 ? 2500 : 2000;
    if (y > 2400) y -= 543;
    const k = makeKey(y, +m[2], +m[1]);
    return validDate(y, +m[2], +m[1]) ? k : '';
  }
  return '';
}
function validDate(y, m, d) { return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m); }

const EN_DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const EN_DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EN_MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TH_MON_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const TH_MON_FULL = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
const EN_MON = ['january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'sept', 'october', 'november', 'december',
  'jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const enMonth = (w) => ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(w.slice(0, 3)) + 1;

/** "Fri 20 Nov" (adds the year when it is not this year: "Mon 4 Jan 2027"). */
export function formatDay(k, today) {
  if (!isDayKey(k)) return '';
  const [y, m, d] = k.split('-').map(Number);
  const base = `${EN_DOW_SHORT[dow(k)]} ${d} ${EN_MON_SHORT[m - 1]}`;
  const thisYear = today ? Number(today.slice(0, 4)) : y;
  return y === thisYear ? base : `${base} ${y}`;
}
export function weekdayName(k) { return EN_DOW[dow(k)]; }

/** "today", "tomorrow", "in 3 days", "1 day late", "4 days late" for diff = due - today. */
export function relDays(n) {
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return '1 day late';
  return n > 1 ? `in ${n} days` : `${-n} days late`;
}

// ---- parsing ---------------------------------------------------------------

const WEEKDAYS = [
  // longest spellings first so "พฤหัสบดี" wins over "พฤหัส"
  ['พฤหัสบดี', 4], ['พฤหัส', 4], ['อาทิตย์', 0], ['จันทร์', 1], ['อังคาร', 2], ['พุธ', 3], ['ศุกร์', 5], ['เสาร์', 6],
  ['sunday', 0], ['monday', 1], ['tuesday', 2], ['wednesday', 3], ['thursday', 4], ['friday', 5], ['saturday', 6],
  // No "sat": it is the SAT exam far more often than Saturday here ("saturday" works).
  ['sun', 0], ['mon', 1], ['tue', 2], ['wed', 3], ['thu', 4], ['fri', 5],
];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MONTH_WORDS = [
  ...TH_MON_FULL.map((w, i) => [w, i + 1]),
  ...TH_MON_SHORT.map((w, i) => [w, i + 1]),
  ...TH_MON_SHORT.map((w, i) => [w.replace(/\./g, ''), i + 1]),
  ...EN_MON.map((w) => [w, enMonth(w)]),
].sort((a, b) => b[0].length - a[0].length);
const MONTH_RE = MONTH_WORDS.map(([w]) => esc(w)).join('|');

/**
 * Next date (on or after today) with day d of month m; year optional: { date, passed }.
 * `passed` = this year's day when it is already behind today (so the date is next year's).
 */
function dayMonth(today, d, m, y) {
  if (y) {
    if (y < 100) { const now = Number(today.slice(0, 4)); y = [2000 + y, 1957 + y].find((v) => v >= now - 1 && v <= now + 10) || 2000 + y; } // "20/11/69" = 2569
    if (y > 2400) y -= 543;
    return validDate(y, m, d) ? { date: makeKey(y, m, d), passed: '' } : null;
  }
  let yr = Number(today.slice(0, 4));
  let passed = '';
  for (let i = 0; i < 2; i++, yr++) {
    if (validDate(yr, m, d)) {
      const k = makeKey(yr, m, d);
      if (k >= today) return { date: k, passed };
      passed = k;
    }
  }
  return null;
}
/**
 * A day and month, read. Without a year, when this year's day is behind us and nearer than the
 * coming one ("1 Dec" typed on 2 Dec), it is asked, never moved to next year:
 *   { ambiguous: true, passed, word, options: [{ date: next year's, label: 'Yes, 1 Dec 2027' }] }
 * Every caller already asks on `ambiguous`, so nobody gets a date by accident. A day early next
 * year typed late this year ("10 Jan" in December) is the coming one: { date, word }. A written
 * year is always taken as written.
 */
function dayOrAsk(r, word, today) {
  if (!r) return null;
  if (r.passed && diffDays(r.passed, today) < diffDays(today, r.date)) {
    return { ambiguous: true, passed: r.passed, word, options: [{ date: r.date, label: `Yes, ${dayMonthYear(r.date)}` }] };
  }
  return { date: r.date, word };
}
/**
 * Two digits after "3 Dec": the year they stand for, or 0 when they are not a year. A year only when
 *   - it is near (last year to ten years ahead; "69" is the Buddhist 2569), and
 *   - nothing after it makes it a time or a count: the end, punctuation, or a word like "at" / "from"
 *     may follow; "am", "โมง" or any other word ("slides", "min", "copies") may not.
 */
function shortYear(yy, today, rest) {
  const now = Number(today.slice(0, 4));
  const y = [2000 + yy, 1957 + yy].find((v) => v >= now - 1 && v <= now + 10);
  if (!y) return 0;
  return /^\s*(?:$|[,;!?)\]]|\.(?!\d)|(?:at|on|from|until|till|to|and|or|for|with|about|by)(?![a-z])|ตอน|เวลา|ถึง)/.test(rest) ? y : 0;
}
/** "1 Dec 2027" */
export function dayMonthYear(k) { const [y, m, d] = k.split('-').map(Number); return `${d} ${EN_MON_SHORT[m - 1]} ${y}`; }
/**
 * The question for a day that is not clear: 'Which day is "next week"?', '1 Dec has passed. Do you
 * mean 1 Dec 2027?', or the question the caller wrote (`question`: "Which day: Fri 4 Dec or Mon 7 Dec?").
 */
export function dayQuestion(p) {
  if (p?.question) return p.question;
  if (p?.passed && p.options?.[0]?.date) return `${dayMonthYear(p.passed).replace(/ \d{4}$/, '')} has passed. Do you mean ${dayMonthYear(p.options[0].date)}?`;
  return `Which day is "${p?.word || ''}"?`;
}

/**
 * Words the AI says it copied from a message (a day, a time, a name) count only when they really
 * are in the message: '' when they are not, so the caller asks instead of trusting a guess.
 * Compared without case, spaces, punctuation and digit style ("9 pm" = "9PM", "10 ธ.ค." = "๑๐ ธค");
 * Latin words and numbers must stand alone ("fri" is not in "friend", "9 pm" not in "19 pm").
 * Returns the AI's words plus what the message has right around them, so a shortened copy can't
 * change the day: "friday" copied from "next friday" -> "next friday", "5 Jan" from "5 Jan 2028"
 * -> "5 Jan 2028", "tomorrow" from "the day after tomorrow" -> "day after tomorrow", "Friday"
 * from "Friday next week" -> "Friday next week".
 */
export function saidIn(words, message) {
  const norm = (s) => arabic(String(s || '').normalize('NFKC')).toLowerCase().replace(/[\u200b-\u200d\ufeff]/g, '');
  const own = String(words || '').trim();
  const tokens = norm(own).match(/[\p{L}\p{M}]+|\p{N}+/gu);
  if (!tokens) return '';
  const gap = '[^\\p{L}\\p{M}\\p{N}]*';
  const re = new RegExp(
    '(?<pre>(?<![a-z0-9])(?:(?:next|this|coming|last|previous)\\s+|day\\s+after\\s+|(?:next|this)\\s+week(?:\'s)?\\s+(?:on\\s+)?|(?:an?|one|two|three|four|\\d+)\\s+weeks?\\s+(?:from|after)\\s+)+)?'
    + (/^[a-z0-9]/.test(tokens[0]) ? '(?<![a-z0-9])' : '') + tokens.map(esc).join(gap) + (/[a-z0-9]$/.test(tokens.at(-1)) ? '(?![a-z0-9])' : '')
    + '(?<post>(?:นี้|หน้า|ถัดไป|ที่แล้ว|ที่ผ่านมา)?(?:\\s+(?:of\\s+)?(?:next|this)\\s+week(?![a-z])|\\s+after\\s+next(?![a-z]))?(?:,?\\s*(?:20|25)\\d{2}(?![\\d:])|/\\d{2,4}(?![\\d:/]))?)', 'u');
  const m = re.exec(norm(message));
  return m ? `${m.groups.pre || ''}${own}${m.groups.post || ''}` : '';
}

const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const NUMBER_RE = NUMBER_WORDS.join('|');
/** Lower case, Arabic digits, and "two weeks" / "a week" / "three days" with the number as a digit. */
function dayWords(text) {
  return arabic(String(text)).toLowerCase()
    .replace(new RegExp(`\\b(an?|${NUMBER_RE})(?=\\s+(?:days?|weeks?)\\b)`, 'g'), (w) => String(NUMBER_WORDS.indexOf(w) + 1 || 1));
}
/**
 * Do these words pin one day by themselves, and is `date` that day? Only words with one day number
 * ("the 20th", "20th of next month", "วันที่ 20") whose number is the day of `date`, and only inside
 * the calendar the AI was given. "next month", "soon", "asap", "mid December", "after the exam"
 * pin nothing: the AI's own date for them is a guess, so the caller asks for the day.
 */
export function pinsDay(words, date, today) {
  if (!isDayKey(date) || !isDayKey(today) || date < today || diffDays(today, date) > 62) return false;
  const s = arabic(String(words || '')).toLowerCase();
  const nums = [...s.matchAll(/(?<![\d:./-])(\d{1,2})(?:st|nd|rd|th)?(?![\d:./-]|\s*(?:days?|weeks?|months?|years?|hours?|hrs?|mins?|minutes?|[ap]\.?m\b|วัน|สัปดาห์|อาทิตย์|เดือน|ปี|โมง|ทุ่ม|น\.|นาฬิกา))/g)];
  return nums.length === 1 && Number(nums[0][1]) === Number(date.slice(8));
}

function nextWeekday(today, wd) {
  // on or after today
  return addDays(today, (wd - dow(today) + 7) % 7);
}

/**
 * Find the first date phrase in `text`.
 *   { date: 'YYYY-MM-DD', word }
 *   { ambiguous: true, word, options: [{ date, label }] }            "next week"
 *   { ambiguous: true, passed, word, options: [{ date, label }] }    a day that just passed this year
 *   null
 */
export function parseThaiDate(text, today) {
  if (!text) return null;
  const s = dayWords(text);
  let m;

  if ((m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) {
    const k = makeKey(+m[1], +m[2], +m[3]);
    return isDayKey(k) && validDate(+m[1], +m[2], +m[3]) ? { date: k, word: m[0] } : null;
  }
  if ((m = /\b(this|next) weekend\b/.exec(s))) {
    const sat = addDays(weekStart(today), m[1] === 'next' ? 12 : 5);
    return { ambiguous: true, word: m[0], options: [sat, addDays(sat, 1)].filter((d) => d >= today).map((d) => ({ date: d, label: `${weekdayName(d)} · ${formatDay(d, today)}` })) };
  }
  if ((m = /(?:^|[^\d])(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![\d])/.exec(s))) {
    const k = dayOrAsk(dayMonth(today, +m[1], +m[2], m[3] ? +m[3] : 0), m[0].trim(), today);
    if (k) return k;
  }
  // "10 Dec", "10th December", "10 of December", "20 พ.ย."
  // A year after the month: four digits (20xx, or 25xx Buddhist), or two digits only when they can
  // be nothing else: "3 Dec 10 am", "3 Dec 19.00", "5 Dec 20 slides", "3 Dec 30 min" have no year.
  const reDm = new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${MONTH_RE})(?![a-z])(?:\\s*((?:20|25)\\d{2}(?!\\d)|\\d{2}(?![\\d:])(?!\\.\\d)))?`);
  if ((m = reDm.exec(s))) {
    const mon = MONTH_WORDS.find(([w]) => w === m[2])?.[1];
    let year = m[3] ? +m[3] : 0;
    let word = m[0];
    if (m[3]?.length === 2) {
      year = shortYear(+m[3], today, s.slice(m.index + m[0].length));
      if (!year) word = m[0].slice(0, -2).trimEnd();
    }
    const k = mon && dayOrAsk(dayMonth(today, +m[1], mon, year), word, today);
    if (k) return k;
  }
  const reMd = new RegExp(`\\b(${EN_MON.filter((w) => w !== 'may').join('|')})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s*((?:20|25)\\d{2})(?!\\d))?`);
  if ((m = reMd.exec(s))) {
    const k = dayOrAsk(dayMonth(today, +m[2], enMonth(m[1]), m[3] ? +m[3] : 0), m[0], today);
    if (k) return k;
  }

  if ((m = /(\d+)\s+(day|week)s?\s+from\s+(today|now|tomorrow)\b/.exec(s))) {
    return { date: addDays(today, Number(m[1]) * (m[2] === 'week' ? 7 : 1) + (m[3] === 'tomorrow' ? 1 : 0)), word: m[0] };
  }
  // Past days stay in the past ("yesterday", "3 days ago", "last friday" below): callers ask for another day.
  if ((m = /เมื่อวาน(?:นี้)?|\byesterday\b/.exec(s))) return { date: addDays(today, -1), word: m[0] };
  if ((m = /(\d+)\s+days?\s+ago\b|(\d+)\s*วัน(?:ที่แล้ว|ก่อน)/.exec(s))) return { date: addDays(today, -Number(m[1] ?? m[2])), word: m[0] };
  if ((m = /มะรืน(?:นี้)?|day after tomorrow/.exec(s))) return { date: addDays(today, 2), word: m[0] };
  if ((m = /พรุ่งนี้|พรุ่งนี|tomorrow/.exec(s))) return { date: addDays(today, 1), word: m[0] };
  if ((m = /วันนี้|คืนนี้|today|tonight/.exec(s))) return { date: today, word: m[0] };

  if ((m = /อีก\s*(\d+)\s*วัน|in\s+(\d+)\s+days?/.exec(s))) {
    return { date: addDays(today, Number(m[1] ?? m[2])), word: m[0] };
  }
  if ((m = /อีก\s*(\d+)\s*(?:สัปดาห์|อาทิตย์|week)|in\s+(\d+)\s+weeks?/.exec(s))) {
    return { date: addDays(today, 7 * Number(m[1] ?? m[2])), word: m[0] };
  }
  if ((m = /สิ้นเดือน(หน้า)?|end of (?:the )?(next )?month/.exec(s))) {
    let [y, mo] = today.split('-').map(Number);
    if (m[1] || m[2]) { mo += 1; if (mo > 12) { mo = 1; y += 1; } }
    return { date: makeKey(y, mo, daysInMonth(y, mo)), word: m[0] };
  }

  // A weekday of a named week is one day: "Friday next week", "Friday of this week", "next week on Friday".
  const EN_WD = WEEKDAYS.filter(([w]) => /^[a-z]/.test(w));
  const WD_RE = EN_WD.map(([w]) => w).join('|');
  const wdNum = (w) => EN_WD.find(([n]) => n === w)[1];
  if ((m = new RegExp(`\\b(${WD_RE})\\s+(?:of\\s+)?(this|next)\\s+week\\b|\\b(this|next)\\s+week(?:'s)?\\s+(?:on\\s+)?(${WD_RE})\\b`).exec(s))) {
    const mon = addDays(weekStart(today), (m[2] || m[3]) === 'next' ? 7 : 0);
    return { date: addDays(mon, (wdNum(m[1] || m[4]) + 6) % 7), word: m[0] };
  }
  // "a week from Friday", "2 weeks after Monday": counted from the coming one.
  if ((m = new RegExp(`(\\d+)\\s+weeks?\\s+(?:from|after)\\s+(${WD_RE})\\b`).exec(s))) {
    return { date: addDays(nextWeekday(today, wdNum(m[2])), 7 * Number(m[1])), word: m[0] };
  }
  // "Friday after next": people mean different Fridays by it, so it is asked.
  if ((m = new RegExp(`\\b(${WD_RE})\\s+after\\s+next\\b`).exec(s))) {
    const first = nextWeekday(today, wdNum(m[1]));
    return { ambiguous: true, word: m[0], options: [7, 14].map((n) => addDays(first, n)).map((d) => ({ date: d, label: formatDay(d, today) })) };
  }

  // "อาทิตย์หน้า" / "สัปดาห์หน้า" without "วัน": next Sunday, or sometime next week?
  if ((m = /(?<!วัน)(?:อาทิตย์|สัปดาห์)(นี้|หน้า)|(this|next) week(?!end)/.exec(s))) {
    const next = (m[1] || m[2]) === 'หน้า' || m[2] === 'next';
    const mon = addDays(weekStart(today), next ? 7 : 0);
    const fri = addDays(mon, 4);
    const sun = addDays(mon, 6);
    const options = [{ date: fri, label: `Friday · ${formatDay(fri, today)}` }];
    if (/อาทิตย์/.test(m[0])) options.unshift({ date: sun, label: `Sunday · ${formatDay(sun, today)}` });
    else options.push({ date: sun, label: `End of week · ${formatDay(sun, today)}` });
    return { ambiguous: true, word: m[0], options: options.filter((o) => o.date >= today) };
  }

  for (const [name, wd] of WEEKDAYS) {
    const isEn = /^[a-z]/.test(name);
    const re = isEn
      ? new RegExp(`(next\\s+|this\\s+|coming\\s+|last\\s+|previous\\s+)?\\b${name}\\b`)
      : new RegExp(`(?:วัน)?${name}(นี้|หน้า|ถัดไป|ที่แล้ว|ที่ผ่านมา)?`);
    if ((m = re.exec(s))) {
      const mod = m[1]?.trim();
      let k;
      if (mod === 'หน้า' || mod === 'ถัดไป' || mod === 'next') {
        k = addDays(addDays(weekStart(today), 7), (wd + 6) % 7);
      } else if (mod === 'last' || mod === 'previous' || mod === 'ที่แล้ว' || mod === 'ที่ผ่านมา') {
        k = addDays(today, -(((dow(today) - wd + 7) % 7) || 7)); // the one before today
      } else {
        k = nextWeekday(today, wd);
      }
      return { date: k, word: m[0].trim() };
    }
  }
  return null;
}

/** Same parser, English name. */
export const parseDate = parseThaiDate;

/**
 * A day found in a whole message (when the AI copied no date words). It counts only when the words
 * clearly say when: after on / by / from / until, right before a clock time, or at the start or end
 * of the message. "the Monday post" and "today's feedback" are topics, not days: null, so the bot asks.
 */
export function parseDateInMessage(text, today) {
  const p = parseThaiDate(text, today);
  if (!p) return null;
  const s = dayWords(text);
  const word = p.word.trim();
  const at = s.indexOf(word);
  if (at < 0) return null;
  const after = s.slice(at + word.length);
  if (/^['’]s?(?![a-z])/.test(after)) return null; // "today's class", "Monday's post"
  // "10-11 Dec": the words before the first day decide
  const before = s.slice(0, at).replace(/\d{1,2}(?:st|nd|rd|th)?\s*(?:-|–|—|to|until|till|ถึง)\s*$/, '');
  if (/^\s*$/.test(before) || /(?:\b(?:on|at|by|from|until|till|before|starting|due)\s+(?:the\s+)?|(?:วัน|ภายใน|ก่อน|ถึง|ตั้งแต่)\s*)$/.test(before)) return p;
  if (/^[\s.!,]*$/.test(after)) return p;
  // "next week at 9": a bare hour right after the day, at the end, still says when (the hour is asked).
  if (/^\s*(?:,|at|@|ตอน|เวลา)\s*\d{1,2}(?:[:.]\d{2})?[\s.!,]*$/.test(after)) return p;
  if (/^\s*(?:,|at|@|from|ตอน|เวลา)?\s*(?:\d{1,2}(?:[:.]\d{2})?\s*(?:[ap]\.?m\b|น\.|โมง|ทุ่ม|นาฬิกา)|\d{1,2}:\d{2}|noon\b|midday\b|midnight\b|เที่ยง|บ่าย|ตี\s*\d)/.test(after)) return p;
  return null;
}

// "not Monday", "instead of Monday", "except Monday", "no Monday", "ไม่ใช่วันจันทร์": the day is the one NOT meant.
// Also "any day but Monday", "without / skip / avoid Monday", "Kiak can't do Monday".
const NEGATED = /(?<![\p{L}\p{M}\d])(?:not|instead\s+of|except(?:\s+for)?|rather\s+than|no|without|skip|avoid|(?:any\s*(?:day|time|one)|every\s*day|anything|all)\s+but|(?:can['’]?t|cannot|can\s+not)\s+(?:do|make))\s+(?:on\s+|the\s+|at\s+)?|ไม่ใช่\s*|ไม่เอา\s*/giu;
// After a day or a time: "Monday doesn't work", "Monday is out", "7 pm is no good", "วันจันทร์ไม่ได้".
const NEGATED_AFTER = /^\s*(?:(?:(?:doesn|don|didn|won|wouldn)['’]?t|(?:does|do|will|would)\s+not)\s+work(?:\s+for\s+\S+)?|(?:is|are)\s+(?:out|bad|full|busy|no\s+good|not\s+(?:ok|okay|good|possible))|(?:is|are)n['’]t\s+(?:ok|okay|good|possible)|no\s+good|not\s+possible)(?![\p{L}\p{M}])|^\s*(?:ไม่ได้|ไม่สะดวก|ไม่ว่าง)/iu;
const DAY_TAIL = 25;
/** The day phrase that starts `s` (cut at punctuation), or null. */
function dayAtStart(s, today) {
  let tail = s.slice(0, DAY_TAIL).split(/[,;!?]|\.(?!\d)/)[0];
  // The parser takes the first kind of day it knows, not the first one written ("friday or monday"
  // reads Monday): shorten the words from the end until the day found is the one at the start.
  for (let n = 0; n < 6 && tail.trim(); n++) {
    const p = parseThaiDate(tail, today);
    if (!p) return null;
    if (p.word && tail.startsWith(p.word.trim())) return p;
    const cut = tail.trimEnd().search(/\s\S*$/);
    if (cut <= 0) return null;
    tail = tail.slice(0, cut);
  }
  return null;
}
/** Lower case and Arabic digits, same length as the text when it can be (so positions match). */
function sameLength(text) {
  const low = arabic(String(text || '')).toLowerCase();
  return low.length === String(text || '').length ? low : null;
}
/**
 * The message with every negated day blanked out (same length): "on Friday, not Monday" ->
 * "on Friday,           ". A day the sender says is NOT meant never counts, whoever copied it.
 */
export function unsaidDays(text, today = '2000-01-03') {
  const src = String(text || '');
  const low = sameLength(src) ?? arabic(src).toLowerCase();
  let out = sameLength(src) ? src : low;
  for (const m of low.matchAll(NEGATED)) {
    const end = m.index + m[0].length;
    const p = dayAtStart(low.slice(end), today);
    if (!p) continue;
    const to = end + p.word.trim().length;
    out = out.slice(0, m.index) + ' '.repeat(to - m.index) + out.slice(to);
  }
  // "<day> doesn't work", "<day> is out", "วันจันทร์ไม่ได้": the day before it is not meant either.
  if (/work|out|bad|full|busy|good|possible|ok|ไม่ได้|ไม่สะดวก|ไม่ว่าง/i.test(low)) {
    for (let i = 0; i < Math.min(low.length, 2000); i++) {
      if (!/[฀-๿]/.test(low[i]) && (!/[a-z0-9]/.test(low[i]) || /[a-z0-9]/.test(low[i - 1] || ''))) continue;
      const p = dayAtStart(low.slice(i), today);
      if (!p) continue;
      const to = i + p.word.trim().length;
      const neg = NEGATED_AFTER.exec(low.slice(to));
      if (neg) out = out.slice(0, i) + ' '.repeat(to + neg[0].length - i) + out.slice(to + neg[0].length);
      i = to - 1;
    }
  }
  return out;
}
/**
 * The message with every clock time it rules out blanked (same length): "on Friday, not at 7 pm",
 * "7 pm doesn't work", "except 9 pm". A time the sender says is NOT meant never counts.
 */
export function unsaidTimes(text) {
  const src = String(text || '');
  const low = sameLength(src);
  if (!low) return src;
  let out = src;
  for (const f of joinedSpans(low)) {
    const before = low.slice(0, f.from);
    const neg = /(?<![\p{L}\p{M}\d])(?:not|instead\s+of|except(?:\s+for)?|rather\s+than|no|without|skip|avoid|(?:any\s*time|anything)\s+but|(?:can['’]?t|cannot|can\s+not)\s+(?:do|make))\s+(?:at\s+|the\s+)?$|ไม่ใช่\s*$|ไม่เอา\s*$/iu.exec(before);
    const after = NEGATED_AFTER.exec(low.slice(f.to));
    if (neg) out = out.slice(0, neg.index) + ' '.repeat(f.to - neg.index) + out.slice(f.to);
    else if (after) out = out.slice(0, f.from) + ' '.repeat(f.to + after[0].length - f.from) + out.slice(f.to + after[0].length);
  }
  return out;
}
/**
 * Every different day a message names (negated days left out first by the caller), in the order
 * written: [{ date, word }] (a day that needs asking: { ambiguous, word, options }). Not counted:
 * a possessive ("Monday's post") or "the <weekday> <thing>" ("the Monday post"): those are topics.
 */
export function dayMentions(text, today) {
  const s = String(text || '').slice(0, 600);
  const low = arabic(s).toLowerCase();
  const out = [];
  for (let i = 0; i < low.length; i++) {
    const ch = low[i];
    const thai = /[฀-๿]/.test(ch);
    if (!thai && (!/[a-z0-9]/.test(ch) || /[a-z0-9]/.test(low[i - 1] || ''))) continue;
    const p = dayAtStart(low.slice(i), today);
    if (!p) continue;
    const word = p.word.trim();
    const before = low.slice(0, i); const after = low.slice(i + word.length);
    const topic = /^['’]s?(?![a-z])/.test(after)
      || (/\bthe\s+$/.test(before) && /^[a-z]+$/.test(word) && /^\s+[a-z]/.test(after) && !/^\s+(?:at|on|from|to|until|morning|afternoon|evening|night|next|this)\b/.test(after));
    if (!topic) {
      const key = p.date || `?${word}`;
      if (!out.some((x) => (x.date || `?${x.word}`) === key)) out.push(p.date ? { date: p.date, word } : { ...p, word });
    }
    i += word.length - 1;
  }
  return out;
}
/**
 * "Which day: Fri 4 Dec or Mon 7 Dec?" with those days as options, when a message names two or
 * more different days (null otherwise). Days that have passed are left out of the buttons; `skip`:
 * days that are no choice (a task's current due day when it is moved).
 */
export function whichOfDays(text, today, { skip = [] } = {}) {
  const days = dayMentions(text, today).filter((d) => d.date && !skip.includes(d.date));
  if (days.length < 2) return null;
  const labels = days.map((d) => formatDay(d.date, today));
  return {
    ambiguous: true, word: days.map((d) => d.word).join(' / ').slice(0, 30),
    question: `Which day: ${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}?`,
    options: days.filter((d) => d.date >= today).slice(0, 4).map((d) => ({ date: d.date, label: formatDay(d.date, today) })),
  };
}

/**
 * The days a history question is about, read by our own parser ({ from, to, label } in day keys,
 * Bangkok days), or null when it names none: "today", "yesterday", "this week", "last week", or a
 * day where it says when ("on 1 Dec", "last Friday"; a weekday means the latest one up to today).
 * "the Monday post" is a topic, not a day.
 */
export function historyRange(text, today) {
  const s = arabic(String(text || '')).toLowerCase();
  // Where it says when, not a due day: "moved the flyer to today", "the task due today", "moved it
  // from yesterday" name the task's day (the same rule as the weekday branch below).
  const find = (re) => {
    for (const m of s.matchAll(new RegExp(re.source, 'g'))) {
      if (/^['’]s?(?![a-z])/.test(s.slice(m.index + m[0].length))) continue;
      if (/\b(?:to|into|until|till|from|due|by|for|before|after)\s+(?:the\s+)?$|(?:เป็น|ถึง|ภายใน|จาก)\s*$/.test(s.slice(0, m.index))) continue;
      return true;
    }
    return false;
  };
  if (find(/\b(?:today|tonight)\b|วันนี้/)) return { from: today, to: today, label: 'today' };
  if (find(/\byesterday\b|เมื่อวาน/)) { const y = addDays(today, -1); return { from: y, to: y, label: 'yesterday' }; }
  if (find(/\bthis week\b|(?:สัปดาห์|อาทิตย์)นี้/)) return { from: weekStart(today), to: today, label: 'this week' };
  if (find(/\blast week\b|(?:สัปดาห์|อาทิตย์)(?:ที่แล้ว|ก่อน)/)) { const mon = addDays(weekStart(today), -7); return { from: mon, to: addDays(mon, 6), label: 'last week' }; }
  // A day only where it says when the thing happened: "on 1 Dec", "since Monday", "last Friday".
  // "who moved the SAT plan to Friday" names the new due day, not when it was moved.
  for (const p of dayMentions(s, today)) {
    const at = s.indexOf(p.word);
    const before = at >= 0 ? s.slice(0, at) : '';
    const since = /\bsince\s+(?:the\s+)?$|ตั้งแต่\s*$/.test(before);
    if (!since && !/\bon\s+(?:the\s+)?$|เมื่อ\s*(?:วัน)?$/.test(before) && !/^(?:last|previous)\s|ที่แล้ว$|ที่ผ่านมา$/.test(p.word)) continue;
    let d = p.passed || p.date || '';
    if (d > today) d = parseThaiDate(p.word, addDays(today, -6))?.date || '';
    if (!isDayKey(d) || d > today) continue;
    return since ? { from: d, to: today, label: `since ${formatDay(d, today)}` } : { from: d, to: d, label: `on ${formatDay(d, today)}` };
  }
  return null;
}

/**
 * A day that directly follows "to / into / until / till" ("move it to friday", "shift it into next
 * week"), for a postpone whose day the AI did not copy. It is only ever OFFERED as a button on the
 * "which day?" question, never applied: "I am away Monday to Friday" has the same shape.
 */
export function parseDayAfterTo(text, today) {
  const s = dayWords(text || '');
  for (const m of s.matchAll(/(?<![\p{L}\p{M}\d])(?:to|into|until|till)\s+(?:the\s+)?|(?:ไปเป็น|ไปวัน|เป็นวัน|ไป|เป็น)\s*(?:วัน)?/gu)) {
    const tail = s.slice(m.index + m[0].length, m.index + m[0].length + 40);
    const p = parseThaiDate(tail, today);
    if (p?.word && tail.startsWith(p.word.trim())) return p;
  }
  return null;
}

// ---- times and ranges (meetings and classes typed in chat) ------------------

export function isTime(v) { return typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v); }
const hm = (h, m = 0) => (h >= 0 && h <= 23 && m >= 0 && m <= 59 ? `${pad(h)}:${pad(m)}` : '');
const to24 = (h, ap) => (h < 1 || h > 12 ? -1 : ap === 'a' ? h % 12 : (h % 12) + 12);

// Each reader: [regex, (match) => 'HH:MM' | ['HH:MM', 'HH:MM'] | '']. Earlier ones win where they overlap.
const TIME_READERS = [
  // "10 am-2 pm", "7.30pm-9pm", "7 pm to 9 pm": am/pm on both ends
  [/(?<![\d:./-])(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\.?\s*(?:-|–|—|to|until|till)\s*(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\b\.?/g, (m) => {
    const start = hm(to24(+m[1], m[3]), +(m[2] || 0));
    const end = hm(to24(+m[4], m[6]), +(m[5] || 0));
    return start && end ? [start, end] : '';
  }],
  // "9-11 pm", "9.30 to 11 pm": one am/pm for both ends
  [/(?<![\d:./-])(\d{1,2})(?:[:.](\d{2}))?\s*(?:-|–|—|to)\s*(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\b\.?/g, (m) => {
    const end = hm(to24(+m[3], m[5]), +(m[4] || 0));
    let start = hm(to24(+m[1], m[5]), +(m[2] || 0));
    if (start && end && start > end) start = hm(to24(+m[1], m[5] === 'p' ? 'a' : 'p'), +(m[2] || 0));
    return start && end && start < end ? [start, end] : '';
  }],
  // "9 pm", "9pm", "9.30 pm", "9:30 a.m."
  [/(?<![\d:./-])(\d{1,2})(?:[:.](\d{2}))?\s*([ap])\.?m\b\.?/g, (m) => hm(to24(+m[1], m[3]), +(m[2] || 0))],
  // "21:00", "9:30" (24-hour clock), "9.30 น."
  [/(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])/g, (m) => hm(+m[1], +m[2])],
  [/(?<![\d:./-])([01]?\d|2[0-3])\.([0-5]\d)\s*น\.?/g, (m) => hm(+m[1], +m[2])],
  [/\b(noon|midday)\b/g, () => '12:00'],
  [/\bmidnight\b/g, () => '00:00'],
  // Thai clock words
  [/เที่ยงคืน/g, () => '00:00'],
  [/เที่ยง(ครึ่ง)?/g, (m) => hm(12, m[1] ? 30 : 0)],
  [/ตี\s*(\d{1,2})\s*(ครึ่ง)?/g, (m) => (+m[1] >= 1 && +m[1] <= 5 ? hm(+m[1], m[2] ? 30 : 0) : '')],
  [/บ่าย\s*(\d)\s*(?:โมง)?\s*(ครึ่ง)?/g, (m) => (+m[1] >= 1 && +m[1] <= 6 ? hm(12 + +m[1], m[2] ? 30 : 0) : '')],
  [/บ่ายโมง\s*(ครึ่ง)?/g, (m) => hm(13, m[1] ? 30 : 0)],
  [/(\d{1,2})\s*ทุ่ม\s*(ครึ่ง)?/g, (m) => (+m[1] >= 1 && +m[1] <= 5 ? hm(18 + +m[1], m[2] ? 30 : 0) : +m[1] === 6 ? '00:00' : '')],
  [/ทุ่ม(?:นึง|หนึ่ง)?\s*(ครึ่ง)?/g, (m) => hm(19, m[1] ? 30 : 0)],
  [/(\d{1,2})\s*โมง\s*(เช้า|เย็น)?\s*(ครึ่ง)?/g, (m) => {
    const n = +m[1]; const min = m[3] ? 30 : 0;
    if (m[2] === 'เย็น') return n >= 1 && n <= 6 ? hm(12 + n, min) : '';
    if (m[2] === 'เช้า') return n >= 6 && n <= 11 ? hm(n, min) : n >= 1 && n <= 5 ? hm(n + 6, min) : '';
    return n >= 6 && n <= 11 ? hm(n, min) : n >= 1 && n <= 5 ? hm(12 + n, min) : '';
  }],
  [/(\d{1,2})\s*นาฬิกา/g, (m) => hm(+m[1], 0)],
];

/**
 * Every clock time in `text`, in the order written, as 'HH:MM' (24 h). Reads "9 pm", "9pm",
 * "9.30 pm", "21:00", "noon", "9-11 pm" and Thai "3 ทุ่ม", "บ่าย 2", "9 โมง". A bare number
 * ("at 9") is not a time: morning or evening is never guessed.
 */
export function parseTimes(text) {
  if (!text) return [];
  return timeSpans(clockWords(text)).flatMap((f) => f.times);
}
/** Lower case, Arabic digits, and a clock time in English words as digits: "nine pm" -> "9 pm", "nine thirty pm" -> "9:30 pm". */
function clockWords(text) {
  return arabic(String(text)).toLowerCase()
    .replace(new RegExp(`\\b(${NUMBER_RE})(\\s+(?:thirty|fifteen|forty[\\s-]five))?(?=\\s*[ap]\\.?m\\b)`, 'g'),
      (_, w, min) => `${NUMBER_WORDS.indexOf(w) + 1}${min ? (/thirty/.test(min) ? ':30' : /fifteen/.test(min) ? ':15' : ':45') : ''}`);
}
/** Every clock time in `s` with where it stands: [{ from, to, times }], in the order written. */
function timeSpans(s) {
  const found = [];
  for (const [re, read] of TIME_READERS) {
    re.lastIndex = 0;
    for (let m; (m = re.exec(s));) {
      const from = m.index; const to = m.index + m[0].length;
      if (found.some((f) => from < f.to && to > f.from)) continue;
      const v = read(m);
      if (v && v.length) found.push({ from, to, times: Array.isArray(v) ? v : [v] });
    }
  }
  return found.sort((a, b) => a.from - b.from);
}
/**
 * The clock time(s) of a whole message (when the AI copied no time words), like parseDateInMessage
 * for days: a time counts only where it says when: after at / @ / from … to, right after or right
 * before the day ("Friday 7 pm", "7 pm on Friday"), or at the start or end of the message.
 * "about the 7 pm class" and "moving the 9 pm session" are topics: [] so the bot asks "What time?".
 */
export function parseTimesInMessage(text, today, { kind = '' } = {}) {
  if (!text) return [];
  const s = clockWords(text);
  const words = (v) => v.trim().split(/\s+/).filter(Boolean);
  for (const f of joinedSpans(s)) {
    const before = s.slice(0, f.from); const after = s.slice(f.to);
    // "about the 7 pm class", "the 9 am session": the time names the topic, not when.
    if (isTopicTime(before, after, kind)) continue;
    if (/^\s*$/.test(before) || /^[\s.!,?]*$/.test(after)) return f.times;
    if (/(?:\b(?:at|around|starts?|starting|begins?|beginning)\s+|@\s*|ตอน\s*|เวลา\s*)$/.test(before)) return f.times;
    if (f.times.length > 1 && /\b(?:from|between)\s+$/.test(before)) return f.times;
    // Right after the day: "on Friday 7 pm", "10 Dec, 19:00", "พรุ่งนี้ 3 ทุ่ม".
    const left = words(before.replace(/[\s,]+$/, ''));
    for (let n = 1; n <= Math.min(4, left.length); n++) {
      const tail = left.slice(-n).join(' ');
      const p = parseThaiDate(tail, today);
      if (p?.word && tail.endsWith(p.word.trim())) return f.times;
    }
    // Right before the day: "7 pm on Friday", "9 pm tomorrow".
    const right = words(after.replace(/^[\s,]*(?:on\s+)?/, ''));
    for (let n = 1; n <= Math.min(4, right.length); n++) {
      const head = right.slice(0, n).join(' ');
      const p = parseThaiDate(head, today);
      if (p?.word && head.startsWith(p.word.trim())) return f.times;
    }
  }
  return [];
}
/** "19:00-21:00", "7 pm until 21:00": two times with a joiner between them are one span. */
function joinedSpans(s) {
  const spans = [];
  for (const f of timeSpans(s)) {
    const last = spans.at(-1);
    if (last && last.times.length === 1 && f.times.length === 1 && /^\s*(?:-|–|—|to|until|till|ถึง)\s*$/.test(s.slice(last.to, f.from))) { last.to = f.to; last.times.push(f.times[0]); } else spans.push({ ...f, times: [...f.times] });
  }
  return spans;
}
const TOPIC_NOUN = /^\s*(?:class(?:es)?|sessions?|lessons?|meetings?|slots?|groups?|courses?|calls?)(?![a-z])/;
const TOPIC_BEFORE = /(?:\b(?:about|regarding|re)\s+(?:the\s+)?|\bfor\s+the\s+|\bthe\s+)$/;
// "set up a 7 pm meeting", "plan the 9 pm session": for a meeting being added, that is its own time.
const MEETING_NOUN = /^\s*(?:meetings?|calls?|sessions?|syncs?|catch[\s-]?ups?|chats?)(?![a-z])/;
const PLAN_THE = /\b(?:plan|set\s*up|book|schedule|arrange|make|add|have|hold|organi[sz]e|put|create)\s+the\s+$/;
/**
 * A time that describes a topic, not when: directly followed by a noun ("the 7 pm class", "9 am
 * session") or after about / regarding / for the / the. For a class being added, "Friday 7 pm class"
 * is its own time: a class word after the time counts there unless the time follows about / the.
 * The same for a meeting being added: "a 7 pm meeting", "9 pm call", "plan the 9 pm session" (but
 * "about the 7 pm meeting" and "moving the 9 pm session" are topics).
 */
function isTopicTime(before, after, kind = '') {
  if (kind === 'meeting' && MEETING_NOUN.test(after) && !/\b(?:about|regarding|re|for)\s+(?:the\s+)?$/.test(before)
    && (!/\bthe\s+$/.test(before) || PLAN_THE.test(before))) return false;
  if (TOPIC_BEFORE.test(before)) return true;
  if (!TOPIC_NOUN.test(after)) return false;
  return !(kind === 'class' && /^\s*(?:class(?:es)?|sessions?|lessons?)(?![a-z])/.test(after));
}
/**
 * Are these time words (the AI's copy) in the message only as a topic ("about the 7 pm class")?
 * true when every place the message has that time is a topic; false when one says when, or when
 * the words are not found as a time at all (the caller's other checks decide then).
 */
export function timeSaidAsTopic(text, words, { kind = '' } = {}) {
  const want = parseTimes(words);
  if (!text || !want.length) return false;
  const s = clockWords(text);
  const hits = joinedSpans(s).filter((f) => f.times[0] === want[0]);
  return hits.length > 0 && hits.every((f) => isTopicTime(s.slice(0, f.from), s.slice(f.to), kind));
}
/** The first clock time in `text` as 'HH:MM', or '' when there is none (or it is unclear). */
export function parseTime(text) { return parseTimes(text)[0] || ''; }

const MORNING = /\bmorning\b|เช้า/;
const EVENING = /\b(?:afternoon|evening|tonight|night)\b|บ่าย|เย็น|ค่ำ|คืน/;
/** Do the words say which half of the day ("pm", "tonight", "in the morning", "ทุ่ม")? */
export function saysHalfOfDay(text) {
  const s = String(text || '').toLowerCase();
  return /\b[ap]\.?m\b|\bnoon\b|\bmidday\b|\bmidnight\b|ทุ่ม|โมง|เที่ยง/.test(s) || MORNING.test(s) || EVENING.test(s);
}
/** A clock time written in words that also says the half of the day ("nine pm", "สามทุ่ม"); not "in the evening". */
export function saysClockInWords(text) {
  const s = String(text || '').toLowerCase();
  return saysHalfOfDay(s) && (/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/.test(s) || /หนึ่ง|สอง|สาม|สี่|ห้า|หก|เจ็ด|แปด|เก้า|สิบ/.test(s));
}
/**
 * Short time words parseTimes could not read (the AI's time_text): "at 9", "9 tonight", "8 in the evening".
 *   { time }            the words carry the half of the day, or it is a 24-hour number ("at 15")
 *   { word, options }   a bare number: morning or evening is asked, never guessed ("at 9" -> 09:00 / 21:00)
 *   null                no single number we can read
 */
export function looseTime(text) {
  const s = arabic(String(text || '')).toLowerCase();
  if (/\b(?:hours?|hrs?|mins?|minutes?)\b|ชั่วโมง|นาที/.test(s)) return null; // a length, not a clock time
  const nums = [...s.matchAll(/(?<![\d:.])(\d{1,2})(?:[:.]([0-5]\d))?(?![\d:.])/g)];
  if (nums.length !== 1) return null;
  const h = Number(nums[0][1]); const min = Number(nums[0][2] || 0);
  if (h > 23) return null;
  if (h === 0 || h >= 13) return { time: hm(h, min) };
  const half = MORNING.test(s) ? 'a' : EVENING.test(s) ? 'p' : '';
  if (half && h <= 11) return { time: hm(to24(h, half), min) };
  return { word: String(text).trim(), options: h === 12 ? [hm(12, min), hm(0, min)] : [hm(h, min), hm(h + 12, min)] };
}
/** "21:30" -> "9:30 pm", "09:00" -> "9 am" (button labels). */
export function clock12(v) {
  if (!isTime(v)) return '';
  const h = Number(v.slice(0, 2)); const m = v.slice(3);
  return `${h % 12 || 12}${m === '00' ? '' : ':' + m} ${h < 12 ? 'am' : 'pm'}`;
}
/** The clock time now, 'HH:MM' in the team's time zone. */
export function clockNow(timeZone = 'Asia/Bangkok', now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.hour}:${p.minute}`;
}

/**
 * "from 10 Dec to 11 Dec", "10-11 Dec", "friday until sunday" -> { date, end } (end after date),
 * or null when the text is not clearly a range of two days.
 */
export function parseDateRange(text, today) {
  if (!text) return null;
  const s = arabic(String(text));
  const JOIN = /\s+(?:to|until|till|through|thru)\s+|\s*(?:–|—|ถึง)\s*|\s*-\s*/gi;
  for (let m; (m = JOIN.exec(s));) {
    const left = s.slice(0, m.index).trim();
    const right = s.slice(m.index + m[0].length).trim();
    if (!left || !right) continue;
    const b = parseThaiDate(right, today);
    if (!b?.date || right.toLowerCase().indexOf(b.word.trim()) > 4) continue; // the end date must come right after the joiner
    const a = parseThaiDate(left, today);
    let start = '';
    if (a?.date && left.toLowerCase().lastIndexOf(a.word.trim()) + a.word.trim().length >= left.length - 2) start = a.date;
    else {
      // "10-11 Dec": the first day borrows the month of the second
      const d = /(?:^|[^\d/.:-])(\d{1,2})(?:st|nd|rd|th)?$/.exec(left);
      const day = d ? Number(d[1]) : 0;
      if (day >= 1 && day < Number(b.date.slice(8)) && !/^\d{4}-/.test(b.word.trim())) start = b.date.slice(0, 8) + pad(day);
    }
    if (!start) continue;
    // The end is read again from the start day, so "28 Dec to 2 Jan" ends in January after it.
    const end = parseThaiDate(right, start)?.date || b.date;
    if (end > start && diffDays(start, end) <= 60) return { date: start, end };
  }
  return null;
}

/** "Wed 2 Dec 17:02" for a timestamp, in the team's time zone. */
export function formatStamp(iso, timeZone = 'Asia/Bangkok') {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.hour}:${p.minute}`;
}

/** "Thu 10 Dec to Fri 11 Dec · 21:00–22:00" for a meeting or class (parts that are missing are left out). */
export function formatWhen({ date = '', end = '', time = '', end_time = '' } = {}, today) {
  const day = isDayKey(date) ? formatDay(date, today) + (isDayKey(end) && end > date ? ` to ${formatDay(end, today)}` : '') : '';
  const clock = isTime(time) ? time + (isTime(end_time) && end_time > time ? `–${end_time}` : '') : '';
  return [day, clock].filter(Boolean).join(' · ');
}

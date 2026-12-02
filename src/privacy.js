// Phone numbers and emails never go to the AI and never appear in the team group.
// The masking is done at the two exits, not at each place that builds a text:
//   - every AI call:     Ai.extract (src/ai/index.js) passes the system text and every text part through scrub()
//   - every group send:  Line.reply / Line.push (src/line.js) pass the messages through maskForGroup()
// 1:1 chats, the Sheet and the board keep what was typed. Voice notes and photos can't be
// masked: they go to the AI as they are (see README).
// Emails, Thai phone numbers however they are grouped, and "+country" numbers. It does not know
// LINE ids or numbers spelled in words.

// Letters of any script on both sides of the @ ("ทีม@example.test", "ครู@ตัวอย่าง.ไทย.example"). Thai is written
// without spaces, so a Thai word right before the address is hidden with it (too much, never too little).
// (The look-behind only makes the search start once per word, so a long run of letters or digits is not read again and again.)
const EMAIL = /(?<![\p{L}\p{M}\p{N}._%+-])[\p{L}\p{M}\p{N}._%+-]+@[\p{L}\p{M}\p{N}.-]+\.[\p{L}\p{M}]{2,}/giu;

// ---- phone numbers -----------------------------------------------------------------------
// No list of groupings: a candidate is a lead ("0", "66", "+66", "0066", "(+66)", "+66 (0)") and then
// digits with up to three separator characters (space . - – — _ / ( )) between any two of them. The
// separators are taken out and the digits decide:
//   Thai:   0 + 8 or 9 more digits, or 66 + 8 or 9 more; the digit after the 0 / 66 is 2-9
//   other:  "+" country code and 10-15 digits in all ("+1 415 555 2671")
// So "053-123456", "0-2123-4567", "0812-345-678", "081/234/5678" and "+66 (0) 81 234 5678" are one rule.
// What keeps dates, times and amounts whole:
//   - a candidate never starts inside a number or after "+", and a short first group never right
//     after "12-" / "12/" (the middle of a date: "2026-12-08 1900-2100")
//   - once the area / operator code is written (3 digits), every later group has 3+ digits:
//     "06/12/2026 12" and the paper code "0620 31 2024" are not phone numbers
//   - a written date inside ("2026-12-05", "06/12/2026"), a clock time right after ("09:00") and
//     "08 1900-2100" (a day and two clock times or years) are left alone
//   - "+" directly after a letter or digit is arithmetic or a time zone ("50000+12000", "UTC+7")
//   - a plain "66" that stands alone is a country code only before a mobile number ("66 2500 3000" is amounts)
// A candidate is at most 17 digits long (no number is longer), so a page of digits costs no more
// time than its length.
// A bare run of 9-10 digits is masked on purpose (BARE), whatever it starts with.
// Domestic numbers abroad (DOMESTIC), 9-15 digits in phone groups: an area code in brackets
// ("(202) 555-0100", "(020) 7946 0958"), 3-3-4 ("202-555-0100", "202.555.0100", "202 555 0100") or a
// leading 0 and groups of 3-4 ("020 7946 0958"). Two clock times or years at the end are a time range
// ("(12) 0900-1030"), and a group right after another number is a list of numbers ("10 12 345 6789").
// Money: a run of plain digits (no separators but thousands commas) right after or before a currency
// word or sign (THB, baht, บาท, ฿, $, USD, EUR, £, €) is an amount ("THB 123456789"), not a phone number.
// Not covered: numbers written in pairs ("08 12 34 56 78"), over several lines, with letters for
// digits ("O81…"), and foreign numbers without "+" in other groupings ("06 12 34 56 78").
const DASH = String.raw`\-‐-―−`;
const SEP = String.raw`[ \t ._/()${DASH}]{0,3}`;
const THAI = new RegExp(String.raw`(?<![\d+])\(?(?:(?:\+|00)?66\)?(?:[ \t ]{0,2}\(0\))?|0(?![.,]\d))(?:${SEP}\d){1,16}`, 'g');
const MID_DATE = new RegExp(String.raw`\d[/.${DASH}]$`);
const INTL = new RegExp(String.raw`(?<![\w+])\(?\+(?!66)\d{1,3}\)?(?:${SEP}\d){1,16}`, 'g');
const BARE = /(?<![\w.,/=+-])(?:[01]\d{10}|\d{9,10})(?![\w]|[.,]\d|-[A-Za-z])/g;
// One separator between groups: spaces, or a dot / dash with at most a space on each side.
const DSEP = String.raw`(?:[ \t ]{1,2}|[ \t ]?[.${DASH}][ \t ]?)`;
const DOMESTIC = new RegExp(String.raw`(?<![\w+.,/$£€฿${DASH}]|\d[ \t ]{1,2})(?:1${DSEP})?(?:(?:\(\d{2,5}\)${DSEP}?|\d{2,5}${DSEP})\d{3,4}${DSEP}\d{3,4}(?:${DSEP}\d{3,4})?|0\d{4}${DSEP}\d{6})`, 'g');
const CURRENCY = String.raw`(?:thb|baht|usd|eur|บาท|[฿$£€])`;
const MONEY_BEFORE = new RegExp(String.raw`(?:^|[^\p{L}])${CURRENCY}[ \t ]{0,2}$`, 'iu');
const MONEY_AFTER = new RegExp(String.raw`^[ \t ]{0,2}${CURRENCY}(?![\p{L}])`, 'iu');
const HAS_DATE = /(?<!\d)(?:19|20|25)\d{2}[-/.]\d{1,2}[-/.]\d{1,2}(?!\d)|(?<!\d)\d{1,2}[-/.]\d{1,2}[-/.](?:19|20|25)\d{2}(?!\d)/;
const isClock = (g) => Number(g.slice(0, 2)) < 24 && Number(g.slice(2)) < 60 && Number(g.slice(2)) % 5 === 0;
const isYear = (g) => /^(?:19|20|21|25)\d{2}$/.test(g);

/** The digit groups of a Thai candidate read as one phone number? `country`: it starts with 66; `marked`: written "+66" or "(66)". */
function thaiNumber(groups, country, marked = false) {
  const digits = groups.join('');
  let national; // without the 0 / 66
  let parts;    // its groups
  if (country) {
    const code = groups[0].startsWith('00') ? 4 : 2;
    parts = [groups[0].slice(code), ...groups.slice(1)].filter(Boolean);
    if (parts[0] === '0') parts.shift(); // "+66 (0) 81 …", "+66 0 81 …"
    else if (parts[0]?.[0] === '0') parts[0] = parts[0].slice(1);
    national = parts.join('');
  } else {
    if (digits.startsWith('00')) return false; // "0066 …" is read by the country rule
    national = digits.slice(1);
    parts = [groups[0].slice(1), ...groups.slice(1)].filter(Boolean);
    // "08 1900-2100", "06 2026-2027": a day and two clock times or years.
    if (groups.length === 3 && groups[0].length === 2 && groups[1].length === 4 && groups[2].length === 4
      && ((isClock(groups[1]) && isClock(groups[2])) || (isYear(groups[1]) && isYear(groups[2])))) return false;
  }
  if (!/^[2-9]\d{7,8}$/.test(national)) return false;
  // A plain "66" (no "+", "00" or brackets) that stands alone is a country code only in front of a
  // mobile number ("66 81 234 5678"); "66 2500 3000" is three amounts. "662-123-4567" is fine.
  if (country && !marked && groups[0] === '66' && !/^[689]\d{8}$/.test(national)) return false;
  if (parts.length > 3 && parts.every((g) => g.length === 1)) return true; // digit by digit: "0 8 1 2 3 4 5 6 7 8"
  let seen = 1; // the 0 (or the 66 that stands for it)
  for (const g of parts) {
    if (seen >= 3 && g.length < 3) return false;
    seen += g.length;
  }
  return true;
}
/** A "+country" candidate: 10-15 digits; written in groups, the country code is 1-3 digits and at least two groups follow. */
function otherNumber(groups) {
  const n = groups.join('').length;
  if (n < 10 || n > 15) return false;
  return groups.length === 1 || (groups.length >= 3 && groups[0].length <= 3);
}

/** A domestic number: see DOMESTIC above. `piece` is the text of the candidate, `after` the text right after it. */
function domesticNumber(groups, piece, after = '') {
  // "1-202-555-0100", "1 (202) 555-0100": the US / Canada trunk 1, then the number.
  if (groups.length >= 4 && groups[0] === '1') { groups = groups.slice(1); piece = piece.replace(/^1[^(\d]*/, ''); }
  const n = groups.join('').length;
  if (n < 9 || n > 15) return false;
  const [last, prev] = [groups.at(-1), groups.at(-2)];
  if (last.length === 4 && prev.length === 4 && ((isClock(prev) && isClock(last)) || (isYear(prev) && isYear(last)))) return false;
  if (piece.startsWith('(')) return groups.length >= 3;
  if (groups.length === 3 && groups[0].length === 3 && groups[1].length === 3 && groups[2].length === 4) {
    // Round numbers with only spaces between are scores or amounts ("SAT 650 700 1350"), not a number to call.
    if (!/[^\d \t ]/.test(piece) && groups.every((g) => g.endsWith('0'))) return false;
    return /^[2-9]/.test(groups[0]) && /^[2-9]/.test(groups[1]);
  }
  // China mobile 3-4-4 ("138 0013 8000"); round numbers with only spaces between are scores.
  if (groups.length === 3 && /^1[3-9]\d$/.test(groups[0]) && groups[1].length === 4 && groups[2].length === 4) {
    return /[^\d \t ]/.test(piece) || !groups.every((g) => g.endsWith('0'));
  }
  if (!groups[0].startsWith('0') || n < 10 || n > 12) return false;
  // "0xxxx xxxxxx" (UK 5-6).
  if (groups.length === 2) return groups[0].length === 5 && groups[1].length === 6;
  // A list of 4-digit codes ("IGCSE 0580 0606 0620", "0800 0915 1032"): no phone is written 4-4-4,
  // and a candidate followed by one more 4-digit group is a list too.
  if (groups.every((g) => g.length === 4)) return false;
  return !new RegExp(String.raw`^${DSEP},?\d{4}(?!\d)|^,${DSEP}?\d{4}(?!\d)`).test(after);
}
/** Plain digits (thousands commas allowed) right after or before a currency word or sign: an amount. */
// A phone-shaped run is never money, whatever stands next to it ("500 บาท 0812345678" is a PromptPay
// number): 0 and 9-12 digits (no amount starts with 0), 66 and 10-11 digits, 1 and 11 digits, or a
// 10-digit North American number ("USD 2025550100"; round amounts like 2500000000 have a 0 there).
const PHONE_SHAPED = /^(?:0\d{8,11}|66\d{8,9}|1\d{10}|[2-9]\d{2}[2-9]\d{6})$/;
function isMoney(s, from, to) {
  const v = s.slice(from, to);
  if (!/^\d{1,3}(?:,\d{3})+$|^\d+$/.test(v) || PHONE_SHAPED.test(v)) return false;
  return MONEY_BEFORE.test(s.slice(Math.max(0, from - 8), from)) || MONEY_AFTER.test(s.slice(to, to + 8));
}

/** Where the phone numbers are: [[from, to], …] in order, never overlapping. */
function phoneSpans(text) {
  const s = text.replace(/[๐-๙]/g, (d) => String('๐๑๒๓๔๕๖๗๘๙'.indexOf(d))); // Thai digits, same length
  const spans = [];
  const scan = (re, ok) => {
    re.lastIndex = 0;
    for (let m; (m = re.exec(s));) {
      const groups = [...m[0].matchAll(/\d+/g)];
      // The middle of a date ("2026-12-08 1900-2100"): a short first group right after "12-" or "12/".
      // Not when that digit ends the number before ("0812345678/0898765432").
      if (re === THAI && groups[0][0].length <= 2 && MID_DATE.test(s.slice(Math.max(0, m.index - 2), m.index)) && !(spans.length && spans.at(-1)[1] >= m.index - 1)) { re.lastIndex = m.index + 1; continue; }
      // The longest run of whole groups that reads as a number: "081 234 5678 (0900-1700)" ends after 5678.
      let hit = 0;
      for (let n = groups.length; n >= 1 && !hit; n--) {
        const end = groups[n - 1].index + groups[n - 1][0].length;
        const piece = m[0].slice(0, end);
        const next = s.slice(m.index + end, m.index + end + 2);
        if (/^\d|^:\d/.test(next) || HAS_DATE.test(piece)) continue; // inside a longer number, "… 09:00", a written date
        if (ok(groups.slice(0, n).map((g) => g[0]), piece, s.slice(m.index + end, m.index + end + 8))) hit = end;
      }
      if (!hit) { re.lastIndex = m.index + 1; continue; }
      // "(0812345678)": a bracket that is not closed inside the number is not part of it.
      const from = m.index + (m[0][0] === '(' && !m[0].slice(0, hit).includes(')') ? 1 : 0);
      spans.push([from, m.index + hit]);
      re.lastIndex = m.index + hit;
    }
  };
  scan(THAI, (groups, piece) => thaiNumber(groups, /^\(?(?:\+|00)?66/.test(piece), /^(?:\(|\+|00)/.test(piece)));
  scan(INTL, (groups) => otherNumber(groups));
  scan(BARE, () => true);
  scan(DOMESTIC, (groups, piece, after) => domesticNumber(groups, piece, after));
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out = [];
  for (const sp of spans.filter(([from, to]) => !isMoney(s, from, to))) { if (!out.length || sp[0] >= out.at(-1)[1]) out.push(sp); else out.at(-1)[1] = Math.max(out.at(-1)[1], sp[1]); }
  return out;
}

/** Mask emails and phone numbers in free text: "[email]", "[phone]". Safe to run twice. */
export function scrub(s) {
  const v = String(s ?? '').replace(EMAIL, '[email]');
  let out = ''; let at = 0;
  for (const [from, to] of phoneSpans(v)) { out += v.slice(at, from) + '[phone]'; at = to; }
  return out + v.slice(at);
}

/** Does the text hold something scrub() would mask? */
export const hasContact = (s) => scrub(s) !== String(s ?? '');

/**
 * The first n characters, but never half a phone number or email: when the cut would land inside
 * one, the text ends before it (half a number would slip past the mask later).
 */
export function cut(s, n) {
  const v = String(s ?? '');
  if (v.length <= n) return v;
  let at = n;
  for (const m of v.matchAll(EMAIL)) if (m.index < at && m.index + m[0].length > at) at = m.index;
  for (const [from, to] of phoneSpans(v)) if (from < at && to > at) at = from;
  return v.slice(0, at);
}

/**
 * A button label (LINE: 1-20 characters, never empty). cut() can leave nothing when the text
 * starts with a contact longer than the limit; then the masked text is used ("[email]: send the…"),
 * and a fixed word when even that is empty.
 */
export function label(s, n = 20, fallback = 'Task') {
  return cut(s, n).trim() || scrub(s).trim().slice(0, n).trim() || fallback;
}

const TEXT_TYPES = new Set(['text', 'textV2', 'span']);
const clipTo = (s, n) => (s.length > n ? s.slice(0, n) : s);

/**
 * LINE messages as they may be sent to a GROUP: a deep copy (the input is never changed; a card
 * can be reused for a 1:1 send) with emails and phone numbers masked in what people read:
 *   altText, the text of text / textV2 / span parts, a postback's displayText (LINE posts it in
 *   the chat when the button is tapped) and button labels.
 * Never touched: uri, url, postback data, mention user ids (substitution), ids, colours, and the
 * `text` of a "message" action: that is the command the button types, and it must stay a fixed
 * command (never put a title or other free text there).
 * A masked text can be longer than the original ("a@b.co" -> "[email]"), so LINE's limits are
 * applied again afterwards.
 */
export function maskForGroup(node) {
  if (Array.isArray(node)) return node.map(maskForGroup);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'substitution') out[k] = v; // mention user ids: as they are
    else if (typeof v !== 'string') out[k] = maskForGroup(v);
    else if (k === 'altText') out[k] = clipTo(scrub(v), 400);
    else if (k === 'text' && TEXT_TYPES.has(node.type)) out[k] = clipTo(scrub(v), 5000);
    else if (k === 'displayText' && node.type === 'postback') out[k] = clipTo(scrub(v), 300);
    else if (k === 'label') out[k] = clipTo(scrub(v), Math.max(v.length, 20));
    else out[k] = v;
  }
  return out;
}

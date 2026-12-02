// Phone numbers and emails never go to the AI and never appear in the team group.
// The masking is done at the two exits, not at each place that builds a text:
//   - every AI call:     Ai.extract (src/ai/index.js) passes the system text and every text part through scrub()
//   - every group send:  Line.reply / Line.push (src/line.js) pass the messages through maskForGroup()
// 1:1 chats, the Sheet and the board keep what was typed. Voice notes and photos can't be
// masked: they go to the AI as they are (see README).
// The pattern covers emails, Thai phone formats and "+country" numbers. It does not know LINE ids
// or numbers spelled in words.

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
// Never starts inside a longer number, needs 9+ digits, so task ids, dates, times, amounts like
// 12000 and postback strings are left alone. A bare run of 9-10 digits is masked on purpose.
const PHONE = new RegExp([
  String.raw`(?<![\d+])(?:\+?66|\(?0)[\s-]?\d{1,2}\)?[\s-]?\d{3}[\s-]?\d{4}(?!\d)`, // 081-234-5678, 02 123 4567, +66 81 234 5678, (081) 234-5678
  String.raw`(?<![\d+])(?:\+?66[\s-]?|0)\d[\s-]\d{4}[\s-]\d{4}(?!\d)`,             // 08 1234 5678, +66 8 1234 5678
  String.raw`(?<![\d+.])0\d{1,2}\.\d{3}\.\d{4}(?!\d)`,                              // 081.234.5678
  String.raw`\+(?!66)\d{1,3}(?:[\s-]?\d{2,4}){2,4}(?!\d)`,                           // +1 415 555 2671
  String.raw`(?<![\w.,/=+-])\d{9,10}(?![\w]|[.,]\d|-[A-Za-z])`,                      // a bare run of 9-10 digits
].join('|'), 'g');

/** Mask emails and phone numbers in free text: "[email]", "[phone]". Safe to run twice. */
export function scrub(s) {
  return String(s ?? '').replace(EMAIL, '[email]').replace(PHONE, '[phone]');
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
  for (const re of [EMAIL, PHONE]) {
    for (const m of v.matchAll(re)) if (m.index < at && m.index + m[0].length > at) at = m.index;
  }
  return v.slice(0, at);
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

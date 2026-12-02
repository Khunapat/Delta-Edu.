// LINE Messaging API wrapper. Replies are free; pushes count against the
// monthly allowance per recipient (a push to a 3-person group costs 3), so
// every push goes through here and is counted in the Sheet.
//
// The month's limit is never crossed: before each push we use the HIGHER of
// our own count and LINE's count (LINE's also sees messages sent from OA
// Manager), and the LOWER of PUSH_MONTHLY_LIMIT and LINE's own quota.
//   essential  (🚧 blocked)          stops at 100%
//   normal     (digest, weekly, ...) stops at 90%
//   low        (18:00 ✓ round-up)    also stops when the month is ahead of
//              pace (more than 90% × day/days-in-month used), so the budget
//              lasts to the end of the month
//
// Concurrent pushes (two scheduler jobs, a push from a webhook at the same time): the check and an
// in-process reservation of the cost happen in one synchronous step, so two pushes that both read
// 269/270 can't both send. A reservation is held until the counter is written, or given back when
// the send fails. (Within one Cloud Run instance; the bot runs as one.)
//
// Group size (the cost of a group push): LINE's member count, cached 6 hours and forgotten when the
// bot is told a member joined or left (forgetGroupSize). When LINE can't say: the largest of the last
// count, the team size and 5, never fewer.
//
// Privacy: this is also the one place every outgoing message passes. Anything sent to a
// group (a reply there, or a push to a C… / R… id) has phone numbers and emails masked in its
// visible text (src/privacy.js maskForGroup). 1:1 messages are sent as built.

import { messagingApi } from '@line/bot-sdk';
import { maskForGroup } from './privacy.js';

const LINE_COUNT_TTL_MS = 10 * 60_000;
const GROUP_SIZE_TTL_MS = 6 * 3600_000;

export class Line {
  constructor({ token, db, monthlyLimit = 300, client = null, timeZone = 'Asia/Bangkok', now = () => new Date() }) {
    this.client = client || new messagingApi.MessagingApiClient({ channelAccessToken: token });
    // Media downloads (images, voice notes). Tests pass a fake client that does both.
    this.blob = client || new messagingApi.MessagingApiBlobClient({ channelAccessToken: token });
    this.db = db;
    this.limit = monthlyLimit;
    this.tz = timeZone;
    this.now = now;
    this.sizes = new Map(); // group / room id -> { n, at } (at = 0: to be asked again)
    this.lineCount = null; // { at, month, used, limit }
    this.reserved = 0;     // cost of pushes checked but not yet counted (in this process)
    this.counted = 0;      // cost of all pushes this process counted so far (only goes up)
  }

  monthKey(now = this.now()) {
    return 'push:' + new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit' }).format(now);
  }

  /** LINE's own usage and quota for this month (cached 10 min), or null when LINE can't be asked. */
  async lineUsage() {
    const now = this.now();
    const month = this.monthKey(now);
    const hit = this.lineCount;
    if (hit && hit.month === month && now.getTime() - hit.at < LINE_COUNT_TTL_MS) return hit;
    try {
      const [q, c] = await Promise.all([this.client.getMessageQuota(), this.client.getMessageQuotaConsumption()]);
      this.lineCount = {
        at: now.getTime(), month,
        used: Number(c?.totalUsage) || 0,
        limit: q?.type === 'limited' && Number(q.value) > 0 ? Number(q.value) : null,
      };
      return this.lineCount;
    } catch (err) {
      if (!hit || hit.month !== month) console.warn('LINE quota check failed, using our own count', err?.message || err);
      return hit && hit.month === month ? hit : null;
    }
  }

  /** { used, limit, source } for this month: the stricter of ours and LINE's. */
  async budget() {
    const ours = Number(await this.db.kvGet(this.monthKey(), 0)) || 0;
    const l = await this.lineUsage();
    const limit = Math.min(this.limit, l?.limit ?? Infinity);
    const used = Math.max(ours, l?.used ?? 0);
    return { used, limit, ours, source: l ? 'line' : 'bot' };
  }

  /** How much of the month's 90% should be used by the end of today. */
  pace(limit, now = this.now()) {
    const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: this.tz, year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(now).split('-').map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return Math.floor(limit * 0.9 * (d / days));
  }

  /**
   * Reply (free). Masked for a group unless the caller says the chat is 1:1 (`direct: true`):
   * forgetting the option hides too much, never too little.
   */
  async reply(replyToken, messages, { direct = false } = {}) {
    const list = (Array.isArray(messages) ? messages : [messages]).filter(Boolean).slice(0, 5);
    if (!replyToken || !list.length) return;
    await this.client.replyMessage({ replyToken, messages: direct ? list : maskForGroup(list) });
  }

  /** The cost of a push: 1, or the people in the group / room (see the top of this file). */
  async recipients(to) {
    if (!to.startsWith('C') && !to.startsWith('R')) return 1;
    const hit = this.sizes.get(to);
    if (hit?.at && this.now().getTime() - hit.at < GROUP_SIZE_TTL_MS) return hit.n;
    try {
      const r = to.startsWith('C') ? await this.client.getGroupMemberCount(to) : await this.client.getRoomMemberCount(to);
      const n = Number(r?.count);
      if (!Number.isFinite(n) || n < 1) throw new Error('no member count');
      this.sizes.set(to, { n, at: this.now().getTime() });
      return n;
    } catch (err) {
      console.warn('member count failed', err?.message || err);
      // Not cached as fresh: asked again next time. People not on the Members tab can be in the
      // group, so never fewer than 5 (the old default) either.
      return Math.max(hit?.n || 0, await this.teamSize(), 5);
    }
  }

  /** People on the team list (the Members tab), 0 when it can't be read. */
  async teamSize() {
    try { return (await this.db.all('Members')).filter((m) => String(m.nickname || '').trim()).length; } catch { return 0; }
  }

  /** A member joined or left the group / room: its size is asked again before the next push. */
  forgetGroupSize(id) {
    const hit = this.sizes.get(id);
    if (hit) this.sizes.set(id, { n: hit.n, at: 0 }); // the last count stays as the floor when LINE can't be asked
  }

  /** How many people are in a group right now (free call, not cached; the bot itself not counted). null when LINE can't say. */
  async groupSize(groupId) {
    if (!groupId || !String(groupId).startsWith('C')) return null;
    try {
      const n = Number((await this.client.getGroupMemberCount(groupId))?.count);
      if (!Number.isFinite(n)) return null;
      if (n >= 1) this.sizes.set(groupId, { n, at: this.now().getTime() });
      return n;
    } catch (err) { console.warn('group count failed', err?.message || err); return null; }
  }

  /**
   * Push with budget control (see the top of this file). Returns true when sent.
   * `essential` may use the last 10%; `low` also waits when the month is ahead of pace.
   */
  async push(to, messages, { essential = false, low = false, kind = 'push' } = {}) {
    const list = (Array.isArray(messages) ? messages : [messages]).filter(Boolean).slice(0, 5);
    if (!to || !list.length) return false;
    const cost = await this.recipients(to);
    const key = this.monthKey();
    const counted = this.counted;
    const { used: read, limit } = await this.budget();
    // From here to the reservation: no await, so no other push can check in between. Pushes counted
    // while the budget was being read may be missing from it: they are added (a little too much, never too little).
    const used = read + (this.counted - counted) + this.reserved;
    const after = used + cost;
    const why = after > limit ? 'limit'
      : !essential && after > limit * 0.9 ? '90%'
        : low && after > this.pace(limit) ? 'pace' : '';
    if (why) {
      console.warn(`push skipped (${kind}, ${why}): ${used}/${limit} used this month`);
      await this.db.log('bot', to, 'push_skipped', `${kind} ${why} ${used}/${limit}`);
      return false;
    }
    this.reserved += cost;
    let sent = false;
    try {
      // A group or room: phone numbers and emails never appear there.
      const group = to.startsWith('C') || to.startsWith('R');
      await this.client.pushMessage({ to, messages: group ? maskForGroup(list) : list });
      sent = true;
      await this.db.kvUpdate(key, (v) => (Number(v) || 0) + cost, 0);
    } finally {
      // One synchronous step: the reservation becomes a counted push (or is given back when the send failed).
      this.reserved -= cost;
      if (sent) {
        this.counted += cost;
        if (this.lineCount?.month === key) this.lineCount.used += cost;
      }
    }
    return true;
  }

  /** For the settings card. */
  async quota() {
    const b = await this.budget();
    return { limit: b.limit, used: b.used, source: b.source };
  }

  async displayName(userId, groupId) {
    try {
      const p = groupId ? await this.client.getGroupMemberProfile(groupId, userId) : await this.client.getProfile(userId);
      return p?.displayName || '';
    } catch { return ''; }
  }

  /** LINE profile { lineName, picture } for the board (free: not a push), or null. */
  async profile(userId) {
    if (!userId) return null;
    try {
      const p = await this.client.getProfile(userId);
      return p ? { lineName: p.displayName || '', picture: p.pictureUrl || '' } : null;
    } catch { return null; }
  }

  /** true / false, or null when LINE could not be asked (treat as "not now"). */
  async isGroupMember(groupId, userId) {
    if (!groupId || !userId) return false;
    try {
      await this.client.getGroupMemberProfile(groupId, userId);
      return true;
    } catch (err) {
      const status = Number(err?.status ?? err?.statusCode);
      if (status === 404 || status === 400) return false;
      console.warn('group member check failed', err?.message || err);
      return null;
    }
  }

  async showLoading(userId, seconds = 20) {
    try { await this.client.showLoadingAnimation({ chatId: userId, loadingSeconds: seconds }); } catch { /* 1:1 only */ }
  }

  /** A message's file (image, voice note). With maxBytes, a bigger file stops the download and throws. */
  async content(messageId, { maxBytes = 0 } = {}) {
    const stream = await this.blob.getMessageContent(messageId);
    const chunks = [];
    let size = 0;
    for await (const c of stream) {
      size += c.length;
      if (maxBytes && size > maxBytes) {
        stream.destroy?.();
        throw Object.assign(new Error('content too large'), { tooLarge: true });
      }
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }
}

/**
 * Text with @mentions: mentionText('{a} can you take a look?', { a: { uid, name } }).
 * People without a linked LINE id are written as their nickname instead.
 */
export function mentionText(text, users) {
  const substitution = {};
  let out = text;
  for (const [k, u] of Object.entries(users)) {
    if (u?.uid) substitution[k] = { type: 'mention', mentionee: { type: 'user', userId: u.uid } };
    else out = out.replaceAll(`{${k}}`, u?.name || '');
  }
  return Object.keys(substitution).length ? { type: 'textV2', text: out, substitution } : { type: 'text', text: out.trim() };
}

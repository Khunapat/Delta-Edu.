import { Db, MemoryBackend, SCHEMA } from '../src/sheets.js';
import { Team } from '../src/team.js';
import { Line } from '../src/line.js';
import { Ai } from '../src/ai/index.js';
import { Bot } from '../src/bot.js';
import { Scheduler } from '../src/scheduler.js';
import { BoardStore } from '../src/board/store.js';
import { loadConfig } from '../src/config.js';
import { BoardAuth } from '../src/board/auth.js';
import { boardRouter } from '../src/board/routes.js';
import { makeApp } from '../src/app.js';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const ADMIN_CODE = 'c0de1234';

export class FakeLineClient {
  constructor() {
    this.replies = []; this.pushes = [];
    this.groupMembers = null; // Map groupId -> Set(userId); null = everyone is in every group
    this.lineQuota = null;    // { limit, used } to act like LINE's own count; null = offline
    this.profiles = {};       // userId -> { displayName, pictureUrl } (or an Error to throw)
  }
  async replyMessage(r) { this.replies.push(r); }
  async pushMessage(r) { this.pushes.push(r); }
  async getGroupMemberCount() { return { count: 3 }; }
  async getRoomMemberCount() { return { count: 3 }; }
  async getMessageQuota() { if (!this.lineQuota) throw new Error('offline'); return { type: 'limited', value: this.lineQuota.limit }; }
  async getMessageQuotaConsumption() { if (!this.lineQuota) throw new Error('offline'); return { totalUsage: this.lineQuota.used }; }
  async showLoadingAnimation() {}
  async getProfile(uid) {
    const p = this.profiles[uid];
    if (p instanceof Error) throw p;
    return p || { displayName: 'x' };
  }
  /** this.content[id] = a Buffer to send, or an Error to throw (LINE has no file for that message). */
  async getMessageContent(id) {
    this.contentCalls = (this.contentCalls || 0) + 1;
    const buf = this.content?.[id] || Buffer.from('fake');
    if (buf instanceof Error) throw buf;
    return (async function* () { yield buf; })();
  }
  async getGroupMemberProfile(groupId, userId) {
    if (this.groupMembers && !this.groupMembers.get(groupId)?.has(userId)) throw Object.assign(new Error('Not found'), { status: 404 });
    return { displayName: 'x' };
  }
  lastReply() { return this.replies.at(-1)?.messages || []; }
}

export class FakeProvider {
  constructor() { this.models = ['fake-model']; this.label = 'Fake'; this.queue = []; this.calls = []; }
  next(obj) { this.queue.push(obj); return this; }
  async extract({ system, parts, schema }) {
    this.calls.push({ system, text: parts.map((p) => p.text || '').join('\n'), parts, schema });
    const r = this.queue.shift();
    if (r instanceof Error) throw r;
    if (!r) throw new Error('no scripted AI answer');
    return {
      tasks: [], update: { task_id: '', action: 'none', date_text: '', date: '', reason: '', people: [] }, answer: '', clarify: '', ...r,
    };
  }
}

/** A team of 3, linked, with the group registered. Clock fixed at Mon 16 Nov 2026 09:00 Bangkok. */
export async function makeWorld({ now = new Date('2026-11-16T02:00:00Z'), link = true, seed = 'Jai/J:admin, Best:founder, Kiak/Kiakky:tutor' } = {}) {
  const cfg = loadConfig({ BOT_NAME: 'Delta', CRON_SECRET: 's', TEAM_SEED: seed, ADMIN_CODE: ADMIN_CODE });
  const backend = new MemoryBackend();
  let clock = now.getTime();
  const db = new Db(backend, { ttlMs: 0, clock: () => clock });
  await db.init(SCHEMA);
  const team = new Team(db, { timeZone: cfg.timeZone, now: () => new Date(clock) });
  await team.seedMembers(cfg.teamSeed);
  const client = new FakeLineClient();
  const line = new Line({ client, db, monthlyLimit: 300, timeZone: cfg.timeZone, now: () => new Date(clock) });
  const provider = new FakeProvider();
  const ai = new Ai({ cfg, db, provider });
  const store = new BoardStore({ db, team });
  const bot = new Bot({ cfg, db, team, line, ai, store });
  const scheduler = new Scheduler({ cfg, db, team, line, bot });
  const w = {
    cfg, backend, db, team, client, line, provider, ai, bot, scheduler, store,
    setNow(d) { clock = new Date(d).getTime(); },
    /** Give a member a role (Members tab "access"), e.g. w.setRole('Kiak', 'tutor'). */
    async setRole(nick, roleId) { await db.update('Members', 'nickname', nick, { access: roleId }); },
    uid: { Jai: 'Ujai', Best: 'Ubest', Kiak: 'Ukiak' },
    group: 'Cteam',
    async dm(who, text) { await bot.handle({ type: 'message', replyToken: 'r', source: { type: 'user', userId: w.uid[who] || who }, message: { type: 'text', text } }); return client.lastReply(); },
    async say(who, text, mention = true, extra = []) {
      const prefix = mention ? '@Delta ' : '';
      const mentionees = mention ? [{ index: 0, length: 6, isSelf: true, type: 'user' }, ...extra] : extra;
      await bot.handle({ type: 'message', replyToken: 'r', source: { type: 'group', groupId: w.group, userId: w.uid[who] }, message: { type: 'text', text: prefix + text, mention: mentionees.length ? { mentionees } : undefined } });
      return client.lastReply();
    },
    async tap(who, data, params, where = 'direct') {
      const uid = w.uid[who] || who;
      const source = where === 'group' ? { type: 'group', groupId: w.group, userId: uid } : { type: 'user', userId: uid };
      await bot.handle({ type: 'postback', replyToken: 'r', source, postback: { data, params } });
      return client.lastReply();
    },
  };
  if (link) {
    // Real order: the admin links, sets the team group, then the others link.
    await w.dm('Jai', `admin ${ADMIN_CODE}`); // one-time setup code, before the group exists
    await w.dm('Jai', 'I am Jai');
    await w.say('Jai', 'use this group');
    for (const n of ['Best', 'Kiak']) await w.dm(n, `I am ${n}`);
  }
  client.replies.length = 0;
  return w;
}

export const flat = (msgs) => JSON.stringify(msgs);
/** All postback data strings found in messages. */
export function postbacks(msgs) {
  const out = [];
  JSON.stringify(msgs, (k, v) => { if (k === 'data' && typeof v === 'string') out.push(v); return v; });
  return out;
}

/**
 * The board API on a random port. `verify` stands in for LINE's ID token check (the token
 * is the LINE user id unless a test says otherwise). Returns { call, login, logout, close, base }.
 */
export async function serveBoard(w, { verify = async (t) => ({ sub: t }) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'board-'));
  writeFileSync(join(dir, 'index.html'), '<!DOCTYPE html><html><body>\n<script>\nwindow.page = 1;\n</script></body></html>');
  const auth = new BoardAuth({ secret: 's', channelId: 'c', team: w.team, linker: w.bot, verify });
  const board = boardRouter({ store: w.store, auth, init: async () => {}, liffId: '1-x', pageFile: join(dir, 'index.html'), onChange: (c) => w.bot.boardChanged(c) });
  const app = makeApp({ cfg: { ...w.cfg, line: { channelSecret: 'x', channelAccessToken: 't' } }, init: async () => {}, bot: w.bot, scheduler: w.scheduler, board });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const raw = [];
  const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body && JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await r.text();
    raw.push(text);
    let json = null;
    try { json = JSON.parse(text); } catch { /* 304 / html */ }
    return { status: r.status, json, etag: r.headers.get('etag') };
  };
  const login = async (idToken) => { cookie = ''; return call('/api/board/login', { method: 'POST', body: { idToken } }); };
  return { base, call, login, raw, close: () => server.close(), logout: () => { cookie = ''; } };
}

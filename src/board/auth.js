// Who is looking at the web board. Team only, same rule as the bot:
//   1. The page (inside LINE, via LIFF) gets a LINE ID token for the user.
//   2. We ask LINE to verify it for our LINE Login channel (same provider as the bot,
//      so the user id is the same one the bot stored in Members.line_user_id).
//   3. Only a linked member gets a session: a signed cookie, 30 days. Someone in the
//      team group who hasn't linked yet gets their unlinked team names to tap
//      (the bot's own rules decide: src/bot.js linkChoices / tryLink), no typing.
// The cookie never holds the LINE user id (LINE ids never reach the browser): only a keyed hash
// of it (HMAC with the session secret) and the expiry. Every API call checks the cookie AND
// looks the member up again by that hash, so unlinking or re-linking ends the old session.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const COOKIE = 'delta_board';
const DAY = 86400_000;
// Keeps the session id apart from the cookie signature (whose input is base64url: never a ':').
const SID_LABEL = 'delta-board-sid';

export class BoardAuth {
  constructor({ secret, channelId, team, linker = null, ttlDays = 30, now = () => Date.now(), verify = null }) {
    this.linker = linker; // { linkChoices(uid), tryLink(uid, name) }: the bot
    this.secret = secret || '';
    this.channelId = channelId || '';
    this.team = team;
    this.ttl = ttlDays * DAY;
    this.now = now;
    this.verifyToken = verify || ((idToken) => verifyWithLine(idToken, this.channelId));
  }

  get ready() { return !!(this.secret && this.channelId); }

  sign(payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const mac = createHmac('sha256', this.secret).update(body).digest('base64url');
    return `${body}.${mac}`;
  }

  read(cookie) {
    if (!cookie || !this.secret) return null;
    const [body, mac] = String(cookie).split('.');
    if (!body || !mac) return null;
    const want = createHmac('sha256', this.secret).update(body).digest();
    const got = Buffer.from(mac, 'base64url');
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
    try {
      const p = JSON.parse(Buffer.from(body, 'base64url').toString());
      return p && p.exp > this.now() ? p : null;
    } catch { return null; }
  }

  /**
   * ID token from LIFF -> { cookie, member }, or throws with a status and a message.
   * Not linked yet: 403 with code 'not_linked' and `choices` (names this person may tap).
   */
  async login(idToken) {
    const claims = await this.claimsFrom(idToken);
    const uid = claims.sub;
    let member = await this.team.memberByUserId(uid);
    if (!member) {
      const { names = [], text = '' } = this.linker ? await this.linker.linkChoices(uid) : {};
      throw Object.assign(err(403, names.length ? 'Tap your name to link this LINE account (once).' : (text || 'This board is for the δelta Edu. team only.')), { code: 'not_linked', choices: names });
    }
    member = await this.saveProfile(member, claims);
    return this.session(member);
  }

  /**
   * The LINE name and picture from the verified ID token (claims "name", "picture"), so the
   * board shows "Nick (LINE name)" with their photo. Never blocks sign-in.
   */
  async saveProfile(member, claims) {
    try {
      const changed = await this.team.saveProfile(member.nickname, {
        lineName: typeof claims.name === 'string' ? claims.name : undefined,
        picture: typeof claims.picture === 'string' ? claims.picture : undefined,
      });
      if (changed) return (await this.team.memberByUserId(member.line_user_id)) || member;
    } catch (e) { console.warn('saving the LINE profile failed', e?.message || e); }
    return member;
  }

  /** "That's me": link this LINE account to a team name (same rules as the bot), then sign in. */
  async linkAndLogin(idToken, nickname) {
    if (!this.linker) throw err(403, 'Linking from the board is not available');
    const claims = await this.claimsFrom(idToken);
    const r = await this.linker.tryLink(claims.sub, String(nickname || '').slice(0, 60));
    if (!r.ok) throw err(403, r.text);
    return this.session(await this.saveProfile(r.member, claims));
  }

  async uidFrom(idToken) { return (await this.claimsFrom(idToken)).sub; }

  /** Verified ID token claims (sub = LINE user id; name and picture when shared). */
  async claimsFrom(idToken) {
    if (!this.ready) throw err(503, "The board's LINE Login is not set up yet");
    if (!idToken) throw err(400, 'No token from LINE');
    const claims = await this.verifyToken(idToken);
    if (!claims?.sub) throw err(401, 'LINE sign-in failed. Open the board again.');
    return claims;
  }

  /** The opaque session id of a LINE account: a keyed hash, '' when there is no id or no secret. */
  sidOf(uid) {
    if (!uid || !this.secret) return '';
    return createHmac('sha256', this.secret).update(`${SID_LABEL}:${uid}`).digest('base64url');
  }

  session(member) {
    const cookie = this.sign({ v: 2, sid: this.sidOf(member.line_user_id), exp: this.now() + this.ttl });
    return { cookie, member };
  }

  /**
   * Session from the request cookie, still a linked member -> member, else null. Cookies from
   * before (they held the LINE id) are refused: the page signs in again by itself.
   */
  async member(req) {
    const p = this.read(cookieValue(req.headers.cookie, COOKIE));
    if (!p || p.v !== 2 || typeof p.sid !== 'string' || !p.sid) return null;
    return (await this.team.members()).find((m) => m.line_user_id && this.sidOf(m.line_user_id) === p.sid) || null;
  }

  cookieHeader(value, { clear = false } = {}) {
    const attrs = ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', `Max-Age=${clear ? 0 : Math.floor(this.ttl / 1000)}`];
    return `${COOKIE}=${clear ? '' : value}; ${attrs.join('; ')}`;
  }
}

export function cookieValue(header, name) {
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

/** https://developers.line.biz/en/reference/line-login/#verify-id-token */
async function verifyWithLine(idToken, channelId) {
  const r = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.sub) throw err(401, 'LINE sign-in failed. Open the board again.');
  return body;
}

const err = (status, message) => Object.assign(new Error(message), { status });

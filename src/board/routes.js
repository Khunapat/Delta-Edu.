// HTTP routes for the web board (the team dashboard, hosted next to the bot).
//
//   GET  /board              the dashboard page, with board/client.js added
//   GET  /board/client.js    stand-in for the old artifact runtime (db + user)
//   POST /api/board/login    LIFF ID token -> session cookie (team members only)
//   POST /api/board/link     LIFF ID token + nickname -> link (bot's rules) + session
//   GET  /api/board/me       who am I (401 when not signed in)
//   GET  /api/board/data     every document, with an ETag (304 when unchanged)
//   GET  /api/board/activity who did what lately: { items: [{ at, who, where, text, page }] } newest first,
//                            at most 30, only for pages the caller's role may see (no LINE ids)
//   POST /api/board/write    { op: set|create|update|delete, path, data }   (pages the role may edit;
//                            create = only when the document does not exist yet, else 409 { error: "exists" })
//   POST /api/board/team     partners only: { op: setAccess|addMember|removeMember|saveRoles, ... }

import express from 'express';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { visibleActivity } from '../activity.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'board');
const BRAND = join(ROOT, '..', 'brand');

// Text swaps for the page (it is written for LINE already, so none are needed now;
// kept so a future page from elsewhere can be adapted without code changes).
export const PAGE_TEXT = [];

const LOGO_AT = '<b>DELTA_EDU</b></div>';
const LOGO_CSS = '<link rel="icon" href="/brand/icon.svg" type="image/svg+xml">\n'
  + '<style>.logo b.delta-wm{display:flex;align-items:center;line-height:0}.logo b.delta-wm svg{height:20px;width:auto}</style>\n';

/**
 * The board HTML with our runtime added before its own script, and the δelta Edu.
 * wordmark (brand/delta-logo.svg) in the sidebar.
 */
export function preparePage(html, { liffId = '', logoSvg = '', demo = false } = {}) {
  // The demo page (/board?demo=1) is for people outside the team: no LIFF id and no LINE SDK, so
  // it asks LINE for nothing at all and cannot sign in.
  if (demo) liffId = '';
  const missing = [];
  for (const [from, to] of PAGE_TEXT) {
    if (html.includes(from)) html = html.split(from).join(to);
    else missing.push(from.slice(0, 50));
  }
  if (logoSvg) {
    if (html.includes(LOGO_AT)) html = html.replace(LOGO_AT, `<b class="delta-wm">${logoSvg.trim()}</b></div>`);
    else missing.push(LOGO_AT);
    html = html.replace('</head>', LOGO_CSS + '</head>');
  }
  const inject = `<script>window.DELTA_BOARD=${JSON.stringify({ liffId })};</script>\n`
    + (liffId ? '<script charset="utf-8" src="https://static.line-scdn.net/liff/edge/2/sdk.js"></script>\n' : '')
    + '<script src="/board/client.js"></script>\n';
  const at = html.indexOf('\n<script>');
  if (at < 0) throw new Error('board page: no main <script> found');
  return { html: html.slice(0, at + 1) + inject + html.slice(at + 1), missing };
}

export function boardRouter({ store, auth, init, team = store.team, onChange = async () => {}, liffId = '', pageFile = join(ROOT, 'index.html') }) {
  const r = express.Router();
  const pages = {}; // 'real' | 'demo' -> prepared HTML
  const loadPage = (demo = false) => {
    const key = demo ? 'demo' : 'real';
    if (pages[key]) return pages[key];
    if (!existsSync(pageFile)) return null;
    const logoSvg = existsSync(join(BRAND, 'delta-logo.svg')) ? readFileSync(join(BRAND, 'delta-logo.svg'), 'utf8') : '';
    const out = preparePage(readFileSync(pageFile, 'utf8'), { liffId, logoSvg, demo });
    if (out.missing.length && !demo) console.warn('board page: text not found (page changed?):', out.missing.join(' | '));
    pages[key] = out.html;
    return pages[key];
  };
  const client = readFileSync(join(ROOT, 'client.js'), 'utf8');

  r.get('/board', (req, res) => {
    // Same test as board/client.js: demo mode is exactly ?demo=1.
    const html = loadPage(req.query.demo === '1');
    if (!html) return res.status(404).send('board page missing');
    res.set('Cache-Control', 'no-cache').type('html').send(html);
  });
  r.get('/board/client.js', (_req, res) => res.set('Cache-Control', 'no-cache').type('application/javascript').send(client));

  const api = express.Router();
  api.use(express.json({ limit: '1mb' }));
  api.use(async (_req, res, next) => {
    try { await init(); next(); } catch (err) { console.error('board init failed', err?.message || err); res.status(503).json({ error: "Can't open the Sheet yet. Try again in a minute." }); }
  });

  api.post('/login', async (req, res) => {
    try {
      const { cookie, member } = await auth.login(req.body?.idToken);
      res.set('Set-Cookie', auth.cookieHeader(cookie)).json({ member: publicMember(member) });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.status ? err.message : 'Sign-in failed', ...(err.code ? { code: err.code, choices: err.choices || [] } : {}) });
    }
  });
  api.post('/link', async (req, res) => {
    try {
      const { cookie, member } = await auth.linkAndLogin(req.body?.idToken, req.body?.nickname);
      res.set('Set-Cookie', auth.cookieHeader(cookie)).json({ member: publicMember(member) });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not link' });
    }
  });
  api.post('/logout', (_req, res) => res.set('Set-Cookie', auth.cookieHeader('', { clear: true })).json({ ok: true }));

  const signedIn = async (req, res, next) => {
    const member = await auth.member(req).catch(() => null);
    if (!member) return res.status(401).json({ error: 'Not signed in' });
    req.member = member;
    next();
  };

  api.get('/me', signedIn, (req, res) => res.json({ member: publicMember(req.member) }));

  api.get('/data', signedIn, async (req, res) => {
    try {
      const { docs, etag } = await store.snapshot(req.member);
      const tag = `"${etag}"`;
      res.set('ETag', tag).set('Cache-Control', 'no-cache');
      if (req.get('if-none-match') === tag) return res.status(304).end();
      res.json({ docs, etag });
    } catch (err) {
      console.error('board data failed', err?.message || err);
      res.status(500).json({ error: 'Could not read the data' });
    }
  });

  // Recent activity from the Log tab, filtered by the caller's role on the server.
  api.get('/activity', signedIn, async (req, res) => {
    try {
      const rows = await store.db.recentLog(500);
      const items = visibleActivity(rows, req.member.pages || {}, { max: 30 }).reverse();
      res.set('Cache-Control', 'no-store').json({ items });
    } catch (err) {
      console.error('board activity failed', err?.message || err);
      res.status(500).json({ error: 'Could not read the activity' });
    }
  });

  api.post('/write', signedIn, async (req, res) => {
    const { op, path, data } = req.body || {};
    try {
      const out = await store.write({ op, path, data }, { by: req.member.nickname, member: req.member });
      // Before replying: Cloud Run may pause the CPU once the response is sent.
      await onChange({ path, ...out, member: req.member }).catch((err) => console.warn('board change hook failed', err?.message || err));
      res.json({ ok: true, doc: out.after });
    } catch (err) {
      if (!err.status) console.error('board write failed', err?.message || err);
      res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not save' });
    }
  });

  // The Team page: who has which role, add or remove people, edit the roles. Partners only.
  api.post('/team', signedIn, async (req, res) => {
    const me = req.member;
    if (!me.manage) return res.status(403).json({ error: 'Only partners can manage the team' });
    const b = req.body || {};
    try {
      if (b.op === 'setAccess') await team.setAccess(String(b.nickname || ''), String(b.roleId || ''));
      else if (b.op === 'addMember') await team.addMember({ nickname: b.nickname, roleId: String(b.roleId || ''), label: b.label });
      else if (b.op === 'removeMember') await team.removeMember(String(b.nickname || ''), { by: me.nickname });
      else if (b.op === 'saveRoles') {
        await store.write({ op: 'set', path: 'settings/roles', data: { roles: b.roles } }, { by: me.nickname, member: me });
      } else return res.status(400).json({ error: 'bad op' });
      await team.db?.log?.(me.nickname, 'board', 'team:' + b.op, [b.nickname, b.roleId].filter(Boolean).join(' '));
      res.json({ ok: true });
    } catch (err) {
      if (!err.status) console.error('team change failed', err?.message || err);
      res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not save' });
    }
  });

  r.use('/api/board', api);
  return r;
}

/** Who is signed in, for the page: role and LINE profile, never the LINE user id. */
export const publicMember = (m) => ({
  nickname: m.nickname, admin: !!m.admin, manage: !!m.manage, roleId: m.roleId || 'tutor', roleName: m.roleName || '',
  pages: { ...(m.pages || {}) }, lineName: String(m.line_name || ''),
  picture: /^https:\/\//.test(m.line_picture || '') ? m.line_picture : '',
});

// Runs in the browser before the dashboard's own script. The dashboard was built for
// claude.ai and asks for window.claude.use("db") / use("user"); this gives it the same
// small interface, backed by the Delta server and the team Sheet:
//   db.collection(name).onSnapshot / add / doc(id)      db.doc(path).onSnapshot / get / set / update / delete / create
// create(data) saves only when the document isn't there yet; when it is, it rejects with code "exists" (HTTP 409).
// Sign-in is LINE (LIFF). Only team members linked to Delta get in.
//
// Demo mode (/board?demo=1, &role=tutor for the tutor view) is for people outside the team who
// review the board: made-up data kept in memory, no sign-in, and not one request to /api/board.
(function () {
  'use strict';
  const CFG = window.DELTA_BOARD || {};
  const POLL_MS = 8000;
  /** { role: 'partner' | 'tutor' } when the address says ?demo=1, else null. Decided once, when the page loads. */
  const DEMO = (() => {
    try {
      const q = new URL(location.href).searchParams;
      return q.get('demo') === '1' ? { role: q.get('role') === 'tutor' ? 'tutor' : 'partner' } : null;
    } catch (_) { return null; }
  })();
  // Demo and real data never mix: with demo on, a call to the board's API fails here, before the network.
  if (DEMO && typeof window.fetch === 'function') {
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => (/\/api\/board(\/|$|\?)/.test(String((input && input.url) || input))
      ? Promise.reject(new Error('Demo mode: the board server is not used'))
      : realFetch(input, init));
  }
  let docs = {};            // path -> data
  let etag = '';
  let pending = 0;
  let me = null;
  let polling = null;
  const listeners = new Set();

  // ---------- small helpers ----------
  const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const newId = () => {
    const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const b = crypto.getRandomValues(new Uint8Array(20));
    return Array.from(b, (x) => a[x % a.length]).join('');
  };
  const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  function deepMerge(base, patch) {
    const out = Object.assign({}, base || {});
    for (const k of Object.keys(patch || {})) out[k] = isPlain(patch[k]) && isPlain(out[k]) ? deepMerge(out[k], patch[k]) : patch[k];
    return out;
  }
  async function http(url, opts) {
    if (DEMO) throw new Error('Demo mode: the board server is not used');
    const r = await fetch(url, Object.assign({ credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } }, opts || {}));
    let body = null;
    if (r.status !== 304) { try { body = await r.json(); } catch (_) { body = null; } }
    return { status: r.status, ok: r.ok, body, etag: r.headers.get('ETag') };
  }

  // ---------- full-screen message (sign-in problems) ----------
  function overlay(title, text, { button, choices } = {}) {
    let el = document.getElementById('delta-overlay');
    if (!el) {
      el = document.createElement('div');
      el.id = 'delta-overlay';
      el.style.cssText = 'position:fixed;inset:0;z-index:99999;display:grid;place-items:center;background:#FDFCF4;color:#1F2A1D;'
        + 'font-family:"Nunito",system-ui,sans-serif;padding:24px';
      document.body.appendChild(el);
    }
    el.innerHTML = '';
    const card = document.createElement('div');
    card.style.cssText = 'max-width:420px;width:100%;background:#FFFFFF;border:1px solid #DCE6D6;border-radius:20px;padding:28px;text-align:center';
    const h = document.createElement('div'); h.textContent = title; h.style.cssText = 'font-size:20px;font-weight:700;margin-bottom:10px';
    const p = document.createElement('div'); p.textContent = text; p.style.cssText = 'font-size:15px;color:#5F6B5B;line-height:1.6';
    card.append(h, p);
    if (button) {
      const a = document.createElement('a'); a.textContent = button.label; a.href = button.href;
      a.style.cssText = 'display:inline-block;margin-top:18px;background:#0B5C03;color:#FDFCF4;font-weight:700;border-radius:999px;padding:10px 22px;text-decoration:none';
      card.append(a);
    }
    if (choices && choices.names.length) {
      // "Who are you?": one button per team name this person may link as (no typing).
      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-top:18px';
      for (const name of choices.names) {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = name;
        b.style.cssText = 'font:inherit;font-size:16px;font-weight:700;background:#F3F7EF;color:#0B5C03;border:1px solid #DCE6D6;border-radius:999px;padding:10px 20px;cursor:pointer';
        b.onclick = () => choices.pick(name, b);
        wrap.append(b);
      }
      card.append(wrap);
    }
    el.append(card);
  }
  const openInLine = () => (CFG.liffId ? { label: 'Open in LINE', href: 'https://liff.line.me/' + CFG.liffId } : null);

  // ---------- first sign-in: tap your name ----------
  function pickName(names, text) {
    return new Promise((resolve) => {
      const pick = async (name, btn) => {
        btn.disabled = true; btn.textContent = name + '…';
        const r = await http('/api/board/link', { method: 'POST', body: JSON.stringify({ idToken: window.liff.getIDToken(), nickname: name }) }).catch(() => ({ ok: false, body: null }));
        if (r.ok) { el().remove(); resolve(r.body.member); return; }
        overlay("Couldn't link", (r.body && r.body.error) || 'Try again in a minute.', { choices: { names, pick } });
      };
      overlay('Who are you?', text || 'Tap your name to link this LINE account (once).', { choices: { names, pick } });
    });
  }
  const el = () => document.getElementById('delta-overlay');

  /** After LINE sign-in the address keeps ?code=&state=&liffClientId=&liffRedirectUri=: drop them, keep the #page. */
  function cleanUrl() {
    try {
      const u = new URL(location.href);
      let changed = false;
      for (const k of ['code', 'state', 'liffClientId', 'liffRedirectUri', 'liff.state', 'error', 'error_description', 'friendship_status_changed']) {
        if (u.searchParams.has(k)) { u.searchParams.delete(k); changed = true; }
      }
      if (changed && window.history && window.history.replaceState) window.history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
    } catch (_) { /* old browsers: leave it */ }
  }

  // ---------- sign-in ----------
  async function signIn() {
    const r = await http('/api/board/me');
    if (r.ok) return r.body.member;
    if (!CFG.liffId || !window.liff) {
      overlay("The board can't open yet", "The board's LINE Login (LIFF) isn't set up. The admin follows the steps in the README.");
      return null;
    }
    await window.liff.init({ liffId: CFG.liffId });
    cleanUrl();
    if (!window.liff.isLoggedIn()) {
      window.liff.login({ redirectUri: location.href });
      return new Promise(() => {}); // leaving the page
    }
    const login = await http('/api/board/login', { method: 'POST', body: JSON.stringify({ idToken: window.liff.getIDToken() }) });
    if (login.ok) return login.body.member;
    if (login.status === 401 && !sessionStorage.getItem('delta-relogin')) {
      // The LINE token was stale: sign in again once.
      sessionStorage.setItem('delta-relogin', '1');
      window.liff.logout();
      window.liff.login({ redirectUri: location.href });
      return new Promise(() => {});
    }
    if (login.status === 403 && login.body && login.body.code === 'not_linked' && (login.body.choices || []).length) {
      return pickName(login.body.choices, login.body.error);
    }
    overlay("Can't open the board", (login.body && login.body.error) || 'Sign-in failed', { button: openInLine() });
    return null;
  }

  // ---------- data ----------
  function docSnap(path) {
    const d = docs[path];
    return {
      id: path.split('/')[1], ref: { path, id: path.split('/')[1] }, exists: d != null,
      data: () => clone(d), metadata: { fromCache: false, hasPendingWrites: pending > 0 },
    };
  }
  function collSnap(coll, changed) {
    const list = Object.keys(docs).filter((p) => p.split('/')[0] === coll).sort().map(docSnap);
    const changes = [...(changed || [])].filter((p) => p.split('/')[0] === coll).map((p) => ({ type: docs[p] == null ? 'removed' : 'modified', doc: docSnap(p) }));
    return {
      docs: list, size: list.length, empty: !list.length, forEach: (fn) => list.forEach(fn),
      metadata: { fromCache: false, hasPendingWrites: pending > 0 }, docChanges: () => changes,
    };
  }
  function fire(l, changed) {
    try { l.cb(l.kind === 'doc' ? docSnap(l.key) : collSnap(l.key, changed)); } catch (err) { console.error(err); }
  }
  function setDocs(next) {
    const changed = new Set();
    for (const p of new Set([...Object.keys(docs), ...Object.keys(next)])) {
      if (JSON.stringify(docs[p]) !== JSON.stringify(next[p])) changed.add(p);
    }
    docs = next;
    if (!changed.size) return;
    for (const l of listeners) {
      const hit = l.kind === 'doc' ? changed.has(l.key) : [...changed].some((p) => p.split('/')[0] === l.key);
      if (hit) fire(l, changed);
    }
  }
  function listen(kind, key, cb, err) {
    const l = { kind, key, cb, err };
    listeners.add(l);
    setTimeout(() => listeners.has(l) && fire(l, new Set()), 0); // first snapshot, like the original
    return () => listeners.delete(l);
  }
  // Tells the page whether the last refresh reached the server (for its Live / Reconnecting light).
  function status(ok) {
    try { window.dispatchEvent(new CustomEvent('delta-board-status', { detail: { ok } })); } catch (_) { /* old browsers */ }
  }
  async function load() {
    if (DEMO) { status(true); return true; }
    let r;
    try {
      r = await http('/api/board/data', { headers: etag ? { 'If-None-Match': '"' + etag + '"' } : {} });
    } catch (err) {
      status(false);
      throw err;
    }
    if (r.status === 304) { status(true); return true; }
    if (r.status === 401) {
      stopPolling();
      overlay('Signed out', 'Open the board again from the Delta menu in LINE', { button: openInLine() });
      for (const l of listeners) l.err && l.err({ code: 'revoked' });
      return false;
    }
    if (!r.ok) { status(false); return false; }
    status(true);
    etag = r.body.etag;
    if (!pending) setDocs(r.body.docs || {});
    return true;
  }
  function startPolling() {
    stopPolling();
    polling = setInterval(() => { if (!document.hidden && !pending) load().catch(() => {}); }, POLL_MS);
  }
  function stopPolling() { if (polling) clearInterval(polling); polling = null; }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && polling) load().catch(() => {}); });

  async function write(op, path, data) {
    if (DEMO) return demoWrite(op, path, data);
    const before = docs[path];
    const next = Object.assign({}, docs);
    if (op === 'delete') delete next[path];
    else if (op === 'create') { if (before == null) next[path] = clone(data); } // never painted over a document that is there
    else next[path] = op === 'update' ? deepMerge(before, data) : clone(data);
    pending++;
    setDocs(next); // show it now
    try {
      let r;
      try {
        r = await http('/api/board/write', { method: 'POST', body: JSON.stringify({ op, path, data }) });
      } catch (err) {
        r = { ok: false, status: 0, body: null };
      }
      if (!r.ok) {
        // Not saved: put the document back as it was, so the screen matches the Sheet.
        const back = Object.assign({}, docs);
        if (before == null) delete back[path]; else back[path] = before;
        setDocs(back);
        throw Object.assign(new Error((r.body && r.body.error) || 'Could not save'), { code: r.status === 401 ? 'revoked' : r.status === 409 ? 'exists' : 'failed' });
      }
    } finally {
      pending--;
      etag = '';
      await load().catch(() => {});
    }
  }

  const docRef = (path) => ({
    id: path.split('/')[1], path,
    onSnapshot: (cb, err) => listen('doc', path, cb, err),
    get: async () => docSnap(path),
    set: (data, opts) => write(opts && opts.merge && docs[path] ? 'update' : 'set', path, data),
    update: (data) => write('update', path, data),
    delete: () => write('delete', path),
    /** Save only if nothing is there yet: two people making the same thing get one document, the second gets code "exists". */
    create: (data) => write('create', path, data),
  });
  const collRef = (name) => ({
    id: name,
    doc: (id) => docRef(name + '/' + (id || newId())),
    add: async (data) => { const ref = docRef(name + '/' + newId()); await ref.set(data); return ref; },
    onSnapshot: (cb, err) => listen('coll', name, cb, err),
    get: async () => collSnap(name),
  });
  const db = { collection: collRef, doc: (path) => docRef(path) };

  let ready = null;
  function connect() {
    ready ||= (async () => {
      try {
        if (DEMO) { demoStart(); status(true); return db; }
        me = await signIn();
        if (!me) return null;
        if (!(await load())) return null;
        startPolling();
        return db;
      } catch (err) {
        console.error(err);
        overlay("Can't open the board", 'Could not connect. Try opening it again.', { button: openInLine() });
        return null;
      }
    })();
    return ready;
  }

  // ---------- who am I, roles and the Team page ----------
  const LEVEL = { none: 0, view: 1, edit: 2 };
  /** The signed-in member for the page: never a LINE user id (the server doesn't send one). */
  function meInfo() {
    return {
      name: me.nickname, nickname: me.nickname, admin: !!me.admin, manage: !!me.manage,
      roleId: me.roleId || 'tutor', roleName: me.roleName || '', pages: clone(me.pages || {}),
      lineName: me.lineName || '', picture: me.picture || '',
    };
  }
  /** can() = true (old pages); can('finance') / can('tasks', 'edit') = the role allows it. */
  function canDo(page, level) {
    if (!page || !me) return !!me;
    if (!me.pages || !(page in me.pages)) return !!me.manage;
    return (LEVEL[me.pages[page]] || 0) >= (LEVEL[level || 'view'] || 1);
  }
  /**
   * Team page (partners): team({ op: 'setAccess', nickname, roleId }) | addMember | removeMember | saveRoles.
   * Resolves { ok: true } after the data (and my own role) reload; rejects with the server's message.
   */
  async function teamOp(body) {
    if (DEMO) return demoTeam(body || {});
    const r = await http('/api/board/team', { method: 'POST', body: JSON.stringify(body || {}) }).catch(() => ({ ok: false, status: 0, body: null }));
    if (!r.ok) throw Object.assign(new Error((r.body && r.body.error) || 'Could not save'), { code: r.status === 401 ? 'revoked' : r.status === 403 ? 'forbidden' : 'failed' });
    const who = await http('/api/board/me').catch(() => null);
    if (who && who.ok && who.body && who.body.member) me = who.body.member;
    etag = '';
    await load().catch(() => {});
    return { ok: true };
  }

  /**
   * Recent activity: who did what, when and where (board or LINE), newest first. The server
   * filters by my role and sends no LINE ids. Resolves [] when it can't be read and nothing
   * was read before; a request that fails later (no signal, a server error) gives the last
   * list that did arrive, so a dropped connection never reads as "nobody did anything".
   * A refusal (401 / 403: signed out, or my role changed) forgets that list.
   */
  let lastActivity = [];
  async function activity() {
    const text = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
    const clean = (list) => (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object' && text(x.text, 1))
      .map((x) => ({ at: text(x.at, 40), who: text(x.who, 60), where: text(x.where, 30), text: text(x.text, 300), page: text(x.page, 20) }));
    if (DEMO) return clean(demoActivity.filter((x) => canDo(x.page)).slice(0, 30));
    try {
      const r = await http('/api/board/activity');
      if (r.ok && r.body && Array.isArray(r.body.items)) lastActivity = clean(r.body.items).slice(0, 30);
      else if (r.status === 401 || r.status === 403) lastActivity = [];
    } catch (_) { /* keep the last list */ }
    return lastActivity.map((x) => Object.assign({}, x));
  }

  // ---------- demo mode: made-up data in memory, nothing saved, no server ----------
  let demoActivity = [];
  const PAGE_OF = { tasks: 'tasks', milestones: 'timeline', classes: 'classes', finance: 'finance', decisions: 'decisions',
    meetings: 'meetings', notes: 'notes', research: 'feedback', members: 'team' };
  const pageOfPath = (path) => (path === 'settings/budget' || path === 'settings/pay' ? 'finance' : path === 'settings/roles' ? 'team' : PAGE_OF[path.split('/')[0]] || null);
  const DEMO_PAGES = ['dashboard', 'brands', 'tasks', 'classes', 'finance', 'timeline', 'decisions', 'meetings', 'notes', 'feedback', 'team'];
  const demoRoles = () => ((docs['settings/roles'] || {}).roles || []);
  /** The demo member with the pages of its role (like the server's answer to "who am I"). */
  function demoMember(nickname) {
    const m = Object.values(docs).find((x) => x && x.nickname === nickname && x.roleId) || {};
    const role = demoRoles().find((r) => r.id === m.roleId) || demoRoles().find((r) => r.id === 'tutor') || { id: 'tutor', name: 'Tutor', pages: {} };
    const pages = {};
    for (const p of DEMO_PAGES) pages[p] = role.pages[p] || 'none';
    return { nickname, admin: role.id === 'partner', manage: !!role.manage, roleId: role.id, roleName: role.name, pages, lineName: m.lineName || '', picture: '' };
  }
  function demoStart() {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const made = demoData(today, Date.now());
    docs = made.docs;
    demoActivity = made.activity;
    me = demoMember(DEMO.role === 'tutor' ? 'Dao' : 'Alex');
    demoFilter();
  }
  /** Like the server: a meeting's "decisions" lines only reach a role that may open Decisions. */
  const blindMeeting = (path) => path.split('/')[0] === 'meetings' && !canDo('decisions');
  const withoutDecisions = (v) => { const { decisions, ...rest } = v || {}; return rest; };
  /** Like the server: a role only gets the documents of pages it may open, and meetings without decision text when Decisions is closed to it. */
  function demoFilter() {
    const next = {};
    for (const [p, v] of Object.entries(docs)) { const page = pageOfPath(p); if (page ? canDo(page) : me.manage) next[p] = blindMeeting(p) ? withoutDecisions(v) : v; }
    setDocs(next);
  }
  const demoError = (msg, code) => Object.assign(new Error(msg), { code: code || 'failed' });
  /** What a board write looks like in the activity list (titles only; money and notes are never listed). */
  function demoDescribe(op, path, before, after) {
    const coll = path.split('/')[0];
    const kind = { tasks: 'task', meetings: 'meeting', decisions: 'decision', classes: 'class', milestones: 'milestone' }[coll];
    if (!kind) return '';
    const name = '"' + String((after || before || {}).title || (after || before || {}).course || 'Untitled').slice(0, 80) + '"';
    if (op === 'delete') return 'deleted the ' + kind + ' ' + name;
    if (!before) return (kind === 'meeting' && after.status === 'planned' ? 'planned the meeting ' : 'added the ' + kind + ' ') + name;
    if (kind === 'task' && after.status !== before.status) {
      const label = { todo: 'To do', doing: 'In progress', blocked: 'Blocked', done: 'Done' }[after.status] || after.status;
      return 'moved ' + name + ' to ' + label + (after.status === 'blocked' ? (after.blocker ? ': ' + String(after.blocker).slice(0, 120) : ', no reason given') : '');
    }
    return 'updated the ' + kind + ' ' + name;
  }
  async function demoWrite(op, path, data) {
    const page = pageOfPath(path);
    const allowed = path.split('/')[0] === 'members' ? false : path === 'settings/roles' ? me.manage : page ? canDo(page, 'edit') : me.manage;
    if (!allowed) throw demoError("Your role can't change this", 'forbidden');
    const before = docs[path];
    if (op === 'create' && before != null) throw demoError('exists', 'exists'); // like the server's 409
    // Without Decisions view a meeting's decisions can't be changed, and none are shown back. This store holds what that role
    // may see (its meetings have no decisions), so the field is dropped here; the server keeps the stored lines instead.
    if (op !== 'delete' && blindMeeting(path)) data = withoutDecisions(data);
    const next = Object.assign({}, docs);
    if (op === 'delete') delete next[path];
    else next[path] = op === 'update' ? deepMerge(before, data) : clone(data);
    const what = demoDescribe(op, path, before, next[path]);
    if (what) demoActivity.unshift({ at: new Date().toISOString(), who: me.nickname, where: 'board', text: what, page });
    setDocs(next); // memory only: a reload brings the sample data back
    status(true);
  }
  /** The Team page in demo mode: the same four changes, in memory. */
  async function demoTeam(b) {
    if (!me.manage) throw demoError('Only partners can manage the team', 'forbidden');
    const next = Object.assign({}, docs);
    const key = Object.keys(next).find((p) => p.split('/')[0] === 'members' && next[p].nickname === b.nickname);
    const role = demoRoles().find((r) => r.id === b.roleId) || demoRoles().find((r) => r.id === 'tutor');
    const asRole = (m) => Object.assign({}, m, { roleId: role.id, roleName: role.name, roleColor: role.color, admin: role.id === 'partner', manage: !!role.manage });
    if (b.op === 'setAccess' && key) next[key] = asRole(next[key]);
    else if (b.op === 'addMember' && String(b.nickname || '').trim() && !key) {
      const nickname = String(b.nickname).trim().slice(0, 30);
      next['members/m-' + (nickname.toLowerCase().replace(/[^a-z0-9]+/g, '-') || newId())] = asRole({ nickname, aliases: [], label: String(b.label || '').slice(0, 30), linked: false, lineName: '', picture: '' });
    } else if (b.op === 'removeMember' && key) delete next[key];
    else if (b.op === 'saveRoles' && Array.isArray(b.roles)) next['settings/roles'] = { roles: clone(b.roles), updated: new Date().toISOString(), by: me.nickname };
    else throw demoError('bad op');
    docs = next;
    if (b.op !== 'saveRoles') {
      demoActivity.unshift({ at: new Date().toISOString(), who: me.nickname, where: 'board', page: 'team',
        text: b.op === 'setAccess' ? 'made ' + b.nickname + ' ' + role.name : b.op === 'addMember' ? 'added ' + String(b.nickname).trim() + ' to the team' : 'removed ' + b.nickname + ' from the team' });
    }
    me = demoMember(me.nickname);
    docs = {}; // every listener hears the new team list
    setDocs(next);
    demoFilter();
    status(true);
    return { ok: true };
  }

  /**
   * The sample board: invented people (Alex, Bam, Chai, Dao, Fern), invented courses, money and pay bands.
   * Dates are counted from today so the board always looks current. Nothing here is real team data.
   */
  function demoData(today, nowMs) {
    const [Y, M, D] = today.split('-').map(Number);
    const d = (n) => new Date(Date.UTC(Y, M - 1, D + n)).toISOString().slice(0, 10);
    const stampAt = (n, hhmm) => d(n) + 'T' + hhmm + ':00+07:00';
    const ago = (minutes) => new Date(nowMs - minutes * 60000).toISOString();
    /** A day in this month (n = 0) or an earlier one, never after today. */
    const md = (n, day) => { const x = new Date(Date.UTC(Y, M - 1 + n, Math.min(day, 28))).toISOString().slice(0, 10); return x > today ? today : x; };
    const all = (level) => Object.fromEntries(DEMO_PAGES.map((p) => [p, level]));
    const roles = [
      { id: 'partner', name: 'Partner', color: '#0B5C03', locked: true, manage: true, pages: all('edit') },
      { id: 'tutor', name: 'Tutor', color: '#3E7CB1', manage: false, pages: Object.assign(all('none'), { dashboard: 'view', brands: 'view', tasks: 'edit', classes: 'edit', timeline: 'edit', meetings: 'view', team: 'view' }) },
      { id: 'ops', name: 'Operations', color: '#A1466F', manage: false, pages: Object.assign(all('view'), { tasks: 'edit', timeline: 'edit', meetings: 'edit', notes: 'none' }) },
    ];
    const mem = (nickname, roleId, label, extra) => {
      const r = roles.find((x) => x.id === roleId);
      return Object.assign({ nickname, aliases: [], label, roleId, roleName: r.name, roleColor: r.color, admin: roleId === 'partner', manage: !!r.manage, linked: true, lineName: '', picture: '' }, extra || {});
    };
    const task = (title, owner, stream, status, extra) => Object.assign({ title, owner, stream, status, priority: 'med', start: '', due: '', blocker: '', notify: true, parent: '', meeting: '', created: stampAt(-9, '10:00'), updated: stampAt(-1, '16:00') }, extra || {});
    const cls = (n, time, end, course, brand, tutor, students, hours, status) => ({ date: d(n), time, end, course, brand, tutor, students, hours, status: status || 'planned', note: '' });
    const fin = (date, type, amount, brand, category, note, by) => ({ date, type, amount, brand, category, note, by, created: date + 'T09:00:00+07:00', updated: date + 'T09:00:00+07:00' });
    const docs = {
      'settings/roles': { roles, updated: '', by: '' },
      'members/m-alex': mem('Alex', 'partner', 'lead', { lineName: 'alex.sample' }),
      'members/m-bam': mem('Bam', 'partner', 'academics'),
      'members/m-chai': mem('Chai', 'tutor', 'tutor', { aliases: ['Chaiyo'] }),
      'members/m-dao': mem('Dao', 'tutor', 'tutor'),
      'members/m-fern': mem('Fern', 'ops', 'operations', { linked: false }),

      'tasks/t1': task('Plan the open-house week', 'Alex', 'Both', 'doing', { priority: 'high', start: d(-6), due: d(4), meeting: 'g1' }),
      'tasks/t2': task('Book the room for the open house', 'Fern', 'Both', 'done', { parent: 't1', due: d(-1), updated: stampAt(-1, '11:20') }),
      'tasks/t3': task('Poster for the open house', 'Dao', 'LITE', 'doing', { parent: 't1', start: d(-2), due: d(2), meeting: 'g1', action: 'Dao: Poster for the open house (' + d(2) + ')' }),
      'tasks/t4': task('Marketing plan (sample)', 'Bam', 'LITE', 'blocked', { priority: 'high', start: d(-4), due: d(3), blocker: 'Waiting for the price list from Alex' }),
      'tasks/t5': task('Slides for Algebra warm-up, week 2', 'Chai', 'Uni', 'todo', { due: d(1) }),
      'tasks/t6': task('Mock test paper A', 'Chai, Dao', 'LITE', 'todo', { start: d(2), due: d(6) }),
      'tasks/t7': task('Update the course page', 'Fern', 'Uni', 'todo', { priority: 'low', due: d(-2) }),
      'tasks/t8': task('Collect the feedback forms', 'Dao', 'Both', 'done', { due: d(-3), updated: stampAt(0, '09:10') }),
      'tasks/t9': task('Set up the practice quiz bank', 'Bam', 'Uni', 'doing', { start: d(-8), due: d(12) }),
      'tasks/t10': task('Order whiteboard markers', 'Unassigned', 'Both', 'todo', { priority: 'low' }),
      'tasks/t11': task('Welcome message for new students', 'Alex', 'LITE', 'done', { due: d(-5), updated: stampAt(-5, '14:00') }),
      'tasks/t12': task('Call the print shop', 'Fern', 'Both', 'todo', { due: d(2), meeting: 'g1', action: 'Fern: Call the print shop (' + d(2) + ')' }),

      'milestones/ms1': { title: 'Open-house week', date: d(9), stream: 'Both', done: false },
      'milestones/ms2': { title: 'Mock exam day', date: d(16), stream: 'LITE', done: false },
      'milestones/ms3': { title: 'Term 2 starts', date: d(24), stream: 'Uni', done: false },
      'milestones/ms4': { title: 'New website live', date: d(-5), stream: 'Both', done: true },

      'classes/c1': cls(0, '18:00', '19:30', 'Algebra warm-up', 'Uni', 'Chai', 6, 1.5),
      'classes/c2': cls(1, '10:00', '12:00', 'Essay clinic', 'LITE', 'Dao', 4, 2),
      'classes/c3': cls(3, '18:00', '19:30', 'Physics lab prep', 'Uni', 'Chai', 5, 1.5),
      'classes/c4': cls(5, '10:00', '12:00', 'Essay clinic', 'LITE', 'Dao', 4, 2),
      'classes/c5': cls(-2, '18:00', '19:30', 'Algebra warm-up', 'Uni', 'Chai', 6, 1.5, 'done'),
      'classes/c6': cls(-6, '10:00', '12:00', 'Essay clinic', 'LITE', 'Dao', 3, 2, 'done'),
      'classes/c7': cls(-9, '18:00', '', 'Physics lab prep', 'Uni', 'Chai', 0, 0, 'cancelled'),

      'decisions/g1-0': { title: 'Run an open-house week before term 2', area: 'Meeting', status: 'agreed', outcome: 'Weekly team meeting (sample) · ' + d(-3), owner: '', due: '', meeting: 'g1', source: 'line', created: stampAt(-3, '20:10'), updated: stampAt(-3, '20:10') },
      'decisions/d2': { title: 'Which course opens next?', area: 'Courses', status: 'open', outcome: '', owner: 'Alex', due: d(5), meeting: '', source: 'board', created: stampAt(-4, '10:00'), updated: stampAt(-4, '10:00') },
      'decisions/d3': { title: 'Weekend classes: yes or no?', area: 'Operations', status: 'open', outcome: '', owner: 'Bam', due: d(-1), meeting: '', source: 'line', created: stampAt(-7, '10:00'), updated: stampAt(-7, '10:00') },
      'decisions/d4': { title: 'One shared slide template', area: 'Operations', status: 'agreed', outcome: 'Everyone uses the green template from next week.', owner: 'Bam', due: '', meeting: '', source: 'board', created: stampAt(-10, '10:00'), updated: stampAt(-8, '15:00') },
      'decisions/d5': { title: 'Printed handouts for every class', area: 'Other', status: 'dropped', outcome: 'Too slow to prepare. Files are shared online.', owner: '', due: '', meeting: '', source: 'board', created: stampAt(-14, '10:00'), updated: stampAt(-12, '15:00') },

      'meetings/g1': { title: 'Weekly team meeting (sample)', date: d(-3), time: '19:00', attendees: 'Alex, Bam, Fern', source: 'line',
        notes: 'Open house: one week, two evening sessions. Fern checks the room, Dao makes the poster.',
        decisions: 'Run an open-house week before term 2\nKeep every class at 8 students or fewer',
        actions: 'Dao: Poster for the open house (' + d(2) + ')\nFern: Call the print shop (' + d(2) + ')\nChai: Draft the quiz for week 3\n?: Tidy the shared drive',
        created: stampAt(-3, '20:10'), updated: stampAt(-3, '20:10') },
      'meetings/g2': { title: 'Term 2 planning', date: d(3), end: d(4), time: '21:00', end_time: '22:00', attendees: 'Alex, Bam, Chai', status: 'planned', notes: '', decisions: '', actions: '', source: 'line', created: ago(120), updated: ago(120) },
      'meetings/g3': { title: 'Tutor sync', date: d(8), time: '13:30', end_time: '', attendees: 'Bam, Chai, Dao', status: 'planned', notes: 'Agenda: mock test paper, class sizes.', decisions: '', actions: '', source: 'board', created: stampAt(-1, '12:00'), updated: stampAt(-1, '12:00') },
      'meetings/g4': { title: 'Budget check-in', date: d(-1), time: '17:00', end_time: '', attendees: 'Alex, Bam', status: 'planned', notes: '', decisions: '', actions: '', source: 'board', created: stampAt(-5, '12:00'), updated: stampAt(-5, '12:00') },
      'meetings/g0': { title: 'Kick-off (sample)', date: d(-12), attendees: 'Alex, Bam', notes: 'First plan for the term. Sample notes only.', decisions: '', actions: '', source: 'board', created: stampAt(-12, '18:00'), updated: stampAt(-12, '18:00') },

      'notes/n1': { title: 'About this demo', body: 'Everything on this board is sample data: the people, courses, money and pay bands are invented.\nChanges you make stay in this browser tab and are gone after a reload.', updated: stampAt(0, '08:00') },
      'notes/n2': { title: 'How a class is run (sample)', body: 'Small groups, 90 to 120 minutes.\nThe tutor posts the slides the day before.', updated: stampAt(-6, '13:00') },
      'notes/n3': { title: 'Open-house checklist (sample)', body: '- Room booked\n- Poster printed\n- Sign-up form shared', updated: stampAt(-2, '17:30') },

      'finance/f1': fin(md(0, 1), 'income', 18000, 'Uni', 'Course fees', 'Algebra warm-up group', 'Alex'),
      'finance/f2': fin(md(0, 2), 'expense', 6400, 'Uni', 'Tutor pay', 'Sample pay run', 'Alex'),
      'finance/f3': fin(md(0, 2), 'expense', 1500, 'Both', 'Tools & software', 'Video call plan', 'Bam'),
      'finance/f4': fin(md(-1, 4), 'income', 22500, 'LITE', 'Course fees', 'Essay clinic', 'Alex'),
      'finance/f5': fin(md(-1, 12), 'expense', 9200, 'LITE', 'Tutor pay', '', 'Alex'),
      'finance/f6': fin(md(-1, 20), 'expense', 3000, 'Both', 'Ads', 'Open-house posts', 'Bam'),
      'finance/f7': fin(md(-2, 6), 'income', 15000, 'Uni', 'Course fees', '', 'Alex'),
      'finance/f8': fin(md(-2, 15), 'expense', 7100, 'Uni', 'Tutor pay', '', 'Alex'),
      'finance/f9': fin(md(-3, 9), 'income', 9000, 'LITE', 'Course fees', '', 'Bam'),
      'finance/f10': fin(md(-3, 18), 'expense', 4800, 'Both', 'Venue', 'Room for the trial class', 'Bam'),
      'settings/budget': { monthly: 12000 },
      // made-up bands, only to show how the calculator splits fees
      'settings/pay': { bands: [{ from: 1, to: 3, tutor: 52 }, { from: 4, to: 8, tutor: 46 }, { from: 9, to: null, tutor: 38 }], updated: stampAt(-20, '10:00'), by: 'Alex' },

      'research/config': { sheetUrl: '', target: 40, lastSync: stampAt(0, '08:00') },
      'research/summary': { total: 26, updatedAt: stampAt(0, '08:00'), questions: [
        { title: 'How clear was the class?', type: 'scale', n: 26, avg: 4.2, median: 4, max: 5, options: [{ label: '1', count: 0 }, { label: '2', count: 1 }, { label: '3', count: 4 }, { label: '4', count: 10 }, { label: '5', count: 11 }] },
        { title: 'Which topic should come next?', type: 'choice', n: 24, options: [{ label: 'Exam practice', count: 11 }, { label: 'Essay feedback', count: 8 }, { label: 'Study skills', count: 5 }] },
        { title: 'Anything to improve?', type: 'text', n: 9, samples: ['More worked examples, please.', 'Share the slides a day earlier.', 'The small group size is great.'] },
      ] },
    };
    const act = (minutes, who, where, page, text) => ({ at: ago(minutes), who, where, page, text });
    const activity = [
      act(25, 'Bam', 'board', 'tasks', 'moved "Marketing plan (sample)" to Blocked: Waiting for the price list from Alex'),
      act(120, 'Alex', 'LINE group', 'meetings', 'planned the meeting "Term 2 planning"'),
      act(300, 'Dao', 'LINE 1:1', 'tasks', 'marked "Collect the feedback forms" done'),
      act(60 * 21, 'Fern', 'board', 'tasks', 'moved "Book the room for the open house" to Done'),
      act(60 * 26, 'Chai', 'LINE group', 'tasks', 'added the task "Mock test paper A"'),
      act(60 * 30, 'Bam', 'board', 'meetings', 'planned the meeting "Tutor sync"'),
      act(60 * 49, 'Fern', 'board', 'tasks', 'changed the due date of "Call the print shop"'),
      act(60 * 72, 'Alex', 'LINE 1:1', 'decisions', 'recorded the decision "Run an open-house week before term 2"'),
      act(60 * 73, 'Alex', 'LINE 1:1', 'meetings', 'saved the notes of "Weekly team meeting (sample)"'),
      act(60 * 98, 'Bam', 'board', 'classes', 'added the class "Essay clinic"'),
      act(60 * 120, 'Alex', 'board', 'timeline', 'added the milestone "Open-house week"'),
      act(60 * 200, 'Alex', 'board', 'team', 'made Fern Operations'),
    ];
    return { docs, activity };
  }

  window.claude = Object.assign(window.claude || {}, {
    demo: DEMO ? { role: DEMO.role } : null,
    use: async (name) => {
      if (name === 'db') return connect();
      if (name === 'user') {
        await connect();
        return me ? { can: async (page, level) => canDo(page, level), me: async () => meInfo(), team: teamOp, activity } : null;
      }
      return null;
    },
  });
})();

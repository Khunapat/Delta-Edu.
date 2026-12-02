// Runs in the browser before the dashboard's own script. The dashboard was built for
// claude.ai and asks for window.claude.use("db") / use("user"); this gives it the same
// small interface, backed by the Delta server and the team Sheet:
//   db.collection(name).onSnapshot / add / doc(id)      db.doc(path).onSnapshot / get / set / update / delete
// Sign-in is LINE (LIFF). Only team members linked to Delta get in.
(function () {
  'use strict';
  const CFG = window.DELTA_BOARD || {};
  const POLL_MS = 8000;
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
    const before = docs[path];
    const next = Object.assign({}, docs);
    if (op === 'delete') delete next[path];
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
        throw Object.assign(new Error((r.body && r.body.error) || 'Could not save'), { code: r.status === 401 ? 'revoked' : 'failed' });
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
    const r = await http('/api/board/team', { method: 'POST', body: JSON.stringify(body || {}) }).catch(() => ({ ok: false, status: 0, body: null }));
    if (!r.ok) throw Object.assign(new Error((r.body && r.body.error) || 'Could not save'), { code: r.status === 401 ? 'revoked' : r.status === 403 ? 'forbidden' : 'failed' });
    const who = await http('/api/board/me').catch(() => null);
    if (who && who.ok && who.body && who.body.member) me = who.body.member;
    etag = '';
    await load().catch(() => {});
    return { ok: true };
  }

  window.claude = Object.assign(window.claude || {}, {
    use: async (name) => {
      if (name === 'db') return connect();
      if (name === 'user') {
        await connect();
        return me ? { can: async (page, level) => canDo(page, level), me: async () => meInfo(), team: teamOp } : null;
      }
      return null;
    },
  });
})();

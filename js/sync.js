// 云同步：本机 IndexedDB 是主存储，联网后和 Firebase（Spark 免费计划）双向同步。
// 直接用 Firebase 的网页接口（REST），不装大体积的 SDK：
//   登录：Firebase Auth（邮箱 + 密码）；数据：Firestore，集合 items（记录）和 kv（设置项）
//   每个文档只有几个字段：j 完整内容（JSON 文本）、u 更新时间、dev 设备号、del 是否已删除、t 类型、s 服务器时间
// 规则：同一条记录谁的更新时间晚听谁的；删除是“已删除”标记；被覆盖的那一版记进“冲突记录”。
import * as db from './db.js';
import { FIREBASE } from './firebase-config.js';

export const enabled = () => !!(FIREBASE.apiKey && FIREBASE.projectId);

// 下面三个地址只在测试时被换成模拟服务器，正式配置里不写
const AUTH = FIREBASE.authBase || 'https://identitytoolkit.googleapis.com/v1';
const TOKEN = FIREBASE.tokenBase || 'https://securetoken.googleapis.com/v1';
const FSBASE = FIREBASE.fsBase || 'https://firestore.googleapis.com/v1';
const ROOT = () => `projects/${FIREBASE.projectId}/databases/(default)/documents`;

const PAGE = 50;
const OVERLAP_MS = 10000; // 拉取时往前多看 10 秒，防止同一瞬间提交的记录漏掉（重复拉到也没关系）
const POLL_MS = 60000;

class NetError extends Error {}
class AuthError extends Error {}

// ---------- 状态 ----------
export const state = { status: 'idle', lastOk: null, error: '', skew: 0 };
const listeners = new Set();
export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const notify = () => listeners.forEach((fn) => { try { fn(state); } catch { /* ignore */ } });
let onRemote = null; // 拉到了别的设备的新数据时通知界面刷新

// ---------- 网络 ----------
async function http(url, { method = 'POST', headers = {}, body, timeout = 20000 } = {}) {
  const ac = new AbortController();
  const to = setTimeout(() => ac.abort(), timeout);
  let res;
  try {
    res = await fetch(url, { method, headers, body, signal: ac.signal });
  } catch {
    throw new NetError('网络不通');
  } finally {
    clearTimeout(to);
  }
  if (res.status >= 500) throw new NetError('云端暂时不可用');
  let json = null;
  try { json = await res.json(); } catch { /* 没有内容 */ }
  return { ok: res.ok, status: res.status, json };
}

const errMsg = (r) => {
  const e = Array.isArray(r.json) ? r.json[0]?.error : r.json?.error;
  if (r.status === 403 || e?.status === 'PERMISSION_DENIED') return '这个账号没有权限（请确认用的是已登记的账号）';
  return e?.message || `错误 ${r.status}`;
};

// ---------- 登录 ----------
let auth = null; // {email, uid, refreshToken}
let tok = null; // {id, exp}
export const signedIn = () => !!auth;
export const accountEmail = () => auth?.email || '';

const AUTH_ERR = {
  EMAIL_NOT_FOUND: '邮箱或密码不对',
  INVALID_PASSWORD: '邮箱或密码不对',
  INVALID_LOGIN_CREDENTIALS: '邮箱或密码不对',
  INVALID_EMAIL: '邮箱格式不对',
  USER_DISABLED: '这个账号被停用了',
  TOO_MANY_ATTEMPTS_TRY_LATER: '试太多次了，请过几分钟再试',
  MISSING_PASSWORD: '请输入密码',
};
const authText = (m) => AUTH_ERR[(m || '').split(' ')[0]] || `登录失败（${m || '未知原因'}）`;

async function saveAuth(a) { auth = a; await db.setKV('_auth', a); }

async function signOutLocal(msg = '') {
  auth = null;
  tok = null;
  await db.setKV('_auth', null);
  await db.setKV('_cursor', null);
  state.status = 'out';
  state.error = msg;
  notify();
}

async function getToken() {
  if (!auth) throw new AuthError('还没登录');
  if (tok && tok.exp > Date.now() + 60000) return tok.id;
  const r = await http(`${TOKEN}/token?key=${encodeURIComponent(FIREBASE.apiKey)}`, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(auth.refreshToken)}`,
  });
  if (!r.ok) {
    if (r.status >= 400 && r.status < 500) {
      await signOutLocal('登录已失效，请重新登录');
      throw new AuthError('登录已失效，请重新登录');
    }
    throw new NetError('网络不通');
  }
  tok = { id: r.json.id_token, exp: Date.now() + Number(r.json.expires_in || 3600) * 1000 };
  if (r.json.refresh_token && r.json.refresh_token !== auth.refreshToken) await saveAuth({ ...auth, refreshToken: r.json.refresh_token });
  return tok.id;
}

// 带登录凭证请求 Firestore；凭证过期了自动换一次
async function fs(path, body, method = 'POST') {
  for (let i = 0; i < 2; i++) {
    const id = await getToken();
    const r = await http(`${FSBASE}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${id}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401 && i === 0) { tok = null; continue; }
    return r;
  }
  throw new AuthError('登录已失效，请重新登录');
}

// ---------- 数据格式 ----------
const docId = (id) => `x${btoa(unescape(encodeURIComponent(id))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
const colOf = (kind) => (kind === 'i' ? 'items' : 'kv');

function toFields(kind, rec) {
  const isItem = kind === 'i';
  return {
    j: { stringValue: JSON.stringify(isItem ? rec : { k: rec.k, v: rec.v }) },
    u: { stringValue: (isItem ? rec.updatedAt : rec.u) || '' },
    dev: { stringValue: rec.dev || '' },
    del: { booleanValue: isItem && !!rec.deleted },
    t: { stringValue: isItem ? rec.type || '' : 'kv' },
  };
}

// 云端文档 → {rec, s}；rec 是本机格式的记录（items）或 {k, v, u, dev}（kv）
function fromDoc(col, doc) {
  const f = doc.fields || {};
  const j = JSON.parse(f.j?.stringValue || 'null');
  if (!j) return null;
  const s = f.s?.timestampValue || '';
  if (col === 'items') return { rec: j, s };
  return { rec: { k: j.k, v: j.v, u: f.u?.stringValue || '', dev: f.dev?.stringValue || '' }, s };
}

// ---------- 拉取 ----------
const sMs = (s) => Date.parse(s) || 0;

async function runQuery(col, { after, since, limit = PAGE }) {
  const sq = {
    from: [{ collectionId: col }],
    orderBy: [{ field: { fieldPath: 's' }, direction: 'ASCENDING' }, { field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
    limit,
  };
  if (since) sq.where = { fieldFilter: { field: { fieldPath: 's' }, op: 'GREATER_THAN_OR_EQUAL', value: { timestampValue: since } } };
  if (after) sq.startAt = { values: [{ timestampValue: after.s }, { referenceValue: after.name }], before: false };
  const r = await fs(`${ROOT()}:runQuery`, { structuredQuery: sq });
  if (!r.ok) throw new Error(`读取云端失败：${errMsg(r)}`);
  const rows = Array.isArray(r.json) ? r.json : [];
  const rt = rows.find((x) => x.readTime)?.readTime;
  if (rt) state.skew = Date.parse(rt) - Date.now();
  return rows.filter((x) => x.document).map((x) => x.document);
}

async function pullCol(col, cur) {
  let since = null;
  if (cur[col]) since = new Date(sMs(cur[col]) - OVERLAP_MS).toISOString();
  let after = null;
  let maxS = cur[col] || '';
  let total = 0;
  const conflicts = [];
  for (;;) {
    const docs = await runQuery(col, { after, since });
    const parsed = docs.map((d) => fromDoc(col, d)).filter(Boolean);
    if (parsed.length) {
      const res = await db.applyRemote(col === 'items' ? parsed.map((x) => x.rec) : [], col === 'kv' ? parsed.map((x) => x.rec) : []);
      total += res.n;
      conflicts.push(...res.conflicts);
    }
    for (const d of docs) {
      const s = d.fields?.s?.timestampValue || '';
      if (sMs(s) > sMs(maxS)) maxS = s;
    }
    if (docs.length < PAGE) break;
    const last = docs[docs.length - 1];
    after = { s: last.fields.s.timestampValue, name: last.name };
  }
  cur[col] = maxS;
  return { n: total, conflicts };
}

async function pull() {
  const cur = (await db.getKV('_cursor')) || {};
  const a = await pullCol('items', cur);
  const b = await pullCol('kv', cur);
  await db.setKV('_cursor', cur);
  await addConflicts([...a.conflicts, ...b.conflicts]);
  return { n: a.n + b.n, conflicts: a.conflicts.length + b.conflicts.length };
}

// ---------- 上传 ----------
const writeOf = (e) => ({
  update: { name: `${ROOT()}/${colOf(e.kind)}/${docId(e.id)}`, fields: toFields(e.kind, e.rec) },
  updateTransforms: [{ fieldPath: 's', setToServerValue: 'REQUEST_TIME' }],
});
const sizeOf = (e) => JSON.stringify(e.rec).length + 300;
const MAX_DOC = 900000;

async function commit(entries) {
  return fs(`${ROOT()}:commit`, { writes: entries.map(writeOf) });
}

// 被云端拒绝时，看看是不是因为云端已经有更新的版本（那就不是错误，采用云端的）
async function rejected(e, r) {
  if (r.status === 403 || r.status === 400) {
    const g = await fs(`${ROOT()}/${colOf(e.kind)}/${docId(e.id)}`, null, 'GET');
    if (g.ok && g.json?.fields) {
      const doc = fromDoc(colOf(e.kind), g.json);
      if (doc) {
        const remoteNewer = db.cmpVer(e.kind === 'i' ? doc.rec : { u: doc.rec.u, dev: doc.rec.dev }, { u: e.u, updatedAt: e.u, dev: e.dev }) >= 0;
        if (remoteNewer) {
          const res = await db.applyRemote(e.kind === 'i' ? [doc.rec] : [], e.kind === 'k' ? [doc.rec] : []);
          await addConflicts(res.conflicts);
          await db.ackPushed([e]);
          return { stale: true, n: res.n };
        }
      }
    }
  }
  return { stale: false, message: errMsg(r) };
}

async function push() {
  const failed = new Set();
  let lastErr = '';
  let pushed = 0;
  for (;;) {
    const box = (await db.getOutbox()).filter((x) => !failed.has(x.key));
    if (!box.length) break;
    const got = await db.readForPush(box.slice(0, 200));
    const gotKeys = new Set(got.map((x) => x.key));
    const gone = box.slice(0, 200).filter((x) => !gotKeys.has(x.key));
    if (gone.length) await db.ackPushed(gone.map((x) => ({ key: x.key, kind: x.kind, id: x.id, u: '' })));
    const ok = [];
    const batches = [];
    let cur = [];
    let bytes = 0;
    for (const e of got) {
      if (sizeOf(e) > MAX_DOC) { failed.add(e.key); lastErr = '有一条记录太大（可能是图片），没有上传'; continue; }
      if (cur.length >= 25 || bytes + sizeOf(e) > 1500000) { batches.push(cur); cur = []; bytes = 0; }
      cur.push(e);
      bytes += sizeOf(e);
    }
    if (cur.length) batches.push(cur);
    for (const b of batches) {
      const r = await commit(b);
      if (r.ok) { ok.push(...b); continue; }
      for (const e of b) {
        const one = b.length === 1 ? r : await commit([e]);
        if (one.ok) { ok.push(e); continue; }
        const rj = await rejected(e, one);
        if (!rj.stale) { failed.add(e.key); lastErr = rj.message; }
      }
    }
    if (ok.length) { await db.ackPushed(ok); pushed += ok.length; }
    if (!ok.length && !gone.length && !got.length) break;
  }
  if (lastErr) throw new Error(`上传失败：${lastErr}`);
  return pushed;
}

// ---------- 同步 ----------
let running = false;
let again = false;

async function cycle() {
  const a = await pull();
  const pushed = await push();
  if (pushed) { const b = await pull(); a.n += b.n; a.conflicts += b.conflicts; }
  return a;
}

export async function syncNow() {
  if (!enabled() || !auth) return;
  if (running) { again = true; return; }
  running = true;
  state.status = 'syncing';
  notify();
  try {
    let res;
    do {
      again = false;
      const run = async () => cycle();
      res = navigator.locks
        ? await navigator.locks.request('mailatu-sync', async () => run())
        : await run();
    } while (again);
    state.status = 'ok';
    state.lastOk = Date.now();
    state.error = '';
    if (res && (res.n || res.conflicts)) onRemote?.(res);
  } catch (e) {
    if (e instanceof NetError) { state.status = 'offline'; state.error = ''; } else if (e instanceof AuthError) { state.status = 'out'; state.error = e.message; } else { state.status = 'error'; state.error = e.message || String(e); }
  } finally {
    running = false;
    notify();
  }
}

export async function pendingCount() { return (await db.getOutbox()).length; }

// ---------- 第一次登录 ----------
async function cloudHasData() {
  const a = await runQuery('items', { limit: 1 });
  if (a.length) return true;
  return (await runQuery('kv', { limit: 1 })).length > 0;
}

// confirmReplace(n)：云端已有数据、本机也有 n 条记录时询问是否用云端替换，返回 true/false
export async function signIn(email, password, confirmReplace) {
  if (!enabled()) throw new Error('还没有填 Firebase 配置');
  const r = await http(`${AUTH}/accounts:signInWithPassword?key=${encodeURIComponent(FIREBASE.apiKey)}`, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim(), password, returnSecureToken: true }),
  }).catch((e) => { if (e instanceof NetError) throw new Error('网络不通，登录需要联网'); throw e; });
  if (!r.ok) throw new Error(authText(r.json?.error?.message));
  const prevUid = await db.getKV('_syncedUid');
  await saveAuth({ email: email.trim(), uid: r.json.localId, refreshToken: r.json.refreshToken });
  tok = { id: r.json.idToken, exp: Date.now() + Number(r.json.expiresIn || 3600) * 1000 };
  try {
    if (prevUid !== r.json.localId) {
      const has = await cloudHasData();
      if (has) {
        const n = await db.userItemCount();
        if (n > 0 && !(await confirmReplace(n))) { await signOutLocal(''); return { cancelled: true }; }
        await db.resetLocalForSync();
        await db.setKV('_cursor', null);
      } else {
        await db.enqueueAll();
      }
      await db.setKV('_syncedUid', r.json.localId);
    }
  } catch (e) {
    const msg = e instanceof NetError ? '网络不通，登录需要联网' : e.message;
    await signOutLocal('');
    throw new Error(msg);
  }
  state.status = 'idle';
  notify();
  await syncNow();
  if (state.status === 'error' || state.status === 'out') throw new Error(state.error);
  return { cancelled: false };
}

export async function signOut() { await signOutLocal(''); state.status = 'idle'; notify(); }

export async function resetPassword(email) {
  if (!enabled()) throw new Error('还没有填 Firebase 配置');
  const r = await http(`${AUTH}/accounts:sendOobCode?key=${encodeURIComponent(FIREBASE.apiKey)}`, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestType: 'PASSWORD_RESET', email: email.trim() }),
  }).catch((e) => { if (e instanceof NetError) throw new Error('网络不通'); throw e; });
  if (!r.ok) throw new Error(authText(r.json?.error?.message));
}

// ---------- 冲突记录（只留在本机）----------
export async function getConflicts() { return (await db.getKV('_conflicts', [])) || []; }
async function addConflicts(list) {
  if (!list.length) return;
  const cur = await getConflicts();
  await db.setKV('_conflicts', [...list, ...cur].slice(0, 50));
}
export async function removeConflict(i) {
  const cur = await getConflicts();
  cur.splice(i, 1);
  await db.setKV('_conflicts', cur);
}
export async function clearConflicts() { await db.setKV('_conflicts', []); }

// ---------- 启动 ----------
let wired = false;
export async function init(cb) {
  onRemote = cb;
  if (!enabled()) return;
  auth = await db.getKV('_auth');
  if (!wired) {
    wired = true;
    let tmr = null;
    db.hooks.onWrite = () => { clearTimeout(tmr); tmr = setTimeout(() => syncNow(), 1500); };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
    window.addEventListener('online', () => syncNow());
    setInterval(() => { if (!document.hidden && navigator.onLine !== false) syncNow(); }, POLL_MS);
  }
  if (auth) {
    syncNow().then(() => db.compactTombstones(30)).catch(() => {});
  } else {
    state.status = 'out';
  }
}

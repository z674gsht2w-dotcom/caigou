// 本机数据库（IndexedDB）封装
// kv：单个设置项；items：所有记录（按 type 区分）；log：修改记录（谁、何时、从什么改成什么，只留在本机）
// outbox：还没传到云端的改动（云同步用）
//
// 删除 = 打“已删除”标记（deleted:true），记录内容保留 30 天，这样撤销在所有设备上都有效，
// 也不会被另一部手机的旧数据带回来。读取函数一律不返回已删除的记录。

const DB_NAME = 'mailatu-caigou';
const DB_VER = 2;
export const APP_ID = 'mailatu-caigou';
export const SCHEMA = 1;

let dbp = null;

// 同一部手机上开了两个窗口（比如主屏幕 App 和 Safari）时，一边保存了通知另一边刷新
const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('mailatu-caigou') : null;
const changed = () => { try { bc?.postMessage('changed'); } catch { /* 不支持就算了 */ } };
export function onChange(fn) { if (bc) bc.onmessage = () => fn(); }

// 本机有改动时通知同步（同步模块设置）
export const hooks = { onWrite: null };

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv', { keyPath: 'k' });
      if (!d.objectStoreNames.contains('items')) {
        const s = d.createObjectStore('items', { keyPath: 'id' });
        s.createIndex('type', 'type');
      }
      if (!d.objectStoreNames.contains('log')) d.createObjectStore('log', { keyPath: 'seq', autoIncrement: true });
      if (!d.objectStoreNames.contains('outbox')) d.createObjectStore('outbox', { keyPath: 'key' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

function p(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(stores, mode, fn) {
  const d = await open();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let out;
    Promise.resolve()
      .then(() => fn(t))
      .then((v) => { out = v; }, (e) => { try { t.abort(); } catch (_) {} reject(e); });
    t.oncomplete = () => { if (mode === 'readwrite') changed(); resolve(out); };
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('保存失败'));
  });
}

export function uid(prefix) {
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${r}`;
}

// ---------- 设备号和“更新时间”----------
// 只属于这部手机的设置项（不备份、不同步）：记录人、上次备份时间，以及所有以下划线开头的
const LOCAL_KV = new Set(['who', 'lastBackup']);
export const isLocalKey = (k) => k.startsWith('_') || LOCAL_KV.has(k);

let META = null;
async function meta() {
  if (META) return META;
  const d = await run(['kv'], 'readonly', async (t) => ({
    dev: (await p(t.objectStore('kv').get('_deviceId')))?.v,
    maxU: (await p(t.objectStore('kv').get('_maxU')))?.v || '',
  }));
  if (!d.dev) {
    d.dev = `d-${Math.random().toString(36).slice(2, 10)}`;
    await run(['kv'], 'readwrite', (t) => p(t.objectStore('kv').put({ k: '_deviceId', v: d.dev })));
  }
  META = d;
  return META;
}
export async function deviceId() { return (await meta()).dev; }

// 更新时间：用手机的时钟，但永远不早于已经见过的任何一条记录的时间，
// 这样即使这部手机的时钟慢了，改过的记录也一定比自己看到的旧版本新
function stamp(m) {
  let now = new Date().toISOString();
  if (m.maxU && now <= m.maxU) now = new Date(new Date(m.maxU).getTime() + 1).toISOString();
  m.maxU = now;
  return now;
}
async function saveMaxU() {
  const m = await meta();
  await run(['kv'], 'readwrite', (t) => p(t.objectStore('kv').put({ k: '_maxU', v: m.maxU })));
}

// (更新时间, 设备号) 比大小：> 0 表示 a 更新
export const cmpVer = (a, b) => {
  const ua = a?.updatedAt ?? a?.u ?? '';
  const ub = b?.updatedAt ?? b?.u ?? '';
  if (ua !== ub) return ua > ub ? 1 : -1;
  const da = a?.dev || '';
  const dbv = b?.dev || '';
  return da === dbv ? 0 : da > dbv ? 1 : -1;
};

const live = (r) => (r && !r.deleted ? r : null);

// ---------- 设置项 ----------
export async function getKV(k, def = null) {
  const row = await run(['kv'], 'readonly', (t) => p(t.objectStore('kv').get(k)));
  return row && row.v != null ? row.v : def; // 重置时会把值清成 null，这时也用默认值
}

export async function setKV(k, v) {
  if (isLocalKey(k)) return run(['kv'], 'readwrite', (t) => p(t.objectStore('kv').put({ k, v })));
  const m = await meta();
  const u = stamp(m);
  await run(['kv', 'outbox'], 'readwrite', async (t) => {
    await p(t.objectStore('kv').put({ k, v, u, dev: m.dev }));
    await p(t.objectStore('outbox').put({ key: `k:${k}`, kind: 'k', id: k }));
  });
  hooks.onWrite?.();
  return undefined;
}

// ---------- 记录 ----------
export async function listType(type) {
  const rows = await run(['items'], 'readonly', (t) => p(t.objectStore('items').index('type').getAll(type)));
  return rows.filter((r) => !r.deleted);
}

export async function allItems() {
  const rows = await run(['items'], 'readonly', (t) => p(t.objectStore('items').getAll()));
  return rows.filter((r) => !r.deleted);
}

export async function getItem(id) {
  return live(await run(['items'], 'readonly', (t) => p(t.objectStore('items').get(id)))) || undefined;
}

// 修改记录里不存图片内容（太大），只记有这张图
const slim = (x) => (x && x.type === 'image' ? { ...x, data: undefined } : x || null);

// 一次保存多条、删除多条（要么全部成功，要么全部不改），每条都写修改记录
export async function saveMany(puts = [], dels = [], who) {
  const m = await meta();
  const now = stamp(m);
  const out = await run(['items', 'log', 'outbox'], 'readwrite', async (t) => {
    const store = t.objectStore('items');
    const logs = t.objectStore('log');
    const box = t.objectStore('outbox');
    const res = [];
    for (const item of puts) {
      const before = item.id ? await p(store.get(item.id)) : null;
      const next = { ...item };
      delete next.deleted;
      delete next.stripped;
      if (!next.id) next.id = uid(next.type);
      next.createdAt = before?.createdAt || item.createdAt || now;
      next.createdBy = before?.createdBy || item.createdBy || who;
      next.updatedAt = now;
      next.updatedBy = who;
      next.dev = m.dev;
      next.bu = before?.bu; // 这条记录上次和云端一致时的版本（判断是不是两边同时改用）
      next.bdev = before?.bdev;
      await p(store.put(next));
      await p(logs.add({ at: now, who, action: live(before) ? 'edit' : 'add', type: next.type, id: next.id, before: slim(live(before)), after: slim(next) }));
      await p(box.put({ key: `i:${next.id}`, kind: 'i', id: next.id }));
      res.push(next);
    }
    for (const id of dels) {
      const before = live(await p(store.get(id)));
      if (!before) continue;
      await p(store.put({ ...before, deleted: true, updatedAt: now, updatedBy: who, dev: m.dev }));
      await p(logs.add({ at: now, who, action: 'delete', type: before.type, id, before: slim(before), after: null }));
      await p(box.put({ key: `i:${id}`, kind: 'i', id }));
    }
    return res;
  });
  hooks.onWrite?.();
  return out;
}

// 保存一条记录，同时写修改记录
export async function saveItem(item, who) {
  const [saved] = await saveMany([item], [], who);
  return saved;
}

// 删除一条记录（打“已删除”标记）
export function deleteItem(id, who) {
  return saveMany([], [id], who);
}

// 把已删除的记录原样恢复（重置后撤销用）。返回恢复了几条
export async function restoreDeleted(ids, who) {
  const rows = await run(['items'], 'readonly', async (t) => {
    const out = [];
    for (const id of ids) {
      const r = await p(t.objectStore('items').get(id));
      if (r && r.deleted && !r.stripped) out.push(r);
    }
    return out;
  });
  if (!rows.length) return 0;
  await saveMany(rows.map((r) => { const { deleted, ...rest } = r; return rest; }), [], who);
  return rows.length;
}

// 某几条记录的修改历史（谁、何时、改了什么）
export async function logsFor(ids, extra = () => false) {
  const all = await run(['log'], 'readonly', (t) => p(t.objectStore('log').getAll()));
  return all.filter((l) => ids.includes(l.id) || extra(l));
}

// 检查有没有其他记录引用了这个 id（被用过的不能删，只能停用）
export async function isReferenced(id) {
  const all = await allItems();
  const hit = (v) => {
    if (v === id) return true;
    if (Array.isArray(v)) return v.some(hit);
    if (v && typeof v === 'object') return Object.values(v).some(hit);
    return false;
  };
  return all.some((it) => it.id !== id && Object.entries(it).some(([k, v]) => k !== 'id' && hit(v)));
}

// ---------- 备份 ----------
// 备份只含现有的记录（不含已删除的）和能同步的设置；登录信息、设备号这些只属于这部手机，不进备份
export async function exportAll() {
  return run(['kv', 'items', 'log'], 'readonly', async (t) => ({
    app: APP_ID,
    schema: SCHEMA,
    exportedAt: new Date().toISOString(),
    kv: (await p(t.objectStore('kv').getAll())).filter((r) => !isLocalKey(r.k)).map((r) => ({ k: r.k, v: r.v })),
    items: (await p(t.objectStore('items').getAll())).filter((r) => !r.deleted),
    log: await p(t.objectStore('log').getAll()),
  }));
}

export function validateBackup(data) {
  if (!data || data.app !== APP_ID) throw new Error('这不是本 App 的备份文件');
  if (typeof data.schema !== 'number' || data.schema > SCHEMA) throw new Error('备份文件来自更新的版本，请先更新 App');
  if (!Array.isArray(data.kv) || !Array.isArray(data.items) || !Array.isArray(data.log)) throw new Error('备份文件不完整');
}

// 导入：本机现有记录换成备份里的（一次完成，失败则什么都不改）。
// 备份里没有的现有记录会被标记为已删除、备份里的记录算“刚刚修改”，所以同步后云端和其他设备也都变成备份的样子
export async function importAll(data) {
  validateBackup(data);
  const m = await meta();
  const now = stamp(m);
  await run(['kv', 'items', 'log', 'outbox'], 'readwrite', async (t) => {
    const items = t.objectStore('items');
    const kv = t.objectStore('kv');
    const box = t.objectStore('outbox');
    const incoming = data.items.filter((x) => x && x.id && !x.deleted);
    const inIds = new Set(incoming.map((x) => x.id));
    for (const row of await p(items.getAll())) {
      if (row.deleted || inIds.has(row.id)) continue;
      await p(items.put({ ...row, deleted: true, updatedAt: now, dev: m.dev }));
      await p(box.put({ key: `i:${row.id}`, kind: 'i', id: row.id }));
    }
    for (const x of incoming) {
      const { stripped, ...rest } = x;
      await p(items.put({ ...rest, updatedAt: now, dev: m.dev }));
      await p(box.put({ key: `i:${x.id}`, kind: 'i', id: x.id }));
    }
    const inKv = new Map(data.kv.filter((r) => r && r.k && !isLocalKey(r.k)).map((r) => [r.k, r.v]));
    for (const r of await p(kv.getAll())) {
      if (isLocalKey(r.k) || inKv.has(r.k)) continue;
      await p(kv.put({ k: r.k, v: null, u: now, dev: m.dev }));
      await p(box.put({ key: `k:${r.k}`, kind: 'k', id: r.k }));
    }
    for (const [k, v] of inKv) {
      await p(kv.put({ k, v, u: now, dev: m.dev }));
      await p(box.put({ key: `k:${k}`, kind: 'k', id: k }));
    }
    await p(t.objectStore('log').clear());
    for (const row of data.log) await p(t.objectStore('log').put(row));
  });
  hooks.onWrite?.();
}

export async function counts() {
  return run(['items', 'log'], 'readonly', async (t) => ({
    items: (await p(t.objectStore('items').getAll())).filter((r) => !r.deleted).length,
    log: await p(t.objectStore('log').count()),
  }));
}

// ---------- 云同步用 ----------
export async function getOutbox() {
  return run(['outbox'], 'readonly', (t) => p(t.objectStore('outbox').getAll()));
}

// 取出要上传的记录 / 设置项的当前内容
export async function readForPush(entries) {
  return run(['items', 'kv'], 'readonly', async (t) => {
    const out = [];
    for (const e of entries) {
      if (e.kind === 'i') {
        const r = await p(t.objectStore('items').get(e.id));
        if (r) out.push({ key: e.key, kind: 'i', id: e.id, rec: r, u: r.updatedAt || '', dev: r.dev || '' });
      } else {
        const r = await p(t.objectStore('kv').get(e.id));
        if (r) out.push({ key: e.key, kind: 'k', id: e.id, rec: r, u: r.u || '', dev: r.dev || '' });
      }
    }
    return out;
  });
}

// 上传成功后清掉待上传标记（上传的过程中又改过的不清，下次再传）
export async function ackPushed(list) {
  await run(['items', 'kv', 'outbox'], 'readwrite', async (t) => {
    for (const e of list) {
      const store = t.objectStore(e.kind === 'i' ? 'items' : 'kv');
      const cur = await p(store.get(e.id));
      const curU = cur ? (e.kind === 'i' ? cur.updatedAt : cur.u) || '' : '';
      if (!cur || curU === e.u) {
        await p(t.objectStore('outbox').delete(e.key));
        if (cur && e.kind === 'i') await p(store.put({ ...cur, bu: e.u, bdev: e.dev }));
      }
    }
  });
}

// 把云端拉下来的记录合并进本机：谁的更新时间晚听谁的。
// 本机有没传上去的改动却被云端覆盖时，把被覆盖的那版记进“冲突记录”
export async function applyRemote(itemRecs, kvRecs) {
  const m = await meta();
  const conflicts = [];
  let n = 0;
  await run(['items', 'kv', 'outbox'], 'readwrite', async (t) => {
    const items = t.objectStore('items');
    const kv = t.objectStore('kv');
    const box = t.objectStore('outbox');
    const at = new Date().toISOString();
    const plain = (x) => JSON.stringify({ ...x, dev: 0, updatedAt: 0, updatedBy: 0, bu: 0, bdev: 0 });
    for (const rr of itemRecs) {
      const r = { ...rr, bu: rr.updatedAt, bdev: rr.dev }; // 拉下来的版本就是和云端一致的版本
      if (r.updatedAt && r.updatedAt > m.maxU) m.maxU = r.updatedAt;
      const local = await p(items.get(r.id));
      if (!local) { await p(items.put(r)); n++; continue; }
      const c = cmpVer(r, local);
      const dirty = await p(box.get(`i:${r.id}`));
      if (c > 0) {
        // 云端更新：本机有没传上去的改动 = 两边同时改了，本机这版被盖掉
        if (dirty && plain(local) !== plain(r)) {
          conflicts.push({ at, id: r.id, type: local.type, from: 'me', loser: local.deleted ? null : slim(local), winner: r.deleted ? null : slim(r) });
        }
        await p(items.put(r));
        if (dirty) await p(box.delete(`i:${r.id}`));
        n++;
      } else if (c < 0) {
        if (!dirty) {
          await p(box.put({ key: `i:${r.id}`, kind: 'i', id: r.id })); // 云端是旧的，补传
        } else if (plain(local) !== plain(r) && !(local.bu === r.updatedAt && local.bdev === r.dev)) {
          // 本机更新，但云端有一版不是我改之前看到的 = 两边同时改了，云端那版被我这版盖掉
          conflicts.push({ at, id: r.id, type: local.type, from: 'other', loser: r.deleted ? null : slim(r), winner: local.deleted ? null : slim(local) });
        }
      }
    }
    for (const r of kvRecs) {
      if (r.u && r.u > m.maxU) m.maxU = r.u;
      const local = await p(kv.get(r.k));
      if (!local) { await p(kv.put(r)); n++; continue; }
      const c = cmpVer({ u: r.u, dev: r.dev }, { u: local.u, dev: local.dev });
      const dirty = await p(box.get(`k:${r.k}`));
      if (c > 0) {
        await p(kv.put(r));
        if (dirty) await p(box.delete(`k:${r.k}`));
        n++;
      } else if (c < 0 && !dirty && !isLocalKey(r.k)) {
        await p(box.put({ key: `k:${r.k}`, kind: 'k', id: r.k }));
      }
    }
  });
  await saveMaxU();
  return { n, conflicts };
}

// 第一次登录、云端已经有数据时：本机的记录和可同步的设置全部丢掉，改用云端的
export async function resetLocalForSync() {
  await run(['items', 'kv', 'outbox'], 'readwrite', async (t) => {
    await p(t.objectStore('items').clear());
    await p(t.objectStore('outbox').clear());
    for (const r of await p(t.objectStore('kv').getAll())) if (!isLocalKey(r.k)) await p(t.objectStore('kv').delete(r.k));
  });
}

// 第一次登录、云端是空的时：把本机所有记录和设置都排进待上传
export async function enqueueAll() {
  const m = await meta();
  await run(['items', 'kv', 'outbox'], 'readwrite', async (t) => {
    for (const r of await p(t.objectStore('items').getAll())) await p(t.objectStore('outbox').put({ key: `i:${r.id}`, kind: 'i', id: r.id }));
    for (const r of await p(t.objectStore('kv').getAll())) {
      if (isLocalKey(r.k)) continue;
      if (!r.u) await p(t.objectStore('kv').put({ ...r, u: stamp(m), dev: m.dev }));
      await p(t.objectStore('outbox').put({ key: `k:${r.k}`, kind: 'k', id: r.k }));
    }
  });
}

// 本机现有的“用户记录”有多少条（默认的大类、渠道不算）
export async function userItemCount() {
  return (await allItems()).filter((x) => x.type !== 'category' && x.type !== 'channel').length;
}

// 删除超过 30 天的记录，只留一个很小的“已删除”标记（不再能撤销）
export async function compactTombstones(days = 30) {
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  return run(['items', 'outbox'], 'readwrite', async (t) => {
    let k = 0;
    for (const r of await p(t.objectStore('items').getAll())) {
      if (!r.deleted || r.stripped || (r.updatedAt || '') >= cutoff) continue;
      if (await p(t.objectStore('outbox').get(`i:${r.id}`))) continue;
      await p(t.objectStore('items').put({ id: r.id, type: r.type, deleted: true, stripped: true, updatedAt: r.updatedAt, updatedBy: r.updatedBy, dev: r.dev }));
      await p(t.objectStore('outbox').put({ key: `i:${r.id}`, kind: 'i', id: r.id }));
      k++;
    }
    return k;
  });
}

// 本机数据库（IndexedDB）封装
// kv：单个设置项；items：所有记录（按 type 区分）；log：修改记录（谁、何时、从什么改成什么）

const DB_NAME = 'mailatu-caigou';
const DB_VER = 1;
export const APP_ID = 'mailatu-caigou';
export const SCHEMA = 1;

let dbp = null;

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
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('保存失败'));
  });
}

export function uid(prefix) {
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${r}`;
}

export async function getKV(k, def = null) {
  const row = await run(['kv'], 'readonly', (t) => p(t.objectStore('kv').get(k)));
  return row ? row.v : def;
}

export function setKV(k, v) {
  return run(['kv'], 'readwrite', (t) => p(t.objectStore('kv').put({ k, v })));
}

export function listType(type) {
  return run(['items'], 'readonly', (t) => p(t.objectStore('items').index('type').getAll(type)));
}

export function allItems() {
  return run(['items'], 'readonly', (t) => p(t.objectStore('items').getAll()));
}

export function getItem(id) {
  return run(['items'], 'readonly', (t) => p(t.objectStore('items').get(id)));
}

// 修改记录里不存图片内容（太大），只记有这张图
const slim = (x) => (x && x.type === 'image' ? { ...x, data: undefined } : x || null);

// 一次保存多条、删除多条（要么全部成功，要么全部不改），每条都写修改记录
export function saveMany(puts = [], dels = [], who) {
  const now = new Date().toISOString();
  return run(['items', 'log'], 'readwrite', async (t) => {
    const store = t.objectStore('items');
    const logs = t.objectStore('log');
    const out = [];
    for (const item of puts) {
      const before = item.id ? await p(store.get(item.id)) : null;
      const next = { ...item };
      if (!next.id) next.id = uid(next.type);
      if (!before) { next.createdAt = item.createdAt || now; next.createdBy = item.createdBy || who; }
      else { next.createdAt = before.createdAt; next.createdBy = before.createdBy; }
      next.updatedAt = now;
      next.updatedBy = who;
      await p(store.put(next));
      await p(logs.add({ at: now, who, action: before ? 'edit' : 'add', type: next.type, id: next.id, before: slim(before), after: slim(next) }));
      out.push(next);
    }
    for (const id of dels) {
      const before = await p(store.get(id));
      if (!before) continue;
      await p(store.delete(id));
      await p(logs.add({ at: now, who, action: 'delete', type: before.type, id, before: slim(before), after: null }));
    }
    return out;
  });
}

// 保存一条记录，同时写修改记录
export async function saveItem(item, who) {
  const [saved] = await saveMany([item], [], who);
  return saved;
}

// 某几条记录的修改历史（谁、何时、改了什么）
export async function logsFor(ids, extra = () => false) {
  const all = await run(['log'], 'readonly', (t) => p(t.objectStore('log').getAll()));
  return all.filter((l) => ids.includes(l.id) || extra(l));
}

export function deleteItem(id, who) {
  const now = new Date().toISOString();
  return run(['items', 'log'], 'readwrite', async (t) => {
    const store = t.objectStore('items');
    const before = await p(store.get(id));
    if (!before) return;
    await p(store.delete(id));
    await p(t.objectStore('log').add({ at: now, who, action: 'delete', type: before.type, id, before, after: null }));
  });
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

export async function exportAll() {
  return run(['kv', 'items', 'log'], 'readonly', async (t) => ({
    app: APP_ID,
    schema: SCHEMA,
    exportedAt: new Date().toISOString(),
    kv: await p(t.objectStore('kv').getAll()),
    items: await p(t.objectStore('items').getAll()),
    log: await p(t.objectStore('log').getAll()),
  }));
}

export function validateBackup(data) {
  if (!data || data.app !== APP_ID) throw new Error('这不是本 App 的备份文件');
  if (typeof data.schema !== 'number' || data.schema > SCHEMA) throw new Error('备份文件来自更新的版本，请先更新 App');
  if (!Array.isArray(data.kv) || !Array.isArray(data.items) || !Array.isArray(data.log)) throw new Error('备份文件不完整');
}

// 导入：清空本机全部数据，换成备份里的数据（一次完成，失败则什么都不改）
export function importAll(data) {
  validateBackup(data);
  return run(['kv', 'items', 'log'], 'readwrite', async (t) => {
    for (const name of ['kv', 'items', 'log']) {
      const s = t.objectStore(name);
      await p(s.clear());
      for (const row of data[name]) await p(s.put(row));
    }
  });
}

export async function counts() {
  return run(['items', 'log'], 'readonly', async (t) => ({
    items: await p(t.objectStore('items').count()),
    log: await p(t.objectStore('log').count()),
  }));
}

// 格式化：keepTypes 里的资料保留，其余全部删掉；修改记录清空。kvKeep=null 表示 kv 全清
export function formatData(keepTypes, kvKeep) {
  return run(['kv', 'items', 'log'], 'readwrite', async (t) => {
    const items = t.objectStore('items');
    for (const it of await p(items.getAll())) if (!keepTypes.includes(it.type)) await p(items.delete(it.id));
    await p(t.objectStore('log').clear());
    const kv = t.objectStore('kv');
    for (const row of await p(kv.getAll())) if (!kvKeep || !kvKeep.includes(row.k)) await p(kv.delete(row.k));
  });
}

// 进货流程的数据计算（不画界面）
// order：一个国内快递包裹 {date 发出日期, supplierId, tracking, pointId, qty{大类id:件数}, status, signedAt, checkedAt, received{}, resendOf}
//   status：transit 快递在途 → check 已签收待核对 → done 已入库
// shortage：代收点少收 {orderId, supplierId, pointId, qty{}, status: open|resent|refunded, resolution, resolvedAt}
import * as db from './db.js';

export const STATUS = { transit: '快递在途', check: '待核对', done: '已入库' };

export async function loadFlow() {
  const items = await db.allItems();
  const by = (t) => items.filter((x) => x.type === t);
  return {
    items,
    orders: by('order'),
    shortages: by('shortage'),
    suppliers: by('supplier'),
    points: by('point'),
    categories: by('category'),
    channels: by('channel'),
    byId: Object.fromEntries(items.map((x) => [x.id, x])),
  };
}

export const sumQty = (q) => Object.values(q || {}).reduce((s, n) => s + (n || 0), 0);

export function addQty(target, q, sign = 1) {
  for (const [k, n] of Object.entries(q || {})) {
    const v = (target[k] || 0) + sign * (n || 0);
    if (v) target[k] = v; else delete target[k];
  }
  return target;
}

export const subQty = (a, b) => addQty({ ...(a || {}) }, b, -1);

// 各代收点库存 {pointId: {大类id: 件数}}（C 部分会减去发往巴西的）
export function pointStock(f) {
  const st = {};
  for (const o of f.orders) {
    if (o.status !== 'done') continue;
    addQty(st[o.pointId] ||= {}, o.received || o.qty);
  }
  return st;
}

export function stats(f) {
  const transit = f.orders.filter((o) => o.status === 'transit');
  const stock = pointStock(f);
  return {
    courier: { orders: transit.length, pcs: transit.reduce((s, o) => s + sumQty(o.qty), 0) },
    collect: {
      toCheck: f.orders.filter((o) => o.status === 'check').length,
      stockPcs: Object.values(stock).reduce((s, q) => s + sumQty(q), 0),
    },
    transit: { batches: 0, pcs: 0 },
    arrival: { toCheck: 0, stockPcs: 0 },
    shortages: f.shortages.filter((x) => x.status === 'open').length,
  };
}

const daysAgo = (dateStr) => {
  if (!dateStr) return 0;
  const d = new Date(dateStr.length <= 10 ? `${dateStr}T00:00:00` : dateStr);
  return Math.floor((Date.now() - d.getTime()) / 86400000);
};

// 流程相关提醒
export function flowReminders(f, days) {
  const name = (id) => f.byId[id]?.name || '?';
  const tips = [];
  for (const o of f.orders.filter((x) => x.status === 'transit').sort((a, b) => (a.date || '').localeCompare(b.date || ''))) {
    const n = daysAgo(o.date);
    if (!o.tracking && n >= days.noTracking) {
      tips.push({ text: `${name(o.supplierId)} 的快递发出 ${n} 天还没填单号`, href: `#/order/edit/${encodeURIComponent(o.id)}`, warn: true });
    } else if (n >= days.notReceived) {
      tips.push({ text: `${name(o.supplierId)} ${o.tracking || ''} 发出 ${n} 天，代收点还没签收`, href: `#/order/view/${encodeURIComponent(o.id)}`, warn: true });
    }
  }
  // 代收点存放太久（按最早入库还在库存里的那单算；C 部分接上发货后按先到先走扣减）
  const stock = pointStock(f);
  for (const [pid, q] of Object.entries(stock)) {
    if (!sumQty(q)) continue;
    const oldest = f.orders.filter((o) => o.status === 'done' && o.pointId === pid).map((o) => o.checkedAt).sort()[0];
    const n = daysAgo(oldest);
    if (n >= days.atPoint) tips.push({ text: `代收点 ${name(pid)} 有货放了 ${n} 天还没发出`, href: '#/collect', warn: true });
  }
  return tips;
}

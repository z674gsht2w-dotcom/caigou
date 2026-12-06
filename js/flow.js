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
    shipments: by('shipment'),
    openStocks: by('openStock'),
    suppliers: by('supplier'),
    points: by('point'),
    categories: by('category'),
    channels: by('channel'),
    sales: by('sale'),
    stockAdjs: by('stockAdj'),
    todos: by('todo'),
    byId: Object.fromEntries(items.map((x) => [x.id, x])),
  };
}

// 一批货的称呼：人带就是带货人的名字，其他是渠道名
export const shipName = (sh, f) => (sh.carrierId && f.byId[sh.carrierId]?.name) || sh.carrier || f.byId[sh.channelId]?.name || '（已删除）';

export const SHIP_STATUS = { transit: '运往巴西', check: '到了待核对', done: '已到货' };

export const sumQty = (q) => Object.values(q || {}).reduce((s, n) => s + (n || 0), 0);

export function addQty(target, q, sign = 1) {
  for (const [k, n] of Object.entries(q || {})) {
    const v = (target[k] || 0) + sign * (n || 0);
    if (v) target[k] = v; else delete target[k];
  }
  return target;
}

export const subQty = (a, b) => addQty({ ...(a || {}) }, b, -1);

// ---------- 代收点库存：按“先到先走”扣减 ----------
// 入库的每一单（和期初库存）是一“批”；发往巴西时从最早入库的批开始扣。
// 返回 { lots: {pointId: [{src, at, qty(剩余)}]}, alloc: {shipmentId: [{src, cat, n}]}, over: {pointId: {cat: 多发的件数}} }
export function pointLots(f) {
  const lots = {};
  for (const o of f.orders) {
    if (o.status !== 'done') continue;
    (lots[o.pointId] ||= []).push({ src: o.id, at: o.checkedAt || o.date || '', qty: { ...(o.received || o.qty) } });
  }
  for (const s of f.openStocks) {
    if (s.stage !== 'point') continue;
    (lots[s.pointId] ||= []).push({ src: s.id, at: s.date || '', qty: { ...s.qty } });
  }
  for (const arr of Object.values(lots)) arr.sort((a, b) => a.at.localeCompare(b.at));
  const alloc = {};
  const over = {};
  // stockAdj：代收点库存清除（左滑删除代收点时记），和发货一样按先到先走扣
  const ships = [...f.shipments.filter((s) => !s.opening), ...(f.stockAdjs || [])]
    .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || '').localeCompare(b.createdAt || ''));
  for (const sh of ships) {
    const need = { ...sh.qty };
    alloc[sh.id] = [];
    for (const lot of lots[sh.pointId] || []) {
      for (const cat of Object.keys(need)) {
        const take = Math.min(lot.qty[cat] || 0, need[cat]);
        if (take > 0) {
          lot.qty[cat] -= take;
          need[cat] -= take;
          alloc[sh.id].push({ src: lot.src, cat, n: take });
        }
      }
    }
    for (const [cat, n] of Object.entries(need)) if (n > 0) addQty(over[sh.pointId] ||= {}, { [cat]: n });
  }
  return { lots, alloc, over };
}

// 各代收点库存 {pointId: {大类id: 件数}}
export function pointStock(f, excludeShipmentId = null) {
  const g = excludeShipmentId ? { ...f, shipments: f.shipments.filter((s) => s.id !== excludeShipmentId) } : f;
  const { lots, over } = pointLots(g);
  const st = {};
  for (const [pid, arr] of Object.entries(lots)) for (const lot of arr) addQty(st[pid] ||= {}, lot.qty);
  for (const [pid, q] of Object.entries(over)) addQty(st[pid] ||= {}, q, -1);
  return st;
}

// sale：中国店铺销售订单 {date, kind: wholesale 批发 | retail 零售, lines: [{cat, qty, price}], total, payMethod: cash 现金 | other 其他, note}
export const saleQty = (sale) => { const q = {}; for (const l of sale.lines || []) addQty(q, { [l.cat]: l.qty || 0 }); return q; };

// 巴西库存 = 中国店铺库存（到货即入库，卖出就减）{大类id: 件数}；库存不够也照记，可能出现负数
export function brazilStock(f, excludeSaleId = null) {
  const st = {};
  for (const sh of f.shipments) if (sh.status === 'done') addQty(st, sh.received);
  for (const s of f.openStocks) if (s.stage === 'brazil') addQty(st, s.qty);
  for (const x of f.sales || []) if (x.id !== excludeSaleId) addQty(st, saleQty(x), -1);
  return st;
}

// ---------- 运费 ----------
// 返回 {amount, currency, pending(待定), estimate(还没到货的预计), chargedKg}
export function shipmentFreight(sh, f) {
  const currency = sh.currency || 'BRL';
  // 直接输入运费：按到达付的（人带）到货后按 实际到货 ÷ 发出 的比例结算
  if (sh.freightMode === 'total') {
    if (sh.freightTotal == null) return { amount: null, currency, pending: true };
    if (sh.billing !== 'arrived') return { amount: round2(sh.freightTotal), currency, pending: false };
    if (sh.status !== 'done') return { amount: round2(sh.freightTotal), currency, pending: false, estimate: true };
    return { amount: round2(sh.freightTotal * arrivedWeightRatio(sh, f)), currency, pending: false };
  }
  if (sh.kg == null || sh.pricePerKg == null) return { amount: null, currency, pending: true };
  if (sh.billing !== 'arrived') {
    return { amount: round2(sh.kg * sh.pricePerKg), currency, chargedKg: sh.kg, pending: false };
  }
  // 按到达重量付：到货后只算到达那部分的重量
  if (sh.status !== 'done') return { amount: round2(sh.kg * sh.pricePerKg), currency, chargedKg: sh.kg, pending: false, estimate: true };
  const kg = round2(sh.kg * arrivedWeightRatio(sh, f), 3);
  return { amount: round2(kg * sh.pricePerKg), currency, chargedKg: kg, pending: false };
}

// 到达部分占发出重量的比例（按各大类单件重量；没填重量就按件数）
export function arrivedWeightRatio(sh, f) {
  const w = (cat) => f.byId[cat]?.unitWeight;
  const cats = Object.keys(sh.qty || {});
  const useWeight = cats.every((c) => w(c) > 0);
  const total = cats.reduce((s, c) => s + (sh.qty[c] || 0) * (useWeight ? w(c) : 1), 0);
  if (!total) return 0;
  const got = cats.reduce((s, c) => s + (sh.received?.[c] || 0) * (useWeight ? w(c) : 1), 0);
  return got / total;
}

function round2(n, d = 2) { const m = 10 ** d; return Math.round(n * m) / m; }

export function stats(f) {
  const stock = pointStock(f);
  const shipT = f.shipments.filter((s) => s.status === 'transit');
  return {
    collect: {
      oldOpen: f.orders.filter((o) => o.status !== 'done').length,
      stockPcs: Object.values(stock).reduce((s, q) => s + sumQty(q), 0),
    },
    transit: { batches: shipT.length, pcs: shipT.reduce((s, x) => s + sumQty(x.qty), 0) },
    arrival: { toCheck: f.shipments.filter((s) => s.status === 'check').length, stockPcs: sumQty(brazilStock(f)) },
    todos: (f.todos || []).filter((x) => x.status !== 'done').length,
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
  // 代收点存放太久（按先到先走，最早一批还没发完的货）
  const { lots } = pointLots(f);
  for (const [pid, arr] of Object.entries(lots)) {
    const oldest = arr.find((lot) => sumQty(lot.qty) > 0);
    if (!oldest) continue;
    const n = daysAgo(oldest.at);
    if (n >= days.atPoint) tips.push({ text: `${name(pid)} 有货放了 ${n} 天还没发出`, href: `#/sendout/${encodeURIComponent(pid)}`, warn: true });
  }
  // 少货超过几天还没处理
  for (const sh of f.shortages.filter((x) => x.status === 'open')) {
    const n = daysAgo(sh.date || sh.createdAt);
    if (n >= days.shortageEvery) tips.push({ text: `${name(sh.supplierId)} 的少货 ${n} 天还没处理（补发或退款）`, href: '#/pending', warn: true });
  }
  // 发往巴西的批次
  for (const sh of f.shipments) {
    const label = `${shipName(sh, f)}（${sh.date}，${name(sh.pointId)}）`;
    if (sh.status === 'transit' && !sh.tracking && daysAgo(sh.date) >= days.noTracking) {
      tips.push({ text: `${label} 发出 ${daysAgo(sh.date)} 天还没填单号或航班号`, href: `#/ship/edit/${encodeURIComponent(sh.id)}`, warn: true });
    }
    if (sh.status === 'done' && shipmentFreight(sh, f).pending && daysAgo(sh.arrivedDate || sh.arrivedAt) >= days.unsettledEvery) {
      tips.push({ text: `${label} 已到货，运费还没填（成本待定）`, href: `#/ship/edit/${encodeURIComponent(sh.id)}`, warn: true });
    }
  }
  return tips;
}

// 钱和成本的计算（不画界面）
// 订单货款：order {pay: 'paid'|'unpaid', amount 货款(人民币，null=待定), paid 下单时已付, payMethod, unitCost{大类:每件人民币}}
// loan：向个人借入 {date, amount, note}（人民币账户 +，个人垫资 +）
// cnyOut：手动支出 {date, amount, note}（人民币账户 −，例如用人民币付的物流费）
// supplierTx：供应商账手记 {supplierId, kind: pay 付款 | deduct 扣款/优惠 | refund 退款到账户, amount, method, date, note}
import * as F from './flow.js';

export const PAY_METHOD = { wechat: '微信', alipay: '支付宝' };
export const TX_KIND = { pay: '还款', deduct: '扣款 / 优惠', refund: '退款到人民币账户' };

const r2 = (n) => Math.round(n * 100) / 100;
export const monthOf = (d) => (d || '').slice(0, 7);

// 每月汇率（1 巴币 = ? 人民币），不用手填：
// 用当月“货款充值开销”的 换回人民币 ÷ 巴币（多笔按金额加权）；当月没有充值就用之前最近一个月的，再没有就用之后最近的。
// 以前手填过的月汇率还在的，那个月没有充值记录时照用
export function rateMap(f) {
  const base = {};
  for (const x of f.items) if (x.type === 'rate' && x.rate > 0) base[x.month] = x.rate;
  const sum = {};
  for (const x of f.items) {
    if (x.type !== 'brlSpend' || x.purpose !== 'goods' || !(x.brl > 0) || !(x.cny > 0)) continue;
    const s = (sum[monthOf(x.date)] ||= { brl: 0, cny: 0 });
    s.brl += x.brl;
    s.cny += x.cny;
  }
  for (const [m, s] of Object.entries(sum)) base[m] = s.cny / s.brl;
  const months = Object.keys(base).sort();
  return new Proxy(base, {
    get(t, m) {
      if (typeof m !== 'string' || !months.length) return undefined;
      if (m in t) return t[m];
      let pick = months[0];
      for (const k of months) if (k <= m) pick = k;
      return t[pick];
    },
  });
}

// ---------- 货款 ----------
// 订单每件货款（人民币）{大类: 单价}；待定返回 null
export function orderUnitCost(o, f, depth = 0) {
  if (!o || depth > 5) return null;
  if (o.resendOf) {
    const s = f.byId[o.resendOf];
    return s ? orderUnitCost(f.byId[s.orderId], f, depth + 1) : null;
  }
  const cats = Object.keys(o.qty || {});
  if (o.unitCost && cats.every((c) => o.unitCost[c] != null)) return o.unitCost;
  if (o.amount == null) return null;
  // 按设置里的成本价（估算）比例拆；没填全时用旧版的参考进货价；都没有就按件数平分
  const cp = (c) => f.byId[c]?.costPrice;
  const rp = (c) => f.byId[c]?.refPrice;
  const w = cats.every((c) => cp(c) > 0) ? cp : cats.every((c) => rp(c) > 0) ? rp : () => 1;
  const tot = cats.reduce((s, c) => s + o.qty[c] * w(c), 0);
  if (!tot) return null;
  return Object.fromEntries(cats.map((c) => [c, (o.amount * w(c)) / tot]));
}

// 货款按哪个月的汇率换算：订单（补发按原订单）的发出日期
function goodsMonth(o, f) {
  if (o.resendOf) {
    const s = f.byId[o.resendOf];
    const orig = s && f.byId[s.orderId];
    if (orig) return monthOf(orig.date);
  }
  return monthOf(o.date);
}

// 代收点一批货（订单或期初库存）里某大类每件货款 {cny, month}；不知道返回 {why}
function lotUnit(srcId, cat, f) {
  const x = f.byId[srcId];
  if (!x) return { why: '来源记录被删除了' };
  if (x.type === 'openStock') {
    const u = x.unitCost?.[cat];
    return u == null ? { why: '期初代收点库存的货款没填' } : { cny: u, month: monthOf(x.date) };
  }
  const uc = orderUnitCost(x, f);
  if (!uc || uc[cat] == null) return { why: `${f.byId[x.supplierId]?.name || ''} 的货款待定` };
  return { cny: uc[cat], month: goodsMonth(x, f) };
}

// 每件的分摊重量（填了单件重量按重量，否则按件数）
function weightFn(qty, f) {
  const cats = Object.keys(qty || {});
  const useW = cats.every((c) => f.byId[c]?.unitWeight > 0);
  return (c) => (useW ? f.byId[c].unitWeight : 1);
}

// ---------- 一批货到巴西的成本（巴币） ----------
// 返回 {per: {大类: {n 到达, lost, goodsUnit, freightUnit, unit}}, why[], pending, arrivedCost, loss, freightBRL, goodsBRL}
export function shipmentCost(sh, f, ctx = {}) {
  const rates = ctx.rates || rateMap(f);
  const alloc = ctx.alloc || F.pointLots(f).alloc;
  const why = new Set();
  const cats = Object.keys(sh.qty || {});
  const conv = (cny, month) => {
    const r = rates[month];
    if (!(r > 0)) { why.add('还没有货款充值开销，算不出汇率'); return null; }
    return cny / r;
  };
  // 货款：每个大类换成巴币的合计；有一部分不知道就是 null
  const goods = Object.fromEntries(cats.map((c) => [c, 0]));
  const add = (c, v) => { goods[c] = goods[c] == null || v == null ? null : goods[c] + v; };
  if (sh.opening) {
    for (const c of cats) {
      const u = sh.goodsUnitCost?.[c];
      if (u == null) { why.add('期初在途的货款没填'); add(c, null); } else add(c, conv(u * sh.qty[c], monthOf(sh.date)));
    }
  } else {
    const got = {};
    for (const a of alloc[sh.id] || []) {
      const lu = lotUnit(a.src, a.cat, f);
      F.addQty(got, { [a.cat]: a.n });
      if (lu.why) { why.add(lu.why); add(a.cat, null); } else add(a.cat, conv(lu.cny * a.n, lu.month));
    }
    for (const c of cats) if ((got[c] || 0) < sh.qty[c]) { why.add('代收点库存对不上'); add(c, null); }
  }
  // 运费换成巴币
  const fr = F.shipmentFreight(sh, f);
  let freightBRL = null;
  if (fr.pending) why.add('运费没填');
  else freightBRL = fr.currency === 'CNY' ? conv(fr.amount, monthOf(sh.date)) : fr.amount;
  const w = weightFn(sh.qty, f);
  const recv = sh.status === 'done' ? sh.received || {} : sh.qty;
  const lost = sh.status === 'done' ? sh.lost || {} : {};
  const sentW = cats.reduce((s, c) => s + sh.qty[c] * w(c), 0);
  const recvW = cats.reduce((s, c) => s + (recv[c] || 0) * w(c), 0);
  const per = {};
  let arrivedCost = 0;
  let loss = 0;
  for (const c of cats) {
    const goodsUnit = goods[c] == null ? null : goods[c] / sh.qty[c];
    let freightUnit = null;
    if (freightBRL != null) {
      if (sh.billing === 'arrived') freightUnit = recvW ? (freightBRL * w(c)) / recvW : 0;
      else freightUnit = sentW ? (freightBRL * w(c)) / sentW : 0;
    }
    const unit = goodsUnit == null || freightUnit == null ? null : goodsUnit + freightUnit;
    const n = recv[c] || 0;
    const l = lost[c] || 0;
    per[c] = { n, lost: l, goodsUnit, freightUnit, unit };
    arrivedCost = arrivedCost == null || (n && unit == null) ? null : arrivedCost + n * (unit || 0);
    const lu = sh.billing === 'arrived' ? goodsUnit : unit;
    loss = loss == null || (l && lu == null) ? null : loss + l * (lu || 0);
  }
  const goodsBRL = cats.every((c) => goods[c] != null) ? cats.reduce((s, c) => s + goods[c], 0) : null;
  return {
    per, why: [...why], pending: why.size > 0,
    arrivedCost: arrivedCost == null ? null : r2(arrivedCost),
    loss: loss == null ? null : r2(loss),
    freightBRL: freightBRL == null ? null : r2(freightBRL),
    goodsBRL: goodsBRL == null ? null : r2(goodsBRL),
  };
}

// ---------- 巴西库存的平均到店成本 ----------
// 到货即入库：每类 = 所有到货（和期初巴西库存）的加权平均
// 返回 {大类: {qty, known 已知成本的件数, cost 已知部分总成本, avg}}, 以及 pendingShipments 有待定的批次
export function brazilCost(f) {
  const ctx = { rates: rateMap(f), alloc: F.pointLots(f).alloc };
  const out = {};
  const pendingShipments = [];
  const put = (c, n, unit) => {
    const x = (out[c] ||= { qty: 0, known: 0, cost: 0 });
    x.qty += n;
    if (unit != null) { x.known += n; x.cost += n * unit; }
  };
  for (const sh of f.shipments) {
    if (sh.status !== 'done') continue;
    const sc = shipmentCost(sh, f, ctx);
    if (sc.pending) pendingShipments.push({ sh, why: sc.why });
    for (const [c, p] of Object.entries(sc.per)) if (p.n) put(c, p.n, p.unit);
  }
  for (const s of f.openStocks) {
    if (s.stage !== 'brazil') continue;
    for (const [c, n] of Object.entries(s.qty || {})) put(c, n, s.unitCost?.[c] ?? null);
  }
  for (const x of Object.values(out)) x.avg = x.known ? r2(x.cost / x.known) : null;
  return { per: out, pendingShipments };
}

// ---------- 采购账户 ----------
// 人民币账户的每一笔进出 [{date, amount(+进 -出), text, href}]
// since：账户重置的时间，只算这之后新建的记录；acctHide：这条自动流水被左滑删掉了（订单本身保留）
export function cnyMoves(f, excludeId = null, since = null) {
  const name = (id) => f.byId[id]?.name || '（已删除）';
  const enc = encodeURIComponent;
  const mv = [];
  for (const x of f.items) {
    if (x.id === excludeId) continue;
    if (since && (x.createdAt || '') < since) continue;
    if (x.type === 'cnyIn') {
      mv.push({ at: x.createdAt || '', date: x.date, amount: (x.amount || 0) - (x.repay || 0), text: `注入采购资金${x.repay ? `（共 ¥${x.amount}，其中还垫资 ¥${x.repay}）` : ''}${x.note ? ` · ${x.note}` : ''}`, href: `#/acct/cny/edit/${enc(x.id)}`, bid: x.id });
    } else if (x.type === 'cnyOut') {
      mv.push({ at: x.createdAt || '', date: x.date, amount: -(x.amount || 0), text: `手动支出${x.note ? ` · ${x.note}` : ''}`, href: `#/acct/out/edit/${enc(x.id)}`, bid: x.id });
    } else if (x.type === 'loan') {
      mv.push({ at: x.createdAt || '', date: x.date, amount: x.amount || 0, text: `向个人借入${x.note ? ` · ${x.note}` : ''}`, href: `#/acct/loan/edit/${enc(x.id)}`, bid: x.id });
    } else if (x.type === 'order' && x.pay === 'paid' && x.paid > 0 && !x.acctHide) {
      mv.push({ at: x.createdAt || '', date: x.date, amount: -x.paid, text: `货款 · ${name(x.supplierId)}（${PAY_METHOD[x.payMethod] || ''}）`, href: `#/order/view/${enc(x.id)}`, swid: `acct:${x.id}`, auto: '订单' });
    } else if (x.type === 'supplierTx' && x.kind !== 'deduct') {
      const sign = x.kind === 'pay' ? -1 : 1;
      mv.push({ at: x.createdAt || '', date: x.date, amount: sign * (x.amount || 0), text: `${x.kind === 'pay' ? '还供应商货款' : '供应商退款'} · ${name(x.supplierId)}${x.method ? `（${PAY_METHOD[x.method]}）` : ''}`, href: `#/ledger/tx/${enc(x.id)}`, bid: x.id });
    } else if (x.type === 'shortage' && x.status === 'refunded' && x.resolution?.method === 'account' && !x.acctHide) {
      mv.push({ at: x.createdAt || '', date: (x.resolvedAt || '').slice(0, 10), amount: x.resolution.amount || 0, text: `少货退款 · ${name(x.supplierId)}`, href: `#/ledger/s/${enc(x.supplierId)}`, swid: `acct:${x.id}`, auto: '少货记录' });
    } else if (x.type === 'shipment' && !x.acctHide) {
      const fr = paidFreight(x, f);
      if (fr && fr.currency === 'CNY') mv.push({ at: x.createdAt || '', date: x.date, amount: -fr.amount, text: `人民币运费 · ${F.shipName(x, f)}`, href: `#/ship/view/${enc(x.id)}`, swid: `acct:${x.id}`, auto: '这批货' });
    }
  }
  return mv.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || '').localeCompare(a.at || ''));
}

// 已经要付的运费：按发出重量的填了就算；按到达重量的到货核对后才算
export function paidFreight(sh, f) {
  if (sh.billing === 'arrived' && sh.status !== 'done') return null;
  const fr = F.shipmentFreight(sh, f);
  return fr.pending || !fr.amount ? null : fr;
}

export function accountState(f, opening, excludeId = null, since = null) {
  // 重置以后从 0 算起，不再用期初余额
  let cny = since ? 0 : opening?.cny ?? 0;
  let debt = since ? 0 : opening?.debt ?? 0;
  for (const m of cnyMoves(f, excludeId, since)) cny += m.amount;
  for (const x of f.items) {
    if (x.id === excludeId) continue;
    if (since && (x.createdAt || '') < since) continue;
    if (x.type === 'cnyIn') debt -= x.repay || 0;
    if (x.type === 'loan') debt += x.amount || 0;
  }
  return { hasOpening: !!opening || !!since, cny: r2(cny), debt: r2(debt) };
}

// ---------- 供应商账 ----------
// delta：正数 = 我欠供应商的变多；负数 = 变少（或供应商欠我）
export function supplierLedger(f, sid) {
  const enc = encodeURIComponent;
  const lines = [];
  let pending = 0;
  for (const o of f.orders) {
    if (o.supplierId !== sid || o.resendOf) continue;
    const href = `#/order/view/${enc(o.id)}`;
    const pcs = F.sumQty(o.qty);
    if (o.amount == null) {
      pending++;
      lines.push({ at: o.createdAt || '', date: o.date, delta: 0, text: `货款待定 · ${pcs} 件${o.tracking ? ` · ${o.tracking}` : ''}`, href, pending: true });
    } else {
      lines.push({ at: o.createdAt || '', date: o.date, delta: o.amount, text: `货款 · ${pcs} 件${o.tracking ? ` · ${o.tracking}` : ''}`, href });
    }
    if (o.pay === 'paid' && o.paid > 0) lines.push({ at: o.createdAt || '', date: o.date, delta: -o.paid, text: `下单时付款（${PAY_METHOD[o.payMethod] || ''}）`, href });
  }
  for (const s of f.shortages) {
    if (s.supplierId !== sid || s.status !== 'refunded') continue;
    const r = s.resolution || {};
    const date = (s.resolvedAt || '').slice(0, 10);
    const href = `#/order/view/${enc(s.orderId)}`;
    if (r.method === 'account') lines.push({ at: s.createdAt || '', date, delta: 0, text: `少货退款 ¥${r.amount} 已退回人民币账户（不影响欠款）`, href });
    else lines.push({ at: s.createdAt || '', date, delta: -(r.amount || 0), text: r.method === 'unpaid' ? '少货退款：货款直接少付' : '少货退款：挂账抵下次货款', href });
  }
  for (const x of f.items) {
    if (x.type !== 'supplierTx' || x.supplierId !== sid) continue;
    const sign = x.kind === 'refund' ? 1 : -1;
    lines.push({ at: x.createdAt || '', date: x.date, delta: sign * (x.amount || 0), text: `${TX_KIND[x.kind]}${x.method && x.kind !== 'deduct' ? `（${PAY_METHOD[x.method]}）` : ''}${x.note ? ` · ${x.note}` : ''}`, href: `#/ledger/tx/${enc(x.id)}`, bid: x.id });
  }
  lines.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || '').localeCompare(a.at || ''));
  const balance = r2(lines.reduce((s, l) => s + l.delta, 0));
  return { lines, balance, pending };
}

// ---------- 路上丢的货：一律算我自己的损失（没有“对方赔偿”）----------
// 渠道名称里有“快递”两个字的，就是快递类渠道
export const isExpressChannel = (ch) => /快递/.test(ch?.name || '');

// 每一条丢件（一批货的一个大类）。货品估价 = 设置里的成本估价 × 件数（没设 = null）
// 快递类：损失 = 货品估价 + 这票分摊到丢件上的运费；人带（按到达付）：运费只按到达的部分结算，损失只算货品估价；
// 其他渠道（空运/海运等）：损失按货品估价，运费按原来的结算方式，不额外计入
export function lossRows(f) {
  const rates = rateMap(f);
  const rows = [];
  for (const sh of f.shipments) {
    if (sh.status !== 'done' || !F.sumQty(sh.lost)) continue;
    const express = isExpressChannel(f.byId[sh.channelId]);
    let frBRL = null;
    let frWhy = '';
    if (express) {
      const fr = F.shipmentFreight(sh, f);
      if (fr.pending) frWhy = '运费没填';
      else if (fr.currency === 'CNY') {
        const r = rates[monthOf(sh.date)];
        if (r > 0) frBRL = fr.amount / r; else frWhy = '还没有货款充值开销，算不出汇率';
      } else frBRL = fr.amount;
    }
    const w = weightFn(sh.qty, f);
    const sentW = Object.keys(sh.qty || {}).reduce((s, c) => s + sh.qty[c] * w(c), 0);
    for (const [cat, n] of Object.entries(sh.lost)) {
      if (!n) continue;
      const cp = f.byId[cat]?.costPrice;
      const goods = cp == null ? null : r2(cp * n);
      const freight = express ? (frBRL == null ? null : r2(sentW ? (frBRL * n * w(cat)) / sentW : 0)) : 0;
      rows.push({
        id: `${sh.id}:${cat}`, shipId: sh.id, cat, n, date: sh.arrivedDate || (sh.arrivedAt || '').slice(0, 10), at: sh.arrivedAt || '',
        pointId: sh.pointId, channelId: sh.channelId, express, goods, freight, frWhy,
        value: goods == null || freight == null ? null : r2(goods + freight),
      });
    }
  }
  return rows.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || '').localeCompare(a.at || ''));
}

// 丢件分析：总数、总估算损失、按渠道占比（丢件 ÷ 已到货批次的发出总数）、按代收点、按月
export function lossStats(f, rows) {
  const known = rows.filter((r) => r.value != null);
  const byChannel = {};
  for (const sh of f.shipments) {
    if (sh.status !== 'done') continue;
    const c = (byChannel[sh.channelId] ||= { sent: 0, lost: 0 });
    c.sent += F.sumQty(sh.qty);
    c.lost += F.sumQty(sh.lost);
  }
  const byPoint = {};
  const byMonth = {};
  for (const r of rows) {
    byPoint[r.pointId] = (byPoint[r.pointId] || 0) + r.n;
    const m = (byMonth[monthOf(r.date)] ||= { n: 0, value: 0 });
    m.n += r.n;
    if (r.value != null) m.value = r2(m.value + r.value);
  }
  return {
    total: rows.reduce((s, r) => s + r.n, 0), value: r2(known.reduce((s, r) => s + r.value, 0)), unknown: rows.length - known.length,
    byChannel, byPoint, byMonth,
  };
}

// 快递效率：快递类渠道已到货、填了实际物流天数的批次
export function expressStats(f) {
  return f.channels.filter(isExpressChannel).map((ch) => {
    const days = f.shipments.filter((s) => s.channelId === ch.id && s.status === 'done' && s.transitDays != null).map((s) => s.transitDays);
    return {
      ch, n: days.length,
      avg: days.length ? Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10 : null,
      min: days.length ? Math.min(...days) : null, max: days.length ? Math.max(...days) : null,
    };
  });
}

// ---------- 巴币：运费 ----------
export function brlFreights(f) {
  return f.shipments.map((sh) => ({ sh, fr: paidFreight(sh, f) }))
    .filter((x) => x.fr && x.fr.currency === 'BRL')
    .map(({ sh, fr }) => ({ date: sh.date, amount: fr.amount, sh }))
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

// ---------- 中国店铺：卖出时才算成本（加权平均） ----------
// 每个大类到巴西的每一批：{date 到货日期, n 件数, unit 每件巴币成本(null=还算不出)}
function arrivalLots(f, ctx) {
  const lots = {};
  for (const sh of f.shipments) {
    if (sh.status !== 'done') continue;
    const c = shipmentCost(sh, f, ctx);
    for (const [cat, p] of Object.entries(c.per)) if (p.n) (lots[cat] ||= []).push({ date: sh.arrivedDate || '', n: p.n, unit: p.unit });
  }
  for (const s of f.openStocks) {
    if (s.stage !== 'brazil') continue;
    for (const [cat, n] of Object.entries(s.qty || {})) (lots[cat] ||= []).push({ date: s.date || '', n, unit: s.unitCost?.[cat] ?? null });
  }
  return lots;
}

// 某天卖出某大类时每件的成本：到那天为止所有到货（已知成本部分）的加权平均；
// 一件都算不出时用设置里的成本价（估算），est = true；都没有返回 unit = null
export function unitCostAt(f, cat, date, lots) {
  let n = 0;
  let cost = 0;
  for (const l of lots[cat] || []) {
    if (date && l.date && l.date > date) continue;
    if (l.unit != null) { n += l.n; cost += l.n * l.unit; }
  }
  if (n) return { unit: cost / n, est: false };
  const e = f.byId[cat]?.costPrice;
  return e != null ? { unit: e, est: true } : { unit: null, est: true };
}

export function costContext(f) {
  const ctx = { rates: rateMap(f), alloc: F.pointLots(f).alloc };
  return { ...ctx, lots: arrivalLots(f, ctx) };
}

// 一张销售订单的卖出成本 {cost, est 用了估算, missing 有大类没有任何成本, per: {cat: {qty, unit, est}}}
export function saleCost(f, sale, cc = costContext(f)) {
  let cost = 0;
  let est = false;
  let missing = false;
  const per = {};
  for (const l of sale.lines || []) {
    const u = unitCostAt(f, l.cat, sale.date, cc.lots);
    per[l.cat] = { qty: (per[l.cat]?.qty || 0) + (l.qty || 0), unit: u.unit, est: u.est };
    if (u.unit == null) missing = true; else cost += (l.qty || 0) * u.unit;
    if (u.est) est = true;
  }
  return { cost: r2(cost), est, missing, per };
}

// 一段时间的中国货销售 {retail 零售额, wholesale 批发额, total, cash 现金收款, count, cost 卖出成本, est, missing}
export function chinaSales(f, inPeriod, cc = null) {
  const out = { retail: 0, wholesale: 0, total: 0, cash: 0, count: 0, cost: 0, est: false, missing: false };
  const list = (f.sales || []).filter((x) => inPeriod(x.date || ''));
  if (list.length) cc ||= costContext(f);
  for (const x of list) {
    const t = x.total || 0;
    out[x.kind === 'retail' ? 'retail' : 'wholesale'] += t;
    if (x.payMethod === 'cash') out.cash += t;
    out.count += 1;
    const c = saleCost(f, x, cc);
    out.cost += c.cost;
    if (c.est) out.est = true;
    if (c.missing) out.missing = true;
  }
  for (const k of ['retail', 'wholesale', 'cash', 'cost']) out[k] = r2(out[k]);
  out.total = r2(out.retail + out.wholesale);
  return out;
}

// ---------- 巴西店铺账（沿用旧记账器）----------
// shopRec：{kind: expense 支出 | income 收入 | cash 现金收入, cat, icon, amount, date(完整时间), oldId 旧记账器的编号}
// 巴西店铺的账和采购账户完全独立（巴币换汇只在采购账户里记）
export const SHOP_COST_CATS = ['店铺打货', '店铺开销'];
// 个人支出：不属于“店铺打货”和“店铺开销”的支出（家庭、宝宝、娱乐等）
export const isPersonal = (r) => r.kind === 'expense' && !SHOP_COST_CATS.includes(r.cat);
const localMonth = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

export function shopRows(f) {
  const rows = [];
  for (const x of f.items) {
    if (x.type === 'shopRec' && x.cat !== '巴币换汇开销') rows.push({ id: x.id, kind: x.kind, cat: x.cat, icon: x.icon || '', amount: x.amount || 0, at: x.date });
  }
  for (const r of rows) r.month = localMonth(r.at);
  return rows.sort((a, b) => new Date(b.at) - new Date(a.at) || String(b.id).localeCompare(String(a.id)));
}

export function shopTotals(rows) {
  const t = { expense: 0, income: 0, cash: 0 };
  for (const r of rows) t[r.kind] = (t[r.kind] || 0) + r.amount;
  return t;
}

// 巴西店铺月利润（只算巴西店铺自己的账，和中国店铺完全分开）
// 月利润 = 本地货营业额（收入 + 现金收入） − 店铺打货 − 店铺开销
// 家庭/宝宝/娱乐等个人开销照记（算进“当月总支出”），但不从利润里扣
export function monthReport(f, month) {
  const rows = shopRows(f).filter((r) => r.month === month);
  const sum = (arr) => r2(arr.reduce((s, r) => s + r.amount, 0));
  const localRevenue = sum(rows.filter((r) => r.kind !== 'expense'));
  const storeBuy = sum(rows.filter((r) => r.kind === 'expense' && r.cat === '店铺打货'));
  const storeOps = sum(rows.filter((r) => r.kind === 'expense' && r.cat === '店铺开销'));
  const otherExp = sum(rows.filter(isPersonal));
  return { month, localRevenue, storeBuy, storeOps, storeExp: r2(storeBuy + storeOps), otherExp, profit: r2(localRevenue - storeBuy - storeOps) };
}

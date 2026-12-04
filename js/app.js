import * as db from './db.js';
import * as F from './flow.js';
import * as M from './money.js';

const VERSION = '0.6.0';

// ---------- 小工具 ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const WHO = { me: '我', wife: '老婆' };
const CUR = { CNY: '人民币', BRL: '巴币' };

function parseNum(v) {
  if (v == null) return null;
  let s = String(v).trim().replace(/\s/g, '').replace(/，/g, ',').replace(/。/g, '.');
  if (s === '') return null;
  if (s.includes(',') && !s.includes('.')) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
const num2 = (n, d = 2) => Number(n).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtCNY = (n) => (n == null ? '—' : `${n < 0 ? '-' : ''}¥${num2(Math.abs(n))}`);
const fmtBRL = (n) => (n == null ? '—' : `${n < 0 ? '-' : ''}R$${num2(Math.abs(n))}`);
const fmtMoney = (n, cur) => (cur === 'BRL' ? fmtBRL(n) : fmtCNY(n));
const pad = (n) => String(n).padStart(2, '0');
const monthKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const fmtTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fmtMD = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}月${d.getDate()}日`; };
const daysSince = (iso) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) : null);

function toast(msg, ms = 1800) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), ms);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    document.execCommand('copy');
    ta.remove();
  }
  toast('已复制');
}

const isStandalone = () => window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;

// ---------- 设置类数据的定义 ----------
// 运费算法：sent = 按发出重量全付（快递那种）；arrived = 按到达重量付（人带那种）
const BILLING = { sent: '按发出重量全付', arrived: '按到达重量付' };
const billingOf = (ch) => ch?.billing || (ch?.name === '人带' ? 'arrived' : 'sent');

const ENT = {
  supplier: {
    noun: '供应商',
    listTitle: '供应商',
    fields: [
      { k: 'name', label: '名称', req: true },
      { k: 'payMode', label: '结算方式', type: 'select', opts: [['prepay', '先款后货'], ['postpay', '先货后款']], def: 'prepay' },
      { k: 'cycle', label: '结算周期', hint: '例如：每单结；约一个月结一次' },
      { k: 'payMethod', label: '常用付款方式', type: 'select', opts: [['wechat', '微信'], ['alipay', '支付宝']], def: 'wechat' },
      { k: 'note', label: '备注', type: 'textarea' },
    ],
    sub: (x) => [x.payMode === 'postpay' ? '先货后款' : '先款后货', x.payMethod === 'alipay' ? '支付宝' : '微信', x.cycle].filter(Boolean).join(' · '),
  },
  point: {
    noun: '代收点',
    listTitle: '代收点和我的代号',
    fields: [
      { k: 'name', label: '名称', req: true, hint: '例如：A' },
      { k: 'code', label: '我的代号', hint: '寄件时要写给代收点的代号' },
      { k: 'receiver', label: '收件人' },
      { k: 'phone', label: '电话', inputmode: 'tel' },
      { k: 'address', label: '地址', type: 'textarea' },
      { k: 'note', label: '备注', type: 'textarea' },
    ],
    sub: (x) => [x.code && `代号 ${x.code}`, x.address].filter(Boolean).join(' · '),
  },
  channel: {
    noun: '渠道',
    listTitle: '发货渠道',
    fields: [
      { k: 'name', label: '名称', req: true },
      { k: 'billing', label: '运费怎么算', type: 'select', opts: [['sent', '按发出重量全付（快递那种）'], ['arrived', '按到达重量付（人带那种）']], def: (x) => billingOf(x),
        hint: '全付：丢了也照付运费，丢件的运费算进损失。按到达付：只付到达那部分的运费，全丢不付。' },
      { k: 'currency', label: '运费币种（默认）', type: 'select', opts: [['CNY', '人民币'], ['BRL', '巴币']], def: 'BRL' },
      { k: 'pricePerKg', label: '每公斤金额（默认）', type: 'num', unit: '/公斤', hint: '含税。发货时自动填上，可以改' },
      { k: 'note', label: '备注', type: 'textarea' },
    ],
    sub: (x) => [BILLING[billingOf(x)], CUR[x.currency], x.pricePerKg != null ? `${fmtMoney(x.pricePerKg, x.currency)}/公斤` : '每公斤金额未填'].filter(Boolean).join(' · '),
  },
  category: {
    noun: '大类',
    listTitle: '参考价和单件重量',
    fields: [
      { k: 'name', label: '名称', req: true },
      { k: 'refPrice', label: '参考进货价', type: 'num', unit: '元/件', hint: '按整包填总成本时，用这个比例拆到各大类' },
      { k: 'unitWeight', label: '单件重量', type: 'num', unit: '克/件', hint: '每类称一次即可。混装运费、到达重量都按它分摊' },
      { k: 'salePrice', label: '巴西批发价', type: 'num', unit: 'R$/件', hint: '中国货页估算销售额用：上架件数 × 批发价' },
      { k: 'note', label: '备注', type: 'textarea' },
    ],
    sub: (x) => [x.refPrice != null ? `参考价 ¥${num2(x.refPrice)}` : '参考价未填', x.unitWeight != null ? `${num2(x.unitWeight, 0)} 克/件` : '重量未填', x.salePrice != null ? `批发价 R$${num2(x.salePrice)}` : '批发价未填', x.note].filter(Boolean).join(' · '),
  },
};

// 第一次打开时填入的默认大类和渠道（只有名称和算法，不含金额）
const SEED = {
  category: [
    { name: '花纹' }, { name: '卡包' }, { name: '铁壳' }, { name: '钢化膜' }, { name: '其他', note: '镜头膜、挂绳等' },
  ],
  channel: [
    { name: '快递小包', currency: 'CNY', billing: 'sent' }, { name: '空运', currency: 'BRL', billing: 'sent' },
    { name: '海运', currency: 'BRL', billing: 'sent', note: '少量' }, { name: '人带', currency: 'BRL', billing: 'arrived' },
  ],
};

const REMIND_DEF = { notReceived: 7, shortageEvery: 3, atPoint: 15, noTracking: 1, unsettledEvery: 3 };
const REMIND_FIELDS = [
  { k: 'notReceived', label: '快递发出超过几天代收点没收到', unit: '天' },
  { k: 'shortageEvery', label: '少货超过几天没处理', unit: '天' },
  { k: 'atPoint', label: '货在代收点超过几天没发出', unit: '天' },
  { k: 'noTracking', label: '发出超过几天没填单号或航班号', unit: '天' },
  { k: 'unsettledEvery', label: '货到了超过几天没填货款或运费', unit: '天' },
];

async function who() { return db.getKV('who', 'me'); }

async function seedIfNeeded() {
  if (await db.getKV('seeded')) return;
  const w = await who();
  for (const [type, rows] of Object.entries(SEED)) {
    for (const r of rows) await db.saveItem({ type, active: true, ...r }, w);
  }
  await db.setKV('seeded', true);
}

// 按创建时间排；默认项（同一时刻创建）按默认顺序排
const seedIdx = (x) => { const i = (SEED[x.type] || []).findIndex((s) => s.name === x.name); return i < 0 ? 999 : i; };
const byCreated = (a, b) => (a.createdAt || '').slice(0, 19).localeCompare((b.createdAt || '').slice(0, 19)) || seedIdx(a) - seedIdx(b) || (a.createdAt || '').localeCompare(b.createdAt || '');

// ---------- 表单 ----------
function fieldHTML(f, val, ctx = {}) {
  const dflt = typeof f.def === 'function' ? f.def(ctx) : f.def;
  const v = val ?? dflt ?? '';
  const name = `name="${f.k}" id="f_${f.k}"`;
  let input;
  if (f.type === 'select') {
    input = `<select ${name}>${f.opts.map(([a, b]) => `<option value="${a}" ${a === v ? 'selected' : ''}>${b}</option>`).join('')}</select>`;
  } else if (f.type === 'textarea') {
    input = `<textarea ${name} rows="3">${esc(v)}</textarea>`;
  } else if (f.type === 'num') {
    input = `<input ${name} inputmode="decimal" autocomplete="off" value="${esc(v)}">`;
  } else if (f.type === 'month') {
    input = `<input ${name} type="month" value="${esc(v)}">`;
  } else if (f.type === 'date') {
    input = `<input ${name} type="date" value="${esc(v)}">`;
  } else {
    input = `<input ${name} autocomplete="off" ${f.inputmode ? `inputmode="${f.inputmode}"` : ''} value="${esc(v)}">`;
  }
  return `<label class="field"><span>${esc(f.label)}${f.req ? ' <b class="req">*</b>' : ''}</span>
    <span class="inrow">${input}${f.unit ? `<span class="unit">${esc(f.unit)}</span>` : ''}</span>
    ${f.hint ? `<small class="hint">${esc(f.hint)}</small>` : ''}</label>`;
}

function readForm(form, fields) {
  const fd = new FormData(form);
  const out = {};
  for (const f of fields) {
    const raw = fd.get(f.k);
    if (f.type === 'num') {
      const n = parseNum(raw);
      if (Number.isNaN(n)) throw new Error(`「${f.label}」不是有效数字`);
      if (n != null && n < 0 && !f.allowNeg) throw new Error(`「${f.label}」不能是负数`);
      out[f.k] = n;
    } else {
      out[f.k] = String(raw ?? '').trim();
    }
    if (f.req && (out[f.k] == null || out[f.k] === '')) throw new Error(`请填写「${f.label}」`);
  }
  return out;
}

// ---------- 首页数字和提醒 ----------
async function stageStats() {
  return F.stats(await F.loadFlow());
}

async function reminders() {
  const [opening, rates, lastBackup, items, days, flow] = await Promise.all([
    db.getKV('opening'), db.listType('rate'), db.getKV('lastBackup'), db.allItems(),
    db.getKV('reminderDays', {}), F.loadFlow(),
  ]);
  const of = (t) => items.filter((x) => x.type === t && x.active !== false);
  const curM = monthKey();
  const rd = { ...REMIND_DEF, ...days };
  const tips = F.flowReminders(flow, rd);
  // 货已经到代收点，货款还待定
  const nm = (id) => flow.byId[id]?.name || '?';
  for (const o of flow.orders) {
    if (o.resendOf || o.amount != null || o.status !== 'done' || (daysSince(o.checkedAt) ?? 0) < rd.unsettledEvery) continue;
    tips.push({ text: `${nm(o.supplierId)} ${o.tracking || ''} 的货已入库，货款还待定`, href: `#/order/edit/${encodeURIComponent(o.id)}`, warn: true });
  }
  // 到货了，成本还待定（运费没填的上面已经提醒过）
  const ctx = { rates: M.rateMap(flow), alloc: F.pointLots(flow).alloc };
  const missRates = new Set();
  for (const sh of flow.shipments) {
    if (sh.status !== 'done') continue;
    const why = M.shipmentCost(sh, flow, ctx).why.filter((w) => w !== '运费没填');
    for (const w of why) {
      const m = w.match(/^(\d{4}-\d{2}) 的汇率没填$/);
      if (m) missRates.add(m[1]);
    }
    const other = why.filter((w) => !/汇率没填|货款待定$/.test(w));
    if (other.length) tips.push({ text: `${F.shipName(sh, flow)}（${sh.date}）到店成本待定：${other.join('；')}`, href: `#/ship/view/${encodeURIComponent(sh.id)}`, warn: true });
  }
  for (const m of [...missRates].sort()) tips.push({ text: `${m} 的汇率没填，那个月的货款或运费换不成巴币`, href: '#/settings/rates', warn: true });
  if (!isStandalone()) tips.push({ text: '用 Safari「分享 → 添加到主屏幕」，以后从主屏幕图标打开（数据更安全，断网也能用）' });
  if (!opening) tips.push({ text: '还没填期初余额', href: '#/settings/opening' });
  if (!rates.some((r) => r.month === curM)) tips.push({ text: `本月（${curM}）汇率还没填`, href: '#/settings/rates' });
  const pm = prevMonth(curM);
  if (of('revenue').some((x) => (x.date || '').startsWith(pm)) && !of('monthExp').some((x) => x.month === pm)) {
    tips.push({ text: `上月（${pm}）支出还没填，月报利润算不全`, href: `#/settings/exp/${pm}`, warn: true });
  }
  if (!of('supplier').length) tips.push({ text: '还没添加供应商', href: '#/settings/list/supplier' });
  if (!of('point').length) tips.push({ text: '还没添加代收点', href: '#/settings/list/point' });
  const catMissing = of('category').filter((c) => c.refPrice == null || c.unitWeight == null);
  if (catMissing.length) tips.push({ text: `${catMissing.length} 个大类还没填参考价或单件重量`, href: '#/settings/list/category' });
  const bd = daysSince(lastBackup);
  if (bd == null) tips.push({ text: '还没导出过备份', href: '#/settings', warn: true });
  else if (bd >= 7) tips.push({ text: `已经 ${bd} 天没导出备份`, href: '#/settings', warn: true });
  return tips;
}

// ---------- 采购账户（只记数字，不做真实转账）----------
// cnyIn：注入采购资金 {date, amount 注入总额, repay 其中用来还个人垫资的部分}
// brlSpend：巴币开销 {date, brl 换出去的巴币, rate 当时汇率}，只做记录，不换算
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const byDateDesc = (a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || '');

async function accountState(excludeId = null) {
  const [f, opening] = await Promise.all([F.loadFlow(), db.getKV('opening')]);
  return M.accountState(f, opening, excludeId);
}

async function brlState() {
  const [rows, f] = await Promise.all([db.listType('brlSpend'), F.loadFlow()]);
  rows.sort(byDateDesc);
  const m = monthKey();
  const month = rows.filter((x) => (x.date || '').startsWith(m));
  const freights = M.brlFreights(f);
  return {
    rows,
    monthTotal: month.reduce((s, x) => s + (x.brl || 0), 0),
    monthCount: month.length,
    total: rows.reduce((s, x) => s + (x.brl || 0), 0),
    lastRate: rows[0]?.rate ?? null,
    freights,
    monthFreight: freights.filter((x) => (x.date || '').startsWith(m)).reduce((s, x) => s + x.amount, 0),
    f,
  };
}

// ---------- 页面 ----------
const views = {};
const tabOf = { home: 'home', china: 'china', brazil: 'brazil', settings: 'settings' };

views.home = async () => {
  const [st, tips, acct, brl] = await Promise.all([stageStats(), reminders(), accountState(), brlState()]);
  const pendingCount = st.shortages + tips.length;
  const d = new Date();
  const stat = (href, t, n, s, cls = '') => `<a class="stat ${cls}" href="${href}"><span class="t">${t}</span><span><span class="n">${n}</span><span class="s">${s}</span></span></a>`;
  return {
    title: '进货物流',
    sub: `中国采购 · ${d.getMonth() + 1}月`,
    nav: true,
    fill: true,
    html: `
    <a class="btn orange hero" href="#/order/new">＋ 新建订单</a>
    <div class="grid2">
      ${stat('#/courier', '供应商快递', `${st.courier.orders} 单`, `${st.courier.pcs} 件，等签收`)}
      ${stat('#/collect', '代收点', `${st.collect.toCheck} 单待核对`, `已入库 ${st.collect.stockPcs} 件`)}
      ${stat('#/transit', '巴西在途', `${st.transit.batches} 批`, `${st.transit.pcs} 件在路上`)}
      ${stat('#/arrival', '巴西到货', `${st.arrival.toCheck} 批待核对`, `巴西库存 ${st.arrival.stockPcs} 件`)}
      ${stat('#/pending', '待处理', `${pendingCount} 件事`, `少货 ${st.shortages} · 提醒 ${tips.length}`, 'wide')}
    </div>
    <a class="card acct" href="#/acct/cny">
      <span class="label">采购账户 · 人民币余额 ›</span>
      <span class="acct-n">${acct.hasOpening ? fmtCNY(acct.cny) : '—'}</span>
      <div class="kv"><span>个人垫资（还欠）</span><span>${acct.hasOpening ? fmtCNY(acct.debt) : '—'}</span></div>
    </a>
    <a class="card acct" href="#/acct/brl">
      <span class="label">巴币开销 · 本月 ›</span>
      <span class="acct-n">${fmtBRL(brl.monthTotal)}</span>
      <div class="kv"><span>${brl.monthCount} 笔${brl.monthFreight ? ` · 运费 ${fmtBRL(brl.monthFreight)}` : ''}</span><span>${brl.lastRate ? `最近汇率 1 巴币 = ${num2(brl.lastRate, 4)} 元` : '还没有记录'}</span></div>
    </a>`,
  };
};

// 人民币账户：注入采购资金
views.acct = async (parts) => {
  if (parts[1] === 'brl') return parts[2] === 'edit' ? brlEditView(parts[3]) : brlView();
  if (parts[1] === 'loan') return loanEditView(parts[3]);
  if (parts[2] === 'edit') return cnyEditView(parts[3]);
  const [acct, f] = await Promise.all([accountState(), F.loadFlow()]);
  const moves = M.cnyMoves(f);
  const groups = {};
  for (const m of moves) (groups[M.monthOf(m.date)] ||= []).push(m);
  return {
    title: '人民币账户',
    sub: '采购资金（只记数字）',
    back: ['#/home', '进货物流'],
    html: `
    <div class="card">
      <span class="label">人民币余额</span>
      <span class="acct-n">${fmtCNY(acct.cny)}</span>
      <div class="kv"><span>个人垫资（还欠）</span><span>${fmtCNY(acct.debt)}</span></div>
      ${acct.hasOpening ? '' : '<small class="hint warn">还没填期初余额，上面从 0 算起。去 设置 → 期初库存和余额 填写</small>'}
    </div>
    <div class="btns">
      <a class="btn orange" href="#/acct/cny/edit/new">＋ 注入采购资金</a>
      <a class="btn" href="#/acct/loan/edit/new">＋ 向个人借入</a>
    </div>
    <small class="hint">货款（下单时付的、供应商账里付的）、人民币运费、供应商退款都会自动记进来。</small>
    ${Object.keys(groups).length ? Object.entries(groups).map(([m, rows]) => `
      <span class="label">${esc(m)} · 进 ${fmtCNY(rows.filter((x) => x.amount > 0).reduce((s, x) => s + x.amount, 0))} · 出 ${fmtCNY(-rows.filter((x) => x.amount < 0).reduce((s, x) => s + x.amount, 0))}</span>
      <div class="card rows">${rows.map((x) => `
        <a class="row" href="${x.href}"><span>${esc(x.text)}<br><small class="hint">${esc(x.date || '')}</small></span>
          <span class="right">${x.amount > 0 ? '+' : ''}${fmtCNY(x.amount)} ›</span></a>`).join('')}</div>`).join('')
      : '<div class="card empty">还没有进出记录</div>'}`,
  };
};

// 向个人借入：人民币账户增加，个人垫资增加
async function loanEditView(idRaw) {
  const id = !idRaw || idRaw === 'new' ? null : decodeURIComponent(idRaw);
  const cur = id ? await db.getItem(id) : null;
  if (id && !cur) throw new Error('这条记录不存在了');
  const fields = [
    { k: 'date', label: '日期', type: 'date', req: true },
    { k: 'amount', label: '借入金额', type: 'num', unit: '元', req: true, hint: '进人民币采购账户，同时个人垫资（欠个人资金）增加' },
    { k: 'note', label: '备注' },
  ];
  return {
    title: cur ? '修改借入记录' : '向个人借入',
    back: ['#/acct/cny', '人民币账户'],
    html: `
    <form id="f" class="card form">
      ${fieldHTML(fields[0], cur?.date ?? today())}
      ${fieldHTML(fields[1], cur?.amount)}
      ${fieldHTML(fields[2], cur?.note)}
      <button class="btn orange big" type="submit">保存</button>
    </form>
    ${cur ? `<button type="button" class="btn block danger" id="del">删除这条记录</button>
      <small class="hint">创建：${esc(WHO[cur.createdBy] || '')} ${fmtTime(cur.createdAt)}；最后修改：${esc(WHO[cur.updatedBy] || '')} ${fmtTime(cur.updatedAt)}</small>` : ''}`,
    bind() {
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const d = readForm(e.target, fields);
          if (!(d.amount > 0)) throw new Error('借入金额要大于 0');
          await db.saveItem({ ...(cur || { type: 'loan' }), ...d }, await who());
          toast('已保存，个人垫资已增加');
          location.hash = '#/acct/cny';
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这条借入记录？余额和个人垫资会跟着改回去。')) return;
        await db.deleteItem(cur.id, await who());
        location.hash = '#/acct/cny';
      });
    },
  };
}

async function cnyEditView(idRaw) {
  const id = idRaw === 'new' ? null : decodeURIComponent(idRaw);
  const cur = id ? await db.getItem(id) : null;
  if (id && !cur) throw new Error('这条记录不存在了');
  const acct = await accountState(id); // 不算这条本身
  const fields = [
    { k: 'date', label: '日期', type: 'date', req: true },
    { k: 'amount', label: '注入金额', type: 'num', unit: '元', req: true },
    { k: 'note', label: '备注' },
  ];
  const initRepay = cur ? (cur.repay > 0 ? 'yes' : 'no') : '';
  return {
    title: cur ? '修改注入记录' : '注入采购资金',
    back: ['#/acct/cny', '人民币账户'],
    html: `
    <form id="f" class="card form">
      ${fieldHTML(fields[0], cur?.date ?? today())}
      ${fieldHTML(fields[1], cur?.amount)}
      <div id="repayBox" class="form" ${acct.debt > 0 ? '' : 'hidden'}>
        <span class="field"><span>个人垫资还欠 <b>${fmtCNY(acct.debt)}</b>，这次要还吗？</span></span>
        <div class="chips">
          <button type="button" class="chip ${initRepay === 'no' ? 'on' : ''}" data-repay="no">不还款，全部注入</button>
          <button type="button" class="chip ${initRepay === 'yes' ? 'on' : ''}" data-repay="yes">直接扣除，还垫资</button>
        </div>
        <div class="hint" id="preview"></div>
      </div>
      ${fieldHTML(fields[2], cur?.note)}
      <button class="btn orange big" type="submit">保存</button>
    </form>
    ${cur ? `<button type="button" class="btn block danger" id="del">删除这条记录</button>
      <small class="hint">创建：${esc(WHO[cur.createdBy] || '')} ${fmtTime(cur.createdAt)}；最后修改：${esc(WHO[cur.updatedBy] || '')} ${fmtTime(cur.updatedAt)}</small>` : ''}`,
    bind() {
      let choice = initRepay;
      const calc = () => {
        const amt = parseNum($('#f_amount').value);
        if (!(acct.debt > 0)) return { repay: 0 };
        if (!(amt > 0) || !choice) { $('#preview').textContent = ''; return null; }
        const repay = choice === 'yes' ? Math.min(amt, acct.debt) : 0;
        $('#preview').textContent = `结果：采购资金 +${fmtCNY(amt - repay)}，个人垫资 ${fmtCNY(acct.debt)} → ${fmtCNY(acct.debt - repay)}`;
        return { repay };
      };
      $$('[data-repay]').forEach((b) => b.addEventListener('click', () => {
        choice = b.dataset.repay;
        $$('[data-repay]').forEach((x) => x.classList.toggle('on', x === b));
        calc();
      }));
      $('#f_amount').addEventListener('input', calc);
      calc();
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const d = readForm(e.target, fields);
          if (!(d.amount > 0)) throw new Error('注入金额要大于 0');
          if (acct.debt > 0 && !choice) throw new Error('个人垫资还有欠款，请先选：不还款，或直接扣除');
          const { repay } = calc();
          await db.saveItem({ ...(cur || { type: 'cnyIn' }), ...d, repay: Math.round(repay * 100) / 100 }, await who());
          toast('已保存');
          location.hash = '#/acct/cny';
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这条注入记录？余额和个人垫资会跟着改回去。')) return;
        await db.deleteItem(cur.id, await who());
        location.hash = '#/acct/cny';
      });
    },
  };
}

// 巴币开销：只记录换出去的巴币和当时汇率
async function brlView() {
  const b = await brlState();
  const groups = {};
  for (const x of b.rows) (groups[(x.date || '').slice(0, 7)] ||= []).push(x);
  return {
    title: '巴币开销',
    sub: '换成人民币的巴币（只做记录）',
    back: ['#/home', '进货物流'],
    html: `
    <div class="card">
      <span class="label">本月合计</span>
      <span class="acct-n">${fmtBRL(b.monthTotal)}</span>
      <div class="kv"><span>全部合计</span><span>${fmtBRL(b.total)}</span></div>
      <div class="kv"><span>本月巴币运费（另算）</span><span>${fmtBRL(b.monthFreight)}</span></div>
    </div>
    <a class="btn orange big" href="#/acct/brl/edit/new">＋ 记一笔巴币开销</a>
    ${Object.keys(groups).length ? Object.entries(groups).map(([m, rows]) => `
      <span class="label">${m} · 合计 ${fmtBRL(rows.reduce((s, x) => s + (x.brl || 0), 0))}</span>
      <div class="card rows">${rows.map((x) => `
        <a class="row" href="#/acct/brl/edit/${encodeURIComponent(x.id)}">
          <span>${esc(x.date)}${x.note ? ` · ${esc(x.note)}` : ''}<br><small class="hint">汇率 1 巴币 = ${x.rate != null ? num2(x.rate, 4) : '—'} 元</small></span>
          <span class="right">${fmtBRL(x.brl)} ›</span>
        </a>`).join('')}</div>`).join('') : '<div class="card empty">还没有记录</div>'}
    ${b.freights.length ? `<span class="label">巴币运费（发货时自动记）</span>
      <div class="card rows">${b.freights.slice(0, 30).map((x) => `
        <a class="row" href="#/ship/view/${encodeURIComponent(x.sh.id)}"><span>${esc(F.shipName(x.sh, b.f))} · ${esc(qtyText(b.f, x.sh.qty))}<br><small class="hint">${esc(x.date)}</small></span>
          <span class="right">${fmtBRL(x.amount)} ›</span></a>`).join('')}</div>` : ''}`,
  };
}

async function brlEditView(idRaw) {
  const id = idRaw === 'new' ? null : decodeURIComponent(idRaw);
  const cur = id ? await db.getItem(id) : null;
  if (id && !cur) throw new Error('这条记录不存在了');
  const b = await brlState();
  const fields = [
    { k: 'date', label: '日期', type: 'date', req: true },
    { k: 'brl', label: '巴币金额', type: 'num', unit: 'R$', req: true },
    { k: 'rate', label: '汇率：1 巴币 = ? 人民币', type: 'num', unit: '元', req: true, hint: '只做记录，App 不会去换算人民币' },
    { k: 'note', label: '备注' },
  ];
  return {
    title: cur ? '修改巴币开销' : '记一笔巴币开销',
    back: ['#/acct/brl', '巴币开销'],
    html: `
    <form id="f" class="card form">
      ${fieldHTML(fields[0], cur?.date ?? today())}
      ${fieldHTML(fields[1], cur?.brl)}
      ${fieldHTML(fields[2], cur?.rate ?? b.lastRate)}
      ${fieldHTML(fields[3], cur?.note)}
      <button class="btn orange big" type="submit">保存</button>
    </form>
    ${cur ? `<button type="button" class="btn block danger" id="del">删除这条记录</button>
      <small class="hint">创建：${esc(WHO[cur.createdBy] || '')} ${fmtTime(cur.createdAt)}；最后修改：${esc(WHO[cur.updatedBy] || '')} ${fmtTime(cur.updatedAt)}</small>` : ''}`,
    bind() {
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const d = readForm(e.target, fields);
          if (!(d.brl > 0)) throw new Error('巴币金额要大于 0');
          if (!(d.rate > 0)) throw new Error('汇率要大于 0');
          if ((d.rate < 0.3 || d.rate > 5) && !confirm(`1 巴币 = ${d.rate} 元，看起来不太对（是不是填反了？）。仍然保存？`)) return;
          await db.saveItem({ ...(cur || { type: 'brlSpend' }), ...d }, await who());
          toast('已保存');
          location.hash = '#/acct/brl';
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这条巴币开销记录？')) return;
        await db.deleteItem(cur.id, await who());
        location.hash = '#/acct/brl';
      });
    },
  };
}

const later = (part, what) => `<div class="card empty">${what}<br>在 ${part} 部分做。</div>`;

// ---------- 流程页面用的小部件 ----------
const nowISO = () => new Date().toISOString();
const sortedCats = (f) => f.categories.slice().sort(byCreated);
const nameOf = (f, id) => f.byId[id]?.name ?? '（已删除）';

function qtyText(f, q) {
  const parts = sortedCats(f).filter((c) => q?.[c.id]).map((c) => `${c.name} ${q[c.id]}`);
  return parts.length ? parts.join(' · ') : '0 件';
}

function chipGroup(name, opts, sel) {
  return `<div class="chips" data-group="${name}">${opts.map(([v, l]) =>
    `<button type="button" class="chip ${v === sel ? 'on' : ''}" data-v="${esc(v)}">${esc(l)}</button>`).join('')}
    <input type="hidden" name="${name}" value="${esc(sel ?? '')}"></div>`;
}

function bindChips(root = document) {
  $$('[data-group]', root).forEach((g) => g.addEventListener('click', (e) => {
    const b = e.target.closest('.chip');
    if (!b) return;
    $$('.chip', g).forEach((x) => x.classList.toggle('on', x === b));
    g.querySelector('input').value = b.dataset.v;
    g.dispatchEvent(new CustomEvent('chipchange', { detail: b.dataset.v }));
  }));
}

function setChip(name, value) {
  const g = $(`[data-group="${name}"]`);
  if (!g) return;
  $$('.chip', g).forEach((x) => x.classList.toggle('on', x.dataset.v === value));
  g.querySelector('input').value = value ?? '';
}

function qtyGrid(cats, vals = {}, prefix = 'q_', disabled = false) {
  return `<div class="grid3">${cats.map((c) => `<label class="field">${esc(c.name)}
    <input name="${prefix}${c.id}" inputmode="numeric" autocomplete="off" value="${vals?.[c.id] ?? ''}" ${disabled ? 'disabled' : ''}></label>`).join('')}</div>`;
}

function readQty(form, cats, prefix = 'q_') {
  const q = {};
  for (const c of cats) {
    const el = form.querySelector(`[name="${prefix}${c.id}"]`);
    if (!el) continue;
    const n = parseNum(el.value);
    if (n == null) continue;
    if (Number.isNaN(n) || !Number.isInteger(n) || n < 0) throw new Error(`「${c.name}」要填 0 或正整数`);
    if (n > 0) q[c.id] = n;
  }
  return q;
}

// 每类单价（可空），返回 {大类: 单价}
function readPriceGrid(form, cats, prefix) {
  const u = {};
  for (const c of cats) {
    const n = parseNum(form.querySelector(`[name="${prefix}${c.id}"]`)?.value);
    if (Number.isNaN(n) || (n != null && n < 0)) throw new Error(`「${c.name}」的单价不对`);
    if (n != null) u[c.id] = n;
  }
  return u;
}

const kuaidiUrl = (no) => `https://m.kuaidi100.com/result.jsp?nu=${encodeURIComponent(no)}`;
function bindTrackingButtons(root = document) {
  $$('[data-copyno]', root).forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copyno)));
  $$('[data-query]', root).forEach((b) => b.addEventListener('click', () => {
    copyText(b.dataset.query);
    window.open(kuaidiUrl(b.dataset.query), '_blank');
  }));
}

function trackingRow(no, editHref) {
  if (!no) return `<div class="kv"><span>还没填单号</span><a class="btn" href="${editHref}">补填单号</a></div>`;
  return `<div class="trow"><span class="tno">${esc(no)}</span><span class="tbtns">
    <button type="button" class="btn" data-copyno="${esc(no)}">复制</button>
    <button type="button" class="btn" data-query="${esc(no)}">查快递</button></span></div>`;
}

// ---------- 订单货款：已付款 / 未付款 ----------
function payBlock(cur, cats) {
  const pay = cur?.pay || '';
  const unit = cur?.unitCost;
  return `
      <span class="label">货款（人民币）</span>
      ${chipGroup('pay', [['paid', '已付款'], ['unpaid', '未付款']], pay)}
      <div class="card form" id="payBox" ${pay ? '' : 'hidden'}>
        <label class="field"><span id="amtLabel">${pay === 'paid' ? '付了多少' : '未付金额'}</span>
          <span class="inrow"><input name="amount" id="amount" inputmode="decimal" autocomplete="off" value="${cur?.amount ?? ''}" ${pay === 'unpaid' && cur?.amount == null ? 'disabled' : ''}><span class="unit">元</span></span></label>
        <div id="paidOpts" ${pay === 'paid' ? '' : 'hidden'}>
          <span class="label">付款方式</span>
          ${chipGroup('payMethod', Object.entries(M.PAY_METHOD), cur?.payMethod ?? '')}
        </div>
        <div id="unpaidOpts" ${pay === 'unpaid' ? '' : 'hidden'}>
          <div class="chips"><button type="button" class="chip ${pay === 'unpaid' && cur?.amount == null ? 'on' : ''}" id="tbd">金额待定</button></div>
          <small class="hint">供应商发货了但还没空结算，就选“金额待定”，以后在订单里或供应商账里补。</small>
        </div>
        <button type="button" class="btn" id="unitBtn">${unit ? '收起各类单价' : '按各类单价算'}</button>
        <div id="unitBox" ${unit ? '' : 'hidden'}>
          <span class="label">每件多少元（自动乘件数，算出总额）</span>
          ${qtyGrid(cats, unit, 'u_')}
        </div>
        <small class="hint">只填总额的话，按设置里各大类的参考进货价比例拆到每件。</small>
      </div>`;
}

function bindPay(f, cats) {
  const form = $('#f');
  const box = $('#payBox');
  const amount = $('#amount');
  let tbd = $('#tbd').classList.contains('on');
  const unitOn = () => !$('#unitBox').hidden;
  const sync = () => {
    const pay = form.pay.value;
    box.hidden = !pay;
    $('#amtLabel').textContent = pay === 'paid' ? '付了多少' : '未付金额';
    $('#paidOpts').hidden = pay !== 'paid';
    $('#unpaidOpts').hidden = pay !== 'unpaid';
    if (pay === 'paid') tbd = false;
    $('#tbd').classList.toggle('on', tbd);
    amount.disabled = tbd;
    if (tbd) amount.value = '';
  };
  const readUnit = () => {
    const u = {};
    for (const c of cats) {
      const n = parseNum(form.querySelector(`[name="u_${c.id}"]`)?.value);
      if (Number.isNaN(n) || (n != null && n < 0)) throw new Error(`「${c.name}」的单价不对`);
      if (n != null) u[c.id] = n;
    }
    return u;
  };
  const calcUnit = () => {
    if (!unitOn()) return;
    try {
      const qty = readQty(form, cats);
      const u = readUnit();
      const cs = Object.keys(qty);
      if (cs.length && cs.every((c) => u[c] != null)) {
        tbd = false; sync();
        amount.value = Math.round(cs.reduce((s, c) => s + qty[c] * u[c], 0) * 100) / 100;
      }
    } catch (_) { /* 填写中 */ }
  };
  $('[data-group="pay"]').addEventListener('chipchange', () => {
    const sup = f.byId[form.supplierId.value];
    if (form.pay.value === 'paid' && !form.payMethod.value) setChip('payMethod', sup?.payMethod || 'wechat');
    sync();
    if (!amount.disabled) amount.focus();
  });
  $('#tbd').addEventListener('click', () => { tbd = !tbd; sync(); if (!tbd) amount.focus(); });
  $('#unitBtn').addEventListener('click', () => {
    $('#unitBox').hidden = !$('#unitBox').hidden;
    $('#unitBtn').textContent = unitOn() ? '收起各类单价' : '按各类单价算';
    calcUnit();
  });
  form.addEventListener('input', (e) => { if (/^(u_|q_)/.test(e.target.name || '')) calcUnit(); });
  return {
    read(qty) {
      const pay = form.pay.value;
      if (!pay) throw new Error('请选货款：已付款 或 未付款');
      const n = tbd ? null : parseNum(amount.value);
      if (Number.isNaN(n) || (n != null && n < 0)) throw new Error('金额不对');
      let unitCost = null;
      if (unitOn()) {
        const u = readUnit();
        const cs = Object.keys(qty);
        if (cs.some((c) => u[c] == null)) throw new Error('按各类单价算的话，每个有件数的大类都要填单价（或者收起单价只填总额）');
        unitCost = Object.fromEntries(cs.map((c) => [c, u[c]]));
      }
      if (pay === 'paid') {
        if (!(n > 0)) throw new Error('请填付了多少钱');
        if (!form.payMethod.value) throw new Error('请选付款方式');
        return { pay, amount: n, paid: n, payMethod: form.payMethod.value, unitCost };
      }
      if (n == null && !tbd) throw new Error('请填未付金额，或者选“金额待定”');
      return { pay, amount: n, paid: 0, payMethod: null, unitCost };
    },
  };
}

// ---------- 新建 / 修改订单 ----------
views.order = async (parts) => {
  if (parts[1] === 'view') return orderView(parts[2]);
  return orderFormView(parts[1] === 'edit' ? parts[2] : null);
};

async function orderFormView(idRaw) {
  const f = await F.loadFlow();
  const id = idRaw ? decodeURIComponent(idRaw) : null;
  const cur = id ? f.byId[id] : null;
  if (id && !cur) throw new Error('这个订单不存在了');
  const keep = (x, used) => x.active !== false || x.id === used;
  const sups = f.suppliers.filter((x) => keep(x, cur?.supplierId)).sort(byCreated);
  const pts = f.points.filter((x) => keep(x, cur?.pointId)).sort(byCreated);
  const cats = sortedCats(f).filter((c) => c.active !== false || cur?.qty?.[c.id]);
  const back = cur ? [`#/order/view/${encodeURIComponent(cur.id)}`, '订单详情'] : ['#/home', '进货物流'];
  if (!sups.length || !pts.length) {
    return {
      title: '新建订单', sub: '供应商在设置里添加', back,
      html: `<div class="card empty">先在设置里添加${!sups.length ? '供应商' : ''}${!sups.length && !pts.length ? '和' : ''}${!pts.length ? '代收点' : ''}</div>
      <a class="btn orange big" href="#/settings/list/${!sups.length ? 'supplier' : 'point'}">去添加</a>`,
    };
  }
  const locked = cur?.status === 'done';
  return {
    title: cur ? '修改订单' : '新建订单',
    sub: '供应商在设置里添加',
    back,
    html: `
    <form id="f" class="form">
      <span class="label">供应商</span>
      ${chipGroup('supplierId', sups.map((s) => [s.id, s.name]), cur?.supplierId ?? (sups.length === 1 ? sups[0].id : ''))}
      <label class="field">快递单号<input name="tracking" autocomplete="off" value="${esc(cur?.tracking ?? '')}"></label>
      <span class="label">件数（没有的留空）</span>
      ${qtyGrid(cats, cur?.qty, 'q_', locked)}
      ${locked ? '<small class="hint warn">这单已入库。要改数量，先在订单详情里点“撤回核对”。</small>' : ''}
      <span class="label">代收点</span>
      ${chipGroup('pointId', pts.map((x) => [x.id, x.name]), cur?.pointId ?? (pts.length === 1 ? pts[0].id : ''))}
      <label class="field">发出日期<input type="date" name="date" value="${esc(cur?.date ?? today())}"></label>
      ${cur?.resendOf ? '<span class="hint">这是补发的快递，不重复算货款（按原订单的单价算成本）。</span>' : payBlock(cur, cats)}
      <span class="hint">还没有单号也可以先保存，之后补填。</span>
      <button class="btn orange big" type="submit">${cur ? '保存修改' : '完成订单'}</button>
    </form>`,
    bind() {
      bindChips();
      const payUI = cur?.resendOf ? null : bindPay(f, cats);
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const form = e.target;
          const supplierId = form.supplierId.value;
          const pointId = form.pointId.value;
          const tracking = form.tracking.value.trim();
          const date = form.date.value;
          if (!supplierId) throw new Error('请选供应商');
          if (!pointId) throw new Error('请选代收点');
          if (!date) throw new Error('请填发出日期');
          const qty = locked ? cur.qty : readQty(form, cats);
          if (!F.sumQty(qty)) throw new Error('至少填一个大类的件数');
          if (tracking) {
            const dup = f.orders.find((o) => o.id !== id && o.tracking === tracking);
            if (dup && !confirm(`单号 ${tracking} 已经记过（${nameOf(f, dup.supplierId)}，${dup.date}）。仍然保存？`)) return;
          }
          const data = { supplierId, pointId, tracking, date, qty, ...(payUI ? payUI.read(qty) : {}) };
          const saved = await db.saveItem(cur ? { ...cur, ...data } : { type: 'order', status: 'transit', ...data }, await who());
          toast(cur ? '已保存修改' : '已记录，进入快递在途');
          location.hash = cur ? `#/order/view/${encodeURIComponent(saved.id)}` : '#/courier';
        } catch (err) { alert(err.message); }
      });
    },
  };
}

// ---------- 快递在途 ----------
views.courier = async () => {
  const f = await F.loadFlow();
  const list = f.orders.filter((o) => o.status === 'transit').sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const card = (o) => `
    <div class="item">
      <a class="item-title" href="#/order/view/${encodeURIComponent(o.id)}">
        <span>${esc(nameOf(f, o.supplierId))}${o.resendOf ? ' <span class="tag orange">补发</span>' : ''}</span>
        <span class="tag">代收点 ${esc(nameOf(f, o.pointId))}</span></a>
      <div class="item-sub">${esc(qtyText(f, o.qty))} · ${esc(o.date)} 发出</div>
      ${trackingRow(o.tracking, `#/order/edit/${encodeURIComponent(o.id)}`)}
      <button type="button" class="btn orange block" data-sign="${esc(o.id)}">已签收</button>
    </div>`;
  return {
    title: '快递在途',
    sub: '点“已签收”，货进代收点',
    back: ['#/home', '进货物流'],
    html: list.length ? list.map(card).join('') : '<div class="card empty">没有在途的快递</div>',
    bind() {
      bindTrackingButtons();
      $$('[data-sign]').forEach((b) => b.addEventListener('click', async () => {
        const o = f.byId[b.dataset.sign];
        await db.saveItem({ ...o, status: 'check', signedAt: nowISO() }, await who());
        toast('已签收，去代收点核对数量');
        render();
      }));
    },
  };
};

// ---------- 代收点：核对 + 库存 ----------
views.collect = async () => {
  const f = await F.loadFlow();
  const list = f.orders.filter((o) => o.status === 'check').sort((a, b) => (a.signedAt || '').localeCompare(b.signedAt || ''));
  const stock = F.pointStock(f);
  const pts = f.points.filter((p) => p.active !== false || F.sumQty(stock[p.id])).sort(byCreated);
  const card = (o) => {
    const cats = sortedCats(f).filter((c) => o.qty[c.id]);
    return `
    <div class="item">
      <a class="item-title" href="#/order/view/${encodeURIComponent(o.id)}">
        <span>${esc(nameOf(f, o.supplierId))} ➡️ 代收点 ${esc(nameOf(f, o.pointId))}</span><span class="tag orange">待核对</span></a>
      <div class="item-sub">订单：${esc(qtyText(f, o.qty))}${o.tracking ? ` · ${esc(o.tracking)}` : ''}</div>
      <div class="btns">
        <button type="button" class="btn orange" data-ok="${esc(o.id)}">已确认数量</button>
        <button type="button" class="btn" data-misstoggle="${esc(o.id)}">缺少</button>
      </div>
      <form class="form" data-miss="${esc(o.id)}" hidden>
        <span class="label">缺少多少？</span>
        ${qtyGrid(cats, {}, 'm_')}
        <span class="hint">到了的件马上入库；缺的件进待处理，责任方：供应商</span>
        <button class="btn orange" type="submit">确认缺少，送去待处理</button>
      </form>
    </div>`;
  };
  return {
    title: '代收点',
    sub: '核对数量',
    back: ['#/home', '进货物流'],
    html: `
    ${list.length ? list.map(card).join('') : '<div class="card empty">没有待核对的快递</div>'}
    <span class="label">代收点库存</span>
    ${pts.length ? `<div class="card rows">${pts.map((p) => `
      <a class="row" href="#/sendout/${encodeURIComponent(p.id)}"><span class="muted">代收点 ${esc(p.name)} ›</span><span><b>${esc(qtyText(f, stock[p.id]))}</b></span></a>`).join('')}</div>
      <span class="hint">点代收点的名字，记一次发货</span>` : '<div class="card empty">还没有代收点</div>'}`,
    bind() {
      $$('[data-ok]').forEach((b) => b.addEventListener('click', async () => {
        const o = f.byId[b.dataset.ok];
        await db.saveItem({ ...o, status: 'done', checkedAt: nowISO(), received: { ...o.qty } }, await who());
        toast('已入库');
        render();
      }));
      $$('[data-misstoggle]').forEach((b) => b.addEventListener('click', () => {
        const form = $(`[data-miss="${CSS.escape(b.dataset.misstoggle)}"]`);
        form.hidden = !form.hidden;
        if (!form.hidden) form.querySelector('input')?.focus();
      }));
      $$('[data-miss]').forEach((form) => form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const o = f.byId[form.dataset.miss];
          const cats = sortedCats(f).filter((c) => o.qty[c.id]);
          const miss = readQty(form, cats, 'm_');
          if (!F.sumQty(miss)) throw new Error('请填缺少的件数');
          for (const c of cats) if ((miss[c.id] || 0) > o.qty[c.id]) throw new Error(`「${c.name}」缺少的不能比订单的 ${o.qty[c.id]} 件多`);
          const received = F.subQty(o.qty, miss);
          const sid = db.uid('shortage');
          await db.saveMany([
            { ...o, status: 'done', checkedAt: nowISO(), received, shortageId: sid },
            { id: sid, type: 'shortage', orderId: o.id, supplierId: o.supplierId, pointId: o.pointId, qty: miss, status: 'open', date: today() },
          ], [], await who());
          toast(F.sumQty(received) ? `${F.sumQty(received)} 件已入库，缺的进待处理` : '缺的进待处理');
          render();
        } catch (err) { alert(err.message); }
      }));
    },
  };
};

// ---------- 代收点发货（发往巴西）----------
views.sendout = async (parts) => {
  if (parts[1] === 'opening') return shipFormView({ opening: true });
  const pid = decodeURIComponent(parts[1] || '');
  if (parts[2] === 'new') return shipFormView({ pointId: pid });
  return sendoutView(pid);
};

// 代收点发货：只显示库存和“新建订单”，点了才填物流信息
async function sendoutView(pid) {
  const f = await F.loadFlow();
  const p = f.byId[pid];
  if (!p || p.type !== 'point') throw new Error('这个代收点不存在了');
  const stock = F.pointStock(f)[pid] || {};
  const n = F.sumQty(stock);
  return {
    title: '发往巴西',
    sub: `代收点 ${p.name}`,
    back: ['#/collect', '代收点'],
    html: `
    <div class="card">
      <span class="label">现有库存</span>
      <span class="acct-n">${n} 件</span>
      ${sortedCats(f).filter((c) => stock[c.id]).map((c) => `<div class="kv"><span>${esc(c.name)}</span><span>${stock[c.id]} 件</span></div>`).join('')}
    </div>
    ${n ? `<a class="btn orange big" href="#/sendout/${encodeURIComponent(pid)}/new">＋ 新建订单</a>` : '<div class="card empty">现在没有库存可以发</div>'}`,
  };
}

views.ship = async (parts) => {
  const id = decodeURIComponent(parts[2] || '');
  if (parts[1] === 'edit') return shipFormView({ shipId: id });
  return shipView(id);
};

const freightText = (fr) => {
  if (fr.pending) return '待定';
  return `${fr.estimate ? '预计 ' : ''}${fmtMoney(fr.amount, fr.currency)}`;
};

async function shipFormView({ pointId, shipId, opening }) {
  const f = await F.loadFlow();
  const cur = shipId ? f.byId[shipId] : null;
  if (shipId && !cur) throw new Error('这批货不存在了');
  const isOpening = cur ? !!cur.opening : !!opening;
  const pid = cur?.pointId ?? pointId;
  const p = pid ? f.byId[pid] : null;
  if (!isOpening && !p) throw new Error('这个代收点不存在了');
  const stock = isOpening ? null : (F.pointStock(f, cur?.id)[pid] || {});
  const chans = f.channels.filter((c) => c.active !== false || c.id === cur?.channelId).sort(byCreated);
  const cats = sortedCats(f).filter((c) => (isOpening ? c.active !== false : stock[c.id] > 0) || cur?.qty?.[c.id]);
  const locked = cur?.status === 'done';
  const pts = f.points.filter((x) => x.active !== false || x.id === pid).sort(byCreated);
  const back = cur ? [`#/ship/view/${encodeURIComponent(cur.id)}`, '这批货'] : isOpening ? ['#/settings/opening', '期初库存和余额'] : [`#/sendout/${encodeURIComponent(pid)}`, '发往巴西'];
  const stockCard = '';
  const stockText = isOpening ? '' : sortedCats(f).filter((c) => stock[c.id]).map((c) => `${c.name} ${stock[c.id]}`).join(' · ');
  if (!isOpening && !cur && !cats.length) {
    return { title: '发往巴西', sub: `从代收点 ${p.name} 发出`, back, html: `${stockCard}<div class="card empty">这个代收点现在没有库存可以发</div>` };
  }
  if (!chans.length) {
    return { title: '发往巴西', back, html: '<div class="card empty">先在设置里添加发货渠道</div><a class="btn orange big" href="#/settings/list/channel">去添加</a>' };
  }
  const ch0 = cur ? f.byId[cur.channelId] : null;
  return {
    title: cur ? '修改这批货' : isOpening ? '期初：巴西在途' : '新建订单',
    sub: isOpening ? '已经在路上的货' : `从代收点 ${p.name} 发往巴西`,
    back,
    html: `
    ${stockCard}
    <form id="f" class="form">
      ${isOpening ? `<span class="label">从哪个代收点发出</span>${chipGroup('pointId', pts.map((x) => [x.id, x.name]), pid ?? (pts.length === 1 ? pts[0].id : ''))}` : ''}
      <span class="label">发往巴西的渠道</span>
      ${chipGroup('channelId', chans.map((c) => [c.id, c.name]), cur?.channelId ?? '')}
      <small class="hint" id="billHint">${ch0 ? esc(billHint(cur.billing)) : ''}</small>
      <label class="field" id="carrierBox" ${cur?.billing === 'arrived' ? '' : 'hidden'}>带货人姓名<input name="carrier" autocomplete="off" value="${esc(cur?.carrier ?? '')}"></label>
      <span class="label">这次发走多少件（留空表示不发）${stockText ? `<br>库存${cur ? '（不算这批）' : ''}：${esc(stockText)}` : ''}</span>
      ${qtyGrid(cats, cur?.qty, 'q_', locked)}
      ${locked ? '<small class="hint warn">这批已到货，件数不能再改。要改先在详情里“撤回到货核对”。</small>' : ''}
      ${isOpening ? `<span class="label">每件货款（人民币，算成本用，可以以后补）</span>${qtyGrid(cats, cur?.goodsUnitCost, 'g_')}` : ''}
      <div class="grid2">
        <label class="field">发出日期<input type="date" name="date" value="${esc(cur?.date ?? today())}"></label>
        <label class="field">公斤数<input name="kg" inputmode="decimal" autocomplete="off" value="${cur?.kg ?? ''}"></label>
      </div>
      <div class="grid2">
        <label class="field">每公斤金额<input name="pricePerKg" inputmode="decimal" autocomplete="off" value="${cur?.pricePerKg ?? ''}"></label>
        <div class="field">币种${chipGroup('currency', [['BRL', '巴币 R$'], ['CNY', '人民币 ¥']], cur?.currency ?? 'BRL')}</div>
      </div>
      <div class="kv"><span id="frLabel">运费（公斤 × 每公斤金额）</span><span id="fr" style="font-size:18px">待定</span></div>
      <label class="field">单号 / 航班号<input name="tracking" autocomplete="off" value="${esc(cur?.tracking ?? '')}"></label>
      <span class="hint">公斤数和运费可以先空着以后补，补之前成本显示“待定”。</span>
      <button class="btn orange big" type="submit">${cur ? '保存修改' : isOpening ? '保存期初在途' : '确认发出，进入巴西在途'}</button>
    </form>`,
    bind() {
      bindChips();
      const form = $('#f');
      const calc = () => {
        const kg = parseNum(form.kg.value);
        const pr = parseNum(form.pricePerKg.value);
        const cur2 = form.currency.value;
        const ch = f.byId[form.channelId.value];
        const arrived = (cur && cur.channelId === form.channelId.value ? cur.billing : billingOf(ch)) === 'arrived';
        $('#frLabel').textContent = arrived ? '运费（按到达重量付，先按全部算）' : '运费（公斤 × 每公斤金额）';
        $('#fr').textContent = kg > 0 && pr > 0 ? fmtMoney(Math.round(kg * pr * 100) / 100, cur2) : '待定';
      };
      $('[data-group="channelId"]').addEventListener('chipchange', (e) => {
        const ch = f.byId[e.detail];
        $('#billHint').textContent = billHint(billingOf(ch));
        $('#carrierBox').hidden = billingOf(ch) !== 'arrived';
        if (!cur || !form.pricePerKg.value) {
          form.pricePerKg.value = ch?.pricePerKg ?? '';
          setChip('currency', ch?.currency || 'BRL');
        }
        calc();
      });
      $('[data-group="currency"]').addEventListener('chipchange', calc);
      form.kg.addEventListener('input', calc);
      form.pricePerKg.addEventListener('input', calc);
      calc();
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const channelId = form.channelId.value;
          if (!channelId) throw new Error('请选渠道');
          const pointId2 = isOpening ? form.pointId.value : pid;
          if (!pointId2) throw new Error('请选从哪个代收点发出');
          const qty = locked ? cur.qty : readQty(form, cats);
          if (!F.sumQty(qty)) throw new Error('至少填一个大类的件数');
          if (!isOpening && !locked) {
            for (const c of cats) if ((qty[c.id] || 0) > (stock[c.id] || 0)) throw new Error(`「${c.name}」代收点只有 ${stock[c.id] || 0} 件，不能发 ${qty[c.id]} 件`);
          }
          const kg = parseNum(form.kg.value);
          const pricePerKg = parseNum(form.pricePerKg.value);
          if (Number.isNaN(kg) || (kg != null && kg <= 0)) throw new Error('公斤数不对');
          if (Number.isNaN(pricePerKg) || (pricePerKg != null && pricePerKg < 0)) throw new Error('每公斤金额不对');
          const date = form.date.value;
          if (!date) throw new Error('请填发出日期');
          const ch = f.byId[channelId];
          const data = {
            pointId: pointId2, channelId, qty, date, kg, pricePerKg, currency: form.currency.value || 'BRL',
            tracking: form.tracking.value.trim(),
            billing: cur && cur.channelId === channelId ? cur.billing : billingOf(ch),
          };
          if (isOpening) data.goodsUnitCost = readPriceGrid(form, cats, 'g_');
          data.carrier = data.billing === 'arrived' ? form.carrier.value.trim() : '';
          const saved = await db.saveItem(cur ? { ...cur, ...data } : { type: 'shipment', status: 'transit', opening: isOpening || undefined, ...data }, await who());
          toast(cur ? '已保存修改' : '已发出，进入巴西在途');
          location.hash = cur ? `#/ship/view/${encodeURIComponent(saved.id)}` : '#/transit';
        } catch (err) { alert(err.message); }
      });
    },
  };
}

const billHint = (billing) => (billing === 'arrived'
  ? '按到达重量付：只付到达那部分的运费，全丢不付运费；丢的件损失货款'
  : '按发出重量全付：丢了也照付运费；丢的件损失货款和分摊的运费');

// ---------- 巴西在途 ----------
views.transit = async () => {
  const f = await F.loadFlow();
  const list = f.shipments.filter((s) => s.status === 'transit').sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const card = (s) => {
    const fr = F.shipmentFreight(s, f);
    return `
    <div class="item">
      <a class="item-title" href="#/ship/view/${encodeURIComponent(s.id)}">
        <span>${esc(F.shipName(s, f))}${s.opening ? ' <span class="tag">期初</span>' : ''}</span><span class="tag">运输中</span></a>
      <div class="item-sub">${esc(qtyText(f, s.qty))} · 来自代收点 ${esc(nameOf(f, s.pointId))}</div>
      <div class="trow"><span class="tno">${s.tracking ? esc(s.tracking) : '还没填单号'} · ${s.kg != null ? `${s.kg} 公斤` : '公斤待填'}</span>
        <span class="tbtns">${s.tracking ? `<button type="button" class="btn" data-copyno="${esc(s.tracking)}">复制</button>`
          : `<a class="btn" href="#/ship/edit/${encodeURIComponent(s.id)}">补填</a>`}
        <button type="button" class="btn orange" data-reach="${esc(s.id)}">到巴西了</button></span></div>
      <div class="hint">${s.date} 发出 · 运费 ${esc(freightText(fr))}</div>
    </div>`;
  };
  return {
    title: '巴西在途',
    sub: '到了就点“到巴西了”去核对',
    back: ['#/home', '进货物流'],
    html: `${list.length ? list.map(card).join('') : '<div class="card empty">没有在路上的货</div>'}
      <span class="hint">点每批的标题进详情，可以修改、删除。发货在 代收点 → 点代收点库存。</span>`,
    bind() {
      bindTrackingButtons();
      $$('[data-reach]').forEach((b) => b.addEventListener('click', async () => {
        const s = f.byId[b.dataset.reach];
        await db.saveItem({ ...s, status: 'check', reachedAt: nowISO() }, await who());
        toast('去“巴西到货”核对数量');
        render();
      }));
    },
  };
};

// ---------- 巴西到货核对 ----------
views.arrival = async () => {
  const f = await F.loadFlow();
  const list = f.shipments.filter((s) => s.status === 'check').sort((a, b) => (a.reachedAt || '').localeCompare(b.reachedAt || ''));
  const bstock = F.brazilStock(f);
  const recent = f.shipments.filter((s) => s.status === 'done').sort((a, b) => (b.arrivedAt || '').localeCompare(a.arrivedAt || '')).slice(0, 20);
  const card = (s) => {
    const cats = sortedCats(f).filter((c) => s.qty[c.id]);
    const sid = esc(s.id);
    return `
    <div class="item">
      <a class="item-title" href="#/ship/view/${encodeURIComponent(s.id)}"><span>${esc(F.shipName(s, f))}${s.tracking ? ` ${esc(s.tracking)}` : ''} · 来自代收点 ${esc(nameOf(f, s.pointId))}</span></a>
      <div class="item-sub">发出：${esc(qtyText(f, s.qty))}</div>
      <button type="button" class="btn orange big block" data-all="${sid}">全部到达</button>
      <div class="btns">
        <button type="button" class="btn" data-lostopen="${sid}">部分丢失</button>
        <button type="button" class="btn" data-alllost="${sid}">全部丢失</button>
      </div>
      <form class="form" data-lost="${sid}" hidden>
        <span class="label">丢了几件？</span>
        ${qtyGrid(cats, {}, 'l_')}
        <button class="btn orange" type="submit">确认，其余入巴西库存</button>
      </form>
      <span class="hint">${esc(billHint(s.billing))}</span>
    </div>`;
  };
  const arrive = async (s, lost) => {
    const received = F.subQty(s.qty, lost);
    await db.saveItem({ ...s, status: 'done', arrivedAt: nowISO(), arrivedDate: today(), received, lost }, await who());
    toast(F.sumQty(received) ? `${F.sumQty(received)} 件已入巴西库存` : '已记为全部丢失');
    render();
  };
  return {
    title: '巴西到货',
    sub: '到了多少就入库多少，同时结算成本',
    back: ['#/home', '进货物流'],
    html: `
    <div class="card">
      <span class="label">巴西库存</span>
      <span class="acct-n">${F.sumQty(bstock)} 件</span>
      ${sortedCats(f).filter((c) => bstock[c.id]).map((c) => `<div class="kv"><span>${esc(c.name)}</span><span>${bstock[c.id]} 件</span></div>`).join('')}
    </div>
    <span class="label">到货核对</span>
    ${list.length ? list.map(card).join('') : '<div class="card empty">没有待核对的到货</div>'}
    ${recent.length ? `<span class="label">最近到货</span>
      <div class="card rows">${recent.map((s) => `
        <a class="row" href="#/ship/view/${encodeURIComponent(s.id)}"><span>${esc(F.shipName(s, f))}</span><span class="right">${esc(s.arrivedDate || '')} ›</span></a>`).join('')}</div>` : ''}`,
    bind() {
      $$('[data-all]').forEach((b) => b.addEventListener('click', () => arrive(f.byId[b.dataset.all], {})));
      $$('[data-alllost]').forEach((b) => b.addEventListener('click', () => {
        const s = f.byId[b.dataset.alllost];
        if (!confirm(`这批 ${F.sumQty(s.qty)} 件全部丢失？损失算自己的。`)) return;
        arrive(s, { ...s.qty });
      }));
      $$('[data-lostopen]').forEach((b) => b.addEventListener('click', () => {
        const form = $(`[data-lost="${CSS.escape(b.dataset.lostopen)}"]`);
        form.hidden = !form.hidden;
      }));
      $$('[data-lost]').forEach((form) => form.addEventListener('submit', (e) => {
        e.preventDefault();
        try {
          const s = f.byId[form.dataset.lost];
          const cats = sortedCats(f).filter((c) => s.qty[c.id]);
          const lost = readQty(form, cats, 'l_');
          if (!F.sumQty(lost)) throw new Error('请填丢了几件');
          for (const c of cats) if ((lost[c.id] || 0) > s.qty[c.id]) throw new Error(`「${c.name}」丢的不能比发出的 ${s.qty[c.id]} 件多`);
          arrive(s, lost);
        } catch (err) { alert(err.message); }
      }));
    },
  };
};

// ---------- 一批货的详情 ----------
async function shipView(id) {
  const f = await F.loadFlow();
  const s = f.byId[id];
  if (!s || s.type !== 'shipment') throw new Error('这批货不存在了');
  const fr = F.shipmentFreight(s, f);
  const { alloc } = F.pointLots(f);
  const srcs = {};
  for (const a of alloc[s.id] || []) addTo(srcs, a.src, a.cat, a.n);
  const logs = (await db.logsFor([s.id])).sort((a, b) => b.at.localeCompare(a.at) || b.seq - a.seq);
  const kv = (k, v) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`;
  const srcLabel = (sid) => {
    const x = f.byId[sid];
    if (!x) return '（已删除）';
    if (x.type === 'openStock') return `期初库存 ${x.date || ''}`;
    return `${nameOf(f, x.supplierId)} ${x.tracking || ''}`;
  };
  const back = { transit: ['#/transit', '巴西在途'], check: ['#/arrival', '巴西到货'], done: ['#/arrival', '巴西到货'] }[s.status];
  return {
    title: `${F.shipName(s, f)} 这批货`,
    sub: `${F.SHIP_STATUS[s.status]}${s.opening ? ' · 期初录入' : ''}`,
    back,
    html: `
    <div class="card">
      ${kv('渠道', `${esc(nameOf(f, s.channelId))}`)}
      ${s.carrier ? kv('带货人', esc(s.carrier)) : ''}
      ${kv('运费算法', BILLING[s.billing] || '')}
      ${kv('来自代收点', esc(nameOf(f, s.pointId)))}
      ${kv('发出日期', esc(s.date))}
      ${kv('发出件数', esc(qtyText(f, s.qty)))}
      ${s.status === 'done' ? kv('到达入库', esc(qtyText(f, s.received))) : ''}
      ${s.status === 'done' && F.sumQty(s.lost) ? kv('丢失', esc(qtyText(f, s.lost))) : ''}
      ${kv('公斤数', s.kg != null ? `${s.kg} 公斤` : '待填')}
      ${s.status === 'done' && s.billing === 'arrived' && fr.chargedKg != null ? kv('按到达计费重量', `${fr.chargedKg} 公斤`) : ''}
      ${kv('每公斤金额', s.pricePerKg != null ? fmtMoney(s.pricePerKg, s.currency) : '待填')}
      ${kv('运费', esc(freightText(fr)))}
      ${kv('单号 / 航班号', s.tracking ? esc(s.tracking) : '还没填')}
      ${s.arrivedAt ? kv('到货核对', fmtTime(s.arrivedAt)) : ''}
    </div>
    ${s.status === 'done' ? costCard(s, f) : ''}
    ${Object.keys(srcs).length ? `<span class="label">这批货来自（先到先走）</span>
      <div class="card">${Object.entries(srcs).map(([sid, q]) => kv(esc(srcLabel(sid)), esc(qtyText(f, q)))).join('')}</div>` : ''}
    <div class="btns">
      <a class="btn" href="#/ship/edit/${encodeURIComponent(s.id)}">${s.status === 'done' ? '补填运费/单号' : '修改'}</a>
      ${s.status === 'transit' ? '<button type="button" class="btn orange" id="reach">到巴西了</button>' : ''}
      ${s.status === 'check' ? '<button type="button" class="btn" id="unreach">撤回“到巴西了”</button>' : ''}
      ${s.status === 'done' ? '<button type="button" class="btn" id="unarrive">撤回到货核对</button>' : ''}
    </div>
    ${s.status === 'transit' ? '<button type="button" class="btn block danger" id="del">删除这批货（货回到代收点库存）</button>' : ''}
    <span class="label">修改记录</span>
    <div class="card">${logs.map((l) => `<div class="hint">${esc(describeLog(l, f))}</div>`).join('') || '<span class="muted">没有记录</span>'}</div>`,
    async bind() {
      bindTrackingButtons();
      const w = await who();
      $('#reach')?.addEventListener('click', async () => {
        await db.saveItem({ ...s, status: 'check', reachedAt: nowISO() }, w);
        toast('去巴西到货核对'); render();
      });
      $('#unreach')?.addEventListener('click', async () => {
        if (!confirm('撤回，这批回到“巴西在途”？')) return;
        await db.saveItem({ ...s, status: 'transit', reachedAt: null }, w);
        toast('已撤回'); render();
      });
      $('#unarrive')?.addEventListener('click', async () => {
        if (!confirm('撤回到货核对？这批从巴西库存里去掉，回到“待核对”。')) return;
        await db.saveItem({ ...s, status: 'check', arrivedAt: null, arrivedDate: null, received: null, lost: null }, w);
        toast('已撤回'); render();
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这批货？货会回到代收点库存（修改记录会保留）。')) return;
        await db.saveMany([], [s.id], w);
        toast('已删除');
        location.hash = '#/transit';
      });
    },
  };
}

function costCard(s, f) {
  const c = M.shipmentCost(s, f);
  const kv = (k, v) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`;
  const brl = (n) => (n == null ? '待定' : fmtBRL(n));
  const rows = sortedCats(f).filter((x) => c.per[x.id]).map((x) => {
    const p = c.per[x.id];
    return kv(`${esc(x.name)} 到店每件`, `${p.unit == null ? '待定' : fmtBRL(p.unit)}<small class="hint">（货 ${brl(p.goodsUnit)} + 运 ${brl(p.freightUnit)}）</small>`);
  });
  return `<span class="label">成本（巴币，换算后固定）</span>
    <div class="card">
      ${rows.join('')}
      ${kv('到店成本合计', brl(c.arrivedCost))}
      ${F.sumQty(s.lost) ? kv('丢货损失', brl(c.loss)) : ''}
      ${c.pending ? `<small class="hint warn">待定原因：${esc(c.why.join('；'))}。填上后自动补算。</small>` : ''}
      <small class="hint">${s.billing === 'arrived' ? '按到达重量付：运费只摊到到达的件；丢的件只损失货款。' : '按发出重量全付：运费按单件重量摊到每件；丢的件损失货款和它摊的运费。'}</small>
    </div>`;
}

function addTo(obj, key, cat, n) {
  F.addQty(obj[key] ||= {}, { [cat]: n });
}

// ---------- 订单详情：状态、撤回、修改记录 ----------
const SHORT_STATUS = { open: '待处理', resent: '已补发', refunded: '已退款' };
const REFUND_METHOD = { account: '退回人民币账户', credit: '挂在供应商账上抵下次货款', unpaid: '货款还没付，直接少付' };

function payText(o) {
  if (o.pay === 'paid') return `${fmtCNY(o.amount)} · 已付（${M.PAY_METHOD[o.payMethod] || ''}）`;
  if (o.pay === 'unpaid') return o.amount == null ? '未付 · 金额待定' : `${fmtCNY(o.amount)} · 未付`;
  return o.amount != null ? fmtCNY(o.amount) : '待定（没填）';
}

function unitCostText(o, f) {
  const u = M.orderUnitCost(o, f);
  if (!u) return '';
  return sortedCats(f).filter((c) => u[c.id] != null && o.qty?.[c.id]).map((c) => `${c.name} ${fmtCNY(u[c.id])}`).join(' · ');
}

function describeLog(l, f) {
  const head = `${WHO[l.who] || ''} ${fmtTime(l.at)}`;
  const kind = { shortage: '少货', shipment: '发货批次', openStock: '期初库存' }[l.type] || '订单';
  if (l.action === 'add') {
    const extra = l.type === 'shortage' ? `：少收 ${qtyText(f, l.after?.qty)}`
      : l.type === 'order' && !l.after?.resendOf && l.after?.pay ? `，货款 ${payText(l.after)}`
      : l.type === 'shipment' ? `：${nameOf(f, l.after?.channelId)} ${qtyText(f, l.after?.qty)}` : '';
    return `${head} 新建${kind}${extra}`;
  }
  if (l.action === 'delete') return `${head} 删除${kind}`;
  const b = l.before || {};
  const a = l.after || {};
  const ch = [];
  if ((b.tracking || '') !== (a.tracking || '')) ch.push(`单号 ${b.tracking || '空'} → ${a.tracking || '空'}`);
  if (b.supplierId !== a.supplierId) ch.push(`供应商 ${nameOf(f, b.supplierId)} → ${nameOf(f, a.supplierId)}`);
  if (b.pointId !== a.pointId) ch.push(`代收点 ${nameOf(f, b.pointId)} → ${nameOf(f, a.pointId)}`);
  if (b.date !== a.date) ch.push(`日期 ${b.date || '空'} → ${a.date || '空'}`);
  if ((b.carrier || '') !== (a.carrier || '')) ch.push(`带货人 ${b.carrier || '空'} → ${a.carrier || '空'}`);
  if (b.channelId !== a.channelId) ch.push(`渠道 ${nameOf(f, b.channelId)} → ${nameOf(f, a.channelId)}`);
  if ((b.kg ?? null) !== (a.kg ?? null)) ch.push(`公斤 ${b.kg ?? '空'} → ${a.kg ?? '空'}`);
  if ((b.pricePerKg ?? null) !== (a.pricePerKg ?? null) || (b.currency && b.currency !== a.currency)) {
    ch.push(`每公斤 ${b.pricePerKg != null ? fmtMoney(b.pricePerKg, b.currency) : '空'} → ${a.pricePerKg != null ? fmtMoney(a.pricePerKg, a.currency) : '空'}`);
  }
  if (l.type === 'order' && (b.pay !== a.pay || (b.amount ?? null) !== (a.amount ?? null) || b.payMethod !== a.payMethod)) {
    ch.push(`货款 ${b.pay || b.amount != null ? payText(b) : '空'} → ${payText(a)}`);
  }
  if (b.status !== a.status) {
    const lab = l.type === 'shortage' ? SHORT_STATUS : l.type === 'shipment' ? F.SHIP_STATUS : F.STATUS;
    ch.push(`状态 ${lab[b.status] || b.status} → ${lab[a.status] || a.status}`);
  }
  const qtyDiff = (key, label) => {
    const keys = new Set([...Object.keys(b[key] || {}), ...Object.keys(a[key] || {})]);
    for (const k of keys) {
      const x = b[key]?.[k] || 0;
      const y = a[key]?.[k] || 0;
      if (x !== y && b[key]) ch.push(`${label}${nameOf(f, k)} ${x} → ${y}`);
    }
  };
  qtyDiff('qty', '');
  if (!b.received && a.received) ch.push(`${l.type === 'shipment' ? '到达入库' : '实收入库'} ${qtyText(f, a.received)}`);
  else qtyDiff('received', '实收');
  if (!F.sumQty(b.lost) && F.sumQty(a.lost)) ch.push(`丢失 ${qtyText(f, a.lost)}`);
  if (a.resolution && JSON.stringify(a.resolution) !== JSON.stringify(b.resolution)) {
    ch.push(a.resolution.kind === 'resend' ? `补发 单号 ${a.resolution.tracking || '空'}` : `退款 ${fmtCNY(a.resolution.amount)}（${REFUND_METHOD[a.resolution.method]}）`);
  }
  return `${head}：${ch.join('；') || '修改'}`;
}

async function orderView(idRaw) {
  const f = await F.loadFlow();
  const id = decodeURIComponent(idRaw || '');
  const o = f.byId[id];
  if (!o || o.type !== 'order') throw new Error('这个订单不存在了');
  const s = o.shortageId ? f.byId[o.shortageId] : null;
  const src = o.resendOf ? f.byId[o.resendOf] : null;
  const logs = (await db.logsFor([o.id], (l) => l.type === 'shortage' && (l.after || l.before)?.orderId === o.id))
    .sort((a, b) => b.at.localeCompare(a.at) || b.seq - a.seq);
  const kv = (k, v) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`;
  const back = { transit: ['#/courier', '快递在途'], check: ['#/collect', '代收点'], done: ['#/collect', '代收点'] }[o.status];
  return {
    title: `${nameOf(f, o.supplierId)} 的订单`,
    sub: F.STATUS[o.status],
    back,
    html: `
    <div class="card">
      ${kv('供应商', esc(nameOf(f, o.supplierId)))}
      ${kv('代收点', esc(nameOf(f, o.pointId)))}
      ${kv('发出日期', esc(o.date))}
      ${kv('订单件数', esc(qtyText(f, o.qty)))}
      ${o.resendOf ? '' : kv('货款', payText(o))}
      ${unitCostText(o, f) ? `<div class="hint">每件：${esc(unitCostText(o, f))}</div>` : ''}
      ${o.status === 'done' ? kv('实收入库', esc(qtyText(f, o.received))) : ''}
      ${o.signedAt ? kv('签收', fmtTime(o.signedAt)) : ''}
      ${o.checkedAt ? kv('核对', fmtTime(o.checkedAt)) : ''}
      ${s ? kv('少收', `${esc(qtyText(f, s.qty))}（${SHORT_STATUS[s.status]}）`) : ''}
      ${src ? kv('补发自', `${esc(qtyText(f, src.qty))} 的少货`) : ''}
      ${trackingRow(o.tracking, `#/order/edit/${encodeURIComponent(o.id)}`)}
    </div>
    <div class="btns">
      <a class="btn" href="#/order/edit/${encodeURIComponent(o.id)}">${o.status === 'done' ? '修改单号/日期' : '修改'}</a>
      ${o.status === 'transit' ? '<button type="button" class="btn orange" id="sign">已签收</button>' : ''}
      ${o.status === 'check' ? '<button type="button" class="btn" id="unsign">撤回签收</button>' : ''}
      ${o.status === 'done' ? '<button type="button" class="btn" id="uncheck">撤回核对</button>' : ''}
    </div>
    ${o.status === 'transit' ? '<button type="button" class="btn block danger" id="del">删除这个订单</button>' : ''}
    <span class="label">修改记录</span>
    <div class="card">${logs.map((l) => `<div class="hint">${esc(describeLog(l, f))}</div>`).join('') || '<span class="muted">没有记录</span>'}</div>`,
    async bind() {
      bindTrackingButtons();
      const w = await who();
      $('#sign')?.addEventListener('click', async () => {
        await db.saveItem({ ...o, status: 'check', signedAt: nowISO() }, w);
        toast('已签收'); render();
      });
      $('#unsign')?.addEventListener('click', async () => {
        if (!confirm('撤回签收，这单回到“快递在途”？')) return;
        await db.saveItem({ ...o, status: 'transit', signedAt: null }, w);
        toast('已撤回'); render();
      });
      $('#uncheck')?.addEventListener('click', async () => {
        if (s && s.status !== 'open') return alert('这单的少货已经处理过（补发或退款）。请先到 待处理 → 已处理 里撤销那次处理，再撤回核对。');
        const { alloc } = F.pointLots(f);
        if (Object.values(alloc).some((arr) => arr.some((x) => x.src === o.id))) {
          return alert('这单的货已经有一部分发往巴西了，不能撤回核对。要改的话，先删除或修改那批发货。');
        }
        if (!confirm('撤回核对，这单回到“待核对”，入库的件从代收点库存里去掉？')) return;
        await db.saveMany([{ ...o, status: 'check', checkedAt: null, received: null, shortageId: null }], s ? [s.id] : [], w);
        toast('已撤回'); render();
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这个订单？（修改记录会保留）')) return;
        const puts = [];
        if (src && src.status === 'resent') puts.push({ ...src, status: 'open', resolution: null, resolvedAt: null });
        await db.saveMany(puts, [o.id], w);
        toast(src ? '已删除，原来的少货回到待处理' : '已删除');
        location.hash = '#/courier';
      });
    },
  };
}


views.pending = async () => {
  const [tips, f] = await Promise.all([reminders(), F.loadFlow()]);
  const open = f.shortages.filter((s) => s.status === 'open').sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const done = f.shortages.filter((s) => s.status !== 'open').sort((a, b) => (b.resolvedAt || '').localeCompare(a.resolvedAt || '')).slice(0, 30);
  const card = (s) => {
    const o = f.byId[s.orderId];
    const sid = esc(s.id);
    return `
    <div class="item">
      <a class="item-title" href="#/order/view/${encodeURIComponent(s.orderId)}">
        <span>${esc(nameOf(f, s.supplierId))}${o?.tracking ? ` · ${esc(o.tracking)}` : ''}</span><span class="tag">责任方：供应商</span></a>
      <div class="item-sub">代收点 ${esc(nameOf(f, s.pointId))} 少收：${esc(qtyText(f, s.qty))}</div>
      <div class="btns">
        <button type="button" class="btn" data-open="resend-${sid}">补发（填新单号）</button>
        <button type="button" class="btn" data-open="refund-${sid}">退款（填金额）</button>
      </div>
      <form class="form" data-resend="${sid}" id="resend-${sid}" hidden>
        <label class="field">新快递单号<input name="tracking" autocomplete="off"></label>
        <label class="field">补发日期<input type="date" name="date" value="${today()}"></label>
        <span class="hint">补发 ${esc(qtyText(f, s.qty))}，生成一条新的快递在途，不重复计算货款</span>
        <button class="btn orange" type="submit">确认补发</button>
      </form>
      <form class="form" data-refund="${sid}" id="refund-${sid}" hidden>
        <label class="field">退款金额<span class="inrow"><input name="amount" inputmode="decimal" autocomplete="off"><span class="unit">元</span></span></label>
        ${chipGroup('method', Object.entries(REFUND_METHOD), '')}
        <button class="btn orange" type="submit">确认退款</button>
      </form>
    </div>`;
  };
  const doneRow = (s) => {
    const r = s.resolution || {};
    const what = r.kind === 'resend' ? `已补发 ${r.tracking || ''}` : `已退款 ${fmtCNY(r.amount)} · ${REFUND_METHOD[r.method] || ''}`;
    return `<div class="row"><span>${esc(nameOf(f, s.supplierId))} 少收 ${esc(qtyText(f, s.qty))}<br><small class="hint">${esc(what)} · ${fmtTime(s.resolvedAt)}</small></span>
      <button type="button" class="btn" data-undo="${esc(s.id)}">撤销</button></div>`;
  };
  return {
    title: '待处理',
    sub: '少货和提醒',
    back: ['#/home', '进货物流'],
    html: `
    <span class="label">少货</span>
    ${open.length ? open.map(card).join('') : '<div class="card empty">没有少货</div>'}
    <span class="label">提醒</span>
    ${tips.length ? `<div class="card rows">${tips.map((t) => t.href
      ? `<a class="row" href="${t.href}"><span${t.warn ? ' style="color:var(--orange)"' : ''}>${esc(t.text)}</span><span class="right">›</span></a>`
      : `<div class="row"><span>${esc(t.text)}</span></div>`).join('')}</div>`
      : '<div class="card empty">没有提醒</div>'}
    ${done.length ? `<span class="label">已处理（保留记录）</span><div class="card rows">${done.map(doneRow).join('')}</div>` : ''}`,
    bind() {
      bindChips();
      $$('[data-open]').forEach((b) => b.addEventListener('click', () => {
        const form = document.getElementById(b.dataset.open);
        const other = form.parentElement.querySelectorAll('form');
        other.forEach((x) => { if (x !== form) x.hidden = true; });
        form.hidden = !form.hidden;
      }));
      $$('[data-resend]').forEach((form) => form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const s = f.byId[form.dataset.resend];
          const tracking = form.tracking.value.trim();
          if (!tracking) throw new Error('请填新快递单号');
          const date = form.date.value || today();
          const oid = db.uid('order');
          await db.saveMany([
            { id: oid, type: 'order', status: 'transit', resendOf: s.id, supplierId: s.supplierId, pointId: s.pointId, tracking, date, qty: { ...s.qty } },
            { ...s, status: 'resent', resolvedAt: nowISO(), resolution: { kind: 'resend', orderId: oid, tracking } },
          ], [], await who());
          toast('已补发，进入快递在途');
          render();
        } catch (err) { alert(err.message); }
      }));
      $$('[data-refund]').forEach((form) => form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const s = f.byId[form.dataset.refund];
          const amount = parseNum(form.amount.value);
          if (!(amount > 0)) throw new Error('请填退款金额');
          const method = form.method.value;
          if (!method) throw new Error('请选退款方式');
          await db.saveItem({ ...s, status: 'refunded', resolvedAt: nowISO(), resolution: { kind: 'refund', amount, method } }, await who());
          toast(method === 'account' ? '已退款，人民币余额已增加' : '已退款');
          render();
        } catch (err) { alert(err.message); }
      }));
      $$('[data-undo]').forEach((b) => b.addEventListener('click', async () => {
        const s = f.byId[b.dataset.undo];
        const r = s.resolution || {};
        const w = await who();
        if (r.kind === 'resend') {
          const ro = f.byId[r.orderId];
          if (ro && ro.status !== 'transit') return alert('补发的快递已经签收了，不能撤销。要改的话，先在那张订单里撤回签收。');
          if (!confirm('撤销补发？补发生成的快递在途会删除，少货回到待处理。')) return;
          await db.saveMany([{ ...s, status: 'open', resolution: null, resolvedAt: null }], ro ? [ro.id] : [], w);
        } else {
          if (!confirm('撤销这次退款？少货回到待处理。')) return;
          await db.saveItem({ ...s, status: 'open', resolution: null, resolvedAt: null }, w);
        }
        toast('已撤销');
        render();
      }));
    },
  };
};

// ---------- 供应商账（只有我欠供应商）----------
const owesText = (bal) => (bal > 0.005 ? `我欠 ${fmtCNY(bal)}` : bal < -0.005 ? `已还清（多付 ${fmtCNY(-bal)}）` : '已还清');

views.ledger = async (parts) => {
  if (parts[1] === 's') return ledgerView(decodeURIComponent(parts[2] || ''));
  if (parts[1] === 'tx') return txEditView(parts[2], parts[3], parts[4]);
  const f = await F.loadFlow();
  const sups = f.suppliers.slice().sort(byCreated);
  const rows = sups.map((x) => ({ x, l: M.supplierLedger(f, x.id) })).filter(({ x, l }) => x.active !== false || l.lines.length);
  const owe = rows.reduce((s, r) => s + Math.max(0, r.l.balance), 0);
  const pend = rows.reduce((s, r) => s + r.l.pending, 0);
  return {
    title: '供应商账',
    sub: '欠供应商的货款',
    back: ['#/settings', '设置'],
    html: `
    <div class="card">
      <span class="label">一共还欠</span>
      <span class="acct-n">${fmtCNY(owe)}</span>
      ${pend ? `<small class="hint warn">另有 ${pend} 单货款待定，没算进去</small>` : ''}
    </div>
    ${rows.length ? `<div class="card rows">${rows.map(({ x, l }) => `
      <a class="row" href="#/ledger/s/${encodeURIComponent(x.id)}"><span>${esc(x.name)}${l.pending ? ` <small class="hint warn">${l.pending} 单待定</small>` : ''}</span><span class="right">${esc(owesText(l.balance))} ›</span></a>`).join('')}</div>`
      : '<div class="card empty">还没有供应商，先在 设置 → 供应商 添加</div>'}`,
  };
};

async function ledgerView(sid) {
  const f = await F.loadFlow();
  const sup = f.byId[sid];
  if (!sup || sup.type !== 'supplier') throw new Error('这个供应商不存在了');
  const l = M.supplierLedger(f, sid);
  return {
    title: `${sup.name} 的账`,
    back: ['#/ledger', '供应商账'],
    html: `
    <div class="card">
      <span class="label">现在</span>
      <span class="acct-n">${esc(owesText(l.balance))}</span>
      ${l.pending ? `<small class="hint warn">还有 ${l.pending} 单货款待定，没算进去。点下面那单去补金额。</small>` : ''}
    </div>
    <a class="btn orange big" href="#/ledger/tx/new/${encodeURIComponent(sid)}/pay">＋ 还款</a>
    <small class="hint">还款后自动从人民币账户扣除。</small>
    <span class="label">明细</span>
    ${l.lines.length ? `<div class="card rows">${l.lines.map((x) => `
      <a class="row" href="${x.href}"><span${x.pending ? ' style="color:var(--orange)"' : ''}>${esc(x.text)}<br><small class="hint">${esc(x.date || '')}</small></span>
        <span class="right">${x.delta ? `${x.delta > 0 ? '+' : '−'}${fmtCNY(Math.abs(x.delta))}` : ''} ›</span></a>`).join('')}</div>`
      : '<div class="card empty">还没有记录</div>'}`,
  };
}

async function txEditView(idRaw, sidRaw, kindRaw) {
  const isNew = idRaw === 'new';
  const cur = isNew ? null : await db.getItem(decodeURIComponent(idRaw || ''));
  if (!isNew && !cur) throw new Error('这条记录不存在了');
  const f = await F.loadFlow();
  const sid = cur?.supplierId ?? decodeURIComponent(sidRaw || '');
  const kind = cur?.kind ?? kindRaw;
  const sup = f.byId[sid];
  if (!sup || !M.TX_KIND[kind]) throw new Error('页面不存在');
  const fields = [
    { k: 'date', label: '日期', type: 'date', req: true },
    { k: 'amount', label: '金额', type: 'num', unit: '元', req: true },
    { k: 'note', label: '备注' },
  ];
  const back = [`#/ledger/s/${encodeURIComponent(sid)}`, `${sup.name} 的账`];
  return {
    title: `${cur ? '修改' : ''}${M.TX_KIND[kind]} · ${sup.name}`,
    back,
    html: `
    <form id="f" class="card form">
      ${fieldHTML(fields[0], cur?.date ?? today())}
      ${fieldHTML(fields[1], cur?.amount)}
      ${kind !== 'deduct' ? `<span class="label">${kind === 'pay' ? '用什么还' : '退回方式'}</span>${chipGroup('method', Object.entries(M.PAY_METHOD), cur?.method ?? sup.payMethod ?? 'wechat')}` : ''}
      ${fieldHTML(fields[2], cur?.note)}
      <small class="hint">${kind === 'pay' ? `现在欠 ${esc(sup.name)} ${fmtCNY(Math.max(0, M.supplierLedger(f, sid).balance))}。还款后自动从人民币账户扣除。`
        : kind === 'refund' ? '供应商把钱退回来：人民币账户增加。' : '我欠的减少，账户不变。'}</small>
      <button class="btn orange big" type="submit">保存</button>
    </form>
    ${cur ? `<button type="button" class="btn block danger" id="del">删除这条记录</button>
      <small class="hint">创建：${esc(WHO[cur.createdBy] || '')} ${fmtTime(cur.createdAt)}；最后修改：${esc(WHO[cur.updatedBy] || '')} ${fmtTime(cur.updatedAt)}</small>` : ''}`,
    bind() {
      bindChips();
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const d = readForm(e.target, fields);
          if (!(d.amount > 0)) throw new Error('金额要大于 0');
          const method = kind !== 'deduct' ? e.target.method.value : null;
          await db.saveItem({ ...(cur || { type: 'supplierTx', supplierId: sid, kind }), ...d, method }, await who());
          toast('已保存');
          location.hash = back[0];
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这条记录？欠款和人民币账户会跟着改回去。')) return;
        await db.deleteItem(cur.id, await who());
        location.hash = back[0];
      });
    },
  };
}

const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 2, 1); return monthKey(d); };
const monthCN = (m) => `${Number(m.slice(5, 7))}月`;

// ---------- 中国货：各大类上架（=到货）件数 × 批发价，巴西库存 ----------
views.china = async (parts) => {
  const f = await F.loadFlow();
  const per = parts[1] || 'this';
  const cm = monthKey();
  const pm = prevMonth(cm);
  const inPeriod = per === 'all' ? () => true : (d) => M.monthOf(d) === (per === 'last' ? pm : cm);
  const sales = M.chinaSales(f, inPeriod);
  const bstock = F.brazilStock(f);
  const bc = M.brazilCost(f);
  const cats = sortedCats(f);
  const subM = per === 'all' ? '全部' : monthCN(per === 'last' ? pm : cm);
  const tab = (k, l) => `<a class="chip ${per === k ? 'on' : ''}" href="#/china/${k}" style="display:flex;align-items:center">${l}</a>`;
  return {
    title: '中国货',
    sub: `销售与库存 · ${subM}`,
    nav: true,
    html: `
    <div class="chips">${tab('this', '本月')}${tab('last', '上月')}${tab('all', '全部')}</div>
    <div class="card">
      <span class="label">各大类销售（上架件数 × 批发价）</span>
      ${cats.filter((c) => sales.per[c.id]).map((c) => `<div class="kv"><span>${esc(c.name)} · ${sales.per[c.id]} 件</span><span>${c.salePrice > 0 ? fmtBRL(sales.per[c.id] * c.salePrice) : '批发价未填'}</span></div>`).join('') || '<span class="muted">这段时间没有上架</span>'}
      ${F.sumQty(sales.per) ? `<div class="kv" style="border-top:1px solid rgba(255,255,255,.25);padding-top:8px"><span>合计</span><span>${fmtBRL(sales.total)}</span></div>` : ''}
      ${sales.missing ? '<a class="hint warn" href="#/settings/list/category">有大类没填批发价，去 设置 → 参考价和单件重量 填 ›</a>' : ''}
    </div>
    <span class="label">巴西库存 · 共 ${F.sumQty(bstock)} 件</span>
    <div class="grid2">${cats.filter((c) => bstock[c.id]).map((c) => `
      <div class="stat"><span class="t">${esc(c.name)}</span><span><span class="n">${bstock[c.id]}</span><span class="s">件${bc.per[c.id]?.avg != null ? ` · 均价 ${fmtBRL(bc.per[c.id].avg)}` : ''}</span></span></div>`).join('') || '<div class="card empty" style="grid-column:span 2">还没有</div>'}</div>`,
  };
};

// ---------- 巴西店铺：营业额与利润 ----------
views.brazil = async (parts) => {
  const f = await F.loadFlow();
  const m = /^\d{4}-\d{2}$/.test(parts[1] || '') ? parts[1] : monthKey();
  const r = M.monthReport(f, m);
  const isCur = m === monthKey();
  const kv = (k, v, style = '') => `<div class="kv" style="${style}"><span>${k}</span><span>${v}</span></div>`;
  const months = [...new Set(f.items.filter((x) => x.type === 'revenue').map((x) => M.monthOf(x.date)))].filter((x) => x !== m).sort().reverse().slice(0, 12);
  return {
    title: '巴西店铺',
    sub: `营业额与利润 · ${isCur ? monthCN(m) : m}`,
    nav: true,
    back: isCur ? null : ['#/brazil', '本月'],
    html: `
    <div class="card cream">
      <span class="label">巴西本地货营业额</span>
      <span class="acct-n" style="font-size:36px">${fmtBRL(r.localRevenue)}</span>
      ${kv('店铺总营业额', fmtBRL(r.revenue))}
      ${kv('减：中国货估算', fmtBRL(r.chinaEstimate))}
    </div>
    ${isCur ? '<a class="btn orange big" href="#/revenue/new">录入今天营业额</a>' : ''}
    <div class="card">
      <span class="item-title">${isCur ? '本月' : `${m} `}利润（估算）</span>
      ${kv('总营业额', fmtBRL(r.revenue))}
      ${kv('店铺开支（不含中国货）', r.storeExp == null ? `<a href="#/settings/exp/${m}" style="color:var(--orange)">还没填 ›</a>` : `− ${fmtBRL(r.storeExp)}`)}
      ${kv('中国货上架成本', `− ${fmtBRL(r.shelving)}`)}
      ${kv('丢货损失', `− ${fmtBRL(r.loss)}`)}
      ${kv('利润', fmtBRL(r.profit), 'border-top:1px solid rgba(255,255,255,.25);padding-top:8px;font-size:18px')}
      ${r.why.length ? `<small class="hint warn">有成本待定（${esc(r.why.join('；'))}），补上后自动重算</small>` : ''}
    </div>
    <span class="label">最近录入的总营业额</span>
    ${r.revRows.length ? `<div class="card rows">${r.revRows.slice(0, 31).map((x) => `<a class="row" href="#/revenue/${encodeURIComponent(x.date)}"><span class="muted">${fmtMD(`${x.date}T12:00:00`)}</span><span><b>${fmtBRL(x.brl)}</b> ›</span></a>`).join('')}</div>`
      : '<div class="card empty">还没有录入</div>'}
    ${months.length ? `<span class="label">以前的月份</span><div class="chips">${months.map((x) => `<a class="chip" href="#/brazil/${x}" style="display:flex;align-items:center">${x}</a>`).join('')}</div>` : ''}`,
  };
};

// 录入某天的总营业额（一天一条，再录就是修改）
views.revenue = async (parts) => {
  const date = parts[1] && parts[1] !== 'new' ? decodeURIComponent(parts[1]) : today();
  const cur = await db.getItem(`rev-${date}`);
  const fields = [
    { k: 'date', label: '日期', type: 'date', req: true },
    { k: 'brl', label: '店铺总营业额', type: 'num', unit: 'R$', req: true, hint: '包括中国货和巴西本地货' },
    { k: 'note', label: '备注' },
  ];
  return {
    title: cur ? '修改营业额' : '录入营业额',
    back: ['#/brazil', '巴西店铺'],
    html: `
    <form id="f" class="card form">
      ${fieldHTML(fields[0], date)}
      ${fieldHTML(fields[1], cur?.brl)}
      ${fieldHTML(fields[2], cur?.note)}
      <button class="btn orange big" type="submit">保存</button>
    </form>
    ${cur ? `<button type="button" class="btn block danger" id="del">删除这天的营业额</button>
      <small class="hint">创建：${esc(WHO[cur.createdBy] || '')} ${fmtTime(cur.createdAt)}；最后修改：${esc(WHO[cur.updatedBy] || '')} ${fmtTime(cur.updatedAt)}</small>` : ''}`,
    bind() {
      $('#f_date').addEventListener('change', (e) => { if (e.target.value && e.target.value !== date) location.hash = `#/revenue/${e.target.value}`; });
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const d = readForm(e.target, fields);
          if (!(d.brl >= 0)) throw new Error('请填营业额');
          const id = `rev-${d.date}`;
          const old = await db.getItem(id);
          await db.saveItem({ ...(old || {}), id, type: 'revenue', ...d }, await who());
          toast('已保存');
          location.hash = M.monthOf(d.date) === monthKey() ? '#/brazil' : `#/brazil/${M.monthOf(d.date)}`;
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm(`删除 ${date} 的营业额？`)) return;
        await db.deleteItem(cur.id, await who());
        location.hash = '#/brazil';
      });
    },
  };
};

// 每月支出：总支出，其中中国货相关（汇款、还款、运费），自动带出可改
async function expEditView(mRaw) {
  const m = /^\d{4}-\d{2}$/.test(mRaw || '') ? mRaw : monthKey();
  const f = await F.loadFlow();
  const cur = f.byId[`exp-${m}`];
  const auto = M.autoChinaExp(f, m);
  const fields = [
    { k: 'total', label: '这个月店铺总支出', type: 'num', unit: 'R$', req: true, hint: '所有开销加起来（房租、工资、进货、汇款等）' },
    { k: 'china', label: '其中和中国货有关的', type: 'num', unit: 'R$', req: true, hint: `自动算的：换汇 ${fmtBRL(auto.spend)} + 巴币运费 ${fmtBRL(auto.freight)} = ${fmtBRL(auto.total)}，可以改` },
    { k: 'note', label: '备注' },
  ];
  return {
    title: `${m} 支出`,
    back: ['#/settings/rates', '汇率和支出'],
    html: `
    <form id="f" class="card form">
      ${fieldHTML(fields[0], cur?.total)}
      ${fieldHTML(fields[1], cur?.china ?? auto.total)}
      ${fieldHTML(fields[2], cur?.note)}
      <small class="hint">月报里：店铺开支 = 总支出 − 中国货相关（中国货的成本另外按上架成本算，不重复扣）。</small>
      <button class="btn orange big" type="submit">保存</button>
    </form>`,
    bind() {
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const d = readForm(e.target, fields);
          if (d.china > d.total) throw new Error('中国货相关的不能比总支出多');
          await db.saveItem({ ...(cur || {}), id: `exp-${m}`, type: 'monthExp', month: m, ...d }, await who());
          toast('已保存');
          location.hash = '#/settings/rates';
        } catch (err) { alert(err.message); }
      });
    },
  };
}

views.settings = async (parts) => {
  const sub = parts[1];
  if (sub === 'list') return listView(parts[2]);
  if (sub === 'edit') return editView(parts[2], parts[3]);
  if (sub === 'rates') return ratesView();
  if (sub === 'rate') return rateEditView(parts[2]);
  if (sub === 'exp') return expEditView(parts[2]);
  if (sub === 'opening') return openingView();
  if (sub === 'openstock') return openStockView(parts[2], parts[3]);
  if (sub === 'reminders') return remindersView();
  if (sub === 'money') {
    return {
      title: '汇款进账户 / 借款 / 还款',
      back: ['#/settings', '设置'],
      html: `
      <div class="card rows">
        <a class="row" href="#/acct/cny/edit/new"><span>注入采购资金（人民币）</span><span class="right">可同时还个人垫资 ›</span></a>
        <a class="row" href="#/acct/loan/edit/new"><span>向个人借入（增加个人垫资）</span><span class="right">›</span></a>
        <a class="row" href="#/acct/brl/edit/new"><span>记一笔巴币开销</span><span class="right">›</span></a>
      </div>
      <div class="card rows">
        <a class="row" href="#/acct/cny"><span>人民币账户明细</span><span class="right">›</span></a>
        <a class="row" href="#/acct/brl"><span>巴币开销明细</span><span class="right">›</span></a>
      </div>
      `,
    };
  }
  if (sub === 'ledger') return views.ledger([]);

  const [w, items, last] = await Promise.all([who(), db.allItems(), db.getKV('lastBackup')]);
  const cnt = (t) => items.filter((x) => x.type === t && x.active !== false).length;
  const row = (href, label, right = '') => `<a class="row" href="${href}"><span>${label}</span><span class="right">${right} ›</span></a>`;
  return {
    title: '设置',
    sub: '提交和管理',
    nav: true,
    html: `
    <a class="btn orange big" href="#/settings/rates">提交本月汇率和支出</a>
    <span class="label">记钱</span>
    <div class="card rows">
      ${row('#/settings/money', '汇款进账户 / 借款 / 还款')}
      ${row('#/ledger', '供应商账', `${cnt('supplier')} 家`)}
    </div>
    <span class="label">固定选项</span>
    <div class="card rows">
      ${row('#/settings/list/supplier', '供应商', cnt('supplier'))}
      ${row('#/settings/list/point', '代收点和我的代号', cnt('point'))}
      ${row('#/settings/list/channel', '发货渠道', cnt('channel'))}
      ${row('#/settings/list/category', '参考价和单件重量', `${cnt('category')} 类`)}
      ${row('#/settings/opening', '期初库存和余额')}
    </div>
    <span class="label">数据</span>
    <div class="card rows">
      <button type="button" class="row" id="exp"><span>导出备份</span><span class="right">${last ? `上次 ${fmtMD(last)}` : '还没导出过'} ›</span></button>
      <button type="button" class="row" id="imp"><span>导入备份</span><span class="right">›</span></button>
    </div>
    <span class="label">其他</span>
    <div class="card rows">
      <button type="button" class="row" id="whoBtn"><span>本机记录人</span><span class="right">${WHO[w]} ›</span></button>
      ${row('#/settings/reminders', '提醒天数')}
    </div>
    <p class="foot">版本 ${VERSION}</p>`,
    bind() {
      $('#exp').addEventListener('click', doExport);
      $('#imp').addEventListener('click', () => $('#importFile').click());
      $('#whoBtn').addEventListener('click', async () => {
        const next = w === 'me' ? 'wife' : 'me';
        await db.setKV('who', next);
        toast(`本机记录人：${WHO[next]}`);
        render();
      });
    },
  };
};

async function listView(type) {
  const E = ENT[type];
  if (!E) throw new Error('页面不存在');
  const rows = (await db.listType(type)).sort(byCreated);
  const card = (x) => `
    <div class="item ${x.active === false ? 'off' : ''}">
      <a href="#/settings/edit/${type}/${encodeURIComponent(x.id)}">
        <div class="item-title"><span>${esc(x.name)}</span>${x.active === false ? '<span class="tag">已停用</span>' : '<span class="muted">›</span>'}</div>
        <div class="item-sub">${esc(E.sub(x))}</div>
      </a>
      ${type === 'point' ? `<div class="btns">
        ${x.code ? `<button type="button" class="btn" data-copy="code" data-id="${esc(x.id)}">复制代号</button>` : ''}
        <button type="button" class="btn" data-copy="all" data-id="${esc(x.id)}">复制地址+代号</button>
      </div>` : ''}
    </div>`;
  return {
    title: E.listTitle,
    back: ['#/settings', '设置'],
    html: `
      ${rows.length ? rows.map(card).join('') : `<div class="card empty">还没有${E.noun}</div>`}
      <a class="btn orange big" href="#/settings/edit/${type}/new">＋ 添加${E.noun}</a>`,
    bind() {
      $$('[data-copy]').forEach((b) => b.addEventListener('click', () => {
        const x = rows.find((r) => r.id === b.dataset.id);
        if (!x) return;
        if (b.dataset.copy === 'code') return copyText(x.code);
        copyText(pointCopyText(x));
      }));
    },
  };
}

function pointCopyText(x) {
  return [
    [x.receiver, x.phone].filter(Boolean).join(' '),
    x.address,
    x.code ? `代号：${x.code}` : '',
  ].filter(Boolean).join('\n');
}

async function editView(type, idRaw) {
  const E = ENT[type];
  if (!E) throw new Error('页面不存在');
  const id = idRaw === 'new' ? null : decodeURIComponent(idRaw);
  const cur = id ? await db.getItem(id) : null;
  if (id && !cur) throw new Error('这条记录不存在了');
  return {
    title: `${cur ? '修改' : '添加'}${E.noun}`,
    back: [`#/settings/list/${type}`, E.listTitle],
    html: `
    <form id="f" class="card form">
      ${E.fields.map((f) => fieldHTML(f, cur?.[f.k], cur || {})).join('')}
      <button class="btn orange big" type="submit">保存</button>
    </form>
    ${cur ? `<div class="card form">
      ${type === 'point' ? '<button type="button" class="btn block" id="copyAll">复制地址+代号</button>' : ''}
      <button type="button" class="btn block" id="toggle">${cur.active === false ? '重新启用' : '停用（不再出现在选项里）'}</button>
      <button type="button" class="btn block danger" id="del">删除</button>
      <small class="hint">已经被记录用过的不能删除，只能停用。<br>创建：${esc(WHO[cur.createdBy] || '')} ${fmtTime(cur.createdAt)}；最后修改：${esc(WHO[cur.updatedBy] || '')} ${fmtTime(cur.updatedAt)}</small>
    </div>` : ''}`,
    bind() {
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const data = readForm(e.target, E.fields);
          const same = (await db.listType(type)).find((x) => x.id !== id && x.name.trim() === data.name);
          if (same) throw new Error(`已经有叫「${data.name}」的${E.noun}了`);
          await db.saveItem({ ...(cur || { type, active: true }), ...data }, await who());
          toast('已保存');
          location.hash = `#/settings/list/${type}`;
        } catch (err) { alert(err.message); }
      });
      if (!cur) return;
      $('#copyAll')?.addEventListener('click', () => copyText(pointCopyText(cur)));
      $('#toggle').addEventListener('click', async () => {
        await db.saveItem({ ...cur, active: cur.active === false }, await who());
        toast(cur.active === false ? '已启用' : '已停用');
        location.hash = `#/settings/list/${type}`;
      });
      $('#del').addEventListener('click', async () => {
        if (await db.isReferenced(cur.id)) return alert('这项已经被记录用过，不能删除。可以点「停用」。');
        if (!confirm(`确定删除「${cur.name}」？`)) return;
        await db.deleteItem(cur.id, await who());
        toast('已删除');
        location.hash = `#/settings/list/${type}`;
      });
    },
  };
}

async function ratesView() {
  const rows = (await db.listType('rate')).sort((a, b) => b.month.localeCompare(a.month));
  const exps = await db.listType('monthExp');
  const curM = monthKey();
  const has = rows.some((r) => r.month === curM);
  return {
    title: '提交本月汇率和支出',
    back: ['#/settings', '设置'],
    html: `
    <p class="note">每月填一个汇率：当月汇回中国汇款汇率的中间值，不用很精确。货款按供应商发出当月、运费按发往巴西当月换算成巴币；以后月份的汇率不影响已经算好的。</p>
    <a class="btn orange big" href="#/settings/rate/${has ? curM : 'new'}">${has ? `修改本月（${curM}）汇率` : `填本月（${curM}）汇率`}</a>
    <span class="label">每月汇率</span>
    ${rows.length ? `<div class="card rows">${rows.map((r) => `
      <a class="row" href="#/settings/rate/${r.month}"><span>${r.month}</span><span class="right">1 巴币 = ${num2(r.rate, 4)} 元 ›</span></a>`).join('')}</div>`
      : '<div class="card empty">还没有汇率</div>'}
    <span class="label">每月支出（月报用）</span>
    <div class="card rows">${[curM, prevMonth(curM)].concat(exps.map((x) => x.month)).filter((x, i, a) => a.indexOf(x) === i).sort().reverse().slice(0, 12).map((m) => {
      const x = exps.find((e) => e.month === m);
      return `<a class="row" href="#/settings/exp/${m}"><span>${m}</span><span class="right">${x ? `总 ${fmtBRL(x.total)} · 中国货 ${fmtBRL(x.china)}` : '还没填'} ›</span></a>`;
    }).join('')}</div>`,
  };
}

async function rateEditView(m) {
  const isNew = m === 'new';
  const cur = isNew ? null : await db.getItem(`rate-${m}`);
  const fields = [
    { k: 'month', label: '月份', type: 'month', req: true },
    { k: 'rate', label: '1 巴币 = ? 人民币', type: 'num', req: true, unit: '元', hint: '例如 1 巴币换 1.30 元，就填 1.30' },
  ];
  return {
    title: cur ? `${m} 汇率` : '填汇率',
    back: ['#/settings/rates', '汇率和支出'],
    html: `
    <form id="f" class="card form">
      ${fieldHTML(fields[0], cur?.month ?? monthKey())}
      ${fieldHTML(fields[1], cur?.rate)}
      <div class="hint" id="inv"></div>
      <button class="btn orange big" type="submit">保存</button>
    </form>
    ${cur ? '<button type="button" class="btn block danger" id="del">删除这个月的汇率</button>' : ''}`,
    bind() {
      const inv = () => {
        const n = parseNum($('#f_rate').value);
        $('#inv').textContent = n > 0 ? `反过来：1 元 = ${num2(1 / n, 4)} 巴币` : '';
      };
      $('#f_rate').addEventListener('input', inv);
      inv();
      if (cur) $('#f_month').disabled = true;
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          if (cur) $('#f_month').disabled = false;
          const d = readForm(e.target, fields);
          if (cur) $('#f_month').disabled = true;
          if (!/^\d{4}-\d{2}$/.test(d.month)) throw new Error('月份格式不对');
          if (!(d.rate > 0)) throw new Error('汇率要大于 0');
          if ((d.rate < 0.3 || d.rate > 5) && !confirm(`1 巴币 = ${d.rate} 元，看起来不太对（是不是填反了？）。仍然保存？`)) return;
          const id = `rate-${d.month}`;
          if (!cur && await db.getItem(id)) throw new Error(`${d.month} 已经有汇率了，请点进去修改`);
          await db.saveItem({ ...(cur || {}), id, type: 'rate', month: d.month, rate: d.rate }, await who());
          toast('已保存');
          location.hash = '#/settings/rates';
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm(`删除 ${m} 的汇率？`)) return;
        await db.deleteItem(cur.id, await who());
        location.hash = '#/settings/rates';
      });
    },
  };
}

async function openingView() {
  const [cur, f] = await Promise.all([db.getKV('opening'), F.loadFlow()]);
  const openList = [
    ...f.openStocks.slice().sort(byCreated).map((s) => `
      <div class="row"><a href="#/settings/openstock/${s.stage}/${encodeURIComponent(s.id)}">${s.stage === 'point' ? `代收点 ${esc(nameOf(f, s.pointId))}` : '巴西库存'} · ${esc(qtyText(f, s.qty))} ›<br><small class="hint">${esc(s.date || '')}${s.note ? ` · ${esc(s.note)}` : ''} · ${s.unitCost && Object.keys(s.qty).every((c) => s.unitCost[c] != null) ? '成本已填' : '成本待填'}</small></a>
        <button type="button" class="btn danger" data-delopen="${esc(s.id)}">删除</button></div>`),
    ...f.shipments.filter((s) => s.opening).sort(byCreated).map((s) => `
      <a class="row" href="#/ship/view/${encodeURIComponent(s.id)}"><span>巴西在途 · ${esc(F.shipName(s, f))} · ${esc(qtyText(f, s.qty))}<br><small class="hint">${esc(s.date || '')} · ${F.SHIP_STATUS[s.status]}</small></span><span class="right">›</span></a>`),
  ];
  const fields = [
    { k: 'date', label: '期初日期', type: 'date', req: true, hint: '从这一天开始用本 App 记账' },
    { k: 'cny', label: '人民币账户现在余额', type: 'num', unit: '元', req: true, allowNeg: true },
    { k: 'debt', label: '现在个人垫资（欠个人资金）', type: 'num', unit: '元', req: true, hint: '按人民币记。没有就填 0' },
  ];
  const today = new Date();
  return {
    title: '期初库存和余额',
    back: ['#/settings', '设置'],
    html: `
    <span class="label">期初余额</span>
    <form id="f" class="card form">
      ${fieldHTML(fields[0], cur?.date ?? `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`)}
      ${fieldHTML(fields[1], cur?.cny)}
      ${fieldHTML(fields[2], cur?.debt)}
      <button class="btn orange big" type="submit">保存</button>
    </form>
    <span class="label">期初库存</span>
    <p class="note">现有的货可以从任意一步录入。录了以后，它们就跟着正常流程往下走。</p>
    <div class="btns">
      <a class="btn" href="#/settings/openstock/point">＋ 代收点库存</a>
      <a class="btn" href="#/sendout/opening">＋ 巴西在途</a>
      <a class="btn" href="#/settings/openstock/brazil">＋ 巴西库存</a>
    </div>
    ${openList.length ? `<div class="card rows">${openList.join('')}</div>` : ''}`,
    bind() {
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const d = readForm(e.target, fields);
          const w = await who();
          await db.setKV('opening', { ...d, updatedAt: new Date().toISOString(), updatedBy: w });
          toast('已保存');
          location.hash = '#/settings';
        } catch (err) { alert(err.message); }
      });
      $$('[data-delopen]').forEach((b) => b.addEventListener('click', async () => {
        const s = f.byId[b.dataset.delopen];
        if (s.stage === 'point') {
          const { alloc } = F.pointLots(f);
          if (Object.values(alloc).some((arr) => arr.some((x) => x.src === s.id))) {
            return alert('这批期初库存已经有货发往巴西了，不能删除。');
          }
        }
        if (!confirm('删除这条期初库存？')) return;
        await db.saveMany([], [s.id], await who());
        toast('已删除');
        render();
      }));
    },
  };
}

// 期初库存：代收点库存 / 巴西库存
async function openStockView(stage, idRaw) {
  if (!['point', 'brazil'].includes(stage)) throw new Error('页面不存在');
  const [f, opening] = await Promise.all([F.loadFlow(), db.getKV('opening')]);
  const cur = idRaw ? f.byId[decodeURIComponent(idRaw)] : null;
  if (idRaw && !cur) throw new Error('这条期初库存不存在了');
  const used = cur && stage === 'point' && Object.values(F.pointLots(f).alloc).some((arr) => arr.some((x) => x.src === cur.id));
  const pts = f.points.filter((x) => x.active !== false).sort(byCreated);
  const cats = sortedCats(f).filter((c) => c.active !== false);
  if (stage === 'point' && !pts.length) {
    return { title: '期初：代收点库存', back: ['#/settings/opening', '期初库存和余额'], html: '<div class="card empty">先在设置里添加代收点</div>' };
  }
  return {
    title: stage === 'point' ? '期初：代收点库存' : '期初：巴西库存',
    sub: stage === 'point' ? '现在已经在代收点的货' : '现在已经在巴西的货',
    back: ['#/settings/opening', '期初库存和余额'],
    html: `
    <form id="f" class="form">
      ${stage === 'point' ? `<span class="label">在哪个代收点</span>${chipGroup('pointId', pts.map((x) => [x.id, x.name]), cur?.pointId ?? (pts.length === 1 ? pts[0].id : ''))}` : ''}
      <span class="label">各大类件数（没有的留空）</span>
      ${qtyGrid(cats, cur?.qty, 'q_', used)}
      ${used ? '<small class="hint warn">这批已经有货发往巴西，件数和代收点不能再改，只能改成本。</small>' : ''}
      <span class="label">${stage === 'point' ? '每件货款（人民币）' : '每件到店成本（巴币，含运费）'}</span>
      ${qtyGrid(cats, cur?.unitCost, 'c_')}
      <small class="hint">成本可以先空着，以后点进来补；补之前成本显示“待定”。</small>
      <label class="field">日期<input type="date" name="date" value="${esc(cur?.date ?? opening?.date ?? today())}"></label>
      <label class="field">备注<input name="note" autocomplete="off" value="${esc(cur?.note ?? '')}"></label>
      <button class="btn orange big" type="submit">保存</button>
    </form>`,
    bind() {
      bindChips();
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const form = e.target;
          const pointId = stage === 'point' ? (used ? cur.pointId : form.pointId.value) : undefined;
          if (stage === 'point' && !pointId) throw new Error('请选代收点');
          const qty = used ? cur.qty : readQty(form, cats);
          if (!F.sumQty(qty)) throw new Error('至少填一个大类的件数');
          const unitCost = readPriceGrid(form, cats, 'c_');
          await db.saveItem({ ...(cur || { type: 'openStock', stage }), pointId, qty, unitCost, date: form.date.value || today(), note: form.note.value.trim() }, await who());
          toast('已保存');
          location.hash = '#/settings/opening';
        } catch (err) { alert(err.message); }
      });
    },
  };
}

async function remindersView() {
  const cur = { ...REMIND_DEF, ...(await db.getKV('reminderDays', {})) };
  const fields = REMIND_FIELDS.map((f) => ({ ...f, type: 'num', req: true }));
  return {
    title: '提醒天数',
    back: ['#/settings', '设置'],
    html: `
    <form id="f" class="card form">
      ${fields.map((f) => fieldHTML(f, cur[f.k])).join('')}
      <button class="btn orange big" type="submit">保存</button>
      <button class="btn block" type="button" id="reset">恢复默认</button>
    </form>
    <p class="note">提醒显示在待处理页，首页待处理卡的数字也会算上。</p>`,
    bind() {
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const d = readForm(e.target, fields);
          for (const f of fields) if (!Number.isInteger(d[f.k]) || d[f.k] < 1) throw new Error(`「${f.label}」要填 1 或以上的整数`);
          await db.setKV('reminderDays', d);
          toast('已保存');
          location.hash = '#/settings';
        } catch (err) { alert(err.message); }
      });
      $('#reset').addEventListener('click', async () => {
        await db.setKV('reminderDays', { ...REMIND_DEF });
        toast('已恢复默认');
        render();
      });
    },
  };
}

// ---------- 备份 ----------
async function doExport() {
  const data = await db.exportAll();
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const name = `mailatu-caigou-backup-${stamp}.json`;
  const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
  let done = false;
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      done = true;
    } catch (err) {
      if (err.name === 'AbortError') return toast('已取消');
    }
  }
  if (!done) {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  await db.setKV('lastBackup', new Date().toISOString());
  toast('已导出。建议存到「文件」App 的固定文件夹');
  render();
}

async function doImport(file) {
  try {
    const data = JSON.parse(await file.text());
    db.validateBackup(data);
    const ok = confirm(`备份时间：${fmtTime(data.exportedAt)}\n资料 ${data.items.length} 条、修改记录 ${data.log.length} 条。\n\n确定用它替换本机全部数据？此操作不能撤销。建议先导出一次当前数据。`);
    if (!ok) return;
    await db.importAll(data);
    toast('已恢复', 2500);
    location.hash = '#/home';
    render();
  } catch (err) {
    alert(`恢复失败：${err instanceof SyntaxError ? '文件内容不是有效的备份' : err.message}\n本机数据没有改动。`);
  }
}

// ---------- 路由 ----------
async function render() {
  const parts = (location.hash.replace(/^#\/?/, '') || 'home').split('/');
  const fn = views[parts[0]] || views.home;
  let v;
  try {
    v = await fn(parts);
  } catch (err) {
    console.error(err);
    v = { title: '出错了', back: ['#/home', '进货物流'], html: `<div class="card empty">${esc(err.message)}</div>` };
  }
  const head = `
    ${v.back ? `<a class="back" href="${v.back[0]}">‹ ${esc(v.back[1])}</a>` : ''}
    <div class="head"><h1>${esc(v.title)}</h1>${v.sub ? `<div class="sub">${esc(v.sub)}</div>` : ''}</div>`;
  $('#main').innerHTML = head + v.html;
  $('#main').classList.toggle('fill', !!v.fill);
  document.title = `${v.title} · Mailatu 采购`;
  const nav = $('#nav');
  nav.hidden = !v.nav;
  document.body.classList.toggle('has-nav', !!v.nav);
  const tab = tabOf[parts[0]] || 'home';
  $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  v.bind?.();
  if (render.lastHash !== location.hash) window.scrollTo(0, 0);
  render.lastHash = location.hash;
}

// ---------- 离线支持（Service Worker：让 App 断网也能打开）----------
function setupSW() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const showUpdate = (w) => {
      const bar = $('#update');
      bar.hidden = false;
      bar.onclick = () => w.postMessage('skipWaiting');
    };
    if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdate(w);
      });
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch((e) => console.warn('SW 注册失败', e));
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
}

async function start() {
  try {
    await seedIfNeeded();
    navigator.storage?.persist?.().catch(() => {});
  } catch (err) {
    $('#main').innerHTML = `<div class="card empty">无法打开本机数据库：${esc(err.message)}<br>如果在无痕浏览模式，请换普通模式。</div>`;
    return;
  }
  $('#importFile').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) doImport(file);
  });
  window.addEventListener('hashchange', render);
  await render();
  setupSW();
}

start();

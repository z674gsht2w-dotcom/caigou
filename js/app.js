import * as db from './db.js';
import * as F from './flow.js';
import * as M from './money.js';
import * as sync from './sync.js';

const VERSION = '1.0.0';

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
// 负数一律红色；不是负数用 pos 给的颜色
const tone = (n, pos) => (n < 0 ? 'c-red' : pos);
const fmtMoney = (n, cur) => (cur === 'BRL' ? fmtBRL(n) : fmtCNY(n));
const pad = (n) => String(n).padStart(2, '0');
const monthKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const fmtTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fmtMD = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}月${d.getDate()}日`; };
// 只有日期的（如 2026-12-01）按手机本地日期算，避免时区差一天；完整时间按实际经过的时间算
const daysSince = (iso) => (!iso ? null : /^\d{4}-\d{2}-\d{2}$/.test(iso) ? daysBetween(iso, today()) : Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));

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
  carrier: {
    noun: '带货人',
    listTitle: '带货人',
    fields: [
      { k: 'name', label: '名字', req: true, hint: '人带发货时直接选这个名字' },
      { k: 'phone', label: '电话', inputmode: 'tel' },
      { k: 'note', label: '备注', type: 'textarea' },
    ],
    sub: (x) => [x.phone, x.note].filter(Boolean).join(' · ') || '人带',
  },
  category: {
    noun: '大类',
    listTitle: '大类、价格和单件重量',
    fields: [
      { k: 'name', label: '名称', req: true },
      { k: 'costPrice', label: '成本价（估算）', type: 'num', unit: 'R$/件', hint: '估算的到店成本。系统算不出实际成本时先用它（标“估”）；订单只填总货款时，也按它的比例拆到各大类' },
      { k: 'salePrice', label: '批发价', type: 'num', unit: 'R$/件', hint: '新建批发销售订单时自动带入，可以改' },
      { k: 'retailPrice', label: '零售价', type: 'num', unit: 'R$/件', hint: '新建零售销售订单时自动带入，可以改' },
      { k: 'unitWeight', label: '单件重量', type: 'num', unit: '克/件', hint: '每类称一次即可。混装运费、到达重量都按它分摊' },
      { k: 'note', label: '备注', type: 'textarea' },
    ],
    sub: (x) => [x.costPrice != null ? `成本(估) R$${num2(x.costPrice)}` : '成本价未填', x.salePrice != null ? `批发 R$${num2(x.salePrice)}` : '批发价未填', x.retailPrice != null ? `零售 R$${num2(x.retailPrice)}` : '零售价未填', x.unitWeight != null ? `${num2(x.unitWeight, 0)} 克/件` : '重量未填', x.note].filter(Boolean).join(' · '),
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

async function who() { return db.getKV('who', 'me'); }

async function seedIfNeeded() {
  if (await db.getKV('seeded')) return;
  const w = await who();
  // 默认项用固定编号，两部手机各自生成也是同一条，同步后不会重复
  for (const [type, rows] of Object.entries(SEED)) {
    for (const [i, r] of rows.entries()) await db.saveItem({ id: `seed-${type}-${i + 1}`, type, active: true, ...r }, w);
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
    input = `<input ${name} inputmode="decimal" autocomplete="off" ${f.money ? 'data-money' : ''} value="${esc(v)}">`;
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

// ---------- 首页数字 ----------
async function stageStats() {
  return F.stats(await F.loadFlow());
}

// ---------- 采购账户（只记数字，不做真实转账）----------
// cnyIn：注入采购资金 {date, amount 注入总额, repay 其中用来还个人垫资的部分}
// brlSpend：巴币开销 {date, brl 换出去的巴币, rate 当时汇率}，只做记录，不换算
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const byDateDesc = (a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || '');

// 账户重置的时间 {cny, brl}：重置后只算这之后新建的记录
async function acctSince() { return (await db.getKV('acctReset')) || {}; }

async function accountState(excludeId = null) {
  const [f, opening, rs] = await Promise.all([F.loadFlow(), db.getKV('opening'), acctSince()]);
  return M.accountState(f, opening, excludeId, rs.cny || null);
}

// 巴币开销的用途（必选）；旧记录没有用途，单独列出来
const BRL_PURPOSE = { goods: '货款充值开销', logistics: '物流开销' };
async function brlState() {
  const [all, rs] = await Promise.all([db.listType('brlSpend'), acctSince()]);
  all.sort(byDateDesc);
  const rows = all.filter((x) => !rs.brl || (x.createdAt || '') >= rs.brl);
  const m = monthKey();
  const r2 = (n) => Math.round(n * 100) / 100;
  const sum = (arr) => r2(arr.reduce((s, x) => s + (x.brl || 0), 0));
  const inM = (x) => (x.date || '').startsWith(m);
  const part = (p) => { const arr = rows.filter((x) => (BRL_PURPOSE[x.purpose] ? x.purpose : '') === p); const mm = arr.filter(inM); return { month: sum(mm), monthN: mm.length, all: sum(arr), n: arr.length }; };
  const month = rows.filter(inM);
  return {
    rows, since: rs.brl || null,
    monthTotal: sum(month), monthCount: month.length, total: sum(rows),
    lastRate: all[0]?.rate ?? null,
    goods: part('goods'), logistics: part('logistics'), none: part(''),
  };
}

// ---------- 页面 ----------
const views = {};
const tabOf = { home: 'home', china: 'china', sale: 'china', brazil: 'brazil', settings: 'settings' };

views.home = async () => {
  const [st, acct, brl] = await Promise.all([stageStats(), accountState(), brlState()]);
  const d = new Date();
  const stat = (href, t, [n, color], s, cls = '') => `<a class="stat ${cls}" href="${href}"><span class="t">${t}</span><span><span class="n ${color}">${n}</span><span class="s">${s}</span></span></a>`;
  // 没有数据时不显示 0，显示一句很淡的话
  const hasCny = acct.hasOpening || acct.cny !== 0 || acct.debt !== 0;
  const big = (n, txt, color, empty) => (n ? [txt, color] : [empty, 'none']);
  const brlCard = (p, label) => {
    const x = brl[p];
    return `<div class="card acct brlcard">
      <a class="brl-main" href="#/acct/brl/${p}"><span class="label">${label} · 本月 ›</span>
        ${x.monthN ? `<span class="acct-n c-red">${fmtBRL(x.month)}</span><span class="s">本月 ${x.monthN} 笔</span>` : '<span class="acct-n none">还没有记录</span><span class="s">点这里看明细</span>'}</a>
      <a class="btn quick" href="#/acct/brl/edit/new/${p}">＋ 记一笔</a></div>`;
  };
  return {
    title: '进货物流',
    smallTitle: true,
    sub: `中国采购 · ${d.getMonth() + 1}月`,
    nav: true,
    fill: true,
    html: `
    <a class="btn orange hero" href="#/order/new">＋ 新建代收点订单</a>
    <div class="grid2">
      ${stat('#/collect', '代收点<i class="emo">🏠</i>', big(st.collect.stockPcs, `${st.collect.stockPcs} 件`, 'c-blue', '无库存'), st.collect.oldOpen ? `另有 ${st.collect.oldOpen} 单旧订单没入库` : '点进去记发货')}
      ${stat('#/transit', '巴西在途<i class="emo">🛫</i>', big(st.transit.batches, `${st.transit.batches} 批`, 'c-blue', '无在途'), st.transit.pcs ? `${st.transit.pcs} 件在路上` : '没有货在路上')}
      ${stat('#/arrival', '巴西到货<i class="emo">🛬</i>', big(st.arrival.toCheck, `${st.arrival.toCheck} 批待核对`, 'c-green', '无待核对'), `巴西库存 ${st.arrival.stockPcs} 件`, 'wide')}
      ${stat('#/pending', '待处理', big(st.todos, `${st.todos} 件事`, 'c-red', '无事件'), '供应商少货、缺货备忘', 'wide')}
    </div>
    <a class="card acct" href="#/acct/cny">
      <span class="label">采购账户 · 人民币余额 ›</span>
      <span class="acct-n ${hasCny ? tone(acct.cny, 'c-blue') : 'none'}">${hasCny ? fmtCNY(acct.cny) : '还没有记录'}</span>
      <div class="kv"><span>个人垫资（还欠）</span><span class="${acct.debt > 0 ? 'c-red' : 'muted'}">${hasCny ? fmtCNY(acct.debt) : '—'}</span></div>
    </a>
    <div class="brl2">${brlCard('goods', '货款充值开销')}${brlCard('logistics', '物流开销')}</div>`,
  };
};

// 人民币账户：注入采购资金
views.acct = async (parts) => {
  if (parts[1] === 'brl') return parts[2] === 'edit' ? brlEditView(parts[3], parts[4]) : brlView(parts[2]);
  if (parts[1] === 'out') return cnyOutEditView(parts[3]);
  if (parts[1] === 'loan') return loanEditView(parts[3]);
  if (parts[2] === 'edit') return cnyEditView(parts[3]);
  const [acct, f, rs] = await Promise.all([accountState(), F.loadFlow(), acctSince()]);
  const moves = M.cnyMoves(f, null, rs.cny || null);
  const groups = {};
  for (const m of moves) (groups[M.monthOf(m.date)] ||= []).push(m);
  return {
    title: '人民币账户',
    sub: '采购资金（只记数字）',
    back: ['#/home', '进货物流'],
    html: `
    <div class="card">
      <span class="label">人民币余额</span>
      <span class="acct-n ${tone(acct.cny, 'c-blue')}">${fmtCNY(acct.cny)}</span>
      <div class="kv"><span>个人垫资（还欠）</span><span class="c-red">${fmtCNY(acct.debt)}</span></div>
      ${rs.cny ? `<small class="hint">${fmtTime(rs.cny)} 重置后从 0 重新算起</small>` : acct.hasOpening ? '' : '<small class="hint warn">还没填期初余额，上面从 0 算起。去 设置 → 期初库存和余额 填写</small>'}
      <button type="button" class="btn" id="resetAcct">重置</button>
    </div>
    <div class="btns">
      <a class="btn orange" href="#/acct/cny/edit/new">＋ 注入采购资金</a>
      <a class="btn" href="#/acct/loan/edit/new">＋ 向个人借入</a>
    </div>
    <a class="btn block" href="#/acct/out/edit/new">－ 手动支出（例如用人民币付物流）</a>
    <small class="hint">货款（下单时付的、供应商账里付的）、人民币运费、供应商退款、巴币换汇充值都会自动记进来。</small>
    ${Object.keys(groups).length ? Object.entries(groups).map(([m, rows]) => `
      <span class="label">${esc(m)} · 进 ${fmtCNY(rows.filter((x) => x.amount > 0).reduce((s, x) => s + x.amount, 0))} · 出 ${fmtCNY(-rows.filter((x) => x.amount < 0).reduce((s, x) => s + x.amount, 0))}</span>
      <div class="card rows">${rows.map((x) => `
        <a class="row" href="${x.href}"${x.bid ? ` data-bid="${esc(x.bid)}"` : x.swid ? ` data-swid="${esc(x.swid)}" data-swauto="${esc(x.auto)}"` : ''}><span>${esc(x.text)}<br><small class="hint">${esc(x.date || '')}</small></span>
          <span class="right ${x.amount > 0 ? 'c-green' : 'c-red'}">${x.amount > 0 ? '+' : ''}${fmtCNY(x.amount)} ›</span></a>`).join('')}</div>`).join('')
      : '<div class="card empty">还没有记录</div>'}
    <span class="hint">每条流水都可以左滑删除，删错了马上点“撤销”。</span>`,
    bind() { $('#resetAcct').addEventListener('click', () => resetAcct('cny')); },
  };
};

// 向个人借入：人民币账户增加，个人垫资增加
async function loanEditView(idRaw) {
  const id = !idRaw || idRaw === 'new' ? null : decodeURIComponent(idRaw);
  const cur = id ? await db.getItem(id) : null;
  if (id && !cur) throw new Error('这条记录不存在了');
  const fields = [
    { k: 'date', label: '日期', type: 'date', req: true },
    { k: 'amount', label: '借入金额', type: 'num', unit: '元', req: true, money: true, hint: '进人民币采购账户，同时个人垫资（欠个人资金）增加' },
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
          go('#/acct/cny');
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这条借入记录？余额和个人垫资会跟着改回去。')) return;
        await db.deleteItem(cur.id, await who());
        go('#/acct/cny');
      });
    },
  };
}

// 手动支出：人民币账户减少（例如物流用人民币付）
async function cnyOutEditView(idRaw) {
  const id = !idRaw || idRaw === 'new' ? null : decodeURIComponent(idRaw);
  const cur = id ? await db.getItem(id) : null;
  if (id && !cur) throw new Error('这条记录不存在了');
  const fields = [
    { k: 'amount', label: '支出金额', type: 'num', unit: '元', req: true, money: true, hint: '从人民币采购账户扣' },
    { k: 'note', label: '备注', hint: '例如：快递小包运费' },
    { k: 'date', label: '日期', type: 'date', req: true },
  ];
  return {
    title: cur ? '修改手动支出' : '手动支出',
    back: ['#/acct/cny', '人民币账户'],
    html: `
    <form id="f" class="card form">
      ${fieldHTML(fields[0], cur?.amount)}
      ${fieldHTML(fields[1], cur?.note)}
      ${fieldHTML(fields[2], cur?.date ?? today())}
      <button class="btn orange big" type="submit">保存</button>
    </form>
    ${cur ? `<button type="button" class="btn block danger" id="del">删除这条记录</button>` : ''}`,
    bind() {
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const d = readForm(e.target, fields);
          if (!(d.amount > 0)) throw new Error('支出金额要大于 0');
          await db.saveItem({ ...(cur || { type: 'cnyOut' }), ...d }, await who());
          toast('已保存，人民币余额已减少');
          go('#/acct/cny');
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这条支出？人民币余额会改回去。')) return;
        await db.deleteItem(cur.id, await who());
        go('#/acct/cny');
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
    { k: 'amount', label: '注入金额', type: 'num', unit: '元', req: true, money: true },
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
          go('#/acct/cny');
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这条注入记录？余额和个人垫资会跟着改回去。')) return;
        await db.deleteItem(cur.id, await who());
        go('#/acct/cny');
      });
    },
  };
}

// 巴币开销：货款充值开销（巴币换人民币）和物流开销分开看、分开记
async function brlView(pRaw) {
  const p = BRL_PURPOSE[pRaw] ? pRaw : null;
  const b = await brlState();
  const rows = p ? b.rows.filter((x) => x.purpose === p) : b.rows;
  const groups = {};
  for (const x of rows) (groups[(x.date || '').slice(0, 7)] ||= []).push(x);
  const part = p ? b[p] : null;
  return {
    title: p ? BRL_PURPOSE[p] : '巴币开销（全部）',
    sub: p === 'goods' ? '巴币换成人民币的开销' : p ? '用巴币付的物流费' : '两种开销合在一起看',
    back: ['#/home', '进货物流'],
    html: `
    <div class="card">
      <span class="label">本月${b.since ? ` · ${fmtTime(b.since)} 重置后` : ''}</span>
      ${p ? `${part.monthN ? `<span class="acct-n c-red">${fmtBRL(part.month)}</span>` : '<span class="acct-n none">本月还没有记录</span>'}
        <div class="kv"><span>全部合计</span><span class="${part.all ? 'c-red' : 'muted'}">${fmtBRL(part.all)}</span></div>`
        : `<div class="kv"><span>${BRL_PURPOSE.goods}</span><span class="c-red">${fmtBRL(b.goods.month)} / ${fmtBRL(b.goods.all)}</span></div>
      <div class="kv"><span>${BRL_PURPOSE.logistics}</span><span class="c-red">${fmtBRL(b.logistics.month)} / ${fmtBRL(b.logistics.all)}</span></div>
      ${b.none.n ? `<div class="kv"><span class="c-red">未选用途（${b.none.n} 条旧记录）</span><span class="c-red">${fmtBRL(b.none.month)} / ${fmtBRL(b.none.all)}</span></div>` : ''}`}
      <button type="button" class="btn" id="resetAcct">重置巴币开销</button>
    </div>
    ${p ? `<a class="btn orange big" href="#/acct/brl/edit/new/${p}">＋ 记一笔</a>` : ''}
    ${Object.keys(groups).length ? Object.entries(groups).map(([m, list]) => `
      <span class="label">${m} · 合计 ${fmtBRL(list.reduce((s, x) => s + (x.brl || 0), 0))}</span>
      <div class="card rows">${list.map((x) => `
        <a class="row" href="#/acct/brl/edit/${encodeURIComponent(x.id)}" data-bid="${esc(x.id)}">
          <span>${esc((x.date || '').slice(5).replace('-', '/'))}${p ? '' : ` · ${BRL_PURPOSE[x.purpose] ? esc(BRL_PURPOSE[x.purpose]) : '<span class="c-red">未选用途</span>'}`}${x.note ? ` · ${esc(x.note)}` : ''}
          ${x.purpose === 'goods' && x.cny ? `<br><small class="hint">换回 ${fmtCNY(x.cny)}${x.linkedCnyIn ? ' · 已充值到人民币账户' : ''}</small>` : ''}</span>
          <span class="right c-red">${fmtBRL(x.brl)} ›</span>
        </a>`).join('')}</div>`).join('') + '<span class="hint">左滑可以删除，删错了马上点“撤销”。</span>' : '<div class="card empty">还没有记录</div>'}`,
    bind() { $('#resetAcct').addEventListener('click', () => resetAcct('brl')); },
  };
}

// 新建 / 修改巴币开销。货款充值：巴币在上、换回的人民币在下，保存时问要不要充值到人民币账户
async function brlEditView(idRaw, pRaw) {
  const id = !idRaw || idRaw === 'new' ? null : decodeURIComponent(idRaw);
  const cur = id ? await db.getItem(id) : null;
  if (id && !cur) throw new Error('这条记录不存在了');
  const p0 = cur ? cur.purpose : pRaw;
  const pick = !BRL_PURPOSE[p0]; // 旧记录没选用途，或者没说是哪一种
  const F2 = {
    brl: { k: 'brl', label: '巴币金额', type: 'num', unit: 'R$', req: true, money: true },
    cny: { k: 'cny', label: '换回的人民币金额', type: 'num', unit: '元', money: true },
    note: { k: 'note', label: '备注' },
    date: { k: 'date', label: '日期', type: 'date', req: true },
  };
  const back = BRL_PURPOSE[p0] ? `#/acct/brl/${p0}` : '#/acct/brl';
  return {
    title: cur ? `修改${BRL_PURPOSE[p0] || '巴币开销'}` : `记一笔${BRL_PURPOSE[p0] || '巴币开销'}`,
    back: [back, BRL_PURPOSE[p0] || '巴币开销'],
    html: `
    <form id="f" class="card form">
      ${pick ? `<div class="field"><span>开销用途 <b class="req">*</b></span>${chipGroup('purpose', Object.entries(BRL_PURPOSE), '')}</div>` : `<input type="hidden" name="purpose" value="${esc(p0)}">`}
      ${fieldHTML(F2.brl, cur?.brl)}
      <div id="cnyBox" ${p0 === 'goods' ? '' : 'hidden'}>${fieldHTML(F2.cny, cur?.cny)}</div>
      ${fieldHTML(F2.note, cur?.note)}
      ${fieldHTML(F2.date, cur?.date ?? today())}
      <button class="btn orange big" type="submit">保存</button>
    </form>
    ${cur ? `<button type="button" class="btn block danger" id="del">删除这条记录</button>
      <small class="hint">创建：${esc(WHO[cur.createdBy] || '')} ${fmtTime(cur.createdAt)}；最后修改：${esc(WHO[cur.updatedBy] || '')} ${fmtTime(cur.updatedAt)}</small>` : ''}`,
    bind() {
      bindChips();
      $('[data-group="purpose"]')?.addEventListener('chipchange', (e) => { $('#cnyBox').hidden = e.detail !== 'goods'; });
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const d = readForm(e.target, [F2.brl, F2.cny, F2.note, F2.date]);
          const p = e.target.purpose.value;
          if (!BRL_PURPOSE[p]) throw new Error('请选开销用途：货款充值开销 或 物流开销');
          if (!(d.brl > 0)) throw new Error('巴币金额要大于 0');
          const w = await who();
          const keepAt = cur?.at && cur.at.slice(0, 10) === d.date;
          const item = { ...(cur || { type: 'brlSpend' }), ...d, purpose: p, at: keepAt ? cur.at : `${d.date}T12:00:00` };
          item.id = item.id || db.uid('brlSpend');
          const linked = cur?.linkedCnyIn ? await db.getItem(cur.linkedCnyIn) : null;
          if (p === 'goods') {
            if (!(d.cny > 0)) throw new Error('请填换回的人民币金额');
            item.rate = Math.round((d.cny / d.brl) * 10000) / 10000;
            if (linked) {
              // 已经充值过：人民币那笔跟着改
              await db.saveMany([item, { ...linked, amount: d.cny, date: d.date }], [], w);
            } else if (!cur?.cnyAsked) {
              const ans = await askChoice('是否充值到人民币账户？', `选“是”：人民币账户同时记一笔注入 ${fmtCNY(d.cny)}。选“否”：只保存这笔开销。`, '是，充值到人民币账户', '否，只保存开销');
              if (ans == null) return;
              if (ans) {
                const cid = db.uid('cnyIn');
                await db.saveMany([{ ...item, linkedCnyIn: cid, cnyAsked: true }, { id: cid, type: 'cnyIn', date: d.date, amount: d.cny, repay: 0, note: '巴币换汇充值', fromBrl: item.id }], [], w);
              } else {
                await db.saveItem({ ...item, cnyAsked: true }, w);
              }
            } else {
              await db.saveItem(item, w);
            }
          } else {
            item.cny = null;
            item.rate = null;
            // 改成物流开销了：原来连着的人民币注入一起删掉
            if (linked) await db.saveMany([{ ...item, linkedCnyIn: null }], [linked.id], w);
            else await db.saveItem(item, w);
          }
          toast('已保存');
          go(`#/acct/brl/${p}`);
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm(`删除这条巴币开销？${cur.linkedCnyIn ? '\n连着的那笔人民币充值也会一起删掉。' : ''}`)) return;
        await db.saveMany([], [cur.id, cur.linkedCnyIn].filter(Boolean), await who());
        go(back);
      });
    },
  };
}

// 两个按钮的选择框：是 → true，否 → false，点空白处 → null（什么都不做）
function askChoice(title, msg, yesText, noText) {
  return new Promise((resolve) => {
    const m = document.createElement('div');
    m.className = 'sh-modal';
    m.innerHTML = `<div class="sh-sheet form"><div class="sh-handle"></div><h2>${esc(title)}</h2>
      <span class="hint">${esc(msg)}</span>
      <button class="btn orange big" type="button" data-a="1">${esc(yesText)}</button>
      <button class="btn block" type="button" data-a="0">${esc(noText)}</button></div>`;
    const close = (v) => { if (m.parentNode) m.parentNode.removeChild(m); resolve(v); };
    m.addEventListener('click', (e) => {
      if (e.target === m) return close(null);
      const b = e.target.closest('[data-a]');
      if (b) close(b.dataset.a === '1');
    });
    document.body.appendChild(m);
  });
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

// 下拉选择（手机上弹出系统菜单，当前项带勾）；addType：最后一项“＋ 添加……”，新增的同时存进设置
// 没有指定选哪个时，默认带上一次选的（只记在本机）
const lastPick = (name) => { try { return localStorage.getItem(`pick:${name}`) || ''; } catch { return ''; } };
function chipGroup(name, opts, sel, addType, remember = true) {
  let auto = false;
  if (remember && (sel == null || sel === '')) {
    const last = lastPick(name);
    if (last && opts.some(([v]) => v === last)) { sel = last; auto = true; }
  }
  const noun = addType ? ENT[addType].noun : '';
  return `<div class="dd" data-group="${name}" ${addType ? `data-add="${addType}"` : ''}><select name="${name}" ${auto ? 'data-auto="1"' : ''}>
    <option value="" disabled hidden ${sel ? '' : 'selected'}>请选择${esc(noun)}</option>
    ${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(l)}</option>`).join('')}
    ${addType ? `<option value="__add">＋ 添加${esc(noun)}……</option>` : ''}
  </select></div>`;
}

// 在选择框里直接新增一项（只填名称，其余以后在设置里补）；同名的直接用原来那项
async function quickAdd(type, f) {
  const E = ENT[type];
  const name = (prompt(`新${E.noun}的名称\n（会同时存进 设置 → ${E.listTitle}，其他信息以后再补）`) || '').trim();
  if (!name) return null;
  const same = (await db.listType(type)).find((x) => x.name.trim() === name);
  let item = same;
  if (!same || same.active === false) {
    const def = {};
    for (const fd of E.fields) { const d = typeof fd.def === 'function' ? fd.def({}) : fd.def; if (d != null) def[fd.k] = d; }
    item = await db.saveItem(same ? { ...same, active: true } : { type, active: true, ...def, name }, await who());
    toast(`已添加${E.noun}「${name}」，设置里也有了`);
  }
  if (f) {
    f.byId[item.id] = item;
    const list = { supplier: f.suppliers, point: f.points, channel: f.channels, category: f.categories }[type];
    if (list && !list.some((x) => x.id === item.id)) list.push(item);
  }
  return item;
}

function bindChips(root = document, f = null) {
  $$('[data-group]', root).forEach((g) => {
    const s = g.querySelector('select');
    if (!s || s.dataset.bound) return;
    s.dataset.bound = '1';
    let prev = s.value;
    s.addEventListener('change', async () => {
      if (s.value === '__add') {
        s.value = prev;
        const item = await quickAdd(g.dataset.add, f);
        if (!item) return;
        if (!s.querySelector(`option[value="${CSS.escape(item.id)}"]`)) s.insertBefore(new Option(item.name, item.id), s.querySelector('option[value="__add"]'));
        s.value = item.id;
      }
      prev = s.value;
      try { localStorage.setItem(`pick:${g.dataset.group}`, s.value); } catch { /* 存不了就算了 */ }
      g.dispatchEvent(new CustomEvent('chipchange', { detail: s.value }));
    });
    // 默认带上次选的：让页面跟着更新（例如渠道带出每公斤金额）
    if (s.dataset.auto) setTimeout(() => g.dispatchEvent(new CustomEvent('chipchange', { detail: s.value })), 0);
  });
}

function setChip(name, value) {
  const s = $(`[data-group="${name}"] select`);
  if (s) s.value = value ?? '';
}

const qtyCell = (c, prefix, val = '', disabled = false) => `<label class="field">${esc(c.name)}
    <input name="${prefix}${c.id}" inputmode="numeric" autocomplete="off" value="${val}" ${disabled ? 'disabled' : ''}></label>`;
function qtyGrid(cats, vals = {}, prefix = 'q_', disabled = false, addable = false) {
  return `<div class="grid3" ${addable ? 'data-qtygrid="1"' : ''}>${cats.map((c) => qtyCell(c, prefix, vals?.[c.id] ?? '', disabled)).join('')}</div>
    ${addable && !disabled ? '<div class="chips"><button type="button" class="chip add" data-addcat="1">＋ 添加大类</button></div>' : ''}`;
}

// 件数表下面的“＋ 添加大类”：存进设置，并在表里多一格
function bindAddCat(cats, f, prefix = 'q_') {
  $('[data-addcat]')?.addEventListener('click', async () => {
    const c = await quickAdd('category', f);
    if (!c) return;
    if (!cats.some((x) => x.id === c.id)) cats.push(c);
    const grid = $('[data-qtygrid]');
    if (!grid.querySelector(`[name="${prefix}${c.id}"]`)) grid.insertAdjacentHTML('beforeend', qtyCell(c, prefix));
    grid.querySelector(`[name="${prefix}${c.id}"]`).focus();
  });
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

// ---------- 订单图片：压缩后存在本机 ----------
// 每张图压到 100KB 以内（base64 文本约 136000 个字符）：从大到小依次试，直到够小
const IMG_MAX_CHARS = 136000;
const IMG_STEPS = [[1280, 0.8], [1280, 0.65], [1024, 0.7], [1024, 0.55], [800, 0.6], [800, 0.45], [640, 0.5], [640, 0.35]];
async function compressImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('这张图片打不开'));
      i.src = url;
    });
    let out = '';
    for (const [max, q] of IMG_STEPS) {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      out = c.toDataURL('image/jpeg', q);
      if (out.length <= IMG_MAX_CHARS) break;
    }
    return out;
  } finally { URL.revokeObjectURL(url); }
}

function imagePicker() {
  return `<div class="field"><span>图片</span>
        <div class="thumbs" id="thumbs"></div>
        <label class="btn filebtn">＋ 添加图片（拍照或从相册选）<input type="file" accept="image/*" multiple id="imgIn"></label>
      </div>`;
}

// 详情页里的图片：点开看大图，大图下面可以删除
function imagesCard(note, imgs) {
  if (!note && !imgs.length) return '';
  return `<div class="card">
      <span class="label">备注</span>
      ${note ? `<div class="item-sub" style="color:var(--text)">${esc(note)}</div>` : ''}
      ${imgs.length ? `<div class="thumbs">${imgs.map((x) => `<div class="thumb"><img src="${x.data}" alt="图片" data-imgid="${esc(x.id)}"></div>`).join('')}</div>` : ''}
    </div>`;
}
function bindImagesCard() {
  $$('[data-imgid]').forEach((im) => im.addEventListener('click', () => showImage(im.src, async () => {
    if (!confirm('删除这张图片？')) return false;
    await db.saveMany([], [im.dataset.imgid], await who());
    toast('图片已删除');
    render();
    return true;
  })));
}

function bindImages(existing, max = 0) {
  const state = { keep: existing.slice(), added: [], dropped: [] };
  const box = $('#thumbs');
  const draw = () => {
    box.innerHTML = [
      ...state.keep.map((x) => `<div class="thumb"><img src="${x.data}" alt="订单图片"><button type="button" aria-label="删除图片" data-rmid="${esc(x.id)}">×</button></div>`),
      ...state.added.map((d, i) => `<div class="thumb"><img src="${d}" alt="订单图片"><button type="button" aria-label="删除图片" data-rmnew="${i}">×</button></div>`),
    ].join('');
  };
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b?.dataset.rmid) { state.dropped.push(b.dataset.rmid); state.keep = state.keep.filter((x) => x.id !== b.dataset.rmid); draw(); }
    else if (b?.dataset.rmnew) { state.added.splice(Number(b.dataset.rmnew), 1); draw(); }
    else if (e.target.tagName === 'IMG') showImage(e.target.src);
  });
  $('#imgIn').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    for (const file of files) {
      if (max && state.keep.length + state.added.length >= max) { alert(`最多 ${max} 张图片`); break; }
      try { state.added.push(await compressImage(file)); } catch (err) { alert(err.message); }
    }
    draw();
  });
  draw();
  return state;
}

function showImage(src, onDelete) {
  const v = document.createElement('div');
  v.className = 'viewer';
  v.innerHTML = `<img src="${src}" alt="大图"><span>点空白处关闭</span>${onDelete ? '<button type="button" class="btn danger-fill" id="imgDel">删除这张图片</button>' : ''}`;
  const close = () => v.parentNode && v.parentNode.removeChild(v);
  v.addEventListener('click', async (e) => {
    if (e.target.id === 'imgDel') { if (await onDelete()) close(); return; }
    close();
  });
  document.body.appendChild(v);
}

// ---------- 订单货款：已付款 / 未付款 ----------
// 货款：两张并排小卡“已付款 / 未付款”（人民币）。
// 已付款：马上出现金额框（从人民币账户扣）；未付款：先显示“待定”，再点一下才出现金额框。
function payBlock(cur) {
  const pay = cur?.pay || '';
  const amt = cur?.amount ?? null;
  return `
      <input type="hidden" name="pay" value="${pay}">
      <div class="paycards">
        <button type="button" class="paycard ${pay === 'paid' ? 'on' : ''}" data-pay="paid">
          <span class="pc-t c-green">已付款</span>
          <span class="pc-v" id="paidVal">${pay === 'paid' && amt != null ? fmtCNY(amt) : '点这里填金额'}</span></button>
        <button type="button" class="paycard ${pay === 'unpaid' ? 'on' : ''}" data-pay="unpaid">
          <span class="pc-t c-red">未付款</span>
          <span class="pc-v">未付金额 <b class="c-red" id="unpaidVal">${pay === 'unpaid' && amt != null ? fmtCNY(amt) : '待定'}</b></span></button>
      </div>
      <div class="card form" id="paidBox" ${pay === 'paid' ? '' : 'hidden'}>
        <label class="field">付了多少（人民币，从人民币账户扣）
          <span class="inrow"><input id="paidAmt" data-money inputmode="decimal" autocomplete="off" value="${pay === 'paid' ? amt ?? '' : ''}"><span class="unit">元</span></span></label>
        <span class="label">付款方式</span>
        ${chipGroup('payMethod', Object.entries(M.PAY_METHOD), cur?.payMethod ?? '')}
      </div>
      <div class="card form" id="unpaidBox" ${pay === 'unpaid' && amt != null ? '' : 'hidden'}>
        <label class="field">未付金额（人民币）
          <span class="inrow"><input id="unpaidAmt" data-money inputmode="decimal" autocomplete="off" value="${pay === 'unpaid' ? amt ?? '' : ''}"><span class="unit">元</span></span></label>
        <button type="button" class="btn" id="backTbd">改回待定</button>
      </div>`;
}

function bindPay(f, cur) {
  const form = $('#f');
  const paidAmt = $('#paidAmt');
  const unpaidAmt = $('#unpaidAmt');
  const show = () => {
    const pay = form.pay.value;
    $$('.paycard').forEach((b) => b.classList.toggle('on', b.dataset.pay === pay));
    $('#paidBox').hidden = pay !== 'paid';
    if (pay !== 'unpaid') $('#unpaidBox').hidden = true;
    const p = parseNum(paidAmt.value);
    $('#paidVal').textContent = p > 0 ? fmtCNY(p) : '点这里填金额';
    const u = parseNum(unpaidAmt.value);
    $('#unpaidVal').textContent = !$('#unpaidBox').hidden && u >= 0 && u != null ? fmtCNY(u) : '待定';
  };
  $$('.paycard').forEach((b) => b.addEventListener('click', () => {
    const was = form.pay.value;
    form.pay.value = b.dataset.pay;
    if (b.dataset.pay === 'paid') {
      const sup = f.byId[form.supplierId.value];
      if (!form.payMethod.value) setChip('payMethod', sup?.payMethod || 'wechat');
      show();
      paidAmt.focus();
    } else if (was === 'unpaid') {
      // 已经是“未付款”（显示待定），再点一下才出现金额框
      $('#unpaidBox').hidden = false;
      show();
      unpaidAmt.focus();
    } else {
      show();
    }
  }));
  $('#backTbd').addEventListener('click', () => { unpaidAmt.value = ''; $('#unpaidBox').hidden = true; show(); });
  paidAmt.addEventListener('input', show);
  unpaidAmt.addEventListener('input', show);
  return {
    read() {
      const pay = form.pay.value;
      if (!pay) throw new Error('请选货款：已付款 或 未付款');
      // 按各类单价算的功能已取消；金额没改的旧订单保留原来的每类单价
      const keepUnit = (n) => (cur && cur.amount === n ? cur.unitCost ?? null : null);
      if (pay === 'paid') {
        const n = parseNum(paidAmt.value);
        if (!(n > 0)) throw new Error('请填付了多少钱');
        if (!form.payMethod.value) throw new Error('请选付款方式');
        return { pay, amount: n, paid: n, payMethod: form.payMethod.value, unitCost: keepUnit(n) };
      }
      const n = $('#unpaidBox').hidden ? null : parseNum(unpaidAmt.value);
      if (Number.isNaN(n) || (n != null && n < 0)) throw new Error('未付金额不对');
      return { pay, amount: n, paid: 0, payMethod: null, unitCost: keepUnit(n) };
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
  // 货到代收点才录入，保存就入库；已经有货发往巴西、或有旧的少货记录的，件数不能再改
  const used = cur && Object.values(F.pointLots(f).alloc).some((a) => a.some((x) => x.src === cur.id));
  const locked = cur?.status === 'done' && (used || !!cur.shortageId || JSON.stringify(cur.received || {}) !== JSON.stringify(cur.qty || {}));
  return {
    title: cur ? '修改代收点订单' : '新建代收点订单',
    sub: '货到代收点后录入，保存后直接进代收点库存',
    back,
    html: `
    <form id="f" class="form orderform">
      <div class="steps" id="steps">${['供应商', '代收点', '数量', '备注', '货款'].map((t, i) => `<button type="button" data-step="${i + 1}"><b>${i + 1}</b>${t}</button>`).join('')}</div>
      <span class="label" id="st1">供应商</span>
      ${chipGroup('supplierId', sups.map((s) => [s.id, s.name]), cur?.supplierId ?? '', 'supplier', !!cur)}
      <span class="label" id="st2">代收点</span>
      ${chipGroup('pointId', pts.map((x) => [x.id, x.name]), cur?.pointId ?? '', 'point', !!cur)}
      <span class="label" id="st3">数量（各大类，没有的留空）</span>
      ${qtyGrid(cats, cur?.qty, 'q_', locked, true)}
      ${locked ? '<small class="hint warn">这单的货已经有一部分发往巴西了（或有旧的少货记录），数量不能再改。</small>' : ''}
      <div class="card form" id="st4">
        <label class="field">备注<textarea name="note" rows="3">${esc(cur?.note ?? '')}</textarea></label>
        <div class="thumbs" id="thumbs"></div>
        <label class="btn filebtn">📷 上传图片（拍照或从相册选，最多 5 张）<input type="file" accept="image/*" multiple id="imgIn"></label>
        <div class="grid2">
          <label class="field">到货日期<input type="date" name="date" value="${esc(cur?.date ?? today())}"></label>
          <label class="field">运单号（选填）<input name="tracking" autocomplete="off" value="${esc(cur?.tracking ?? '')}"></label>
        </div>
      </div>
      <div id="st5" class="form">${cur?.resendOf ? '<span class="hint">这是补发的快递，不重复算货款（按原订单的单价算成本）。</span>' : payBlock(cur)}</div>
      <button class="btn orange big" type="submit">${cur ? '保存修改' : '保存，入代收点库存'}</button>
    </form>`,
    bind() {
      bindChips(document, f);
      bindAddCat(cats, f);
      const payUI = cur?.resendOf ? null : bindPay(f, cur);
      const imgs = bindImages(f.items.filter((x) => x.type === 'image' && cur && x.orderId === cur.id), 5);
      // 顶部进度：1 供应商 / 2 代收点 / 3 数量 / 4 备注 / 5 货款，填好的打勾，点一下跳过去
      const stepUI = () => {
        const form = $('#f');
        let qtyOk = locked;
        try { qtyOk = qtyOk || F.sumQty(readQty(form, cats)) > 0; } catch { /* 还没填对 */ }
        const done = [!!form.supplierId.value, !!form.pointId.value, qtyOk, !!form.note.value.trim() || imgs.keep.length + imgs.added.length > 0, !!cur?.resendOf || !!form.pay?.value];
        const now = done.indexOf(false);
        $$('#steps [data-step]').forEach((b, i) => { b.classList.toggle('done', done[i]); b.classList.toggle('now', i === now); });
      };
      ['input', 'change'].forEach((ev) => $('#f').addEventListener(ev, stepUI));
      $('#f').addEventListener('click', () => setTimeout(stepUI, 0));
      $$('#steps [data-step]').forEach((b) => b.addEventListener('click', () => $(`#st${b.dataset.step}`).scrollIntoView({ block: 'start', behavior: 'smooth' })));
      stepUI();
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
          if (!date) throw new Error('请填到货日期');
          const qty = locked ? cur.qty : readQty(form, cats);
          if (!F.sumQty(qty)) throw new Error('至少填一个大类的件数');
          if (tracking) {
            const dup = f.orders.find((o) => o.id !== id && o.tracking === tracking);
            if (dup && !confirm(`单号 ${tracking} 已经记过（${nameOf(f, dup.supplierId)}，${dup.date}）。仍然保存？`)) return;
          }
          const data = { supplierId, pointId, tracking, date, qty, note: form.note.value.trim(), ...(payUI ? payUI.read(qty) : {}) };
          // 新流程：保存就入代收点库存；能改数量的已入库订单，入库数量跟着改
          if (!cur) Object.assign(data, { status: 'done', checkedAt: nowISO(), received: { ...qty } });
          else if (cur.status === 'done' && !locked) data.received = { ...qty };
          const oid = cur?.id || db.uid('order');
          const [saved] = await db.saveMany([
            cur ? { ...cur, ...data } : { id: oid, type: 'order', ...data },
            ...imgs.added.map((d) => ({ type: 'image', orderId: oid, data: d })),
          ], imgs.dropped, await who());
          toast(cur ? '已保存修改' : '已入代收点库存');
          go(cur ? `#/order/view/${encodeURIComponent(saved.id)}` : '#/collect');
        } catch (err) { alert(err.message); }
      });
    },
  };
}

// ---------- 快递在途 ----------
views.courier = async () => {
  const f = await F.loadFlow();
  const list = f.orders.filter((o) => o.status === 'transit').sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  const card = (o) => `
    <div class="item" data-bid="${esc(o.id)}">
      <a class="item-title" href="#/order/view/${encodeURIComponent(o.id)}">
        <span>${esc(nameOf(f, o.supplierId))}${o.resendOf ? ' <span class="tag orange">补发</span>' : ''}</span>
        <span class="tag">${esc(nameOf(f, o.pointId))}</span></a>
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

// ---------- 代收点：只看库存（核对数量这一步取消了：货到了直接新建代收点订单入库）----------
views.collect = async () => {
  const f = await F.loadFlow();
  const stock = F.pointStock(f);
  // 只显示有库存的代收点；库存为 0 的不显示
  const pts = f.points.filter((p) => F.sumQty(stock[p.id]) > 0).sort(byCreated);
  const old = f.orders.filter((o) => o.status !== 'done').sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  const oldCard = (o) => `
    <div class="item" data-bid="${esc(o.id)}">
      <a class="item-title" href="#/order/view/${encodeURIComponent(o.id)}">
        <span>${esc(nameOf(f, o.supplierId))} ➡️ ${esc(nameOf(f, o.pointId))}</span><span class="tag">${o.status === 'transit' ? '快递在途' : '待核对'}</span></a>
      <div class="item-sub">${esc(qtyText(f, o.qty))}${o.tracking ? ` · ${esc(o.tracking)}` : ''} · ${esc(o.date || '')}</div>
      <button type="button" class="btn orange block" data-ok="${esc(o.id)}">按这个数量入库</button>
    </div>`;
  return {
    title: '代收点 🏠',
    sub: '代收点库存',
    back: ['#/home', '进货物流'],
    html: `
    ${pts.length ? `<div class="card rows">${pts.map((p) => `
      <a class="row" href="#/sendout/${encodeURIComponent(p.id)}" data-swid="pt:${esc(p.id)}"><span class="muted">${esc(p.name)} ›</span><span><b>${esc(qtyText(f, stock[p.id]))}</b></span></a>`).join('')}</div>
      <span class="hint">点代收点的名字，记一次发货</span>` : '<div class="card empty">还没有代收点库存</div>'}
    ${old.length ? `<span class="label">以前还没入库的订单（旧流程留下的，入库或删除后就不再显示）</span>${old.map(oldCard).join('')}` : ''}`,
    bind() {
      $$('[data-ok]').forEach((b) => b.addEventListener('click', async () => {
        const o = f.byId[b.dataset.ok];
        await db.saveItem({ ...o, status: 'done', checkedAt: nowISO(), received: { ...o.qty } }, await who());
        toast('已入代收点库存');
        render();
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
    sub: `${p.name}`,
    back: ['#/collect', '代收点'],
    html: `
    <div class="card">
      <span class="label">现有库存</span>
      <span class="acct-n">${n} 件</span>
      ${sortedCats(f).filter((c) => stock[c.id] && c.active !== false).map((c) => `<div class="kv"><span>${esc(c.name)}</span><span>${stock[c.id]} 件</span></div>`).join('')}
      ${sortedCats(f).some((c) => stock[c.id] && c.active === false) ? `<small class="hint">另有已停用的大类：${esc(sortedCats(f).filter((c) => stock[c.id] && c.active === false).map((c) => `${c.name} ${stock[c.id]} 件`).join('、'))}</small>` : ''}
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
  // 设置里停用的大类不出现（这批货原来用过的除外）
  const cats = sortedCats(f).filter((c) => (c.active !== false && (isOpening || stock[c.id] > 0)) || cur?.qty?.[c.id]);
  const offStock = isOpening ? [] : sortedCats(f).filter((c) => c.active === false && stock[c.id] > 0 && !cur?.qty?.[c.id]);
  const locked = cur?.status === 'done';
  const pts = f.points.filter((x) => x.active !== false || x.id === pid).sort(byCreated);
  const back = cur ? [`#/ship/view/${encodeURIComponent(cur.id)}`, '这批货'] : isOpening ? ['#/settings/opening', '期初库存和余额'] : [`#/sendout/${encodeURIComponent(pid)}`, '发往巴西'];
  const stockCard = '';
  const stockText = isOpening ? '' : sortedCats(f).filter((c) => stock[c.id] && c.active !== false).map((c) => `${c.name} ${stock[c.id]}`).join(' · ');
  if (!isOpening && !cur && !cats.length) {
    return { title: '发往巴西', sub: `从 ${p.name} 发出`, back, html: `${stockCard}<div class="card empty">这个代收点现在没有库存可以发</div>` };
  }
  if (!chans.length) {
    return { title: '发往巴西', back, html: '<div class="card empty">先在设置里添加发货渠道</div><a class="btn orange big" href="#/settings/list/channel">去添加</a>' };
  }
  const ch0 = cur ? f.byId[cur.channelId] : null;
  // 运费结算方式：按公斤 / 直接输入运费，默认用上次选的
  const frMode0 = cur ? cur.freightMode || 'kg' : lastPick('freightMode') || 'kg';
  const transitDaysField = cur?.status === 'done' && M.isExpressChannel(ch0)
    ? `<label class="field">实际物流天数<input name="transitDays" inputmode="numeric" autocomplete="off" value="${cur.transitDays ?? ''}"></label>` : '';
  return {
    title: cur ? '修改这批货' : isOpening ? '期初：巴西在途' : '新建订单',
    sub: isOpening ? '已经在路上的货' : `从 ${p.name} 发往巴西`,
    back,
    html: `
    ${stockCard}
    <form id="f" class="form">
      ${isOpening ? `<span class="label">从哪个代收点发出</span>${chipGroup('pointId', pts.map((x) => [x.id, x.name]), pid ?? (pts.length === 1 ? pts[0].id : ''), 'point')}` : ''}
      <span class="label">发往巴西的渠道</span>
      ${chipGroup('channelId', chans.map((c) => [c.id, c.name]), cur?.channelId ?? '', 'channel')}
      <small class="hint" id="billHint">${ch0 ? esc(billHint(cur.billing)) : ''}</small>
      <span class="label">这次发走多少件（留空表示不发）${stockText ? `<br>库存${cur ? '（不算这批）' : ''}：${esc(stockText)}` : ''}</span>
      ${qtyGrid(cats, cur?.qty, 'q_', locked)}
      ${offStock.length ? `<small class="hint">已停用的大类不显示（代收点还有 ${esc(offStock.map((c) => `${c.name} ${stock[c.id]} 件`).join('、'))}，要发的话先去设置重新启用）</small>` : ''}
      ${locked ? '<small class="hint warn">这批已到货，件数不能再改。要改先在详情里“撤回到货核对”。</small>' : ''}
      ${isOpening ? `<span class="label">每件货款（人民币，算成本用，可以以后补）</span>${qtyGrid(cats, cur?.goodsUnitCost, 'g_')}` : ''}
      <label class="field">发出日期<input type="date" name="date" value="${esc(cur?.date ?? today())}"></label>
      <div class="card form">
        <span class="label">运费</span>
        <div class="dd"><select name="freightMode" id="frMode">
          <option value="kg" ${frMode0 === 'kg' ? 'selected' : ''}>按公斤结算</option>
          <option value="total" ${frMode0 === 'total' ? 'selected' : ''}>直接输入运费</option></select></div>
        <div class="grid2" id="kgBox" ${frMode0 === 'kg' ? '' : 'hidden'}>
          <label class="field">公斤数<input name="kg" inputmode="decimal" autocomplete="off" value="${cur?.kg ?? ''}"></label>
          <label class="field">每公斤价格<input name="pricePerKg" inputmode="decimal" autocomplete="off" value="${cur?.pricePerKg ?? ''}"></label>
        </div>
        <label class="field" id="totalBox" ${frMode0 === 'total' ? '' : 'hidden'}>运费金额<input name="freightTotal" data-money inputmode="decimal" autocomplete="off" value="${cur?.freightTotal ?? ''}"></label>
        <div class="field">币种${chipGroup('currency', [['BRL', '巴币 R$'], ['CNY', '人民币 ¥']], cur?.currency ?? 'BRL')}</div>
        <div class="kv"><span id="frLabel">运费（公斤 × 每公斤价格）</span><span id="fr" style="font-size:18px">待定</span></div>
      </div>
      ${transitDaysField}
      <label class="field">单号 / 航班号<input name="tracking" autocomplete="off" value="${esc(cur?.tracking ?? '')}"></label>
      <label class="field">备注<textarea name="note" rows="3">${esc(cur?.note ?? '')}</textarea></label>
      ${imagePicker()}
      <span class="hint">公斤数和运费可以先空着以后补，补之前成本显示“待定”。</span>
      <button class="btn orange big" type="submit">${cur ? '保存修改' : isOpening ? '保存期初在途' : '确认发出，进入巴西在途'}</button>
    </form>`,
    bind() {
      bindChips(document, f);
      const imgs = bindImages(cur ? f.items.filter((x) => x.type === 'image' && x.orderId === cur.id) : []);
      const form = $('#f');
      const calc = () => {
        const byKg = form.freightMode.value !== 'total';
        $('#kgBox').hidden = !byKg;
        $('#totalBox').hidden = byKg;
        const kg = parseNum(form.kg.value);
        const pr = parseNum(form.pricePerKg.value);
        const tot = parseNum(form.freightTotal.value);
        const cur2 = form.currency.value;
        const ch = f.byId[form.channelId.value];
        const arrived = (cur && cur.channelId === form.channelId.value ? cur.billing : billingOf(ch)) === 'arrived';
        $('#frLabel').textContent = `运费${byKg ? '（公斤 × 每公斤价格）' : ''}${arrived ? '，到货后按实际到达的比例结算' : ''}`;
        const amt = byKg ? (kg > 0 && pr > 0 ? Math.round(kg * pr * 100) / 100 : null) : (tot > 0 ? tot : null);
        $('#fr').textContent = amt != null ? fmtMoney(amt, cur2) : '待定';
      };
      form.freightMode.addEventListener('change', () => {
        try { localStorage.setItem('pick:freightMode', form.freightMode.value); } catch { /* 存不了就算了 */ }
        calc();
      });
      form.freightTotal.addEventListener('input', calc);
      $('[data-group="channelId"]').addEventListener('chipchange', (e) => {
        const ch = f.byId[e.detail];
        $('#billHint').textContent = billHint(billingOf(ch));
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
          const freightMode = form.freightMode.value === 'total' ? 'total' : 'kg';
          const byKg = freightMode === 'kg';
          const kg = byKg ? parseNum(form.kg.value) : null;
          const pricePerKg = byKg ? parseNum(form.pricePerKg.value) : null;
          const freightTotal = byKg ? null : parseNum(form.freightTotal.value);
          if (Number.isNaN(kg) || (kg != null && kg <= 0)) throw new Error('公斤数不对');
          if (Number.isNaN(pricePerKg) || (pricePerKg != null && pricePerKg < 0)) throw new Error('每公斤价格不对');
          if (Number.isNaN(freightTotal) || (freightTotal != null && freightTotal < 0)) throw new Error('运费金额不对');
          let transitDays = cur?.transitDays ?? null;
          if (form.transitDays) {
            transitDays = parseNum(form.transitDays.value);
            if (transitDays == null || Number.isNaN(transitDays) || !Number.isInteger(transitDays) || transitDays < 0) throw new Error('实际物流天数要填 0 或正整数');
          }
          const date = form.date.value;
          if (!date) throw new Error('请填发出日期');
          const ch = f.byId[channelId];
          const data = {
            pointId: pointId2, channelId, qty, date, kg, pricePerKg, freightMode, freightTotal, transitDays, currency: form.currency.value || 'BRL',
            tracking: form.tracking.value.trim(),
            billing: cur && cur.channelId === channelId ? cur.billing : billingOf(ch),
          };
          if (isOpening) data.goodsUnitCost = readPriceGrid(form, cats, 'g_');
          // 不再选带货人；以前记过的保留
          data.carrierId = data.billing === 'arrived' ? cur?.carrierId || null : null;
          data.carrier = data.billing === 'arrived' ? cur?.carrier || '' : '';
          data.note = form.note.value.trim();
          const sid = cur?.id || db.uid('shipment');
          const [saved] = await db.saveMany([
            cur ? { ...cur, ...data } : { id: sid, type: 'shipment', status: 'transit', opening: isOpening || undefined, ...data },
            ...imgs.added.map((d) => ({ type: 'image', orderId: sid, data: d })),
          ], imgs.dropped, await who());
          toast(cur ? '已保存修改' : '已发出，进入巴西在途');
          go(cur ? `#/ship/view/${encodeURIComponent(saved.id)}` : '#/transit');
        } catch (err) { alert(err.message); }
      });
    },
  };
}

// 运费怎么结算（丢件损失另按渠道算，见“丢件”页）
const billHint = (billing) => (billing === 'arrived'
  ? '按到达重量付：只付到达那部分的运费，全丢不付运费'
  : '按发出重量全付：丢了也照付运费');

// ---------- 巴西在途 ----------
views.transit = async () => {
  const f = await F.loadFlow();
  const list = f.shipments.filter((s) => s.status === 'transit').sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  const nImg = (id) => f.items.filter((x) => x.type === 'image' && x.orderId === id).length;
  const card = (s) => {
    const fr = F.shipmentFreight(s, f);
    return `
    <div class="item" data-bid="${esc(s.id)}">
      <a class="item-title" href="#/ship/view/${encodeURIComponent(s.id)}">
        <span>${esc(F.shipName(s, f))} - 数量 <b class="c-blue">${F.sumQty(s.qty)}</b>${s.opening ? ' <span class="tag">期初</span>' : ''}</span><span class="tag">运输中</span></a>
      <div class="item-sub">${esc(s.date || '')} 发出${daysSince(s.date) != null ? ` · 已走 ${daysSince(s.date)} 天` : ''} · 来自 ${esc(nameOf(f, s.pointId))}</div>
      <div class="trow"><span class="tno">${s.tracking ? esc(s.tracking) : '还没填单号'}${s.freightMode === 'total' ? '' : ` · ${s.kg != null ? `${s.kg} 公斤` : '公斤待填'}`}</span>
        <span class="tbtns">${s.tracking ? `<button type="button" class="btn" data-copyno="${esc(s.tracking)}">复制</button>`
          : `<a class="btn" href="#/ship/edit/${encodeURIComponent(s.id)}">补填</a>`}
        <button type="button" class="btn orange" data-reach="${esc(s.id)}">到巴西了</button></span></div>
      <div class="hint">运费 ${esc(freightText(fr))}</div>
      ${s.note || nImg(s.id) ? `<div class="item-sub">📝 ${esc(s.note || '')}${nImg(s.id) ? ` · 🖼 ${nImg(s.id)} 张图` : ''}</div>` : ''}
    </div>`;
  };
  return {
    title: '巴西在途 🛫',
    sub: '到了就点“到巴西了”去核对',
    back: ['#/home', '进货物流'],
    html: `${list.length ? list.map(card).join('') : '<div class="card empty">没有在路上的货</div>'}
      <span class="hint">点每批的标题进详情，可以修改、删除。发货在 代收点 → 点代收点库存。</span>
      ${expressCard(f)}`,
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

// 快递效率：渠道名称带“快递”的都算，按到货时填的实际物流天数统计
function expressCard(f) {
  const st = M.expressStats(f);
  if (!st.length) return '';
  return `<span class="label">快递效率（已到货的快递类渠道）</span>
    <div class="card">${st.map((x) => `<div class="kv"><span>${esc(x.ch.name)}</span><span>${x.n
      ? `平均 <b class="c-blue">${x.avg}</b> 天 · 最快 ${x.min} · 最慢 ${x.max} · ${x.n} 票` : '<span class="muted">还没有完成的</span>'}</span></div>`).join('')}
    <small class="hint">渠道名称里有“快递”两个字的自动算进来；天数在巴西到货“确认到达”时填。</small></div>`;
}

// ---------- 巴西到货核对 ----------
views.arrival = async (parts) => {
  if (parts[1] === 'lost') return lostView();
  const f = await F.loadFlow();
  const loss = M.lossStats(f, M.lossRows(f));
  const list = f.shipments.filter((s) => s.status === 'check').sort((a, b) => (b.reachedAt || '').localeCompare(a.reachedAt || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  const bstock = F.brazilStock(f);
  const recent = f.shipments.filter((s) => s.status === 'done').sort((a, b) => (b.arrivedDate || '').localeCompare(a.arrivedDate || '') || (b.arrivedAt || '').localeCompare(a.arrivedAt || '')).slice(0, 20);
  const card = (s) => {
    const cats = sortedCats(f).filter((c) => s.qty[c.id]);
    const sid = esc(s.id);
    const express = M.isExpressChannel(f.byId[s.channelId]);
    return `
    <div class="item" data-bid="${esc(s.id)}">
      <a class="item-title" href="#/ship/view/${encodeURIComponent(s.id)}"><span>${esc(nameOf(f, s.pointId))} ➡️ ${esc(F.shipName(s, f))} 数量 <b class="c-blue">${F.sumQty(s.qty)}</b></span></a>
      <div class="item-sub">发出日期 ${esc(s.date || '')}</div>
      ${express ? `<div class="grid2 bottom" data-days="${sid}">
        <label class="field">到达日期<input type="date" name="arr" value="${today()}"></label>
        <label class="field"><span>实际物流天数<b class="req">*</b></span><input name="days" inputmode="numeric" autocomplete="off" value="${daysBetween(s.date, today()) ?? ''}"></label>
      </div>` : ''}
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
  // 快递类渠道：确认到达时要填实际物流天数（默认 到达日期 − 发货日期，可以改）
  const extraOf = (s, needDays) => {
    const box = $(`[data-days="${CSS.escape(s.id)}"]`);
    if (!box) return { arrivedDate: today(), transitDays: null };
    const arrivedDate = box.querySelector('[name=arr]').value || today();
    const d = parseNum(box.querySelector('[name=days]').value);
    if (d == null && !needDays) return { arrivedDate, transitDays: null };
    if (d == null || Number.isNaN(d) || !Number.isInteger(d) || d < 0) throw new Error('请填实际物流天数（0 或正整数）');
    return { arrivedDate, transitDays: d };
  };
  const arrive = async (s, lost, extra) => {
    const received = F.subQty(s.qty, lost);
    await db.saveItem({ ...s, status: 'done', arrivedAt: nowISO(), arrivedDate: extra.arrivedDate, transitDays: extra.transitDays, received, lost }, await who());
    toast(F.sumQty(received) ? `${F.sumQty(received)} 件已入巴西库存` : '已记为全部丢失');
    render();
  };
  return {
    title: '巴西到货 🛬',
    sub: '到了多少就入库多少，同时结算成本',
    back: ['#/home', '进货物流'],
    html: `
    <div class="card">
      <span class="label">巴西库存</span>
      <span class="acct-n">${F.sumQty(bstock)} 件</span>
      ${sortedCats(f).filter((c) => bstock[c.id]).map((c) => `<div class="kv"><span>${esc(c.name)}</span><span>${bstock[c.id]} 件</span></div>`).join('')}
    </div>
    <a class="card acct" href="#/arrival/lost">
      <span class="label">丢件 · 累计 ›</span>
      ${loss.total ? `<span class="acct-n c-red">${loss.total} 件</span><span class="hint">估算损失 ${fmtBRL(loss.value)}${loss.unknown ? `（另有 ${loss.unknown} 条估价未设或运费待定）` : ''}</span>` : '<span class="acct-n none">无丢件</span>'}
    </a>
    <span class="label">到货核对</span>
    ${list.length ? list.map(card).join('') : '<div class="card empty">没有待核对的到货</div>'}
    ${recent.length ? `<span class="label">最近到货</span>
      <div class="card rows">${recent.map((s) => `
        <a class="row" href="#/ship/view/${encodeURIComponent(s.id)}" data-bid="${esc(s.id)}"><span>${esc(F.shipName(s, f))}</span><span class="right">${esc(s.arrivedDate || '')} ›</span></a>`).join('')}</div>` : ''}`,
    bind() {
      $$('[data-days]').forEach((box) => {
        const s = f.byId[box.dataset.days];
        const days = box.querySelector('[name=days]');
        days.addEventListener('input', () => { days.dataset.edited = '1'; });
        box.querySelector('[name=arr]').addEventListener('change', (e) => { if (!days.dataset.edited) days.value = daysBetween(s.date, e.target.value) ?? ''; });
      });
      $$('[data-all]').forEach((b) => b.addEventListener('click', () => {
        try { const s = f.byId[b.dataset.all]; arrive(s, {}, extraOf(s, true)); } catch (err) { alert(err.message); }
      }));
      $$('[data-alllost]').forEach((b) => b.addEventListener('click', () => {
        const s = f.byId[b.dataset.alllost];
        if (!confirm(`这批 ${F.sumQty(s.qty)} 件全部丢失？损失算自己的。`)) return;
        try { arrive(s, { ...s.qty }, extraOf(s, false)); } catch (err) { alert(err.message); }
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
          arrive(s, lost, extraOf(s, true));
        } catch (err) { alert(err.message); }
      }));
    },
  };
};

// 两个日期相差几天（a、b 是 YYYY-MM-DD）
function daysBetween(a, b) {
  if (!a || !b) return null;
  return Math.round((new Date(`${b}T12:00:00`) - new Date(`${a}T12:00:00`)) / 86400000);
}

// 简单的条形：一行文字 + 一根按比例的细条
const bar = (label, right, ratio) => `<div class="barrow"><div class="kv"><span>${label}</span><span>${right}</span></div>
  <div class="bar"><i style="width:${Math.max(2, Math.round(Math.min(1, ratio || 0) * 100))}%"></i></div></div>`;

// ---------- 丢件明细和分析 ----------
async function lostView() {
  const f = await F.loadFlow();
  const rows = M.lossRows(f);
  const st = M.lossStats(f, rows);
  const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '—');
  const chs = Object.entries(st.byChannel).map(([id, c]) => ({ id, ...c, r: c.sent ? c.lost / c.sent : 0 })).sort((a, b) => b.r - a.r);
  const maxR = Math.max(0, ...chs.map((c) => c.r));
  const pts = Object.entries(st.byPoint).sort((a, b) => b[1] - a[1]);
  const maxP = Math.max(0, ...pts.map((p) => p[1]));
  const months = Object.entries(st.byMonth).sort((a, b) => b[0].localeCompare(a[0]));
  const maxM = Math.max(0, ...months.map(([, m]) => m.n));
  const row = (r) => `<a class="row" href="#/ship/view/${encodeURIComponent(r.shipId)}" data-swid="lost:${esc(r.shipId)}:${esc(r.cat)}">
      <span>${esc((r.date || '').replace(/-/g, '/'))} · ${esc(nameOf(f, r.cat))} 丢 ${r.n} 件
        <br><small class="hint">${esc(nameOf(f, r.pointId))} → ${esc(F.shipName(f.byId[r.shipId], f))} · ${esc(nameOf(f, r.channelId))}</small>
        <br><small class="hint">货品估价 ${r.goods == null ? '未设' : fmtBRL(r.goods)}${r.express ? ` + 运费 ${r.freight == null ? `待定（${esc(r.frWhy)}）` : fmtBRL(r.freight)}` : ''}</small></span>
      <span class="right ${r.value == null ? 'muted' : 'c-red'}">${r.value == null ? '未设' : fmtBRL(r.value)} ›</span></a>`;
  return {
    title: '丢件',
    sub: '路上丢的货，一律算我自己的损失',
    back: ['#/arrival', '巴西到货'],
    html: rows.length ? `
    <div class="card">
      <span class="label">累计丢件</span>
      <span class="acct-n c-red">${st.total} 件</span>
      <div class="kv"><span>总估算损失</span><span class="c-red">${fmtBRL(st.value)}</span></div>
      ${st.unknown ? `<small class="hint">另有 ${st.unknown} 条估价未设（设置 → 大类 填成本价）或运费待定，没算进总数。</small>` : ''}
    </div>
    <span class="label">按渠道：丢件 ÷ 发出（只算已到货的批次）</span>
    <div class="card">${chs.map((c) => bar(esc(nameOf(f, c.id)), `${c.lost}/${c.sent} 件 · ${pct(c.lost, c.sent)}`, maxR ? c.r / maxR : 0)).join('')}</div>
    <span class="label">按代收点</span>
    <div class="card">${pts.map(([id, n]) => bar(esc(nameOf(f, id)), `${n} 件`, maxP ? n / maxP : 0)).join('')}</div>
    <span class="label">按月</span>
    <div class="card">${months.map(([m, x]) => bar(esc(m), `${x.n} 件 · ${fmtBRL(x.value)}`, maxM ? x.n / maxM : 0)).join('')}</div>
    <span class="label">明细（从新到旧）</span>
    <div class="card rows">${rows.map(row).join('')}</div>
    <small class="hint">估算价值：快递类渠道 = 货品估价 + 这票分摊到丢件上的运费；人带 = 只算货品估价（丢的部分不收运费）；其他渠道 = 货品估价。货品估价 = 设置里的成本价 × 件数。左滑可以删除一条丢件（删掉后这些件算作已到货、进巴西库存），删错了马上点“撤销”。</small>`
      : '<div class="card empty">无丢件</div>',
  };
}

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
      ${kv('运费算法', BILLING[s.billing] || '')}
      ${kv('来自代收点', esc(nameOf(f, s.pointId)))}
      ${kv('发出日期', esc(s.date))}
      ${kv('发出件数', esc(qtyText(f, s.qty)))}
      ${s.status === 'done' ? kv('到达入库', esc(qtyText(f, s.received))) : ''}
      ${s.status === 'done' && F.sumQty(s.lost) ? kv('丢失', esc(qtyText(f, s.lost))) : ''}
      ${s.freightMode === 'total' ? kv('运费结算', '直接输入运费') : kv('公斤数', s.kg != null ? `${s.kg} 公斤` : '待填')}
      ${s.status === 'done' && s.billing === 'arrived' && fr.chargedKg != null ? kv('按到达计费重量', `${fr.chargedKg} 公斤`) : ''}
      ${s.freightMode === 'total' ? '' : kv('每公斤价格', s.pricePerKg != null ? fmtMoney(s.pricePerKg, s.currency) : '待填')}
      ${s.transitDays != null ? kv('实际物流天数', `${s.transitDays} 天`) : ''}
      ${kv('运费', esc(freightText(fr)))}
      ${kv('单号 / 航班号', s.tracking ? esc(s.tracking) : '还没填')}
      ${s.arrivedAt ? kv('到货核对', fmtTime(s.arrivedAt)) : ''}
    </div>
    ${imagesCard(s.note, f.items.filter((x) => x.type === 'image' && x.orderId === s.id))}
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
      bindImagesCard();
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
        await db.saveItem({ ...s, status: 'check', arrivedAt: null, arrivedDate: null, received: null, lost: null, transitDays: null }, w);
        toast('已撤回'); render();
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这批货？货会回到代收点库存（修改记录会保留）。')) return;
        await db.saveMany([], [s.id, ...f.items.filter((x) => x.type === 'image' && x.orderId === s.id).map((x) => x.id)], w);
        toast('已删除');
        go('#/transit');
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
      ${lossKV(s, f, kv)}
      ${c.pending ? `<small class="hint warn">待定原因：${esc(c.why.join('；'))}。填上后自动补算。</small>` : ''}
      <small class="hint">${M.isExpressChannel(f.byId[s.channelId]) ? '快递类渠道：丢的件损失 = 货品估价 + 它分摊的运费。' : s.billing === 'arrived' ? '人带（按到达付）：运费只按到达的部分结算；丢的件只算货品估价。' : '丢的件按货品估价算损失，运费按原来的结算方式。'}</small>
    </div>`;
}

function lossKV(s, f, kv) {
  if (!F.sumQty(s.lost)) return '';
  const rows = M.lossRows(f).filter((r) => r.shipId === s.id);
  const v = rows.some((r) => r.value == null) ? null : Math.round(rows.reduce((t, r) => t + r.value, 0) * 100) / 100;
  return kv('丢件估算损失', v == null ? '估价未设或运费待定' : `<span class="c-red">${fmtBRL(v)}</span>`);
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
  if ((l.type === 'order' || l.type === 'shipment') && (b.note || '') !== (a.note || '')) ch.push(`备注 ${b.note || '空'} → ${a.note || '空'}`);
  if ((b.carrier || '') !== (a.carrier || '') || (b.carrierId || '') !== (a.carrierId || '')) {
    ch.push(`带货人 ${nameOf(f, b.carrierId) !== '（已删除）' ? nameOf(f, b.carrierId) : b.carrier || '空'} → ${nameOf(f, a.carrierId) !== '（已删除）' ? nameOf(f, a.carrierId) : a.carrier || '空'}`);
  }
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
  const imgs = f.items.filter((x) => x.type === 'image' && x.orderId === o.id);
  const used = Object.values(F.pointLots(f).alloc).some((a) => a.some((x) => x.src === o.id));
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
      ${o.resendOf ? '' : kv('货款', `<span class="${o.pay === 'paid' ? 'c-green' : 'c-red'}">${esc(payText(o))}</span>`)}
      ${unitCostText(o, f) ? `<div class="hint">每件：${esc(unitCostText(o, f))}</div>` : ''}
      ${o.status === 'done' ? kv('实收入库', esc(qtyText(f, o.received))) : ''}
      ${o.signedAt ? kv('签收', fmtTime(o.signedAt)) : ''}
      ${o.checkedAt ? kv('核对', fmtTime(o.checkedAt)) : ''}
      ${s ? kv('少收', `${esc(qtyText(f, s.qty))}（${SHORT_STATUS[s.status]}）`) : ''}
      ${src ? kv('补发自', `${esc(qtyText(f, src.qty))} 的少货`) : ''}
      ${trackingRow(o.tracking, `#/order/edit/${encodeURIComponent(o.id)}`)}
    </div>
    ${imagesCard(o.note, imgs)}
    <div class="btns">
      <a class="btn" href="#/order/edit/${encodeURIComponent(o.id)}">${o.status === 'done' ? '修改单号/日期/备注' : '修改'}</a>
      ${o.status === 'transit' ? '<button type="button" class="btn orange" id="sign">已签收</button>' : ''}
      ${o.status === 'check' ? '<button type="button" class="btn" id="unsign">撤回签收</button>' : ''}
    </div>
    ${o.status !== 'done' || !used ? '<button type="button" class="btn block danger" id="del">删除这个订单</button>' : '<small class="hint">这单的货已经有一部分发往巴西了，不能删除。</small>'}
    <span class="label">修改记录</span>
    <div class="card">${logs.map((l) => `<div class="hint">${esc(describeLog(l, f))}</div>`).join('') || '<span class="muted">没有记录</span>'}</div>`,
    async bind() {
      bindTrackingButtons();
      bindImagesCard();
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
        await db.saveMany(puts, [o.id, ...imgs.map((x) => x.id), ...(s ? [s.id] : [])], w);
        toast('已删除');
        go('#/collect');
      });
    },
  };
}


// ---------- 待处理：备忘录（手动新建，一条一条排；整个 App 不做自动提醒）----------
// todo：{date, supplierId, qty{大类: 缺几件}, note, status: open | done, doneAt}
views.pending = async (parts) => {
  if (parts[1] === 'new') return todoFormView(null);
  if (parts[1] === 'edit') return todoFormView(decodeURIComponent(parts[2] || ''));
  if (parts[1] === 'view') return todoView(decodeURIComponent(parts[2] || ''));
  const history = parts[1] === 'history';
  const f = await F.loadFlow();
  const list = f.todos.filter((x) => (history ? x.status === 'done' : x.status !== 'done'))
    .sort((a, b) => (history ? (b.doneAt || '').localeCompare(a.doneAt || '') || (b.createdAt || '').localeCompare(a.createdAt || '') : (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || '')));
  const row = (x) => `<a class="row" data-bid="${esc(x.id)}" href="#/pending/view/${encodeURIComponent(x.id)}">
      <span>${esc(nameOf(f, x.supplierId))} · <span class="c-red">缺 ${esc(qtyText(f, x.qty))}</span>${x.note ? `<br><small class="hint">${esc(x.note)}</small>` : ''}</span>
      <span class="right ${history ? 'c-green' : ''}">${history ? `${fmtMD(x.doneAt)} 已处理` : esc((x.date || '').slice(5).replace('-', '/'))} ›</span></a>`;
  return {
    title: history ? '处理历史记录' : '待处理',
    sub: history ? '点“已处理”的事项都在这里' : '供应商少货、缺货，像备忘录一样一条条记',
    back: history ? ['#/pending', '待处理'] : ['#/home', '进货物流'],
    action: history ? null : ['#/pending/history', '处理历史'],
    html: `
    ${history ? '' : '<a class="btn orange big" href="#/pending/new">＋ 新建事项</a>'}
    ${list.length ? `<div class="card rows">${list.map(row).join('')}</div><span class="hint">左滑可以删除</span>`
      : `<div class="card empty">${history ? '还没有处理过的事项' : '无事件'}</div>`}`,
  };
};

async function todoFormView(id) {
  const f = await F.loadFlow();
  const cur = id ? f.byId[id] : null;
  if (id && (!cur || cur.type !== 'todo')) throw new Error('这条事项不存在了');
  const sups = f.suppliers.filter((x) => x.active !== false || x.id === cur?.supplierId).sort(byCreated);
  const cats = sortedCats(f).filter((c) => c.active !== false || cur?.qty?.[c.id]);
  return {
    title: cur ? '修改事项' : '新建事项',
    sub: '供应商少货、缺货',
    back: cur ? [`#/pending/view/${encodeURIComponent(cur.id)}`, '事项'] : ['#/pending', '待处理'],
    html: `
    <form id="f" class="form">
      <span class="label">供应商</span>
      ${chipGroup('supplierId', sups.map((s) => [s.id, s.name]), cur?.supplierId ?? (sups.length === 1 ? sups[0].id : ''), 'supplier')}
      <span class="label">缺几件（按大类填，没有的留空）</span>
      ${qtyGrid(cats, cur?.qty, 'q_', false, true)}
      <label class="field">日期<input type="date" name="date" value="${esc(cur?.date ?? today())}"></label>
      <label class="field">备注（可不填）<textarea name="note" rows="3">${esc(cur?.note ?? '')}</textarea></label>
      <button class="btn orange big" type="submit">保存</button>
    </form>`,
    bind() {
      bindChips(document, f);
      bindAddCat(cats, f);
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const form = e.target;
          const supplierId = form.supplierId.value;
          if (!supplierId) throw new Error('请选供应商');
          const qty = readQty(form, cats);
          if (!F.sumQty(qty)) throw new Error('请填缺几件');
          const data = { supplierId, qty, date: form.date.value || today(), note: form.note.value.trim() };
          const saved = await db.saveItem(cur ? { ...cur, ...data } : { type: 'todo', status: 'open', ...data }, await who());
          toast('已保存');
          go(cur ? `#/pending/view/${encodeURIComponent(saved.id)}` : '#/pending');
        } catch (err) { alert(err.message); }
      });
    },
  };
}

async function todoView(id) {
  const f = await F.loadFlow();
  const x = f.byId[id];
  if (!x || x.type !== 'todo') throw new Error('这条事项不存在了');
  const done = x.status === 'done';
  const kv = (k, v) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`;
  return {
    title: done ? '已处理的事项' : '待处理事项',
    sub: nameOf(f, x.supplierId),
    back: done ? ['#/pending/history', '处理历史记录'] : ['#/pending', '待处理'],
    html: `
    <div class="card">
      ${kv('供应商', esc(nameOf(f, x.supplierId)))}
      ${kv('缺', `<span class="c-red">${esc(qtyText(f, x.qty))}</span>`)}
      ${kv('日期', esc(x.date || ''))}
      ${done ? kv('已处理', `<span class="c-green">${fmtTime(x.doneAt)}</span>`) : ''}
      ${x.note ? `<div class="item-sub" style="color:var(--text)">${esc(x.note)}</div>` : ''}
    </div>
    <a class="btn" href="#/pending/edit/${encodeURIComponent(x.id)}">修改</a>
    ${done ? '<button type="button" class="btn block" id="reopen">放回待处理</button>' : '<button type="button" class="btn orange big" id="done">已处理</button>'}`,
    bind() {
      $('#done')?.addEventListener('click', async () => {
        await db.saveItem({ ...x, status: 'done', doneAt: nowISO() }, await who());
        toast('已处理，放进处理历史记录');
        go('#/pending');
      });
      $('#reopen')?.addEventListener('click', async () => {
        await db.saveItem({ ...x, status: 'open', doneAt: null }, await who());
        toast('已放回待处理');
        go('#/pending');
      });
    },
  };
}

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
      <a class="row" href="${x.href}"${x.bid ? ` data-bid="${esc(x.bid)}"` : ''}><span${x.pending ? ' style="color:var(--red)"' : ''}>${esc(x.text)}<br><small class="hint">${esc(x.date || '')}</small></span>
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
    { k: 'amount', label: '金额', type: 'num', unit: '元', req: true, money: true },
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
          go(back[0]);
        } catch (err) { alert(err.message); }
      });
      $('#del')?.addEventListener('click', async () => {
        if (!confirm('删除这条记录？欠款和人民币账户会跟着改回去。')) return;
        await db.deleteItem(cur.id, await who());
        go(back[0]);
      });
    },
  };
}

const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 2, 1); return monthKey(d); };
const monthCN = (m) => `${Number(m.slice(5, 7))}月`;

// ---------- 中国店铺：销售额、库存、销售订单 ----------
const SALE_KIND = { wholesale: '批发', retail: '零售' };
const SALE_PAY = { cash: '现金', other: '其他' };
const priceOf = (c, kind) => (kind === 'retail' ? c?.retailPrice : c?.salePrice);

views.china = async (parts) => {
  if (parts[1] === 'cat') return chinaCatView(decodeURIComponent(parts[2] || ''));
  const f = await F.loadFlow();
  const per = ['this', 'last', 'all'].includes(parts[1]) ? parts[1] : 'this';
  const cm = monthKey();
  const pm = prevMonth(cm);
  const inPeriod = per === 'all' ? () => true : (d) => M.monthOf(d) === (per === 'last' ? pm : cm);
  const sales = M.chinaSales(f, inPeriod);
  const stock = F.brazilStock(f);
  // 途中损耗：这段时间到货时丢的件（估算价值）
  const lossRows = M.lossRows(f).filter((r) => inPeriod(r.date || ''));
  const lossN = lossRows.reduce((s, r) => s + r.n, 0);
  const lossV = Math.round(lossRows.reduce((s, r) => s + (r.value || 0), 0) * 100) / 100;
  const lossU = lossRows.filter((r) => r.value == null).length;
  const cats = sortedCats(f).filter((c) => stock[c.id] || c.active !== false);
  const subM = per === 'all' ? '全部' : monthCN(per === 'last' ? pm : cm);
  const tab = (k, l) => `<a class="chip ${per === k ? 'on' : ''}" href="#/china/${k}" style="display:flex;align-items:center">${l}</a>`;
  const list = f.sales.filter((x) => inPeriod(x.date || '')).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  const saleRow = (x) => `<a class="row" data-bid="${esc(x.id)}" href="#/sale/view/${encodeURIComponent(x.id)}">
      <span>${esc(x.date.slice(5).replace('-', '/'))} · ${SALE_KIND[x.kind]} · ${esc(qtyText(f, F.saleQty(x)))}</span>
      <span class="right ${x.payMethod === 'cash' ? 'c-blue' : 'c-green'}">${fmtBRL(x.total)}${x.payMethod === 'cash' ? ' 现金' : ''} ›</span></a>`;
  return {
    title: '中国店铺',
    smallTitle: true,
    sub: `销售与库存 · ${subM}`,
    nav: true,
    html: `
    <div class="chips">${tab('this', '本月')}${tab('last', '上月')}${tab('all', '全部')}</div>
    <div class="card">
      <span class="label">中国货销售额 · ${subM}</span>
      <span class="acct-n c-green">${fmtBRL(sales.total)}</span>
      <div class="kv"><span>累计零售额</span><span class="c-green">${fmtBRL(sales.retail)}</span></div>
      <div class="kv"><span>累计批发额</span><span class="c-green">${fmtBRL(sales.wholesale)}</span></div>
    </div>
    <a class="card acct" href="#/arrival/lost">
      <span class="label">途中损耗 · ${subM} ›</span>
      ${lossN ? `<span class="acct-n c-red">${fmtBRL(lossV)}</span><span class="hint">丢 ${lossN} 件${lossU ? `，另有 ${lossU} 条估价未设或运费待定` : ''}</span>` : '<span class="acct-n none">无丢件</span>'}
    </a>
    <span class="label">中国店铺库存 · 共 ${F.sumQty(stock)} 件（点大类看成本和售价）</span>
    <div class="card rows">${cats.map((c) => `<a class="row" href="#/china/cat/${encodeURIComponent(c.id)}"><span>${esc(c.name)}</span>
      <span class="right ${(stock[c.id] || 0) < 0 ? 'c-red' : 'c-blue'}">${stock[c.id] || 0} 件 ›</span></a>`).join('') || '<div class="row muted">还没有大类</div>'}</div>
    <a class="btn orange big" href="#/sale/new">＋ 新建销售订单</a>
    <span class="label">销售订单 · ${subM} · ${list.length} 单</span>
    ${list.length ? `<div class="card rows">${list.map(saleRow).join('')}</div>` : '<div class="card empty">这段时间还没有销售订单</div>'}
    <button type="button" class="btn" id="csvCN">导出中国店铺销售 CSV（全部）</button>`,
    bind() { $('#csvCN').addEventListener('click', () => exportChinaCSV(f)); },
  };
};

// 中国店铺的销售数据（只有中国店铺自己的，不含巴西店铺），一行一个商品
function exportChinaCSV(f) {
  const sales = f.sales.slice().sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || '').localeCompare(b.createdAt || ''));
  if (!sales.length) return toast('还没有销售订单可以导出');
  const cc = M.costContext(f);
  const lines = [['日期', '订单号', '类型', '收款方式', '大类', '数量', '单价(R$)', '金额(R$)', '每件成本(R$)', '成本是否估算', '订单合计(R$)', '备注']];
  sales.forEach((x, i) => {
    const c = M.saleCost(f, x, cc);
    (x.lines || []).forEach((l, j) => {
      const u = c.per[l.cat];
      lines.push([x.date, i + 1, SALE_KIND[x.kind] || '', SALE_PAY[x.payMethod] || '', nameOf(f, l.cat), l.qty, Number(l.price).toFixed(2), (l.qty * l.price).toFixed(2),
        u?.unit != null ? Number(u.unit).toFixed(2) : '', u?.unit != null && u.est ? '估算' : '', j === 0 ? Number(x.total).toFixed(2) : '', j === 0 ? x.note || '' : '']);
    });
  });
  downloadCSV(`中国店铺_销售_${today()}.csv`, lines);
}

function downloadCSV(name, lines) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const blob = new Blob([`\ufeff${lines.map((l) => l.map(q).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.parentNode.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('已导出');
}

async function chinaCatView(id) {
  const f = await F.loadFlow();
  const c = f.byId[id];
  if (!c || c.type !== 'category') throw new Error('这个大类不存在了');
  const n = F.brazilStock(f)[id] || 0;
  const bc = M.brazilCost(f).per[id];
  const actual = bc?.avg ?? null;
  const unit = actual ?? c.costPrice ?? null;
  const kv = (k, v) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`;
  const tot = (p) => (p == null ? '价格未填' : fmtBRL(Math.round(n * p * 100) / 100));
  return {
    title: c.name,
    sub: '中国店铺库存',
    back: ['#/china', '中国店铺'],
    html: `
    <div class="card">
      <span class="label">库存</span><span class="acct-n c-blue">${n} 件</span>
      ${n < 0 ? '<small class="hint warn">卖出的比到货的多，可能有到货还没核对</small>' : ''}
    </div>
    <div class="card">
      ${kv(`累计成本${actual == null ? '（估算）' : ''}`, `<span class="c-red">${tot(unit)}</span>`)}
      ${kv('批发全卖能卖', `<span class="c-green">${tot(c.salePrice)}</span>`)}
      ${kv('零售全卖能卖', `<span class="c-green">${tot(c.retailPrice)}</span>`)}
    </div>
    <span class="label">每件</span>
    <div class="card">
      ${kv('成本价', unit == null ? '未填' : `${fmtBRL(unit)}${actual == null ? '（估算）' : ''}`)}
      ${kv('　实际平均到店成本', actual == null ? '还算不出' : fmtBRL(actual))}
      ${kv('　设置里的估算成本价', c.costPrice == null ? '未填' : fmtBRL(c.costPrice))}
      ${kv('批发价', c.salePrice == null ? '未填' : fmtBRL(c.salePrice))}
      ${kv('零售价', c.retailPrice == null ? '未填' : fmtBRL(c.retailPrice))}
      <small class="hint">能算出实际成本就用实际（所有到货的加权平均），算不出才用设置里的估算价。两者差得多时，可以去设置里改估算价。</small>
    </div>
    <a class="btn" href="#/settings/edit/category/${encodeURIComponent(id)}">去设置里改价格</a>`,
  };
}

views.sale = async (parts) => {
  if (parts[1] === 'view') return saleView(decodeURIComponent(parts[2] || ''));
  return saleFormView(parts[1] === 'edit' ? decodeURIComponent(parts[2] || '') : null);
};

async function saleFormView(id) {
  const f = await F.loadFlow();
  const cur = id ? f.byId[id] : null;
  if (id && (!cur || cur.type !== 'sale')) throw new Error('这个销售订单不存在了');
  const stock = F.brazilStock(f, cur?.id);
  const cats = sortedCats(f).filter((c) => c.active !== false || cur?.lines?.some((l) => l.cat === c.id));
  const kind0 = cur?.kind || 'retail';
  const opts = (sel) => `<option value="">选大类</option>${cats.map((c) => `<option value="${esc(c.id)}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="__add">＋ 添加大类…</option>`;
  const lineHTML = (l = {}) => `<div class="card form saleline">
      <div class="inrow"><select name="cat">${opts(l.cat)}</select><button type="button" class="btn" data-rmline aria-label="删除这一行">删除</button></div>
      <div class="grid2">
        <label class="field">数量<input name="qty" inputmode="numeric" autocomplete="off" value="${l.qty ?? ''}"></label>
        <label class="field">单价（R$）<input name="price" inputmode="decimal" autocomplete="off" value="${l.price ?? ''}"></label>
      </div>
      <small class="hint" data-linehint></small>
    </div>`;
  const back = cur ? [`#/sale/view/${encodeURIComponent(cur.id)}`, '销售订单'] : ['#/china', '中国店铺'];
  return {
    title: cur ? '修改销售订单' : '新建销售订单',
    sub: '价格从设置里带入，可以改',
    back,
    html: `
    <form id="f" class="form">
      <label class="field">日期<input type="date" name="date" value="${esc(cur?.date ?? today())}"></label>
      <span class="label">类型</span>
      ${chipGroup('kind', [['wholesale', '批发'], ['retail', '零售']], kind0)}
      <span class="label">商品</span>
      <div id="lines">${(cur?.lines?.length ? cur.lines : [{}]).map(lineHTML).join('')}</div>
      <button type="button" class="btn" id="addLine">＋ 再加一行</button>
      <div class="kv" style="font-size:18px"><span>合计</span><span id="total">R$0.00</span></div>
      <span class="label">收款方式</span>
      ${chipGroup('payMethod', [['cash', '现金'], ['other', '其他']], cur?.payMethod || 'cash')}
      <label class="field">备注（可不填）<textarea name="note" rows="2">${esc(cur?.note ?? '')}</textarea></label>
      <button class="btn orange big" type="submit">${cur ? '保存修改' : '完成'}</button>
    </form>`,
    bind() {
      bindChips(document, f);
      const form = $('#f');
      const box = $('#lines');
      const kind = () => form.kind.value || 'retail';
      const read = (el) => ({ cat: el.querySelector('[name=cat]').value, qty: parseNum(el.querySelector('[name=qty]').value), price: parseNum(el.querySelector('[name=price]').value) });
      const update = () => {
        let total = 0;
        const want = {};
        $$('.saleline', box).forEach((el) => { const l = read(el); if (l.cat && l.qty > 0) want[l.cat] = (want[l.cat] || 0) + l.qty; });
        $$('.saleline', box).forEach((el) => {
          const l = read(el);
          if (l.qty > 0 && l.price >= 0) total += l.qty * l.price;
          const have = stock[l.cat] || 0;
          el.querySelector('[data-linehint]').textContent = !l.cat ? '' : want[l.cat] > have ? `⚠️ 库存只有 ${have} 件（不拦你，照样能保存）` : `库存 ${have} 件`;
        });
        $('#total').textContent = fmtBRL(Math.round(total * 100) / 100);
      };
      const fillPrice = (el, force) => {
        const p = el.querySelector('[name=price]');
        const v = priceOf(f.byId[el.querySelector('[name=cat]').value], kind());
        if (force || !p.value) p.value = v ?? '';
      };
      box.addEventListener('change', async (e) => {
        const sel = e.target.closest('[name=cat]');
        if (!sel) return;
        const el = sel.closest('.saleline');
        if (sel.value === '__add') {
          const c = await quickAdd('category', f);
          if (!c) { sel.value = ''; return; }
          if (!cats.some((x) => x.id === c.id)) {
            cats.push(c);
            $$('select[name=cat]', box).forEach((s2) => s2.querySelector('option[value="__add"]').insertAdjacentHTML('beforebegin', `<option value="${esc(c.id)}">${esc(c.name)}</option>`));
          }
          sel.value = c.id;
        }
        fillPrice(el, true);
        update();
      });
      box.addEventListener('input', update);
      box.addEventListener('click', (e) => {
        if (!e.target.closest('[data-rmline]')) return;
        if ($$('.saleline', box).length === 1) { $$('input, select', box).forEach((x) => { x.value = ''; }); update(); return; }
        const el = e.target.closest('.saleline');
        el.parentNode.removeChild(el);
        update();
      });
      $('#addLine').addEventListener('click', () => {
        box.insertAdjacentHTML('beforeend', lineHTML());
        box.lastElementChild.querySelector('select').focus();
      });
      $('[data-group="kind"]').addEventListener('chipchange', () => { $$('.saleline', box).forEach((el) => fillPrice(el, true)); update(); });
      update();
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const date = form.date.value;
          if (!date) throw new Error('请填日期');
          const lines = [];
          for (const el of $$('.saleline', box)) {
            const l = read(el);
            if (!l.cat && l.qty == null && l.price == null) continue;
            const name = nameOf(f, l.cat);
            if (!l.cat || l.cat === '__add') throw new Error('有一行没选大类');
            if (Number.isNaN(l.qty) || !Number.isInteger(l.qty) || !(l.qty > 0)) throw new Error(`「${name}」的数量要填正整数`);
            if (l.price == null || Number.isNaN(l.price) || l.price < 0) throw new Error(`「${name}」的单价不对`);
            lines.push(l);
          }
          if (!lines.length) throw new Error('至少填一行商品');
          const total = Math.round(lines.reduce((s, l) => s + l.qty * l.price, 0) * 100) / 100;
          const data = { date, kind: kind(), lines, total, payMethod: form.payMethod.value || 'cash', note: form.note.value.trim() };
          const short = Object.entries(F.saleQty(data)).filter(([c, q]) => q > (stock[c] || 0));
          const saved = await db.saveItem(cur ? { ...cur, ...data } : { type: 'sale', ...data }, await who());
          toast(short.length ? `已保存。注意：${short.map(([c]) => nameOf(f, c)).join('、')} 库存不够` : '已保存，库存已减少', short.length ? 3000 : 1800);
          go(cur ? `#/sale/view/${encodeURIComponent(saved.id)}` : '#/china');
        } catch (err) { alert(err.message); }
      });
    },
  };
}

function describeSaleLog(l, f) {
  const head = `${WHO[l.who] || ''} ${fmtTime(l.at)}`;
  const txt = (x) => `${SALE_KIND[x.kind] || ''} ${(x.lines || []).map((y) => `${nameOf(f, y.cat)} ${y.qty}×${num2(y.price)}`).join('，')} 合计 ${fmtBRL(x.total)}（${SALE_PAY[x.payMethod] || ''}）`;
  if (l.action === 'add') return `${head} 新建：${txt(l.after || {})}`;
  if (l.action === 'delete') return `${head} 删除`;
  const b = l.before || {};
  const a = l.after || {};
  const ch = [];
  if (b.date !== a.date) ch.push(`日期 ${b.date} → ${a.date}`);
  if (JSON.stringify([b.kind, b.lines, b.total, b.payMethod]) !== JSON.stringify([a.kind, a.lines, a.total, a.payMethod])) ch.push(`${txt(b)} → ${txt(a)}`);
  if ((b.note || '') !== (a.note || '')) ch.push(`备注 ${b.note || '空'} → ${a.note || '空'}`);
  return `${head} 修改：${ch.join('；') || '无变化'}`;
}

async function saleView(id) {
  const f = await F.loadFlow();
  const x = f.byId[id];
  if (!x || x.type !== 'sale') throw new Error('这个销售订单不存在了');
  const c = M.saleCost(f, x);
  const logs = (await db.logsFor([x.id])).sort((a, b) => b.at.localeCompare(a.at) || b.seq - a.seq);
  const kv = (k, v) => `<div class="kv"><span>${k}</span><span>${v}</span></div>`;
  return {
    title: `${SALE_KIND[x.kind]}销售订单`,
    sub: x.date,
    back: ['#/china', '中国店铺'],
    html: `
    <div class="card">
      ${x.lines.map((l) => kv(`${esc(nameOf(f, l.cat))} ${l.qty} 件 × ${fmtBRL(l.price)}`, fmtBRL(Math.round(l.qty * l.price * 100) / 100))).join('')}
      ${kv('合计', `<span class="c-green" style="font-size:18px">${fmtBRL(x.total)}</span>`)}
      ${kv('收款方式', SALE_PAY[x.payMethod] || '')}
      ${kv(`卖出成本${c.est ? '（含估算）' : ''}`, c.missing ? '有大类没有成本' : fmtBRL(c.cost))}
      ${c.missing ? '' : kv('这单毛利', fmtBRL(Math.round((x.total - c.cost) * 100) / 100))}
      ${x.note ? `<div class="item-sub" style="color:var(--text)">${esc(x.note)}</div>` : ''}
    </div>
    <div class="btns">
      <a class="btn" href="#/sale/edit/${encodeURIComponent(x.id)}">修改</a>
      <button type="button" class="btn danger" id="del">删除</button>
    </div>
    <span class="label">修改记录</span>
    <div class="card">${logs.map((l) => `<div class="hint">${esc(describeSaleLog(l, f))}</div>`).join('') || '<span class="muted">没有记录</span>'}</div>`,
    bind() {
      $('#del').addEventListener('click', async () => {
        if (!confirm('删除这个销售订单？卖出的件数会回到库存（修改记录会保留）。')) return;
        await db.deleteItem(x.id, await who());
        toast('已删除');
        go('#/china');
      });
    },
  };
}

// ---------- 巴西店铺：沿用旧记账器的版式，只换成暖棕色 ----------
const SHOP_EXP = [['📦', '店铺打货'], ['🧾', '店铺开销'], ['🏡', '家庭开销'], ['👶', '宝宝开销'], ['🎮', '娱乐开销']];
const SHOP_INC = [['💰', '营业收入'], ['💵', '其他收入']];
const SHOP_KIND = { expense: '支出', income: '收入', cash: '现金收入' };
const SHOP = { type: 'expense', amt: '', date: null, sel: null, open: new Set(), inited: false };
const fmtPt = (n) => Number(n || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthLabel = (k) => `${k.slice(0, 4)}年${Number(k.slice(5, 7))}月`;
const localStamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

views.brazil = async () => {
  const f = await F.loadFlow();
  const rows = M.shopRows(f);
  const cur = monthKey();
  if (!SHOP.inited) { SHOP.sel = cur; SHOP.open.add(cur); SHOP.inited = true; }
  const groups = {};
  for (const r of rows) (groups[r.month] ||= []).push(r);
  groups[cur] ||= [];
  const keys = Object.keys(groups).sort().reverse();
  // 三张小卡看展开的那个月；月份都收起来时看本月（以前收起来会全变成 0）
  const tm = SHOP.sel || cur;
  const t = M.shopTotals(groups[tm] || []);
  const rep = M.monthReport(f, tm);
  // 本月：个人支出、结余、净结余（只看本月，不累计）
  const now = groups[cur] || [];
  const nt = M.shopTotals(now);
  const personal = now.filter(M.isPersonal).reduce((s, r) => s + r.amount, 0);
  const bal = nt.income - nt.expense;
  const net = nt.income - (nt.expense - personal);
  const balCls = (n) => (n < 0 ? 'exp' : 'cash');
  const dateText = (SHOP.date ? new Date(`${SHOP.date}T12:00:00`) : new Date()).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
  const rowHTML = (r) => {
    const d = new Date(r.at);
    const sign = r.kind === 'expense' ? '−' : '+';
    return `<div class="sh-shell" data-bid="${esc(r.id)}"><button type="button" class="sh-del" data-del="${esc(r.id)}">删除</button>
      <div class="sh-row"><div class="sh-icon">${r.icon}</div><div class="sh-main"><div class="sh-cat">${esc(r.cat)}</div>
      <div class="sh-meta">一店 · ${SHOP_KIND[r.kind]} · ${d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })} ${d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}${r.fx && r.rate ? ` · 汇率 ${num2(r.rate, 4)}` : ''}</div></div>
      <div class="sh-money ${r.kind === 'expense' ? 'exp' : 'inc'}">${sign} R$ ${fmtPt(r.amount)}</div></div></div>`;
  };
  const hist = rows.length ? keys.map((k) => {
    const opened = SHOP.open.has(k);
    return `<section class="sh-month"><button type="button" class="sh-mhead" data-month="${k}"><span class="sh-mleft"><span>${monthLabel(k)}</span><span class="sh-msum">${groups[k].length}笔</span></span><span class="sh-marrow">${opened ? '⌄' : '›'}</span></button>
      <div class="sh-mrecs" ${opened ? '' : 'hidden'}>${groups[k].map(rowHTML).join('')}</div></section>`;
  }).join('') : '<div class="sh-empty">还没有记录<br>输入金额开始第一笔</div>';
  const kv = (k, v, style = '') => `<div class="kv" style="${style}"><span>${k}</span><span>${v}</span></div>`;
  const repM = SHOP.sel || cur;
  return {
    title: '巴西店铺',
    nav: true,
    top: `
    <div class="sh-header">
      <div><h1 class="sh-brand">巴西店铺</h1><div class="sh-sub">一店 · 记一笔 · 更清楚</div></div>
      <div class="sh-dates"><div class="sh-date">${dateText}</div>
        <button type="button" class="sh-link" id="dateToggle">${SHOP.date ? '📅 已自定义日期 · 修改' : '📅 自定义日期'}</button></div>
    </div>`,
    html: `
    <div class="sh-date-editor" id="dateEditor" hidden>
      <input type="date" id="customDate" aria-label="选择记账日期" value="${SHOP.date || today()}">
      <button type="button" id="applyDate">使用此日期</button>
      <button type="button" id="resetDate">恢复今天</button>
    </div>
    <div class="sh-switch">
      <button type="button" data-type="expense" class="${SHOP.type === 'expense' ? 'on' : ''}">− 支出</button>
      <button type="button" data-type="income" class="${SHOP.type === 'income' ? 'on' : ''}">＋ 收入</button>
      <button type="button" data-type="cash" class="${SHOP.type === 'cash' ? 'on' : ''}">＋ 现金收入</button>
    </div>
    <div class="sh-card">
      <div class="sh-amount" id="shAmount">${esc(SHOP.amt)}</div>
      <div class="sh-keys">
        ${['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((k) => `<button type="button" class="sh-key" data-k="${k}">${k}</button>`).join('')}
        <button type="button" class="sh-key" data-k="C">C</button><button type="button" class="sh-key" aria-hidden="true" style="visibility:hidden"></button>
      </div>
      <button type="button" class="sh-next" id="shNext" aria-label="选择类别">›</button>
    </div>
    <div class="sh-totals">
      <div class="sh-total exp"><span>当前总支出</span><strong>R$ ${fmtPt(t.expense)}</strong><span class="sh-personal">个人支出（本月）<br>R$ ${fmtPt(personal)}</span></div>
      <div class="sh-total inc"><span>当前总收入</span><strong>R$ ${fmtPt(t.income)}</strong></div>
      <div class="sh-total cash"><span>当前总现金</span><strong>R$ ${fmtPt(t.cash)}</strong></div>
    </div>
    <div class="sh-bal ${balCls(bal)}"><span>当前结余 · 本月<small>总收入 − 总开支</small></span><strong>R$ ${fmtPt(bal)}</strong></div>
    <div class="sh-bal ${balCls(net)}"><span>当前净结余 · 本月<small>不算个人支出</small></span><strong>R$ ${fmtPt(net)}</strong></div>
    <div class="sh-section"><span>最近记录</span><span class="muted">左滑删除</span></div>
    <div class="sh-history">${hist}</div>
    <div class="sh-section"><span>${monthLabel(repM)} 利润</span><span class="muted">只算巴西店铺</span></div>
    <div class="card">
      ${kv('本地货营业额（收入 + 现金收入）', `<span class="c-green">R$ ${fmtPt(rep.localRevenue)}</span>`)}
      ${kv('店铺打货（本地货）', `<span class="c-red">− R$ ${fmtPt(rep.storeBuy)}</span>`)}
      ${kv('店铺开销', `<span class="c-red">− R$ ${fmtPt(rep.storeOps)}</span>`)}
      ${kv('利润', `<span class="${rep.profit < 0 ? 'c-red' : 'c-green'}">R$ ${fmtPt(rep.profit)}</span>`, 'border-top:1px solid #e5e5ea;padding-top:8px;font-size:18px')}

      <small class="hint">只算巴西店铺自己的账：本地货营业额 − 店铺打货 − 店铺开销；中国店铺的销售和成本不算在这里。</small>
    </div>
    <div class="btns">
      <a class="btn" href="#/shopimport">导入旧记账数据</a>
      <button type="button" class="btn" id="csv">导出巴西店铺账单 CSV</button>
    </div>`,
    bind() {
      const amtEl = $('#shAmount');
      const show = () => { amtEl.textContent = SHOP.amt; };
      $$('.sh-key').forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.k;
        if (!k) return;
        if (k === 'C') SHOP.amt = '';
        else SHOP.amt = (SHOP.amt + k).replace(/^0+(?=\d)/, '');
        show();
      }));
      $$('.sh-switch button').forEach((b) => b.addEventListener('click', () => {
        SHOP.type = b.dataset.type;
        $$('.sh-switch button').forEach((x) => x.classList.toggle('on', x === b));
      }));
      $('#dateToggle').addEventListener('click', () => {
        const ed = $('#dateEditor');
        ed.hidden = !ed.hidden;
        if (!ed.hidden) $('#customDate').value = SHOP.date || today();
      });
      $('#applyDate').addEventListener('click', () => {
        const v = $('#customDate').value;
        if (!v) return toast('请先选择日期');
        SHOP.date = v;
        toast('记账日期已设置');
        render();
      });
      $('#resetDate').addEventListener('click', () => { SHOP.date = null; toast('已恢复今天'); render(); });
      $$('[data-month]').forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.month;
        if (SHOP.open.has(k)) { SHOP.open.delete(k); if (SHOP.sel === k) SHOP.sel = null; } else { SHOP.open.add(k); SHOP.sel = k; }
        render();
      }));
      $('#shNext').addEventListener('click', () => {
        if (!(Number(SHOP.amt) > 0)) return toast('请先输入金额');
        openShopSheet(f);
      });
      $$('[data-del]').forEach((b) => b.addEventListener('click', async () => {
        const x = f.byId[b.dataset.del];
        if (!x) return;
        await db.deleteItem(x.id, await who());
        render();
        showUndo('已删除', async () => { await db.saveMany([x], [], await who()); render(); });
      }));
      bindShopSwipe();
      $('#csv').addEventListener('click', () => exportShopCSV(rows));
    },
  };
};

function bindShopSwipe() {
  $$('.sh-row').forEach((row) => {
    let sx = 0;
    let sy = 0;
    let dx = 0;
    let moving = false;
    row.addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; dx = 0; moving = false; }, { passive: true });
    row.addEventListener('touchmove', (e) => {
      const t = e.touches[0];
      const x = t.clientX - sx;
      const y = t.clientY - sy;
      if (Math.abs(y) > Math.abs(x) && Math.abs(y) > 8) return;
      if (Math.abs(x) > 8) { moving = true; dx = Math.max(-88, Math.min(0, x)); row.style.transform = `translateX(${dx}px)`; e.preventDefault(); }
    }, { passive: false });
    row.addEventListener('touchend', () => {
      if (!moving) return;
      row.classList.toggle('swiped', dx < -40);
      row.style.transform = '';
    }, { passive: true });
  });
}

// 选类别的底部弹层（和旧记账器一样）；巴币换汇开销多问一个汇率
function openShopSheet(f) {
  const m = document.createElement('div');
  m.className = 'sh-modal';
  const close = () => m.parentNode && m.parentNode.removeChild(m);
  const title = SHOP.type === 'expense' ? '选择支出类别' : SHOP.type === 'income' ? '选择收入类别' : '选择现金收入类别';
  const arr = SHOP.type === 'expense' ? SHOP_EXP : SHOP_INC;
  m.innerHTML = `<div class="sh-sheet"><div class="sh-handle"></div><h2>${title}</h2>
    <div class="sh-grid">${arr.map(([i, c]) => `<button type="button" class="sh-catbtn" data-cat="${esc(c)}" data-icon="${i}"><span>${i}</span>${esc(c)}</button>`).join('')}</div></div>`;
  m.addEventListener('click', (e) => { if (e.target === m) close(); });
  document.body.appendChild(m);
  const amount = Number(SHOP.amt);
  const when = SHOP.date ? new Date(`${SHOP.date}T12:00:00`) : new Date();
  const done = (msg) => { close(); SHOP.amt = ''; toast(msg); render(); };
  m.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', async () => {
    const cat = b.dataset.cat;
    await db.saveItem({ type: 'shopRec', kind: SHOP.type, cat, icon: b.dataset.icon, amount, account: '一店', date: when.toISOString() }, await who());
    done(`已记${SHOP_KIND[SHOP.type]} · ${cat}`);
  }));
}

// 巴西店铺的账单（只有巴西店铺自己的记录，不含中国店铺）
function exportShopCSV(rows) {
  if (!rows.length) return toast('还没有账单可以导出');
  const lines = [['日期', '时间', '账户', '类型', '类别', '金额(R$)']].concat(rows.slice().reverse().map((r) => {
    const d = new Date(r.at);
    return [d.toLocaleDateString('pt-BR'), d.toLocaleTimeString('pt-BR'), '一店', SHOP_KIND[r.kind], r.cat, Number(r.amount).toFixed(2)];
  }));
  downloadCSV(`巴西店铺_账单_${today()}.csv`, lines);
}

// ---------- 导入旧记账数据（旧记账器“导出备份 JSON”的文件）----------
views.shopimport = async () => {
  const last = await db.getKV('lastBackup');
  return {
    title: '导入旧记账数据',
    sub: '把旧记账器的账搬进巴西店铺',
    back: ['#/brazil', '巴西店铺'],
    html: `
    <div class="card">
      <span class="item-title">第 1 步：先备份本 App</span>
      <span class="hint">导入只会添加记录，不会删掉现有的。但为了保险，先导出一份本 App 的备份。${last ? `上次导出：${fmtTime(last)}` : '你还没导出过备份。'}</span>
      <button type="button" class="btn orange" id="bk">导出本 App 备份</button>
    </div>
    <div class="card">
      <span class="item-title">第 2 步：在旧记账器里导出</span>
      <span class="hint">打开旧记账器 → 底部“导出” → “导出备份 JSON”，存到“文件”App。旧记账器和它的数据都不会被改动。</span>
    </div>
    <div class="card">
      <span class="item-title">第 3 步：选这个文件</span>
      <label class="btn filebtn">选择旧记账器的备份文件<input type="file" accept=".json,application/json" id="oldFile"></label>
      <div id="preview"></div>
    </div>`,
    bind() {
      $('#bk').addEventListener('click', () => doExport({ stay: true }));
      $('#oldFile').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        let recs;
        try {
          const data = JSON.parse(await file.text());
          recs = Array.isArray(data) ? data : data?.records;
          if (!Array.isArray(recs)) throw new Error('这不是旧记账器导出的备份文件');
        } catch (err) {
          return alert(err instanceof SyntaxError ? '文件内容不是有效的备份' : err.message);
        }
        const ok = recs.filter((r) => r && ['expense', 'income', 'cash'].includes(r.type) && Number(r.amount) > 0 && !Number.isNaN(new Date(r.date).getTime()));
        const bad = recs.length - ok.length;
        const items = await db.allItems();
        const have = new Set(items.map((x) => x.id));
        const fresh = ok.filter((r) => !have.has(`shop-old-${r.id}`));
        const sum = (k) => fresh.filter((r) => r.type === k).reduce((s, r) => s + Number(r.amount), 0);
        const dates = fresh.map((r) => new Date(r.date)).sort((a, b) => a - b);
        $('#preview').innerHTML = `
          <div class="kv"><span>文件里的记录</span><span>${recs.length} 笔</span></div>
          ${ok.length - fresh.length ? `<div class="kv"><span>以前导入过（跳过）</span><span>${ok.length - fresh.length} 笔</span></div>` : ''}
          ${bad ? `<div class="kv"><span>看不懂的（跳过）</span><span>${bad} 笔</span></div>` : ''}
          <div class="kv"><span>这次要导入</span><span>${fresh.length} 笔</span></div>
          ${fresh.length ? `<div class="kv"><span>日期</span><span>${dates[0].toLocaleDateString('zh-CN')} ~ ${dates[dates.length - 1].toLocaleDateString('zh-CN')}</span></div>
          <div class="kv"><span>支出</span><span>R$ ${fmtPt(sum('expense'))}</span></div>
          <div class="kv"><span>收入</span><span>R$ ${fmtPt(sum('income'))}</span></div>
          <div class="kv"><span>现金收入</span><span>R$ ${fmtPt(sum('cash'))}</span></div>
          <button type="button" class="btn orange big" id="go">确认导入 ${fresh.length} 笔</button>` : ''}`;
        $('#go')?.addEventListener('click', async () => {
          if (!confirm(`确定导入 ${fresh.length} 笔旧记录？`)) return;
          await db.saveMany(fresh.map((r) => ({
            id: `shop-old-${r.id}`, type: 'shopRec', oldId: r.id, kind: r.type, cat: String(r.cat || ''), icon: String(r.icon || ''),
            amount: Number(r.amount), account: r.account || '一店', date: new Date(r.date).toISOString(),
          })), [], await who());
          toast(`已导入 ${fresh.length} 笔`, 2500);
          go('#/brazil');
        });
      });
    },
  };
};

views.settings = async (parts) => {
  const sub = parts[1];
  if (sub === 'list') return listView(parts[2]);
  if (sub === 'edit') return editView(parts[2], parts[3]);

  if (sub === 'opening') return openingView();
  if (sub === 'openstock') return openStockView(parts[2], parts[3]);
  if (sub === 'pin') return pinView(parts[2]);
  if (sub === 'sync') return syncView();
  if (sub === 'conflicts') return conflictsView();
  if (sub === 'money') {
    return {
      title: '汇款进账户 / 借款 / 还款',
      back: ['#/settings', '设置'],
      html: `
      <div class="card rows">
        <a class="row" href="#/acct/cny/edit/new"><span>注入采购资金（人民币）</span><span class="right">可同时还个人垫资 ›</span></a>
        <a class="row" href="#/acct/loan/edit/new"><span>向个人借入（增加个人垫资）</span><span class="right">›</span></a>
        <a class="row" href="#/acct/out/edit/new"><span>手动支出（人民币）</span><span class="right">›</span></a>
        <a class="row" href="#/acct/brl/edit/new/goods"><span>记一笔货款充值开销（巴币）</span><span class="right">›</span></a>
        <a class="row" href="#/acct/brl/edit/new/logistics"><span>记一笔物流开销（巴币）</span><span class="right">›</span></a>
      </div>
      <div class="card rows">
        <a class="row" href="#/acct/cny"><span>人民币账户明细</span><span class="right">›</span></a>
        <a class="row" href="#/acct/brl/goods"><span>货款充值开销明细</span><span class="right">›</span></a>
        <a class="row" href="#/acct/brl/logistics"><span>物流开销明细</span><span class="right">›</span></a>
        <a class="row" href="#/acct/brl"><span>巴币开销（全部）</span><span class="right">›</span></a>
      </div>
      `,
    };
  }
  if (sub === 'ledger') return views.ledger([]);

  const [w, items, last, pin, lr, rsCN, rsBR, lp] = await Promise.all([who(), db.allItems(), db.getKV('lastBackup'), db.getKV('pin'), lastReset(), lastShopReset('cn'), lastShopReset('br'), lastPointDel()]);
  const bd = daysSince(last);
  const kept = await navigator.storage?.persisted?.().catch(() => null);
  const cnt = (t) => items.filter((x) => x.type === t && x.active !== false).length;
  const row = (href, label, right = '') => `<a class="row" href="${href}"><span>${label}</span><span class="right">${right} ›</span></a>`;
  return {
    title: '设置',
    sub: '提交和管理',
    nav: true,
    html: `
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
      ${row('#/settings/list/carrier', '带货人', cnt('carrier'))}
      ${row('#/settings/list/category', '大类、价格和单件重量', `${cnt('category')} 类`)}
      ${row('#/settings/opening', '期初库存和余额')}
    </div>
    <span class="label">数据</span>
    <div class="card rows">
      ${row('#/settings/sync', '☁️ 云同步', await syncText())}
      <button type="button" class="row" id="exp"><span>导出备份</span><span class="right">${last ? `上次 ${fmtMD(last)}` : '还没导出过'} ›</span></button>
      <button type="button" class="row" id="imp"><span>导入备份</span><span class="right">›</span></button>
      <button type="button" class="row" id="csvCN"><span>导出中国店铺销售（CSV）</span><span class="right">›</span></button>
      <button type="button" class="row" id="csvBR"><span>导出巴西店铺账单（CSV）</span><span class="right">›</span></button>
    </div>
    <small class="hint">上次备份：${bd == null ? '还没备份过' : bd === 0 ? '今天' : `${bd} 天前`} · 本机数据长期保存：${kept ? '已开启' : kept === false ? '未开启（从主屏幕图标打开会更稳）' : '无法确认'}</small>
    <span class="label">其他</span>
    <div class="card rows">
      <button type="button" class="row" id="whoBtn"><span>本机记录人</span><span class="right">${WHO[w]} ›</span></button>
    </div>
    <span class="label">安全</span>
    <div class="card rows">
      ${row('#/settings/pin', '删除密码', pin ? '已设置' : '还没设置')}
      ${lr ? `<button type="button" class="row" id="undoReset"><span>撤销最近一次账户重置</span><span class="right">${ACCT_NAME[lr.acct]} · ${fmtMD(lr.at)} ›</span></button>`
        : '<div class="row"><span class="muted">撤销最近一次账户重置</span><span class="right">没有（保留 7 天）</span></div>'}
      ${lp ? `<button type="button" class="row" id="undoPoint"><span>撤销删除代收点「${esc(lp.name)}」</span><span class="right">${fmtMD(lp.at)} ›</span></button>` : ''}
      ${rsCN ? `<button type="button" class="row" id="undoCN"><span>撤销中国店铺数据重置</span><span class="right">${rsCN.ids.length} 条 · ${fmtMD(rsCN.at)} ›</span></button>` : ''}
      ${rsBR ? `<button type="button" class="row" id="undoBR"><span>撤销巴西店铺数据重置</span><span class="right">${rsBR.ids.length} 条 · ${fmtMD(rsBR.at)} ›</span></button>` : ''}
    </div>
    <span class="label">危险操作</span>
    <div class="card rows">
      <button type="button" class="row" id="resetCN"><span class="c-red" style="font-weight:600">重置中国店铺数据</span><span class="right">›</span></button>
      <button type="button" class="row" id="resetBR"><span class="c-red" style="font-weight:600">重置巴西店铺数据</span><span class="right">›</span></button>
    </div>
    <p class="foot">版本 ${VERSION}</p>`,
    bind() {
      $('#exp').addEventListener('click', () => doExport());
      $('#undoReset')?.addEventListener('click', undoReset);
      $('#undoPoint')?.addEventListener('click', undoPointDel);
      $('#undoCN')?.addEventListener('click', () => undoShopReset('cn'));
      $('#undoBR')?.addEventListener('click', () => undoShopReset('br'));
      $('#resetCN').addEventListener('click', () => resetShop('cn'));
      $('#resetBR').addEventListener('click', () => resetShop('br'));
      $('#csvCN').addEventListener('click', async () => exportChinaCSV(await F.loadFlow()));
      $('#csvBR').addEventListener('click', async () => exportShopCSV(M.shopRows(await F.loadFlow())));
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
          go(`#/settings/list/${type}`);
        } catch (err) { alert(err.message); }
      });
      if (!cur) return;
      $('#copyAll')?.addEventListener('click', () => copyText(pointCopyText(cur)));
      $('#toggle').addEventListener('click', async () => {
        await db.saveItem({ ...cur, active: cur.active === false }, await who());
        toast(cur.active === false ? '已启用' : '已停用');
        go(`#/settings/list/${type}`);
      });
      $('#del').addEventListener('click', async () => {
        if (await db.isReferenced(cur.id)) return alert('这项已经被记录用过，不能删除。可以点「停用」。');
        if (!confirm(`确定删除「${cur.name}」？`)) return;
        await db.deleteItem(cur.id, await who());
        toast('已删除');
        go(`#/settings/list/${type}`);
      });
    },
  };
}

async function openingView() {
  const [cur, f] = await Promise.all([db.getKV('opening'), F.loadFlow()]);
  const openList = [
    ...f.openStocks.slice().sort(byCreated).map((s) => `
      <div class="row" data-bid="${esc(s.id)}"><a href="#/settings/openstock/${s.stage}/${encodeURIComponent(s.id)}">${s.stage === 'point' ? `${esc(nameOf(f, s.pointId))}` : '巴西库存'} · ${esc(qtyText(f, s.qty))} ›<br><small class="hint">${esc(s.date || '')}${s.note ? ` · ${esc(s.note)}` : ''} · ${s.unitCost && Object.keys(s.qty).every((c) => s.unitCost[c] != null) ? '成本已填' : '成本待填'}</small></a>
        <button type="button" class="btn danger" data-delopen="${esc(s.id)}">删除</button></div>`),
    ...f.shipments.filter((s) => s.opening).sort(byCreated).map((s) => `
      <a class="row" href="#/ship/view/${encodeURIComponent(s.id)}" data-bid="${esc(s.id)}"><span>巴西在途 · ${esc(F.shipName(s, f))} · ${esc(qtyText(f, s.qty))}<br><small class="hint">${esc(s.date || '')} · ${F.SHIP_STATUS[s.status]}</small></span><span class="right">›</span></a>`),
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
          go('#/settings');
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
          go('#/settings/opening');
        } catch (err) { alert(err.message); }
      });
    },
  };
}

// ---------- 备份 ----------
async function doExport(opts = {}) {
  const data = { ...(await db.exportAll()), appVersion: VERSION };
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
      if (err.name === 'AbortError') { toast('已取消'); return false; }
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
  if (!opts.stay) render();
  return true;
}

async function doImport(file) {
  try {
    const data = JSON.parse(await file.text());
    db.validateBackup(data);
    const bv = data.appVersion || '';
    const verLine = bv === VERSION ? `备份版本：${bv}（和当前一样）` : `注意：这个备份是 ${bv ? `${bv} 版` : '旧版（没有版本号）'} 导出的，当前 App 是 ${VERSION} 版。导入后会自动转换成新格式。`;
    const cloudLine = sync.signedIn() ? '\n\n⚠️ 你已登录云同步：导入会同时覆盖云端数据，你们所有设备都会变成备份里的样子。' : '';
    const ok = confirm(`备份时间：${fmtTime(data.exportedAt)}\n${verLine}\n资料 ${data.items.length} 条、修改记录 ${data.log.length} 条。${cloudLine}\n\n确定用它替换本机全部数据？此操作不能撤销。建议先导出一次当前数据。`);
    if (!ok) return;
    await db.importAll(data);
    await migrate();
    toast('已恢复', 2500);
    go('#/home');
    render();
  } catch (err) {
    alert(`恢复失败：${err instanceof SyntaxError ? '文件内容不是有效的备份' : err.message}\n本机数据没有改动。`);
  }
}

// ---------- 云同步 ----------
async function syncText() {
  if (!sync.enabled()) return '未启用';
  if (!sync.signedIn()) return '未登录';
  const n = await sync.pendingCount();
  const st = sync.state;
  if (st.status === 'syncing') return '同步中…';
  if (st.status === 'offline') return `离线${n ? `，待上传 ${n} 条` : ''}`;
  if (st.status === 'error') return '出错了';
  if (st.status === 'out') return '要重新登录';
  return n ? `待上传 ${n} 条` : '已同步';
}

async function syncView() {
  const on = sync.enabled();
  const si = sync.signedIn();
  const st = sync.state;
  const pend = si ? await sync.pendingCount() : 0;
  const conf = si ? (await sync.getConflicts()).length : 0;
  const ago = st.lastOk ? Math.max(0, Math.round((Date.now() - st.lastOk) / 60000)) : null;
  const skew = Math.abs(st.skew || 0) > 120000;
  let body;
  if (!on) {
    body = `<div class="card"><span class="item-title">云同步还没启用</span><span class="hint">要先在 Firebase 后台建好项目，再把配置填进 App（js/firebase-config.js）。启用之前，数据只存在这部手机里。</span></div>`;
  } else if (!si) {
    body = `
    <form id="f" class="card form">
      <label class="field">邮箱<input name="email" type="email" autocomplete="username" autocapitalize="off" inputmode="email"></label>
      <label class="field">密码<input name="pw" type="password" autocomplete="current-password"></label>
      <button class="btn orange big" type="submit">登录并同步</button>
      <button class="btn block" type="button" id="forgot">忘记密码（发重置邮件）</button>
    </form>
    ${st.error ? `<div class="card"><span class="hint warn">${esc(st.error)}</span></div>` : ''}
    <div class="card"><span class="hint">账号由你在 Firebase 后台建好（你和老婆各一个）。第一次登录时：云端是空的，就把这部手机的数据传上去；云端已有数据，就用云端的替换这部手机上的。以后联网会自动同步。</span></div>`;
  } else {
    body = `
    <div class="card rows">
      <div class="row"><span>账号</span><span class="right">${esc(sync.accountEmail())}</span></div>
      <div class="row"><span>状态</span><span class="right">${esc(await syncText())}</span></div>
      <div class="row"><span>上次同步</span><span class="right">${ago == null ? '还没有' : ago === 0 ? '刚刚' : `${ago} 分钟前`}</span></div>
      <div class="row"><span>还没上传的改动</span><span class="right">${pend} 条</span></div>
    </div>
    ${st.status === 'error' && st.error ? `<div class="card"><span class="hint warn">${esc(st.error)}</span></div>` : ''}
    ${skew ? `<div class="card"><span class="hint warn">这部手机的时间和服务器相差超过 2 分钟。请把「设置 → 通用 → 日期与时间」打开“自动设置”，否则同一条记录两边都改时可能判断错谁更新。</span></div>` : ''}
    <button class="btn orange big" type="button" id="syncNow">立即同步</button>
    <div class="card rows">${`<a class="row" href="#/settings/conflicts"><span>同步冲突记录</span><span class="right">${conf} 条 ›</span></a>`}</div>
    <button class="btn block" type="button" id="signOut">退出登录</button>
    <div class="card"><span class="hint">联网并打开 App 时每分钟自动同步一次，录完一条几秒后也会同步。断网时照常录入，联网后自动补传。退出登录不会删除这部手机上的数据。</span></div>`;
  }
  return {
    title: '云同步',
    sub: si ? '两部手机的数据保持一致' : '登录后两部手机共用一份数据',
    back: ['#/settings', '设置'],
    html: body,
    bind() {
      $('#f')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fm = e.target;
        const btn = fm.querySelector('button[type=submit]');
        btn.disabled = true;
        btn.textContent = '登录中…';
        try {
          const r = await sync.signIn(fm.email.value, fm.pw.value, async (n) => confirm(`云端已经有数据了。\n\n这部手机上现有的 ${n} 条记录会被云端的数据替换掉（建议先到 设置 → 导出备份 存一份）。\n\n继续登录吗？`));
          if (!r.cancelled) { toast('已登录，正在同步'); go('#/settings'); }
        } catch (err) {
          alert(err.message);
        }
        render();
      });
      $('#forgot')?.addEventListener('click', async () => {
        const em = $('#f').email.value.trim();
        if (!em) return alert('先在上面填你的邮箱');
        try { await sync.resetPassword(em); alert('已发出重置密码邮件，请到邮箱里点链接设置新密码。'); } catch (err) { alert(err.message); }
      });
      $('#syncNow')?.addEventListener('click', async () => {
        $('#syncNow').disabled = true;
        await sync.syncNow();
        render();
      });
      $('#signOut')?.addEventListener('click', async () => {
        const n = await sync.pendingCount();
        if (!confirm(n ? `还有 ${n} 条改动没上传。退出后它们仍留在这部手机上，下次登录会继续上传。\n\n退出登录吗？` : '退出登录吗？这部手机上的数据不会删除。')) return;
        await sync.signOut();
        render();
      });
    },
  };
}

const TYPE_ZH = { order: '代收点订单', shipment: '发往巴西的货', sale: '销售订单', todo: '待处理', shopRec: '巴西店铺记账', brlSpend: '巴币开销', cnyIn: '注入采购资金', cnyOut: '手动支出', loan: '借款', supplierTx: '供应商账', supplier: '供应商', point: '代收点', channel: '渠道', category: '大类', carrier: '带货人', image: '图片', stockAdj: '代收点库存调整', openStock: '期初库存', shortage: '少货' };
const FIELD_ZH = { amount: '金额', date: '日期', note: '备注', qty: '数量', supplierId: '供应商', pointId: '代收点', tracking: '运单号', pay: '付款', paid: '已付', status: '状态', name: '名称', price: '价格', costPrice: '成本价', brl: '巴币', cny: '人民币', kg: '公斤', pricePerKg: '每公斤价', freightTotal: '运费', total: '总额', active: '启用', received: '实际到货', lost: '丢失', arrivedDate: '到达日期' };
const META_KEYS = new Set(['id', 'type', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy', 'dev', 'deleted']);
const short = (v) => { const t = typeof v === 'object' ? JSON.stringify(v) : String(v ?? '空'); return t.length > 40 ? `${t.slice(0, 40)}…` : t; };

async function conflictsView() {
  const list = await sync.getConflicts();
  const diff = (c) => {
    const me = c.from === 'me';
    if (!c.loser) return me ? '你在这部手机上删除了它，但另一部手机后来修改了它，所以它被恢复了。' : '另一部手机删除了它，但你后来又修改了它，所以保留了你的修改。';
    const head = me ? '你这部手机的修改，被另一部手机更晚的修改盖掉了。' : '另一部手机的修改，被你这部手机更晚的修改盖掉了。';
    if (!c.winner) return `${head}（它现在是被删除的状态）`;
    const keys = [...new Set([...Object.keys(c.loser), ...Object.keys(c.winner)])].filter((k) => !META_KEYS.has(k) && !['bu', 'bdev'].includes(k) && JSON.stringify(c.loser[k]) !== JSON.stringify(c.winner[k]));
    return `${head}${keys.slice(0, 5).map((k) => `${FIELD_ZH[k] || k}：被盖掉的是 ${short(c.loser[k])}，现在是 ${short(c.winner[k])}`).join('；')}`;
  };
  return {
    title: '同步冲突记录',
    sub: '同一条记录两部手机都改了，留下了更晚改的',
    back: ['#/settings/sync', '云同步'],
    html: list.length ? list.map((c, i) => `
      <div class="card">
        <span class="item-title">${esc(TYPE_ZH[c.type] || c.type)} · ${esc(fmtTime(c.at))}</span>
        <span class="hint">${esc(diff(c))}</span>
        ${c.loser ? `<button type="button" class="btn" data-keep="${i}">改回被盖掉的那一版</button>` : ''}
        <button type="button" class="btn block" data-ok="${i}">知道了</button>
      </div>`).join('') + '<button type="button" class="btn block" id="clr">全部清除</button>'
      : '<div class="card empty">没有冲突。同一条记录两边同时改的情况很少，真发生了会记在这里。</div>',
    bind() {
      $$('[data-keep]').forEach((b) => b.addEventListener('click', async () => {
        const c = list[Number(b.dataset.keep)];
        await db.saveItem(c.loser, await who());
        await sync.removeConflict(Number(b.dataset.keep));
        toast('已改回');
        render();
      }));
      $$('[data-ok]').forEach((b) => b.addEventListener('click', async () => { await sync.removeConflict(Number(b.dataset.ok)); render(); }));
      $('#clr')?.addEventListener('click', async () => { await sync.clearConflicts(); render(); });
    },
  };
}

// ---------- 删除密码：只存加密后的结果（PBKDF2），不存明文 ----------
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const validPin = (s) => /^\d{4,6}$/.test(s);

async function pinHash(pin, salt, iter) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, key, 256));
}

async function savePin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iter = 150000;
  await db.setKV('pin', { salt: b64(salt), iter, hash: await pinHash(pin, salt, iter), at: nowISO() });
}

async function checkPin(pin) {
  const p = await db.getKV('pin');
  if (!p || !validPin(pin || '')) return false;
  return (await pinHash(pin, unb64(p.salt), p.iter)) === p.hash;
}

const FORGOT_PIN = '忘了密码没有办法找回（App 里只存加密后的结果，谁也算不回原来的数字）。忘了的话只能清空本机数据：iPhone「设置 → Safari → 高级 → 网站数据」删除本网站的数据，或者删掉主屏幕上的 App 图标再重新添加。清空后用导出过的备份文件“导入备份”恢复。所以请经常导出备份。';

async function pinView(next) {
  const has = !!(await db.getKV('pin'));
  const pinInput = (name, label) => `<label class="field">${label}<input name="${name}" type="password" inputmode="numeric" autocomplete="off" maxlength="6"></label>`;
  return {
    title: has ? '修改删除密码' : '设置删除密码',
    sub: '重置店铺数据、删除有库存的代收点时要输入',
    back: ['#/settings', '设置'],
    html: `
    <form id="f" class="card form">
      ${has ? pinInput('old', '现在的密码') : ''}
      ${pinInput('p1', `${has ? '新' : ''}密码（4 到 6 位数字）`)}
      ${pinInput('p2', '再输一次')}
      <button class="btn orange big" type="submit">保存</button>
    </form>
    <div class="card"><span class="item-title">忘记密码怎么办</span><span class="hint">${FORGOT_PIN}</span></div>`,
    bind() {
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fm = e.target;
        if (has && !(await checkPin(fm.old.value))) return alert('现在的密码不对');
        if (!validPin(fm.p1.value)) return alert('密码要 4 到 6 位数字');
        if (fm.p1.value !== fm.p2.value) return alert('两次输入的不一样');
        await savePin(fm.p1.value);
        toast('密码已保存');
        go('#/settings');
      });
    },
  };
}

// 弹出输入密码的确认框，返回输入的密码；取消返回 null
function askSheet(title, msg, okText) {
  return new Promise((resolve) => {
    const m = document.createElement('div');
    m.className = 'sh-modal';
    m.innerHTML = `<div class="sh-sheet form"><div class="sh-handle"></div><h2>${esc(title)}</h2>
      <span class="hint">${esc(msg)}</span>
      <button class="btn danger-fill big" type="button" id="sheetOk">${esc(okText)}</button>
      <button class="btn block" type="button" id="sheetCancel">取消</button></div>`;
    const close = (v) => { if (m.parentNode) m.parentNode.removeChild(m); resolve(v); };
    m.addEventListener('click', (e) => { if (e.target === m) close(false); });
    document.body.appendChild(m);
    m.querySelector('#sheetCancel').addEventListener('click', () => close(false));
    m.querySelector('#sheetOk').addEventListener('click', () => close(true));
  });
}

function askPin(title, msg, okText = '确认删除', extra = '') {
  return new Promise((resolve) => {
    const m = document.createElement('div');
    m.className = 'sh-modal';
    m.innerHTML = `<form class="sh-sheet form" id="pinAsk"><div class="sh-handle"></div><h2>${esc(title)}</h2>
      <span class="hint">${esc(msg)}</span>${extra}
      <label class="field">密码<input name="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="6"></label>
      <button class="btn danger-fill big" type="submit">${esc(okText)}</button>
      <button class="btn block" type="button" id="pinCancel">取消</button></form>`;
    const close = (v) => { if (m.parentNode) m.parentNode.removeChild(m); resolve(v); };
    m.addEventListener('click', (e) => { if (e.target === m) close(null); });
    document.body.appendChild(m);
    m.querySelector('#pinCancel').addEventListener('click', () => close(null));
    m.querySelector('#pinAsk').addEventListener('submit', (e) => { e.preventDefault(); close({ pin: e.target.pin.value, form: e.target }); });
    setTimeout(() => m.querySelector('[name=pin]').focus(), 50);
  });
}

// 删掉一条记录时连带要删或要改的：订单 → 它的图片、少货、补发单；补发单删了 → 原少货回到待处理
function cascade(ids, f) {
  const del = new Set(ids);
  let grew = true;
  while (grew) {
    grew = false;
    for (const x of f.items) {
      if (del.has(x.id)) continue;
      const hit = (x.type === 'image' && del.has(x.orderId)) || (x.type === 'shortage' && del.has(x.orderId))
        || (x.type === 'order' && x.resendOf && del.has(x.resendOf)) || (x.type === 'cnyIn' && x.fromBrl && del.has(x.fromBrl));
      if (hit) { del.add(x.id); grew = true; }
    }
  }
  const puts = [];
  for (const id of del) {
    const x = f.byId[id];
    if (x?.type === 'order' && x.resendOf && !del.has(x.resendOf)) {
      const s = f.byId[x.resendOf];
      if (s && s.status === 'resent') puts.push({ ...s, status: 'open', resolution: null, resolvedAt: null });
    }
  }
  return { dels: [...del], puts };
}

const UNDO_DAYS = 7;

// 设置里的选项：两个重置按钮都不动
const KEEP_TYPES = ['supplier', 'point', 'carrier', 'channel', 'category', 'rate', 'openStock'];

// ---------- 重置中国店铺 / 巴西店铺的数据：要密码，重置前在本机自动备份，7 天内可撤销，两边互不影响 ----------
const SHOP_SIDE = { cn: '中国店铺', br: '巴西店铺' };
// 中国这边：设置里的选项（供应商、代收点、渠道、带货人、大类和价格、汇率、期初库存）和巴西店铺记录以外的全部
const inSide = (x, side) => (side === 'br' ? x.type === 'shopRec' : !KEEP_TYPES.includes(x.type) && x.type !== 'shopRec');
const SIDE_KV = { cn: ['acctReset', 'lastReset', 'stockHidden', 'lastPointDel'], br: [] };

async function resetShop(side) {
  if (!(await db.getKV('pin'))) {
    if (confirm('重置要先在设置里设一个删除密码。现在去设置？')) go('#/settings/pin');
    return;
  }
  const items = (await db.allItems()).filter((x) => inSide(x, side));
  const what = side === 'cn'
    ? '代收点订单、代收点库存、发往巴西的货、到货、中国店铺销售、采购账户（人民币、巴币开销）、供应商账、待处理'
    : '巴西店铺的全部记账记录';
  const ans = await askPin(`重置${SHOP_SIDE[side]}数据`, `将清空：${what}，共 ${items.length} 条。设置里的供应商、代收点、渠道、大类和价格都不动；${side === 'cn' ? '巴西' : '中国'}店铺不受影响。重置前会自动在本机备份，7 天内可以在 设置 → 安全 里撤销。`, '重置');
  if (!ans) return;
  if (!(await checkPin(ans.pin))) return alert('密码不对，没有重置');
  const kv = {};
  for (const k of SIDE_KV[side]) kv[k] = await db.getKV(k);
  await db.setKV(`shopReset_${side}`, { at: nowISO(), ids: items.map((x) => x.id), kv });
  await db.saveMany([], items.map((x) => x.id), await who());
  for (const k of SIDE_KV[side]) await db.setKV(k, null);
  if (side === 'br') { SHOP.inited = false; SHOP.amt = ''; }
  toast(`${SHOP_SIDE[side]}数据已重置`);
  render();
}

async function lastShopReset(side) {
  const r = await db.getKV(`shopReset_${side}`);
  if (!r) return null;
  if (daysSince(r.at) >= UNDO_DAYS) { await db.setKV(`shopReset_${side}`, null); return null; }
  return r;
}

async function undoShopReset(side) {
  const r = await lastShopReset(side);
  if (!r) return;
  if (!confirm(`撤销 ${fmtTime(r.at)} 的${SHOP_SIDE[side]}数据重置，恢复 ${r.ids.length} 条？\n重置以后新记的${SHOP_SIDE[side]}记录会保留。`)) return;
  await db.restoreDeleted(r.ids, await who());
  for (const [k, v] of Object.entries(r.kv || {})) await db.setKV(k, v);
  await db.setKV(`shopReset_${side}`, null);
  if (side === 'br') SHOP.inited = false;
  toast('已恢复');
  render();
}

// ---------- 账户重置：余额、个人垫资和流水从 0 重新开始（记录本身不删），7 天内可撤销 ----------
const ACCT_NAME = { cny: '人民币账户', brl: '巴币账户' };

async function resetAcct(acct) {
  if (!(await db.getKV('pin'))) {
    if (confirm('重置要先在设置里设一个删除密码。现在去设置？')) go('#/settings/pin');
    return;
  }
  const what = acct === 'cny'
    ? '人民币余额、个人垫资（还欠）和下面的流水都从 0 重新开始。订单、供应商账不受影响。'
    : '巴币开销的合计和下面的流水都从 0 重新开始。';
  const ans = await askPin(`重置${ACCT_NAME[acct]}`, `${what}重置前会自动保存，7 天内可以在 设置 → 撤销最近一次账户重置 恢复。`, '重置');
  if (!ans) return;
  if (!(await checkPin(ans.pin))) return alert('密码不对，没有重置');
  const cur = (await db.getKV('acctReset')) || {};
  await db.setKV('lastReset', { acct, prev: cur[acct] || null, at: nowISO() });
  await db.setKV('acctReset', { ...cur, [acct]: nowISO() });
  toast(`${ACCT_NAME[acct]}已重置`);
  render();
}

async function lastReset() {
  const r = await db.getKV('lastReset');
  if (!r) return null;
  if (daysSince(r.at) >= UNDO_DAYS) { await db.setKV('lastReset', null); return null; }
  return r;
}

async function undoReset() {
  const r = await lastReset();
  if (!r) return;
  if (!confirm(`撤销 ${fmtTime(r.at)} 对${ACCT_NAME[r.acct]}的重置？`)) return;
  const cur = (await db.getKV('acctReset')) || {};
  await db.setKV('acctReset', { ...cur, [r.acct]: r.prev });
  await db.setKV('lastReset', null);
  toast('已撤销重置');
  render();
}

// ---------- 左滑删除：记录类卡片向左滑出现“删除”，删之前确认 ----------
// data-bid：一条记录；data-swid：只能左滑删的（代收点库存 pt:… / 自动流水 acct:…）
const SWIPE = { open: null, until: 0 };

function closeSwipe() {
  const el = SWIPE.open;
  SWIPE.open = null;
  if (!el) return;
  el.classList.remove('swiped');
  const b = el.querySelector(':scope > .swdel');
  if (b) b.parentNode.removeChild(b);
}

function openSwipe(el) {
  closeSwipe();
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swdel';
  b.textContent = '删除';
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); swipeDelete(el); });
  el.appendChild(b);
  el.classList.add('swiped');
  SWIPE.open = el;
}

function setupSwipe() {
  SWIPE.open = null;
  $$('#main [data-bid], #main [data-swid]').forEach((el) => {
    if (el.classList.contains('sh-shell')) return; // 巴西店铺用旧记账器自己的左滑
    el.classList.add('swipeable');
    let sx = 0;
    let sy = 0;
    let dx = 0;
    let dir = null;
    el.addEventListener('touchstart', (e) => {
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; dx = 0; dir = null;
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      const ax = e.touches[0].clientX - sx;
      const ay = e.touches[0].clientY - sy;
      if (!dir && (Math.abs(ax) > 8 || Math.abs(ay) > 8)) dir = Math.abs(ax) > Math.abs(ay) ? 'x' : 'y';
      if (dir === 'x') dx = ax;
    }, { passive: true });
    el.addEventListener('touchend', () => {
      if (dir !== 'x') return;
      SWIPE.until = Date.now() + 400;
      if (dx < -40) openSwipe(el); else if (SWIPE.open === el) closeSwipe();
    });
  });
}

// 刚滑完的那一下点击不算；有打开的“删除”时，点别处只是收起来
document.addEventListener('click', (e) => {
  if (e.target.closest('.swdel')) return;
  if (Date.now() < SWIPE.until || SWIPE.open) {
    e.preventDefault();
    e.stopPropagation();
    if (Date.now() >= SWIPE.until) closeSwipe();
  }
}, true);

async function swipeDelete(el) {
  const f = await F.loadFlow();
  const w = await who();
  const swid = el.dataset.swid || '';
  closeSwipe();
  if (swid.startsWith('pt:')) return deletePointRow(swid.slice(3), f);
  if (swid.startsWith('lost:')) {
    const [, sid, cat] = swid.split(':');
    const sh = f.byId[sid];
    if (!sh) return;
    const n = sh.lost?.[cat] || 0;
    const lost = { ...sh.lost };
    delete lost[cat];
    await db.saveItem({ ...sh, lost, received: { ...sh.received, [cat]: (sh.received?.[cat] || 0) + n } }, w);
    render();
    return showUndo('已删除这条丢件', async () => {
      const y = await db.getItem(sid);
      if (y) await db.saveItem({ ...y, lost: sh.lost, received: sh.received }, await who());
      render();
    });
  }
  if (swid.startsWith('acct:')) {
    const x = f.byId[swid.slice(5)];
    if (!x) return;
    await db.saveItem({ ...x, acctHide: true }, w);
    render();
    return showUndo('已删除这条流水', async () => {
      const y = await db.getItem(x.id);
      if (y) await db.saveItem({ ...y, acctHide: false }, await who());
      render();
    });
  }
  const x = f.byId[el.dataset.bid];
  if (!x) return;
  const { dels, puts } = cascade([x.id], f);
  const before = [...dels, ...puts.map((p) => p.id)].map((id) => f.byId[id]).filter(Boolean);
  await db.saveMany(puts, dels, w);
  render();
  showUndo('已删除', async () => { await db.saveMany(before, [], await who()); render(); });
}

// 底部的“已删除 · 撤销”，5 秒后自动收起
const UNDO = { timer: null };
function showUndo(msg, fn) {
  let bar = $('#undoBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'undoBar';
    bar.className = 'undobar';
    document.body.appendChild(bar);
  }
  bar.innerHTML = `<span>${esc(msg)}</span><button type="button">撤销</button>`;
  const hide = () => bar.classList.remove('show');
  clearTimeout(UNDO.timer);
  requestAnimationFrame(() => bar.classList.add('show'));
  UNDO.timer = setTimeout(hide, 5000);
  bar.querySelector('button').onclick = async () => {
    clearTimeout(UNDO.timer);
    hide();
    await fn();
    toast('已撤销');
  };
}

// 删掉代收点库存里的一条：清除它的库存（记一笔库存清除），这一条不再显示；设置里的代收点不动
// 还有库存的：要输密码，删除前在本机备份（7 天内可在设置里撤销）
async function deletePointRow(pid, f) {
  const st = F.pointStock(f)[pid] || {};
  const pos = Object.fromEntries(Object.entries(st).filter(([, q]) => q > 0));
  const n = F.sumQty(pos);
  const name = nameOf(f, pid);
  if (n > 0) {
    if (!(await db.getKV('pin'))) {
      if (confirm('删除还有库存的代收点，要先在设置里设一个删除密码。现在去设置？')) go('#/settings/pin');
      return;
    }
    const ans = await askPin(`删除「${name}」`, `该代收点还有库存（${qtyText(f, pos)}），删除后库存一并清除。删除前会自动在本机备份，7 天内可以在 设置 → 安全 里撤销。`, '删除');
    if (!ans) return;
    if (!(await checkPin(ans.pin))) return alert('密码不对，没有删除');
  }
  const w = await who();
  const adj = n > 0 ? await db.saveItem({ type: 'stockAdj', pointId: pid, date: today(), qty: pos, note: '左滑删除代收点时清除的库存' }, w) : null;
  const hidden = await db.getKV('stockHidden', {});
  await db.setKV('stockHidden', { ...hidden, [pid]: true });
  const rec = { at: nowISO(), pid, name, adjId: adj?.id || null };
  if (adj) await db.setKV('lastPointDel', rec);
  render();
  showUndo('已删除', () => undoPointDel(rec));
}

async function lastPointDel() {
  const r = await db.getKV('lastPointDel');
  if (!r) return null;
  if (daysSince(r.at) >= UNDO_DAYS) { await db.setKV('lastPointDel', null); return null; }
  return r;
}

async function undoPointDel(rec) {
  const r = rec?.pid ? rec : await lastPointDel();
  if (!r) return;
  if (!rec?.pid && !confirm(`撤销删除代收点「${r.name}」？库存会恢复。`)) return;
  if (r.adjId) await db.saveMany([], [r.adjId], await who());
  const h = { ...(await db.getKV('stockHidden', {})) };
  delete h[r.pid];
  await db.setKV('stockHidden', h);
  const last = await db.getKV('lastPointDel');
  if (last && last.at === r.at) await db.setKV('lastPointDel', null);
  render();
}

// ---------- 新建 / 录入：从屏幕下方升起的半屏面板，保存后收回，停在原页面 ----------
const SHEET = { el: null };
const isFormRoute = (p) => p.includes('new') || p.includes('edit') || (p[0] === 'sendout' && p[1] === 'opening')
  || (p[0] === 'ledger' && p[1] === 'tx') || (p[0] === 'settings' && p[1] === 'openstock');
const routeParts = (h) => (h.replace(/^#\/?/, '') || 'home').split('/');

function closeFormSheet() {
  const el = SHEET.el;
  SHEET.el = null;
  if (!el) return;
  el.classList.remove('show');
  setTimeout(() => el.parentNode && el.parentNode.removeChild(el), 260);
}

async function openFormSheet(parts) {
  let v;
  try {
    v = await (views[parts[0]] || views.home)(parts);
  } catch (err) {
    return alert(err.message);
  }
  closeFormSheet();
  const wrap = document.createElement('div');
  wrap.className = 'fsheet-wrap';
  wrap.innerHTML = `<div class="fsheet" role="dialog" aria-label="${esc(v.title)}"><div class="fs-handle"></div>
    <div class="fs-head"><div><h2>${esc(v.title)}</h2>${v.sub ? `<div class="sub">${esc(v.sub)}</div>` : ''}</div><button type="button" class="fs-x" aria-label="关闭">✕</button></div>
    <div class="fs-body"><div class="fs-inner">${v.html}</div></div></div>`;
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('.fs-x')) closeFormSheet(); });
  document.body.appendChild(wrap);
  SHEET.el = wrap;
  requestAnimationFrame(() => wrap.classList.add('show'));
  await v.bind?.();
}

// 保存后跳转：面板里保存的，收回面板、停在原页面；否则正常跳转
function go(h) {
  if (SHEET.el) { closeFormSheet(); render(); return; }
  if (location.hash === h) render(); else location.hash = h;
}

// 点到“新建 / 修改”的链接：不整页跳转，从下方升起面板
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="#/"]');
  if (!a || e.defaultPrevented) return;
  const parts = routeParts(a.getAttribute('href'));
  if (!isFormRoute(parts) || !render.lastHash || isFormRoute(routeParts(render.lastHash))) return;
  e.preventDefault();
  openFormSheet(parts);
});

// ---------- 路由 ----------
// ---------- 路由 ----------
async function render() {
  closeFormSheet();
  const parts = routeParts(location.hash);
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
    <div class="head"><div class="head-row"><h1>${esc(v.title)}</h1>${v.action ? `<a class="head-act" href="${v.action[0]}">${esc(v.action[1])}</a>` : ''}</div>${v.sub ? `<div class="sub">${esc(v.sub)}</div>` : ''}</div>`;
  $('#top').innerHTML = v.top ?? (v.noHead ? '' : head);
  $('#main').innerHTML = v.html + (v.nav ? '' : '<a class="btn home block" href="#/home">返回主页</a>');
  $('#main').classList.toggle('fill', !!v.fill);
  document.body.classList.toggle('home-fill', !!v.fill);
  document.body.classList.toggle('small-title', !!v.smallTitle);
  document.title = `${v.title} · Mailatu 采购`;
  const nav = $('#nav');
  nav.hidden = !v.nav;
  document.body.classList.toggle('has-nav', !!v.nav);
  const tab = tabOf[parts[0]] || 'home';
  $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  await v.bind?.();
  setupSwipe();
  const here = location.hash || '#/home';
  if (render.lastHash !== here) $('#scroll').scrollTop = 0;
  render.lastHash = here;
}

// ---------- 屏幕高度：弹出键盘时整个 App 缩到键盘上方，收起后恢复，不留白、不乱跳 ----------
function setupViewport() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  const fit = () => {
    if (window.scrollY || window.scrollX) window.scrollTo(0, 0);
    if (!vv) return;
    const full = root.clientHeight;
    const kb = full - vv.height > 120;
    document.body.classList.toggle('kb', kb);
    root.style.setProperty('--app-h', kb ? `${vv.height}px` : '100%');
    root.style.setProperty('--app-top', kb ? `${Math.max(0, vv.offsetTop)}px` : '0px');
  };
  vv?.addEventListener('resize', fit);
  vv?.addEventListener('scroll', fit);
  window.addEventListener('scroll', fit);
  window.addEventListener('orientationchange', () => setTimeout(fit, 300));
  // 点输入框时，把它滚到内容区中间（键盘弹出后再滚一次）
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!el.matches?.('input, textarea, select') || !el.closest('#scroll, .fs-body')) return;
    setTimeout(() => { fit(); el.scrollIntoView({ block: 'center' }); }, 350);
  });
  document.addEventListener('focusout', () => setTimeout(fit, 100));
  // 标题和底部标签上拖动时不让整页被拖动
  for (const id of ['top', 'nav']) $(`#${id}`).addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  fit();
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

// 旧版本的数据换成新格式（只做一次也没关系，重复做不会出错）
async function migrate() {
  // 0.9.0：还没处理的旧“少货”搬到待处理备忘录（原记录保留，标记已搬，不会重复搬）
  const shorts = (await db.listType('shortage')).filter((s) => s.status === 'open' && !s.migrated);
  if (shorts.length) {
    await db.saveMany(shorts.flatMap((s) => [
      { ...s, migrated: true },
      { id: `todo-${s.id}`, type: 'todo', status: 'open', date: s.date || today(), supplierId: s.supplierId, qty: { ...s.qty }, note: '从旧的少货记录搬过来', fromShortage: s.id },
    ]), [], 'me');
  }
  // 0.6.0 的“每日营业额”换成巴西店铺账里的“营业收入”
  const revs = await db.listType('revenue');
  if (revs.length) {
    await db.saveMany(revs.map((r) => ({
      id: `shop-rev-${r.date}`, type: 'shopRec', kind: 'income', cat: '营业收入', icon: '💰', amount: r.brl || 0, account: '一店',
      date: new Date(`${r.date}T12:00:00`).toISOString(),
    })), revs.map((r) => r.id), 'me');
  }
}

async function start() {
  try {
    await seedIfNeeded();
    await migrate();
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
  sync.init(() => { if (!SHEET.el && !document.activeElement?.matches?.('input, textarea, select')) render(); });
  db.onChange(() => {
    const busy = SHEET.el || document.activeElement?.matches?.('input, textarea, select');
    if (!busy) render();
  });
  // 金额框：离开时加千分位（1,234.50），点进去时去掉，方便改
  document.addEventListener('focusout', (e) => {
    const el = e.target;
    if (!el.matches?.('[data-money]')) return;
    const n = parseNum(el.value);
    if (n != null && !Number.isNaN(n)) el.value = num2(n);
  });
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!el.matches?.('[data-money]') || !el.value.includes('.')) return;
    el.value = el.value.replace(/,/g, '').replace(/\.00$/, '');
  });
  setupViewport();
  await render();
  setupSW();
}

start();

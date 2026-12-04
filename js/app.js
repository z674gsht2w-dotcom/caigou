import * as db from './db.js';

const VERSION = '0.2.1';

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
      { k: 'note', label: '备注', type: 'textarea' },
    ],
    sub: (x) => [x.refPrice != null ? `参考价 ¥${num2(x.refPrice)}` : '参考价未填', x.unitWeight != null ? `${num2(x.unitWeight, 0)} 克/件` : '重量未填', x.note].filter(Boolean).join(' · '),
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
  { k: 'shortageEvery', label: '少货未处理，每几天提醒一次', unit: '天' },
  { k: 'atPoint', label: '货在代收点超过几天没发出', unit: '天' },
  { k: 'noTracking', label: '发出超过几天没填单号或航班号', unit: '天' },
  { k: 'unsettledEvery', label: '货到了没结算或没填运费，每几天提醒', unit: '天' },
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
// 流程记录在 B、C 部分加入；现在先返回 0
async function stageStats() {
  return {
    courier: { orders: 0, pcs: 0 },
    collect: { toCheck: 0, stockPcs: 0 },
    transit: { batches: 0, pcs: 0 },
    arrival: { toCheck: 0, stockPcs: 0 },
    shortages: 0,
  };
}

async function reminders() {
  const [opening, rates, lastBackup, items] = await Promise.all([
    db.getKV('opening'), db.listType('rate'), db.getKV('lastBackup'), db.allItems(),
  ]);
  const of = (t) => items.filter((x) => x.type === t && x.active !== false);
  const curM = monthKey();
  const tips = [];
  if (!isStandalone()) tips.push({ text: '用 Safari「分享 → 添加到主屏幕」，以后从主屏幕图标打开（数据更安全，断网也能用）' });
  if (!opening) tips.push({ text: '还没填期初余额', href: '#/settings/opening' });
  if (!rates.some((r) => r.month === curM)) tips.push({ text: `本月（${curM}）汇率还没填`, href: '#/settings/rates' });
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
  const [opening, ins] = await Promise.all([db.getKV('opening'), db.listType('cnyIn')]);
  let cny = opening?.cny ?? 0;
  let debt = opening?.debt ?? 0;
  for (const x of ins) {
    if (x.id === excludeId) continue;
    cny += (x.amount || 0) - (x.repay || 0);
    debt -= x.repay || 0;
  }
  const r2 = (n) => Math.round(n * 100) / 100;
  return { hasOpening: !!opening, cny: r2(cny), debt: r2(debt) };
}

async function brlState() {
  const rows = (await db.listType('brlSpend')).sort(byDateDesc);
  const m = monthKey();
  const month = rows.filter((x) => (x.date || '').startsWith(m));
  return {
    rows,
    monthTotal: month.reduce((s, x) => s + (x.brl || 0), 0),
    monthCount: month.length,
    total: rows.reduce((s, x) => s + (x.brl || 0), 0),
    lastRate: rows[0]?.rate ?? null,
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
      ${stat('#/pending', '待处理', `${pendingCount} 件事`, `少货 ${st.shortages} · 提醒 ${tips.length}`, 'cream')}
    </div>
    <a class="card cream acct" href="#/acct/cny">
      <span class="label">采购账户 · 人民币余额 ›</span>
      <span class="acct-n">${acct.hasOpening ? fmtCNY(acct.cny) : '—'}</span>
      <div class="kv"><span>个人垫资（还欠）</span><span>${acct.hasOpening ? fmtCNY(acct.debt) : '—'}</span></div>
    </a>
    <a class="card acct" href="#/acct/brl">
      <span class="label">巴币开销 · 本月 ›</span>
      <span class="acct-n">${fmtBRL(brl.monthTotal)}</span>
      <div class="kv"><span>${brl.monthCount} 笔</span><span>${brl.lastRate ? `最近汇率 1 巴币 = ${num2(brl.lastRate, 4)} 元` : '还没有记录'}</span></div>
    </a>`,
  };
};

// 人民币账户：注入采购资金
views.acct = async (parts) => {
  if (parts[1] === 'brl') return parts[2] === 'edit' ? brlEditView(parts[3]) : brlView();
  if (parts[2] === 'edit') return cnyEditView(parts[3]);
  const [acct, ins] = await Promise.all([accountState(), db.listType('cnyIn')]);
  ins.sort(byDateDesc);
  return {
    title: '人民币账户',
    sub: '采购资金（只记数字）',
    back: ['#/home', '进货物流'],
    html: `
    <div class="card cream">
      <span class="label">人民币余额</span>
      <span class="acct-n">${fmtCNY(acct.cny)}</span>
      <div class="kv"><span>个人垫资（还欠）</span><span>${fmtCNY(acct.debt)}</span></div>
      ${acct.hasOpening ? '' : '<small class="hint warn">还没填期初余额，上面从 0 算起。去 设置 → 期初库存和余额 填写</small>'}
    </div>
    <a class="btn orange big" href="#/acct/cny/edit/new">＋ 注入采购资金</a>
    <span class="label">注入记录</span>
    ${ins.length ? `<div class="card rows">${ins.map((x) => `
      <a class="row" href="#/acct/cny/edit/${encodeURIComponent(x.id)}">
        <span>${esc(x.date)}${x.note ? ` · ${esc(x.note)}` : ''}<br><small class="hint">${x.repay ? `其中还垫资 ${fmtCNY(x.repay)}，进采购资金 ${fmtCNY(x.amount - x.repay)}` : '全部进采购资金'}</small></span>
        <span class="right">+${fmtCNY(x.amount)} ›</span>
      </a>`).join('')}</div>` : '<div class="card empty">还没有注入记录</div>'}
    <p class="note">货款、人民币运费、借款等在 D 部分接上，余额会自动扣减。</p>`,
  };
};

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
    </div>
    <a class="btn orange big" href="#/acct/brl/edit/new">＋ 记一笔巴币开销</a>
    ${Object.keys(groups).length ? Object.entries(groups).map(([m, rows]) => `
      <span class="label">${m} · 合计 ${fmtBRL(rows.reduce((s, x) => s + (x.brl || 0), 0))}</span>
      <div class="card rows">${rows.map((x) => `
        <a class="row" href="#/acct/brl/edit/${encodeURIComponent(x.id)}">
          <span>${esc(x.date)}${x.note ? ` · ${esc(x.note)}` : ''}<br><small class="hint">汇率 1 巴币 = ${x.rate != null ? num2(x.rate, 4) : '—'} 元</small></span>
          <span class="right">${fmtBRL(x.brl)} ›</span>
        </a>`).join('')}</div>`).join('') : '<div class="card empty">还没有记录</div>'}`,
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

views.order = async () => ({ title: '新建订单', sub: '供应商在设置里添加', back: ['#/home', '进货物流'], html: later('B', '新建订单') });
views.courier = async () => ({ title: '快递在途', sub: '点“已签收”，货进代收点', back: ['#/home', '进货物流'], html: later('B', '快递在途') });
views.collect = async () => ({ title: '代收点', sub: '核对数量', back: ['#/home', '进货物流'], html: later('B', '代收点核对和库存') });
views.transit = async () => ({ title: '巴西在途', sub: '到了就点“到巴西了”去核对', back: ['#/home', '进货物流'], html: later('C', '巴西在途') });
views.arrival = async () => ({ title: '巴西到货核对', sub: '核对实收数量', back: ['#/home', '进货物流'], html: later('C', '巴西到货核对') });

views.pending = async () => {
  const tips = await reminders();
  return {
    title: '待处理',
    sub: '少货和提醒',
    back: ['#/home', '进货物流'],
    html: `
    <span class="label">少货</span>
    <div class="card empty">代收点少收的件会显示在这里（B 部分做）</div>
    <span class="label">提醒</span>
    ${tips.length ? `<div class="card rows">${tips.map((t) => t.href
      ? `<a class="row" href="${t.href}"><span${t.warn ? ' style="color:var(--orange)"' : ''}>${esc(t.text)}</span><span class="right">›</span></a>`
      : `<div class="row"><span>${esc(t.text)}</span></div>`).join('')}</div>`
      : '<div class="card empty">没有提醒</div>'}`,
  };
};

views.china = async () => {
  const d = new Date();
  return { title: '中国货', sub: `销售与库存 · ${d.getMonth() + 1}月`, nav: true, html: later('E', '各大类销售、巴西库存') };
};

views.brazil = async () => {
  const d = new Date();
  return { title: '巴西店铺', sub: `营业额与利润 · ${d.getMonth() + 1}月`, nav: true, html: later('E', '营业额、本月利润（月报）') };
};

views.settings = async (parts) => {
  const sub = parts[1];
  if (sub === 'list') return listView(parts[2]);
  if (sub === 'edit') return editView(parts[2], parts[3]);
  if (sub === 'rates') return ratesView();
  if (sub === 'rate') return rateEditView(parts[2]);
  if (sub === 'opening') return openingView();
  if (sub === 'reminders') return remindersView();
  if (sub === 'money') {
    return {
      title: '汇款进账户 / 借款 / 还款',
      back: ['#/settings', '设置'],
      html: `
      <div class="card rows">
        <a class="row" href="#/acct/cny/edit/new"><span>注入采购资金（人民币）</span><span class="right">可同时还个人垫资 ›</span></a>
        <a class="row" href="#/acct/brl/edit/new"><span>记一笔巴币开销</span><span class="right">›</span></a>
      </div>
      <div class="card rows">
        <a class="row" href="#/acct/cny"><span>人民币账户明细</span><span class="right">›</span></a>
        <a class="row" href="#/acct/brl"><span>巴币开销明细</span><span class="right">›</span></a>
      </div>
      <p class="note">“向个人借入”（增加个人垫资）在 D 部分做。</p>`,
    };
  }
  if (sub === 'ledger') return { title: '供应商账', back: ['#/settings', '设置'], html: later('D', '每家供应商的账（货款、付款、退款，谁欠谁）') };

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
      ${row('#/settings/ledger', '供应商账', `${cnt('supplier')} 家`)}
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
  const curM = monthKey();
  const has = rows.some((r) => r.month === curM);
  return {
    title: '提交本月汇率和支出',
    back: ['#/settings', '设置'],
    html: `
    <p class="note">每月填一个汇率：当月汇回中国汇款汇率的中间值，不用很精确。货款按发出当月、运费按发生当月换算，换算后固定。</p>
    <a class="btn orange big" href="#/settings/rate/${has ? curM : 'new'}">${has ? `修改本月（${curM}）汇率` : `填本月（${curM}）汇率`}</a>
    <span class="label">每月汇率</span>
    ${rows.length ? `<div class="card rows">${rows.map((r) => `
      <a class="row" href="#/settings/rate/${r.month}"><span>${r.month}</span><span class="right">1 巴币 = ${num2(r.rate, 4)} 元 ›</span></a>`).join('')}</div>`
      : '<div class="card empty">还没有汇率</div>'}
    <span class="label">本月支出</span>
    ${later('E', '月报要用的总营业额、总支出')}`,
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
  const cur = await db.getKV('opening');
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
    ${later('C', '现有的货从任意一步录入（代收点库存、巴西在途、巴西库存）')}`,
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

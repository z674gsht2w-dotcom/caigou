import * as db from './db.js';

const VERSION = '0.1.0';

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
const ENT = {
  supplier: {
    title: '供应商',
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
    title: '中国代收点',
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
    title: '发往巴西渠道',
    fields: [
      { k: 'name', label: '名称', req: true },
      { k: 'currency', label: '运费币种（默认）', type: 'select', opts: [['CNY', '人民币'], ['BRL', '巴币']], def: 'BRL' },
      { k: 'pricePerKg', label: '每公斤单价', type: 'num', unit: '/公斤', hint: '含税。用来给运费算建议数，实际运费以你填的为准' },
      { k: 'note', label: '备注', type: 'textarea' },
    ],
    sub: (x) => `${CUR[x.currency] || ''}${x.pricePerKg != null ? ` · ${fmtMoney(x.pricePerKg, x.currency)}/公斤` : ' · 单价未填'}`,
  },
  category: {
    title: '大类',
    fields: [
      { k: 'name', label: '名称', req: true },
      { k: 'refPrice', label: '参考进货价', type: 'num', unit: '元/件', hint: '按整包填总成本时，用这个比例拆到各大类' },
      { k: 'unitWeight', label: '单件重量', type: 'num', unit: '克/件', hint: '每类称一次即可。混装运费按重量分摊' },
      { k: 'note', label: '备注', type: 'textarea' },
    ],
    sub: (x) => [x.refPrice != null ? `参考价 ¥${num2(x.refPrice)}` : '参考价未填', x.unitWeight != null ? `${num2(x.unitWeight, 0)} 克/件` : '重量未填', x.note].filter(Boolean).join(' · '),
  },
};

// 第一次打开时填入的默认大类和渠道（只有名称和币种，不含金额）
const SEED = {
  category: [
    { name: '花纹' }, { name: '卡包' }, { name: '铁壳' }, { name: '钢化膜' }, { name: '其他', note: '镜头膜、挂绳等' },
  ],
  channel: [
    { name: '快递小包', currency: 'CNY' }, { name: '空运', currency: 'BRL' }, { name: '海运', currency: 'BRL', note: '少量' }, { name: '人带', currency: 'BRL' },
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

const byCreated = (a, b) => (a.createdAt || '').localeCompare(b.createdAt || '');

// ---------- 表单 ----------
function fieldHTML(f, val) {
  const v = val ?? f.def ?? '';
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
  return `<label class="field"><span class="lbl">${esc(f.label)}${f.req ? ' <b class="req">*</b>' : ''}</span>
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

// ---------- 页面 ----------
const views = {};

views.home = async () => {
  const [opening, rates, lastBackup, items] = await Promise.all([
    db.getKV('opening'), db.listType('rate'), db.getKV('lastBackup'), db.allItems(),
  ]);
  const of = (t) => items.filter((x) => x.type === t && x.active !== false);
  const curM = monthKey();
  const rate = rates.find((r) => r.month === curM);

  const tips = [];
  if (!isStandalone()) tips.push({ text: '建议用 Safari「分享 → 添加到主屏幕」，以后从主屏幕图标打开（数据更安全，断网也能用）' });
  if (!opening) tips.push({ text: '还没填期初余额', href: '#/settings/opening' });
  if (!rate) tips.push({ text: `本月（${curM}）汇率还没填`, href: '#/settings/rates' });
  if (!of('supplier').length) tips.push({ text: '还没添加供应商', href: '#/settings/list/supplier' });
  if (!of('point').length) tips.push({ text: '还没添加代收点', href: '#/settings/list/point' });
  const catMissing = of('category').filter((c) => c.refPrice == null || c.unitWeight == null);
  if (catMissing.length) tips.push({ text: `${catMissing.length} 个大类还没填参考进货价或单件重量`, href: '#/settings/list/category' });
  const chMissing = of('channel').filter((c) => c.pricePerKg == null);
  if (chMissing.length) tips.push({ text: `${chMissing.length} 个渠道还没填每公斤单价`, href: '#/settings/list/channel' });
  const bd = daysSince(lastBackup);
  if (bd == null) tips.push({ text: '还没导出过备份', href: '#/settings/backup', warn: true });
  else if (bd >= 7) tips.push({ text: `已经 ${bd} 天没导出备份`, href: '#/settings/backup', warn: true });

  const stages = ['国内在途', '代收点', '少货待处理', '运往巴西途中', '巴西未拆包'];
  const cny = opening?.cny ?? null;
  const debt = opening?.debt ?? null;

  return {
    title: 'Mailatu 采购',
    html: `
    <section class="acct">
      <div class="acct-card main">
        <div class="acct-name">人民币账户</div>
        <div class="acct-num">${fmtCNY(cny)}</div>
        <div class="acct-sub">欠个人资金 ${fmtCNY(debt)}</div>
      </div>
      <div class="acct-card">
        <div class="acct-name">巴币账户 · 本月支出</div>
        <div class="acct-num">${fmtBRL(0)}</div>
        <div class="acct-sub">${rate ? `本月汇率 1 巴币 = ${num2(rate.rate, 4)} 元` : '本月汇率未填'}</div>
      </div>
    </section>

    ${tips.length ? `<h3 class="sec">提醒</h3><div class="card list">${tips.map((t) =>
      t.href ? `<a class="row tip ${t.warn ? 'warn' : ''}" href="${t.href}"><span>${esc(t.text)}</span><span class="chev">›</span></a>`
             : `<div class="row tip"><span>${esc(t.text)}</span></div>`).join('')}</div>` : ''}

    <h3 class="sec">各阶段</h3>
    <div class="card list">
      ${stages.map((s) => `<div class="row"><span>${s}</span><span class="muted">0 件 · —</span></div>`).join('')}
    </div>
    <p class="foot">流程记录在第 2、3 步做好后显示 · 版本 ${VERSION}</p>`,
  };
};

views.flow = async () => ({
  title: '记录',
  html: `<div class="card empty">流程记录（供应商发出 → 代收点 → 发往巴西 → 到货 → 上架）<br>在第 2、3 步做。</div>`,
});

views.ledger = async () => ({
  title: '供应商账',
  html: `<div class="card empty">供应商账和采购账户在第 5 步做。</div>`,
});

views.settings = async (parts) => {
  const sub = parts[1];
  if (sub === 'list') return listView(parts[2]);
  if (sub === 'edit') return editView(parts[2], parts[3]);
  if (sub === 'rates') return ratesView();
  if (sub === 'rate') return rateEditView(parts[2]);
  if (sub === 'opening') return openingView();
  if (sub === 'reminders') return remindersView();
  if (sub === 'backup') return backupView();

  const w = await who();
  const items = await db.allItems();
  const cnt = (t) => items.filter((x) => x.type === t && x.active !== false).length;
  const row = (href, label, extra = '') => `<a class="row" href="${href}"><span>${label}</span><span class="muted">${extra} <span class="chev">›</span></span></a>`;
  return {
    title: '设置',
    html: `
    <h3 class="sec">本机记录人</h3>
    <div class="card"><div class="seg" id="whoSeg">
      ${Object.entries(WHO).map(([k, v]) => `<button type="button" data-who="${k}" class="${k === w ? 'on' : ''}">${v}</button>`).join('')}
    </div><small class="hint pad">每条记录和更正都会记下是谁做的</small></div>

    <h3 class="sec">固定选项</h3>
    <div class="card list">
      ${row('#/settings/list/supplier', '供应商', cnt('supplier'))}
      ${row('#/settings/list/point', '中国代收点', cnt('point'))}
      ${row('#/settings/list/channel', '发往巴西渠道', cnt('channel'))}
      ${row('#/settings/list/category', '大类', cnt('category'))}
    </div>

    <h3 class="sec">金额</h3>
    <div class="card list">
      ${row('#/settings/rates', '每月汇率', items.filter((x) => x.type === 'rate').length)}
      ${row('#/settings/opening', '期初余额')}
    </div>

    <h3 class="sec">其他</h3>
    <div class="card list">
      ${row('#/settings/reminders', '提醒天数')}
      ${row('#/settings/backup', '备份与恢复')}
    </div>
    <p class="foot">版本 ${VERSION}</p>`,
    bind() {
      $$('#whoSeg button').forEach((b) => b.addEventListener('click', async () => {
        await db.setKV('who', b.dataset.who);
        toast(`本机记录人：${WHO[b.dataset.who]}`);
        render();
      }));
    },
  };
};

async function listView(type) {
  const E = ENT[type];
  if (!E) throw new Error('页面不存在');
  const rows = (await db.listType(type)).sort(byCreated);
  const card = (x) => `
    <div class="item ${x.active === false ? 'off' : ''}">
      <a class="item-main" href="#/settings/edit/${type}/${encodeURIComponent(x.id)}">
        <div class="item-title">${esc(x.name)}${x.active === false ? ' <span class="badge">已停用</span>' : ''}</div>
        <div class="item-sub">${esc(E.sub(x))}</div>
      </a>
      ${type === 'point' ? `<div class="item-acts">
        ${x.code ? `<button type="button" class="btn sm" data-copy="code" data-id="${esc(x.id)}">复制代号</button>` : ''}
        <button type="button" class="btn sm" data-copy="all" data-id="${esc(x.id)}">复制地址+代号</button>
      </div>` : ''}
    </div>`;
  return {
    title: E.title,
    back: '#/settings',
    html: `
      ${rows.length ? `<div class="items">${rows.map(card).join('')}</div>` : `<div class="card empty">还没有${E.title}</div>`}
      <a class="btn primary block" href="#/settings/edit/${type}/new">＋ 添加${E.title}</a>`,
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
    title: `${cur ? '修改' : '添加'}${E.title}`,
    back: `#/settings/list/${type}`,
    html: `
    <form id="f" class="card form">
      ${E.fields.map((f) => fieldHTML(f, cur?.[f.k])).join('')}
      <button class="btn primary block" type="submit">保存</button>
    </form>
    ${cur ? `<div class="card form">
      ${type === 'point' ? `<button type="button" class="btn block" id="copyAll">复制地址+代号</button>` : ''}
      <button type="button" class="btn block" id="toggle">${cur.active === false ? '重新启用' : '停用（不再出现在选项里）'}</button>
      <button type="button" class="btn danger block" id="del">删除</button>
      <small class="hint pad">已经被记录用过的不能删除，只能停用。<br>创建：${esc(WHO[cur.createdBy] || '')} ${fmtTime(cur.createdAt)}；最后修改：${esc(WHO[cur.updatedBy] || '')} ${fmtTime(cur.updatedAt)}</small>
    </div>` : ''}`,
    bind() {
      $('#f').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const data = readForm(e.target, E.fields);
          const same = (await db.listType(type)).find((x) => x.id !== id && x.name.trim() === data.name);
          if (same) throw new Error(`已经有叫「${data.name}」的${E.title}了`);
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
  return {
    title: '每月汇率',
    back: '#/settings',
    html: `
    <p class="note">每月填一个：当月汇回中国汇款汇率的中间值，不用很精确。<br>货款按发出当月、运费按发生当月换算，换算后固定，不随以后改汇率变化。</p>
    ${rows.length ? `<div class="card list">${rows.map((r) => `
      <a class="row" href="#/settings/rate/${r.month}">
        <span>${r.month}</span>
        <span class="muted">1 巴币 = ${num2(r.rate, 4)} 元 <span class="chev">›</span></span>
      </a>`).join('')}</div>` : '<div class="card empty">还没有汇率</div>'}
    <a class="btn primary block" href="#/settings/rate/new">＋ 添加汇率</a>`,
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
    title: isNew ? '添加汇率' : `${m} 汇率`,
    back: '#/settings/rates',
    html: `
    <form id="f" class="card form">
      ${fieldHTML(fields[0], cur?.month ?? monthKey())}
      ${fieldHTML(fields[1], cur?.rate)}
      <div class="hint pad" id="inv"></div>
      <button class="btn primary block" type="submit">保存</button>
    </form>
    ${cur ? '<div class="card form"><button type="button" class="btn danger block" id="del">删除</button></div>' : ''}`,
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
    { k: 'debt', label: '现在欠个人资金', type: 'num', unit: '元', req: true, hint: '按人民币记。没有就填 0' },
  ];
  const today = new Date();
  return {
    title: '期初余额',
    back: '#/settings',
    html: `
    <form id="f" class="card form">
      ${fieldHTML(fields[0], cur?.date ?? `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`)}
      ${fieldHTML(fields[1], cur?.cny)}
      ${fieldHTML(fields[2], cur?.debt)}
      <button class="btn primary block" type="submit">保存</button>
    </form>
    <p class="note">现有库存（期初库存）在流程里录入，可以从任意一步开始录（第 3 步做）。<br>供应商现在的欠款在供应商账里录入（第 5 步做）。</p>`,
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
    back: '#/settings',
    html: `
    <form id="f" class="card form">
      ${fields.map((f) => fieldHTML(f, cur[f.k])).join('')}
      <button class="btn primary block" type="submit">保存</button>
      <button class="btn block" type="button" id="reset">恢复默认</button>
    </form>
    <p class="note">提醒在打开 App 时显示在首页（流程做好后生效）。锁屏推送第二期做。</p>`,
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

async function backupView() {
  const [last, c] = await Promise.all([db.getKV('lastBackup'), db.counts()]);
  const d = daysSince(last);
  return {
    title: '备份与恢复',
    back: '#/settings',
    html: `
    <div class="card form">
      <div class="big">${last ? `上次导出：${fmtTime(last)}（${d === 0 ? '今天' : `${d} 天前`}）` : '还没导出过备份'}</div>
      <small class="hint">本机共有 ${c.items} 条资料、${c.log} 条修改记录</small>
      <button type="button" class="btn primary block" id="exp">导出备份</button>
      <small class="hint">iPhone 上会弹出分享菜单，选「存储到文件」（建议存到 iCloud 云盘里的一个固定文件夹），也可以发微信给自己。建议每周至少一次。</small>
    </div>
    <div class="card form">
      <div class="big">从备份恢复</div>
      <small class="hint warn">恢复会用备份文件<b>替换本机全部数据</b>。恢复前建议先导出一次当前数据。</small>
      <label class="btn block filebtn">选择备份文件…<input type="file" id="imp" hidden></label>
    </div>`,
    bind() {
      $('#exp').addEventListener('click', doExport);
      $('#imp').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          db.validateBackup(data);
          const ok = confirm(`备份时间：${fmtTime(data.exportedAt)}\n资料 ${data.items.length} 条、修改记录 ${data.log.length} 条。\n\n确定用它替换本机全部数据？此操作不能撤销。`);
          if (!ok) return;
          await db.importAll(data);
          toast('已恢复', 2500);
          location.hash = '#/home';
          render();
        } catch (err) {
          alert(`恢复失败：${err instanceof SyntaxError ? '文件内容不是有效的备份' : err.message}\n本机数据没有改动。`);
        }
      });
    },
  };
}

async function doExport() {
  const data = await db.exportAll();
  const d = new Date();
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  const name = `mailatu-caigou-backup-${stamp}.json`;
  const json = JSON.stringify(data);
  const file = new File([json], name, { type: 'application/json' });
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
  toast('已导出');
  if (location.hash.startsWith('#/settings/backup')) render();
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
    v = { title: '出错了', back: '#/home', html: `<div class="card empty">${esc(err.message)}</div>` };
  }
  $('#title').textContent = v.title;
  const back = $('#back');
  back.hidden = !v.back;
  if (v.back) back.setAttribute('href', v.back);
  $('#main').innerHTML = v.html;
  $$('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === parts[0] || (parts[0] === '' && a.dataset.tab === 'home')));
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
  window.addEventListener('hashchange', render);
  await render();
  setupSW();
}

start();

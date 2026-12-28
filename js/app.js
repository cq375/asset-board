// 界面与流程。数据读取见 exchanges.js / chains.js，计算见 portfolio.js，加密见 vault.js。
import { h, uid, fmtMoney, fmtPrice, fmtAmount, fmtPct, ago, UserError } from './util.js';
import * as vault from './vault.js';
import { EXCHANGES, NotReadOnly, selfCheck } from './exchanges.js';
import { relay, exitIp } from './relay.js';
import { detectAddress, KIND_NAME } from './chains.js';
import { emptyState, pending, readOne, updateRate, readAccount, summarize, change, record, snapTotal, accounts, short, GROUPS } from './portfolio.js';
import { Prices } from './prices.js';
import { lineChart } from './chart.js';
import { INDEXERS, usable } from './indexers.js';
import { checkup, LIMITS } from './health.js';
import { demoState } from './demo.js';

const app = document.getElementById('app');
const GAP = 15e3, FRESH = 5 * 60e3; // 自动更新时两个账户之间歇一会儿；手动刷新跳过几分钟内刚读过的
let S = null;          // 解锁后的全部数据（只在内存里）
let K = null;          // 解锁后的钥匙（不可导出）
let demo = false;
let busy = null;       // 更新进度 { left 还剩几个, fast 是不是手动刷新 }
let wake = () => {};   // 打断两个账户之间的等待
const want = new Set(); // 手动要求马上读的账户
let lastTouch = Date.now();
const ui = { type: 'all', group: null, by: 'account', range: 30, open: new Set() };
const REPO = 'https://github.com/cq375/asset-board';

// ==================== 基础 ====================
let toastTimer;
function toast(text) {
  const t = document.getElementById('toast');
  t.textContent = text; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 4000);
}
let saving = Promise.resolve();
function save() {
  if (demo || !K) return saving;
  const k = K, data = S;
  saving = saving.then(async () => {
    const text = await vault.seal(k, data);
    if (K !== k) return;
    localStorage.setItem(vault.STORE_KEY, text);
  }).catch(() => toast('保存失败：浏览器存储空间不足，或处于无痕模式'));
  return saving;
}
function lock() {
  relay.key = ''; S = null; K = null; demo = false; busy = null; want.clear(); wake(); ui.open.clear(); ui.group = null; ui.type = 'all'; ui.by = 'account';
  document.querySelector('dialog')?.remove();
  gate();
}
const cur = () => (S.settings.cur === 'CNY' && S.fx ? { code: 'CNY', sign: '¥', rate: S.fx.rate } : { code: 'USD', sign: '$', rate: 1 });
const money = (usd, o) => (S.settings.masked ? '••••' : fmtMoney(usd, cur(), o));
const amount = n => (S.settings.masked ? '••••' : fmtAmount(n));

const btn = (text, onclick, className = '', extra = {}) => h('button', { type: 'button', className, onclick, ...extra }, text);
function field(label, input, hint) { return h('label', { className: 'field' }, h('span', {}, label), input, hint && h('small', {}, hint)); }
const textInput = (props = {}) => h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', ...props });
const secretInput = () => textInput({ type: 'password', autocomplete: 'new-password', required: true });

/** 表单：提交时锁按钮、统一显示错误。 */
function form(kids, submitText, onsubmit) {
  const err = h('p', { className: 'err', role: 'alert', hidden: true });
  const go = h('button', { type: 'submit', className: 'primary' }, submitText);
  const extra = h('div', { className: 'extra' });
  const f = h('form', {}, kids, err, h('div', { className: 'actions' }, go, extra));
  f.addEventListener('submit', async e => {
    e.preventDefault(); if (go.disabled) return;
    err.hidden = true; extra.replaceChildren(); go.disabled = true; const old = go.textContent; go.textContent = '请稍等…';
    try { await onsubmit({ extra }); } catch (x) {
      if (!(x instanceof UserError) && x.message !== '密码不对' && !/备份文件/.test(x.message)) console.error(x.name); // 不输出细节，避免泄露
      err.textContent = x.message || '出错了'; err.hidden = false;
    } finally { go.disabled = false; go.textContent = old; }
  });
  return f;
}

// ==================== 进门：设密码 / 解锁 ====================
function gate(mode) {
  const saved = localStorage.getItem(vault.STORE_KEY);
  mode ||= saved ? 'unlock' : 'setup';
  const pw = h('input', { type: 'password', required: true, autocomplete: mode === 'setup' ? 'new-password' : 'current-password' });
  let body;
  if (mode === 'setup') {
    const pw2 = h('input', { type: 'password', required: true, autocomplete: 'new-password' });
    body = [
      h('p', {}, '先设一个密码。你的只读密钥、钱包地址和资产记录都会用它加密，只存在这台设备的浏览器里。'),
      form([field('密码', pw, '至少 10 位，不要和其他网站相同'), field('再输一遍', pw2), h('p', { className: 'note' }, '密码忘了没有任何人能找回，只能清空重来。请先记在安全的地方。')], '开始使用', async () => {
        if (pw.value.length < 10) throw new UserError('密码至少要 10 位');
        if (pw.value !== pw2.value) throw new UserError('两次输入的密码不一样');
        K = await vault.newKey(pw.value); S = emptyState(); await save();
        navigator.storage?.persist?.();
        enter(); settings('exchanges');
      }),
      h('div', { className: 'links' }, btn('先看看演示效果', () => { demo = true; S = demoState(); enter(); }, 'link'), btn('我有备份文件', () => gate('import'), 'link')),
    ];
  } else if (mode === 'import') {
    const file = h('input', { type: 'file', accept: '.json,application/json', required: true });
    body = [
      h('p', {}, saved ? '恢复备份会覆盖这台设备上现有的看板数据。' : '选择从其他设备导出的备份文件，再输入当时的密码。'),
      form([field('备份文件', file), field('备份时的密码', pw)], '恢复', async () => {
        const text = await file.files[0].text(); const r = await vault.open(text, pw.value);
        K = r.k; S = { ...emptyState(), ...r.data }; await save(); enter();
      }),
      h('div', { className: 'links' }, btn('返回', () => gate(), 'link')),
    ];
  } else {
    body = [
      form([field('密码', pw)], '解锁', async () => {
        const r = await vault.open(localStorage.getItem(vault.STORE_KEY), pw.value);
        K = r.k; S = { ...emptyState(), ...r.data }; enter();
      }),
      h('div', { className: 'links' }, btn('忘记密码', () => {
        if (confirm('密码无法找回，只能清空这台设备上的看板数据，然后重新添加密钥和钱包。\n\n确定清空吗？（不会影响你的真实资产）')) { localStorage.removeItem(vault.STORE_KEY); gate(); }
      }, 'link'), btn('用备份文件恢复', () => gate('import'), 'link')),
    ];
  }
  app.replaceChildren(h('main', { className: 'gate' },
    h('div', { className: 'side' }, h('p', { className: 'brand' }, '资产看板'), h('p', { className: 'say' }, '钱在哪、是什么币，', h('br'), '一眼看清。'), h('div', { className: 'art', 'aria-hidden': 'true' }, [1, 2, 3, 4, 1, 2, 3].map(n => h('i', { className: 'k' + n })))),
    h('div', { className: 'door' }, h('h1', {}, { setup: '第一次使用', import: '从备份恢复', unlock: '欢迎回来' }[mode]), body)));
  app.querySelector('input')?.focus();
}

function enter() {
  lastTouch = Date.now(); render();
  if (relay.on) exitIp().catch(() => {});
  if (!demo) run();
}

// ==================== 刷新 ====================
// 不赶时间：到期的账户排队，一次只读一个。手动点“刷新”才会马上全部读一遍。
function doRefresh({ force = false, only } = {}) {
  if (demo) return toast('这是演示数据，不会真的去读取');
  if (only && !accounts(S).some(a => a.id === only)) { delete S.results[only]; record(S); save(); return render(); }
  for (const a of accounts(S)) if (force || a.id === only) want.add(a.id);
  if (busy) { busy.fast ||= want.size > 0; wake(); render(); } else run();
}
function refreshAll() {
  if (demo) return doRefresh();
  const old = accounts(S).filter(a => { const r = S.results[a.id]; return !r?.at || r.retryAt || Date.now() - r.at > FRESH; });
  if (!old.length) return toast('几分钟前刚更新过，不用再刷');
  for (const a of old) want.add(a.id);
  doRefresh();
}
async function run() {
  const s = S; let list = pending(s, want);
  if (!list.length) return;
  const me = busy = { left: list.length, fast: want.size > 0 }, on = () => busy === me && S === s, prices = new Prices();
  render();
  try {
    await updateRate(s);
    while (on() && (list = pending(s, want)).length) {
      const acc = list[0], force = want.delete(acc.id);
      me.left = list.length; me.fast = force || want.size > 0; render();
      await readOne(s, acc, prices, { force });
      if (!on()) return;
      list = pending(s, want); me.left = list.length; me.fast = want.size > 0;
      await save(); if (!on()) return;
      render();
      if (list.length) await new Promise(r => { wake = r; setTimeout(r, me.fast || !s.results[list[0].id]?.at ? 1500 : GAP); });
    }
  } finally { if (busy === me) { busy = null; render(); } }
}
setInterval(() => {
  if (!S || demo) return;
  const m = S.settings.lockMin;
  if (m && Date.now() - lastTouch > m * 60e3) return lock();
  for (const e of app.querySelectorAll('[data-ago]')) e.textContent = ago(Number(e.dataset.ago)) + '更新'; // 一天才更新一次，时间要自己走
  if (!busy && !document.querySelector('dialog')) run();
}, 20e3);
for (const ev of ['pointerdown', 'keydown', 'scroll']) addEventListener(ev, () => { lastTouch = Date.now(); }, { passive: true, capture: true });
// 另一个标签页改了数据：同步过来，免得互相覆盖
addEventListener('storage', async e => {
  if (e.key !== vault.STORE_KEY || !K || demo) return;
  if (!e.newValue) return lock();
  try { S = { ...emptyState(), ...await vault.openWith(e.newValue, K) }; busy = null; render(); } catch { lock(); }
});

// ==================== 主界面 ====================
function render() {
  if (!S) return;
  relay.key = S.settings.relayKey || '';
  const keep = document.activeElement?.dataset?.k;
  const sum = summarize(S), empty = !sum.accounts.length;
  app.replaceChildren(h('div', { className: 'band' }, h('div', { className: 'wrap' }, header(), demo && h('p', { className: 'banner' }, '这是演示数据，全部是编的。', btn('退出演示', lock, 'link')), !empty && hero(sum))),
    h('main', {}, empty ? welcome() : [where(sum), trend(), health(sum), perps(sum), holdings(sum)]),
    h('footer', {}, '数据只存在这台设备上。', h('a', { href: REPO + '#致谢与来源', target: '_blank', rel: 'noopener noreferrer' }, '开源代码与致谢')));
  if (keep) app.querySelector(`[data-k="${CSS.escape(keep)}"]`)?.focus({ preventScroll: true });
}

function header() {
  const st = S.settings;
  return h('header', {}, h('h1', { className: 'brand' }, '资产看板'), h('nav', {},
    btn(st.masked ? '显示金额' : '隐藏金额', () => { st.masked = !st.masked; save(); render(); }, '', { 'data-k': 'mask' }),
    btn(cur().code === 'CNY' ? '换成美元' : '换成人民币', () => {
      if (cur().code === 'USD' && !S.fx) return toast('还没拿到汇率，刷新一次再试');
      st.cur = cur().code === 'CNY' ? 'USD' : 'CNY'; save(); render();
    }, '', { 'data-k': 'cur' }),
    btn('设置', () => settings(), '', { 'data-k': 'set' }),
    btn('锁定', lock, '', { 'data-k': 'lock' })));
}

function welcome() {
  return h('section', { className: 'welcome' }, h('h2', {}, '还没有添加资产'),
    h('p', {}, '添加交易所的只读密钥，或者粘贴钱包地址，这里就会显示总资产。'),
    h('div', { className: 'actions' }, btn('添加交易所', () => settings('exchanges'), 'primary'), btn('添加钱包', () => settings('wallets'))));
}

/** 大数字：整数部分突出，货币符号和小数弱化。 */
function figure(text) {
  const m = text.match(/^(−?[¥$])([\d,]+)(\.\d+)?$/);
  return m ? [h('span', { className: 'cur' }, m[1]), m[2], h('span', { className: 'dec' }, m[3] || '')] : text;
}
function hero(sum) {
  const failed = sum.accounts.filter(a => a.error), waiting = sum.accounts.filter(a => !a.loaded && !a.error);
  const times = sum.accounts.filter(a => a.at).map(a => a.at);
  const changes = [[1, '约 1 天变化'], [7, '约 7 天变化'], [30, '约 30 天变化']].map(([days, name]) => [change(S, sum, days), name]);
  const delta = ([c, name]) => {
    if (!c) return h('div', { className: 'delta' }, h('span', {}, name), h('b', { className: 'muted' }, '记录还不够'));
    const dir = c.diff > 0 ? 'up' : c.diff < 0 ? 'down' : '';
    return h('div', { className: 'delta' }, h('span', {}, name), h('b', { className: dir }, `${c.diff > 0 ? '▲' : c.diff < 0 ? '▼' : ''} ${money(c.diff, { sign: true, compact: true })}（${fmtPct(c.ratio, true)}）`));
  };
  return h('section', { className: 'hero' },
    h('div', {}, h('p', { className: 'label' }, '总资产'), h('p', { className: 'big' }, times.length ? figure(money(sum.total)) : '读取中…'),
      changes.some(([c]) => c) && h('div', { className: 'deltas' }, changes.map(delta)),
      failed.length > 0 && h('p', { className: 'warn' }, `⚠ ${failed.length} 个账户这次没读到，${failed.some(a => a.loaded) ? '总额里用的是它们上次的数据' : '总额不包含它们'}，过一阵会自动再试`),
      waiting.length > 0 && !busy && h('p', { className: 'warn' }, `⚠ ${waiting.length} 个账户还没读取，点“刷新”`)),
    h('div', { className: 'fresh' }, btn(busy?.fast ? `刷新中，剩 ${busy.left} 个` : '刷新', refreshAll, 'primary', { disabled: !!busy?.fast, 'data-k': 'refresh' }),
      busy && !busy.fast ? h('small', {}, `正在慢慢更新，还剩 ${busy.left} 个`) : times.length > 0 && h('small', { 'data-ago': String(Math.min(...times)) }, ago(Math.min(...times)) + '更新'),
      h('small', {}, '每天自动更新一次')),
    kinds(sum));
}

function trend() {
  const c = cur(), since = ui.range ? Date.now() - ui.range * 86400e3 : 0;
  const pts = S.history.filter(x => x.t >= since).map(x => ({ t: x.t, v: snapTotal(x) * c.rate }));
  const raw = { ...c, rate: 1 }, show = (v, o) => (S.settings.masked ? '••••' : fmtMoney(v, raw, o));
  if (!S.history.length || S.history.at(-1).t - S.history[0].t < 20 * 3600e3) {
    return h('section', {}, h('h2', {}, '总资产走势'), h('p', { className: 'note' }, '刚开始记录。每次打开看板都会记一笔，记满一天后，这里会画出走势线，上面也会显示涨跌。'));
  }
  const ranges = [[7, '7 天'], [30, '30 天'], [90, '90 天'], [0, '全部']];
  return h('section', {}, h('div', { className: 'head' }, h('h2', {}, '总资产走势'),
    h('div', { className: 'seg', role: 'group', 'aria-label': '时间范围' }, ranges.map(([d, t]) => btn(t, () => { ui.range = d; render(); }, '', { 'aria-pressed': String(ui.range === d), 'data-k': 'r' + d })))),
    pts.length < 2 ? h('p', { className: 'empty' }, '这段时间里的记录还不够画线。') : [
      lineChart({ points: pts, fmtAxis: (v, step) => show(v, { compact: true, step }), fmtValue: v => show(v), label: `总资产走势，共 ${pts.length} 个记录点，左右方向键可以逐个查看` }),
      h('details', { className: 'table-twin' }, h('summary', {}, '用表格看'), h('div', { className: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, '时间'), h('th', { className: 'n' }, '总资产'))),
        h('tbody', {}, pts.toReversed().slice(0, 200).map(p => h('tr', {}, h('td', {}, new Date(p.t).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })), h('td', { className: 'n' }, show(p.v)))))))),
      h('p', { className: 'note' }, '走势包含充值、提现和新添加账户带来的变化，不等于盈亏。')]);
}

const seg = (label, opts, now, pick, k) => h('div', { className: 'seg', role: 'group', 'aria-label': label }, opts.map(([id, t]) => btn(t, () => { pick(id); render(); }, '', { 'aria-pressed': String(now === id), 'data-k': k + id })));
const groupName = g => g || '未分组';

const KIND = Object.fromEntries(GROUPS);
const TYPES = { cex: '交易所', chain: '链上钱包', manual: '手动资产' };
const flip = k => { ui.open.has(k) ? ui.open.delete(k) : ui.open.add(k); render(); };
/** 按币的种类分段的条。颜色全页统一：同一种颜色永远是同一类币。 */
const segments = mix => {
  const list = GROUPS.map(([id]) => [id, Math.max(0, mix[id])]).filter(([, v]) => v > 0), all = list.reduce((t, [, v]) => t + v, 0) || 1;
  return list.map(([id, v]) => h('i', { className: 'c-' + id, 'data-tip': `${KIND[id]} ${money(v)}，占 ${fmtPct(v / all)}`, style: { 'flex-grow': String(v / all) } }));
};
const mixText = mix => GROUPS.filter(([id]) => mix[id] > 0.5).map(([id, name]) => `${name} ${money(mix[id])}`).join('，');

/** 顶部：一根总条 + 四类币的金额，再用一句话说清楚。 */
function kinds(sum) {
  const plus = GROUPS.filter(([id]) => sum.groups[id] > 0.005), base = plus.reduce((t, [id]) => t + sum.groups[id], 0) || 1;
  if (!plus.length) return null;
  const ranked = sum.accounts.filter(a => a.usd > 0).sort((a, b) => b.usd - a.usd);
  const [topId] = plus.toSorted((a, b) => sum.groups[b[0]] - sum.groups[a[0]])[0];
  let n = 0, got = 0; while (n < Math.min(3, ranked.length) && got < sum.total * 0.8) got += ranked[n++].usd;
  const lead = ranked.length > 0 && sum.total > 0 && `每 100 块里，约 ${Math.round(sum.groups[topId] / base * 100)} 块是${/^[A-Z]/.test(KIND[topId]) ? ' ' : ''}${KIND[topId]}。` + (ranked.length > 1 ? `钱主要在${ranked.slice(0, n).map(a => `“${a.label}”`).join('、')}${n > 1 ? '，合起来' : '，'}占 ${Math.round(got / sum.total * 100)}%。` : '');
  return h('div', { className: 'kinds' }, h('div', { className: 'split', role: 'img', 'aria-label': plus.map(([id, name]) => `${name} ${fmtPct(sum.groups[id] / base)}`).join('，') }, segments(sum.groups)),
    h('ul', { className: 'legend' }, GROUPS.filter(([id]) => Math.abs(sum.groups[id]) >= 0.01).map(([id, name]) => h('li', {}, h('span', {}, h('i', { className: 'c-' + id }), name), h('b', {}, money(sum.groups[id])), h('small', {}, sum.groups[id] < 0 ? '负债' : fmtPct(sum.groups[id] / base))))),
    lead && h('p', { className: 'lead' }, lead));
}

/** 账户前面的小方块：写平台或公链的简称。 */
const CODE = { binance: 'BN', okx: 'OKX', bybit: 'BY', bitget: 'BG', gate: 'GT', aster: 'AS', evm: 'EVM', solana: 'SOL', btc: 'BTC', tron: 'TRX', sui: 'SUI', ton: 'TON', doge: 'DOG' };
const chip = (text, cls = '') => h('i', { className: 'chip ' + cls, 'aria-hidden': 'true' }, text);

function where(sum) {
  const grouped = sum.byGroup.some(g => g.name), byGroup = grouped && ui.by === 'group';
  const max = Math.max(...sum.accounts.map(a => a.usd), 1), share = usd => (sum.total > 0 ? fmtPct(usd / sum.total) : '');
  const row = a => {
    const k = 'acc:' + a.id, open = ui.open.has(k), few = a.warnings.length === 1;
    const holds = a.holds.filter(x => !S.settings.hideSmall || Math.abs(x.usd || 0) >= 1).sort((x, y) => (y.usd || 0) - (x.usd || 0));
    return h('li', {},
      h('button', { type: 'button', className: 'acc', 'aria-expanded': String(open), 'data-k': k, onclick: () => flip(k) },
        chip(CODE[a.src?.ex || a.src?.kind] || '手动'), h('span', { className: 'name' }, h('b', {}, a.label), h('small', {}, [a.sub !== a.label && a.sub, a.src?.cold && '冷钱包', !byGroup && a.group].filter(Boolean).join(' · '))),
        h('span', { className: 'val' }, a.loaded ? money(a.usd) : a.error ? '没读到' : '等待中', h('small', {}, a.loaded ? share(a.usd) : '')),
        h('span', { className: 'track' }, a.usd > 0 && h('span', { className: 'mix', role: 'img', 'aria-label': mixText(a.mix), style: { width: Math.max(0.6, a.usd / max * 100) + '%' } }, segments(a.mix)))),
      a.error && h('p', { className: 'warn' }, `⚠ ${a.error}${a.loaded ? `。显示的是 ${ago(a.at)}的数据` : ''}`),
      few && h('p', { className: 'soft' }, 'ⓘ ' + a.warnings[0].text),
      a.warnings.length > 1 && h('details', { className: 'soft' }, h('summary', {}, `ⓘ ${a.warnings.length} 条提醒，点开看`), h('ul', {}, a.warnings.map(w => h('li', {}, w.text)))),
      open && h('ul', { className: 'holds' }, holds.length ? holds.slice(0, 30).map(x => h('li', {}, h('i', { className: 'c-' + x.kind }), h('span', {}, h('b', {}, x.symbol), h('small', {}, x.place)), h('span', { className: 'n' }, amount(x.amount)), h('span', { className: 'n strong' }, x.usd === null ? '没有价格' : money(x.usd)))) : h('li', { className: 'none' }, '没有超过 1 美元的资产。'),
        holds.length > 30 && h('li', { className: 'none' }, `还有 ${holds.length - 30} 项，在下面的持仓明细里看。`)));
  };
  const part = (id, name, list) => {
    if (!list.length) return null;
    const usd = list.reduce((t, a) => t + a.usd, 0), sorted = list.toSorted((a, b) => b.usd - a.usd);
    // 不到总额 0.5% 的小账户收在一起；有报错或提醒的照常显示
    const tiny = sorted.filter(a => a.loaded && !a.error && !a.warnings.length && a.usd < sum.total * 0.005), fold = tiny.length > 1, k = 'tiny:' + id, open = ui.open.has(k);
    return h('div', { className: 'part' }, h('h3', {}, h('span', {}, name), h('span', { className: 'val' }, money(usd)), h('small', { className: 'pct' }, share(usd))),
      h('ul', { className: 'accs' }, sorted.filter(a => !fold || !tiny.includes(a)).map(row),
        fold && h('li', {}, h('button', { type: 'button', className: 'acc tiny', 'aria-expanded': String(open), 'data-k': k, onclick: () => flip(k) }, chip('+' + tiny.length), h('span', { className: 'name' }, h('b', {}, `另外 ${tiny.length} 个小账户`), h('small', {}, open ? '点一下收起' : '点一下展开')), h('span', { className: 'val' }, money(tiny.reduce((t, a) => t + a.usd, 0))))),
        fold && open && tiny.map(row)));
  };

  return h('section', {}, h('div', { className: 'head' }, h('h2', {}, '钱放在哪'), grouped && seg('查看方式', [['account', '按平台'], ['group', '按分组']], ui.by, v => { ui.by = v; }, 'by')),
    h('div', { className: 'cols' },     byGroup ? sum.byGroup.map(g => part('g' + g.name, groupName(g.name), sum.accounts.filter(a => a.group === g.name))) : Object.entries(TYPES).map(([t, name]) => part(t, name, sum.accounts.filter(a => a.type === t)))),
    h('p', { className: 'note' }, '条越长钱越多，颜色和顶部一样，表示里面是什么币。点账户能看明细。stETH 算在 ETH 里，WBTC、cbBTC 算在 BTC 里。'));
}

// 体检的三项指标来自 0xRabit/dsh-crypto-portfolio，见 health.js
const LEVEL = { ok: ['✓', '正常'], warn: ['!', '留意'], risk: ['▲', '偏高'] };
function health(sum) {
  const c = checkup(sum);
  if (!c) return null;
  const pct = x => fmtPct(x), line = v => Math.round(v * 100) + '%';
  const meter = (x, at) => h('div', { className: 'meter ' + x.level, 'aria-hidden': 'true' }, h('i', { style: { width: Math.min(100, x.ratio * 100) + '%' } }), h('b', { style: { left: at * 100 + '%' } }));
  const card = (title, x, at, text, detail, risky = LEVEL[x.level][1]) => h('li', {}, h('div', { className: 'row' }, h('h3', {}, title), !risky ? h('small', {}, '还没标记') : h('span', { className: 'level ' + x.level }, h('i', { 'aria-hidden': 'true' }, LEVEL[x.level][0]), x.level === 'risk' ? risky : LEVEL[x.level][1])),
    h('p', { className: 'num' }, pct(x.ratio)), meter(x, at), h('p', {}, text), h('small', {}, detail));
  const marked = S.wallets.some(w => w.cold);
  return h('section', {}, h('h2', {}, '资产体检'), h('ul', { className: 'checks' },
    card('波动大的币', c.volatile, LIMITS.volatile[0], c.volatile.level === 'ok' ? '行情大跌时，缓冲还算充足。' : '行情大跌时总资产会跟着明显缩水。', `稳定币 ${pct(c.volatile.parts.stable)}，BTC ${pct(c.volatile.parts.btc)}。超过 ${line(LIMITS.volatile[0])} 提醒`),
    card('最大的一个账户', c.single, LIMITS.single[0], c.single.level === 'ok' ? '没有把钱过度集中在一处。' : `“${c.single.label}”一旦出问题，影响会很大。`, `不含手动资产。超过 ${line(LIMITS.single[0])} 提醒`),
    card('冷钱包', c.cold, LIMITS.cold[0], marked ? (c.cold.level === 'ok' ? '大部分资产不受交易所和联网钱包影响。' : '大部分资产放在交易所或联网钱包里。') : '还没有标记冷钱包。用硬件钱包的话，去“设置 → 钱包 → 编辑”里标上。', `联网钱包 ${pct(c.cold.parts.hot)}，交易所 ${pct(c.cold.parts.cex)}。低于 ${line(LIMITS.cold[0])} 提醒`, marked ? '偏低' : '')),
    h('p', { className: 'note' }, '竖线是提醒的界线。这是按固定比例算出来的，不是投资建议。'));
}

function perps(sum) {
  const list = sum.positions;
  if (!list.length) return null;
  const add = f => list.reduce((t, p) => t + f(p), 0), long = add(p => (p.side === '多' ? p.notional : 0)), short = add(p => (p.side === '空' ? p.notional : 0)), pnl = add(p => p.pnl);
  const tone = v => (v > 0 ? 'up' : v < 0 ? 'down' : '');
  const stat = (t, v, c = '') => h('div', { className: 'delta' }, h('span', {}, t), h('b', { className: c }, v));
  return h('section', {}, h('h2', {}, '合约持仓'),
    h('div', { className: 'deltas' }, stat('做多', money(long)), stat('做空', money(short)), stat('多空相抵后', long === short ? money(0) : `${long > short ? '净多' : '净空'} ${money(Math.abs(long - short))}`), stat('未实现盈亏', money(pnl, { sign: true }), tone(pnl))),
    h('table', { className: 'assets' }, h('thead', {}, h('tr', {}, h('th', {}, '合约'), h('th', {}, '方向'), h('th', { className: 'n' }, '仓位价值'), h('th', { className: 'n' }, '未实现盈亏'), h('th', { className: 'n wide' }, '在哪'))),
      h('tbody', {}, list.map(p => h('tr', {}, h('td', { className: 'strong' }, p.symbol), h('td', {}, p.side), h('td', { className: 'n' }, money(p.notional)), h('td', { className: 'n ' + tone(p.pnl) }, money(p.pnl, { sign: true })), h('td', { className: 'n wide' }, [p.account, /^(Hyperliquid|Lighter)$/.test(p.src) && p.src].filter(Boolean).join(' · ')))))),
    h('p', { className: 'note' }, '盈亏已经算进总资产，仓位价值只供参考，不会重复相加。' + (relay.on ? '' : 'Bitget 的持仓网页读不到。')));
}

function holdings(all) {
  const names = all.byGroup.map(g => g.name), grouped = names.some(Boolean);
  if (!grouped || !names.includes(ui.group)) ui.group = null;
  const sum = summarize(S, { type: ui.type, group: ui.group }), st = S.settings;
  const types = [['all', '全部'], ['cex', '交易所'], ['chain', '链上'], ['manual', '手动']];
  const small = a => Math.abs(a.usd) < 1, top = Math.max(1, ...sum.assets.map(a => a.usd));
  const list = st.hideSmall ? sum.assets.filter(a => !small(a)) : sum.assets, hidden = sum.assets.length - list.length;
  const row = a => {
    const open = ui.open.has(a.key);
    const toggle = () => { open ? ui.open.delete(a.key) : ui.open.add(a.key); render(); };
    return [h('tr', { className: 'asset', onclick: e => { if (!e.target.closest('button')) toggle(); } },
      h('td', {}, h('button', { type: 'button', className: 'coin', 'aria-expanded': String(open), 'data-k': 'a' + a.key, onclick: toggle }, chip(a.symbol.slice(0, 1).toUpperCase(), 'c-' + a.kind), h('span', {}, h('b', {}, a.symbol), a.unverified && h('small', {}, `未验证 ${a.contract ? short(a.contract) : ''}`)))),
      h('td', { className: 'n wide' }, fmtPrice(a.price, cur())), h('td', { className: 'n' }, amount(a.amount)),
      h('td', { className: 'n strong' }, a.priced ? money(a.usd) : '没有价格'), h('td', { className: 'n wide share' }, sum.shown > 0 && a.priced ? [a.usd > 0 && h('span', { className: 'mini' }, h('i', { className: 'c-' + a.kind, style: { width: Math.max(1, a.usd / top * 100) + '%' } })), fmtPct(a.usd / sum.shown)] : '—')),
    open && h('tr', { className: 'parts' }, h('td', { colspan: '5' }, h('ul', {}, a.parts.map(p => h('li', {}, h('span', {}, `${p.account} · ${p.place}`), h('span', { className: 'n' }, `${amount(p.amount)} ${p.symbol}`), h('span', { className: 'n' }, p.usd === null ? '—' : money(p.usd))))),
      h('div', { className: 'actions' }, a.contract && btn('复制合约地址', () => navigator.clipboard.writeText(a.contract).then(() => toast('已复制'), () => toast('复制失败')), 'link'),
        btn(a.unverified ? '这是垃圾币，不计入总额' : '不计入总额', () => { S.ignored.push(a.key); ui.open.delete(a.key); save(); render(); }, 'link'))))];
  };
  return h('section', {}, h('div', { className: 'head' }, h('h2', {}, '持仓明细'),
    grouped && h('select', { className: 'pick', 'aria-label': '筛选分组', 'data-k': 'grp', onchange: e => { ui.group = e.target.value === '*' ? null : e.target.value.slice(1); render(); } },
      h('option', { value: '*' }, '所有分组'), names.map(n => h('option', { value: '=' + n, selected: ui.group === n }, groupName(n)))),
    seg('筛选来源', types, ui.type, v => { ui.type = v; }, 't'),
    h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: st.hideSmall, 'data-k': 'small', onchange: e => { st.hideSmall = e.target.checked; save(); render(); } }), '隐藏 1 美元以下')),
    list.length ? h('table', { className: 'assets' }, h('thead', {}, h('tr', {}, h('th', {}, '币种'), h('th', { className: 'n wide' }, '价格'), h('th', { className: 'n' }, '数量'), h('th', { className: 'n' }, '价值'), h('th', { className: 'n wide' }, '占比'))),
      h('tbody', {}, list.map(row))) : h('p', { className: 'empty' }, '这里没有资产。'),
    hidden > 0 && h('p', { className: 'note' }, `还有 ${hidden} 个小额或没有价格的币没显示。`),
    S.ignored.length > 0 && h('p', { className: 'note' }, '不计入总额：', S.ignored.map(k => btn(`${k.split('|')[0]} 恢复`, () => { S.ignored = S.ignored.filter(x => x !== k); save(); render(); }, 'link'))));
}

// ==================== 设置 ====================
const TABS = [['exchanges', '交易所'], ['wallets', '钱包'], ['manual', '手动资产'], ['sources', '数据源'], ['safety', '备份与安全']];
function settings(tab = 'exchanges') {
  if (demo) return toast('演示模式不能改设置，请先退出演示');
  document.querySelector('dialog')?.remove();
  const body = h('div', { className: 'body' });
  const nav = h('div', { className: 'seg', role: 'group', 'aria-label': '设置分类' });
  const dlg = h('dialog', { 'aria-label': '设置' }, h('div', { className: 'head' }, h('h2', {}, '设置'), btn('完成', () => dlg.close())), nav, body);
  dlg.addEventListener('close', () => { dlg.remove(); render(); });
  const go = id => {
    nav.replaceChildren(...TABS.map(([t, name]) => btn(name, () => go(t), '', { 'aria-pressed': String(t === id) })));
    body.replaceChildren(...[{ exchanges: tabExchanges, wallets: tabWallets, manual: tabManual, sources: tabSources, safety: tabSafety }[id](() => go(id), dlg)].flat(Infinity).filter(Boolean));
  };
  document.body.append(dlg); go(tab); dlg.showModal();
}
const listOf = (rows, none) => (rows.length ? h('ul', { className: 'items' }, rows) : h('p', { className: 'empty' }, none));
function itemRow(title, sub, name, onDelete, edit) {
  const li = h('li', {}, h('span', {}, h('b', {}, title), h('small', {}, sub)), edit && btn('编辑', () => { li.className = 'editing'; li.replaceChildren(edit()); li.querySelector('input').focus(); }), btn('删除', () => { if (confirm(`从看板里删除“${name}”？\n\n不会影响你的真实资产。`)) onDelete(); }, 'danger'));
  return li;
}
/** 编辑备注、分组；钱包还能标记是不是冷钱包。分组的做法来自 your-quantguy/crypto-portfolio-tracker-oss。 */
const editor = (x, redraw) => () => {
  const label = textInput({ maxlength: '20', value: x.label || '' }), group = textInput({ maxlength: '12', value: x.group || '', placeholder: '例如：套利、长期、家里', list: 'groups' });
  const cold = x.address && h('input', { type: 'checkbox', checked: !!x.cold });
  const known = [...new Set([...S.exchanges, ...S.wallets].map(a => a.group).filter(Boolean))];
  return h('div', {}, h('datalist', { id: 'groups' }, known.map(g => h('option', { value: g }))), form([field('备注名', label), field('分组（可不填）', group, '同一个名字的账户会合在一起统计'),
    cold && h('label', { className: 'check' }, cold, '这是冷钱包（私钥在硬件钱包里，或者从不联网）')], '保存', async () => {
    x.label = label.value.trim(); x.group = group.value.trim(); if (cold) x.cold = cold.checked;
    save(); redraw(); toast('已保存');
  }));
};
const tagsOf = x => [x.group && `分组：${x.group}`, x.cold && '冷钱包'].filter(Boolean).map(t => '，' + t).join('');
const drop = (list, id, redraw) => () => { S[list] = S[list].filter(x => x.id !== id); delete S.results[id]; save(); redraw(); };
/** 试读一次；成功后连同结果一起保存。 */
async function tryRead(type, src) {
  const r = await readAccount({ id: src.id, type, src }, S, new Prices(), { force: true });
  return { ...r, at: Date.now() };
}

/** 部署在自己服务器上时才显示：填访问口令、查看交易所白名单要填的 IP。 */
function relayBox(redraw) {
  if (!relay.available) return null;
  if (!relay.on) {
    const key = secretInput();
    return h('div', {}, h('h3', {}, '先启用服务器转发'), h('p', { className: 'note' }, '启用后，交易所的查询从你的服务器发出，密钥就能绑定服务器的固定 IP。每台设备只用填一次。'),
      form([field('访问口令', key)], '启用', async () => {
        const v = key.value.trim(), r = await exitIp(v).catch(() => ({ error: '连不上你的服务器，请检查网络' }));
        if (r.error) throw new UserError(r.error);
        S.settings.relayKey = relay.key = v; save(); redraw(); toast('服务器转发已启用');
      }));
  }
  const ip = h('b', {}, relay.ip || '正在查询…');
  if (!relay.ip) exitIp().then(r => { ip.textContent = r.ip || r.error; }, () => { ip.textContent = '连不上你的服务器'; });
  return h('ul', { className: 'items' }, h('li', {}, h('span', {}, h('small', {}, '创建交易所密钥时，IP 白名单填这个'), ip),
    btn('复制', async () => { await navigator.clipboard.writeText(relay.ip); toast('IP 已复制'); }),
    btn('停用', () => { S.settings.relayKey = relay.key = ''; save(); redraw(); }, 'danger')));
}

function tabExchanges(redraw) {
  const ex = h('select', {}, Object.entries(EXCHANGES).filter(([, x]) => relay.on || !x.relayOnly).map(([id, x]) => h('option', { value: id }, x.name)));
  const spot = h('div', {});
  const draw = () => {
    const X = EXCHANGES[ex.value], label = textInput({ maxlength: '20', placeholder: X.name }), key = textInput({ required: true }), secret = secretInput(), pass = X.pass ? secretInput() : null;
    const needConfirm = selfCheck(ex.value), ok = h('input', { type: 'checkbox', required: true });
    spot.replaceChildren(h('p', { className: 'note' }, X.guide + (relay.on ? 'IP 白名单填上面那个 IP。' : X.noIp || '')), X.gap && (X.always || !relay.on) ? h('p', { className: 'note' }, X.gap) : '', form([
      field('备注名（可不填）', label), field('API Key', key), field('Secret Key', secret), pass && field('Passphrase', pass, '创建密钥时你自己设的那个，不是登录密码'),
      needConfirm && h('label', { className: 'check' }, ok, '我确认这个密钥只勾了读取权限（这家的权限不能完全自动查到，要靠你确认）'),
    ], '测试并保存', async ({ extra }) => {
      const src = { id: uid(), ex: ex.value, label: label.value.trim(), key: key.value.trim(), secret: secret.value.trim(), ...(pass && { pass: pass.value }) };
      if (S.exchanges.some(x => x.key === src.key)) throw new UserError('这个密钥已经添加过了');
      const commit = result => { S.exchanges.push(src); if (result) S.results[src.id] = result; record(S); save(); redraw(); render(); };
      let r;
      try { r = await tryRead('cex', src); } catch (e) {
        if (!(e instanceof NotReadOnly)) extra.append(btn('先保存，以后再读', () => { commit(); toast('已保存，还没有读到数据'); }));
        throw e;
      }
      commit(r); toast(`${src.label || X.name} 已添加`);
    }));
  };
  ex.addEventListener('change', draw); draw();
  return [relayBox(redraw), listOf(S.exchanges.map(x => itemRow(x.label || EXCHANGES[x.ex].name, `${EXCHANGES[x.ex].name}，密钥尾号 ${x.key.slice(-4)}${tagsOf(x)}`, x.label || EXCHANGES[x.ex].name, drop('exchanges', x.id, redraw), editor(x, redraw))), '还没有添加交易所。'),
    h('h3', {}, '添加交易所'), field('交易所', ex), spot];
}

/** 看起来像私钥或助记词就拦下。 */
function looksSecret(line) {
  const first = line.split(/\s+/)[0]; // 后面带了备注也要认出来
  return /^(0x)?[0-9a-fA-F]{64}$/.test(first) || /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(first) || /^[1-9A-HJ-NP-Za-km-z]{51,52}$/.test(first) || /^suiprivkey1/i.test(first) || /^([a-z]{3,8}\s+){11,23}[a-z]{3,8}$/.test(line);
}
function tabWallets(redraw) {
  const box = h('textarea', { rows: '4', required: true, spellcheck: 'false', autocapitalize: 'off', placeholder: '0x1234… 主钱包\n每行一个，地址后面空一格可以写备注' });
  return [
    listOf(S.wallets.map(x => itemRow(x.label || short(x.address), `${KIND_NAME[x.kind]}，${short(x.address)}${tagsOf(x)}`, x.label || short(x.address), drop('wallets', x.id, redraw), editor(x, redraw))), '还没有添加钱包。'),
    h('h3', {}, '添加钱包'), h('p', { className: 'note' }, '只填公开地址，自动识别 EVM（以太坊、BNB Chain、Base、Arbitrum 等）、Solana、Bitcoin、Tron、TON、狗狗币。EVM 地址会顺带读取 Hyperliquid 和 Lighter。Sui 地址要在前面加 sui: 才能识别，因为它和私钥长得一样。'),
    form([field('钱包地址', box)], '添加', async () => {
      const lines = box.value.split('\n').map(l => l.trim()).filter(Boolean), add = [];
      if (lines.some(looksSecret) || looksSecret(lines.join(' '))) { box.value = ''; throw new UserError('这看起来像私钥或助记词，已经清空，没有保存。看板只需要公开地址，私钥和助记词不要填进任何网页。如果这确实是 Sui 地址，请在前面加上 sui:'); }
      for (const l of lines) {
        const [address, ...rest] = l.split(/\s+/), kind = detectAddress(address);
        if (!kind) throw new UserError(`认不出这个地址：${short(address)}`);
        const same = x => (kind === 'evm' ? x.address.toLowerCase() === address.toLowerCase() : x.address === address);
        if (![...S.wallets, ...add].some(same)) add.push({ id: uid(), kind, address, label: rest.join(' ').slice(0, 20) });
      }
      if (!add.length) throw new UserError('这些地址都已经添加过了');
      S.wallets.push(...add); save(); redraw(); toast(`已添加 ${add.length} 个钱包，正在读取`); doRefresh();
    }),
    !S.settings.zerion && !S.settings.debank && h('p', { className: 'note' }, '现在能读到 EVM 钱包里的主流币，以及以太坊、Base、Arbitrum、Polygon 上有市价的其他代币。质押、借贷、流动性仓位要在“数据源”里填 Key 才能读到。'),
  ];
}

const SOURCE_INFO = {
  zerion: { title: 'Zerion（免费）', url: 'https://dashboard.zerion.io', text: '补全 EVM 和 Solana 的全部代币，以及 EVM 上的质押、借贷、流动性仓位。Solana 的 DeFi 仓位它还读不到。' },
  debank: { title: 'DeBank（付费，网页版也能用）', url: 'https://cloud.debank.com', text: '覆盖的 EVM 链和协议更多，需要在它那里先买额度。两个都填的话，EVM 优先用 DeBank，失败了自动换 Zerion。' },
};
const LOCAL_HINT = 'Zerion 规定只有本机打开的网页能用，你现在用的是网页版，所以这一项用不了。想免费读到 DeFi 仓位，可以在苹果电脑上下载这个项目，双击“启动看板.command”打开，再用备份文件把数据搬过去。';
function tabSources(redraw) {
  return [h('p', { className: 'note' }, '都可以不填。填了之后，对应的服务能看到你查询了哪些地址。为了省额度，同一个钱包一天只查一次，手动点“刷新”除外。'),
    Object.entries(SOURCE_INFO).map(([id, x]) => {
      const key = secretInput(), name = INDEXERS[id].name;
      return [h('h3', {}, x.title), h('p', { className: 'note' }, x.text, ' 创建地址：', h('a', { href: x.url, target: '_blank', rel: 'noopener noreferrer' }, new URL(x.url).host)),
        S.settings[id] ? h('ul', { className: 'items' }, itemRow(usable(id) ? `${name} 已启用` : `${name} 已保存，网页版不会使用`, `尾号 ${S.settings[id].slice(-4)}`, `${name} Key`, () => { S.settings[id] = ''; save(); redraw(); })) : !usable(id) ? h('p', { className: 'note' }, relay.available ? '先到“交易所”那一页启用服务器转发，这里就能用了。' : LOCAL_HINT) :
          form([field(`${name} Key`, key)], '测试并启用', async () => {
            const v = key.value.trim(); if (!/^[\x21-\x7e]+$/.test(v)) throw new UserError('Key 里有不该出现的字符，请重新复制');
            await INDEXERS[id].read(S.wallets.find(w => INDEXERS[id].kinds.includes(w.kind))?.address || '0x0000000000000000000000000000000000000001', v, []);
            S.settings[id] = v; save(); redraw(); toast(`${name} 已启用，正在重新读取`); doRefresh({ force: true });
          })];
    })];
}

function tabManual(redraw) {
  const mode = h('select', {}, h('option', { value: 'coin' }, '币（价格自动更新）'), h('option', { value: 'USD' }, '美元金额'), h('option', { value: 'CNY' }, '人民币金额'));
  const name = textInput({ required: true, maxlength: '20', placeholder: '例如：币安定期理财、Gate 账户' }), sym = textInput({ maxlength: '15', placeholder: 'USDT' }), amt = textInput({ inputmode: 'decimal', required: true });
  const symField = field('币种代号', sym);
  mode.addEventListener('change', () => { symField.hidden = mode.value !== 'coin'; });
  const desc = m => `${fmtAmount(m.amount)} ${m.mode === 'coin' ? m.symbol : m.cur === 'CNY' ? '人民币' : '美元'}`;
  return [listOf(S.manual.map(m => itemRow(m.name, desc(m), m.name, () => { S.manual = S.manual.filter(x => x.id !== m.id); save(); redraw(); doRefresh({ only: 'manual' }); })), '还没有手动资产。'),
    h('h3', {}, '添加手动资产'), h('p', { className: 'note' }, '用来补上自动读不到的钱，比如币安定期理财、Gate 账户、银行卡余额。欠款可以填负数。'),
    form([field('名称', name), field('类型', mode), symField, field('数量', amt)], '添加', async () => {
      const n = Number(amt.value.replace(/[,，\s]/g, '')), coin = mode.value === 'coin', symbol = sym.value.trim().toUpperCase();
      if (!Number.isFinite(n) || n === 0) throw new UserError('数量要填数字');
      if (coin && !symbol) throw new UserError('请填币种代号，例如 BTC');
      if (coin && await new Prices().of(symbol) === null) throw new UserError(`查不到 ${symbol} 的价格，请改用“美元金额”`);
      S.manual.push({ id: uid(), name: name.value.trim(), amount: n, ...(coin ? { mode: 'coin', symbol } : { mode: 'cash', cur: mode.value }) });
      save(); redraw(); toast('已添加'); doRefresh({ only: 'manual' });
    })];
}

function tabSafety(redraw, dlg) {
  const p0 = h('input', { type: 'password', required: true, autocomplete: 'current-password' }), p1 = h('input', { type: 'password', required: true, autocomplete: 'new-password' }), p2 = h('input', { type: 'password', required: true, autocomplete: 'new-password' });
  const lockSel = h('select', { onchange: e => { S.settings.lockMin = Number(e.target.value); save(); } }, [[5, '5 分钟'], [15, '15 分钟'], [60, '1 小时'], [0, '不自动锁定']].map(([v, t]) => h('option', { value: String(v), selected: S.settings.lockMin === v }, t)));
  return [
    h('h3', {}, '备份'), h('p', { className: 'note' }, '备份文件是加密的，要用你的密码才能打开。换手机、换浏览器，或者清理浏览器数据之前，先导出一份。'),
    h('div', { className: 'actions' }, btn('导出备份', async () => {
      await save(); const url = URL.createObjectURL(new Blob([await vault.seal(K, S)], { type: 'application/json' }));
      h('a', { href: url, download: `资产看板备份-${new Date().toLocaleDateString('sv')}.json` }).click(); setTimeout(() => URL.revokeObjectURL(url), 10e3);
    }, 'primary'), btn('从备份恢复', () => { dlg.close(); lock(); gate('import'); })),
    h('h3', {}, '没有操作多久后自动锁定'), field('时间', lockSel),
    h('h3', {}, '更换密码'), form([field('现在的密码', p0), field('新密码', p1, '至少 10 位'), field('再输一遍', p2)], '更换', async () => {
      await save(); await vault.open(localStorage.getItem(vault.STORE_KEY), p0.value);
      if (p1.value.length < 10) throw new UserError('新密码至少要 10 位');
      if (p1.value !== p2.value) throw new UserError('两次输入的新密码不一样');
      K = await vault.newKey(p1.value); await save(); redraw(); toast('密码已更换，旧备份仍然要用旧密码打开');
    }),
    h('h3', {}, '清理'), h('div', { className: 'actions' },
      btn('清空走势记录', () => { if (confirm('清空所有历史走势？账户和密钥会保留。')) { S.history = []; record(S); save(); toast('走势记录已清空'); } }, 'danger'),
      btn('清空全部数据', () => { if (confirm('删除这台设备上的所有密钥、地址和记录？\n\n没有备份的话无法恢复。不会影响你的真实资产。')) { K = null; localStorage.removeItem(vault.STORE_KEY); dlg.close(); lock(); } }, 'danger')),
  ];
}

// 鼠标停在色块上时显示说明
const bubble = h('div', { id: 'bubble', role: 'tooltip', hidden: true });
document.body.append(bubble);
addEventListener('pointermove', e => {
  const text = e.target.closest?.('[data-tip]')?.dataset.tip;
  bubble.hidden = !text; if (!text) return;
  bubble.textContent = text;
  bubble.style.left = Math.max(8, Math.min(innerWidth - bubble.offsetWidth - 8, e.clientX - bubble.offsetWidth / 2)) + 'px';
  bubble.style.top = (e.clientY > 60 ? e.clientY - bubble.offsetHeight - 12 : e.clientY + 18) + 'px';
});
document.addEventListener('pointerleave', () => { bubble.hidden = true; });

// ==================== 启动 ====================
if (window.top !== window.self) app.textContent = '为了安全，资产看板不能嵌在别的网页里打开。';
else if (!globalThis.crypto?.subtle) app.textContent = '这个打开方式不支持加密。请用 https 网址，或者双击“启动看板.command”打开。';
else gate();

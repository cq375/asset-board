// 汇总：刷新所有账户、合并同类币、记录历史快照、计算涨跌。
import { EXCHANGES } from './exchanges.js';
import { readWallet } from './chains.js';
import { Prices, usdCny, isStable, RENAMED } from './prices.js';
import { num } from './util.js';

const HALF_HOUR = 1800e3, DAY = 86400e3;
export const emptyState = () => ({
  v: 1, settings: { cur: 'CNY', hideSmall: true, lockMin: 15, zerion: '', debank: '', relayKey: '' },
  exchanges: [], wallets: [], manual: [], ignored: [], results: {}, history: [], fx: null,
});

/** 所有账户的统一列表（顺序固定）。 */
export function accounts(s) {
  return [
    ...s.exchanges.map(x => ({ id: x.id, type: 'cex', label: x.label || EXCHANGES[x.ex].name, sub: EXCHANGES[x.ex].name, group: x.group || '', src: x })),
    ...s.wallets.map(x => ({ id: x.id, type: 'chain', label: x.label || short(x.address), sub: short(x.address), group: x.group || '', src: x })),
    ...(s.manual.length ? [{ id: 'manual', type: 'manual', label: '手动资产', sub: `${s.manual.length} 项`, group: '', src: null }] : []),
  ];
}
export const short = a => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

async function readManual(s, prices) {
  const items = await Promise.all(s.manual.map(async m => {
    if (m.mode === 'coin') { const p = await prices.of(m.symbol); return { symbol: m.symbol.toUpperCase(), amount: m.amount, price: p, usd: p === null ? null : p * m.amount, place: m.name || '手动', verified: true }; }
    const rate = m.cur === 'CNY' ? s.fx?.rate : 1;
    return { symbol: m.cur, amount: m.amount, price: rate ? 1 / rate : null, usd: rate ? m.amount / rate : null, place: m.name || '手动', verified: true };
  }));
  const miss = items.filter(i => i.usd === null).map(i => i.symbol);
  return { items, warnings: miss.length ? [{ text: `查不到价格：${miss.join('、')}` }] : [] };
}

export function readAccount(acc, s, prices, { force = false } = {}) {
  if (acc.type === 'cex') return EXCHANGES[acc.src.ex].read(acc.src, prices);
  if (acc.type === 'manual') return readManual(s, prices);
  const prev = s.results[acc.id];
  const reuse = !force && prev?.fullAt > Date.now() - DAILY ? { at: prev.fullAt, items: prev.items.filter(i => i.src === 'full') } : null;
  const skip = s.exchanges.some(x => x.ex === 'aster') ? ['aster'] : [];
  return readWallet(acc.src, { keys: { zerion: s.settings.zerion, debank: s.settings.debank }, reuse, skip });
}

/** 某一块没读到时，沿用上次的数据，避免总额突然“少了一块”。 */
export function fillGaps(result, prev) {
  if (!prev) return result;
  const items = [...result.items], positions = [...(result.positions || [])], warnings = [];
  const carried = new Set(); // 同一块可能有多条提醒，旧数据只补一次
  for (const w of result.warnings) {
    if (w.degraded) {
      const old = prev.items.filter(i => i.src === 'full');
      if (old.length) {
        for (let i = items.length - 1; i >= 0; i--) if (items[i].src === 'basic' || items[i].src === 'scan') items.splice(i, 1);
        items.push(...old); warnings.push({ text: w.text.replace('这次只读到主流币', '先用上次的完整数据') });
        continue;
      }
    }
    if (w.scan) {
      const old = items.some(i => i.src === 'full') ? [] : prev.items.filter(i => i.src === 'scan' && w.scan.includes(i.chain));
      items.push(...old); warnings.push(old.length ? { ...w, text: w.text + '（先用上次的数据）' } : w);
      continue;
    }
    const where = w.place || w.chain;
    if (!where) { warnings.push(w); continue; }
    const old = w.place ? prev.items.filter(i => i.place === where) : prev.items.filter(i => i.chain === where && i.src !== 'full' && i.src !== 'scan');
    const oldPos = (prev.positions || []).filter(p => p.src === where);
    if (!carried.has(where)) {
      carried.add(where);
      items.push(...old);
      if (!positions.some(p => p.src === where)) positions.push(...oldPos);
    }
    warnings.push(old.length || oldPos.length ? { ...w, text: w.text + '（先用上次的数据）' } : w);
  }
  return { ...result, items, positions, warnings };
}

// ---------- 什么时候更新 ----------
/** 每个账户一天更新一次。用 20 小时，这样每天差不多同一时间打开都会更新。 */
export const DAILY = 20 * 3600e3;
/** 没读到的隔一阵再试，8 小时内最多再试 4 次，还不行就等第二天。 */
const RETRY = [0.5, 1, 2, 4].map(h => h * 3600e3);
const missing = r => !!r.error || (r.warnings || []).some(w => w.degraded || w.scan || w.chain || w.place);

export function dueAt(r) {
  if (!r) return 0;
  if (r.retryAt) return r.retryAt;
  if (r.retryAt === undefined && missing(r)) return 0; // 旧版本留下的、没读全的结果
  return r.at ? r.at + DAILY : 0;
}
/** 现在该读哪些账户：先是手动要求的（want），再是从没读过的，最后按到期先后。 */
export function pending(s, want = new Set(), now = Date.now()) {
  const due = a => dueAt(s.results[a.id]), rank = a => (want.has(a.id) ? 0 : s.results[a.id]?.at ? 2 : 1);
  return accounts(s).filter(a => want.has(a.id) || due(a) <= now).sort((a, b) => rank(a) - rank(b) || due(a) - due(b));
}

export async function updateRate(s) {
  if (!s.fx || s.fx.at < Date.now() - DAY / 2) await usdCny().then(rate => { s.fx = { rate, at: Date.now() }; }).catch(() => {});
}
/** 读一个账户，写回结果，并定好下次什么时候读。 */
export async function readOne(s, acc, prices, { force = false } = {}) {
  const prev = s.results[acc.id];
  let next, failed = true;
  try { const raw = await readAccount(acc, s, prices, { force }); failed = missing(raw); next = { ...fillGaps(raw, prev), at: Date.now() }; }
  catch (e) { next = { items: [], warnings: [], ...prev, error: e.message || '读取失败', errorAt: Date.now() }; }
  const tries = failed ? (prev?.tries || 0) + 1 : 0;
  next.retryAt = failed ? Date.now() + (RETRY[tries - 1] ?? DAILY) : null;
  next.tries = tries > RETRY.length ? 0 : tries;
  if (accounts(s).some(a => a.id === acc.id)) s.results[acc.id] = next; // 读取途中被删掉的账户不写回
  for (const id of Object.keys(s.results)) if (!accounts(s).some(a => a.id === id)) delete s.results[id];
  record(s);
}

// ---------- 合并同类币 ----------
const ALIAS = { ...RENAMED, WETH: 'ETH', UETH: 'ETH', WBTC: 'BTC', CBBTC: 'BTC', BTCB: 'BTC', 'BTC.B': 'BTC', UBTC: 'BTC', USOL: 'SOL', WSOL: 'SOL', WBNB: 'BNB', WHYPE: 'HYPE', WAVAX: 'AVAX', WPOL: 'POL', 'USDC.E': 'USDC', USDBC: 'USDC', 'USD₮0': 'USDT', 'USD₮': 'USDT', USDT0: 'USDT', XBT: 'BTC' };
export function assetKey(i) {
  const s = i.symbol.toUpperCase();
  if (i.id) return `${s}|${i.id}`; // 同名但不是同一个币，例如 Lighter 的 LIT
  return i.verified === false ? `${s}|${i.contract || i.chain || ''}` : ALIAS[s] || s;
}
export const GROUPS = [['stable', '稳定币和现金'], ['btc', 'BTC'], ['eth', 'ETH'], ['other', '其他币']];
const ETH_LIKE = new Set(['ETH', 'STETH', 'WSTETH', 'WEETH', 'CBETH', 'RETH', 'EZETH', 'WBETH', 'BETH', 'METH']);
function groupOf(key) {
  if (key.includes('|')) return 'other';
  return isStable(key) || key === 'CNY' || key === 'USD' ? 'stable' : key === 'BTC' ? 'btc' : ETH_LIKE.has(key) ? 'eth' : 'other';
}

const DEX = new Set(['Hyperliquid', 'Lighter']);
/** type 筛选来源，group 筛选分组；总额和账户列表始终是全部。 */
export function summarize(s, { type = 'all', group = null } = {}) {
  const ignored = new Set(s.ignored), assets = new Map();
  const accs = accounts(s).map(a => {
    const r = s.results[a.id], mix = Object.fromEntries(GROUPS.map(([g]) => [g, 0])), holds = []; let usd = 0, dexUsd = 0;
    for (const i of r?.items || []) {
      const key = assetKey(i);
      if (ignored.has(key)) continue;
      usd += i.usd || 0; if (DEX.has(i.chain)) dexUsd += i.usd || 0;
      const kind = groupOf(key); mix[kind] += i.usd || 0;
      holds.push({ symbol: i.symbol, kind, place: [i.chain, i.place].filter(Boolean).join(' · '), amount: i.amount, usd: i.usd });
      if ((type !== 'all' && a.type !== type) || (group !== null && a.group !== group)) continue;
      let row = assets.get(key);
      if (!row) assets.set(key, row = { key, kind, symbol: key.split('|')[0], contract: key.includes('|') ? i.contract : undefined, unverified: i.verified === false, amount: 0, usd: 0, priced: false, parts: [] });
      row.amount += i.amount; row.usd += i.usd || 0; row.priced ||= i.usd !== null;
      row.parts.push({ account: a.label, place: [i.chain, i.place].filter(Boolean).join(' · '), symbol: i.symbol, amount: i.amount, usd: i.usd });
    }
    return { ...a, usd, dexUsd, mix, holds, positions: r?.positions || [], at: r?.at, error: r?.error, warnings: r?.warnings || [], loaded: !!r?.at };
  });
  const rows = [...assets.values()];
  for (const r of rows) {
    // 数量正负相抵（一边存一边借）时算不出有意义的单价
    r.price = r.priced && Math.abs(r.amount) > 1e-12 && r.usd / r.amount > 0 ? r.usd / r.amount : null;
    r.parts.sort((a, b) => (b.usd || 0) - (a.usd || 0));
  }
  rows.sort((a, b) => b.usd - a.usd || a.symbol.localeCompare(b.symbol));
  const total = accs.reduce((t, a) => t + a.usd, 0);
  const groups = Object.fromEntries(GROUPS.map(([g]) => [g, 0]));
  for (const r of rows) groups[groupOf(r.key)] += r.usd;
  const byGroup = [...new Set(accs.map(a => a.group))].map(name => {
    const list = accs.filter(a => a.group === name);
    return { name, usd: list.reduce((t, a) => t + a.usd, 0), count: list.length };
  }).sort((a, b) => b.usd - a.usd);
  const positions = accs.flatMap(a => a.positions.map(p => ({ ...p, account: a.label }))).sort((a, b) => b.notional - a.notional);
  return { accounts: accs, assets: rows, groups, byGroup, positions, total, shown: rows.reduce((t, r) => t + r.usd, 0), complete: accs.length > 0 && accs.every(a => a.loaded) };
}

// ---------- 历史快照 ----------
/** 有账户从没读成功过时不记录，免得走势图出现假的“暴跌”。 */
export function record(s, now = Date.now()) {
  const sum = summarize(s);
  if (!sum.complete) return;
  const snap = { t: now, a: Object.fromEntries(sum.accounts.map(a => [a.id, Math.round(a.usd * 100) / 100])) };
  const last = s.history.at(-1);
  if (last && Math.floor(last.t / HALF_HOUR) === Math.floor(now / HALF_HOUR)) s.history[s.history.length - 1] = snap;
  else s.history.push(snap);
  s.history = thin(s.history, now);
}
const dayOf = t => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
/** 最近 7 天保留每半小时一条，更早的每天只留最后一条。 */
export function thin(list, now) {
  return list.filter((x, i) => now - x.t < 7 * DAY || !list[i + 1] || dayOf(list[i + 1].t) !== dayOf(x.t));
}
export const snapTotal = x => Object.values(x.a).reduce((t, v) => t + num(v), 0);

/** 与大约 days 天前相比的变化。只比较两边都有的账户，新加一个账户不会被算成“赚了”。 */
export function change(s, sum, days, now = Date.now()) {
  const target = now - days * DAY;
  let best = null;
  for (const x of s.history) if (!best || Math.abs(x.t - target) < Math.abs(best.t - target)) best = x;
  if (!best || Math.abs(best.t - target) > days * DAY * 0.35) return null;
  let a = 0, b = 0;
  for (const acc of sum.accounts) if (acc.id in best.a) { a += num(best.a[acc.id]); b += acc.usd; }
  return a > 0 ? { diff: b - a, ratio: (b - a) / a, since: best.t } : null;
}

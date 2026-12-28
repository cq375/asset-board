// 按钱包地址直接读取的去中心化合约平台：Hyperliquid、Lighter。都是公开查询，不需要密钥。
import { postJson, request, getJson, num, sleep, mk, UserError } from './util.js';

/** 合约持仓只用来展示：盈亏已经在账户权益里，仓位价值不能再加进总资产。做法来自 your-quantguy/crypto-portfolio-tracker-oss（MIT）。 */
export const position = (src, symbol, size, notional, pnl) => ({ src, symbol, side: size < 0 ? '空' : '多', notional: Math.abs(num(notional)), pnl: num(pnl) });

/** Hyperliquid 按网络地址限制每分钟的查询量，同一网络里的其他程序也算在内。被拒后等这么久再试。 */
export const HL_WAIT = [12e3, 30e3];
export async function hyperliquid(address) {
  const info = async body => {
    for (let i = 0; ; i++) {
      try { return await postJson('https://api.hyperliquid.xyz/info', body); } catch (e) { if (!e.busy || i >= HL_WAIT.length) throw e; }
      await sleep(HL_WAIT[i]);
    }
  };
  const user = address.toLowerCase(), at = { chain: 'Hyperliquid' };
  const warnings = [];
  const mode = await info({ type: 'userAbstraction', user }), spot = await info({ type: 'spotClearinghouseState', user }), perp = await info({ type: 'clearinghouseState', user });
  const vaults = await info({ type: 'userVaultEquities', user }), stake = await info({ type: 'delegatorSummary', user });
  const items = [];
  const balances = (spot.balances || []).filter(b => num(b.total));
  const staked = num(stake?.delegated) + num(stake?.undelegated) + num(stake?.totalPendingWithdrawal);

  // 现货价格表比较大，只有持有 USDC 以外的币时才拉。
  let priceOf = t => (t === 0 ? 1 : null);
  if (staked || balances.some(b => b.token !== 0)) {
    const [meta, ctxs] = await info({ type: 'spotMetaAndAssetCtxs' });
    const mark = new Map(ctxs.map(c => [c.coin, num(c.markPx)]));
    const table = new Map([[0, 1]]);
    for (const u of meta.universe) if (u.tokens[1] === 0 && mark.get(u.name) > 0 && !table.has(u.tokens[0])) table.set(u.tokens[0], mark.get(u.name));
    priceOf = t => table.get(t) ?? null;
  }
  for (const b of balances) items.push(mk(b.coin, num(b.total), priceOf(b.token), { ...at, place: '现货' }));
  if (staked) items.push(mk('HYPE', staked, priceOf(150), { ...at, place: '质押' }));
  const vault = (vaults || []).reduce((s, v) => s + num(v.equity), 0);
  if (vault) items.push(mk('USDC', vault, 1, { ...at, place: '金库' }));

  // 合约：主盘 + 第三方盘（HIP-3）。没用过合约的地址跳过，省请求。
  let states = [perp];
  if (items.length || num(perp.marginSummary?.accountValue) || perp.assetPositions?.length) {
    for (const d of await info({ type: 'perpDexs' })) if (d) states.push(await info({ type: 'clearinghouseState', user, dex: d.name }));
  }
  const open = states.flatMap(s => s.assetPositions || []).map(p => p.position).filter(p => num(p?.szi));
  const positions = open.map(p => position('Hyperliquid', p.coin, num(p.szi), p.positionValue, p.unrealizedPnl));
  if (mode === 'unifiedAccount' || mode === 'portfolioMargin') {
    // 统一账户：本金都在现货余额里，合约只需补上未实现盈亏。
    const pnl = positions.reduce((s, p) => s + p.pnl, 0);
    if (pnl) items.push(mk('USDC', pnl, 1, { ...at, place: '合约未实现盈亏' }));
    if (mode === 'portfolioMargin') warnings.push({ text: 'Hyperliquid 是组合保证金模式，如果有借款，金额可能不准' });
  } else {
    const equity = states.reduce((s, x) => s + num(x.marginSummary?.accountValue), 0);
    if (equity) items.push(mk('USDC', equity, 1, { ...at, place: '合约账户' }));
  }
  return { items, warnings, positions };
}

// ==================== Lighter ====================
const LIGHTER = 'https://mainnet.zklighter.elliot.ai/api/v1/';
const NO_ACCOUNT = 21100, STAKING_POOL = 4;
/** Lighter 的 LIT 和别家的 LIT 不是同一个币，带上标记，避免被合并到一起。 */
const tag = symbol => (symbol === 'LIT' ? { id: 'Lighter' } : {});

export async function lighter(address) {
  const r = await request(`${LIGHTER}account?by=l1_address&value=${address}`);
  if (r.json?.code === NO_ACCOUNT) return { items: [], warnings: [], positions: [] };
  if (!r.ok || !Array.isArray(r.json?.accounts)) throw new UserError(`Lighter 返回异常（${r.status}）`);
  // 0 主账户、1 子账户。自己开的公共金库里有别人的钱，不能整个算进来；自己那份在 shares 里。
  const mine = r.json.accounts.filter(a => a.account_type === 0 || a.account_type === 1);
  const at = { chain: 'Lighter' }, items = [], warnings = [], positions = [];

  const shares = mine.flatMap(a => a.shares || []).filter(s => num(s.shares_amount));
  let price = s => (s === 'USDC' ? 1 : null);
  if (shares.length || mine.some(a => (a.assets || []).some(x => x.symbol !== 'USDC' && (num(x.balance) || num(x.margin_balance))))) {
    const table = new Map((await getJson(LIGHTER + 'assetDetails')).asset_details.map(x => [x.symbol, num(x.index_price)]));
    price = s => (s === 'USDC' ? 1 : table.get(s) || null);
  }
  for (const a of mine) {
    // total_asset_value = USDC 保证金 + 未实现盈亏；现货余额和用作抵押的其他币都不在里面。
    const perp = num(a.total_asset_value);
    if (perp) items.push(mk('USDC', perp, 1, { ...at, place: '合约账户' }));
    for (const x of a.assets || []) {
      const n = num(x.balance) + (x.symbol === 'USDC' ? 0 : num(x.margin_balance));
      if (n) items.push(mk(x.symbol, n, price(x.symbol), { ...at, ...tag(x.symbol), place: '现货' }));
    }
    for (const p of a.positions || []) if (num(p.position)) positions.push(position('Lighter', p.symbol, num(p.sign) * num(p.position), p.position_value, p.unrealized_pnl));
    if (a.pending_unlocks?.length) warnings.push({ text: 'Lighter 有正在解锁的资产，解锁完成前没有计入' });
  }
  for (const s of shares) {
    try {
      const p = (await getJson(`${LIGHTER}account?by=index&value=${num(s.public_pool_index)}`)).accounts[0];
      const part = num(s.shares_amount) / num(p.pool_info.total_shares);
      if (!Number.isFinite(part)) throw new UserError('金库份额异常');
      if (p.account_type === STAKING_POOL) {
        for (const x of p.assets) if (num(x.balance)) items.push(mk(x.symbol, num(x.balance) * part, price(x.symbol), { ...at, ...tag(x.symbol), place: '质押' }));
      } else {
        const extra = p.assets.reduce((t, x) => t + (x.symbol === 'USDC' ? num(x.balance) : (num(x.balance) + num(x.margin_balance)) * (price(x.symbol) || 0)), 0);
        items.push(mk('USDC', (num(p.total_asset_value) + extra) * part, 1, { ...at, place: '金库' }));
      }
    } catch { throw new UserError('金库份额没读到'); } // 整个平台沿用上次数据，避免总额少一块
  }
  return { items, warnings, positions };
}

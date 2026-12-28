// 链上读取。只需要公开地址，永远不需要私钥或助记词。
import { getJson, postJson, request, num, fromUnits, pool, sleep, chunk, UserError } from './util.js';
import { llama } from './prices.js';

// 免密钥模式能识别的链与主流代币（地址均已在链上核对过 symbol 和 decimals）。
const EVM = {
  ethereum: { name: 'Ethereum', rpc: ['https://ethereum-rpc.publicnode.com'], coin: ['ETH', 'coingecko:ethereum'], tokens: {
    USDT: ['0xdAC17F958D2ee523a2206206994597C13D831ec7', 6], USDC: ['0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 6], DAI: ['0x6B175474E89094C44Da98b954EedeAC495271d0F', 18],
    USDe: ['0x4c9EDD5852cd905f086C759E8383e09bff1E68B3', 18], sUSDe: ['0x9D39A5DE30e57443BfF2A8307A4256c8797A3497', 18], USDS: ['0xdC035D45d973E3EC169d2276DDab16f1e407384F', 18],
    WETH: ['0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', 18], stETH: ['0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84', 18], wstETH: ['0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', 18],
    weETH: ['0xCd5fE23C85820F7B72D0926FC9b05b43E359b7ee', 18], WBTC: ['0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', 8], cbBTC: ['0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', 8],
    LINK: ['0x514910771AF9Ca656af840dff83E8264EcF986CA', 18], UNI: ['0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984', 18], AAVE: ['0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9', 18],
    PEPE: ['0x6982508145454Ce325dDbE47a25d4ec3d2311933', 18], ENA: ['0x57e114B691Db790C35207b2e685D4A43181e6061', 18] } },
  bsc: { name: 'BNB Chain', rpc: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org'], coin: ['BNB', 'coingecko:binancecoin'], tokens: {
    USDT: ['0x55d398326f99059fF775485246999027B3197955', 18], USDC: ['0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', 18], FDUSD: ['0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409', 18],
    USD1: ['0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d', 18], WBNB: ['0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', 18], BTCB: ['0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c', 18],
    WETH: ['0x2170Ed0880ac9A755fd29B2688956BD959F933F8', 18], CAKE: ['0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82', 18] } },
  base: { name: 'Base', rpc: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'], coin: ['ETH', 'coingecko:ethereum'], tokens: {
    USDC: ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 6], USDT: ['0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', 6], WETH: ['0x4200000000000000000000000000000000000006', 18],
    cbBTC: ['0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', 8], cbETH: ['0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22', 18], AERO: ['0x940181a94A35A4569E4529A3CDfB74e38FD98631', 18],
    VIRTUAL: ['0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b', 18] } },
  arbitrum: { name: 'Arbitrum', rpc: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc'], coin: ['ETH', 'coingecko:ethereum'], tokens: {
    USDC: ['0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 6], 'USDC.e': ['0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8', 6], USDT: ['0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 6],
    WETH: ['0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', 18], WBTC: ['0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f', 8], ARB: ['0x912CE59144191C1204E64559FE8253a0e49E6548', 18],
    GMX: ['0xfc5A1A6EB076a2C7aD06eD22C90d7E710E35ad0a', 18] } },
  optimism: { name: 'Optimism', rpc: ['https://optimism-rpc.publicnode.com', 'https://mainnet.optimism.io'], coin: ['ETH', 'coingecko:ethereum'], tokens: {
    USDC: ['0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', 6], USDT: ['0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', 6], WETH: ['0x4200000000000000000000000000000000000006', 18],
    OP: ['0x4200000000000000000000000000000000000042', 18], WBTC: ['0x68f180fcCe6836688e9084f035309E29Bf0A2095', 8] } },
  polygon: { name: 'Polygon', rpc: ['https://polygon-bor-rpc.publicnode.com'], coin: ['POL', 'coingecko:polygon-ecosystem-token'], tokens: {
    USDC: ['0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 6], 'USDC.e': ['0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174', 6], USDT: ['0xc2132D05D31c914a87C6611C10748AEb04B58e8F', 6],
    WETH: ['0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619', 18], WBTC: ['0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6', 8] } },
  avax: { name: 'Avalanche', rpc: ['https://avalanche-c-chain-rpc.publicnode.com', 'https://api.avax.network/ext/bc/C/rpc'], coin: ['AVAX', 'coingecko:avalanche-2'], tokens: {
    USDC: ['0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', 6], USDT: ['0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', 6], WAVAX: ['0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7', 18],
    'BTC.b': ['0x152b9d0FdC40C096757F570A51E494bd4b943E50', 8] } },
  hyperliquid: { name: 'HyperEVM', rpc: ['https://rpc.hyperliquid.xyz/evm'], coin: ['HYPE', 'coingecko:hyperliquid'], tokens: { WHYPE: ['0x5555555555555555555555555555555555555555', 18] } },
};
const ZERION_CHAIN = { 'binance-smart-chain': 'BNB Chain', avalanche: 'Avalanche', ethereum: 'Ethereum', base: 'Base', arbitrum: 'Arbitrum', optimism: 'Optimism', polygon: 'Polygon', solana: 'Solana', hyperevm: 'HyperEVM' };
const ZERION_KIND = { deposit: '存入', loan: '借款', locked: '锁仓', staked: '质押', reward: '待领取', investment: '投资' };

// ---------- 认地址 ----------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58bytes(s) {
  let v = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) return null; v = v * 58n + BigInt(i); }
  const out = []; while (v > 0n) { out.unshift(Number(v & 255n)); v >>= 8n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return out;
}
/** 自动判断地址属于哪类链；认不出来返回 null。 */
export function detectAddress(s) {
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return 'evm';
  if (/^bc1[02-9ac-hj-np-z]{11,71}$/.test(s)) return 'btc';
  if (s.length < 26 || s.length > 44) return null;
  const b = b58bytes(s);
  if (!b) return null;
  if (b.length === 32) return 'solana';
  if (b.length === 25) return b[0] === 0x41 ? 'tron' : b[0] === 0 || b[0] === 5 ? 'btc' : null;
  return null;
}
export const KIND_NAME = { evm: 'EVM 钱包', solana: 'Solana', btc: 'Bitcoin', tron: 'Tron' };

const mk = (symbol, amount, price, rest) => ({ symbol, amount, price, usd: price === null ? null : amount * price, verified: true, ...rest });

// ---------- 各数据源 ----------
async function rpcBatch(urls, calls) {
  let err;
  for (const url of urls) {
    try {
      const res = await postJson(url, calls.map((c, id) => ({ jsonrpc: '2.0', id, ...c })));
      if (!Array.isArray(res)) throw new UserError('节点拒绝了请求');
      const by = new Map(res.map(r => [r.id, r]));
      return calls.map((_, i) => { const r = by.get(i); if (!r || r.error || typeof r.result !== 'string') throw new UserError('节点返回不完整'); return r.result; });
    } catch (e) { err = e; }
  }
  throw err;
}

async function evmBasic(address) {
  const data = '0x70a08231' + address.slice(2).toLowerCase().padStart(64, '0');
  const warnings = [], found = [];
  await pool(Object.entries(EVM), 4, async ([id, c]) => {
    try {
      const toks = Object.entries(c.tokens);
      const [native, ...rest] = await rpcBatch(c.rpc, [
        { method: 'eth_getBalance', params: [address, 'latest'] },
        ...toks.map(([, [to]]) => ({ method: 'eth_call', params: [{ to, data }, 'latest'] })),
      ]);
      if (BigInt(native)) found.push({ symbol: c.coin[0], amount: fromUnits(native, 18), pid: c.coin[1], chain: c.name });
      toks.forEach(([symbol, [to, d]], i) => { const raw = rest[i] === '0x' ? 0n : BigInt(rest[i]); if (raw) found.push({ symbol, amount: fromUnits(raw, d), pid: `${id}:${to}`, chain: c.name, contract: to }); });
    } catch (e) { warnings.push({ chain: c.name, text: `${c.name} 没读到：${e.message}` }); }
  });
  if (warnings.length === Object.keys(EVM).length) throw new UserError('所有公链节点都连不上，请检查网络或代理');
  const price = found.length ? await llama(found.map(f => f.pid)) : () => null;
  return { warnings, items: found.map(({ pid, ...f }) => mk(f.symbol, f.amount, price(pid)?.price ?? null, { chain: f.chain, contract: f.contract, place: '钱包', src: 'basic' })) };
}

// Zerion 免费档有频率限制，所有请求排队走。
let queue = Promise.resolve();
const queued = fn => { const p = queue.then(fn); queue = p.catch(() => {}).then(() => sleep(400)); return p; };

export async function zerion(address, apiKey) {
  const items = [];
  let url = `https://api.zerion.io/v1/wallets/${address}/positions/?currency=usd&sort=value&` + new URLSearchParams({ 'filter[positions]': 'no_filter', 'filter[trash]': 'only_non_trash' });
  for (let page = 0; url && page < 10; page++) {
    const r = await queued(() => request(url, { headers: { authorization: 'Basic ' + btoa(apiKey + ':'), accept: 'application/json' }, timeout: 40000 }));
    if (r.status === 401) throw new UserError('Zerion Key 不对');
    if (r.status === 429) throw new UserError('Zerion 免费额度暂时用完了');
    if (!r.ok || !Array.isArray(r.json?.data)) throw new UserError(`Zerion 返回异常（${r.status}）`);
    for (const p of r.json.data) {
      const a = p.attributes, f = a.fungible_info || {}, chainId = p.relationships?.chain?.data?.id || '';
      const app = a.application_metadata?.name || a.protocol || '';
      if (/^hyperliquid/i.test(app)) continue; // Hyperliquid 单独直读，避免算两遍
      const sign = a.position_type === 'loan' ? -1 : 1;
      const amount = sign * num(a.quantity?.float), kind = ZERION_KIND[a.position_type];
      if (!amount) continue;
      items.push({
        symbol: f.symbol || '?', amount, price: a.price ?? null, usd: typeof a.value === 'number' ? sign * Math.abs(a.value) : null,
        chain: ZERION_CHAIN[chainId] || chainId, contract: f.implementations?.find(x => x.chain_id === chainId)?.address || undefined,
        place: kind ? [app, kind].filter(Boolean).join(' · ') : '钱包', verified: f.flags?.verified === true, src: 'zerion',
      });
    }
    const next = r.json.links?.next;
    url = typeof next === 'string' && next.startsWith('https://api.zerion.io/') ? next : null;
  }
  return { items, warnings: [] };
}

const SOL_KNOWN = { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT', So11111111111111111111111111111111111111112: 'SOL' };
async function solanaBasic(address) {
  const r = await getJson(`https://lite-api.jup.ag/ultra/v1/holdings/${address}`);
  const toks = Object.entries(r.tokens || {}).map(([mint, accs]) => [mint, accs.reduce((s, a) => s + num(a.uiAmount), 0)]).filter(t => t[1] > 0);
  const price = await llama(['coingecko:solana', ...toks.map(t => 'solana:' + t[0])]);
  const items = [];
  if (num(r.uiAmount)) items.push(mk('SOL', num(r.uiAmount), price('coingecko:solana')?.price ?? null, { chain: 'Solana', place: '钱包', src: 'basic' }));
  for (const [mint, amount] of toks) {
    const p = price('solana:' + mint);
    if (p) items.push(mk(SOL_KNOWN[mint] || p.symbol || '?', amount, p.price, { chain: 'Solana', contract: mint, place: '钱包', verified: !!SOL_KNOWN[mint], src: 'basic' }));
  }
  return { items, warnings: [] };
}

async function btc(address) {
  const r = await getJson(`https://mempool.space/api/address/${address}`);
  const sats = [r.chain_stats, r.mempool_stats].reduce((s, x) => s + num(x.funded_txo_sum) - num(x.spent_txo_sum), 0);
  const price = await llama(['coingecko:bitcoin']);
  return { warnings: [], items: sats ? [mk('BTC', sats / 1e8, price('coingecko:bitcoin')?.price ?? null, { chain: 'Bitcoin', place: '钱包' })] : [] };
}

const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
async function tron(address) {
  const a = (await getJson(`https://api.trongrid.io/v1/accounts/${address}`)).data?.[0];
  if (!a) return { items: [], warnings: [] };
  const sum = (list, k) => (list || []).reduce((s, x) => s + num(x[k]), 0);
  const staked = sum(a.frozenV2, 'amount') + sum(a.unfrozenV2, 'unfreeze_amount');
  const toks = (a.trc20 || []).flatMap(o => Object.entries(o)).filter(t => /^\d+$/.test(t[1]) && t[1] !== '0');
  const price = await llama(['coingecko:tron', ...toks.map(t => 'tron:' + t[0])]);
  const trx = price('coingecko:tron')?.price ?? null, at = { chain: 'Tron' };
  const items = [];
  if (num(a.balance)) items.push(mk('TRX', num(a.balance) / 1e6, trx, { ...at, place: '钱包' }));
  if (staked) items.push(mk('TRX', staked / 1e6, trx, { ...at, place: '质押' }));
  for (const [c, raw] of toks) {
    const p = price('tron:' + c);
    if (p && p.decimals !== undefined) items.push(mk(p.symbol || '?', fromUnits(raw, p.decimals), p.price, { ...at, contract: c, place: '钱包', verified: c === TRON_USDT }));
  }
  return { items, warnings: [] };
}

export async function hyperliquid(address) {
  const info = body => postJson('https://api.hyperliquid.xyz/info', body);
  const user = address.toLowerCase(), at = { chain: 'Hyperliquid' };
  const [mode, spot, perp, vaults, stake] = await Promise.all([
    info({ type: 'userAbstraction', user }), info({ type: 'spotClearinghouseState', user }), info({ type: 'clearinghouseState', user }),
    info({ type: 'userVaultEquities', user }), info({ type: 'delegatorSummary', user }),
  ]);
  const items = [], warnings = [];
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
    const dexs = (await info({ type: 'perpDexs' })).filter(Boolean).map(d => d.name);
    states = states.concat(await pool(dexs, 4, dex => info({ type: 'clearinghouseState', user, dex })));
  }
  if (mode === 'unifiedAccount' || mode === 'portfolioMargin') {
    // 统一账户：本金都在现货余额里，合约只需补上未实现盈亏。
    const pnl = states.flatMap(s => s.assetPositions || []).reduce((s, p) => s + num(p.position?.unrealizedPnl), 0);
    if (pnl) items.push(mk('USDC', pnl, 1, { ...at, place: '合约未实现盈亏' }));
    if (mode === 'portfolioMargin') warnings.push({ text: 'Hyperliquid 是组合保证金模式，如果有借款，金额可能不准' });
  } else {
    const equity = states.reduce((s, x) => s + num(x.marginSummary?.accountValue), 0);
    if (equity) items.push(mk('USDC', equity, 1, { ...at, place: '合约账户' }));
  }
  return { items, warnings };
}

/**
 * 读取一个钱包。zerionKey 有值时走完整模式（全部代币 + DeFi），失败自动退回基础模式。
 * reuse：半小时内的 Zerion 结果可以直接复用，节省免费额度。
 */
export async function readWallet(acc, { zerionKey, reuse }) {
  if (acc.kind === 'btc') return btc(acc.address);
  if (acc.kind === 'tron') return tron(acc.address);
  const basic = () => (acc.kind === 'evm' ? evmBasic(acc.address) : solanaBasic(acc.address));
  const main = async () => {
    if (!zerionKey) return basic();
    if (reuse) return { items: reuse.items, warnings: [], zerionAt: reuse.at };
    try { return { ...await zerion(acc.address, zerionKey), zerionAt: Date.now() }; } catch (e) {
      const r = await basic();
      return { ...r, warnings: [...r.warnings, { degraded: true, text: `${e.message}，这次只读到主流币` }] };
    }
  };
  if (acc.kind === 'solana') return main();
  const [m, hl] = await Promise.all([main(), hyperliquid(acc.address).catch(e => ({ items: [], warnings: [{ chain: 'Hyperliquid', text: `Hyperliquid 没读到：${e.message}` }] }))]);
  return { ...m, items: [...m.items, ...hl.items], warnings: [...m.warnings, ...hl.warnings] };
}

// 链上读取。只需要公开地址，永远不需要私钥或助记词。
import { getJson, postJson, num, fromUnits, pool, sleep, mk, UserError } from './util.js';
import { llama } from './prices.js';
import { hyperliquid, lighter } from './perpdex.js';
import { indexersFor, usable } from './indexers.js';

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

// ---------- 认地址 ----------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58bytes(s) {
  let v = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) return null; v = v * 58n + BigInt(i); }
  const out = []; while (v > 0n) { out.unshift(Number(v & 255n)); v >>= 8n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return out;
}
/** TON 地址是 48 位，自带校验码，抄错一位就认不出来。 */
function isTon(s) {
  if (!/^[EUk0][Qf][\w-]{46}$/.test(s)) return false;
  const b = Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  let crc = 0;
  for (const x of b.subarray(0, 34)) { crc ^= x << 8; for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff; }
  return b[34] === crc >> 8 && b[35] === (crc & 255);
}
const BASE58_KIND = { 0x41: 'tron', 0: 'btc', 5: 'btc', 0x1e: 'doge', 0x16: 'doge' };
/**
 * 自动判断地址属于哪类链；认不出来返回 null。
 * Sui 地址和私钥长得一模一样（0x + 64 位），所以必须由用户写明 sui: 前缀，绝不自动猜。
 */
export function detectAddress(s) {
  if (/^sui:0x[0-9a-fA-F]{64}$/i.test(s)) return 'sui';
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return 'evm';
  if (/^bc1[02-9ac-hj-np-z]{11,71}$/.test(s)) return 'btc';
  if (isTon(s)) return 'ton';
  if (s.length < 26 || s.length > 44) return null;
  const b = b58bytes(s);
  if (!b) return null;
  if (b.length === 32) return 'solana';
  return b.length === 25 ? BASE58_KIND[b[0]] || null : null;
}
export const KIND_NAME = { evm: 'EVM 钱包', solana: 'Solana', btc: 'Bitcoin', tron: 'Tron', sui: 'Sui', ton: 'TON', doge: 'Dogecoin' };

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

// Blockscout 区块浏览器（免费、不用 Key）：补上主流币名单以外的代币。它有防机器人验证，偶尔会连不上，所以只当补充。
const SCAN = { ethereum: 'eth', base: 'base', arbitrum: 'arbitrum', polygon: 'polygon' };
const POLYGON_NATIVE = '0x0000000000000000000000000000000000001010'; // 原生币的影子合约，算进来会重复
// 借贷平台的存款凭证：这里看不到对应的借款，只算存款会把资产算多，所以不计入。
const RECEIPT = /^(aave|spark|compound|moonwell|radiant) (?!token$|capital$)|debt/i;
async function scanTokens(id, address) {
  const { items = [] } = await getJson(`https://${SCAN[id]}.blockscout.com/api/v2/addresses/${address}/tokens?type=ERC-20`, { timeout: 12000 });
  const known = new Set([POLYGON_NATIVE, ...Object.values(EVM[id].tokens).map(t => t[0].toLowerCase())]);
  const list = items.filter(({ token: t }) => num(t.exchange_rate) > 0 && num(t.circulating_market_cap) > 0 && t.decimals !== null && !known.has(t.address_hash.toLowerCase()) && !RECEIPT.test(t.name || ''));
  if (!list.length) return [];
  const price = await llama(list.map(x => `${id}:${x.token.address_hash}`));
  return list.flatMap(({ token: t, value }) => {
    const p = price(`${id}:${t.address_hash}`)?.price, ratio = p / num(t.exchange_rate);
    if (!(ratio > 0.8 && ratio < 1.25)) return []; // 两家行情对不上的，多半没有真实成交，宁可不算也不虚高
    return [mk(t.symbol || '?', fromUnits(value, Number(t.decimals)), p, { chain: EVM[id].name, contract: t.address_hash, place: '钱包', verified: num(t.circulating_market_cap) >= 1e7, src: 'scan' })];
  });
}

async function evmBasic(address) {
  const extra = [], missed = [];
  const scans = Promise.all(Object.keys(SCAN).map(id => scanTokens(id, address).then(x => extra.push(...x), () => missed.push(EVM[id].name))));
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
  await scans;
  if (missed.length) warnings.push({ scan: missed, text: `${missed.join('、')} 上的小众代币这次没读到（主流币不受影响）` });
  return { warnings, items: found.map(({ pid, ...f }) => mk(f.symbol, f.amount, price(pid)?.price ?? null, { chain: f.chain, contract: f.contract, place: '钱包', src: 'basic' })).concat(extra) };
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
  // 两家的返回格式一样，前一家连不上就换后一家。
  const r = await getJson(`https://mempool.space/api/address/${address}`).catch(() => getJson(`https://blockstream.info/api/address/${address}`));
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

async function doge(address) {
  const n = num((await getJson(`https://api.blockcypher.com/v1/doge/main/addrs/${address}/balance`)).final_balance) / 1e8;
  const price = await llama(['coingecko:dogecoin']);
  return { warnings: [], items: n ? [mk('DOGE', n, price('coingecko:dogecoin')?.price ?? null, { chain: 'Dogecoin', place: '钱包' })] : [] };
}

// Sui：官方 GraphQL 接口，一次拿到全部代币和质押。
const SUI = '0x' + '2'.padStart(64, '0') + '::sui::SUI';
const SUI_KNOWN = { [SUI]: 'SUI', '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC': 'USDC' };
const SUI_QUERY = `query($a:SuiAddress!,$b:String,$s:String){address(address:$a){
  balances(first:50,after:$b){pageInfo{hasNextPage endCursor} nodes{coinType{repr} totalBalance}}
  objects(first:50,after:$s,filter:{type:"0x3::staking_pool::StakedSui"}){pageInfo{hasNextPage endCursor} nodes{contents{json}}}}}`;
async function sui(address) {
  const coins = new Map(); let staked = 0n, b = null, s = null, moreB = true, moreS = true;
  for (let page = 0; (moreB || moreS) && page < 10; page++) {
    const r = await postJson('https://graphql.mainnet.sui.io/graphql', { query: SUI_QUERY, variables: { a: address.slice(4), b, s } });
    if (r.errors || !r.data) throw new UserError('Sui 节点拒绝了请求');
    const x = r.data.address;
    if (!x) break;
    if (moreB) for (const n of x.balances.nodes) coins.set(n.coinType.repr, n.totalBalance);
    if (moreS) for (const n of x.objects.nodes) staked += BigInt(n.contents?.json?.principal || 0);
    moreB = moreB && x.balances.pageInfo.hasNextPage; moreS = moreS && x.objects.pageInfo.hasNextPage;
    b = x.balances.pageInfo.endCursor; s = x.objects.pageInfo.endCursor;
  }
  const price = await llama([SUI, ...coins.keys()].map(t => 'sui:' + t));
  const items = [], at = { chain: 'Sui' };
  for (const [type, raw] of coins) {
    const p = price('sui:' + type);
    if (raw !== '0' && p?.decimals !== undefined) items.push(mk(SUI_KNOWN[type] || p.symbol || '?', fromUnits(raw, p.decimals), p.price, { ...at, place: '钱包', verified: !!SUI_KNOWN[type], contract: type === SUI ? undefined : type }));
  }
  if (staked) items.push(mk('SUI', fromUnits(staked, 9), price('sui:' + SUI)?.price ?? null, { ...at, place: '质押' }));
  return { items, warnings: [] };
}

// TON：TonAPI 免费档大约每秒一次，所以依次请求。TON 币已改名 GRAM，按新名字显示。
let tonQueue = Promise.resolve();
function tonapi(path) {
  const p = tonQueue.then(() => getJson('https://tonapi.io/v2/' + path));
  tonQueue = p.catch(() => {}).then(() => sleep(1100));
  return p;
}
async function ton(address) {
  const [acc, jettons, staking, price] = await Promise.all([
    tonapi(`accounts/${address}`), tonapi(`accounts/${address}/jettons?currencies=usd`), tonapi(`staking/nominator/${address}/pools`), llama(['coingecko:the-open-network']),
  ]);
  const usd = price('coingecko:the-open-network')?.price ?? null, at = { chain: 'TON' }, items = [];
  if (num(acc.balance)) items.push(mk('GRAM', num(acc.balance) / 1e9, usd, { ...at, place: '钱包' }));
  const staked = (staking.pools || []).reduce((t, p) => t + num(p.amount) + num(p.pending_deposit) + num(p.pending_withdraw) + num(p.ready_withdraw), 0) / 1e9;
  if (staked) items.push(mk('GRAM', staked, usd, { ...at, place: '质押' }));
  for (const j of jettons.balances || []) {
    const p = num(j.price?.prices?.USD), n = fromUnits(j.balance, j.jetton.decimals);
    if (n && p) items.push(mk(j.jetton.symbol || '?', n, p, { ...at, place: '钱包', contract: j.jetton.address, verified: j.jetton.verification === 'whitelist' }));
  }
  return { items, warnings: [] };
}

const SIMPLE = { btc, tron, doge, sui, ton };
const directDex = (name, fn, address) => fn(address).catch(e => ({ items: [], positions: [], warnings: [{ chain: name, text: `${name} 没读到：${e.message}` }] }));

/**
 * 读取一个钱包。填了 DeBank / Zerion Key 就走完整模式（全部代币 + DeFi），依次尝试，都失败才退回基础模式。
 * reuse：当天读到过的完整结果可以直接复用，节省额度。skip：用户已单独配置、不要重复计算的平台。
 */
export async function readWallet(acc, { keys = {}, reuse, skip = [] } = {}) {
  if (SIMPLE[acc.kind]) return SIMPLE[acc.kind](acc.address);
  const basic = () => (acc.kind === 'evm' ? evmBasic(acc.address) : solanaBasic(acc.address));
  const main = async () => {
    const sources = indexersFor(acc.kind, keys), failed = [];
    if (!sources.length) {
      const r = await basic();
      return keys.zerion && !usable('zerion') ? { ...r, warnings: [...r.warnings, { text: 'Zerion 只能在本机打开时使用，网页版这里只读到钱包里的代币，没有 DeFi 仓位' }] } : r;
    }
    if (reuse) return { items: reuse.items, warnings: [], fullAt: reuse.at };
    for (const x of sources) {
      try { return { items: await x.read(acc.address, x.key, skip), warnings: failed.map(text => ({ text: `${text}，已自动换用 ${x.name}` })), fullAt: Date.now() }; }
      catch (e) { failed.push(e.message); }
    }
    const r = await basic();
    return { ...r, warnings: [...r.warnings, { degraded: true, text: `${failed.join('；')}，这次只读到主流币` }] };
  };
  if (acc.kind === 'solana') return main();
  const [m, ...dex] = await Promise.all([main(), directDex('Hyperliquid', hyperliquid, acc.address), directDex('Lighter', lighter, acc.address)]);
  return { ...m, items: [m, ...dex].flatMap(x => x.items), warnings: [m, ...dex].flatMap(x => x.warnings), positions: dex.flatMap(x => x.positions) };
}

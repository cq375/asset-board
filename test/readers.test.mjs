// 用模拟返回检查各家读取逻辑（字段来自官方文档）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readBinance, readOkx, readBybit, readBitget, readAster, readGate } from '../js/exchanges.js';
import { relay } from '../js/relay.js';
import { readWallet } from '../js/chains.js';
import { hyperliquid, lighter, HL_WAIT } from '../js/perpdex.js';
import { INDEXERS, isLocal } from '../js/indexers.js';
import { Prices, llama, usdCny } from '../js/prices.js';
import { fillGaps, pending, readOne, dueAt, emptyState, DAILY } from '../js/portfolio.js';

let routes = {}, seen = [], ws = () => [];
globalThis.fetch = async (url, opt = {}) => {
  seen.push({ url, opt });
  const body = opt.body ? JSON.parse(opt.body) : null;
  const key = Object.keys(routes).filter(k => url.includes(k)).sort((a, b) => b.length - a.length)[0];
  let v = key ? routes[key] : { __status: 404 }; if (typeof v === 'function') v = v(body, url);
  return new Response(JSON.stringify(v), { status: v?.__status || 200 });
};
globalThis.WebSocket = class {
  constructor(url) { this.url = url; this.readyState = 1; setTimeout(() => this.onopen?.(), 0); }
  send(m) { m = JSON.parse(m); seen.push({ ws: this.url, m }); for (const r of ws(m, this.url)) setTimeout(() => this.onmessage?.({ data: JSON.stringify(r) }), 0); }
  close() { this.readyState = 3; }
};
const TICK = {
  'api.binance.com/api/v3/ticker': [{ symbol: 'BTCUSDT', price: '50000' }, { symbol: 'ETHUSDT', price: '2000' }, { symbol: 'LDOUSDT', price: '1' }],
  'okx.com/api/v5/market/tickers': { data: [{ instId: 'BTC-USDT', last: '50000' }, { instId: 'OKB-USDT', last: '50' }] },
  'bybit.com/v5/market/tickers': { result: { list: [{ symbol: 'BTCUSDT', lastPrice: '50000' }] } },
  'bitget.com/api/v2/spot/market/tickers': { data: [{ symbol: 'BTCUSDT', lastPr: '50000' }] },
};
const total = r => Math.round((r.items || r).reduce((s, i) => s + (i.usd || 0), 0) * 100) / 100;
const reset = (r, w = () => []) => { routes = { ...TICK, ...r }; ws = w; seen = []; };
const acc = { key: 'KEY', secret: 'SECRET', pass: 'PASS' };
const noLeak = () => assert.ok(!JSON.stringify(seen).includes('SECRET'), 'Secret 不能出现在任何请求里');

test('币安：现货 + 活期理财 + 两种合约', async () => {
  reset({ 'papi.': { __status: 401, code: -2015 }, 'fapi.': { assets: [{ asset: 'USDT', walletBalance: '1000', unrealizedProfit: '-100' }], positions: [{ symbol: 'ETHUSDT', positionAmt: '-2', notional: '-4000', unrealizedProfit: '-100' }, { symbol: 'BTCUSDT', positionAmt: '0' }] },
    'dapi.': { assets: [{ asset: 'BTC', walletBalance: '0.01', unrealizedProfit: '0' }], positions: [{ symbol: 'BTCUSD_PERP', positionAmt: '5', notionalValue: '0.01', unrealizedProfit: '0.001' }] } },
    m => [{ id: m.id, status: 200, result: { balances: [{ asset: 'BTC', free: '0.1', locked: '0.1' }, { asset: 'LDUSDT', free: '500', locked: '0' }, { asset: 'LDO', free: '10', locked: '0' }] } }]);
  const r = await readBinance(acc, new Prices()); assert.equal(total(r), 10000 + 500 + 10 + 900 + 500); assert.equal(r.warnings.length, 0); noLeak();
  assert.deepEqual(r.positions.map(p => [p.symbol, p.side, p.notional, p.pnl]), [['ETHUSDT', '空', 4000, -100], ['BTCUSD_PERP', '多', 500, 50]]);
  assert.ok(seen.some(x => x.url?.includes('symbolStatus=TRADING')), '不能用已下架交易对的旧价格');
});
test('币安：统一账户时不再重复算普通合约', async () => {
  reset({ 'papi.': [{ asset: 'USDT', totalWalletBalance: '300', umUnrealizedPNL: '20', cmUnrealizedPNL: '0' }], 'um/positionRisk': [{ symbol: 'BTCUSDT', positionAmt: '0.1', notional: '5000', unRealizedProfit: '20' }], 'cm/positionRisk': [], 'fapi.': { assets: [{ asset: 'USDT', walletBalance: '300', unrealizedProfit: '20' }] } }, m => [{ id: m.id, status: 200, result: { balances: [] } }]);
  const r = await readBinance(acc, new Prices()); assert.equal(total(r), 320); assert.deepEqual(r.positions.map(p => [p.side, p.notional, p.pnl]), [['多', 5000, 20]]);
});
test('币安：密钥错误给出大白话', async () => {
  reset({}, m => [{ id: m.id, status: 401, error: { code: -2015, msg: 'x' } }]);
  await assert.rejects(readBinance(acc, new Prices()), /密钥无效/);
});

const okx = o => ({ 'account/config': { code: '0', data: [{ perm: 'read_only' }] }, 'account/balance': { code: '0', data: [{ details: [{ ccy: 'USDT', eq: '1000', eqUsd: '999' }] }] },
  'asset/balances': { code: '0', data: [{ ccy: 'OKB', bal: '2' }] }, 'savings/balance': { code: '0', data: [{ ccy: 'USDT', amt: '200' }] },
  'orders-active': { code: '0', data: [{ investData: [{ ccy: 'BTC', amt: '0.01' }] }] }, 'asset-valuation': { code: '0', data: [{ details: { earn: '700' } }] },
  'account/positions': { code: '0', data: [{ instId: 'BTC-USDT-SWAP', instType: 'SWAP', posSide: 'net', pos: '-3', notionalUsd: '1500', upl: '12', ccy: 'USDT' }, { instId: 'X', instType: 'SWAP', pos: '0' }] }, ...o });
test('欧易：各账户相加，理财总额对得上就不补差额', async () => {
  reset(okx()); const r = await readOkx(acc, new Prices()); assert.equal(total(r), 999 + 100 + 200 + 500); noLeak();
  assert.deepEqual(r.positions.map(p => [p.side, p.notional, p.pnl]), [['空', 1500, 12]]);
});
test('欧易：明细缺失时用官方总额补齐，且不会沿用旧明细再算一遍', async () => {
  reset(okx({ 'orders-active': { code: '50120', data: [] } })); const r = await readOkx(acc, new Prices());
  assert.equal(total(r), 999 + 100 + 700); assert.ok(r.warnings.every(w => !w.place));
});
test('欧易 / Bybit：带交易或提币权限的密钥直接拒绝', async () => {
  reset(okx({ 'account/config': { code: '0', data: [{ perm: 'read_only,withdraw,trade' }] } })); await assert.rejects(readOkx(acc, new Prices()), /提币/);
  reset({ 'query-api': { retCode: 0, result: { readOnly: 0 } } }); await assert.rejects(readBybit(acc, new Prices()), /交易/);
});
const bybit = o => ({ 'query-api': { retCode: 0, result: { readOnly: 1, deadlineDay: 5 } }, 'wallet-balance': { retCode: 0, result: { list: [{ coin: [{ coin: 'BTC', equity: '0.1', usdValue: '5000' }] }] } },
  'accountType=FUND': { retCode: 0, result: { balance: [{ coin: 'USDT', walletBalance: '50' }] } }, 'settleCoin=USDC': { retCode: 0, result: { list: [] } },
  'settleCoin=USDT': { retCode: 0, result: { list: [{ symbol: 'BTCUSDT', side: 'Sell', size: '0.02', positionValue: '1000', unrealisedPnl: '-8' }] } }, ...o });
test('Bybit：总览接口补上理财、机器人、跟单，不和统一账户重复；快到期会提醒', async () => {
  reset(bybit({ 'asset-overview': { retCode: 0, result: { list: [
    { accountType: 'UnifiedTradingAccount', totalEquity: '5000', valuationCurrency: 'USD', categories: [{ category: 'crypto', equity: '5000', coinDetail: [{ coin: 'BTC', equity: '0.1' }] }] },
    { accountType: 'FundingAccount', totalEquity: '50', valuationCurrency: 'USD', coinDetail: [{ coin: 'USDT', equity: '50' }] },
    { accountType: 'Earn', totalEquity: '25', valuationCurrency: 'USD', categories: [{ category: 'Easy Earn', equity: '25', coinDetail: [{ coin: 'USDT', equity: '25' }] }] },
    { accountType: 'TradingBot', totalEquity: '40', valuationCurrency: 'USD', categories: [{ category: 'Grid', equity: '40' }] },
    { accountType: 'CryptoLoans', totalEquity: '-100', valuationCurrency: 'USD', coinDetail: [{ coin: 'BTC', equity: '-0.004' }, { coin: 'USDT', equity: '100' }] }] } } }));
  const r = await readBybit(acc, new Prices()); assert.equal(total(r), 5050 + 25 + 40 - 100); assert.equal(r.warnings.length, 1); noLeak();
  assert.deepEqual(r.positions.map(p => [p.side, p.notional, p.pnl]), [['空', 1000, -8]]);
});
test('Bybit：总览接口不可用时逐个查理财，字段按官方文档', async () => {
  const list = l => ({ retCode: 0, result: { list: l } });
  reset(bybit({ 'asset-overview': { retCode: 10005 }, 'earn/advance': list([]), 'fixed-term': list([{ coin: 'USDT', amount: '201', status: 'Active' }]), 'category=FlexibleSaving': list([{ coin: 'USDT', amount: '25' }]),
    'category=OnChain': { retCode: 10005, retMsg: 'x' }, 'category=DualAssets': list([{ investCoin: 'USDT', baseCoin: 'BTC', amount: '20', status: 'Active' }]) }));
  const r = await readBybit(acc, new Prices()); assert.equal(total(r), 5050 + 201 + 25 + 20); assert.equal(r.warnings.length, 3);
});
test('Aster：合约 + 现货 + 持仓', async () => {
  reset({ 'fapi/v4/account': { assets: [{ asset: 'USDT', walletBalance: '100', unrealizedProfit: '5' }], positions: [{ symbol: 'BTCUSDT', positionAmt: '0.01', entryPrice: '49500', unrealizedProfit: '5' }] },
    'sapi.asterdex.com/api/v1/account': { balances: [{ asset: 'ASTER', free: '10', locked: '0' }] }, 'sapi.asterdex.com/api/v1/ticker': [{ symbol: 'ASTERUSDT', price: '2', time: Date.now() }, { symbol: 'USDCUSDT', price: '9', time: 1 }] });
  const r = await readAster(acc, new Prices()); assert.equal(total(r), 125); assert.equal(r.positions[0].notional, 495); noLeak();
});

const login = { event: 'login', code: '0' };
test('Bitget：普通账户', async () => {
  reset({}, m => m.op === 'login' ? [login] : m.args.map(a => ({ action: 'snapshot', arg: a, data: a.instType === 'SPOT' ? [{ coin: 'BTC', available: '0.1', frozen: '0.1', locked: '0' }] : a.instType === 'USDT-FUTURES' ? [{ marginCoin: 'USDT', equity: '300' }] : [] })));
  assert.equal(total(await readBitget(acc, new Prices())), 10300); noLeak();
});
test('Bitget：统一账户自动切换', async () => {
  reset({}, (m, url) => url.includes('/v2/') ? [{ event: 'error', code: 40085, msg: 'uta' }] : m.op === 'login' ? [login] : [{ arg: { topic: 'account' }, data: [{ coin: [{ coin: 'ETH', equity: '1', usdValue: '2000' }] }] }]);
  assert.equal(total(await readBitget(acc, new Prices())), 2000);
});

test('Zerion：借款算负数，Hyperliquid 不重复，翻页只跟官方域名', async () => {
  const pos = (type, value, app, sym = 'USDC') => ({ attributes: { position_type: type, value, price: 1, quantity: { float: value }, fungible_info: { symbol: sym, flags: { verified: true } }, application_metadata: app && { name: app } }, relationships: { chain: { data: { id: 'base' } } } });
  reset({ 'api.zerion.io': { data: [pos('wallet', 100), pos('deposit', 500, 'Aave'), pos('loan', 200, 'Aave'), pos('deposit', 999, 'Hyperliquid')], links: { next: 'https://evil.example/' } } });
  const r = await INDEXERS.zerion.read('0xabc', 'zk', []); assert.equal(total(r), 400); assert.equal(seen.length, 1); assert.equal(r[1].place, 'Aave · 存入');
});

const hl = (mode, extra = {}) => ({ 'api.hyperliquid.xyz': b => ({ userAbstraction: mode, spotClearinghouseState: { balances: [{ coin: 'USDC', token: 0, total: '1000' }, { coin: 'HYPE', token: 150, total: '2' }] },
  clearinghouseState: b.dex ? { marginSummary: { accountValue: '10' }, assetPositions: [] } : { marginSummary: { accountValue: '400' }, assetPositions: [{ position: { coin: 'ETH', szi: '-1', positionValue: '2000', unrealizedPnl: '-30' } }] },
  userVaultEquities: [{ equity: '70' }], delegatorSummary: { delegated: '5', undelegated: '0', totalPendingWithdrawal: '0' }, perpDexs: [null, { name: 'xyz' }],
  spotMetaAndAssetCtxs: [{ universe: [{ tokens: [150, 0], name: '@107' }] }, [{ coin: '@107', markPx: '20' }]], ...extra })[b.type] });
test('Hyperliquid：分开模式加合约权益；统一模式只加未实现盈亏', async () => {
  reset(hl('disabled')); assert.equal(total(await hyperliquid('0xABC')), 1000 + 40 + 100 + 70 + 410);
  reset(hl('unifiedAccount')); assert.equal(total(await hyperliquid('0xABC')), 1000 + 40 + 100 + 70 - 30);
});

const dtok = (symbol, amount, price, o) => ({ id: '0x' + symbol, chain: 'eth', symbol, optimized_symbol: symbol, amount, price, ...o });
const debank = { 'all_token_list': [dtok('USDC', 100, 1), dtok('NOPRICE', 5, 0)],
  'all_complex_protocol_list': [{ id: 'aave3', chain: 'arb', name: 'Aave V3', portfolio_item_list: [
    { name: 'Lending', stats: { net_usd_value: 300 }, asset_token_list: [dtok('WETH', 0.25, 2000), dtok('USDC', -200, 1)] },
    { name: 'Yield', stats: { net_usd_value: 50 }, asset_token_list: [dtok('ODD', 1, 9999)] }] },
    { id: 'arb_hyperliquid', name: 'Hyperliquid', portfolio_item_list: [{ name: 'Deposit', stats: { net_usd_value: 777 }, asset_token_list: [] }] }],
  'complex_app_list': [{ id: 'lighter', name: 'Lighter', portfolio_item_list: [{ name: 'Deposit', stats: { net_usd_value: 888 } }] }, { id: 'aster', name: 'Aster', portfolio_item_list: [{ name: 'Deposit', stats: { net_usd_value: 60 } }] }] };
test('DeBank：借贷算净值、拆不平就按官方净值、直读平台不重复、不要存款凭证', async () => {
  reset(debank); const r = await INDEXERS.debank.read('0xabc', 'dk', []);
  assert.equal(total(r), 100 + 300 + 50 + 60); assert.ok(seen.some(x => x.url.includes('is_all=false'))); assert.equal(r.find(i => i.symbol === 'WETH').place, 'Aave V3 · 借贷');
  assert.equal(r.find(i => i.symbol === 'NOPRICE').usd, null);
  assert.equal(total(await INDEXERS.debank.read('0xabc', 'dk', ['aster'])), 450);
});
const dexOff = { 'api.hyperliquid.xyz': b => ({ userAbstraction: 'disabled', spotClearinghouseState: { balances: [] }, clearinghouseState: { marginSummary: { accountValue: '0' }, assetPositions: [] }, userVaultEquities: [], delegatorSummary: {} })[b.type], 'zklighter': { __status: 400, code: 21100 } };
test('数据服务：DeBank 失败自动换 Zerion；当天复用，不花额度', async () => {
  const w = { kind: 'evm', address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' }, keys = { debank: 'd', zerion: 'z' };
  reset({ ...dexOff, 'debank.com': { __status: 403 }, 'api.zerion.io': { data: [], links: {} } });
  const r = await readWallet(w, { keys }); assert.match(r.warnings[0].text, /已自动换用 Zerion/); assert.ok(r.fullAt);
  reset(dexOff); const again = await readWallet(w, { keys, reuse: { at: 1, items: [{ symbol: 'A', usd: 3 }] } }); assert.equal(total(again), 3); assert.ok(!seen.some(x => /debank|zerion/.test(x.url)));
});

test('Lighter：合约 + 现货 + 金库份额 + 质押；别人的公共金库不算进来', async () => {
  const a = (o) => ({ account_type: 0, total_asset_value: '0', assets: [], shares: [], positions: [], ...o });
  const as = (symbol, balance, margin_balance) => ({ symbol, balance, margin_balance });
  reset({ 'by=l1_address': { code: 200, accounts: [a({ total_asset_value: '100', assets: [as('USDC', '10', '100'), as('ETH', '0.1', '0.2'), as('LIT', '4', '0')], positions: [{ symbol: 'BTC', sign: -1, position: '0.1', position_value: '5000', unrealized_pnl: '7' }, { symbol: 'ETH', sign: 1, position: '0.0000' }],
      shares: [{ public_pool_index: 91, shares_amount: 10 }, { public_pool_index: 92, shares_amount: 50 }] }), a({ account_type: 2, total_asset_value: '99999' })] },
    'by=index&value=91': { accounts: [a({ account_type: 3, total_asset_value: '900', assets: [as('USDC', '0', '900'), as('ETH', '0', '0.05')], pool_info: { total_shares: 100 } })] },
    'by=index&value=92': { accounts: [a({ account_type: 4, assets: [as('LIT', '1000', '0')], pool_info: { total_shares: 5000 } })] },
    'assetDetails': { asset_details: [{ symbol: 'ETH', index_price: '2000' }, { symbol: 'LIT', index_price: '2.5' }] } });
  const r = await lighter('0xabc'); assert.equal(total(r), 100 + 10 + 600 + 10 + 100 + 25);
  assert.deepEqual(r.positions, [{ src: 'Lighter', symbol: 'BTC', side: '空', notional: 5000, pnl: 7 }]);
  reset(dexOff); assert.deepEqual((await lighter('0xabc')).items, []);
});

test('Sui：代币 + 质押，假币标为未验证', async () => {
  const SUI = '0x' + '2'.padStart(64, '0') + '::sui::SUI', done = { hasNextPage: false };
  reset({ 'graphql.mainnet.sui.io': { data: { address: { balances: { pageInfo: done, nodes: [{ coinType: { repr: SUI }, totalBalance: '3000000000' }, { coinType: { repr: '0xbad::usdc::USDC' }, totalBalance: '5000000' }] }, objects: { pageInfo: done, nodes: [{ contents: { json: { principal: '2000000000' } } }] } } } },
    'coins.llama.fi': { coins: { ['sui:' + SUI]: { price: 0.5, decimals: 9, symbol: 'SUI', confidence: 0.99 }, 'sui:0xbad::usdc::USDC': { price: 1, decimals: 6, symbol: 'USDC', confidence: 0.9 } } } });
  const r = await readWallet({ kind: 'sui', address: 'sui:0x' + 'a'.repeat(64) }); assert.equal(total(r), 2.5 + 5);
  assert.equal(r.items.find(i => i.symbol === 'USDC').verified, false); assert.equal(JSON.parse(seen[0].opt.body).variables.a, '0x' + 'a'.repeat(64));
});

test('行情备用源：主源挂了，主流币和汇率换 CoinGecko；含合约地址的宁可报错', async () => {
  reset({ 'coins.llama.fi': { __status: 500 }, 'er-api': { __status: 500 }, 'ids=dogecoin': { dogecoin: { usd: 0.1 } }, 'vs_currencies=usd,cny': { bitcoin: { usd: 100, cny: 700 } } });
  assert.equal((await llama(['coingecko:dogecoin']))('coingecko:dogecoin').price, 0.1); assert.equal(await usdCny(), 7);
  await assert.rejects(llama(['coingecko:dogecoin', 'tron:X']));
});

test('Blockscout 补充代币：两家价格对得上才算，存款凭证和已有的币不重复，读不到时沿用旧的', async () => {
  const A = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', t = (address_hash, symbol, name, exchange_rate, cap = '50000000') => ({ value: '3000000', token: { address_hash, symbol, name, exchange_rate, circulating_market_cap: cap, decimals: '6' } });
  const rpc = b => b.map(c => ({ id: c.id, result: '0x' })).map((r, i) => (b[i].method === 'eth_getBalance' ? { ...r, result: '0x0' } : r));
  const api = { ...dexOff, 'publicnode.com': rpc, 'rpc.hyperliquid.xyz': rpc, 'blockscout.com': { items: [] }, 'coins.llama.fi': { coins: { 'ethereum:0xaaa': { price: 2, confidence: 0.99 }, 'ethereum:0xbbb': { price: 100, confidence: 0.99 }, 'ethereum:0xccc': { price: 1, confidence: 0.99 }, 'ethereum:0xeee': { price: 0.0298, confidence: 0.99 } } } };
  reset({ ...api, 'eth.blockscout.com': { items: [t('0xaaa', 'LDO', 'Lido DAO', '2.1'), t('0xbbb', 'SCAM', 'Scam', '1'), t('0xeee', 'THIN', 'Thin market', '0.0217'), t('0xccc', 'aEthUSDC', 'Aave Ethereum USDC', '1'), t('0xddd', 'NOPE', 'No price', null), t('0xdAC17F958D2ee523a2206206994597C13D831ec7', 'USDT', 'Tether', '1')] } });
  const r = await readWallet({ kind: 'evm', address: A }); assert.deepEqual(r.items.map(i => [i.symbol, i.usd, i.verified]), [['LDO', 6, true]]); assert.equal(r.warnings.length, 0);
  reset({ ...api, 'eth.blockscout.com': { __status: 403 } }); const bad = await readWallet({ kind: 'evm', address: A });
  assert.equal(bad.items.length, 0); const filled = fillGaps(bad, r); assert.equal(total(filled), 6); assert.match(filled.warnings[0].text, /Ethereum.*上次/);
  assert.equal(isLocal, true);
});

// ---------- 经自己的服务器转发 ----------
/** 模拟转发服务：拆开信封，按原网址找模拟返回，再包回去。 */
const viaServer = async (r, fn, noDirect) => {
  reset({}); relay.available = true; relay.key = 'pass'; relay.ip = '203.0.113.9';
  routes = { ...(noDirect ? {} : TICK), '/relay': b => { seen.push({ url: b.url, method: b.method, headers: b.headers }); const all = { ...TICK, 'currency_pair=BTC_USDT': [{ last: '50000' }], 'currency_pair=GT_USDT': [{ last: '10' }], ...r };
    const k = Object.keys(all).filter(x => b.url.includes(x)).sort((x, y) => y.length - x.length)[0], v = k ? all[k] : { __status: 404, label: 'NOT_FOUND' }; return { status: v.__status || 200, body: JSON.stringify(v) }; } };
  try { return await fn(); } finally { relay.available = false; relay.key = relay.ip = ''; }
};
const bn = o => ({ apiRestrictions: { enableReading: true, enableFutures: false }, 'api.binance.com/api/v3/account': { balances: [{ asset: 'BTC', free: '0.1', locked: '0' }, { asset: 'LDUSDT', free: '500', locked: '0' }] }, 'papi.': { __status: 401, code: -2015 },
  'fapi.': { assets: [{ asset: 'USDT', walletBalance: '1000', unrealizedProfit: '0' }] }, 'dapi.': { assets: [] }, 'get-funding-asset': [{ asset: 'USDT', free: '100', locked: '0', freeze: '20', withdrawing: '0' }],
  'locked/position': { rows: [{ asset: 'ETH', amount: '1' }], total: 1 }, 'margin/account': { userAssets: [{ asset: 'BTC', netAsset: '0.02' }, { asset: 'USDT', netAsset: '-300' }] }, 'margin/isolated': { __status: 400, code: -11001, msg: 'Isolated margin account does not exist' },
  'wallet/balance': [{ walletName: 'Spot', balance: '5000' }, { walletName: 'Funding', balance: '120' }, { walletName: 'Cross Margin', balance: '700' }, { walletName: 'USDⓈ-M Futures', balance: '1000' }, { walletName: 'Earn', balance: '2800' }, { walletName: 'Trading Bots', balance: '80' }], ...o });
test('服务器转发 · 币安：资金、定期、杠杆、机器人都算上，总额对得上官方', () => viaServer(bn(), async () => {
  const r = await readBinance(acc, new Prices()), at = p => Math.round(r.items.filter(i => i.place === p).reduce((s, i) => s + i.usd, 0));
  assert.deepEqual([at('现货'), at('活期理财'), at('资金账户'), at('定期理财'), at('全仓杠杆'), at('其他账户（折算）')], [5000, 500, 120, 2000, 700, 300 + 80]);
  assert.equal(total(r), 5000 + 120 + 700 + 1000 + 2800 + 80); assert.deepEqual(r.warnings, []); noLeak();
  assert.ok(seen.some(x => x.method === 'POST' && x.url.includes('get-funding-asset')));
}));
test('服务器转发 · 币安：带权限的密钥直接拒绝；IP 没加白名单会说出该填哪个', async () => {
  await viaServer(bn({ apiRestrictions: { enableWithdrawals: true } }), () => assert.rejects(readBinance(acc, new Prices()), /提币/));
  await viaServer(bn({ apiRestrictions: { __status: 401, code: -2015 } }), () => assert.rejects(readBinance(acc, new Prices()), /203\.0\.113\.9/));
});
test('服务器转发 · 币安：统一账户已含全仓杠杆，不再算一遍；某块没读到会沿用旧的', async () => {
  await viaServer(bn({ 'papi.': [{ asset: 'USDT', totalWalletBalance: '900', umUnrealizedPNL: '0', cmUnrealizedPNL: '0' }], positionRisk: [] }), async () => { const r = await readBinance(acc, new Prices()); assert.ok(!r.items.some(i => i.place === '全仓杠杆')); });
  const old = await viaServer(bn(), () => readBinance(acc, new Prices()));
  const bad = await viaServer(bn({ 'get-funding-asset': { __status: 500 } }), () => readBinance(acc, new Prices()));
  assert.equal(total(fillGaps(bad, old)), total(old));
});
const gt = o => ({ main_keys: [{ key: 'KEY', perms: [{ name: 'wallet', read_only: true }] }], 'unified/accounts': { __status: 400, label: 'USER_NOT_FOUND' }, 'spot/accounts': [{ currency: 'GT', available: '5', locked: '5' }], 'futures/usdt/accounts': { currency: 'USDT', total: '1000', unrealised_pnl: '-50' }, 'futures/btc/accounts': { __status: 400, label: 'USER_NOT_FOUND' },
  'uni/lends': [{ currency: 'USDT', amount: '200', current_amount: '200' }], total_balance: { total: { amount: '1290' }, details: { spot: { amount: '100' }, futures: { amount: '950' }, finance: { amount: '230' }, quant: { amount: '10' } } },
  'usdt/positions': [{ contract: 'BTC_USDT', size: -3, value: '1500', unrealised_pnl: '-50' }], 'btc/positions': { __status: 400, label: 'USER_NOT_FOUND' }, ...o });
test('服务器转发 · Gate：现货、合约、理财、量化相加；带写权限就拒绝', async () => {
  await viaServer(gt(), async () => { const r = await readGate(acc, new Prices()); assert.equal(total(r), 100 + 950 + 200 + 30 + 10); assert.deepEqual(r.warnings, []); assert.deepEqual(r.positions.map(p => [p.side, p.notional]), [['空', 1500]]); noLeak(); });
  await viaServer(gt({ main_keys: [{ key: 'KEY', perms: [{ name: 'spot', read_only: false }] }] }), () => assert.rejects(readGate(acc, new Prices()), /交易或提币/));
  await assert.rejects(readGate(acc, new Prices()), /自己服务器/);
});
test('服务器转发 · Gate：统一账户不和现货、余币宝重复；总额差太多会提醒', () => viaServer(gt({ 'unified/accounts': { mode: 'multi_currency', unified_account_total_equity: '5600', balances: { BTC: { equity: '0.1', iso_balance: '0' }, USDT: { equity: '600', iso_balance: '0', funding: '200' } } } }), async () => {
  const r = await readGate(acc, new Prices()); assert.equal(total(r), 5600 + 10); assert.match(r.warnings[0].text, /官方|总额/);
}));
const ok = data => ({ code: '00000', data });
const bg = o => ({ 'v3/account/info': ok({ permType: 'read_only' }), 'spot/account/assets': ok([{ coin: 'BTC', available: '0.1', frozen: '0', locked: '0' }]), 'mix/account/accounts': ok([]), 'accounts?productType=USDT': ok([{ marginCoin: 'USDT', accountEquity: '300' }]),
  'all-position': ok([]), 'all-position?productType=USDT': ok([{ symbol: 'ETHUSDT', holdSide: 'short', total: '2', markPrice: '2000', unrealizedPL: '5', marginCoin: 'USDT' }]), 'earn/account/assets': ok([{ coin: 'USDT', amount: '50' }]),
  'all-account-balance': ok([{ accountType: 'spot', usdtBalance: '5000' }, { accountType: 'futures', usdtBalance: '300' }, { accountType: 'earn', usdtBalance: '50' }, { accountType: 'funding', usdtBalance: '40' }, { accountType: 'bots', usdtBalance: '60' }]), ...o });
test('服务器转发 · Bitget：理财、资金账户、机器人、合约持仓都有；统一账户换新接口', async () => {
  await viaServer(bg(), async () => { const r = await readBitget(acc, new Prices()); assert.equal(total(r), 5450); assert.deepEqual(r.warnings, []); assert.deepEqual(r.positions.map(p => [p.side, p.notional, p.pnl]), [['空', 4000, 5]]); noLeak(); });
  await viaServer(bg({ 'spot/account/assets': { __status: 400, code: '40085' }, 'v3/account/assets': ok({ assets: [{ coin: 'BTC', equity: '0.1', usdValue: '5000' }] }), 'funding-assets': ok([{ coin: 'USDT', balance: '40' }]), 'current-position': ok({ list: [] }) }), async () => assert.equal(total(await readBitget(acc, new Prices())), 5000 + 40 + 50 + 60));
  await viaServer(bg({ 'v3/account/info': { __status: 400, code: '40018' } }), () => assert.rejects(readBitget(acc, new Prices()), /203\.0\.113\.9/));
  await viaServer(bg({ 'v3/account/info': ok({ permType: 'read_and_write' }) }), () => assert.rejects(readBitget(acc, new Prices()), /交易/));
});

test('服务器转发：整份行情先由浏览器直接拿，拿不到才走服务器；密钥请求只走服务器', async () => {
  await viaServer({}, async () => { assert.equal(await new Prices().of('BTC', 'okx'), 50000); assert.ok(!seen.some(x => x.method)); });
  const real = globalThis.fetch; globalThis.fetch = (u, o) => (u.startsWith('/') ? real(u, o) : Promise.reject(new Error('断网')));
  try { await viaServer(bn(), async () => { const r = await readBinance(acc, new Prices()); assert.equal(total(r), 9700); }, true); } finally { globalThis.fetch = real; }
});

test('Zerion：Solana 不要 DeFi 仓位；存款凭证只算一次；400 时说清原因', async () => {
  const at = (type, value, addr, extra = {}) => ({ attributes: { position_type: type, value, quantity: { float: 1 }, flags: { displayable: true }, fungible_info: { symbol: 'T', implementations: [{ chain_id: 'base', address: addr }] }, ...extra }, relationships: { chain: { data: { id: 'base' } } } });
  const receipt = { fungible_info: { implementations: [{ chain_id: 'base', address: '0xAAA' }] } };
  reset({ 'api.zerion.io': { data: [at('wallet', 13, '0xaaa'), at('deposit', 13, '0xbbb', { receipt }), at('wallet', 5, '0xccc'), at('wallet', 9, '0xddd', { flags: { displayable: false } })], links: {} } });
  assert.equal(total(await INDEXERS.zerion.read('0xabc', 'k', [])), 18);
  assert.match(decodeURIComponent(seen.find(x => x.url.includes('zerion')).url), /filter\[positions\]=no_filter/);
  reset({ 'api.zerion.io': { data: [], links: {} } }); await INDEXERS.zerion.read('vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg', 'k', []);
  assert.match(decodeURIComponent(seen.find(x => x.url.includes('zerion')).url), /filter\[positions\]=only_simple/);
  reset({ 'api.zerion.io': { __status: 400, errors: [{ detail: 'bad chain' }] } });
  await assert.rejects(INDEXERS.zerion.read('0xabc', 'k', []), /400：bad chain/);
});

test('Hyperliquid：太频繁时等一等再试，还不行才报错，并且一次只发一个请求', async () => {
  HL_WAIT.splice(0, 2, 1, 1); let n = 0; const ok = hl('disabled')['api.hyperliquid.xyz'];
  reset({ 'api.hyperliquid.xyz': b => (n++ < 2 ? { __status: 429 } : ok(b)) }); assert.equal(total(await hyperliquid('0xABC')), 1620);
  reset({ 'api.hyperliquid.xyz': { __status: 429 } }); await assert.rejects(hyperliquid('0xABC'), /太频繁/); assert.equal(seen.length, 3);
});

test('更新节奏：一天一次；没读到的 8 小时内再试 4 次，之后等第二天', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-29T01:00:00Z') });
  const H = 3600e3, s = emptyState(), ids = () => pending(s).map(a => a.id); s.fx = { rate: 7, at: Date.now() };
  s.wallets = [{ id: 'a', kind: 'btc', address: 'bc1a' }, { id: 'b', kind: 'btc', address: 'bc1b' }];
  const read = id => readOne(s, { id, type: 'chain', src: s.wallets.find(w => w.id === id) }, {});
  assert.deepEqual(ids(), ['a', 'b']);
  s.results.a = { items: [], warnings: [], at: Date.now(), tries: 0, retryAt: null }; assert.deepEqual(ids(), ['b']); assert.deepEqual(pending(s, new Set(['a'])).map(a => a.id), ['a', 'b']);
  reset({}); const start = Date.now(), waits = [];
  for (let i = 0; i < 5; i++) { await read('b'); assert.ok(s.results.b.error); waits.push((dueAt(s.results.b) - Date.now()) / H); assert.deepEqual(ids(), []); if (i < 4) t.mock.timers.setTime(dueAt(s.results.b)); assert.equal(ids().includes('b'), i < 4); }
  assert.deepEqual(waits, [0.5, 1, 2, 4, 20]); assert.ok(Date.now() - start <= 8 * H);
  t.mock.timers.setTime(start + DAILY); assert.deepEqual(ids(), ['a']);
  // 旧版本留下的、没读全的结果：马上补读
  s.results.a = { items: [], warnings: [{ chain: 'Hyperliquid', text: 'x' }], at: Date.now() }; assert.deepEqual(ids(), ['a']);
});

test('没读到的隔一阵再试时，当天已读到的 Zerion 结果直接复用', async () => {
  const s = emptyState(); s.settings.zerion = 'z'; const src = { id: 'w', kind: 'evm', address: '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045' }; s.wallets = [src]; const acc = { id: 'w', type: 'chain', src };
  reset({ ...dexOff, 'api.hyperliquid.xyz': { __status: 429 }, 'api.zerion.io': { data: [], links: {} } }); await readOne(s, acc, {});
  assert.ok(s.results.w.retryAt); assert.equal(s.results.w.tries, 1);
  reset({ ...dexOff, 'api.zerion.io': { data: [], links: {} } }); await readOne(s, acc, {});
  assert.equal(s.results.w.retryAt, null); assert.equal(s.results.w.warnings.length, 0); assert.ok(!seen.some(x => x.url.includes('zerion')));
});

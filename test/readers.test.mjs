// 用模拟返回检查各家读取逻辑（字段来自官方文档）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readBinance, readOkx, readBybit, readBitget } from '../js/exchanges.js';
import { zerion, hyperliquid } from '../js/chains.js';
import { Prices } from '../js/prices.js';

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
const total = r => Math.round(r.items.reduce((s, i) => s + (i.usd || 0), 0) * 100) / 100;
const reset = (r, w = () => []) => { routes = { ...TICK, ...r }; ws = w; seen = []; };
const acc = { key: 'KEY', secret: 'SECRET', pass: 'PASS' };
const noLeak = () => assert.ok(!JSON.stringify(seen).includes('SECRET'), 'Secret 不能出现在任何请求里');

test('币安：现货 + 活期理财 + 两种合约', async () => {
  reset({ 'papi.': { __status: 401, code: -2015 }, 'fapi.': { assets: [{ asset: 'USDT', walletBalance: '1000', unrealizedProfit: '-100' }] }, 'dapi.': { assets: [{ asset: 'BTC', walletBalance: '0.01', unrealizedProfit: '0' }] } },
    m => [{ id: m.id, status: 200, result: { balances: [{ asset: 'BTC', free: '0.1', locked: '0.1' }, { asset: 'LDUSDT', free: '500', locked: '0' }, { asset: 'LDO', free: '10', locked: '0' }] } }]);
  const r = await readBinance(acc, new Prices()); assert.equal(total(r), 10000 + 500 + 10 + 900 + 500); assert.equal(r.warnings.length, 0); noLeak();
});
test('币安：统一账户时不再重复算普通合约', async () => {
  reset({ 'papi.': [{ asset: 'USDT', totalWalletBalance: '300', umUnrealizedPNL: '20', cmUnrealizedPNL: '0' }], 'fapi.': { assets: [{ asset: 'USDT', walletBalance: '300', unrealizedProfit: '20' }] } }, m => [{ id: m.id, status: 200, result: { balances: [] } }]);
  assert.equal(total(await readBinance(acc, new Prices())), 320);
});
test('币安：密钥错误给出大白话', async () => {
  reset({}, m => [{ id: m.id, status: 401, error: { code: -2015, msg: 'x' } }]);
  await assert.rejects(readBinance(acc, new Prices()), /密钥无效/);
});

const okx = o => ({ 'account/config': { code: '0', data: [{ perm: 'read_only' }] }, 'account/balance': { code: '0', data: [{ details: [{ ccy: 'USDT', eq: '1000', eqUsd: '999' }] }] },
  'asset/balances': { code: '0', data: [{ ccy: 'OKB', bal: '2' }] }, 'savings/balance': { code: '0', data: [{ ccy: 'USDT', amt: '200' }] },
  'orders-active': { code: '0', data: [{ investData: [{ ccy: 'BTC', amt: '0.01' }] }] }, 'asset-valuation': { code: '0', data: [{ details: { earn: '700' } }] }, ...o });
test('欧易：各账户相加，理财总额对得上就不补差额', async () => {
  reset(okx()); assert.equal(total(await readOkx(acc, new Prices())), 999 + 100 + 200 + 500); noLeak();
});
test('欧易：明细缺失时用官方总额补齐，且不会沿用旧明细再算一遍', async () => {
  reset(okx({ 'orders-active': { code: '50120', data: [] } })); const r = await readOkx(acc, new Prices());
  assert.equal(total(r), 999 + 100 + 700); assert.ok(r.warnings.every(w => !w.place));
});
test('欧易 / Bybit：带交易或提币权限的密钥直接拒绝', async () => {
  reset(okx({ 'account/config': { code: '0', data: [{ perm: 'read_only,withdraw,trade' }] } })); await assert.rejects(readOkx(acc, new Prices()), /提币/);
  reset({ 'query-api': { retCode: 0, result: { readOnly: 0 } } }); await assert.rejects(readBybit(acc, new Prices()), /交易/);
});
test('Bybit：统一 + 资金 + 理财，快到期会提醒', async () => {
  reset({ 'query-api': { retCode: 0, result: { readOnly: 1, deadlineDay: 5 } }, 'wallet-balance': { retCode: 0, result: { list: [{ coin: [{ coin: 'BTC', equity: '0.1', usdValue: '5000' }] }] } },
    'accountType=FUND': { retCode: 0, result: { balance: [{ coin: 'USDT', walletBalance: '50' }] } }, 'category=FlexibleSaving': { retCode: 0, result: { list: [{ coin: 'USDT', amount: '25' }] } }, 'category=OnChain': { retCode: 10005, retMsg: 'x' } });
  const r = await readBybit(acc, new Prices()); assert.equal(total(r), 5075); assert.equal(r.warnings.length, 2); noLeak();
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
  const r = await zerion('0xabc', 'zk'); assert.equal(total(r), 400); assert.equal(seen.length, 1); assert.equal(r.items[1].place, 'Aave · 存入');
});

const hl = (mode, extra = {}) => ({ 'api.hyperliquid.xyz': b => ({ userAbstraction: mode, spotClearinghouseState: { balances: [{ coin: 'USDC', token: 0, total: '1000' }, { coin: 'HYPE', token: 150, total: '2' }] },
  clearinghouseState: b.dex ? { marginSummary: { accountValue: '10' }, assetPositions: [] } : { marginSummary: { accountValue: '400' }, assetPositions: [{ position: { unrealizedPnl: '-30' } }] },
  userVaultEquities: [{ equity: '70' }], delegatorSummary: { delegated: '5', undelegated: '0', totalPendingWithdrawal: '0' }, perpDexs: [null, { name: 'xyz' }],
  spotMetaAndAssetCtxs: [{ universe: [{ tokens: [150, 0], name: '@107' }] }, [{ coin: '@107', markPx: '20' }]], ...extra })[b.type] });
test('Hyperliquid：分开模式加合约权益；统一模式只加未实现盈亏', async () => {
  reset(hl('disabled')); assert.equal(total(await hyperliquid('0xABC')), 1000 + 40 + 100 + 70 + 410);
  reset(hl('unifiedAccount')); assert.equal(total(await hyperliquid('0xABC')), 1000 + 40 + 100 + 70 - 30);
});

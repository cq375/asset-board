// 交易所读取。只调用“查询余额”类接口，代码里没有任何下单、划转、提币功能。
// 每个读取函数返回 { items, warnings, positions }。positions 是合约持仓，只用来展示，不计入总额。
import { request, num, UserError } from './util.js';
import { hmacHex, hmacB64, canonical } from './sign.js';
import { position } from './perpdex.js';

export const EXCHANGES = {
  binance: {
    name: '币安 Binance', pass: false, read: readBinance,
    guide: '币安 → API 管理 → 创建 API → 选“系统生成”。权限只勾“允许读取”，其他一个都不要勾。IP 限制选“不限制”。',
    gap: '币安不允许网页读取：资金账户、定期理财、杠杆账户。这几处有钱的话，请在“手动资产”里补上。',
  },
  okx: {
    name: '欧易 OKX', pass: true, read: readOkx,
    guide: '欧易 → 个人中心 → API → 创建 API Key。权限只选“读取”，自己设一个 Passphrase（API 密码）并记下来。',
  },
  bybit: {
    name: 'Bybit', pass: false, read: readBybit,
    guide: 'Bybit → API → 创建新密钥 → 系统生成 → 选“只读”，把资产、钱包、理财、合约持仓相关的读取项都勾上。不绑定 IP 的密钥有有效期，到期要重建。',
  },
  bitget: {
    name: 'Bitget', pass: true, read: readBitget,
    guide: 'Bitget → API 管理 → 创建 API → 权限选“只读”，自己设一个 Passphrase（API 口令）并记下来。',
    gap: 'Bitget 网页只能读到现货和合约；理财、跟单、机器人里的钱请在“手动资产”里补上。也看不到合约持仓明细。',
  },
  aster: {
    name: 'Aster', pass: false, read: readAster,
    guide: 'Aster → API 管理 → 创建 API → 权限只选“读取”。钱包私钥、助记词都不需要。',
    gap: '添加后，Zerion 和 DeBank 里读到的 Aster 仓位会自动跳过，避免算两遍。',
  },
};
/** 权限网页查不到、只能让用户自己确认的交易所。 */
export const SELF_CHECK = new Set(['binance', 'bitget', 'aster']);

// ---------- 对时：电脑时间不准会导致签名被拒，所以以交易所时间为准 ----------
const TIME = {
  binance: ['https://api.binance.com/api/v3/time', j => j.serverTime],
  okx: ['https://www.okx.com/api/v5/public/time', j => j.data[0].ts],
  bybit: ['https://api.bybit.com/v5/market/time', j => j.time],
  bitget: ['https://api.bitget.com/api/v2/public/time', j => j.data.serverTime],
  aster: ['https://fapi.asterdex.com/fapi/v1/time', j => j.serverTime],
};
const offsets = {};
async function now(ex) {
  if (offsets[ex] === undefined) {
    const t0 = Date.now(), r = await request(TIME[ex][0]).catch(() => null), t1 = Date.now();
    let server = 0; try { server = num(TIME[ex][1](r.json)); } catch { /* 对时失败就用本机时间 */ }
    if (!server) return Date.now();
    offsets[ex] = Math.round(server - (t0 + t1) / 2);
  }
  return Date.now() + offsets[ex];
}

const item = (symbol, amount, place, price, extra) => ({ symbol: String(symbol).toUpperCase(), amount, place, price, usd: price === null ? null : amount * price, ...extra });

/** 子账户读取失败时不影响主账户：记一条提醒，place 标明缺哪块，汇总时会沿用那块的上次数据。 */
async function optional(warnings, place, fn) {
  try { return await fn(); } catch (e) { warnings.push({ place, text: `${place}没读到：${e.message}` }); return []; }
}

/** 打开一次性长连接；onMsg 返回非 undefined 时结束。 */
export function socket(url, { open, message, idle, timeout = 15000 }) {
  return new Promise((resolve, reject) => {
    let ws, done = false;
    const host = new URL(url).host;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); try { ws?.close(); } catch { /* 已关闭 */ } fn(v); };
    const timer = setTimeout(() => {
      const v = idle?.();
      v === undefined ? finish(reject, new UserError(`${host} 响应超时`)) : finish(resolve, v);
    }, timeout);
    try { ws = new WebSocket(url); } catch { return finish(reject, new UserError(`连不上 ${host}`)); }
    const guard = fn => async (...a) => { try { const v = await fn(...a); if (v !== undefined) finish(resolve, v); } catch (e) { finish(reject, e); } };
    const send = m => ws.readyState === 1 && ws.send(JSON.stringify(m));
    ws.onopen = guard(() => open(send));
    ws.onmessage = guard(e => { let m; try { m = JSON.parse(e.data); } catch { return undefined; } return message(m, send); });
    ws.onerror = () => finish(reject, new UserError(`连不上 ${host}，请检查网络或代理`));
    ws.onclose = () => finish(reject, new UserError(`${host} 中断了连接`));
  });
}

// ==================== 币安 ====================
function binanceError(code, msg) {
  if (code === -2015 || code === -2014) return new UserError('密钥无效、没有读取权限，或者绑定了 IP 白名单');
  if (code === -1022) return new UserError('Secret 不对（签名没通过）');
  if (code === -1021) return new UserError('时间对不上，请校准电脑时间后重试');
  return new UserError(`币安报错 ${code ?? ''} ${msg ?? ''}`.trim());
}

/** 活期理财在现货里显示成 LDBTC、LDUSDT，还原成原来的币。LDO 这类真币不受影响。 */
export function unwrapEarn(asset, book) {
  return asset.startsWith('LD') && asset.length > 3 && !book.has(asset) ? [asset.slice(2), '活期理财'] : [asset, '现货'];
}

const usdtPerps = (src, list) => (list || []).filter(p => num(p.positionAmt)).map(p =>
  position(src, p.symbol, num(p.positionAmt), num(p.notional) || num(p.positionAmt) * num(p.entryPrice), p.unrealizedProfit ?? p.unRealizedProfit));
/** 币本位合约的价值和盈亏以币计价，要乘上币价。 */
const coinPerps = (src, list, prices) => Promise.all((list || []).filter(p => num(p.positionAmt)).map(async p => {
  const px = await prices.of(p.symbol.split('USD')[0]) ?? 0;
  return position(src, p.symbol, num(p.positionAmt), num(p.notionalValue) * px, num(p.unrealizedProfit ?? p.unRealizedProfit) * px);
}));

export async function readBinance(acc, prices) {
  const warnings = [], positions = [];
  const spot = await socket('wss://ws-api.binance.com:443/ws-api/v3', {
    open: async send => {
      const params = { apiKey: acc.key, omitZeroBalances: true, recvWindow: 10000, timestamp: await now('binance') };
      send({ id: 'spot', method: 'account.status', params: { ...params, signature: await hmacHex(acc.secret, canonical(params)) } });
    },
    message: m => {
      if (m.id !== 'spot') return undefined;
      if (m.status !== 200) throw binanceError(m.error?.code, m.error?.msg);
      return m.result.balances;
    },
  });
  const signed = async url => {
    const qs = canonical({ recvWindow: 10000, timestamp: await now('binance') });
    const r = await request(`${url}?${qs}&signature=${await hmacHex(acc.secret, qs)}`, { headers: { 'X-MBX-APIKEY': acc.key } });
    if (!r.ok) throw binanceError(r.json?.code, r.json?.msg);
    return r.json;
  };

  const book = await prices.book('binance');
  const items = await Promise.all(spot.map(async b => {
    const [sym, place] = unwrapEarn(b.asset, book);
    return item(sym, num(b.free) + num(b.locked), place, await prices.of(sym));
  }));

  // 统一账户（组合保证金）已经包含合约余额，读到就不再读普通合约，避免算两遍。
  const pm = await signed('https://papi.binance.com/papi/v1/balance').catch(e => {
    if (/^连不上|超时/.test(e.message)) warnings.push({ place: '统一账户', text: `统一账户没读到：${e.message}` });
    return null; // 其余报错说明没开通统一账户，属于正常情况
  });
  if (Array.isArray(pm)) {
    for (const b of pm) {
      const n = num(b.totalWalletBalance) + num(b.umUnrealizedPNL) + num(b.cmUnrealizedPNL);
      if (n) items.push(item(b.asset, n, '统一账户', await prices.of(b.asset)));
    }
    const risk = kind => optional(warnings, '合约持仓', () => signed(`https://papi.binance.com/papi/v1/${kind}/positionRisk`));
    const [um, cm] = await Promise.all([risk('um'), risk('cm')]);
    positions.push(...usdtPerps('合约持仓', um), ...await coinPerps('合约持仓', cm, prices));
  } else {
    const futures = async (label, url) => {
      const [r] = await optional(warnings, label, async () => [await signed(url)]);
      for (const a of r?.assets || []) {
        const n = num(a.walletBalance) + num(a.unrealizedProfit);
        if (n) items.push(item(a.asset, n, label, await prices.of(a.asset)));
      }
      positions.push(...(label === 'U本位合约' ? usdtPerps(label, r?.positions) : await coinPerps(label, r?.positions, prices)));
    };
    await Promise.all([futures('U本位合约', 'https://fapi.binance.com/fapi/v3/account'), futures('币本位合约', 'https://dapi.binance.com/dapi/v1/account')]);
  }
  return { items, warnings, positions };
}

// ==================== Aster（接口和币安同一套写法） ====================
export async function readAster(acc, prices) {
  const signed = async url => {
    const qs = canonical({ recvWindow: 10000, timestamp: await now('aster') });
    const r = await request(`${url}?${qs}&signature=${await hmacHex(acc.secret, qs)}`, { headers: { 'X-MBX-APIKEY': acc.key } });
    if (!r.ok) throw r.json?.code ? binanceError(r.json.code, r.json.msg) : new UserError(`Aster 返回异常（${r.status}）`);
    return r.json;
  };
  const warnings = [], items = [];
  const [fut, spot] = await Promise.all([
    signed('https://fapi.asterdex.com/fapi/v4/account'),
    optional(warnings, '现货', async () => (await signed('https://sapi.asterdex.com/api/v1/account')).balances || []),
  ]);
  for (const a of fut.assets || []) {
    const n = num(a.walletBalance) + num(a.unrealizedProfit);
    if (n) items.push(item(a.asset, n, '合约账户', await prices.of(a.asset, 'aster')));
  }
  for (const b of spot) { const n = num(b.free) + num(b.locked); if (n) items.push(item(b.asset, n, '现货', await prices.of(b.asset, 'aster'))); }
  return { items, warnings, positions: usdtPerps('合约账户', fut.positions) };
}

// ==================== 欧易 ====================
const OKX_ERR = {
  50111: 'API Key 不对', 50113: 'Secret 不对（签名没通过）', 50105: 'Passphrase（API 密码）不对', 50110: '这个密钥绑定了 IP 白名单',
  50102: '时间对不上，请校准电脑时间后重试', 50119: 'API Key 不存在，或者不是欧易国际站的密钥', 50120: '这个密钥没有读取权限', 50011: '请求太频繁，请过一会儿再刷新',
};
export async function readOkx(acc, prices) {
  const warnings = [];
  const get = async path => {
    const ts = new Date(await now('okx')).toISOString();
    const r = await request('https://www.okx.com' + path, { headers: {
      'OK-ACCESS-KEY': acc.key, 'OK-ACCESS-PASSPHRASE': acc.pass, 'OK-ACCESS-TIMESTAMP': ts, 'OK-ACCESS-SIGN': await hmacB64(acc.secret, ts + 'GET' + path),
    } });
    if (r.json?.code !== '0') throw new UserError(OKX_ERR[r.json?.code] || `欧易报错 ${r.json?.code ?? r.status} ${r.json?.msg ?? ''}`.trim());
    return r.json.data;
  };
  const [cfg] = await get('/api/v5/account/config');
  const extra = String(cfg?.perm || '').split(',').filter(p => p && p !== 'read_only');
  if (extra.length) throw new NotReadOnly(extra.includes('withdraw') ? '提币' : '交易');

  const [trading, funding, savings, staking, valuation, perps] = await Promise.all([
    get('/api/v5/account/balance'),
    get('/api/v5/asset/balances'),
    optional(warnings, '活期理财', () => get('/api/v5/finance/savings/balance')),
    optional(warnings, '链上赚币', () => get('/api/v5/finance/staking-defi/orders-active')),
    optional(warnings, '其他理财（折算）', () => get('/api/v5/asset/asset-valuation?ccy=USDT')),
    optional(warnings, '合约持仓', () => get('/api/v5/account/positions')),
  ]);
  // 官方总值读到了的话，理财明细的缺口会由下面的“核对”补齐，不能再沿用旧明细，否则会算两遍。
  if (valuation.length) for (const w of warnings) if (w.place !== '合约持仓') delete w.place;
  const items = [];
  for (const d of trading[0]?.details || []) {
    const n = num(d.eq), usd = num(d.eqUsd);
    if (n) items.push(item(d.ccy, n, '交易账户', usd ? usd / n : await prices.of(d.ccy, 'okx')));
  }
  for (const b of funding) if (num(b.bal)) items.push(item(b.ccy, num(b.bal), '资金账户', await prices.of(b.ccy, 'okx')));
  const earn = [];
  for (const s of savings) if (num(s.amt)) earn.push(item(s.ccy, num(s.amt), '活期理财', await prices.of(s.ccy, 'okx')));
  for (const o of staking) for (const x of o.investData || []) if (num(x.amt)) earn.push(item(x.ccy, num(x.amt), '链上赚币', await prices.of(x.ccy, 'okx')));
  // 用官方给的理财总值核对：明细里缺的部分（定期、双币等）补成一行。
  const gap = num(valuation[0]?.details?.earn) - earn.reduce((s, x) => s + (x.usd || 0), 0);
  if (gap > 5 && gap > 0.02 * num(valuation[0].details.earn)) earn.push(item('USDT', gap, '其他理财（折算）', 1));
  const positions = await Promise.all(perps.filter(p => num(p.pos) && p.instType !== 'MARGIN').map(async p => {
    const size = p.posSide === 'short' ? -Math.abs(num(p.pos)) : num(p.pos);
    return position('合约持仓', p.instId, size, p.notionalUsd, num(p.upl) * (await prices.of(p.ccy || 'USDT', 'okx') ?? 1));
  }));
  return { items: items.concat(earn), warnings, positions };
}

// ==================== Bybit ====================
const BYBIT_ERR = { 10003: 'API Key 不对', 10004: 'Secret 不对（签名没通过）', 10005: '密钥没有这项读取权限', 10010: '这个密钥绑定了 IP 白名单', 10002: '时间对不上，请校准电脑时间后重试', 33004: '密钥已过期，请重新创建', 10006: '请求太频繁，请过一会儿再刷新' };
export async function readBybit(acc, prices) {
  const warnings = [];
  const get = async (path, qs = '') => {
    const ts = String(await now('bybit')), win = '10000';
    const r = await request('https://api.bybit.com' + path + (qs && '?' + qs), { headers: {
      'X-BAPI-API-KEY': acc.key, 'X-BAPI-TIMESTAMP': ts, 'X-BAPI-RECV-WINDOW': win, 'X-BAPI-SIGN': await hmacHex(acc.secret, ts + acc.key + win + qs),
    } });
    if (!r.json) throw new UserError(r.status === 401 ? 'API Key 或 Secret 不对' : `Bybit 返回异常（${r.status}）`);
    if (r.json.retCode !== 0) throw new UserError(BYBIT_ERR[r.json.retCode] || `Bybit 报错 ${r.json.retCode} ${r.json.retMsg}`);
    return r.json.result;
  };
  const info = await get('/v5/user/query-api');
  if (info.readOnly !== 1) throw new NotReadOnly('交易');
  if (num(info.deadlineDay) > 0 && num(info.deadlineDay) <= 14) warnings.push({ text: `密钥还有 ${info.deadlineDay} 天到期，记得重建` });

  const [wallet, fund, overview, ...perps] = await Promise.all([
    get('/v5/account/wallet-balance', 'accountType=UNIFIED'),
    optional(warnings, '资金账户', async () => (await get('/v5/asset/transfer/query-account-coins-balance', 'accountType=FUND')).balance || []),
    get('/v5/asset/asset-overview').then(r => r.list || [], () => null),
    ...['USDT', 'USDC'].map(c => optional(warnings, '合约持仓', async () => (await get('/v5/position/list', `category=linear&settleCoin=${c}&limit=200`)).list || [])),
  ]);
  const items = [];
  for (const c of wallet.list?.[0]?.coin || []) {
    const n = num(c.equity), usd = num(c.usdValue);
    if (n) items.push(item(c.coin, n, '统一账户', usd ? usd / n : await prices.of(c.coin, 'bybit')));
  }
  for (const b of fund) if (num(b.walletBalance)) items.push(item(b.coin, num(b.walletBalance), '资金账户', await prices.of(b.coin, 'bybit')));
  items.push(...(overview ? await bybitOverview(overview, prices) : await bybitEarn(get, warnings, prices)));
  const positions = perps.flat().filter(p => num(p.size)).map(p => position('合约持仓', p.symbol, p.side === 'Sell' ? -num(p.size) : num(p.size), p.positionValue, p.unrealisedPnl));
  return { items, warnings, positions };
}

const BYBIT_PLACE = { Earn: '理财', TradingBot: '交易机器人', CopyTrading: '跟单', CryptoLoans: '借贷', CryptoLoans_legacy: '借贷（旧）', PayLater: '先买后付', Launchpool: 'Launchpool', TradFi: 'TradFi', MarginStakedSOL: '杠杆质押 SOL', Alpha: 'Alpha' };
/** 总览接口一次给出理财、机器人、跟单等所有账户。统一账户和资金账户已经实时读过，跳过。 */
async function bybitOverview(list, prices) {
  const items = [];
  for (const a of list) {
    if (a.accountType === 'UnifiedTradingAccount' || a.accountType === 'FundingAccount') continue;
    const place = BYBIT_PLACE[a.accountType] || a.accountType, usd = a.valuationCurrency === 'USD';
    for (const part of a.categories?.length ? a.categories : [a]) {
      const coins = (part.coinDetail || []).filter(c => num(c.equity)), total = num(part.equity ?? part.totalEquity);
      // 有的产品只给美元估值，不给币的数量
      if (usd && total && (!coins.length || coins.some(c => c.extMap?.equityUnit === 'USD'))) items.push(item('USD', total, place, 1));
      else for (const c of coins) items.push(item(c.coin, num(c.equity), place, await prices.of(c.coin, 'bybit')));
    }
  }
  return items;
}
/** 总览接口用不了时（部分地区的账户），逐个查理财产品。字段以 Bybit 官方文档为准。 */
async function bybitEarn(get, warnings, prices) {
  warnings.push({ text: '总览接口不可用：机器人、跟单里的钱没有计入' });
  const calls = [['活期理财', '/v5/earn/position', 'category=FlexibleSaving'], ['链上赚币', '/v5/earn/position', 'category=OnChain'], ['定期理财', '/v5/earn/fixed-term/position', ''],
    ...Object.entries({ 双币投资: 'DualAssets', 智能杠杆: 'SmartLeverage', 折价买入: 'DiscountBuy', 双赢: 'DoubleWin' }).map(([name, c]) => [name, '/v5/earn/advance/position', 'category=' + c])];
  const items = [];
  await Promise.all(calls.map(async ([place, path, qs]) => {
    for (const p of await optional(warnings, place, async () => (await get(path, qs)).list || [])) {
      const coin = p.investCoin || p.coin;
      if (num(p.amount) && p.status !== 'Settled') items.push(item(coin, num(p.amount), place, await prices.of(coin, 'bybit')));
    }
  }));
  return items;
}

// ==================== Bitget（普通接口不许网页访问，走官方长连接） ====================
const BITGET_ERR = { 30005: '登录失败，请检查三项密钥', 30011: 'API Key 不对', 30012: 'Passphrase（API 口令）不对', 30013: '时间对不上，请校准电脑时间后重试', 30015: 'Secret 不对（签名没通过）', 30016: 'Secret 不对（签名没通过）' };
const bitgetFail = m => new UserError(BITGET_ERR[m.code] || `Bitget 报错 ${m.code} ${m.msg ?? ''}`.trim());
const FUTURES = ['USDT-FUTURES', 'USDC-FUTURES', 'COIN-FUTURES'];

async function bitgetLogin(acc) {
  const ts = String(Math.floor(await now('bitget') / 1000));
  return { op: 'login', args: [{ apiKey: acc.key, passphrase: acc.pass, timestamp: ts, sign: await hmacB64(acc.secret, ts + 'GET/user/verify') }] };
}
const loggedIn = m => m.event === 'login' && String(m.code ?? 0) === '0';

function bitgetClassic(acc) {
  const got = {}, wanted = ['SPOT', ...FUTURES];
  let last = null;
  const result = () => got.SPOT ? { got, missing: wanted.filter(t => !got[t]) } : undefined;
  return socket('wss://ws.bitget.com/v2/ws/private', {
    timeout: 8000,
    idle: () => { if (!got.SPOT && last) throw last; return result(); },
    open: async send => { send(await bitgetLogin(acc)); },
    message: (m, send) => {
      if (loggedIn(m)) { send({ op: 'subscribe', args: wanted.map(instType => ({ instType, channel: 'account', coin: 'default' })) }); return undefined; }
      if (m.event === 'error') { if (m.arg?.instType) { last = bitgetFail(m); return undefined; } throw bitgetFail(m); }
      if (Array.isArray(m.data) && m.arg?.channel === 'account') got[m.arg.instType] ??= m.data;
      return wanted.every(t => got[t]) ? result() : undefined;
    },
  });
}
function bitgetUnified(acc) {
  return socket('wss://ws.bitget.com/v3/ws/private', {
    timeout: 8000,
    open: async send => { send(await bitgetLogin(acc)); },
    message: (m, send) => {
      if (loggedIn(m)) { send({ op: 'subscribe', args: [{ instType: 'UTA', topic: 'account' }] }); return undefined; }
      if (m.event === 'error') throw bitgetFail(m);
      return Array.isArray(m.data) && m.arg?.topic === 'account' ? m.data : undefined;
    },
  });
}
export async function readBitget(acc, prices) {
  const items = [], warnings = [];
  let classic;
  try { classic = await bitgetClassic(acc); } catch (first) {
    let uta; try { uta = await bitgetUnified(acc); } catch { throw first; }
    for (const c of uta[0]?.coin || []) {
      const n = num(c.equity), usd = num(c.usdValue);
      if (n) items.push(item(c.coin, n, '统一账户', usd ? usd / n : await prices.of(c.coin, 'bitget')));
    }
    return { items, warnings };
  }
  for (const c of classic.got.SPOT) {
    const n = num(c.available) + num(c.frozen) + num(c.locked);
    if (n) items.push(item(c.coin, n, '现货', await prices.of(c.coin, 'bitget')));
  }
  for (const t of FUTURES) for (const c of classic.got[t] || []) {
    const n = num(c.equity ?? c.accountEquity);
    if (n) items.push(item(c.marginCoin, n, '合约', await prices.of(c.marginCoin, 'bitget')));
  }
  if (classic.missing.length) warnings.push({ text: '部分合约账户没有返回数据（没开通的话可以忽略）' });
  return { items, warnings };
}

/** 密钥权限过大：直接拒绝保存。 */
export class NotReadOnly extends UserError {
  constructor(what) { super(`这个密钥带有“${what}”权限，不安全。请删掉它，重新建一个只读的`); this.name = 'NotReadOnly'; }
}

// 交易所读取。只调用“查询余额”类接口，代码里没有任何下单、划转、提币功能。
// 每个读取函数返回 { items, warnings, positions }。positions 是合约持仓，只用来展示，不计入总额。
import { request, num, UserError } from './util.js';
import { hmacHex, hmacHex512, sha512Hex, hmacB64, canonical } from './sign.js';
import { relay, relayReady } from './relay.js';
import { position } from './perpdex.js';

export const EXCHANGES = {
  binance: {
    name: '币安 Binance', pass: false, read: readBinance,
    guide: '币安 → API 管理 → 创建 API → 选“系统生成”。权限只勾“允许读取”，其他一个都不要勾。', noIp: 'IP 限制选“不限制”。',
    gap: '币安不允许网页读取：资金账户、定期理财、杠杆账户。这几处有钱的话，请在“手动资产”里补上。',
  },
  okx: {
    name: '欧易 OKX', pass: true, read: readOkx,
    guide: '欧易 → 个人中心 → API → 创建 API Key。权限只选“读取”，自己设一个 Passphrase（API 密码）并记下来。',
  },
  bybit: {
    name: 'Bybit', pass: false, read: readBybit,
    guide: 'Bybit → API → 创建新密钥 → 系统生成 → 选“只读”，把资产、钱包、理财、合约持仓相关的读取项都勾上。', noIp: '不绑定 IP 的密钥有有效期，到期要重建。',
  },
  bitget: {
    name: 'Bitget', pass: true, read: readBitget,
    guide: 'Bitget → API 管理 → 创建 API → 权限选“只读”，自己设一个 Passphrase（API 口令）并记下来。',
    gap: 'Bitget 网页只能读到现货和合约；理财、跟单、机器人里的钱请在“手动资产”里补上。也看不到合约持仓明细。',
  },
  gate: {
    name: 'Gate', pass: false, read: readGate, relayOnly: true,
    guide: 'Gate → API 管理 → 创建 API Key。现货、合约、钱包、统一账户、理财、账户这几项都勾上，每一项都选“只读”，提现不要勾。',
  },
  aster: {
    name: 'Aster', pass: false, read: readAster,
    guide: 'Aster → API 管理 → 创建 API → 权限只选“读取”。钱包私钥、助记词都不需要。',
    gap: '添加后，Zerion 和 DeBank 里读到的 Aster 仓位会自动跳过，避免算两遍。', always: true,
  },
};
/** 权限查不到或查不全、要让用户自己确认的交易所。币安经服务器转发时可以自动检查。 */
export const selfCheck = ex => ['bitget', 'gate', 'aster'].includes(ex) || (ex === 'binance' && !relay.on);
const ipBlocked = () => relay.on ? `这个密钥的 IP 白名单里没有服务器的 IP${relay.ip ? ' ' + relay.ip : ''}` : '这个密钥绑定了 IP 白名单，这里用不了';

// ---------- 对时：电脑时间不准会导致签名被拒，所以以交易所时间为准 ----------
const TIME = {
  binance: ['https://api.binance.com/api/v3/time', j => j.serverTime],
  okx: ['https://www.okx.com/api/v5/public/time', j => j.data[0].ts],
  bybit: ['https://api.bybit.com/v5/market/time', j => j.time],
  bitget: ['https://api.bitget.com/api/v2/public/time', j => j.data.serverTime],
  gate: ['https://api.gateio.ws/api/v4/spot/time', j => j.server_time],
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

const say = (table, code) => (typeof table[code] === 'function' ? table[code]() : table[code]);
const item = (symbol, amount, place, price, extra) => ({ symbol: String(symbol).toUpperCase(), amount, place, price, usd: price === null ? null : amount * price, ...extra });

/** 子账户读取失败时不影响主账户：记一条提醒，place 标明缺哪块，汇总时会沿用那块的上次数据。 */
async function optional(warnings, place, fn) {
  try { return await fn(); } catch (e) { warnings.push({ place, text: `${place}没读到：${e.message}` }); return []; }
}

const OTHER = '其他账户（折算）';
const sumUsd = list => list.reduce((s, i) => s + (i.usd || 0), 0);
/** 和交易所自己给的总额对一遍，差太多就提醒。有哪块没读到时不比，免得误报。 */
function crossCheck(name, items, official, warnings) {
  const mine = sumUsd(items);
  if (warnings.some(w => w.place) || !(official > 0) || Math.abs(mine - official) <= Math.max(50, official * 0.05)) return;
  warnings.push({ text: `这里读到约 $${Math.round(mine)}，${name}自己给的总额约 $${Math.round(official)}，差得有点多，请和 App 核对` });
}
/** 官方总值比明细多出来的部分（定期、双币等没有明细接口的产品），补成一行。 */
const pushGap = (items, official, known) => { const gap = official - known; if (gap > 5 && gap > 0.02 * official) items.push(item('USDT', gap, OTHER, 1)); };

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
  if (code === -2008 || code === -2014) return new UserError('API Key 不对');
  if (code === -2015) return new UserError(relay.on ? `密钥无效、没有读取权限，或者${ipBlocked().replace('这个密钥的', '')}` : '密钥无效、没有读取权限，或者绑定了 IP 白名单');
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
  await relayReady;
  const warnings = [], positions = [];
  const signed = async (url, params = {}, method = 'GET') => {
    const qs = canonical({ ...params, recvWindow: 10000, timestamp: await now('binance') });
    const r = await request(`${url}?${qs}&signature=${await hmacHex(acc.secret, qs)}`, { method, headers: { 'X-MBX-APIKEY': acc.key } });
    if (!r.ok) throw binanceError(r.json?.code, r.json?.msg);
    return r.json;
  };
  if (relay.on) await binanceReadOnly(signed);
  const spot = relay.on ? (await signed('https://api.binance.com/api/v3/account', { omitZeroBalances: true })).balances : await socket('wss://ws-api.binance.com:443/ws-api/v3', {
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

  const book = await prices.book('binance');
  const items = await Promise.all(spot.map(async b => {
    const [sym, place] = unwrapEarn(b.asset, book);
    return item(sym, num(b.free) + num(b.locked), place, await prices.of(sym));
  }));

  // 统一账户（组合保证金）已经包含合约余额，读到就不再读普通合约，避免算两遍。
  const pm = await signed('https://papi.binance.com/papi/v1/balance').catch(e => {
    if (/连不上|超时|频繁|返回异常/.test(e.message)) warnings.push({ place: '统一账户', text: `统一账户没读到：${e.message}` });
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
  if (relay.on) await binanceMore(signed, items, warnings, prices, Array.isArray(pm));
  return { items, warnings, positions };
}

const BINANCE_RIGHTS = { enableWithdrawals: '提币', permitsUniversalTransfer: '划转', enableInternalTransfer: '划转', enableSpotAndMarginTrading: '现货交易', enableMargin: '杠杆', enableFutures: '合约交易', enablePortfolioMarginTrading: '统一账户交易', enableVanillaOptions: '期权交易', enableFixApiTrade: '交易' };
async function binanceReadOnly(signed) {
  const p = await signed('https://api.binance.com/sapi/v1/account/apiRestrictions');
  const bad = Object.keys(BINANCE_RIGHTS).find(k => p[k] === true);
  if (bad) throw new NotReadOnly(BINANCE_RIGHTS[bad]);
}
/** 这几块币安不许网页直接读，只有经自己的服务器转发才读得到。 */
async function binanceMore(signed, items, warnings, prices, unified) {
  const sapi = (path, params, method) => signed('https://api.binance.com/sapi/v1/' + path, params, method);
  const add = async (symbol, n, place) => { if (n) items.push(item(symbol, n, place, await prices.of(symbol))); };
  const noMargin = e => { if (/does not exist/i.test(e.message)) return {}; throw e; }; // 没开通过杠杆账户
  const locked = async () => {
    const rows = [];
    for (let current = 1; current <= 10; current++) {
      const r = await sapi('simple-earn/locked/position', { size: 100, current });
      rows.push(...r.rows || []);
      if (!r.rows?.length || rows.length >= num(r.total)) break;
    }
    return rows;
  };
  const [funding, fixed, cross, isolated, wallets] = await Promise.all([
    optional(warnings, '资金账户', () => sapi('asset/get-funding-asset', {}, 'POST')),
    optional(warnings, '定期理财', locked),
    // 统一账户的余额已经包含全仓杠杆
    unified ? [] : optional(warnings, '全仓杠杆', async () => (await sapi('margin/account').catch(noMargin)).userAssets || []),
    optional(warnings, '逐仓杠杆', async () => (await sapi('margin/isolated/account').catch(noMargin)).assets || []),
    optional(warnings, OTHER, () => sapi('asset/wallet/balance', { quoteAsset: 'USDT' })),
  ]);
  await Promise.all([
    ...funding.map(b => add(b.asset, num(b.free) + num(b.locked) + num(b.freeze) + num(b.withdrawing), '资金账户')),
    ...fixed.map(r => add(r.asset, num(r.amount), '定期理财')),
    ...cross.map(a => add(a.asset, num(a.netAsset), '全仓杠杆')),
    ...isolated.flatMap(p => [p.baseAsset, p.quoteAsset]).filter(Boolean).map(a => add(a.asset, num(a.netAsset), '逐仓杠杆')),
  ]);
  if (!wallets.length) return;
  const official = re => wallets.filter(w => re.test(w.walletName)).reduce((s, w) => s + num(w.balance), 0);
  // 官方理财总值读到了，定期明细的缺口会在这里补齐，不能再沿用旧明细，否则会算两遍。
  for (const w of warnings) if (w.place === '定期理财') delete w.place;
  pushGap(items, official(/^earn/i), sumUsd(items.filter(i => i.place === '活期理财' || i.place === '定期理财')));
  const others = official(/bot|copy|option/i);
  if (others) items.push(item('USDT', others, OTHER, 1));
  if (!unified) crossCheck('币安', items, official(/./), warnings);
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
  50111: 'API Key 不对', 50113: 'Secret 不对（签名没通过）', 50105: 'Passphrase（API 密码）不对', 50110: ipBlocked,
  50102: '时间对不上，请校准电脑时间后重试', 50119: 'API Key 不存在，或者不是欧易国际站的密钥', 50120: '这个密钥没有读取权限', 50011: '请求太频繁，请过一会儿再刷新',
};
export async function readOkx(acc, prices) {
  const warnings = [];
  const get = async path => {
    const ts = new Date(await now('okx')).toISOString();
    const r = await request('https://www.okx.com' + path, { headers: {
      'OK-ACCESS-KEY': acc.key, 'OK-ACCESS-PASSPHRASE': acc.pass, 'OK-ACCESS-TIMESTAMP': ts, 'OK-ACCESS-SIGN': await hmacB64(acc.secret, ts + 'GET' + path),
    } });
    if (r.json?.code !== '0') throw new UserError(say(OKX_ERR, r.json?.code) || `欧易报错 ${r.json?.code ?? r.status} ${r.json?.msg ?? ''}`.trim());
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
const BYBIT_ERR = { 10003: 'API Key 不对', 10004: 'Secret 不对（签名没通过）', 10005: '密钥没有这项读取权限', 10010: ipBlocked, 10002: '时间对不上，请校准电脑时间后重试', 33004: '密钥已过期，请重新创建', 10006: '请求太频繁，请过一会儿再刷新' };
export async function readBybit(acc, prices) {
  const warnings = [];
  const get = async (path, qs = '') => {
    const ts = String(await now('bybit')), win = '10000';
    const r = await request('https://api.bybit.com' + path + (qs && '?' + qs), { headers: {
      'X-BAPI-API-KEY': acc.key, 'X-BAPI-TIMESTAMP': ts, 'X-BAPI-RECV-WINDOW': win, 'X-BAPI-SIGN': await hmacHex(acc.secret, ts + acc.key + win + qs),
    } });
    if (!r.json) throw new UserError(r.status === 401 ? 'API Key 或 Secret 不对' : `Bybit 返回异常（${r.status}）`);
    if (r.json.retCode !== 0) throw new UserError(say(BYBIT_ERR, r.json.retCode) || `Bybit 报错 ${r.json.retCode} ${r.json.retMsg}`);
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
  await relayReady;
  if (relay.on) return bitgetRest(acc, prices);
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

// 经服务器转发时用普通接口，能多读到资金账户、理财、机器人和合约持仓。
const BITGET_REST = { 40006: 'API Key 不对', 40037: 'API Key 不对', 40009: 'Secret 不对（签名没通过）', 40011: 'Passphrase（API 口令）不对', 40012: 'API Key 或 Passphrase 不对', 40018: ipBlocked, 40014: '这个密钥没有读取权限', 40005: '时间对不上，请稍后重试', 40008: '时间对不上，请稍后重试' };
async function bitgetRest(acc, prices) {
  const items = [], warnings = [], positions = [];
  const get = async (path, qs = '') => {
    const ts = String(await now('bitget')), target = path + (qs && '?' + qs);
    const r = await request('https://api.bitget.com' + target, { headers: { 'ACCESS-KEY': acc.key, 'ACCESS-PASSPHRASE': acc.pass, 'ACCESS-TIMESTAMP': ts, 'ACCESS-SIGN': await hmacB64(acc.secret, ts + 'GET' + target) } });
    const code = r.json?.code;
    if (code !== '00000') throw Object.assign(new UserError(say(BITGET_REST, code) || `Bitget 报错 ${code ?? r.status} ${r.json?.msg ?? ''}`.trim()), { auth: code in BITGET_REST && code !== '40014' });
    return r.json.data;
  };
  const add = async (symbol, n, place, usd) => { if (n) items.push(item(symbol, n, place, usd ? usd / n : await prices.of(symbol, 'bitget'))); };
  const info = await get('/api/v3/account/info').catch(e => { if (e.auth) throw e; return null; });
  if (/write/.test(info?.permType || '')) throw new NotReadOnly('交易');

  let spot, uta = null;
  try { spot = await get('/api/v2/spot/account/assets', 'assetType=hold_only'); } catch (e) {
    if (e.auth) throw e;
    try { uta = await get('/api/v3/account/assets'); } catch { throw e; } // 不是统一账户，就报最初的错
  }
  const list = r => (Array.isArray(r) ? r : r?.list || []);
  const hold = async p => {
    const coin = p.marginCoin || 'USDT', inCoin = !/^USD/.test(coin), side = p.holdSide || p.posSide;
    positions.push(position('合约持仓', p.symbol, side === 'short' ? -num(p.total) : num(p.total), num(p.total) * num(p.markPrice), num(p.unrealizedPL ?? p.unrealisedPnl) * (inCoin ? await prices.of(coin, 'bitget') ?? 0 : 1)));
  };
  const jobs = FUTURES.map(t => optional(warnings, '合约持仓', async () => list(await (uta ? get('/api/v3/position/current-position', 'category=' + t) : get('/api/v2/mix/position/all-position', 'productType=' + t)))));
  const [earn, overview, funding, held, ...futures] = await Promise.all([
    optional(warnings, '理财', () => get('/api/v2/earn/account/assets')),
    optional(warnings, OTHER, () => get('/api/v2/account/all-account-balance')),
    uta ? optional(warnings, '资金账户', () => get('/api/v3/account/funding-assets')) : [],
    Promise.all(jobs),
    ...(uta ? [] : FUTURES.map(t => optional(warnings, '合约', () => get('/api/v2/mix/account/accounts', 'productType=' + t)))),
  ]);
  await Promise.all([
    ...(uta?.assets || []).map(c => add(c.coin, num(c.equity), '统一账户', num(c.usdValue))),
    ...(spot || []).map(c => add(c.coin, num(c.available) + num(c.frozen) + num(c.locked), '现货')),
    ...futures.flat().map(c => add(c.marginCoin, num(c.accountEquity), '合约')),
    ...list(funding).map(c => add(c.coin, num(c.balance) || num(c.available) + num(c.frozen), '资金账户')),
    ...list(earn).map(c => add(c.coin, num(c.amount), '理财')),
    ...held.flat().filter(p => num(p.total)).map(hold),
  ]);
  const official = re => list(overview).filter(a => re.test(a.accountType)).reduce((s, a) => s + num(a.usdtBalance), 0);
  if (list(overview).length) {
    for (const w of warnings) if (w.place === '理财') delete w.place; // 缺口会按官方理财总值补齐
    pushGap(items, official(/^earn/), sumUsd(items.filter(i => i.place === '理财')));
    const others = official(uta ? /^bots?$/ : /^(bots?|margin|funding)$/);
    if (others) items.push(item('USDT', others, OTHER, 1));
    if (!uta) crossCheck('Bitget', items, official(/./), warnings);
  }
  return { items, warnings, positions };
}

// ==================== Gate（不允许网页直接访问，只能经自己的服务器转发） ====================
const GATE_ERR = { INVALID_KEY: 'API Key 不对', INVALID_SIGNATURE: 'Secret 不对（签名没通过）', IP_FORBIDDEN: ipBlocked, REQUEST_EXPIRED: '时间对不上，请稍后重试', FORBIDDEN: '密钥没有这项读取权限', READ_ONLY: '密钥没有这项读取权限', TOO_MANY_REQUESTS: '请求太频繁，请过一会儿再刷新' };
const GATE_AUTH = new Set(['INVALID_KEY', 'INVALID_SIGNATURE', 'IP_FORBIDDEN', 'REQUEST_EXPIRED']);
export async function readGate(acc, prices) {
  await relayReady;
  if (!relay.on) throw new UserError('Gate 不允许网页直接读取，要用部署在自己服务器上的看板打开');
  const items = [], warnings = [], positions = [], empty = await sha512Hex('');
  const get = async (path, qs = '') => {
    const full = '/api/v4' + path, ts = String(Math.floor(await now('gate') / 1000));
    const r = await request(`https://api.gateio.ws${full}${qs && '?' + qs}`, { headers: { KEY: acc.key, Timestamp: ts, SIGN: await hmacHex512(acc.secret, ['GET', full, qs, empty, ts].join('\n')) } });
    if (r.ok) return r.json;
    const label = r.json?.label;
    throw Object.assign(new UserError(say(GATE_ERR, label) || `Gate 报错 ${label ?? r.status} ${r.json?.message ?? ''}`.trim()), { label });
  };
  const add = async (symbol, n, place) => { if (n) items.push(item(symbol, n, place, await prices.of(symbol, 'gate'))); };

  const keys = await get('/account/main_keys').catch(e => { if (GATE_AUTH.has(e.label)) throw e; return []; });
  const mine = [].concat(keys || []).find(k => k.key === acc.key);
  if (mine?.perms?.some(p => p.read_only === false)) throw new NotReadOnly('交易或提币');

  const uni = await get('/unified/accounts').catch(e => {
    if (GATE_AUTH.has(e.label)) throw e;
    if (e.label === 'FORBIDDEN') warnings.push({ text: '密钥没勾“统一账户”的读取权限。如果你开了统一账户，请补上，否则会少算' });
    return null; // 其余报错说明没开通统一账户，属于正常情况
  });
  const unified = !!uni && uni.mode !== 'classic' && Object.values(uni.balances || {}).some(b => num(b.equity) || num(b.iso_balance));
  const [spot, usdtM, btcM, lends, total, held, heldBtc] = await Promise.all([
    unified ? [] : optional(warnings, '现货', () => get('/spot/accounts')),
    unified ? [] : optional(warnings, '合约', async () => [await get('/futures/usdt/accounts').catch(gateNoFutures)]),
    unified ? [] : optional(warnings, '合约', async () => [await get('/futures/btc/accounts').catch(gateNoFutures)]),
    optional(warnings, '余币宝', () => get('/earn/uni/lends', 'limit=100')),
    optional(warnings, OTHER, async () => [await get('/wallet/total_balance', 'currency=USDT')]),
    ...['usdt', 'btc'].map(c => optional(warnings, '合约持仓', async () => [].concat(await get(`/futures/${c}/positions`, 'holding=true').catch(gateNoFutures) || []))),
  ]);
  if (unified) {
    const coins = await Promise.all(Object.entries(uni.balances).map(async ([c, b]) => ({ c, cross: num(b.equity), iso: num(b.iso_balance), px: await prices.of(c, 'gate') })));
    const official = num(uni.unified_account_total_equity), off = f => Math.abs(coins.reduce((s, x) => s + f(x) * (x.px || 0), 0) - official);
    const withIso = x => x.cross + x.iso, useIso = !official || off(withIso) < off(x => x.cross); // 逐仓余额是否已含在权益里，以官方总值为准
    await Promise.all(coins.map(x => add(x.c, useIso ? withIso(x) : x.cross, '统一账户')));
  }
  const inUnified = c => (unified ? num(uni.balances[c]?.funding) : 0); // 余币宝当保证金时，已经算在统一账户权益里
  await Promise.all([
    ...spot.map(b => add(b.currency, num(b.available) + num(b.locked), '现货')),
    ...[...usdtM, ...btcM].filter(Boolean).map(a => add(a.currency, num(a.total) + num(a.unrealised_pnl), '合约')),
    ...lends.map(l => add(l.currency, Math.max(0, (num(l.current_amount) || num(l.amount)) - inUnified(l.currency)), '余币宝')),
  ]);
  const btc = await prices.of('BTC', 'gate') ?? 0;
  for (const [list, px] of [[held, 1], [heldBtc, btc]]) for (const p of list) if (num(p.size)) positions.push(position('合约持仓', p.contract, num(p.size), num(p.value) * px, num(p.unrealised_pnl) * px));

  const d = total[0]?.details;
  if (d) {
    const lent = lends.reduce((s, l) => s + (l.current_amount || l.amount ? 1 : 0), 0) ? sumUsd(items.filter(i => i.place === '余币宝')) : 0;
    for (const w of warnings) if (w.place === '余币宝') delete w.place; // 缺口会按官方理财总值补齐
    if (!unified) pushGap(items, num(d.finance?.amount), lent);
    const skip = new Set(['spot', 'futures', 'finance', ...(unified ? ['cross_margin', 'delivery', 'options'] : [])]);
    const others = Object.entries(d).filter(([k]) => !skip.has(k)).reduce((s, [, v]) => s + num(v.amount), 0);
    if (others) items.push(item('USDT', others, OTHER, 1));
    crossCheck('Gate ', items, num(total[0].total?.amount), warnings);
  }
  return { items, warnings, positions };
}
/** 没开通过合约账户时 Gate 会报 USER_NOT_FOUND，属于正常情况。 */
const gateNoFutures = e => { if (e.label === 'USER_NOT_FOUND') return null; throw e; };

/** 密钥权限过大：直接拒绝保存。 */
export class NotReadOnly extends UserError {
  constructor(what) { super(`这个密钥带有“${what}”权限，不安全。请删掉它，重新建一个只读的`); this.name = 'NotReadOnly'; }
}

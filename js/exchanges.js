// 交易所读取。只调用“查询余额”类接口，代码里没有任何下单、划转、提币功能。
// 每个读取函数返回 { items, warnings }。
import { request, num, UserError } from './util.js';
import { hmacHex, hmacB64, canonical } from './sign.js';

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
    guide: 'Bybit → API → 创建新密钥 → 系统生成 → 选“只读”，把资产、钱包、理财相关的读取项都勾上。不绑定 IP 的密钥有有效期，到期要重建。',
  },
  bitget: {
    name: 'Bitget', pass: true, read: readBitget,
    guide: 'Bitget → API 管理 → 创建 API → 权限选“只读”，自己设一个 Passphrase（API 口令）并记下来。',
    gap: 'Bitget 网页只能读到现货和合约；理财、跟单、机器人里的钱请在“手动资产”里补上。',
  },
};

// ---------- 对时：电脑时间不准会导致签名被拒，所以以交易所时间为准 ----------
const TIME = {
  binance: ['https://api.binance.com/api/v3/time', j => j.serverTime],
  okx: ['https://www.okx.com/api/v5/public/time', j => j.data[0].ts],
  bybit: ['https://api.bybit.com/v5/market/time', j => j.time],
  bitget: ['https://api.bitget.com/api/v2/public/time', j => j.data.serverTime],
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

export async function readBinance(acc, prices) {
  const warnings = [];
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
  } else {
    const futures = async (label, url) => {
      for (const a of await optional(warnings, label, async () => (await signed(url)).assets)) {
        const n = num(a.walletBalance) + num(a.unrealizedProfit);
        if (n) items.push(item(a.asset, n, label, await prices.of(a.asset)));
      }
    };
    await Promise.all([futures('U本位合约', 'https://fapi.binance.com/fapi/v3/account'), futures('币本位合约', 'https://dapi.binance.com/dapi/v1/account')]);
  }
  return { items, warnings };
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

  const [trading, funding, savings, staking, valuation] = await Promise.all([
    get('/api/v5/account/balance'),
    get('/api/v5/asset/balances'),
    optional(warnings, '活期理财', () => get('/api/v5/finance/savings/balance')),
    optional(warnings, '链上赚币', () => get('/api/v5/finance/staking-defi/orders-active')),
    optional(warnings, '其他理财（折算）', () => get('/api/v5/asset/asset-valuation?ccy=USDT')),
  ]);
  // 官方总值读到了的话，理财明细的缺口会由下面的“核对”补齐，不能再沿用旧明细，否则会算两遍。
  if (valuation.length) for (const w of warnings) delete w.place;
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
  return { items: items.concat(earn), warnings };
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

  const earnOf = cat => optional(warnings, cat === 'OnChain' ? '链上赚币' : '活期理财', async () => (await get('/v5/earn/position', 'category=' + cat)).list || []);
  const [wallet, fund, flex, onchain] = await Promise.all([
    get('/v5/account/wallet-balance', 'accountType=UNIFIED'),
    optional(warnings, '资金账户', async () => (await get('/v5/asset/transfer/query-account-coins-balance', 'accountType=FUND')).balance || []),
    earnOf('FlexibleSaving'), earnOf('OnChain'),
  ]);
  const items = [];
  for (const c of wallet.list?.[0]?.coin || []) {
    const n = num(c.equity), usd = num(c.usdValue);
    if (n) items.push(item(c.coin, n, '统一账户', usd ? usd / n : await prices.of(c.coin, 'bybit')));
  }
  for (const b of fund) if (num(b.walletBalance)) items.push(item(b.coin, num(b.walletBalance), '资金账户', await prices.of(b.coin, 'bybit')));
  for (const [list, place] of [[flex, '活期理财'], [onchain, '链上赚币']])
    for (const p of list) if (num(p.amount)) items.push(item(p.coin, num(p.amount), place, await prices.of(p.coin, 'bybit')));
  return { items, warnings };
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

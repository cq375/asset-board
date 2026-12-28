// 行情：交易所的币用交易所自己的现货价，链上的币用 DefiLlama 按合约地址查价。
import { getJson, num, chunk, pool } from './util.js';

const STABLE = new Set(['USDT', 'USDC', 'USD', 'FDUSD', 'USD1', 'DAI', 'USDE', 'USDS', 'TUSD', 'PYUSD', 'USDH', 'BUSD', 'USDG', 'RLUSD', 'BFUSD', 'RWUSD', 'USDT0']);
export const isStable = s => STABLE.has(s.toUpperCase()) || s.toUpperCase() === 'SUSDE';

/** 把一批 [交易对, 价格] 变成 币 → 美元价。优先 USDT 报价，其次 USDC、FDUSD。 */
export function bookFromPairs(pairs, sep = '') {
  const book = new Map(), rank = new Map();
  ['USDT', 'USDC', 'FDUSD'].forEach((q, r) => {
    const tail = sep + q;
    for (const [sym, price] of pairs) {
      if (!sym.endsWith(tail) || sym.length === tail.length) continue;
      const base = sym.slice(0, -tail.length), p = num(price);
      if (p > 0 && !(rank.get(base) <= r)) { book.set(base, p); rank.set(base, r); }
    }
  });
  return book;
}

const TICKERS = {
  binance: async () => {
    const path = '/api/v3/ticker/price';
    const list = await getJson('https://api.binance.com' + path).catch(() => getJson('https://data-api.binance.vision' + path));
    return bookFromPairs(list.map(x => [x.symbol, x.price]));
  },
  okx: async () => bookFromPairs((await getJson('https://www.okx.com/api/v5/market/tickers?instType=SPOT')).data.map(x => [x.instId, x.last]), '-'),
  bybit: async () => bookFromPairs((await getJson('https://api.bybit.com/v5/market/tickers?category=spot')).result.list.map(x => [x.symbol, x.lastPrice])),
  bitget: async () => bookFromPairs((await getJson('https://api.bitget.com/api/v2/spot/market/tickers')).data.map(x => [x.symbol, x.lastPr])),
};

/** 一次刷新用一个 Prices，同一家的行情只拉一次。 */
export class Prices {
  #books = new Map();
  book(ex) {
    if (!this.#books.has(ex)) this.#books.set(ex, TICKERS[ex]().catch(() => new Map()));
    return this.#books.get(ex);
  }
  /** 某交易所里某个币的美元价；自己家没有就看币安；都没有返回 null。 */
  async of(symbol, ex = 'binance') {
    const s = symbol.toUpperCase();
    if (s === 'USDT' || s === 'USD') return 1;
    const own = (await this.book(ex)).get(s);
    if (own) return own;
    if (ex !== 'binance') { const b = (await this.book('binance')).get(s); if (b) return b; }
    return isStable(s) && s !== 'SUSDE' ? 1 : null;
  }
}

/** DefiLlama 批量查价。ids 形如 "ethereum:0x..."、"solana:mint"、"coingecko:bitcoin"。 */
export async function llama(ids) {
  const out = {};
  await pool(chunk([...new Set(ids)], 60), 3, async part => {
    const r = await getJson('https://coins.llama.fi/prices/current/' + part.map(encodeURIComponent).join(','));
    for (const [id, c] of Object.entries(r.coins || {})) if (c.price > 0 && (c.confidence ?? 1) >= 0.5) out[id.toLowerCase()] = c;
  });
  return id => out[id.toLowerCase()] || null;
}

/** 美元兑人民币（每天更新一次的公开汇率）。 */
export async function usdCny() {
  const r = await getJson('https://open.er-api.com/v6/latest/USD');
  const v = num(r.rates?.CNY);
  if (!(v > 4 && v < 12)) throw new Error('汇率异常');
  return v;
}

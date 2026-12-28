// 演示数据：全部是编的，只放在内存里，不会保存。
import { emptyState, summarize } from './portfolio.js';
export function demoState() {
  const s = emptyState(), now = Date.now();
  const P = { BTC: 48200, ETH: 1534, SOL: 58.6, BNB: 455, USDT: 1, USDC: 1, HYPE: 24.1, ARB: 0.21, WIF: 0.34, AERO: 0.52, USD: 1 };
  const it = (symbol, amount, place, chain, extra) => ({ symbol, amount, price: P[symbol] ?? null, usd: P[symbol] ? P[symbol] * amount : null, place, chain, verified: true, ...extra });
  s.exchanges = [{ id: 'd1', ex: 'binance', label: '币安主号', group: '套利', key: 'demo' }, { id: 'd2', ex: 'okx', label: '欧易', group: '套利', key: 'demo' }, { id: 'd3', ex: 'bybit', label: 'Bybit 套利', group: '套利', key: 'demo' }];
  s.wallets = [{ id: 'd4', kind: 'evm', label: '主钱包', group: '长期', address: '0x1111111111111111111111111111111111111111' }, { id: 'd5', kind: 'solana', label: 'Solana 打狗', address: '11111111111111111111111111111111' }, { id: 'd6', kind: 'btc', label: '硬件钱包', cold: true, group: '长期', address: '1BoatSLRHtKNngkdXEeobR76b53LETtpyT' }];
  s.manual = [{ id: 'm1', name: '币安定期理财', mode: 'coin', symbol: 'USDT', amount: 5000 }];
  const R = {
    d1: [it('BTC', 0.32, '现货'), it('USDT', 8200, '现货'), it('BNB', 6.4, '现货'), it('USDT', 3150.4, 'U本位合约'), it('SOL', 0.004, '现货')],
    d2: [it('USDT', 4300, '交易账户'), it('ETH', 2.1, '交易账户'), it('USDC', 2500, '活期理财')],
    d3: [it('USDT', 6120.55, '统一账户')],
    d4: [it('ETH', 3.4, '钱包', 'Ethereum'), it('USDC', 5200, 'Aave · 存入', 'Base'), it('ETH', -0.8, 'Aave · 借款', 'Base'), it('ARB', 3200, '钱包', 'Arbitrum'), it('USDC', 3900, '合约账户', 'Hyperliquid'), it('HYPE', 85, '质押', 'Hyperliquid'), it('AERO', 1200, '钱包', 'Base'), it('USDC', 2150, '合约账户', 'Lighter')],
    d5: [it('SOL', 41, '钱包', 'Solana'), it('WIF', 2600, '钱包', 'Solana', { verified: false, contract: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm' }), it('USDC', 640, '钱包', 'Solana')],
    d6: [it('BTC', 0.55, '钱包', 'Bitcoin')],
    manual: [it('USDT', 5000, '币安定期理财')],
  };
  for (const [id, items] of Object.entries(R)) s.results[id] = { items, warnings: [], at: now };
  const pos = (src, symbol, side, notional, pnl) => ({ src, symbol, side, notional, pnl });
  s.results.d1.positions = [pos('U本位合约', 'BTCUSDT', '空', 15420, 86.2)]; s.results.d3.positions = [pos('合约持仓', 'SOLUSDT', '空', 2380, -24.6)];
  s.results.d4.positions = [pos('Hyperliquid', 'BTC', '多', 15395, -71.4), pos('Lighter', 'SOL', '多', 2391, 31.8)];
  s.results.d3 = { ...s.results.d3, at: now - 3 * 3600e3, error: '连不上 api.bybit.com，请检查网络或代理', errorAt: now };
  s.fx = { rate: 7.05, at: now };
  const sum = summarize(s); let seed = 7; const rnd = () => ((seed = seed * 16807 % 2147483647) / 2147483647) - 0.5;
  const f = [1]; for (let i = 0; i < 90; i++) f.push(f.at(-1) * (1 + rnd() * 0.035 - 0.0012));
  s.history = f.map((k, i) => ({ t: now - i * 86400e3, a: Object.fromEntries(sum.accounts.map(a => [a.id, a.usd * k])) })).reverse();
  return s;
}

// 资产体检。三项指标和分级线来自 0xRabit/dsh-crypto-portfolio 的 tracker/health.py（MIT，Copyright (c) 2026 0xRabit），
// 这里用 JavaScript 重写，并改成按每一笔资产计算：冷钱包地址存进 Hyperliquid / Lighter 的钱不算冷存储。
export const LIMITS = { volatile: [0.6, 0.7], single: [0.5, 0.75], cold: [0.5, 0.2] };
const high = (v, [warn, risk]) => (v >= risk ? 'risk' : v >= warn ? 'warn' : 'ok');
const low = (v, [safe, warn]) => (v >= safe ? 'ok' : v >= warn ? 'warn' : 'risk');

/** sum 是 summarize() 的结果。没有资产时返回 null。 */
export function checkup(sum) {
  const g = Object.fromEntries(Object.entries(sum.groups).map(([k, v]) => [k, Math.max(0, v)]));
  const coins = g.stable + g.btc + g.eth + g.other;
  const accs = sum.accounts.filter(a => a.type !== 'manual' && a.usd > 0), held = accs.reduce((t, a) => t + a.usd, 0);
  if (!(coins > 0) || !(held > 0)) return null;

  const volatile = (g.eth + g.other) / coins;
  const top = accs.reduce((x, a) => (a.usd > x.usd ? a : x)), single = top.usd / held;
  const place = { cold: 0, hot: 0, cex: 0 };
  for (const a of accs) {
    if (a.type === 'cex') place.cex += a.usd;
    else if (a.src.cold) { const onDex = Math.min(a.usd, Math.max(0, a.dexUsd)); place.hot += onDex; place.cold += a.usd - onDex; }
    else place.hot += a.usd;
  }
  return {
    volatile: { ratio: volatile, level: high(volatile, LIMITS.volatile), parts: { stable: g.stable / coins, btc: g.btc / coins, other: volatile } },
    single: { ratio: single, level: high(single, LIMITS.single), label: top.label },
    cold: { ratio: place.cold / held, level: low(place.cold / held, LIMITS.cold), parts: { cold: place.cold / held, hot: place.hot / held, cex: place.cex / held } },
  };
}

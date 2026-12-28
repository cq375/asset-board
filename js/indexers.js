// 需要 Key 的链上数据服务：Zerion（有免费额度）、DeBank（付费）。能认出全部代币和 DeFi 仓位。
// 用 DeBank 读 DeFi 仓位、Hyperliquid 改为直读，这个思路来自 your-quantguy/crypto-portfolio-tracker-oss（MIT）；
// 多个数据源依次尝试、失败自动换下一个，这个思路来自 0xRabit/dsh-crypto-portfolio（MIT）。
import { request, num, sleep, UserError } from './util.js';
import { relay } from './relay.js';

// 这些平台由看板自己直接读取，数据服务里的要跳过，避免算两遍。
const DIRECT = /^(hyperliquid|lighter)\b/i;
const skipped = (name, skip) => DIRECT.test(name) || skip.some(s => name.toLowerCase().startsWith(s));

// 排队请求，避免触发频率限制。
const lane = gap => { let q = Promise.resolve(); return fn => { const p = q.then(fn); q = p.catch(() => {}).then(() => sleep(gap)); return p; }; };
const zerionLane = lane(400), debankLane = lane(120);

// ==================== Zerion ====================
const ZERION_CHAIN = { 'binance-smart-chain': 'BNB Chain', avalanche: 'Avalanche', ethereum: 'Ethereum', base: 'Base', arbitrum: 'Arbitrum', optimism: 'Optimism', polygon: 'Polygon', solana: 'Solana', hyperevm: 'HyperEVM' };
const ZERION_KIND = { deposit: '存入', loan: '借款', locked: '锁仓', staked: '质押', reward: '待领取', investment: '投资' };

/**
 * 存进 DeFi 后拿到的凭证（例如 aToken）有时会和存款本身各报一行，只能算一次。
 * 判断方法来自 Zerion 官方文档 recipes/defi-positions。
 */
function dropReceipts(rows) {
  const chainOf = p => p.relationships?.chain?.data?.id || '';
  const keys = (p, info) => (info?.implementations || []).filter(x => x.chain_id === chainOf(p) && x.address).map(x => `${x.chain_id}:${x.address.toLowerCase()}`);
  const receipts = new Set(rows.flatMap(p => keys(p, p.attributes.receipt?.fungible_info)));
  return rows.filter(p => p.attributes.position_type !== 'wallet' || (p.attributes.flags?.displayable !== false && !keys(p, p.attributes.fungible_info).some(k => receipts.has(k))));
}

async function zerion(address, apiKey, skip) {
  const rows = [], items = [];
  // Zerion 还不支持 Solana 的 DeFi 仓位，要了会返回 400
  const positions = address.startsWith('0x') ? 'no_filter' : 'only_simple';
  let url = `https://api.zerion.io/v1/wallets/${address}/positions/?currency=usd&sort=value&` + new URLSearchParams({ 'filter[positions]': positions, 'filter[trash]': 'only_non_trash' });
  for (let page = 0; url && page < 10; page++) {
    const r = await zerionLane(() => request(url, { headers: { authorization: 'Basic ' + btoa(apiKey + ':'), accept: 'application/json' }, timeout: 40000 }));
    if (r.status === 401) throw new UserError('Zerion Key 不对');
    if (r.status === 429) throw new UserError('Zerion 免费额度暂时用完了');
    if (!r.ok || !Array.isArray(r.json?.data)) throw new UserError(`Zerion 返回异常（${[r.status, String(r.json?.errors?.[0]?.detail || '').slice(0, 90)].filter(Boolean).join('：')}）`);
    rows.push(...r.json.data);
    const next = r.json.links?.next;
    url = typeof next === 'string' && next.startsWith('https://api.zerion.io/') ? next : null;
  }
  for (const p of dropReceipts(rows)) {
    const a = p.attributes, f = a.fungible_info || {}, chainId = p.relationships?.chain?.data?.id || '';
    const app = a.application_metadata?.name || a.protocol || '';
    if (skipped(app, skip)) continue;
    const sign = a.position_type === 'loan' ? -1 : 1;
    const amount = sign * num(a.quantity?.float), kind = ZERION_KIND[a.position_type];
    if (!amount) continue;
    items.push({
      symbol: f.symbol || '?', amount, price: a.price ?? null, usd: typeof a.value === 'number' ? sign * Math.abs(a.value) : null,
      chain: ZERION_CHAIN[chainId] || chainId, contract: f.implementations?.find(x => x.chain_id === chainId)?.address || undefined,
      place: kind ? [app, kind].filter(Boolean).join(' · ') : '钱包', verified: f.flags?.verified === true, src: 'full',
    });
  }
  return items;
}

// ==================== DeBank ====================
const DEBANK_CHAIN = { eth: 'Ethereum', bsc: 'BNB Chain', base: 'Base', arb: 'Arbitrum', op: 'Optimism', matic: 'Polygon', avax: 'Avalanche', hyper: 'HyperEVM' };
const DEBANK_KIND = { Lending: '借贷', Deposit: '存入', Staked: '质押', Locked: '锁仓', Yield: '生息', Farming: '挖矿', 'Leveraged Farming': '杠杆挖矿', 'Liquidity Pool': '流动性', Rewards: '待领取', Vesting: '释放中', Perpetuals: '合约', Investment: '投资' };

async function debank(address, key, skip) {
  const get = path => debankLane(async () => {
    const r = await request(`https://pro-openapi.debank.com/v1/user/${path}`, { headers: { AccessKey: key, accept: 'application/json' }, timeout: 40000 });
    if (r.status === 401) throw new UserError('DeBank Key 不对');
    if (r.status === 403) throw new UserError('DeBank 拒绝了请求，可能是额度用完了');
    if (r.status === 429) throw new UserError('DeBank 说请求太频繁');
    if (!r.ok || !Array.isArray(r.json)) throw new UserError(`DeBank 返回异常（${r.status}）`);
    return r.json;
  });
  // is_all=false：不要 aUSDC 这类存款凭证，它们对应的钱已经在 DeFi 仓位里了，都要会算两遍。
  const [tokens, protocols, apps] = await Promise.all([
    get(`all_token_list?id=${address}&is_all=false`), get(`all_complex_protocol_list?id=${address}`), get(`complex_app_list?id=${address}`),
  ]);
  const row = (t, place, chain) => {
    const amount = num(t.amount), price = num(t.price) || null;
    return { symbol: t.optimized_symbol || t.display_symbol || t.symbol || '?', amount, price, usd: price === null ? null : amount * price,
      chain: DEBANK_CHAIN[t.chain || chain] || t.chain || chain || '', contract: /^0x/.test(t.id) ? t.id : undefined, place, verified: true, src: 'full' };
  };
  const items = tokens.filter(t => num(t.amount)).map(t => row(t, '钱包'));
  for (const p of [...protocols, ...apps]) {
    if (skipped(p.name || p.id || '', skip)) continue;
    for (const x of p.portfolio_item_list || []) {
      const net = num(x.stats?.net_usd_value), place = [p.name || p.id, DEBANK_KIND[x.name] || x.name].filter(Boolean).join(' · ');
      const parts = (x.asset_token_list || []).filter(t => num(t.amount)).map(t => row(t, place, p.chain)); // 借款的数量是负数
      const sum = parts.reduce((s, i) => s + (i.usd || 0), 0);
      // 拆成具体的币后和官方净值对得上才用，对不上就按官方净值记一行。
      if (parts.length && Math.abs(sum - net) <= Math.max(1, Math.abs(net) * 0.02)) items.push(...parts);
      else if (net) items.push({ ...row({ optimized_symbol: 'USD', amount: net, price: 1 }, place, p.chain) });
    }
  }
  return items;
}

export const INDEXERS = {
  debank: { name: 'DeBank', kinds: ['evm'], read: debank },
  // Zerion 官方规定：网页里只允许 localhost 访问，部署到网址上会被它拒绝；由自己的服务器转发则不受限制。
  zerion: { name: 'Zerion', kinds: ['evm', 'solana'], read: zerion, localOnly: true },
};
const host = globalThis.location?.hostname;
export const isLocal = !host || host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local');
export const usable = id => isLocal || relay.on || !INDEXERS[id].localOnly;
/** 这个钱包能用哪些数据服务，按优先顺序。 */
export const indexersFor = (kind, keys) => Object.entries(INDEXERS).filter(([id, x]) => keys[id] && usable(id) && x.kinds.includes(kind)).map(([id, x]) => ({ ...x, key: keys[id] }));

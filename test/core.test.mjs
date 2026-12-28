import test from 'node:test';
import assert from 'node:assert/strict';
import * as vault from '../js/vault.js';
import { hmacHex, canonical } from '../js/sign.js';
import { bookFromPairs } from '../js/prices.js';
import { detectAddress } from '../js/chains.js';
import { unwrapEarn } from '../js/exchanges.js';
import { checkup } from '../js/health.js';
import { emptyState, summarize, record, thin, change, fillGaps, assetKey } from '../js/portfolio.js';
import { fromUnits, fmtMoney, fmtAmount } from '../js/util.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);

test('签名与币安官方文档样例一致', async () => {
  assert.equal(await hmacHex('NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j',
    'symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1499827319559'),
  'c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71');
  assert.equal(canonical({ timestamp: 1, apiKey: 'k', omitZeroBalances: true }), 'apiKey=k&omitZeroBalances=true&timestamp=1');
});

test('保险箱：能存能取，密文里没有明文，密码错打不开', async () => {
  const k = await vault.newKey('correct horse'), text = await vault.seal(k, { secret: 'TOPSECRET' });
  assert.ok(!text.includes('TOPSECRET'));
  assert.deepEqual((await vault.open(text, 'correct horse')).data, { secret: 'TOPSECRET' });
  await assert.rejects(vault.open(text, 'wrong'), /密码不对/);
  await assert.rejects(vault.open('{}', 'x'), /备份文件/);
  assert.equal(k.key.extractable, false);
});

test('认地址', () => {
  assert.equal(detectAddress('0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'), 'evm');
  assert.equal(detectAddress('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'), 'btc');
  assert.equal(detectAddress('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'), 'btc');
  assert.equal(detectAddress('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'), 'btc');
  assert.equal(detectAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'), 'tron');
  assert.equal(detectAddress('vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg'), 'solana');
  assert.equal(detectAddress('11111111111111111111111111111111'), 'solana');
  assert.equal(detectAddress('DH5yaieqoZN36fDVciNyRueRGvGLR3mr7L'), 'doge');
  assert.equal(detectAddress('EQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqB2N'), 'ton');
  assert.equal(detectAddress('EQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqB2M'), null); // 抄错一位
  assert.equal(detectAddress('sui:0x' + 'a'.repeat(64)), 'sui');
  assert.equal(detectAddress('0x' + 'a'.repeat(64)), null); // 可能是私钥，绝不自动当成 Sui 地址
  assert.equal(detectAddress('0x1234'), null);
  assert.equal(detectAddress('hello world'), null);
});

test('价格表：USDT 报价优先；LDO 不会被误认成理财', () => {
  const b = bookFromPairs([['LDOUSDT', '1.5'], ['BTCUSDC', '99'], ['BTCUSDT', '100'], ['ABCUSDC', '2'], ['USDT', '1']]);
  assert.equal(b.get('BTC'), 100); assert.equal(b.get('ABC'), 2);
  assert.deepEqual(unwrapEarn('LDO', b), ['LDO', '现货']);
  assert.deepEqual(unwrapEarn('LDBTC', b), ['BTC', '活期理财']);
});

test('数字换算与显示', () => {
  near(fromUnits('0x532c660391fc732d', 18), 5.993, 0.01);
  near(fromUnits('123456789', 6), 123.456789);
  assert.equal(fmtMoney(-1234.5, { sign: '$', rate: 1, code: 'USD' }), '−$1,234.50');
  assert.equal(fmtMoney(20000, { sign: '¥', rate: 7, code: 'CNY' }, { compact: true }), '¥14万');
  assert.equal(fmtAmount(0.00001234), '0.00001234');
});

const cex = id => ({ id, ex: 'okx', key: 'k' + id, label: id });
function state() {
  const s = emptyState(); s.exchanges = [cex('a'), cex('b')];
  s.results = { a: { at: 1, warnings: [], items: [{ symbol: 'WETH', amount: 1, usd: 100, verified: true }, { symbol: 'ETH', amount: -0.5, usd: -50 }] },
    b: { at: 1, warnings: [], items: [{ symbol: 'ETH', amount: 1, usd: 100 }, { symbol: 'USDC', amount: 999, usd: 999, verified: false, contract: 'FAKE' }, { symbol: 'X', amount: 5, usd: null }] } };
  return s;
}
test('汇总：同币合并、借款扣减、假币单列且可忽略、没价格的不影响总额', () => {
  const s = state(); let r = summarize(s);
  near(r.total, 1149); const eth = r.assets.find(a => a.key === 'ETH'); near(eth.usd, 150); near(eth.amount, 1.5); near(eth.price, 100);
  assert.equal(assetKey({ symbol: 'USDC', verified: false, contract: 'FAKE' }), 'USDC|FAKE');
  near(r.groups.stable, 0); assert.equal(r.assets.find(a => a.key === 'X').priced, false);
  s.ignored = ['USDC|FAKE']; near(summarize(s).total, 150);
});

test('快照：有账户没读到过就不记；同半小时覆盖；旧记录每天留一条', () => {
  const s = state(), t = 1.8e12; delete s.results.b; record(s, t); assert.equal(s.history.length, 0);
  s.results.b = { at: 1, items: [], warnings: [] }; record(s, t); record(s, t + 1000); assert.equal(s.history.length, 1);
  record(s, t + 1800e3); assert.equal(s.history.length, 2);
  const hours = Array.from({ length: 24 * 20 }, (_, i) => ({ t: t - (24 * 20 - i) * 3600e3, a: {} }));
  const kept = thin(hours, t); assert.ok(kept.length > 24 * 7 && kept.length < 24 * 7 + 16); assert.equal(kept.at(-1), hours.at(-1));
});

test('涨跌：新添加的账户不算成盈利；记录不够时不显示', () => {
  const s = state(), now = 1.8e12; s.history = [{ t: now - 86400e3, a: { a: 40 } }];
  const c = change(s, summarize(s), 1, now); near(c.diff, 10); near(c.ratio, 0.25);
  assert.equal(change(s, summarize(s), 7, now), null);
});

test('局部读取失败：沿用上次那一块，数据服务失败时保留完整旧数据且不重复', () => {
  const prev = { items: [{ symbol: 'USDT', usd: 10, place: 'U本位合约' }, { symbol: 'ETH', usd: 5, place: '钱包', chain: 'Base', src: 'full' }] };
  const r = fillGaps({ items: [], warnings: [{ place: 'U本位合约', text: 'x' }] }, prev);
  assert.equal(r.items.length, 1); assert.match(r.warnings[0].text, /上次/);
  const z = fillGaps({ items: [{ symbol: 'ETH', usd: 5, chain: 'Base', src: 'basic' }], warnings: [{ degraded: true, text: 'e，这次只读到主流币' }] }, prev);
  assert.equal(z.items.length, 1); assert.equal(z.items[0].src, 'full');
});

test('局部读取失败：合约持仓也沿用旧的；同一块多条提醒只补一次', () => {
  const p = { src: '合约持仓', symbol: 'BTC', notional: 1, pnl: 0 }, prev = { items: [{ symbol: 'USDC', usd: 7, chain: 'Lighter' }], positions: [p, { ...p, src: 'Lighter' }] };
  const r = fillGaps({ items: [], positions: [], warnings: [{ place: '合约持仓', text: 'a' }, { place: '合约持仓', text: 'b' }, { chain: 'Lighter', text: 'c' }] }, prev);
  assert.equal(r.positions.length, 2); assert.equal(r.items.length, 1); assert.equal(r.warnings.length, 3);
});

test('同名不同币不合并；改过名的币合并到新名字', () => {
  assert.notEqual(assetKey({ symbol: 'LIT', id: 'Lighter' }), assetKey({ symbol: 'LIT' }));
  assert.equal(assetKey({ symbol: 'TON' }), 'GRAM'); assert.equal(assetKey({ symbol: 'MATIC' }), 'POL');
});

test('分组：按组合计，按组筛选不影响总额', () => {
  const s = state(); s.exchanges[0].group = '套利'; const r = summarize(s, { group: '套利' });
  near(r.total, 1149); near(r.shown, 50); assert.deepEqual(r.byGroup.map(g => [g.name, g.usd]), [['', 1099], ['套利', 50]]);
});

test('体检：分级线、冷钱包里存进合约平台的钱不算冷存储、手动资产不参与集中度', () => {
  const s = emptyState(); s.exchanges = [cex('a')]; s.manual = [{ id: 'm' }];
  s.wallets = [{ id: 'w', kind: 'evm', address: '0x1', label: '冷', cold: true }];
  const it = (symbol, usd, chain) => ({ symbol, usd, amount: usd, price: 1, chain, verified: true });
  s.results = { a: { at: 1, items: [it('USDT', 200)] }, w: { at: 1, items: [it('ETH', 700, 'Ethereum'), it('USDC', 100, 'Hyperliquid')] }, manual: { at: 1, items: [it('USD', 9000)] } };
  const c = checkup(summarize(s));
  near(c.single.ratio, 0.8); assert.equal(c.single.level, 'risk'); assert.equal(c.single.label, '冷');
  near(c.cold.ratio, 0.7); assert.equal(c.cold.level, 'ok'); near(c.cold.parts.hot, 0.1); near(c.cold.parts.cex, 0.2);
  near(c.volatile.ratio, 0.07); assert.equal(c.volatile.level, 'ok');
  assert.equal(checkup(summarize(emptyState())), null);
});

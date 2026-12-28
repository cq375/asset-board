// 自己的服务器转发（可选，见 server/relay.py）。只有把看板部署到自己的服务器上才会启用；
// GitHub 网页版和本机版没有它，照旧由浏览器直接连交易所。
const HOSTS = new Set(['api.binance.com', 'fapi.binance.com', 'dapi.binance.com', 'papi.binance.com', 'www.okx.com', 'api.bybit.com', 'api.bitget.com', 'api.gateio.ws', 'fapi.asterdex.com', 'sapi.asterdex.com', 'api.zerion.io']);
/** available：这个网址带转发服务；key：访问口令，解锁后才有。 */
export const relay = { available: false, key: '', ip: '', get on() { return this.available && !!this.key; } };

const host = globalThis.location?.hostname;
const plain = !host || host === 'localhost' || host === '127.0.0.1' || host.endsWith('.github.io');
export const relayReady = plain ? Promise.resolve() : fetch('/relay', { cache: 'no-store', signal: AbortSignal.timeout(8000) })
  .then(r => r.json()).then(j => { relay.available = j.relay === 1; }).catch(() => {});

const BIG = /\/tickers?(\/price)?$/; // 整份行情是公开数据，而且很大
/** 'only'：必须经服务器；'backup'：先直接连，连不上再经服务器；''：不经服务器。 */
export function relayed(url) {
  const u = new URL(url);
  if (!relay.on || !HOSTS.has(u.host)) return '';
  return BIG.test(u.pathname) && u.host !== 'api.gateio.ws' ? 'backup' : 'only';
}
async function call(path, key, body, timeout) {
  const r = await fetch(path, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), cache: 'no-store', credentials: 'omit',
    headers: { 'x-board-key': key, ...(body && { 'content-type': 'application/json' }) }, signal: AbortSignal.timeout(timeout),
  });
  const j = await r.json().catch(() => null);
  return r.ok && j ? j : { error: j?.error || `自己的服务器返回异常（${r.status}）` };
}
/** 转发一次查询。返回 { status, body } 或 { error }。 */
export const forward = (url, method, headers) => call('/relay', relay.key, { url, method, headers }, 60000);
/** 交易所白名单要填的 IP。顺便用来检查口令对不对。 */
export async function exitIp(key = relay.key) {
  const r = await call('/relay/ip', key, null, 20000);
  if (r.ip) relay.ip = r.ip;
  return r;
}

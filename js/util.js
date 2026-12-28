// 通用小工具：联网、数字格式、生成页面元素。
import { relayed, forward } from './relay.js';
export const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const uid = () => [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('');

/** 能直接给用户看的错误（中文大白话）。 */
export class UserError extends Error {}

/** 发请求并解析 JSON。网络层失败抛 UserError；HTTP 错误码交给调用方判断。 */
export async function request(url, { method = 'GET', headers, body, timeout = 20000 } = {}) {
  const host = new URL(url).host;
  const via = relayed(url);
  const viaServer = async () => {
    const r = await forward(url, method, headers).catch(() => ({ error: '连不上你的服务器，请检查网络' }));
    if (r.error) throw new UserError(r.error);
    let j = null; try { j = JSON.parse(r.body); } catch { /* 不是 JSON，留空 */ }
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: j };
  };
  if (via === 'only') return viaServer();
  let res, text;
  try {
    res = await fetch(url, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
      signal: AbortSignal.timeout(via ? 10000 : timeout),
    });
    text = await res.text();
  } catch (e) {
    if (via === 'backup') return viaServer();
    throw new UserError(e.name === 'TimeoutError' ? `${host} 响应超时` : `连不上 ${host}，请检查网络或代理`);
  }
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* 不是 JSON，留空 */ }
  return { ok: res.ok, status: res.status, json };
}

/** 只要成功结果；失败统一抛错。 */
export async function getJson(url, opts) {
  const r = await request(url, opts);
  if (r.status === 429) throw Object.assign(new UserError(`${new URL(url).host} 说请求太频繁，过一阵会自动再试`), { busy: true });
  if (!r.ok || r.json === null) throw new UserError(`${new URL(url).host} 返回异常（${r.status}）`);
  return r.json;
}

export const postJson = (url, body, opts = {}) =>
  getJson(url, { ...opts, method: 'POST', headers: { 'content-type': 'application/json' }, body });

/** 限制同时进行的任务数，结果顺序与输入一致。 */
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

export const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

/** 十六进制大整数 / 字符串整数 → 带小数的数量。 */
export function fromUnits(raw, decimals) {
  const v = BigInt(raw || 0), base = 10n ** BigInt(decimals);
  return Number(v / base) + Number(v % base) / Number(base);
}

/** 一行资产。price 为 null 表示查不到价格。 */
export const mk = (symbol, amount, price, rest) => ({ symbol, amount, price, usd: price === null ? null : amount * price, verified: true, ...rest });

// ---------- 显示格式 ----------
export function fmtMoney(usd, cur, { compact = false, sign = false, step = 0 } = {}) {
  const v = usd * cur.rate, a = Math.abs(v);
  const s = v < 0 ? '−' : sign && v > 0 ? '+' : '';
  let body;
  if (compact && a >= 1e4) {
    const [d, u] = cur.code === 'CNY' ? (a >= 1e8 ? [1e8, '亿'] : [1e4, '万']) : a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
    let digits = a / d < 100 ? 1 : 0;
    if (step) for (digits = 0; digits < 4 && Math.abs(step / d * 10 ** digits % 1) > 1e-6 && Math.abs(step / d * 10 ** digits % 1 - 1) > 1e-6;) digits++;
    body = (a / d).toLocaleString('en-US', { minimumFractionDigits: step ? digits : 0, maximumFractionDigits: digits }) + u;
  } else {
    const digits = compact && a >= 100 ? 0 : 2;
    body = a.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }
  return s + cur.sign + body;
}
export function fmtPrice(usd, cur) {
  if (usd === null || usd === undefined) return '—';
  const v = usd * cur.rate;
  const digits = v >= 1000 ? 0 : v >= 1 ? 2 : Math.min(10, 3 - Math.floor(Math.log10(v || 1)));
  return cur.sign + v.toLocaleString('en-US', { maximumFractionDigits: digits });
}
export function fmtAmount(n) {
  const a = Math.abs(n);
  const digits = a >= 1000 ? 0 : a >= 1 ? 4 : a === 0 ? 0 : Math.min(10, 3 - Math.floor(Math.log10(a)));
  return (n < 0 ? '−' : '') + a.toLocaleString('en-US', { maximumFractionDigits: digits });
}
export const fmtPct = (r, sign = false) => r === 0 ? '0%' : !sign && r > 0 && r < 0.0001 ? '<0.01%' : (r < 0 ? '−' : sign && r > 0 ? '+' : '') + (Math.abs(r) * 100).toFixed(Math.abs(r) < 0.1 ? 2 : 1) + '%';
export function ago(t, now = Date.now()) {
  const m = Math.round((now - t) / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} 小时前` : `${Math.round(h / 24)} 天前`;
}

// ---------- 页面元素（只用 textContent，外部数据不会被当成代码执行） ----------
const SVG = 'http://www.w3.org/2000/svg';
export function h(tag, props = {}, ...kids) {
  const svg = tag.startsWith('svg:');
  const el = svg ? document.createElementNS(SVG, tag.slice(4)) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (!svg && k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k === 'className' ? 'class' : k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
  return el;
}

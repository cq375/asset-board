// 签名在浏览器本地完成：Secret 只参与计算，不会被发送出去。
import { b64 } from './vault.js';
const enc = new TextEncoder();
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, enc.encode(msg));
}
export const hmacHex = async (secret, msg) => [...new Uint8Array(await hmac(secret, msg))].map(b => b.toString(16).padStart(2, '0')).join('');
export const hmacB64 = async (secret, msg) => b64(await hmac(secret, msg));
/** 币安：参数按字母排序后拼接。 */
export const canonical = params => Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&');

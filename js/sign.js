// 签名在浏览器本地完成：Secret 只参与计算，不会被发送出去。
import { b64 } from './vault.js';
const enc = new TextEncoder();
async function hmac(secret, msg, hash = 'SHA-256') {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash }, false, ['sign']);
  return crypto.subtle.sign('HMAC', key, enc.encode(msg));
}
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export const hmacHex = async (secret, msg) => hex(await hmac(secret, msg));
export const hmacHex512 = async (secret, msg) => hex(await hmac(secret, msg, 'SHA-512'));
export const sha512Hex = async text => hex(await crypto.subtle.digest('SHA-512', enc.encode(text)));
export const hmacB64 = async (secret, msg) => b64(await hmac(secret, msg));
/** 币安：参数按字母排序后拼接。 */
export const canonical = params => Object.keys(params).sort().map(k => `${k}=${params[k]}`).join('&');

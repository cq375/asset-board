// 加密保险箱：所有配置、密钥、历史记录都先加密，再存进这台设备的浏览器。
// 密码 → PBKDF2（60 万次）→ AES-256-GCM。密码本身从不保存，忘了无法找回。
export const STORE_KEY = 'asset-board.vault.v1';
const ITER = 600000;
const enc = new TextEncoder(), dec = new TextDecoder();

export function b64(buf) {
  const bytes = new Uint8Array(buf); let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function deriveKey(password, salt, iter) {
  const raw = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, raw,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** 新建钥匙（设置或更换密码时用）。 */
export async function newKey(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { key: await deriveKey(password, salt, ITER), salt: b64(salt), iter: ITER };
}

export async function seal(k, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k.key, enc.encode(JSON.stringify(data)));
  return JSON.stringify({ app: 'asset-board', v: 1, iter: k.iter, salt: k.salt, iv: b64(iv), ct: b64(ct) });
}

export function parseBox(text) {
  let box; try { box = JSON.parse(text); } catch { box = null; }
  const ok = box && box.app === 'asset-board' && box.v === 1 && [box.salt, box.iv, box.ct].every(x => typeof x === 'string')
    && Number.isInteger(box.iter) && box.iter >= 100000 && box.iter <= 5000000;
  if (!ok) throw new Error('这不是资产看板的备份文件');
  return box;
}

/** 用密码打开，返回 { k, data }；密码不对会抛错。 */
export async function open(text, password) {
  const box = parseBox(text);
  const k = { key: await deriveKey(password, unb64(box.salt), box.iter), salt: box.salt, iter: box.iter };
  return { k, data: await openWith(text, k) };
}

/** 已有钥匙时直接打开（另一个标签页改了数据时用）。 */
export async function openWith(text, k) {
  const box = parseBox(text);
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, k.key, unb64(box.ct));
    return JSON.parse(dec.decode(pt));
  } catch { throw new Error('密码不对'); }
}

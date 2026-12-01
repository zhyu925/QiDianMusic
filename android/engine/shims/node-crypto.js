/** 用 crypto-js 实现后端用到的 AES-128-ECB/CBC、MD5 与随机数 */
import CryptoJS from 'crypto-js';
import { Buf } from './buffer.js';

function toWordArray(buf) {
  // WordArray.create 接收的是 32 位「字」数组，不是字节数组；
  // 直接塞字节会让每个字节被当成一个 word，密文全错。
  const bytes = Buf.from(buf);
  const words = [];
  for (let i = 0; i < bytes.length; i++) {
    words[i >>> 2] |= bytes[i] << (24 - (i % 4) * 8);
  }
  return CryptoJS.lib.WordArray.create(words, bytes.length);
}

function fromWordArray(wa) {
  const out = new Uint8Array(wa.sigBytes);
  for (let i = 0; i < wa.sigBytes; i++) {
    out[i] = (wa.words[i >>> 2] >>> (24 - (i % 4) * 8)) & 0xff;
  }
  return Buf.from(out);
}

export function randomBytes(n) {
  const out = new Uint8Array(n);
  if (globalThis.crypto && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(out);
  } else {
    for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
  }
  return Buf.from(out);
}

export function createCipheriv(alg, key, iv) {
  const chunks = [];
  const isCbc = String(alg).includes('cbc');
  return {
    setAutoPadding() { return this; },
    update(data) {
      chunks.push(Buf.from(data));
      return Buf.from([]);
    },
    final() {
      const plain = Buf.concat(chunks);
      const opts = {
        mode: isCbc ? CryptoJS.mode.CBC : CryptoJS.mode.ECB,
        padding: CryptoJS.pad.Pkcs7,
      };
      if (isCbc) opts.iv = toWordArray(iv);
      const enc = CryptoJS.AES.encrypt(toWordArray(plain), toWordArray(key), opts);
      return fromWordArray(enc.ciphertext);
    },
  };
}

export function createHash(kind) {
  let data = '';
  return {
    update(v) {
      data += typeof v === 'string' ? v : Buf.from(v).toString('utf8');
      return this;
    },
    digest(enc) {
      if (String(kind).toLowerCase() !== 'md5') return '';
      const h = CryptoJS.MD5(data);
      return enc === 'hex' ? h.toString(CryptoJS.enc.Hex) : fromWordArray(h);
    },
  };
}

export default { randomBytes, createCipheriv, createHash };

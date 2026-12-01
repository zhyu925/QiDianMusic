'use strict';

/**
 * 网易云音乐接口加密实现，对应 music-lib/netease/crypto.go
 *  - EncryptLinux : AES-128-ECB + 大写 hex，用于 /api/linux/forward 搜索
 *  - EncryptWeApi : AES-128-CBC 两次 + RSA，用于大部分 weapi 接口
 *  - EncryptEApi  : AES-128-ECB(eapi key) + md5 摘要，用于 eapi 取高音质
 */

const crypto = require('crypto');

const LINUX_API_KEY = Buffer.from('7246674226682325323F5E6544673A51', 'hex');
const WEAPI_NONCE = '0CoJUm6Qyw8W8jud';
const WEAPI_IV = '0102030405060708';
const WEAPI_PUBKEY = '010001';
const WEAPI_PUBMODULUS =
  '00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7';
const EAPI_KEY = Buffer.from('e82ckenh8dichen8', 'utf8');

const CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function randomKey(len = 16) {
  let out = '';
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) out += CHARS[bytes[i] % CHARS.length];
  return out;
}

function aesEcbEncrypt(data, key) {
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(true);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

function aesCbcEncrypt(text, key) {
  const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from(WEAPI_IV, 'utf8'));
  return Buffer.concat([cipher.update(Buffer.from(text, 'utf8')), cipher.final()]).toString('base64');
}

// RSA: pow(int(hex(reverse(text))), pub, mod)，输出左补零到 256 位 hex
function rsaEncrypt(text) {
  const reversed = text.split('').reverse().join('');
  const base = BigInt('0x' + Buffer.from(reversed, 'utf8').toString('hex'));
  const exp = BigInt('0x' + WEAPI_PUBKEY);
  const mod = BigInt('0x' + WEAPI_PUBMODULUS);
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result.toString(16).padStart(256, '0');
}

function encryptLinux(data) {
  return aesEcbEncrypt(Buffer.from(data, 'utf8'), LINUX_API_KEY).toString('hex').toUpperCase();
}

function encryptWeapi(payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const secKey = randomKey(16);
  const once = aesCbcEncrypt(text, WEAPI_NONCE);
  const params = aesCbcEncrypt(once, secKey);
  return { params, encSecKey: rsaEncrypt(secKey) };
}

function encryptEapi(urlPath, payloadText) {
  let path = urlPath;
  try {
    path = new URL(urlPath).pathname;
  } catch {
    /* 已是 path */
  }
  path = path.replace('/eapi/', '/api/');
  const text = `nobody${path}use${payloadText}md5forencrypt`;
  const digest = crypto.createHash('md5').update(text, 'utf8').digest('hex');
  const data = `${path}-36cd479b6b5-${payloadText}-36cd479b6b5-${digest}`;
  return aesEcbEncrypt(Buffer.from(data, 'utf8'), EAPI_KEY).toString('hex');
}

module.exports = { encryptLinux, encryptWeapi, encryptEapi };

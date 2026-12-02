'use strict';

/**
 * 极简 HTTP 客户端。
 * 刻意不用 axios/fetch：这些库会重新解析并编码 URL，
 * 而各音乐平台的取流地址（如网易 vuutv、QQ vkey）含 / + = 等字符，
 * 一旦被重新编码就会 403。这里直接拼 hostname + 原始 path 发出。
 */

const http = require('http');
const https = require('https');
const zlib = require('zlib');

const UA_PC =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const UA_MOBILE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1';
const UA_ANDROID =
  'Mozilla/5.0 (Linux; Android 10; SM-G981B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/80.0.3987.162 Mobile Safari/537.36';

// 酷狗 / 网易等接口对境外 IP 有风控，随机伪造一个国内出口 IP
const IP_PREFIXES = [
  [116, 255], [116, 228], [218, 192], [124, 0], [14, 132],
  [183, 14], [58, 14], [113, 116], [120, 230],
];

function randomChinaIP() {
  const p = IP_PREFIXES[Math.floor(Math.random() * IP_PREFIXES.length)];
  const r = () => Math.floor(Math.random() * 254) + 1;
  return `${p[0]}.${p[1]}.${r()}.${r()}`;
}

function decodeBody(buffer, contentType) {
  const ct = String(contentType || '').toLowerCase();
  let buf = buffer;
  // 少数接口不声明编码，按 GBK 兜底（酷我旧接口）
  const charset = (ct.match(/charset=([\w-]+)/) || [])[1];
  const enc = charset ? charset.toLowerCase() : 'utf-8';
  try {
    return new TextDecoder(enc).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

/**
 * @returns {Promise<{status:number, headers:object, buffer:Buffer}>}
 */
function request(urlStr, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = null,
    timeout = 20000,
    redirects = 3,
    chinaIP = false,
  } = options;

  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch (e) {
      reject(new Error(`bad url: ${urlStr}`));
      return;
    }
    const isHttps = u.protocol === 'https:';
    const lib = isHttps ? https : http;

    const finalHeaders = {
      'User-Agent': UA_PC,
      Accept: '*/*',
      'Accept-Encoding': 'gzip, deflate',
      ...headers,
    };
    if (chinaIP) {
      const ip = randomChinaIP();
      finalHeaders['X-Forwarded-For'] = ip;
      finalHeaders['X-Real-IP'] = ip;
    }
    if (body && !finalHeaders['Content-Length'] && !finalHeaders['content-length']) {
      finalHeaders['Content-Length'] = Buffer.byteLength(body);
    }

    const req = lib.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        path: u.pathname + u.search, // 关键：原样透传，不做再编码
        method,
        headers: finalHeaders,
        timeout,
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirects > 0) {
          res.resume();
          const next = new URL(res.headers.location, urlStr).toString();
          request(next, { ...options, redirects: redirects - 1, method: 'GET', body: null })
            .then(resolve)
            .catch(reject);
          return;
        }

        let stream = res;
        const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
        if (encoding === 'gzip') stream = res.pipe(zlib.createGunzip());
        else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
        else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());

        const chunks = [];
        stream.on('data', (c) => chunks.push(c));
        stream.on('end', () =>
          resolve({ status, url: urlStr, headers: res.headers, buffer: Buffer.concat(chunks) })
        );
        stream.on('error', reject);
      }
    );

    req.on('timeout', () => req.destroy(new Error(`timeout after ${timeout}ms: ${u.hostname}`)));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function getText(urlStr, options = {}) {
  const res = await request(urlStr, options);
  return { ...res, text: decodeBody(res.buffer, res.headers['content-type']) };
}

async function getJSON(urlStr, options = {}) {
  const res = await getText(urlStr, options);
  let text = res.text.trim();
  // 部分接口带 XSSI 前缀
  if (text.startsWith(')]}')) text = text.slice(text.indexOf('\n') + 1);
  try {
    return { ...res, data: JSON.parse(text) };
  } catch {
    throw new Error(`json parse failed (${urlStr.slice(0, 80)}): ${text.slice(0, 120)}`);
  }
}

async function postForm(urlStr, form, options = {}) {
  const body = typeof form === 'string' ? form : new URLSearchParams(form).toString();
  return getText(urlStr, {
    ...options,
    method: 'POST',
    body,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...options.headers,
    },
  });
}

async function postJSON(urlStr, payload, options = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const res = await getText(urlStr, {
    ...options,
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  try {
    return { ...res, data: JSON.parse(res.text) };
  } catch {
    throw new Error(`json parse failed (${urlStr.slice(0, 80)}): ${res.text.slice(0, 120)}`);
  }
}

/**
 * 流式请求：不缓冲整包，直接把响应流交给调用方（下载用）。
 * 音频 CDN 不做压缩，Accept-Encoding 固定 identity，省得再解一层。
 * @returns {Promise<{status:number, headers:object, stream:import('stream').Readable, close:Function}>}
 */
function openStream(urlStr, options = {}) {
  const { method = 'GET', headers = {}, timeout = 120000, redirects = 3 } = options;

  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch (e) {
      reject(new Error(`bad url: ${urlStr}`));
      return;
    }
    const isHttps = u.protocol === 'https:';
    const lib = isHttps ? https : http;
    const finalHeaders = {
      'User-Agent': UA_PC,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      ...headers,
    };

    const req = lib.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        path: u.pathname + u.search, // 同上：原样透传
        method,
        headers: finalHeaders,
        timeout,
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirects > 0) {
          res.resume();
          openStream(new URL(res.headers.location, urlStr).toString(), {
            ...options,
            redirects: redirects - 1,
            method: 'GET',
          })
            .then(resolve)
            .catch(reject);
          return;
        }
        resolve({
          status,
          headers: res.headers,
          stream: res,
          close: () => {
            if (res && typeof res.destroy === 'function') res.destroy();
            if (req && typeof req.destroy === 'function') req.destroy();
          },
        });
      }
    );

    req.on('timeout', () => req.destroy(new Error(`timeout after ${timeout}ms: ${u.hostname}`)));
    req.on('error', reject);
    req.end();
  });
}

module.exports = {
  request,
  openStream,
  getText,
  getJSON,
  postForm,
  postJSON,
  randomChinaIP,
  UA_PC,
  UA_MOBILE,
  UA_ANDROID,
};

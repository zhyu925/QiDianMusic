'use strict';

/**
 * 洛雪（lx-music）音源脚本宿主。
 *
 * 洛雪音源脚本不是普通模块：它靠 `globalThis.lx` 提供的 request/on/send 事件接口
 * 跟客户端通信，初始化时 `send('inited', { sources })` 声明能给哪些平台取流。
 * 这类脚本只做取流、没有搜索，所以在本项目里不是搜索音源，
 * 而是挂在换源链末尾的取流兜底通道（见 ./bridge.js）。
 *
 * 用 vm 沙箱执行：脚本是第三方代码，只给网络能力，不给 require / process / fs。
 */

const vm = require('vm');
const crypto = require('crypto');
const { request: httpRequest } = require('../lib/http');

const EVENT_NAMES = {
  request: 'request',
  inited: 'inited',
  updateAlert: 'updateAlert',
  log: 'log',
};

// 上报给脚本的客户端版本：脚本拿它判分支（老版本走 base64、新版本走 hex）
const LX_VERSION = '2.0.0';
const LX_ENV = 'desktop';

const bufferUtils = {
  from: (data, enc) => Buffer.from(data, enc || 'utf-8'),
  bufToString: (buf, enc) => Buffer.from(buf).toString(enc || 'utf-8'),
};

function toKeyBuffer(key) {
  if (Buffer.isBuffer(key)) return key;
  return Buffer.from(String(key), 'utf-8');
}

/** lx 的 utils.crypto。aesEncrypt 返回原始 Buffer（调用方自己 buf2hex / base64） */
const cryptoUtils = {
  md5: (str) => crypto.createHash('md5').update(String(str), 'utf-8').digest('hex'),
  randomBytes: (size) => crypto.randomBytes(size),
  aesEncrypt(buffer, mode, key, iv) {
    const algo = String(mode || 'aes-128-cbc').toLowerCase();
    const c = crypto.createCipheriv(algo, toKeyBuffer(key), iv ? toKeyBuffer(iv) : null);
    return Buffer.concat([c.update(Buffer.from(buffer)), c.final()]);
  },
  aesDecrypt(buffer, mode, key, iv) {
    const algo = String(mode || 'aes-128-cbc').toLowerCase();
    const d = crypto.createDecipheriv(algo, toKeyBuffer(key), iv ? toKeyBuffer(iv) : null);
    return Buffer.concat([d.update(Buffer.from(buffer)), d.final()]);
  },
};

function parseBody(text, contentType) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('json') || /^\s*[[{]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

/**
 * 实现 lx 的 request(url, options, callback)，回调 (err, resp)。
 * 脚本大量依赖 body 已被解析成对象的写法（`r.body.code`），所以按 content-type 自动 JSON.parse。
 */
function lxRequest(url, options, callback) {
  const opts = options || {};
  const headers = { ...(opts.headers || {}) };
  let body = opts.body;
  if (body && typeof body === 'object' && !Buffer.isBuffer(body)) {
    body = JSON.stringify(body);
    if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
  }

  httpRequest(url, {
    method: String(opts.method || 'GET').toUpperCase(),
    headers,
    body: body || null,
    timeout: Math.min(Number(opts.timeout) || 20000, 30000),
    redirects: Number.isFinite(Number(opts.follow_max)) ? Number(opts.follow_max) : 3,
  })
    .then((res) => {
      const text = res.buffer.toString('utf-8');
      const ct = res.headers['content-type'] || res.headers['Content-Type'] || '';
      callback(null, {
        statusCode: res.status,
        statusMessage: String(res.status),
        headers: res.headers,
        body: parseBody(text, ct),
        raw: text,
      });
    })
    .catch((err) => callback(err, null));
}

const noopConsole = {
  log() {},
  info() {},
  warn() {},
  error() {},
  debug() {},
  trace() {},
  group() {},
  groupEnd() {},
  table() {},
};

/**
 * 在沙箱里跑一个音源脚本，等到它 send('inited')。
 * @returns {Promise<{ok:boolean, sources?:object, error?:string, handlers?:Map}>}
 */
function runScript(code, meta = {}) {
  return new Promise((resolve) => {
    const handlers = new Map();
    let settled = false;
    let timer = null;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ ...payload, handlers });
    };

    const lx = {
      EVENT_NAMES,
      env: LX_ENV,
      version: LX_VERSION,
      currentScriptInfo: { name: meta.name || '', version: meta.version || '', rawScript: code },
      request: lxRequest,
      on(eventName, handler) {
        if (typeof handler === 'function') handlers.set(eventName, handler);
      },
      send(eventName, data) {
        if (eventName === EVENT_NAMES.inited) finish({ ok: true, sources: data?.sources || {} });
        // updateAlert / log 之类直接丢弃：本项目不做脚本自更新
      },
      utils: { buffer: bufferUtils, crypto: cryptoUtils },
    };

    const context = vm.createContext({
      lx,
      console: noopConsole,
      setTimeout,
      clearTimeout,
      setInterval: () => 0,
      clearInterval: () => {},
      TextDecoder,
      TextEncoder,
      URL,
      URLSearchParams,
      Buffer,
      btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
      atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
    });
    context.globalThis = context;

    // 12 秒还没 inited 就当作初始化失败（多半是上游接口挂了）
    timer = setTimeout(() => finish({ ok: false, error: '脚本初始化超时' }), 12000);

    try {
      vm.runInContext(code, context, { timeout: 10000, filename: meta.file || 'lx-source.js' });
    } catch (e) {
      finish({ ok: false, error: e.message || '脚本执行异常' });
    }
  });
}

/** 调一次 musicUrl。脚本的 resolved 值就是播放地址字符串 */
function callMusicUrl(handlers, { source, musicInfo, quality }) {
  const handler = handlers && handlers.get(EVENT_NAMES.request);
  if (!handler) return Promise.reject(new Error('脚本未注册 request 处理器'));
  return Promise.resolve(handler({ action: 'musicUrl', source, info: { type: quality, musicInfo } }));
}

module.exports = { runScript, callMusicUrl, EVENT_NAMES, lxRequest };

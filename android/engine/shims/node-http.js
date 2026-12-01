/**
 * 用「异步原生桥」模拟 Node 的 http/https.request。
 *
 * lib/http.js 保持不变：它照常拼 hostname + 原始 path（不重新编码），
 * 我们在这里把请求转交给 Java 的 QidianNet，拿到结果后伪造一个
 * IncomingMessage 交回它的回调。七音源因此仍是真正并发的。
 */
import { Buf } from './buffer.js';

const pending = new Map();
let seq = 0;

/** Java 侧完成网络请求后回调 */
export function __httpDone(id, status, headersJson, bodyBase64, error) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (error) {
    p.reject(new Error(String(error)));
    return;
  }
  let raw = {};
  try {
    raw = JSON.parse(headersJson || '{}');
  } catch (_) { /* ignore */ }
  const headers = {};
  for (const k of Object.keys(raw)) headers[k.toLowerCase()] = raw[k];
  // 原生层已处理压缩，避免 lib/http.js 再去 pipe zlib
  delete headers['content-encoding'];
  p.resolve({
    status: Number(status) || 0,
    headers,
    buffer: Buf.from(bodyBase64 || '', 'base64'),
  });
}

function makeRes({ status, headers, buffer }) {
  return {
    statusCode: status,
    headers,
    resume() { return this; },
    pipe() { return this; },
    on(event, cb) {
      if (event === 'data') queueMicrotask(() => cb(buffer));
      else if (event === 'end') queueMicrotask(() => cb());
      return this;
    },
  };
}

export function request(options, callback) {
  const id = ++seq;
  const errorCbs = [];
  const opts = {
    protocol: options.protocol,
    hostname: options.hostname,
    port: options.port,
    path: options.path,
    method: options.method || 'GET',
    headers: options.headers || {},
    timeout: options.timeout || 20000,
  };

  const client = {
    on(event, cb) {
      if (event === 'error') errorCbs.push(cb);
      return this;
    },
    setTimeout() { return this; },
    write(body) {
      opts.body = typeof body === 'string' ? body : Buf.from(body).toString('utf8');
      return this;
    },
    destroy() { return this; },
    end() {
      new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try {
          if (!globalThis.QidianNet) throw new Error('QidianNet 未就绪');
          globalThis.QidianNet.request(id, JSON.stringify(opts));
        } catch (e) {
          pending.delete(id);
          reject(e);
        }
      })
        .then((out) => callback(makeRes(out)))
        .catch((e) => {
          for (const cb of errorCbs) {
            try { cb(e); } catch (_) { /* ignore */ }
          }
        });
      return this;
    },
  };
  return client;
}

/** index.js 顶层会 createServer；NO_LISTEN=1 下不会 listen，给个空壳即可 */
export function createServer() {
  return { listen() { return this; }, on() { return this; }, close() { return this; } };
}

export default { request, createServer };

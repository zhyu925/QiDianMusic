'use strict';

/**
 * 平台无关的「进程内请求分发器」。
 *
 * 后端 route() 只用到 req.url / method / headers / on(data|end) 和
 * res.writeHead() / end()，所以一对极简对象就能把它从 HTTP 服务里解出来。
 * 桌面端与安卓端共用这一份，后端业务逻辑完全不用改。
 */
function makeDispatcher(route) {
  return function dispatch({ method = 'GET', url = '/', headers = {}, body = null } = {}) {
    const bodyBuf = body == null ? null : Buffer.from(body);

    const req = {
      method,
      url,
      headers: { host: 'qidian.local', ...headers },
      on(event, cb) {
        // readBody() 可能在任意 await 之后才注册监听，注册即异步喂数据，避免时序竞态
        if (event === 'data' && bodyBuf && bodyBuf.length) queueMicrotask(() => cb(bodyBuf));
        else if (event === 'end') queueMicrotask(() => cb());
        return this;
      },
      destroy() {},
    };

    return new Promise((resolve) => {
      let done = false;
      const res = {
        status: 200,
        headers: {},
        writeHead(status, hdrs = {}) {
          this.status = status;
          this.headers = { ...hdrs };
          return this;
        },
        end(payload) {
          if (done) return;
          done = true;
          resolve({
            status: this.status,
            headers: this.headers,
            body: payload == null ? '' : payload,
          });
        },
      };

      Promise.resolve()
        .then(() => route(req, res))
        .catch((err) => {
          if (done) return;
          done = true;
          resolve({
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ error: String((err && err.message) || err) }),
          });
        });
    });
  };
}

module.exports = { makeDispatcher };

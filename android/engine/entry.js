'use strict';

/**
 * 安卓端内核入口。
 *
 * 后端 route() 被打包进 WebView，window.fetch 里的 /api/* 全部在页面内处理；
 * 跨域请求由 shim 转给 Java 原生 HTTP，乐库落在 localStorage。
 * 页面上不需要任何地址配置，也没有任何服务进程。
 */
const { route } = require('../../server/index.js');
const { makeDispatcher } = require('../../server/dispatch.js');
const { __httpDone } = require('./shims/node-http.js');

// 标记安卓环境：下载接口返回直链交给原生层，而不是在内核里落盘
process.env.QIDIAN_ANDROID = '1';

const dispatch = makeDispatcher(route);

globalThis.QidianEngine = globalThis.QidianEngine || {};
globalThis.QidianEngine.__httpDone = __httpDone;

const nativeFetch = globalThis.fetch.bind(globalThis);
const streamUrls = new Map();

globalThis.fetch = async function qidianFetch(input, init) {
  // input 可能是字符串、URL 对象或 Request，先统一折成绝对地址再判断
  const raw = typeof input === 'string'
    ? input
    : (input && input.href) || (input && input.url) || String(input || '');

  let target = null;
  try {
    target = new URL(raw, location.href);
  } catch (_) {
    target = null;
  }

  // 只接管「本站自己」的 /api/*：安卓页面在 qidian.local，iOS 在 127.0.0.1:端口。
  // 早先这里写死了 qidian.local，iOS 上 /api 请求全被当成外部请求，
  // 落到本地静态服务后被回 unhandled api，页面起不来。
  const isApi = !!target && target.origin === location.origin
    && target.pathname.indexOf('/api/') === 0;
  if (!isApi) return nativeFetch(input, init);

  const u = target;
  const opts = init || {};
  const body = opts.body == null
    ? null
    : (typeof opts.body === 'string' ? opts.body : String(opts.body));

  let out;
  try {
    out = await dispatch({
      method: opts.method || 'GET',
      url: u.pathname + u.search,
      headers: {},
      body,
    });
  } catch (e) {
    // 路由里抛异常时如果不接住，fetch 会直接 reject，页面只能看到「failed to fetch」，
    // 真正原因（比如网络层报错）就丢了。这里折成 500 JSON，让前端把原文显示出来。
    const msg = (e && (e.message || String(e))) || '内核异常';
    out = { status: 500, body: JSON.stringify({ ok: false, error: msg }) };
  }

  const text = typeof out.body === 'string' ? out.body : String(out.body);

  // player.js 在设置 audio.src 之前必先调 /api/playurl，把真实地址缓存下来
  if (u.pathname === '/api/playurl') {
    try {
      const data = JSON.parse(text);
      if (data && data.url) {
        streamUrls.set(`${u.searchParams.get('source')}:${u.searchParams.get('id')}`, data.url);
      }
    } catch (_) { /* ignore */ }
  }

  return new Response(text, {
    status: out.status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};

/**
 * api.js 已先加载（见 build/android.js 注入顺序），app.js 尚未启动。
 * 把 <audio> 的代理地址换成携带真实 URL 的形式，原生层即可直接转发，
 * 不必在 Java 里重跑一遍取流逻辑。
 */
try {
  const orig = API.streamUrl;
  API.streamUrl = function (song) {
    const url = streamUrls.get(`${song.source}:${song.id}`);
    return url
      ? `/api/stream?u=${encodeURIComponent(url)}&source=${encodeURIComponent(song.source || '')}`
      : orig(song);
  };
} catch (_) { /* 非预期页面，忽略 */ }

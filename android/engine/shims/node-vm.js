/**
 * vm 模块的浏览器 shim。
 *
 * 安卓端内核被 esbuild 打成单文件跑在 WebView 里，没有 Node 的 vm。
 * 洛雪音源脚本只需要「在隔离作用域里执行一段代码」，用 new Function 就能满足：
 * 沙箱对象里的键直接当形参注入，脚本取到的就是宿主给的那份 lx / console / setTimeout。
 *
 * 唯一的坑是脚本用 `globalThis.lx` 取宿主对象，而 new Function 里的 globalThis
 * 仍是真 global。所以执行期间临时把 lx 挂上去，结束后还原，
 * 避免两份脚本同时初始化时互相覆盖。
 */

export function createContext(sandbox) {
  return sandbox;
}

export function runInContext(code, context, options = {}) {
  const names = Object.keys(context).filter((k) => /^[A-Za-z_$][\w$]*$/.test(k));
  const values = names.map((n) => context[n]);

  const g = globalThis;
  const had = Object.prototype.hasOwnProperty.call(g, 'lx');
  const prev = g.lx;
  if (context.lx) g.lx = context.lx;

  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function(...names, code);
    return fn.apply(g, values);
  } finally {
    if (context.lx) {
      if (had) g.lx = prev;
      else delete g.lx;
    }
  }
}

/** 沙箱里不提供 eval 方案，留空兼容调用方 */
export function runInNewContext(code, context) {
  return runInContext(code, context || {});
}

export default { createContext, runInContext, runInNewContext };

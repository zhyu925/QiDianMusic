/**
 * 用 localStorage 模拟同步文件读写。
 * store.js 只存取一个 library.json，安卓端静态资源由原生层从 assets 返回，
 * 所以这个 shim 只需覆盖乐库持久化用到的那几个方法。
 */
const PREFIX = 'qidian:fs:';
function key(p) {
  return PREFIX + String(p).replace(/[^a-z0-9._-]/gi, '_');
}

export function existsSync(p) {
  try {
    return localStorage.getItem(key(p)) !== null;
  } catch (_) {
    return false;
  }
}
export function mkdirSync() {
  return true;
}
export function readFileSync(p, enc) {
  const v = localStorage.getItem(key(p));
  if (v == null) {
    const e = new Error(`ENOENT: ${p}`);
    e.code = 'ENOENT';
    throw e;
  }
  return enc ? v : Buffer.from(v, 'utf8');
}
export function writeFileSync(p, data) {
  localStorage.setItem(key(p), String(data));
}
export function renameSync(from, to) {
  const v = localStorage.getItem(key(from));
  if (v !== null) {
    localStorage.setItem(key(to), v);
    localStorage.removeItem(key(from));
  }
}
export function statSync(p) {
  return { isFile: () => existsSync(p), isDirectory: () => false };
}
export function cpSync() {}
export default {
  existsSync, mkdirSync, readFileSync, writeFileSync,
  renameSync, statSync, cpSync,
};

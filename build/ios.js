'use strict';

/**
 * 构建 iOS 端前端资源：
 *  1. 把 web/ 复制到 ios/QidianMusic/web（作为 Xcode 的文件夹引用整体打进 App）
 *  2. 在同一目录生成 mode.js（设备形态 = pad）与 engine.js（打包后的内核）
 *  3. 在 index.html 里 api.js 之后注入 engine.js
 *
 * 与 build/android.js 的区别：iOS 的 WKWebView 不存在老内核，
 * 前端脚本不再降级到 es2017（内核仍用 es2017，稳一点没坏处）。
 */
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SHIMS = path.join(ROOT, 'android', 'engine', 'shims');
const OUT_WEB = path.join(ROOT, 'ios', 'QidianMusic', 'web');

const SHIM_MAP = {
  fs: 'node-fs.js',
  path: 'node-path.js',
  os: 'node-os.js',
  http: 'node-http.js',
  https: 'node-http.js',
  zlib: 'node-zlib.js',
  crypto: 'node-crypto.js',
  url: 'node-url.js',
  vm: 'node-vm.js',
};

const shimPlugin = {
  name: 'node-shims',
  setup(build) {
    build.onResolve({ filter: /^(fs|path|os|http|https|zlib|crypto|url|vm)$/ }, (args) => ({
      path: path.join(SHIMS, SHIM_MAP[args.path]),
    }));
  },
};

/** 手写递归复制：Windows + Node 22 上 fs.cpSync 会崩进程，安卓构建已踩过 */
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function main() {
  copyDir(path.join(ROOT, 'web'), OUT_WEB);

  // 设备形态：平板 UI（触屏适配层 + 桌面式布局）
  // 同时写入构建标识，页面启动失败时能直接看出装的是哪一包
  const build = (process.env.GITHUB_SHA || process.env.QIDIAN_BUILD || 'dev').slice(0, 7);
  fs.writeFileSync(
    path.join(OUT_WEB, 'mode.js'),
    "/* 平板版设备标记：iOS 构建写入 */\n"
      + "window.QIDIAN_DEVICE_MODE = 'pad';\n"
      + `window.QIDIAN_BUILD = '${build}';\n`,
    'utf8'
  );

  const indexPath = path.join(OUT_WEB, 'index.html');
  let html = fs.readFileSync(indexPath, 'utf8');
  const hook = '<script src="js/api.js"></script>';
  if (!html.includes(hook)) throw new Error('index.html 里找不到 api.js 的 script 标签');
  if (!html.includes('engine.js')) {
    html = html.replace(hook, `${hook}\n<script src="engine.js"></script>`);
    fs.writeFileSync(indexPath, html, 'utf8');
  }

  return esbuild.build({
    entryPoints: [path.join(ROOT, 'ios', 'engine', 'entry.js')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2017',
    outfile: path.join(OUT_WEB, 'engine.js'),
    inject: [path.join(SHIMS, 'globals.js')],
    plugins: [shimPlugin],
    minify: true,
    define: { 'process.env.QIDIAN_NO_LISTEN': '"1"' },
    banner: {
      js: [
        'var globalThis = typeof globalThis !== "undefined" ? globalThis : window;',
        'if(!Object.fromEntries){Object.fromEntries=function(it){var o={};try{for(var e of it){o[e[0]]=e[1]}}catch(x){}return o};}',
        'if(!Array.prototype.flat){Array.prototype.flat=function(d){d=d===undefined?1:d;return this.reduce(function(a,v){return a.concat((d>0&&Array.isArray(v))?v.flat(d-1):v)},[])};}',
        'if(!Array.prototype.flatMap){Array.prototype.flatMap=function(f,t){return this.map(f,t).flat();};}',
        'if(!String.prototype.matchAll){String.prototype.matchAll=function(re){var g=re.global?re:new RegExp(re.source,"g"+(re.flags||""));var m,out=[];while((m=g.exec(this))){out.push(m);if(m[0]==="")g.lastIndex++;}return out;};}',
      ].join('\n'),
    },
    logLevel: 'warning',
  }).then(() => {
    const size = fs.statSync(path.join(OUT_WEB, 'engine.js')).size;
    console.log(`[ios] engine.js  ${(size / 1024).toFixed(1)} KB`);
    console.log('[ios] QidianMusic/web 已就绪');
  });
}

main().catch((e) => {
  console.error('[ios] 构建失败:', e.message);
  process.exit(1);
});

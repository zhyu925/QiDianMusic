'use strict';

/**
 * iOS 内核入口。
 *
 * 直接复用安卓那份：同样把 route() 打包进 WebView，/api/* 在页面内处理，
 * 跨域请求交给 shim → 原生桥（iOS 侧是 URLSession）。
 * QIDIAN_ANDROID=1 表示「下载交给原生层」，iOS 也一样由 Swift 落盘。
 */
require('../../android/engine/entry.js');

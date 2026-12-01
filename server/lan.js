'use strict';

/**
 * 安卓 / 局域网访问启动器
 *
 * 监听所有网卡并放开来源限制，让手机、平板上的 WebView 壳能连到本机后端。
 * 前端 API 全是同源相对路径，所以 WebView 只要加载这个服务的地址，
 * 七个音源搜索、播放代理、歌词、收藏、歌单等全部能力直接可用。
 *
 * 用法：npm run serve:lan   或   node server/lan.js
 * 环境变量：PORT（默认 38610）
 */
process.env.HOST = process.env.HOST || '0.0.0.0';
process.env.ALLOW_REMOTE = '1';
require('./index.js');

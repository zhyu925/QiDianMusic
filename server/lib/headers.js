'use strict';

/**
 * 各音源上游请求头（UA / Referer 防盗链）。
 * handleStream（代理播放）与 download.js（落盘下载）共用同一套，
 * 修改时两端行为保持一致。
 */

const { UA_PC, UA_MOBILE } = require('./http');

const SOURCE_HEADERS = {
  netease: { Referer: 'http://music.163.com/', 'User-Agent': UA_PC },
  qq: { Referer: 'https://y.qq.com/', 'User-Agent': UA_PC },
  kugou: { Referer: 'http://m.kugou.com', 'User-Agent': UA_MOBILE },
  kuwo: { Referer: 'https://www.kuwo.cn/', 'User-Agent': UA_PC },
  migu: {
    Referer: 'https://music.migu.cn/',
    'User-Agent': 'Android_migu/7.41.13 okhttp/3.12.13',
  },
  qianqian: { Referer: 'https://music.91q.com/player', 'User-Agent': UA_PC },
  // 汽水的 CDN 只认 PC UA，带 App UA 会被拒
  soda: { Referer: 'https://www.qishui.com/', 'User-Agent': UA_PC },
  // B 站音频地址有防盗链，Referer 必须是 bilibili.com
  bilibili: { Referer: 'https://www.bilibili.com/', 'User-Agent': UA_PC },
  // 音乐磁场帖子里内嵌的是酷我 CDN 直链，只要普通 PC UA
  hifini: { 'User-Agent': UA_PC },
};

module.exports = { SOURCE_HEADERS };

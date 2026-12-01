'use strict';

const netease = require('./netease');
const qq = require('./qq');
const kugou = require('./kugou');
const kuwo = require('./kuwo');
const migu = require('./migu');
const qianqian = require('./qianqian');
const bilibili = require('./bilibili');
const hifini = require('./hifini');

const SOURCES = { netease, qq, kugou, kuwo, migu, qianqian, bilibili, hifini };

// 界面上的音源顺序（与设计稿的筛选条一致）
const ORDER = ['netease', 'qq', 'kugou', 'kuwo', 'migu', 'qianqian', 'bilibili', 'hifini'];

function get(id) {
  return SOURCES[id];
}

function all() {
  return ORDER.map((id) => SOURCES[id]).filter(Boolean);
}

function meta() {
  return ORDER.map((id) => {
    const s = SOURCES[id];
    return { id: s.id, name: s.name, color: s.color };
  });
}

module.exports = { get, all, meta, ORDER };

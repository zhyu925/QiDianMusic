'use strict';

/**
 * 歌单「原唱信息」补全 / 缓存
 *
 * 有些音源（音乐磁场帖、部分中转源）只回歌名，歌手、专辑、封面全是空的，
 * 列表里就全变成「未知歌手」，播放器也没封面。
 * 这里按歌名去网易云查一次，取同名录音室版（排除 Live / 翻唱 / 伴奏）的
 * 歌手、专辑、封面补上；查不到就保持原样。
 *
 * 结果按「歌单 id + 曲目签名」缓存到磁盘：
 *  - 歌单没变 → 直接命中缓存，零网络请求；
 *  - 歌单更新（曲目增删改）→ 只补新增/变化的那些，旧的继续用。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('../store');
const sources = require('../sources');

const FILE = path.join(store.DATA_DIR, 'origins.json');
const UNKNOWN = /^(未知歌手|未知|unknown|佚名|n\/a|)$/i;
const VERSION_RE =
  /(\b(?:live|cover|remix|dj|inst|demo|ktv|mashup|acoustic|unplugged|version)\b|翻唱|翻自|伴奏|纯音乐|片段|试听|现场|演唱会|烟嗓|抖音|声版|加快|加速|降速|慢摇|升调|降调|清唱|教学|改编|串烧|致敬|模仿|[（(][^）)]{0,14}版[）)])/i;

let cache = null;
let dirty = false;
let timer = null;

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\-_/、,，.。()（）[\]【】'"`~!@#$%^&*+=|\\:;?<>]/g, '')
    .replace(/[\u200b-\u200f\uFEFF]/g, '');
}

/** 去掉副标题 / 版本说明，用来比对「是不是同一首歌」 */
function baseTitle(name) {
  return norm(
    String(name || '')
      .replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ')
      .replace(/\s*[-–—·|]\s*.*$/, '')
  );
}

function load() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {};
  } catch {
    cache = {};
  }
  return cache;
}

function save() {
  if (!dirty) return;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    dirty = false;
    try {
      const data = load();
      // 只留最近用过的 80 个歌单，别让文件无限长
      const keys = Object.keys(data);
      if (keys.length > 80) {
        keys
          .sort((a, b) => (data[a].at || 0) - (data[b].at || 0))
          .slice(0, keys.length - 80)
          .forEach((k) => delete data[k]);
      }
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(data), 'utf8');
    } catch {
      /* 缓存写失败不影响播放 */
    }
  }, 800);
  if (timer.unref) timer.unref();
}

function sigOf(songs) {
  return crypto
    .createHash('sha1')
    .update(songs.map((s) => `${s.id}|${s.name}`).join('\n'))
    .digest('hex')
    .slice(0, 16);
}

function isMissing(song) {
  return {
    artist: !song.artist || UNKNOWN.test(String(song.artist).trim()),
    cover: !song.cover,
    album: !song.album,
  };
}

/** 在候选里挑「最像原唱录音室版」的那条 */
function pickOriginal(song, candidates) {
  const base = baseTitle(song.name);
  const rawName = norm(song.name);
  let best = null;
  for (const c of candidates) {
    if (!c || !c.artist) continue;
    const cb = baseTitle(c.name);
    const cn = norm(c.name);
    let score = 0;
    if (cb === base || cn === rawName) score += 100;
    else if (cb && base && (cb.includes(base) || base.includes(cb))) score += 45;
    else continue;
    if (isVersionName(c.name)) score -= 55;
    if (c.artist === song.artist) score += 6;
    if (c.cover) score += 4;
    if (c.album) score += 2;
    if (!best || score > best.score) best = { c, score };
  }
  return best && best.score >= 40 ? best.c : null;
}

function isVersionName(name) {
  const s = String(name || '');
  if (/唱片版|原版|录音室版|录音室|studio\s*version|album\s*version|original\s*version/i.test(s)) {
    return false;
  }
  return VERSION_RE.test(s);
}

/** 单首歌：按歌名去网易云查原唱信息 */
async function lookup(song) {
  const netease = sources.get('netease');
  if (!netease || !song.name) return null;
  let list = [];
  try {
    list = await netease.search(song.name, 8);
  } catch {
    return null;
  }
  const hit = pickOriginal(song, list || []);
  if (!hit) return null;
  return {
    artist: hit.artist || '',
    album: hit.album || '',
    cover: hit.cover || '',
    extra: hit.extra || null,
    from: 'netease',
  };
}

function applyFields(song, fields) {
  if (!fields) return false;
  let changed = false;
  const miss = isMissing(song);
  if (miss.artist && fields.artist) {
    song.artist = fields.artist;
    changed = true;
  }
  if (miss.album && fields.album) {
    song.album = fields.album;
    changed = true;
  }
  if (miss.cover && fields.cover) {
    song.cover = fields.cover;
    changed = true;
  }
  return changed;
}

const BUDGET_MS = 6500;
const CONCURRENCY = 5;

/**
 * 补全一个歌单的原唱信息（就地修改 songs）。
 * @param {string} key 歌单缓存键，例如 pl:netease:123
 * @param {Array} songs
 */
async function repairPlaylist(key, songs) {
  if (!Array.isArray(songs) || !songs.length) return songs;
  const data = load();
  const entry = data[key] || { fields: {}, at: 0 };
  const fields = entry.fields || {};
  const sig = sigOf(songs);

  // 先把缓存里的字段铺上去（歌单没变就是零请求）
  const pending = [];
  for (const song of songs) {
    if (!song || !song.id) continue;
    if (applyFields(song, fields[song.id])) continue;
    const miss = isMissing(song);
    if (miss.artist || miss.cover) pending.push(song);
  }

  entry.sig = sig;
  entry.at = Date.now();
  entry.fields = fields;
  data[key] = entry;

  if (!pending.length) {
    dirty = true;
    save();
    return songs;
  }

  const started = Date.now();
  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length && Date.now() - started < BUDGET_MS) {
      const song = pending[cursor++];
      const found = await lookup(song);
      if (!found) continue;
      fields[song.id] = found;
      applyFields(song, found);
      dirty = true;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, worker));

  dirty = true;
  save();
  return songs;
}

module.exports = { repairPlaylist, baseTitle };

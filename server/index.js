'use strict';

/**
 * 奇点音乐 —— 本地后端服务
 * 纯 Node 实现（零运行时依赖）：路由 + 音源聚合 + 音频/图片代理 + 本地乐库
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const sources = require('./sources');
const aggregate = require('./aggregate');
const store = require('./store');
const lxSources = require('./lx/registry');
const qualityMod = require('./lib/quality');
const origins = require('./lib/origins');
const downloads = require('./download');
const { request, getText, UA_PC, UA_MOBILE } = require('./lib/http');
const { SOURCE_HEADERS } = require('./lib/headers');

const PORT = Number(process.env.PORT || 38610);
// 默认只监听回环（桌面端安全）；安卓 WebView / 局域网访问时由 server/lan.js 设为 0.0.0.0
const HOST = process.env.HOST || '127.0.0.1';
const ALLOW_REMOTE =
  process.env.ALLOW_REMOTE === '1' || (HOST !== '127.0.0.1' && HOST !== 'localhost');
const WEB_DIR = path.join(__dirname, '..', 'web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

// SOURCE_HEADERS 已抽到 lib/headers.js（代理播放与下载共用），此处不再重复定义
// ------------------------------------------------------------------ 缓存
const cache = new Map();
function cached(key, ttl, producer) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.value);
  return producer().then((value) => {
    cache.set(key, { value, expires: Date.now() + ttl });
    return value;
  });
}

const playUrlCache = new Map();
function getCachedPlayUrl(song, quality) {
  const key = `${song.source}:${song.id}:${quality || ''}`;
  const hit = playUrlCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  return null;
}
function setCachedPlayUrl(song, info, quality) {
  playUrlCache.set(`${song.source}:${song.id}:${quality || ''}`, { value: info, expires: Date.now() + 8 * 60 * 1000 });
}

// ------------------------------------------------------------------ 工具
function json(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function fail(res, err, status = 500) {
  json(res, { error: String(err && err.message ? err.message : err) }, status);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 8 * 1024 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

/** 从 query 还原一个 song 对象 */
function songFromQuery(q) {
  const extra = {};
  if (q.get('extra')) {
    try {
      Object.assign(extra, JSON.parse(q.get('extra')));
    } catch {
      /* ignore */
    }
  }
  return {
    id: q.get('id') || '',
    source: q.get('source') || '',
    name: q.get('name') || '',
    artist: q.get('artist') || '',
    album: q.get('album') || '',
    duration: Number(q.get('duration') || 0),
    cover: q.get('cover') || '',
    extra,
  };
}

// ------------------------------------------------------------------ 业务
async function buildDiscover() {
  const netease = sources.get('netease');

  const [hotSongs, categories, recommend, albums] = await Promise.allSettled([
    netease.getTopListSongs(netease.HOT_SONG_TOPLIST),
    netease.getCategories(),
    netease.getRecommended(10),
    netease.getNewAlbums(3),
  ]);

  const hotList = hotSongs.status === 'fulfilled' ? hotSongs.value : [];
  const heroSong = hotList[0] || null;

  let comment = null;
  if (heroSong) {
    try {
      comment = await netease.getHotComment(heroSong.id);
    } catch {
      comment = null;
    }
  }

  // 分类标签：语种 + 风格，各取前几个，与设计稿的筛选条对齐
  let cats = categories.status === 'fulfilled' ? categories.value : [];
  const prefer = ['华语', '流行', '摇滚', '民谣', '电子', '另类/独立', '轻音乐', '说唱', '古典', '爵士'];
  const ordered = [];
  for (const name of prefer) {
    const hit = cats.find((c) => c.name === name);
    if (hit) ordered.push(hit);
  }
  if (!ordered.length) ordered.push(...cats.slice(0, 8));
  cats = ordered.slice(0, 8);

  // 每个分类的热门歌单（同时用于标签旁的总播放量）
  const catPlaylists = await Promise.all(
    cats.map(async (c) => {
      try {
        const pls = await cached(`cat:${c.name}`, 10 * 60 * 1000, () =>
          netease.getCategoryPlaylists(c.name, 30, 0)
        );
        const playTotal = pls.reduce((sum, p) => sum + (p.playCount || 0), 0);
        return { ...c, playTotal, playlists: pls.slice(0, 10) };
      } catch {
        return { ...c, playTotal: 0, playlists: [] };
      }
    })
  );

  const album = albums.status === 'fulfilled' ? albums.value[0] : null;

  return {
    comment,
    heroSong,
    featured: album
      ? {
          artist: album.artist,
          title: album.name,
          subtitle: '新歌首发',
          cover: album.cover,
          albumId: album.id,
          source: 'netease',
        }
      : null,
    categories: catPlaylists.map(({ playlists, ...rest }) => rest),
    playlists: catPlaylists[0]?.playlists || [],
    playlistsByCategory: catPlaylists.reduce((acc, c) => {
      acc[c.name] = c.playlists;
      return acc;
    }, {}),
    recommend: recommend.status === 'fulfilled' ? recommend.value : [],
  };
}

// 全量分类目录：按 group 归类，空分类丢弃
const GROUP_ORDER = ['语种', '风格', '场景', '情感', '主题'];
async function buildCatalogue() {
  const netease = sources.get('netease');
  const cats = (await netease.getCategories()).filter((c) => c && c.name && c.count > 0);

  const buckets = new Map();
  for (const c of cats) {
    const g = c.group || '其他';
    if (!buckets.has(g)) buckets.set(g, []);
    buckets.get(g).push({ id: c.id, name: c.name, count: c.count, hot: c.hot });
  }

  const groups = [...buckets.keys()]
    .sort((a, b) => {
      const ia = GROUP_ORDER.indexOf(a);
      const ib = GROUP_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    })
    .map((name) => ({
      name,
      items: buckets
        .get(name)
        .sort((a, b) => (b.hot ? 1 : 0) - (a.hot ? 1 : 0) || b.count - a.count),
    }));

  return { groups, hot: groups.flatMap((g) => g.items).filter((c) => c.hot).slice(0, 12) };
}

async function buildCharts() {
  const netease = sources.get('netease');
  const featuredIds = [
    { id: '3778678', name: '热歌榜', freq: '每天更新' },
    { id: '19723756', name: '飙升榜', freq: '刚刚更新' },
    { id: '3779629', name: '新歌榜', freq: '每天更新' },
    { id: '2884035', name: '原创榜', freq: '每周四更新' },
  ];

  const featured = await Promise.all(
    featuredIds.map(async (f) => {
      try {
        const songs = await cached(`top:${f.id}`, 10 * 60 * 1000, () => netease.getTopListSongs(f.id));
        return {
          id: f.id,
          source: 'netease',
          name: f.name,
          updateFrequency: f.freq,
          trackCount: songs.length,
          cover: '',
          top3: songs.slice(0, 3).map((s) => ({ name: s.name, artist: s.artist })),
        };
      } catch {
        return { id: f.id, source: 'netease', name: f.name, updateFrequency: f.freq, top3: [] };
      }
    })
  );

  let all = [];
  try {
    all = await cached('toplists', 30 * 60 * 1000, () => netease.getTopLists());
  } catch {
    all = [];
  }

  return { featured, all };
}

// ------------------------------------------------------------------ 音频代理
async function handleStream(req, res, q) {
  const song = songFromQuery(q);
  if (!song.source || !song.id) return fail(res, '缺少 source/id', 400);
  const quality = qualityMod.normalizeQuality(q.get('quality'));

  let info = getCachedPlayUrl(song, quality);
  if (!info) {
    info = await aggregate.resolvePlayUrl(song, quality);
    setCachedPlayUrl(song, info, quality);
  }

  const headers = {
    ...(SOURCE_HEADERS[info.source] || SOURCE_HEADERS[song.source] || {}),
    Range: req.headers.range || 'bytes=0-',
  };

  const upstream = await request(info.url, { headers, timeout: 30000 });
  const h = upstream.headers;
  const passHeaders = {
    'Content-Type': h['content-type'] || 'audio/mpeg',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  if (h['content-length']) passHeaders['Content-Length'] = h['content-length'];
  if (h['content-range']) passHeaders['Content-Range'] = h['content-range'];

  // 上游返回整段而客户端要分段时，截出请求区间
  let body = upstream.buffer;
  if (!h['content-range'] && req.headers.range) {
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (m && m[1]) {
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), body.length - 1) : body.length - 1;
      body = body.subarray(start, end + 1);
      passHeaders['Content-Range'] = `bytes ${start}-${end}/${upstream.buffer.length}`;
      passHeaders['Content-Length'] = body.length;
      res.writeHead(206, passHeaders);
      res.end(body);
      return;
    }
  }

  res.writeHead(upstream.status === 206 ? 206 : 200, passHeaders);
  res.end(body);
}

async function handleImage(req, res, q) {
  const target = q.get('url');
  if (!target || !/^https?:/i.test(target)) return fail(res, '缺少图片地址', 400);
  const source = q.get('source') || '';
  const upstream = await request(target, {
    headers: SOURCE_HEADERS[source] || { 'User-Agent': UA_PC },
    timeout: 20000,
  });
  if (upstream.status >= 400) return fail(res, `图片拉取失败 ${upstream.status}`, 502);
  res.writeHead(200, {
    'Content-Type': upstream.headers['content-type'] || 'image/jpeg',
    'Content-Length': upstream.buffer.length,
    'Cache-Control': 'public, max-age=86400',
  });
  res.end(upstream.buffer);
}

// ------------------------------------------------- 本地下载文件播放
// 206 必须带准确 Content-Length，媒体栈才允许 seek（与 handleStream 同规）
async function handleLocalFile(req, res, q) {
  const name = q.get('name');
  if (!name) return fail(res, '缺少文件名', 400);
  const file = downloads.filePath(name);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return fail(res, '文件不存在', 404);
  }

  const mime =
    name.endsWith('.flac') ? 'audio/flac'
    : name.endsWith('.wav') ? 'audio/wav'
    : name.endsWith('.m4a') || name.endsWith('.mp4') ? 'audio/mp4'
    : name.endsWith('.aac') ? 'audio/aac'
    : name.endsWith('.ape') ? 'audio/x-ape'
    : 'audio/mpeg';

  const range = req.headers.range || '';
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  const passHeaders = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };

  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, stat.size - Number(m[2]));
    const end = m[2] && m[1] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
    if (start >= stat.size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
    const len = end - start + 1;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buf, 0, len, start);
    } finally {
      fs.closeSync(fd);
    }
    res.writeHead(206, {
      ...passHeaders,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': len,
    });
    res.end(buf);
    return;
  }

  res.writeHead(200, { ...passHeaders, 'Content-Length': stat.size });
  fs.createReadStream(file).pipe(res);
}

// ------------------------------------------------- 歌单 / 专辑搜索
// 各源能力不一样（咪咕没有专辑、千千没有歌单、B 站两者都没有），
// 所以先筛出实现了该方法的源再并发，失败只影响它自己。
async function searchCollections(keyword, type, limit) {
  const fn = type === 'album' ? 'searchAlbums' : 'searchPlaylists';
  const able = sources.all().filter((s) => typeof s[fn] === 'function');
  const settled = await Promise.allSettled(able.map((s) => s[fn](keyword, limit)));

  const buckets = [];
  const stats = [];
  settled.forEach((r, i) => {
    const s = able[i];
    if (r.status === 'fulfilled') {
      const list = (r.value || []).filter((x) => x && x.id);
      buckets.push(list);
      stats.push({ source: s.id, count: list.length });
    } else {
      buckets.push([]);
      stats.push({ source: s.id, error: r.reason?.message || '失败' });
    }
  });

  // 交错合并：一家一条轮流放，避免某个源把前面几屏全占了
  const items = [];
  const maxLen = Math.max(0, ...buckets.map((b) => b.length));
  for (let i = 0; i < maxLen; i++) {
    for (const b of buckets) {
      if (b[i]) items.push(b[i]);
    }
  }
  const key = type === 'album' ? 'albums' : 'playlists';
  return { [key]: items, items, stats, type, total: items.length };
}

// -------------------------------------------------- 路由
async function route(req, res) {
  const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const p = u.pathname;
  const q = u.searchParams;
  const method = req.method || 'GET';

  if (p === '/api/health') return json(res, { ok: true, port: PORT });

  if (p === '/api/bootstrap') {
    const state = store.getState();
    // 密码不往页面里带：前端只关心「有没有配过」，改密码时再 POST 一次即可
    const hifiniReady = !!(
      state.settings.hifiniCookie ||
      (state.settings.hifiniUser && state.settings.hifiniPass)
    );
    // 冷启动先悄悄把论坛登录态热起来，别让用户打开 App 后的第一次搜索
    // 卡在登录上被判超时，结果里看不到音乐磁场原唱。
    if (hifiniReady) {
      const hifini = sources.get('hifini');
      if (hifini?.test) hifini.test().catch(() => { /* 预热失败不影响启动 */ });
    }
    return json(res, {
      ...state,
      settings: { ...state.settings, hifiniPass: '', hifiniCookie: '' },
      hifiniReady,
      hifiniCookieMode: !!state.settings.hifiniCookie,
      sources: sources.meta(),
    });
  }

  if (p === '/api/search') {
    const keyword = (q.get('q') || '').trim();
    const type = (q.get('type') || 'song').toLowerCase();
    const limit = Math.min(Number(q.get('limit') || 10), 30);
    if (!keyword) return json(res, { songs: [], items: [], stats: [] });
    if (type === 'playlist' || type === 'album') {
      const ids = (q.get('sources') || '').split(',').filter(Boolean);
      const data = await cached(`col:${type}:${keyword}:${limit}:${ids.join('|')}`, 5 * 60 * 1000, () =>
        searchCollections(keyword, type, limit)
      );
      if (!ids.length) return json(res, data);
      const only = data.items.filter((x) => ids.includes(x.source));
      return json(res, { ...data, items: only, total: only.length });
    }
    const ids = (q.get('sources') || '').split(',').filter(Boolean);
    const result = await aggregate.searchAll(keyword, ids, limit);
    return json(res, result);
  }

  // 专辑曲目
  if (p === '/api/album') {
    const id = q.get('id');
    const source = q.get('source') || 'netease';
    const src = sources.get(source);
    if (!src || !src.getAlbumDetail) return fail(res, '该音源不支持专辑', 400);
    if (!id) return fail(res, '缺少 id', 400);
    const data = await cached(`album:${source}:${id}`, 10 * 60 * 1000, () => src.getAlbumDetail(id));
    return json(res, data);
  }

  if (p === '/api/discover') {
    if (q.get('refresh')) cache.delete('discover');
    const data = await cached('discover', 10 * 60 * 1000, buildDiscover);
    return json(res, data);
  }

  if (p === '/api/charts') {
    const data = await cached('charts', 10 * 60 * 1000, buildCharts);
    return json(res, data);
  }

  // 全部分类（按语种/风格/场景/情感/主题分组），广场页使用
  if (p === '/api/categories') {
    const data = await cached('catalogue', 6 * 60 * 60 * 1000, buildCatalogue);
    return json(res, data);
  }

  // 某个分类下的歌单
  if (p === '/api/category') {
    const cat = q.get('cat');
    const limit = Math.min(Number(q.get('limit') || 24), 60);
    if (!cat) return fail(res, '缺少 cat', 400);
    const netease = sources.get('netease');
    const data = await cached(`cat:${cat}:${limit}`, 10 * 60 * 1000, async () => {
      const playlists = await netease.getCategoryPlaylists(cat, limit, 0);
      return { cat, playlists };
    });
    return json(res, data);
  }

  if (p === '/api/chart') {
    const id = q.get('id');
    const source = q.get('source') || 'netease';
    const src = sources.get(source);
    if (!src || !src.getTopListSongs) return fail(res, '该音源不支持榜单', 400);
    const songs = await cached(`chart-songs:${source}:${id}`, 10 * 60 * 1000, () =>
      src.getTopListSongs(id)
    );
    try {
      await origins.repairPlaylist(`chart:${source}:${id}`, songs || []);
    } catch {
      /* 同上 */
    }
    return json(res, { id, source, songs });
  }

  if (p === '/api/playlist') {
    const id = q.get('id');
    const source = q.get('source') || 'netease';
    const src = sources.get(source);
    if (!src || !src.getPlaylistDetail) return fail(res, '该音源不支持歌单', 400);
    const data = await cached(`pl:${source}:${id}`, 10 * 60 * 1000, () => src.getPlaylistDetail(id));
    // 「未知歌手」补全：按歌名回查原唱信息并缓存，歌单更新后只补变化的曲目
    try {
      await origins.repairPlaylist(`pl:${source}:${id}`, data.songs || []);
    } catch {
      /* 补全失败不影响歌单本身 */
    }
    return json(res, data);
  }

  if (p === '/api/playurl') {
    const song = songFromQuery(q);
    if (!song.source || !song.id) return fail(res, '缺少 source/id', 400);
    const quality = qualityMod.normalizeQuality(q.get('quality'));
    let info = getCachedPlayUrl(song, quality);
    if (!info) {
      info = await aggregate.resolvePlayUrl(song, quality);
      setCachedPlayUrl(song, info, quality);
    }
    return json(res, {
      ...info,
      quality: {
        requested: quality || 'max',
        level: qualityMod.levelOf(info.br, info.type),
        label: qualityMod.labelOf(info.br, info.type),
        br: Number(info.br) || 0,
        type: info.type || '',
      },
      streamUrl: `/api/stream?${q.toString()}`,
    });
  }

  if (p === '/api/lyric') {
    const song = songFromQuery(q);
    const data = await aggregate.resolveLyric(song);
    return json(res, data);
  }

  // 音乐磁场帖子里的百度网盘高音质原文件（返回分享链接 + 提取码，由前端展示）
  if (p === '/api/netdisk') {
    const song = songFromQuery(q);
    if (!song.source || !song.id) return fail(res, '缺少 source/id', 400);
    try {
      const data = await aggregate.resolveNetdisk(song);
      return json(res, { ok: true, ...data });
    } catch (e) {
      return fail(res, e.message || '网盘资源获取失败', 404);
    }
  }

  if (p === '/api/stream') return handleStream(req, res, q);
  if (p === '/api/img') return handleImage(req, res, q);

  // ---- 下载库
  // 安卓端：内核跑在 WebView 里没有文件系统，返回直链信息交给原生层下载，
  // 下载库由前端 localStorage 维护、/api/local-file 由原生拦截播放
  if (p === '/api/download/start' && method === 'POST') {
    const body = await readBody(req);
    if (!body.song?.source || !body.song?.id) return fail(res, '缺少歌曲', 400);
    if (process.env.QIDIAN_ANDROID === '1') {
      const quality = qualityMod.normalizeQuality(body.quality);
      const info = await aggregate.resolvePlayUrl(body.song, quality);
      const folder = body.folderId
        ? store.listFolders('download').find((f) => f.id === body.folderId)
        : null;
      return json(res, {
        native: true,
        url: info.url,
        source: info.source || body.song.source,
        folder: folder ? folder.name : '',
        folderId: folder ? folder.id : '',
        quality: {
          requested: quality || 'max',
          level: qualityMod.levelOf(info.br, info.type),
          label: qualityMod.labelOf(info.br, info.type),
          br: Number(info.br) || 0,
          type: info.type || '',
        },
      });
    }
    return json(res, downloads.start(body.song, body.quality, body.folderId));
  }

  if (p === '/api/download/status') {
    return json(res, { task: downloads.status(q.get('id')) });
  }

  // 音乐磁场：帖子 → 自动回帖解锁 → 百度网盘 → 转存 → 下载原盘
  if (p === '/api/netdisk/download' && method === 'POST') {
    const body = await readBody(req);
    const song = body.song || {};
    if (song.source !== 'hifini' || !song.id) return fail(res, '只有音乐磁场的歌支持网盘原盘下载', 400);
    return json(res, downloads.startNetdisk(song, body.folderId));
  }

  // 百度网盘扫码登录：start → image（二维码）→ poll（等待确认，成功后自动落库）
  if (p === '/api/netdisk/qr/start' && method === 'POST') {
    try {
      const panQr = require('./lib/pan-qr');
      await panQr.start();
      return json(res, { ok: true });
    } catch (e) {
      return fail(res, e.message || '二维码获取失败', 400);
    }
  }

  if (p === '/api/netdisk/qr/image') {
    try {
      const panQr = require('./lib/pan-qr');
      const { data, type } = await panQr.image();
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': data.length,
        'Cache-Control': 'no-store',
      });
      return res.end(data);
    } catch (e) {
      return fail(res, e.message || '二维码图片获取失败', 400);
    }
  }

  if (p === '/api/netdisk/qr/poll') {
    let snap = null;
    try {
      const panQr = require('./lib/pan-qr');
      snap = panQr.poll();
      if (snap.status === 'ok') {
        // 扫码成功：整条 cookie 直接写进设置，下次启动不用再扫
        const cookie = panQr.takeCookie();
        if (cookie) {
          store.updateSettings({ baiduCookie: cookie });
          return json(res, { ...snap, saved: true });
        }
      }
      return json(res, snap);
    } catch (e) {
      return fail(res, e.message || '扫码状态获取失败', 400);
    }
  }

  // 百度网盘设置检查：给设置页「测试」用
  if (p === '/api/netdisk/check' && method === 'POST') {
    const settings = store.getState()?.settings || {};
    try {
      const pan = require('./lib/pan');
      const client = pan.create(settings);
      const info = await client.check();
      return json(res, { ok: true, uk: info.uk, space: '' });
    } catch (e) {
      return fail(res, e.message || '百度网盘连接失败', 400);
    }
  }

  if (p === '/api/download/cancel' && method === 'POST') {
    const body = await readBody(req);
    if (!body.id) return fail(res, '缺少 id', 400);
    return json(res, { task: downloads.cancel(body.id) });
  }

  if (p === '/api/download/retry' && method === 'POST') {
    const body = await readBody(req);
    if (!body.id) return fail(res, '缺少 id', 400);
    const task = downloads.retry(body.id);
    if (!task) return fail(res, '这个任务不能重试', 400);
    return json(res, { task });
  }

  if (p === '/api/downloads') {
    return json(res, {
      downloads: downloads.list(),
      running: downloads.activeTasks(),
      failed: downloads.failedTasks(),
    });
  }

  if (p === '/api/downloads/delete' && method === 'POST') {
    const body = await readBody(req);
    if (!body.id) return fail(res, '缺少 id', 400);
    return json(res, { downloads: downloads.remove(body.id) });
  }

  if (p === '/api/downloads/move' && method === 'POST') {
    const body = await readBody(req);
    if (!body.id) return fail(res, '缺少 id', 400);
    downloads.moveRecord(body.id, body.folderId || '');
    return json(res, { downloads: downloads.list() });
  }

  // ---- 目录（下载库 / 歌单库共用一个接口，靠 kind 区分）
  if (p === '/api/folders') {
    if (method === 'GET') return json(res, { folders: store.getState().folders });
    if (method === 'POST') {
      const body = await readBody(req);
      const kind = body.kind === 'playlist' ? 'playlist' : 'download';
      return json(res, { folder: store.createFolder(kind, body.name), folders: store.getState().folders });
    }
  }

  if (p === '/api/folders/rename' && method === 'POST') {
    const body = await readBody(req);
    const kind = body.kind === 'playlist' ? 'playlist' : 'download';
    const before = store.listFolders(kind).find((f) => f.id === body.id);
    const folder = store.renameFolder(kind, body.id, body.name);
    // 下载目录改名得同步磁盘上的子目录，否则库里叫新名、磁盘还是旧名
    if (kind === 'download' && before) downloads.renameDir(before.name, folder.name);
    return json(res, {
      folder,
      folders: store.getState().folders,
      downloads: kind === 'download' ? store.getDownloads() : undefined,
    });
  }

  if (p === '/api/folders/delete' && method === 'POST') {
    const body = await readBody(req);
    const kind = body.kind === 'playlist' ? 'playlist' : 'download';
    store.deleteFolder(kind, body.id);
    return json(res, {
      ok: true,
      folders: store.getState().folders,
      downloads: store.getDownloads(),
      playlists: store.getState().playlists,
    });
  }

  // 本地已下载文件流式播放（支持 Range）
  if (p === '/api/local-file') return handleLocalFile(req, res, q);

  // ---- 本地乐库
  if (p === '/api/like' && method === 'POST') {
    const body = await readBody(req);
    if (!body.song) return fail(res, '缺少歌曲', 400);
    return json(res, store.toggleLike(body.song));
  }

  if (p === '/api/recent' && method === 'POST') {
    const body = await readBody(req);
    if (!body.song) return fail(res, '缺少歌曲', 400);
    return json(res, { recent: store.pushRecent(body.song) });
  }

  // ---- 搜索历史
  if (p === '/api/search/history') {
    if (method === 'GET') return json(res, { history: store.getState().history });
    if (method === 'POST') {
      const body = await readBody(req);
      return json(res, { history: store.pushSearchHistory(body.q) });
    }
    if (method === 'DELETE') {
      const body = await readBody(req);
      const history = body.q
        ? store.removeSearchHistory(body.q)
        : store.clearSearchHistory();
      return json(res, { history });
    }
  }

  if (p === '/api/settings' && method === 'POST') {
    const body = await readBody(req);
    if (body && typeof body.hifiniCookie === 'string') {
      // 只留 name=value; 形式，避免用户连 "Cookie:" 前缀一起粘进来
      body.hifiniCookie = body.hifiniCookie
        .replace(/^\s*cookie\s*:\s*/i, '')
        .replace(/[\r\n]+/g, ' ')
        .trim();
    }
    if (body && typeof body.baiduCookie === 'string') {
      // 百度网盘要整条 cookie（BDUSS + STOKEN），同样只留 name=value; 形式
      body.baiduCookie = body.baiduCookie
        .replace(/^\s*cookie\s*:\s*/i, '')
        .replace(/[\r\n]+/g, ' ')
        .trim();
    }
    const settings = store.updateSettings(body || {});
    if (Object.prototype.hasOwnProperty.call(body || {}, 'hifiniUser') ||
        Object.prototype.hasOwnProperty.call(body || {}, 'hifiniPass') ||
        Object.prototype.hasOwnProperty.call(body || {}, 'hifiniCookie') ||
        Object.prototype.hasOwnProperty.call(body || {}, 'hifiniUrl')) {
      const hifini = sources.get('hifini');
      if (hifini?.resetSession) hifini.resetSession();
    }
    return json(res, {
      settings: { ...settings, hifiniPass: '', hifiniCookie: '' },
      hifiniReady: !!(settings.hifiniCookie || (settings.hifiniUser && settings.hifiniPass)),
      hifiniCookieMode: !!settings.hifiniCookie,
    });
  }

  if (p === '/api/hifini/test' && method === 'POST') {
    const hifini = sources.get('hifini');
    try {
      const info = await hifini.test();
      return json(res, info);
    } catch (e) {
      return fail(res, e.message || '音乐磁场连接失败', 400);
    }
  }

  // ---- 增强音源（洛雪脚本，只提供取流，不参与搜索）
  if (p === '/api/lx') {
    return json(res, { sources: lxSources.status() });
  }

  if (p === '/api/lx/toggle' && method === 'POST') {
    const body = await readBody(req);
    if (!body?.id) return fail(res, '缺少音源 id', 400);
    lxSources.setEnabled(body.id, body.enabled !== false);
    return json(res, { sources: lxSources.status() });
  }

  if (p === '/api/playlists' && method === 'POST') {
    const body = await readBody(req);
    return json(res, { playlist: store.createPlaylist(body.name, body.folderId || '') });
  }

  if (p.startsWith('/api/playlists/') && method === 'POST') {
    const [, , , id, action] = p.split('/');
    const body = await readBody(req);
    if (action === 'add') return json(res, { playlist: store.addToPlaylist(id, body.songs || []) });
    if (action === 'remove')
      return json(res, { playlist: store.removeFromPlaylist(id, body.song) });
    if (action === 'move')
      return json(res, { playlist: store.setPlaylistFolder(id, body.folderId || '') });
    if (action === 'rename') return json(res, { playlist: store.renamePlaylist(id, body.name) });
    return fail(res, '未知操作', 404);
  }

  if (p.startsWith('/api/playlists/') && method === 'DELETE') {
    const id = p.split('/')[3];
    store.deletePlaylist(id);
    return json(res, { ok: true });
  }

  // ---- 静态资源
  if (p === '/' || p === '/index.html') {
    return serveFile(res, path.join(WEB_DIR, 'index.html'));
  }
  if (p.startsWith('/')) {
    const filePath = path.join(WEB_DIR, decodeURIComponent(p));
    if (filePath.startsWith(WEB_DIR) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      return serveFile(res, filePath);
    }
  }

  fail(res, 'Not Found', 404);
}

function serveFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const data = fs.readFileSync(filePath);
  // 静态资源不缓存：应用升级后旧的 js/css 不能继续从 Chromium 磁盘缓存里被命中
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

const server = http.createServer((req, res) => {
  // 桌面端默认只收本机；serve:lan 下放开局域网 / 公网设备
  if (!ALLOW_REMOTE) {
    const remote = req.socket.remoteAddress || '';
    if (!/^(127\.|::1|::ffff:127\.)/.test(remote)) {
      res.writeHead(403).end('forbidden');
      return;
    }
  }
  route(req, res).catch((err) => {
    if (!res.headersSent) fail(res, err);
    else res.end();
  });
});

/** 列出本机可被引用的局域网 IPv4，方便在手机上填地址 */
function lanAddresses() {
  const os = require('os');
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) out.push(i.address);
    }
  }
  return out;
}

// 增强音源后台预热：脚本要先在沙箱里跑一遍才知道各自支持哪些平台，
// 放到首次换源时才做会让用户多等几百毫秒
lxSources.warmup().catch(() => {});

// 桌面 / 安卓内嵌运行时直接调用 route()，不监听任何端口。
// 只有显式起服务（npm run serve、serve:lan）时才会 listen。
const NO_LISTEN = process.env.QIDIAN_NO_LISTEN === '1';

if (!NO_LISTEN) {
  server.listen(PORT, HOST, () => {
    const local = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST;
    console.log(`[奇点音乐] 服务已启动 → http://${local}:${PORT}`);
    if (ALLOW_REMOTE) {
      for (const ip of lanAddresses()) {
        console.log(`[奇点音乐] 局域网可填 → http://${ip}:${PORT}`);
      }
      console.log('[奇点音乐] 已开放远程访问：请仅在可信网络中使用，勿直接暴露公网');
    }
    console.log(`[奇点音乐] 数据目录 → ${store.DATA_DIR}`);
  });
}

module.exports = { server, PORT, HOST, ALLOW_REMOTE, route, NO_LISTEN };

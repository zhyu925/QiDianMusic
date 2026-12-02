'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

function resolveDataDir() {
  if (process.env.QIDIAN_DATA_DIR) return process.env.QIDIAN_DATA_DIR;
  if (process.env.KAIDUAN_DATA_DIR) return process.env.KAIDUAN_DATA_DIR;
  const base =
    process.platform === 'win32'
      ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'))
      : path.join(os.homedir(), '.config');
  return path.join(base, 'qidian-music');
}

const DATA_DIR = resolveDataDir();
const FILE = path.join(DATA_DIR, 'library.json');

const DEFAULTS = {
  settings: {
    theme: 'light',
    volume: 0.7,
    playMode: 'list', // list | single | shuffle
    autoSwitchSource: true,
    lyricFontSize: 22,
    playerTheme: 'vinyl',
    // 「上次选过的目录」：直接点按钮不选目录时落到这里。'' = 根目录
    lastDownloadFolder: '',
    lastPlaylistId: '',
    // 音乐磁场（HiFiNi）论坛音源：站点 + 账号，只用于搜索/试听，不自动回帖
    hifiniUrl: 'https://www.hifini.com.cn',
    hifiniUser: '',
    hifiniPass: '',
    // 站点加滑块验证后脚本登录过不去，这里存浏览器登录后的 Cookie，优先用它
    hifiniCookie: '',
    // 和 Cookie 配套的浏览器 UA：站点的 guard Cookie 与 UA 绑定，换 UA 会被打回滑块页
    hifiniUA: '',
    // 锁帖「回复可见」时自动回帖的正文（一次回帖会消耗站点金币）
    hifiniReplyText: '感谢分享，辛苦了！',
    // 百度网盘：整条 cookie（BDUSS + STOKEN）才能转存 / 取直链
    baiduCookie: '',
    // 转存目标目录（自己网盘里的路径）
    baiduSavePath: '/我的音乐/奇点音乐',
  },
  liked: [],
  playlists: [
    { id: 'pl_default', name: '我喜欢的音乐', cover: '', songs: [], builtin: true },
  ],
  // 目录：只做分组，不存歌。下载目录还兼作磁盘子目录名
  downloadFolders: [],
  playlistFolders: [],
  recent: [],
  history: [],
  downloads: [],
};

/** kind → 存储键，调用方只用 'download' / 'playlist' */
const FOLDER_KEY = { download: 'downloadFolders', playlist: 'playlistFolders' };

let cache = null;

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function load() {
  if (cache) return cache;
  ensureDir();
  if (fs.existsSync(FILE)) {
    try {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      cache = {
        ...DEFAULTS,
        ...raw,
        settings: { ...DEFAULTS.settings, ...(raw.settings || {}) },
        liked: Array.isArray(raw.liked) ? raw.liked : [],
        // 旧数据没有 folderId，统一补成 ''（根），后面的分组逻辑就不用到处判 undefined
        playlists: (Array.isArray(raw.playlists) && raw.playlists.length ? raw.playlists : DEFAULTS.playlists).map(
          (p) => ({ ...p, folderId: p.folderId || '' })
        ),
        downloadFolders: Array.isArray(raw.downloadFolders) ? raw.downloadFolders : [],
        playlistFolders: Array.isArray(raw.playlistFolders) ? raw.playlistFolders : [],
        recent: Array.isArray(raw.recent) ? raw.recent : [],
        history: Array.isArray(raw.history) ? raw.history : [],
        downloads: (Array.isArray(raw.downloads) ? raw.downloads : []).map((d) => ({
          ...d,
          folderId: d.folderId || '',
        })),
      };
      return cache;
    } catch {
      /* 损坏则重建 */
    }
  }
  cache = JSON.parse(JSON.stringify(DEFAULTS));
  save();
  return cache;
}

function save() {
  ensureDir();
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

function songKey(song) {
  return `${song.source}:${song.id}`;
}

function getState() {
  const db = load();
  return {
    settings: db.settings,
    liked: db.liked,
    playlists: db.playlists.map((p) => ({ ...p, folderId: p.folderId || '', songs: p.songs || [] })),
    folders: {
      download: (db.downloadFolders || []).map((f) => ({ ...f })),
      playlist: (db.playlistFolders || []).map((f) => ({ ...f })),
    },
    recent: db.recent,
    history: db.history,
  };
}

function updateSettings(patch) {
  const db = load();
  db.settings = { ...db.settings, ...patch };
  save();
  return db.settings;
}

function toggleLike(song) {
  const db = load();
  const key = songKey(song);
  const idx = db.liked.findIndex((s) => songKey(s) === key);
  let liked;
  if (idx >= 0) {
    db.liked.splice(idx, 1);
    liked = false;
  } else {
    db.liked.unshift({ ...song, likedAt: Date.now() });
    liked = true;
  }
  save();
  return { liked, count: db.liked.length };
}

function pushRecent(song) {
  const db = load();
  const key = songKey(song);
  db.recent = [song, ...db.recent.filter((s) => songKey(s) !== key)].slice(0, 60);
  save();
  return db.recent;
}

/* ------------------------------ 搜索历史 ------------------------------ */
function pushSearchHistory(keyword) {
  const db = load();
  const q = String(keyword || '').trim();
  if (!q) return db.history;
  db.history = [q, ...db.history.filter((x) => x !== q)].slice(0, 20);
  save();
  return db.history;
}

function removeSearchHistory(keyword) {
  const db = load();
  db.history = db.history.filter((x) => x !== keyword);
  save();
  return db.history;
}

function clearSearchHistory() {
  const db = load();
  db.history = [];
  save();
  return db.history;
}

/* ------------------------------ 目录 ------------------------------ */
// kind='download' 管下载库的目录，kind='playlist' 管歌单库的目录。
// 两边都是「只分组、不装东西」：真身分别是 downloads 记录和 playlists。

function folderKey(kind) {
  const key = FOLDER_KEY[kind];
  if (!key) throw new Error('未知目录类型');
  return key;
}

function listFolders(kind) {
  const db = load();
  return (db[folderKey(kind)] || []).map((f) => ({ ...f }));
}

function createFolder(kind, name) {
  const key = folderKey(kind);
  const db = load();
  const nm = String(name == null ? '' : name).trim().slice(0, 40) || '新建文件夹';
  db[key] = db[key] || [];
  if (db[key].some((f) => f.name === nm)) throw new Error('已有同名文件夹');
  const f = {
    id: 'fd_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    name: nm,
    createdAt: Date.now(),
  };
  db[key].push(f);
  save();
  return f;
}

function renameFolder(kind, id, name) {
  const key = folderKey(kind);
  const db = load();
  const f = (db[key] || []).find((x) => x.id === id);
  if (!f) throw new Error('文件夹不存在');
  const nm = String(name || '').trim().slice(0, 40);
  if (!nm) throw new Error('名称不能为空');
  if (db[key].some((x) => x.id !== id && x.name === nm)) throw new Error('已有同名文件夹');
  f.name = nm;
  save();
  return f;
}

/** 删目录只解散分组：里面的歌 / 歌单退回根目录，不丢数据 */
function deleteFolder(kind, id) {
  const key = folderKey(kind);
  const db = load();
  db[key] = (db[key] || []).filter((f) => f.id !== id);
  if (kind === 'download') {
    db.downloads = (db.downloads || []).map((d) => (d.folderId === id ? { ...d, folderId: '' } : d));
    if (db.settings.lastDownloadFolder === id) db.settings.lastDownloadFolder = '';
  } else {
    db.playlists = (db.playlists || []).map((p) => (p.folderId === id ? { ...p, folderId: '' } : p));
  }
  save();
  return true;
}

function moveDownload(id, folderId) {
  const db = load();
  const rec = (db.downloads || []).find((d) => d.id === id);
  if (!rec) throw new Error('下载记录不存在');
  rec.folderId = folderId || '';
  save();
  return rec;
}

function setPlaylistFolder(id, folderId) {
  const db = load();
  const pl = db.playlists.find((p) => p.id === id);
  if (!pl) throw new Error('歌单不存在');
  pl.folderId = folderId || '';
  save();
  return pl;
}

function createPlaylist(name, folderId) {
  const db = load();
  const id = 'pl_' + Date.now().toString(36);
  const pl = { id, name: name || '新建歌单', cover: '', songs: [], folderId: folderId || '' };
  db.playlists.push(pl);
  save();
  return pl;
}

function renamePlaylist(id, name) {
  const db = load();
  const pl = db.playlists.find((p) => p.id === id);
  if (!pl) throw new Error('歌单不存在');
  if (pl.builtin) throw new Error('内置歌单不可重命名');
  const nm = String(name || '').trim().slice(0, 40);
  if (!nm) throw new Error('名称不能为空');
  // 同名只需在同一个文件夹范围里唯一，和资源管理器一致
  const scope = (p) => (p.folderId || '') === (pl.folderId || '');
  if (db.playlists.some((p) => p.id !== id && scope(p) && p.name === nm)) throw new Error('同一文件夹里已有同名歌单');
  pl.name = nm;
  save();
  return pl;
}

function deletePlaylist(id) {
  const db = load();
  const idx = db.playlists.findIndex((p) => p.id === id);
  if (idx < 0) return false;
  if (db.playlists[idx].builtin) throw new Error('内置歌单不可删除');
  const gone = db.playlists[idx].id;
  db.playlists.splice(idx, 1);
  if (db.settings.lastPlaylistId === gone) db.settings.lastPlaylistId = '';
  save();
  return true;
}

function addToPlaylist(id, songs) {
  const db = load();
  const pl = db.playlists.find((p) => p.id === id);
  if (!pl) throw new Error('歌单不存在');
  pl.songs = pl.songs || [];
  for (const s of songs) {
    if (!pl.songs.some((x) => songKey(x) === songKey(s))) pl.songs.push(s);
  }
  if (!pl.cover && pl.songs[0]?.cover) pl.cover = pl.songs[0].cover;
  save();
  return pl;
}

function removeFromPlaylist(id, song) {
  const db = load();
  const pl = db.playlists.find((p) => p.id === id);
  if (!pl) throw new Error('歌单不存在');
  const key = songKey(song);
  pl.songs = (pl.songs || []).filter((x) => songKey(x) !== key);
  save();
  return pl;
}

/* ------------------------------ 下载库 ------------------------------ */
// 记录结构：{ id, song, quality, br, type, size, file, time }
// file 是 downloads/ 下的相对文件名；安卓端由前端 localStorage 自己维护，不走这里

function getDownloads() {
  return load().downloads || [];
}

function addDownload(rec) {
  const st = load();
  st.downloads = st.downloads || [];
  // 同一首歌同一档位只保留一条
  const id = `${songKey(rec.song)}:${rec.quality || 'max'}`;
  st.downloads = st.downloads.filter((d) => d.id !== id);
  st.downloads.unshift({ ...rec, folderId: rec.folderId || '', id });
  save();
  return st.downloads;
}

function removeDownload(id) {
  const st = load();
  st.downloads = (st.downloads || []).filter((d) => d.id !== id);
  save();
  return st.downloads;
}

/** 逐条改写下载记录（目录改名时批量改 file 相对路径用） */
function updateDownloads(fn) {
  const st = load();
  st.downloads = (st.downloads || []).map(fn);
  save();
  return st.downloads;
}

module.exports = {
  DATA_DIR,
  getState,
  updateSettings,
  toggleLike,
  pushRecent,
  pushSearchHistory,
  removeSearchHistory,
  clearSearchHistory,
  createPlaylist,
  renamePlaylist,
  deletePlaylist,
  addToPlaylist,
  removeFromPlaylist,
  listFolders,
  createFolder,
  renameFolder,
  deleteFolder,
  moveDownload,
  setPlaylistFolder,
  songKey,
  getDownloads,
  addDownload,
  removeDownload,
  updateDownloads,
};


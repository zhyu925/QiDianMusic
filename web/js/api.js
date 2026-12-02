'use strict';

/** 与本地后端通信的极薄封装 */
const API = (() => {
  async function get(path, params) {
    const url = new URL(path, location.href);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
      }
    }
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `请求失败 ${res.status}`);
    return data;
  }

  async function send(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `请求失败 ${res.status}`);
    return data;
  }

  async function del(path, body) {
    const res = await fetch(path, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || `请求失败 ${res.status}`);
    return data;
  }

  /** 把 song 对象压平成 query，供取流/歌词接口使用 */
  function songParams(song) {
    return {
      source: song.source,
      id: song.id,
      name: song.name,
      artist: song.artist,
      album: song.album,
      duration: song.duration,
      cover: song.cover,
      extra: song.extra ? JSON.stringify(song.extra) : undefined,
    };
  }

  /* ------------------------------ 音质偏好 ------------------------------
   * 'max' = 最高（默认）：各源按能力从高往低自动降级；
   * 具体档位见 server/lib/quality.js：hires / lossless / high / standard */
  function qualityPref() {
    try {
      return localStorage.getItem('qd_quality') || 'max';
    } catch {
      return 'max';
    }
  }
  function setQualityPref(q) {
    try {
      localStorage.setItem('qd_quality', q || 'max');
    } catch {
      /* ignore */
    }
  }

  /* ------------------------------ 环境判定 ------------------------------
   * 安卓 APK 里由 MainActivity 注入 QidianNative 桥；
   * 下载文件、播放本地文件都走原生，桌面端走内核 fs */
  function isAndroid() {
    return typeof window.QidianNative !== 'undefined';
  }

  /* ------------------------ 安卓下载库（localStorage） ------------------ */
  const ANDROID_DL_KEY = 'qd_downloads';
  function androidDownloads() {
    try {
      return JSON.parse(localStorage.getItem(ANDROID_DL_KEY) || '[]');
    } catch {
      return [];
    }
  }
  function androidAddDownload(rec) {
    const list = androidDownloads().filter((d) => d.id !== rec.id);
    list.unshift(rec);
    try {
      localStorage.setItem(ANDROID_DL_KEY, JSON.stringify(list));
    } catch {
      /* ignore */
    }
  }
  function androidRemoveDownload(id) {
    const list = androidDownloads().filter((d) => d.id !== id);
    try {
      localStorage.setItem(ANDROID_DL_KEY, JSON.stringify(list));
    } catch {
      /* ignore */
    }
    return list;
  }

  /* ------------------------------ 下载 ------------------------------ */
  // 必须在 IIFE 内声明成函数，下面的 startDownload 才能直接调用；
  // 只挂在返回对象上时作用域里拿不到（会抛 downloadStart is not defined）
  function downloadStart(song, quality, folderId) {
    return send('/api/download/start', { song, quality: quality || qualityPref(), folderId: folderId || '' });
  }

  return {
    /* 音质 */
    qualityPref,
    setQualityPref,

    bootstrap: () => get('/api/bootstrap'),
    search: (q, sources, limit, type) => get('/api/search', { q, sources: sources?.join(','), limit, type }),
    discover: (refresh) => get('/api/discover', refresh ? { refresh: '1' } : undefined),
    charts: () => get('/api/charts'),
    categories: () => get('/api/categories'),
    category: (cat, limit) => get('/api/category', { cat, limit }),
    playurl: (song) => get('/api/playurl', { ...songParams(song), quality: qualityPref() }),
    chartSongs: (id, source) => get('/api/chart', { id, source }),
    playlist: (id, source) => get('/api/playlist', { id, source }),
    album: (id, source) => get('/api/album', { id, source }),
    lyric: (song) => get('/api/lyric', songParams(song)),
    like: (song) => send('/api/like', { song }),
    recent: (song) => send('/api/recent', { song }),
    searchHistory: () => get('/api/search/history'),
    pushSearchHistory: (q) => send('/api/search/history', { q }),
    removeSearchHistory: (q) => del('/api/search/history', { q }),
    clearSearchHistory: () => del('/api/search/history', {}),
    settings: (patch) => send('/api/settings', patch),
    hifiniTest: () => send('/api/hifini/test', {}),
    // 音乐磁场原盘：自动回帖解锁 + 百度网盘转存下载
    netdiskDownload: (song) => send('/api/netdisk/download', { song }),
    netdiskCheck: () => send('/api/netdisk/check', {}),
    // 扫码登录：start 拿二维码，poll 等手机确认（成功后后端自己存 cookie）
    netdiskQrStart: () => send('/api/netdisk/qr/start', {}),
    netdiskQrPoll: () => get('/api/netdisk/qr/poll'),

    /* 增强音源（洛雪脚本，只做取流兜底） */
    lxSources: () => get('/api/lx'),
    lxToggle: (id, enabled) => send('/api/lx/toggle', { id, enabled }),


    createPlaylist: (name, folderId) => send('/api/playlists', { name, folderId: folderId || '' }),
    addToPlaylist: (id, songs) => send(`/api/playlists/${id}/add`, { songs }),
    removeFromPlaylist: (id, song) => send(`/api/playlists/${id}/remove`, { song }),
    movePlaylist: (id, folderId) => send(`/api/playlists/${id}/move`, { folderId: folderId || '' }),
    renamePlaylist: (id, name) => send(`/api/playlists/${id}/rename`, { name }),
    deletePlaylist: (id) => del(`/api/playlists/${id}`),

    /* 目录（kind: 'download' | 'playlist'） */
    folders: () => get('/api/folders'),
    createFolder: (kind, name) => send('/api/folders', { kind, name }),
    renameFolder: (kind, id, name) => send('/api/folders/rename', { kind, id, name }),
    deleteFolder: (kind, id) => send('/api/folders/delete', { kind, id }),
    moveDownload(id, folderId) {
      if (isAndroid()) {
        // 安卓的文件路径由 MediaStore 管，挪动只改库内分组（文件留在原处）
        const list = androidDownloads().map((d) =>
          d.id === id ? { ...d, folderId: folderId || '' } : d
        );
        try {
          localStorage.setItem(ANDROID_DL_KEY, JSON.stringify(list));
        } catch {
          /* ignore */
        }
        return Promise.resolve({ downloads: list });
      }
      return send('/api/downloads/move', { id, folderId: folderId || '' });
    },

    /* 下载 */
    isAndroid,
    androidDownloads,
    androidAddDownload,
    androidRemoveDownload,
    downloadStart,
    downloadStatus: (id) => get('/api/download/status', { id }),
    downloadCancel: (id) => send('/api/download/cancel', { id }),
    downloadRetry: (id) => send('/api/download/retry', { id }),
    downloads() {
      if (isAndroid()) return Promise.resolve({ downloads: androidDownloads(), running: [] });
      return get('/api/downloads');
    },
    downloadsDelete(id) {
      if (isAndroid()) {
        // 原生层删除文件（带 uri 才找得到）
        const rec = androidDownloads().find((d) => d.id === id);
        try {
          window.QidianNative.deleteDownload(rec?.uri || '');
        } catch {
          /* ignore */
        }
        return Promise.resolve({ downloads: androidRemoveDownload(id) });
      }
      return send('/api/downloads/delete', { id });
    },
    /** 已下载文件的播放地址 */
    localUrl(rec) {
      if (isAndroid()) return `/api/local-file?uri=${encodeURIComponent(rec.uri || '')}`;
      return `/api/local-file?name=${encodeURIComponent(rec.file || '')}`;
    },

    /** 发起下载：安卓走原生桥（返回 taskId 轮询），桌面走内核任务 */
    async startDownload(song, folderId) {
      const r = await downloadStart(song, null, folderId);
      if (!r.native) return { desktop: true, taskId: r.id, quality: r.quality, folder: r.folder || '' };
      // 安卓：原生下载，完成后由 Java 回调 __qdNativeDone 通知页面补记录
      const quality = r.quality || {};
      const rec = {
        id: `${song.source}:${song.id}:${quality.requested || 'max'}`,
        song,
        quality: quality.level || 'high',
        label: quality.label || '',
        br: quality.br || 0,
        type: quality.type || '',
        size: 0,
        uri: '',
        folderId: r.folderId || '',
        folder: r.folder || '',
        time: Date.now(),
      };
      const taskId = window.QidianNative.download(
        r.url,
        r.source || song.source,
        `${(song.artist || '未知歌手')} - ${(song.name || song.id)}${quality.label ? ' ' + quality.label : ''}`.replace(/[\\/:*?"<>|]/g, '_'),
        quality.type || 'mp3',
        JSON.stringify(rec),
        r.folder || ''
      );
      return { desktop: false, taskId, rec };
    },

    streamUrl(song) {
      const u = new URL('/api/stream', location.href);
      for (const [k, v] of Object.entries(songParams(song))) {
        if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
      }
      u.searchParams.set('quality', qualityPref());
      return u.toString();
    },
    imgUrl(url, source) {
      if (!url) return '';
      // iOS 的 WKWebView 对 http 图片偶发被 ATS 拦成空白（安卓/桌面不受影响）。
      // iOS 构建会写入 window.QIDIAN_BUILD，这里只对 iOS 把图床地址升到 https，
      // 网易 / QQ / 酷狗 / 咪咕的图床都支持 https。
      let target = url;
      if (window.QIDIAN_BUILD && /^http:\/\//i.test(target)) {
        target = target.replace(/^http:\/\//i, 'https://');
      }
      const u = new URL('/api/img', location.href);
      u.searchParams.set('url', target);
      if (source) u.searchParams.set('source', source);
      return u.toString();
    },
  };
})();

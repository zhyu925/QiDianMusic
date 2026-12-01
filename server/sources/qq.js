'use strict';

/**
 * QQ 音乐音源
 * 搜索: /soso/fcgi-bin/search_for_qq_cp
 * 取流: music.vkey.GetVkey / UrlGetVkey（文件名前缀决定音质）
 * 歌词: fcg_query_lyric_new.fcg（返回 LRC）
 */

const { getJSON, getText, postJSON } = require('../lib/http');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const REFERER = 'https://y.qq.com/';

const COVER = (albumMid) =>
  albumMid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albumMid}.jpg` : '';

function stripHtml(s) {
  return String(s || '')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}

async function search(keyword, limit = 12) {
  const url =
    'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp' +
    `?w=${encodeURIComponent(keyword)}&format=json&p=1&n=${limit}`;
  const { data } = await getJSON(url, {
    headers: { 'User-Agent': UA, Referer: REFERER },
    chinaIP: true,
    timeout: 25000,
  });

  const list = data?.data?.song?.list || [];
  return list.slice(0, limit).map((it) => {
    const artist = (it.singer || []).map((s) => s.name).join('、');
    let size = it.size128 || 0;
    let bitrate = 128;
    if (it.sizeflac > 0) {
      size = it.sizeflac;
      bitrate = 800;
    } else if (it.size320 > 0) {
      size = it.size320;
      bitrate = 320;
    }
    return {
      id: it.songmid,
      source: 'qq',
      name: stripHtml(it.songname),
      artist,
      album: stripHtml(it.albumname),
      albumId: it.albummid || '',
      duration: it.interval || 0,
      size,
      bitrate,
      cover: COVER(it.albummid),
      link: `https://y.qq.com/n/ryqq/songDetail/${it.songmid}`,
      isVip: it.pay?.payplay === 1,
      extra: { songmid: it.songmid, songId: String(it.songid || '') },
    };
  });
}

// 与其它音源统一签名 getPlayUrl(song, quality)：
// 以前写成 (song, cookie)，调用方传进来的档位直接被当成了 Cookie 头
async function getPlayUrl(song, quality = '') {
  const mid = song?.extra?.songmid || song?.id;
  if (!mid) throw new Error('缺少 QQ songmid');

  const guid = String(Math.floor(Math.random() * 9000000000) + 1000000000);
  // 从高到低请求音质，取第一个有 purl 的：M800=320k / M500=128k / C400=m4a
  const q = typeof quality === 'string' ? quality : '';
  const all = [
    ['M800', 'mp3'],
    ['M500', 'mp3'],
    ['C400', 'm4a'],
  ];
  const specs = q === 'standard' ? all.slice(1) : all;
  const filenames = specs.map(([p, ext]) => `${p}${mid}${mid}.${ext}`);

  const payload = {
    comm: {
      cv: 4747474,
      ct: 24,
      format: 'json',
      inCharset: 'utf-8',
      outCharset: 'utf-8',
      notice: 0,
      platform: 'yqq.json',
      needNewCode: 1,
      uin: 0,
    },
    req_1: {
      module: 'music.vkey.GetVkey',
      method: 'UrlGetVkey',
      param: {
        guid,
        songmid: filenames.map(() => mid),
        songtype: filenames.map(() => 0),
        uin: '0',
        loginflag: 1,
        platform: '20',
        filename: filenames,
      },
    },
  };

  const { data } = await postJSON('https://u.y.qq.com/cgi-bin/musicu.fcg', payload, {
    headers: { 'User-Agent': UA, Referer: REFERER },
    chinaIP: true,
    timeout: 25000,
  });

  const infos = data?.req_1?.data?.midurlinfo || [];
  for (const name of filenames) {
    const hit = infos.find((i) => i.filename === name && i.purl);
    if (hit) {
      return {
        url: `https://ws.stream.qqmusic.qq.com/${hit.purl}`,
        type: name.endsWith('m4a') ? 'm4a' : 'mp3',
        br: name.startsWith('M800') ? 320000 : 128000,
      };
    }
  }
  throw new Error('该歌曲在 QQ 音乐无版权 or 需要会员');
}

async function getLyric(song) {
  const mid = song?.extra?.songmid || song?.id;
  const url = `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${mid}&format=json&nobase64=1&g_tk=5381`;
  const { data } = await getJSON(url, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/portal/player.html' },
    chinaIP: true,
    timeout: 25000,
  });
  return { lrc: stripHtml(data?.lyric || ''), tlyric: stripHtml(data?.trans || '') };
}

async function getPlaylistDetail(id) {
  const url = `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&new_format=1&disstid=${id}&format=json`;
  const { data } = await getJSON(url, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
    chinaIP: true,
    timeout: 25000,
  });
  const cd = (data?.cdlist || [])[0];
  if (!cd) throw new Error('歌单不存在');
  const songs = (cd.songlist || []).map((it, i) => ({
    id: it.songmid || it.mid,
    source: 'qq',
    // new_format=1 时歌名在 name/title 里，songname 只在老格式存在
    name: stripHtml(it.songname || it.name || it.title || ''),
    artist: Array.isArray(it.singer)
      ? it.singer.map((s) => s.name).join('、')
      : stripHtml(it.singer_name || it.singername || ''),
    album: stripHtml(it.albumname || it.album?.name || ''),
    albumId: it.albummid || it.album?.mid || '',
    duration: it.interval || 0,
    cover: COVER(it.albummid || it.album?.mid),
    link: `https://y.qq.com/n/ryqq/songDetail/${it.songmid || it.mid}`,
    rank: i + 1,
    extra: { songmid: it.songmid || it.mid, songId: String(it.songid || '') },
  }));
  return {
    playlist: {
      id: String(id),
      source: 'qq',
      name: cd.dissname,
      cover: cd.logo || '',
      trackCount: songs.length,
      playCount: cd.visitnum || 0,
      creator: cd.nickname || '',
      description: stripHtml(cd.desc || ''),
      link: `https://y.qq.com/n/ryqq/playlist/${id}`,
    },
    songs,
  };
}

/** QQ 排行榜目录（热歌榜 26 / 新歌榜 27 / 飙升榜 62 ...） */
const QQ_TOPLISTS = [
  { id: '26', name: '热歌榜', updateFrequency: '每天更新' },
  { id: '62', name: '飙升榜', updateFrequency: '每天更新' },
  { id: '27', name: '新歌榜', updateFrequency: '每天更新' },
  { id: '4', name: '流行指数榜', updateFrequency: '每天更新' },
  { id: '58', name: 'MV榜', updateFrequency: '每天更新' },
];

async function getTopLists() {
  return QQ_TOPLISTS.map((t) => ({
    ...t,
    source: 'qq',
    cover: '',
    description: '',
    trackCount: 0,
    playCount: 0,
    link: `https://y.qq.com/n/ryqq/toplist/${t.id}`,
  }));
}

async function getTopListSongs(id) {
  const url = `https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?topid=${id}&format=json&page=detail&type=top&song_begin=0&song_num=100&g_tk=5381`;
  const { data } = await getJSON(url, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
    chinaIP: true,
    timeout: 25000,
  });
  const list = data?.songlist || [];
  return list.map((entry, i) => {
    const it = entry.data || entry;
    return {
      id: it.songmid,
      source: 'qq',
      name: stripHtml(it.songname),
      artist: (it.singer || []).map((s) => s.name).join('、'),
      album: stripHtml(it.albumname),
      albumId: it.albummid || '',
      duration: it.interval || 0,
      cover: COVER(it.albummid),
      link: `https://y.qq.com/n/ryqq/songDetail/${it.songmid}`,
      rank: i + 1,
      extra: { songmid: it.songmid, songId: String(it.songid || '') },
    };
  });
}

/** 歌单搜索：client_music_search_songlist */
async function searchPlaylists(keyword, limit = 12) {
  const url =
    'https://c.y.qq.com/soso/fcgi-bin/client_music_search_songlist' +
    `?query=${encodeURIComponent(keyword)}&page_no=0&num_per_page=${limit}` +
    '&format=json&remoteplace=txt.yqq.playlist&flag_qc=0';
  const { data } = await getJSON(url, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/portal/search.html' },
    chinaIP: true,
    timeout: 25000,
  });
  return (data?.data?.list || []).map((it) => ({
    id: String(it.dissid),
    source: 'qq',
    kind: 'playlist',
    name: stripHtml(it.dissname),
    cover: String(it.imgurl || '').replace(/^http:\/\//, 'https://'),
    trackCount: it.song_count || 0,
    playCount: it.listennum || 0,
    creator: stripHtml(it.creator?.name || ''),
    description: stripHtml(it.introduction || ''),
    link: `https://y.qq.com/n/ryqq/playlist/${it.dissid}`,
  }));
}

/** 专辑搜索：search_for_qq_cp t=8 */
async function searchAlbums(keyword, limit = 12) {
  const url =
    'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp' +
    `?w=${encodeURIComponent(keyword)}&format=json&p=1&n=${limit}&t=8`;
  const { data } = await getJSON(url, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/portal/search.html' },
    chinaIP: true,
    timeout: 25000,
  });
  return (data?.data?.album?.list || []).map((it) => ({
    id: it.albumMID,
    source: 'qq',
    kind: 'album',
    name: stripHtml(it.albumName),
    cover: COVER(it.albumMID),
    trackCount: 0,
    creator: stripHtml(it.singerName),
    artist: stripHtml(it.singerName),
    publishTime: it.publicTime || '',
    link: `https://y.qq.com/n/ryqq/albumDetail/${it.albumMID}`,
  }));
}

/** 专辑曲目：fcg_v8_album_info_cp */
async function getAlbumDetail(albumMid) {
  const url =
    'https://c.y.qq.com/v8/fcg-bin/fcg_v8_album_info_cp.fcg' +
    `?albummid=${encodeURIComponent(albumMid)}&format=json&g_tk=5381`;
  const { data } = await getJSON(url, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' },
    chinaIP: true,
    timeout: 25000,
  });
  if (!data || data.code !== 0 || !data.data) throw new Error('QQ 专辑不存在或已下架');
  const a = data.data;
  const songs = (a.list || []).map((it, i) => {
    let size = it.size128 || 0;
    let bitrate = 128;
    if (it.sizeflac > 0) {
      size = it.sizeflac;
      bitrate = 800;
    } else if (it.size320 > 0) {
      size = it.size320;
      bitrate = 320;
    }
    return {
      id: it.songmid,
      source: 'qq',
      name: stripHtml(it.songname),
      artist: (it.singer || []).map((s) => s.name).join('、'),
      album: stripHtml(a.albumname || it.albumname),
      albumId: albumMid,
      duration: it.interval || 0,
      size,
      bitrate,
      cover: COVER(it.albummid || albumMid),
      link: `https://y.qq.com/n/ryqq/songDetail/${it.songmid}`,
      rank: i + 1,
      extra: { songmid: it.songmid },
    };
  });
  return {
    album: {
      id: albumMid,
      source: 'qq',
      kind: 'album',
      name: stripHtml(a.albumname || 'QQ 音乐专辑'),
      cover: COVER(albumMid),
      trackCount: (a.list || []).length,
      creator: stripHtml(a.singername || ''),
      artist: stripHtml(a.singername || ''),
      description: stripHtml(a.desc || ''),
      publishTime: a.aDate || '',
      link: `https://y.qq.com/n/ryqq/albumDetail/${albumMid}`,
    },
    songs,
  };
}

module.exports = {
  id: 'qq',
  name: 'QQ',
  color: '#31c27c',
  search,
  getPlayUrl,
  getLyric,
  getPlaylistDetail,
  getTopLists,
  getTopListSongs,
  searchPlaylists,
  searchAlbums,
  getAlbumDetail,
};

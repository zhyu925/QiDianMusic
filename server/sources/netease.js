'use strict';

/**
 * 网易云音乐音源
 * 搜索:  /api/linux/forward (AES-ECB eparams) —— 对应 music-lib netease.cloudSearch
 * 取流:  /weapi/song/enhance/player/url (br=320000)
 * 歌词:  /weapi/song/lyric
 */

const { getJSON, getText, postForm, postJSON } = require('../lib/http');
const { encryptLinux, encryptWeapi } = require('../lib/netease-crypto');

const REFERER = 'http://music.163.com/';
const SEARCH_API = 'http://music.163.com/api/linux/forward';
const PLAY_URL_API = 'http://music.163.com/weapi/song/enhance/player/url';
const DETAIL_API = 'https://music.163.com/weapi/v3/song/detail';
const PLAYLIST_API = 'https://music.163.com/weapi/v3/playlist/detail';
const CATALOGUE_API = 'https://music.163.com/weapi/playlist/catalogue';
const CATEGORY_LIST_API = 'https://music.163.com/weapi/playlist/list';
const RECOMMEND_API = 'https://music.163.com/weapi/personalized/playlist';
const TOPLIST_API = 'https://music.163.com/api/toplist';
const LYRIC_API = 'https://music.163.com/weapi/song/lyric';
const NEW_ALBUM_API = 'https://music.163.com/weapi/album/new';

const HOT_SONG_TOPLIST = '3778678';

const weapiHeaders = {
  Referer: REFERER,
  'Content-Type': 'application/x-www-form-urlencoded',
};

function cookieHeader(cookie) {
  return cookie ? { Cookie: cookie } : {};
}

async function weapi(url, payload, cookie) {
  const { params, encSecKey } = encryptWeapi(payload);
  const res = await postForm(url, { params, encSecKey }, {
    headers: { ...weapiHeaders, ...cookieHeader(cookie) },
    chinaIP: true,
    timeout: 25000,
  });
  try {
    return JSON.parse(res.text);
  } catch {
    throw new Error('netease 响应解析失败');
  }
}

function pickSize(item) {
  const fl = item.privilege?.fl ?? 0;
  if (fl >= 320000 && item.h?.size > 0) return item.h.size;
  if (fl >= 192000 && item.m?.size > 0) return item.m.size;
  return item.l?.size || 0;
}

function mapSong(item) {
  const artist = (item.ar || []).map((a) => a.name).filter(Boolean).join('、');
  const duration = Math.round((item.dt || 0) / 1000);
  // 列表里的音质标签：优先用「账号当前能取到的最高码率」privilege.fl，
  // 缺字段时退回 h/m/l 的码率，前端据此显示 320K / 无损
  const bitrate =
    Number(item.privilege?.fl) ||
    Number(item.h?.br) ||
    Number(item.m?.br) ||
    Number(item.l?.br) ||
    0;
  return {
    id: String(item.id),
    source: 'netease',
    name: item.name,
    artist,
    album: item.al?.name || '',
    albumId: item.al?.id ? String(item.al.id) : '',
    duration,
    bitrate,
    cover: item.al?.picUrl || '',
    link: `https://music.163.com/#/song?id=${item.id}`,
    // fee: 0 免费 / 1 会员专享 / 4 付费专辑 / 8 低音质免费。1 和 4 拿不到流，先剔掉；
    // fee=8 是能放 128k 的，留着（真放不了前端会标「无音源」并自动跳过）
    isVip: item.fee === 1 || item.fee === 4,
    extra: { songId: String(item.id) },
  };
}

async function search(keyword, limit = 12) {
  const eparams = encryptLinux(
    JSON.stringify({
      method: 'POST',
      url: 'http://music.163.com/api/cloudsearch/pc',
      params: { s: keyword, type: 1, offset: 0, limit },
    })
  );
  const res = await postForm(SEARCH_API, { eparams }, {
    headers: { Referer: REFERER, ...cookieHeader() },
    chinaIP: true,
    timeout: 25000,
  });
  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw new Error('netease 搜索解析失败');
  }
  const songs = data?.result?.songs || [];
  return songs.map((s) => {
    const song = mapSong(s);
    song.size = pickSize(s);
    return song;
  });
}

// 注意签名顺序：所有音源统一是 getPlayUrl(song, quality)。
// 早先是 (song, cookie, quality)，而调用方只传两个参数，
// 结果 quality 落到 cookie 位置上，档位永远是默认值。
async function getPlayUrl(song, quality, cookie = '') {
  const id = song?.extra?.songId || song?.id;
  if (!id) throw new Error('缺少歌曲 id');

  // 请求码率按档位走；接口实际给出什么以返回 br 为准（版权/会员会自动降）
  const q = (typeof quality === 'string' ? quality : '') || '';
  // 高音质接口对无版权/非会员曲目会直接不给 url，所以必须自己带降级链，
  // 否则「选了无损」会把一首其实有 320k 的歌判成无音源
  const chain =
    q === 'hires' || q === 'lossless'
      ? [999000, 320000, 128000]
      : q === 'high'
        ? [320000, 128000]
        : q === 'standard'
          ? [128000]
          : [320000, 128000];

  for (const br of chain) {
    const data = await weapi(PLAY_URL_API, { ids: [String(id)], br }, cookie);
    const item = data?.data?.[0];
    if (item?.url) {
      return { url: item.url, type: item.type || 'mp3', br: item.br || br, size: item.size || 0 };
    }
  }
  throw new Error('该歌曲在网易云无版权 or 需要会员');
}

async function getLyric(song, cookie = '') {
  const id = song?.extra?.songId || song?.id;
  const data = await weapi(
    LYRIC_API,
    { csrf_token: '', id: String(id), lv: -1, tv: -1, rv: -1, yv: -1, ytv: -1 },
    cookie
  );
  return {
    lrc: data?.lrc?.lyric || '',
    tlyric: data?.tlyric?.lyric || '',
    yrc: data?.yrc?.lyric || '',
  };
}

async function getSongsDetail(ids) {
  if (!ids.length) return [];
  // 一次查太多会被截断，200 一批
  const out = [];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200).map(String);
    const c = JSON.stringify(chunk.map((id) => ({ id })));
    const data = await weapi(DETAIL_API, { c, ids: JSON.stringify(chunk) });
    // 这里回的是「原始接口结构」，由调用方统一走 mapSong。
    // 早先在这里就 mapSong 过一次，getPlaylistDetail 又 map 一次，
    // 第二遍拿不到 ar/al 字段，整张歌单的歌手、专辑、封面全空 —— 「未知歌手」的根因。
    for (const s of data?.songs || []) out.push(s);
  }
  return out;
}

async function getPlaylistDetail(id, cookie = '') {
  const data = await weapi(PLAYLIST_API, { id: String(id), n: 1000, s: 8 }, cookie);
  const pl = data?.playlist;
  if (!pl) throw new Error('歌单不存在或已下架');
  // v3 接口只回前 10 首完整曲目，完整列表在 trackIds 里，要按 id 再查一次
  let tracks = pl.tracks || [];
  const ids = (pl.trackIds || []).map((t) => String(t.id)).filter(Boolean);
  if (ids.length > tracks.length) {
    try {
      tracks = await getSongsDetail(ids);
    } catch {
      /* 查不到就退回接口自带的那几首 */
    }
  }
  return {
    playlist: {
      id: String(pl.id),
      source: 'netease',
      kind: 'playlist',
      name: pl.name,
      cover: pl.coverImgUrl,
      trackCount: pl.trackCount,
      playCount: pl.playCount,
      creator: pl.creator?.nickname || '',
      description: pl.description || '',
      link: `https://music.163.com/#/playlist?id=${pl.id}`,
    },
    songs: tracks.map(mapSong).map((s, i) => ({ ...s, rank: i + 1 })),
  };
}

async function getTopLists() {
  const res = await postForm(TOPLIST_API, '', {
    headers: { Referer: REFERER, 'Content-Type': 'application/x-www-form-urlencoded' },
    chinaIP: true,
    timeout: 25000,
  });
  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw new Error('netease 榜单解析失败');
  }
  return (data?.list || [])
    .filter((it) => it.id && it.name)
    .map((it) => ({
      id: String(it.id),
      source: 'netease',
      name: it.name,
      cover: it.coverImgUrl,
      description: it.description || '',
      updateFrequency: it.updateFrequency || '',
      trackCount: it.trackCount || 0,
      playCount: it.playCount || 0,
      link: `https://music.163.com/#/discover/toplist?id=${it.id}`,
    }));
}

async function getTopListSongs(id) {
  const data = await weapi(PLAYLIST_API, { id: String(id), n: 200, s: 8 });
  const tracks = data?.playlist?.tracks || [];
  return tracks.map((t, i) => ({ ...mapSong(t), rank: i + 1 }));
}

async function getCategories() {
  const data = await weapi(CATALOGUE_API, {});
  const groupNames = data?.categories || {}; // { "0": "语种", "1": "风格", ... }
  const cats = (data?.sub || [])
    .filter((c) => c && c.name && !c.activity)
    .map((c) => ({
      id: String(c.name),
      name: c.name,
      group: groupNames[String(c.category)] || '',
      hot: !!c.hot,
      count: c.resourceCount || 0,
    }));
  return cats;
}

async function getCategoryPlaylists(cat, limit = 12, offset = 0) {
  const data = await weapi(CATEGORY_LIST_API, {
    cat,
    order: 'hot',
    offset,
    limit,
    total: true,
  });
  return (data?.playlists || []).map((pl) => ({
    id: String(pl.id),
    source: 'netease',
    name: pl.name,
    cover: pl.coverImgUrl,
    trackCount: pl.trackCount,
    playCount: pl.playCount,
    creator: pl.creator?.nickname || '',
    link: `https://music.163.com/#/playlist?id=${pl.id}`,
  }));
}

async function getRecommended(limit = 12) {
  const data = await weapi(RECOMMEND_API, { limit, total: true, n: 1000 });
  return (data?.result || []).map((pl) => ({
    id: String(pl.id),
    source: 'netease',
    name: pl.name,
    cover: pl.picUrl,
    trackCount: pl.trackCount || 0,
    playCount: pl.playCount || 0,
    creator: pl.creator?.nickname || '',
    link: `https://music.163.com/#/playlist?id=${pl.id}`,
  }));
}

async function getNewAlbums(limit = 6) {
  const data = await weapi(NEW_ALBUM_API, { area: 'ALL', limit, total: true, offset: 0 });
  return (data?.albums || []).map((al) => ({
    id: String(al.id),
    source: 'netease',
    name: al.name,
    cover: al.picUrl,
    artist: (al.artists || []).map((a) => a.name).join('、'),
    link: `https://music.163.com/#/album?id=${al.id}`,
  }));
}

/** 歌曲热评：用于「热歌榜热评」卡片 */
async function getHotComment(songId) {
  const data = await weapi(`https://music.163.com/weapi/v1/resource/comments/R_SO_4_${songId}`, {
    rid: String(songId),
    limit: 20,
    offset: 0,
    total: false,
  });
  const list = data?.hotComments || [];
  const best = list.sort((a, b) => (b.likedCount || 0) - (a.likedCount || 0))[0];
  if (!best) return null;
  return {
    content: best.content,
    likedCount: best.likedCount || 0,
    user: best.user?.nickname || '匿名用户',
    avatar: best.user?.avatarUrl || '',
  };
}

async function searchPlaylists(keyword, limit = 12) {
  const eparams = encryptLinux(
    JSON.stringify({
      method: 'POST',
      url: 'http://music.163.com/api/cloudsearch/pc',
      params: { s: keyword, type: 1000, offset: 0, limit },
    })
  );
  const res = await postForm(SEARCH_API, { eparams }, {
    headers: { Referer: REFERER },
    chinaIP: true,
    timeout: 25000,
  });
  const data = JSON.parse(res.text);
  return (data?.result?.playlists || []).map((pl) => ({
    id: String(pl.id),
    source: 'netease',
    kind: 'playlist',
    name: pl.name,
    cover: pl.coverImgUrl,
    trackCount: pl.trackCount,
    playCount: pl.playCount,
    creator: pl.creator?.nickname || '',
    link: `https://music.163.com/#/playlist?id=${pl.id}`,
  }));
}

/** 专辑搜索：cloudsearch type=10 */
async function searchAlbums(keyword, limit = 12) {
  const eparams = encryptLinux(
    JSON.stringify({
      method: 'POST',
      url: 'http://music.163.com/api/cloudsearch/pc',
      params: { s: keyword, type: 10, offset: 0, limit },
    })
  );
  const res = await postForm(SEARCH_API, { eparams }, {
    headers: { Referer: REFERER },
    chinaIP: true,
    timeout: 25000,
  });
  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw new Error('netease 专辑搜索解析失败');
  }
  return (data?.result?.albums || []).map((al) => {
    const names = (al.artists || []).map((a) => a.name).filter(Boolean);
    const artist = names.length ? names.join('、') : al.artist?.name || '';
    return {
      id: String(al.id),
      source: 'netease',
      kind: 'album',
      name: al.name,
      cover: al.picUrl || '',
      creator: artist,
      artist,
      trackCount: al.size || 0,
      description: al.description || al.company || '',
      publishTime: al.publishTime || 0,
      link: `https://music.163.com/#/album?id=${al.id}`,
    };
  });
}

/** 专辑详情：/weapi/v1/album/{id}，曲目在顶层 songs 里 */
async function getAlbumDetail(id) {
  const data = await weapi(`https://music.163.com/weapi/v1/album/${id}`, { csrf_token: '' });
  const al = data?.album;
  if (!al) throw new Error('专辑不存在或已下架');
  const artist = (al.artists || []).map((a) => a.name).filter(Boolean).join('、');
  const tracks = data.songs || al.songs || [];
  return {
    album: {
      id: String(al.id),
      source: 'netease',
      kind: 'album',
      name: al.name,
      cover: al.picUrl || '',
      creator: artist,
      artist,
      trackCount: tracks.length || al.size || 0,
      description: al.description || '',
      publishTime: al.publishTime || 0,
      link: `https://music.163.com/#/album?id=${al.id}`,
    },
    songs: tracks.map((s, i) => ({ ...mapSong(s), rank: i + 1 })),
  };
}

module.exports = {
  id: 'netease',
  name: '网易',
  color: '#e8493c',
  search,
  getPlayUrl,
  getLyric,
  getPlaylistDetail,
  getTopLists,
  getTopListSongs,
  getCategories,
  getCategoryPlaylists,
  getRecommended,
  getNewAlbums,
  getHotComment,
  searchPlaylists,
  searchAlbums,
  getAlbumDetail,
  getSongsDetail,
  HOT_SONG_TOPLIST,
};

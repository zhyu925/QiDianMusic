'use strict';

/**
 * 酷狗音乐音源
 * 搜索: songsearch.kugou.com/song_search_v2
 * 取流: m.kugou.com/app/i/getSongInfo.php?cmd=playInfo（errcode 1002 = 风控）
 * 歌词: krcs.kugou.com/search → lyrics.kugou.com/download (fmt=lrc)
 */

const { getJSON, getText } = require('../lib/http');

const MUA = 'Mozilla/5.0 (Linux; Android 10; SM-G981B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/80.0.3987.162 Mobile Safari/537.36';
const IUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1';
const MREF = 'http://m.kugou.com';

function cleanText(v) {
  return String(v || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

async function search(keyword, limit = 12) {
  const url =
    'https://songsearch.kugou.com/song_search_v2' +
    `?keyword=${encodeURIComponent(keyword)}&platform=WebFilter&format=json&page=1&pagesize=${limit}` +
    '&userid=-1&clientver=&tag=em&filter=2&iscorrection=1&privilege_filter=0';
  const { data } = await getJSON(url, {
    headers: { 'User-Agent': MUA },
    chinaIP: true,
    timeout: 25000,
  });
  const lists = data?.data?.lists || [];
  return lists.map((it) => {
    // 依次挑最高的可用音质 hash
    const hash =
      it.SQFileHash || it.HQFileHash || it.FileHash || it.TransParam?.ogg_320_hash || '';
    const size = it.SQFileSize || it.HQFileSize || Number(it.FileSize) || 0;
    let bitrate = 128;
    if (it.SQFileHash) bitrate = 762;
    else if (it.HQFileHash) bitrate = 320;
    return {
      id: it.FileHash,
      source: 'kugou',
      name: cleanText(it.SongName),
      artist: cleanText(it.SingerName),
      album: cleanText(it.AlbumName),
      albumId: it.AlbumID || '',
      duration: it.Duration || 0,
      size,
      bitrate,
      cover: it.Image ? String(it.Image).replace('{size}', '400') : '',
      link: `https://www.kugou.com/song/#hash=${it.FileHash}`,
      isVip: it.Privilege === 10,
      extra: { hash: it.FileHash, hqHash: it.HQFileHash || '', sqHash: it.SQFileHash || '' },
    };
  });
}

async function getPlayUrl(song, quality) {
  // 音质档位 → hash 候选链（从所选档位往下降级）。
  // 每个 hash 附带「它本该给出的最低码率」：酷狗对 SQ/HQ hash 也可能只回一条 128k 的流，
  // 拿到 url 就用会让「默认最高」变成「默认 128k」，所以不达标就继续往下一档试。
  const q = (typeof quality === 'string' ? quality : '') || '';
  const sq = song?.extra?.sqHash;
  const hq = song?.extra?.hqHash;
  const base = song?.extra?.hash || song?.id;

  let candidates = [
    [sq, 600000],
    [hq, 250000],
    [base, 0],
  ].filter(([h]) => Boolean(h));
  if (q === 'high') candidates = candidates.filter(([h]) => h !== sq);
  else if (q === 'standard') candidates = candidates.filter(([h]) => h === base);

  const bps = (v) => {
    const n = Number(v) || 0;
    return n > 0 && n < 10000 ? n * 1000 : n;
  };

  let lastErr;
  let best = null;
  for (const [hash, minBr] of candidates) {
    try {
      const url = `https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=${hash}`;
      const { data } = await getJSON(url, {
        headers: { 'User-Agent': IUA, Referer: MREF },
        chinaIP: true,
        timeout: 20000,
      });
      if (data?.errcode === 1002) throw new Error('酷狗风控中，稍后重试');
      if (!data?.url) throw new Error('该歌曲在酷狗无版权 or 需要会员');

      const info = {
        url: data.url,
        type: data.extName || 'mp3',
        br: bps(data.bitRate) || 128000,
        size: data.fileSize || 0,
      };
      if (!best || info.br > best.br) best = info;
      if (info.br >= minBr || (minBr >= 600000 && String(info.type).toLowerCase() === 'flac')) break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (best) return best;
  throw lastErr || new Error('酷狗取流失败');
}

async function getLyric(song) {
  const hash = song?.extra?.hash || song?.id;
  const duration = (song?.duration || 0) * 1000;
  const searchUrl = `http://krcs.kugou.com/search?ver=1&client=mobi&duration=${duration}&hash=${hash}&album_audio_id=`;
  const { data } = await getJSON(searchUrl, {
    headers: { 'User-Agent': MUA, Referer: MREF },
    chinaIP: true,
    timeout: 20000,
  });
  const cand = (data?.candidates || [])[0];
  if (!cand) throw new Error('酷狗暂无歌词');

  const dlUrl = `http://lyrics.kugou.com/download?ver=1&client=pc&id=${cand.id}&accesskey=${cand.accesskey}&fmt=lrc&charset=utf8`;
  const { data: dl } = await getJSON(dlUrl, {
    headers: { 'User-Agent': MUA, Referer: MREF },
    chinaIP: true,
    timeout: 20000,
  });
  if (!dl?.content) throw new Error('酷狗歌词为空');
  const lrc = Buffer.from(dl.content, 'base64').toString('utf8');
  return { lrc, tlyric: '' };
}

async function getPlaylistDetail(id) {
  // 酷狗歌单详情走 mobilecdn 接口
  const infoUrl = `http://mobilecdn.kugou.com/api/v3/special/info?specialid=${id}&plat=0&version=8000`;
  const { data: info } = await getJSON(infoUrl, {
    headers: { 'User-Agent': MUA },
    chinaIP: true,
    timeout: 20000,
  });
  const d = info?.data || {};
  const songsUrl = `http://mobilecdn.kugou.com/api/v3/special/song?specialid=${id}&page=1&pagesize=200&version=8000&plat=0`;
  const { data: songsData } = await getJSON(songsUrl, {
    headers: { 'User-Agent': MUA },
    chinaIP: true,
    timeout: 20000,
  });
  const songs = (songsData?.data?.info || []).map((it, i) => ({
    id: it.hash,
    source: 'kugou',
    name: cleanText(it.filename?.split(' - ')[1] || it.songname || it.filename),
    artist: cleanText(it.singername),
    album: cleanText(it.album_name || ''),
    duration: it.duration || 0,
    cover: String(it.album_img || '').replace('{size}', '400'),
    link: `https://www.kugou.com/song/#hash=${it.hash}`,
    rank: i + 1,
    extra: { hash: it.hash },
  }));
  return {
    playlist: {
      id: String(id),
      source: 'kugou',
      name: cleanText(d.specialname || '酷狗歌单'),
      cover: d.imgurl || '',
      trackCount: d.songcount || songs.length,
      playCount: d.playcount || 0,
      creator: d.nickname || '',
      description: cleanText(d.intro || ''),
      link: `https://www.kugou.com/yy/special/single/${id}.html`,
    },
    songs,
  };
}

/** 歌单搜索：/api/v3/search/special */
async function searchPlaylists(keyword, limit = 12) {
  const url =
    'http://mobilecdn.kugou.com/api/v3/search/special' +
    `?keyword=${encodeURIComponent(keyword)}&platform=WebFilter&format=json&page=1&pagesize=${limit}&filter=0`;
  const { data } = await getJSON(url, { headers: { 'User-Agent': MUA }, chinaIP: true, timeout: 22000 });
  return (data?.data?.info || []).map((it) => ({
    id: String(it.specialid),
    source: 'kugou',
    kind: 'playlist',
    name: cleanText(it.specialname),
    cover: String(it.imgurl || '').replace('{size}', '400'),
    trackCount: it.songcount || 0,
    playCount: it.playcount || 0,
    creator: cleanText(it.nickname || ''),
    description: cleanText(it.intro || ''),
    link: `https://www.kugou.com/yy/special/single/${it.specialid}.html`,
  }));
}

/** 专辑搜索：/api/v3/search/album */
async function searchAlbums(keyword, limit = 12) {
  const url =
    'http://mobilecdn.kugou.com/api/v3/search/album' +
    `?keyword=${encodeURIComponent(keyword)}&format=json&page=1&pagesize=${limit}`;
  const { data } = await getJSON(url, { headers: { 'User-Agent': MUA }, chinaIP: true, timeout: 22000 });
  return (data?.data?.info || []).map((it) => ({
    id: String(it.albumid),
    source: 'kugou',
    kind: 'album',
    name: cleanText(it.albumname),
    cover: String(it.imgurl || '').replace('{size}', '400'),
    trackCount: it.songcount || 0,
    creator: cleanText(it.singername || ''),
    artist: cleanText(it.singername || ''),
    description: cleanText(it.intro || ''),
    publishTime: it.publishtime || '',
    link: `https://www.kugou.com/album/${it.albumid}.html`,
  }));
}

/** 专辑曲目：/api/v3/album/song */
async function getAlbumDetail(id) {
  const infoUrl = `http://mobilecdn.kugou.com/api/v3/album/info?albumid=${id}&version=8000&plat=0`;
  const songsUrl = `http://mobilecdn.kugou.com/api/v3/album/song?albumid=${id}&page=1&pagesize=200&version=8000&plat=0`;
  const [info, songsData] = await Promise.all([
    getJSON(infoUrl, { headers: { 'User-Agent': MUA }, chinaIP: true, timeout: 20000 }).catch(() => ({})),
    getJSON(songsUrl, { headers: { 'User-Agent': MUA }, chinaIP: true, timeout: 20000 }),
  ]);
  const a = info?.data?.data || {};
  const list = songsData?.data?.data?.info || [];
  const songs = list.map((it, i) => ({
    id: it.hash,
    source: 'kugou',
    name: cleanText(it.songname || it.filename || ''),
    artist: cleanText(it.singername),
    album: cleanText(it.album_name || a.albumname || ''),
    albumId: String(id),
    duration: it.duration || 0,
    cover: String(it.album_img || a.imgurl || '').replace('{size}', '400'),
    link: `https://www.kugou.com/song/#hash=${it.hash}`,
    rank: i + 1,
    isVip: it.privilege === 10,
    extra: { hash: it.hash },
  }));
  return {
    album: {
      id: String(id),
      source: 'kugou',
      kind: 'album',
      name: cleanText(a.albumname || '酷狗专辑'),
      cover: String(a.imgurl || '').replace('{size}', '400'),
      trackCount: a.songcount || songs.length,
      creator: cleanText(a.singername || ''),
      artist: cleanText(a.singername || ''),
      description: cleanText(a.intro || ''),
      publishTime: a.publishtime || '',
      link: `https://www.kugou.com/album/${id}.html`,
    },
    songs,
  };
}

module.exports = {
  id: 'kugou',
  name: '酷狗',
  color: '#2ba3ff',
  search,
  getPlayUrl,
  getLyric,
  getPlaylistDetail,
  searchPlaylists,
  searchAlbums,
  getAlbumDetail,
};

'use strict';

/**
 * 千千音乐（原百度音乐，music.91q.com）
 * 搜索: /v1/search?type=1，需 appid + 时间戳 + md5(参数串+secret) 签名
 * 取流: /v1/song/tracklink?rate=3000|320|128|64
 * 歌词: /v1/song/info 拿到 lyric 地址再下载
 *
 * 结果里 isVip 不为 0 的是会员曲，直接不让它进列表。
 */

const crypto = require('crypto');
const { getText, getJSON } = require('../lib/http');

const APPID = '16073360';
const SECRET = '0b50b02fd0d73a9c4c8c3a781c30845f';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const REFERER = 'https://music.91q.com/player';

function sign(params) {
  params.set('timestamp', String(Math.floor(Date.now() / 1000)));
  const keys = [...params.keys()].sort();
  const raw = keys.map((k) => `${k}=${params.get(k)}`).join('&') + SECRET;
  params.set('sign', crypto.createHash('md5').update(raw).digest('hex'));
  return params;
}

function artists(list) {
  if (!Array.isArray(list)) return '';
  const names = [];
  // artistType 38 是主唱，其余多是编曲/制作
  for (const a of list) {
    if (a && a.artistType === 38 && a.name && !names.includes(a.name.trim())) names.push(a.name.trim());
  }
  if (!names.length) {
    for (const a of list) {
      const n = String(a?.name || '').trim();
      if (n && !names.includes(n)) names.push(n);
    }
  }
  return names.join('、');
}

function normalizeCover(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  return s.startsWith('//') ? 'https:' + s : s;
}

function mapSong(item) {
  const tsid = String(item?.TSID || '').trim();
  if (!tsid) return null;
  return {
    id: tsid,
    source: 'qianqian',
    name: String(item.title || '').trim(),
    artist: artists(item.artist) || '未知歌手',
    album: String(item.albumTitle || '').trim(),
    albumId: String(item.albumAssetCode || '').trim(),
    duration: Number(item.duration) || 0,
    size: 0,
    bitrate: 320,
    cover: normalizeCover(item.pic),
    link: `https://music.91q.com/song/${tsid}`,
    isVip: Number(item.isVip || 0) !== 0,
    extra: { tsid },
  };
}

async function search(keyword, limit = 10) {
  const params = sign(
    new URLSearchParams({
      word: keyword,
      type: '1',
      pageNo: '1',
      pageSize: String(Math.min(Math.max(limit, 1), 30)),
      appid: APPID,
    })
  );
  const { data } = await getJSON('https://music.91q.com/v1/search?' + params, {
    headers: { 'User-Agent': UA, Referer: REFERER },
    timeout: 20000,
  });
  // errno 22000 表示成功
  if (data?.state === false && data?.errno && data.errno !== 22000) {
    throw new Error(`千千：${data.errmsg || data.errno}`);
  }
  const list = data?.data?.typeTrack || [];
  return list.map(mapSong).filter(Boolean);
}

async function getPlayUrl(song, quality) {
  const tsid = song?.extra?.tsid || song?.id;
  if (!tsid) throw new Error('缺少千千 TSID');
  const errors = [];
  // 千千开放接口只到 320：档位只影响请求顺序，无损请求不了自动落 320
  const q = (typeof quality === 'string' ? quality : '') || '';
  const rates = q === 'standard' ? ['128', '64'] : ['320', '128', '64'];
  for (const rate of rates) {
    const params = sign(new URLSearchParams({ TSID: tsid, appid: APPID, rate }));
    let data;
    try {
      ({ data } = await getJSON('https://music.91q.com/v1/song/tracklink?' + params, {
        headers: { 'User-Agent': UA, Referer: REFERER },
        timeout: 20000,
      }));
    } catch (e) {
      errors.push(e.message);
      continue;
    }
    const url = String(data?.data?.path || data?.data?.trail_audio_info?.path || '').trim();
    if (!url) continue;
    const format = String(data?.data?.format || 'mp3').toLowerCase();
    return {
      url,
      type: format,
      br: Number(rate) * 1000,
      size: Number(data?.data?.size) || 0,
    };
  }
  throw new Error('千千取流失败：' + (errors[0] || '无可用地址'));
}

async function getLyric(song) {
  const tsid = song?.extra?.tsid || song?.id;
  if (!tsid) throw new Error('缺少千千 TSID');
  const params = sign(new URLSearchParams({ TSID: tsid, appid: APPID }));
  const { data } = await getJSON('https://music.91q.com/v1/song/info?' + params, {
    headers: { 'User-Agent': UA, Referer: REFERER },
    timeout: 20000,
  });
  const lyricUrl = String(data?.data?.[0]?.lyric || '').trim();
  if (!lyricUrl) throw new Error('千千暂无歌词');
  const res = await getText(lyricUrl, { headers: { 'User-Agent': UA }, timeout: 15000 });
  if (!res.text.trim()) throw new Error('千千暂无歌词');
  return { lrc: res.text, tlyric: '' };
}

/** 专辑搜索：千千的 searchType 参数被服务端忽略，一次会返回 typeAlbum，直接取用 */
async function searchAlbums(keyword, limit = 12) {
  const params = sign(
    new URLSearchParams({
      word: keyword,
      searchType: '0',
      pageNo: '1',
      pageSize: String(Math.min(Math.max(limit, 1), 30)),
      appid: APPID,
    })
  );
  const { data } = await getJSON('https://music.91q.com/v1/search?' + params, {
    headers: { 'User-Agent': UA, Referer: REFERER },
    timeout: 20000,
  });
  return (data?.data?.typeAlbum || []).slice(0, limit).map((it) => ({
    id: String(it.albumAssetCode || '').trim(),
    source: 'qianqian',
    kind: 'album',
    name: String(it.title || '').trim(),
    cover: normalizeCover(it.pic),
    trackCount: Array.isArray(it.trackList) ? it.trackList.length : 0,
    playCount: 0,
    creator: artists(it.artist),
    artist: artists(it.artist),
    description: String(it.introduce || '').trim(),
    publishTime: it.releaseDate || '',
    link: `https://music.91q.com/album/${it.albumAssetCode}`,
  }));
}

/** 专辑曲目：/v1/album/info?albumAssetCode= */
async function getAlbumDetail(id) {
  const params = sign(new URLSearchParams({ albumAssetCode: String(id), appid: APPID }));
  const { data } = await getJSON('https://music.91q.com/v1/album/info?' + params, {
    headers: { 'User-Agent': UA, Referer: REFERER },
    timeout: 20000,
  });
  const a = data?.data;
  if (!a) throw new Error('千千专辑不存在或已下架');
  const songs = (a.trackList || [])
    .map((it, i) => {
      const tsid = String(it.assetId || '').trim();
      if (!tsid) return null;
      const rate = it.rateFileInfo || {};
      const best = rate['320'] || rate['128'] || rate['64'] || {};
      return {
        id: tsid,
        source: 'qianqian',
        name: String(it.title || '').trim(),
        artist: artists(it.artist) || '未知歌手',
        album: String(a.title || '').trim(),
        albumId: String(id),
        duration: Number(it.duration) || 0,
        size: Number(best.size) || 0,
        bitrate: 320,
        cover: normalizeCover(a.pic),
        link: `https://music.91q.com/song/${tsid}`,
        isVip: Number(it.isVip || 0) !== 0 || Number(it.pay_model || 0) > 1,
        rank: i + 1,
        extra: { tsid },
      };
    })
    .filter(Boolean);
  return {
    album: {
      id: String(id),
      source: 'qianqian',
      kind: 'album',
      name: String(a.title || '千千专辑').trim(),
      cover: normalizeCover(a.pic),
      trackCount: songs.length,
      creator: artists(a.artist),
      artist: artists(a.artist),
      description: String(a.introduce || '').trim(),
      publishTime: a.releaseDate || '',
      link: `https://music.91q.com/album/${id}`,
    },
    songs,
  };
}

module.exports = {
  id: 'qianqian',
  name: '千千',
  color: '#2e6be6',
  search,
  getPlayUrl,
  getLyric,
  searchAlbums,
  getAlbumDetail,
};

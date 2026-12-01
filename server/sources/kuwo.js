'use strict';

/**
 * 酷我音乐音源
 * 搜索: search.kuwo.cn/r.s（返回单引号伪 JSON，需要预处理）
 * 取流: mobi.kuwo.cn/mobi.s (convert_url_with_sign) → 降级 antiserver.kuwo.cn/anti.s
 * 歌词: m.kuwo.cn/newh5/singles/songinfoandlrc
 */

const { getText, getJSON } = require('../lib/http');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const NAMED = {
  '&nbsp;': ' ', '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>',
};

function unescapeHtml(s) {
  return String(s || '')
    .replace(/<\/?em>/g, '')
    .replace(/&nbsp;|&amp;|&quot;|&apos;|&lt;|&gt;/g, (m) => NAMED[m] || m)
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .trim();
}

/** 把酷我可能出现的单引号伪 JSON 转成合法 JSON
 *  注意顺序：先当标准 JSON 解析。歌单接口返回的其实是双引号 JSON，
 *  里面还会出现 Won't Cry 这类撇号 —— 无条件把 ' 换成 " 会把这种字段弄坏。
 */
function parseLooseJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    /* 落到下面的单引号修复 */
  }
  const normalized = raw.replace(/\\'/g, '’').replace(/'/g, '"');
  try {
    return JSON.parse(normalized);
  } catch {
    return null;
  }
}

function parseMInfo(minfo) {
  if (!minfo) return { size: 0, bitrate: 0 };
  const blocks = String(minfo).split(';');
  let best = { size: 0, bitrate: 0 };
  for (const b of blocks) {
    const bitrate = Number((b.match(/bitrate:(\d+)/) || [])[1] || 0);
    const sizeStr = (b.match(/size:([\d.]+)(\w+)/) || [])[1];
    const unit = (b.match(/size:[\d.]+(\w+)/) || [])[1] || 'Mb';
    let size = 0;
    if (sizeStr) {
      const n = parseFloat(sizeStr);
      size = /kb/i.test(unit) ? n * 1024 : n * 1024 * 1024;
    }
    if (bitrate > best.bitrate) best = { size: Math.round(size), bitrate };
  }
  return best;
}

async function search(keyword, limit = 12) {
  const url =
    'http://search.kuwo.cn/r.s' +
    `?all=${encodeURIComponent(keyword)}&ft=music&itemset=web_2013&client=kt&pn=0&rn=${limit}` +
    '&rformat=json&encoding=utf8&show_copyright_off=1';
  const res = await getText(url, { headers: { 'User-Agent': UA }, chinaIP: true, timeout: 25000 });
  const data = parseLooseJson(res.text);
  const list = data?.abslist || [];
  return list.map((it) => {
    const rid = String(it.MUSICRID || '').replace('MUSIC_', '');
    const { size, bitrate } = parseMInfo(it.MINFO);
    const pic = it.web_albumpic_short || it.hts_MVPIC || '';
    return {
      id: rid,
      source: 'kuwo',
      name: unescapeHtml(it.SONGNAME),
      artist: unescapeHtml(it.ARTIST),
      album: unescapeHtml(it.ALBUM),
      albumId: String(it.ALBUMID || ''),
      duration: Number(it.DURATION) || 0,
      size,
      bitrate: bitrate || 128,
      cover: pic
        ? pic.startsWith('http')
          ? pic
          : `https://img2.kuwo.cn/star/albumcover/${pic}`
        : '',
      link: `https://www.kuwo.cn/play_detail/${rid}`,
      isVip: String(it.PAY || '') === '1',
      extra: { rid },
    };
  });
}

async function getPlayUrl(song, quality) {
  const rid = song?.extra?.rid || song?.id;
  if (!rid) throw new Error('缺少酷我 rid');
  const errors = [];

  // 音质档位 → 候选 br 链（从所选档位往下降级；默认/最高从 Hi-Res 起）
  // 偏好标准档时不给它无损：用户明确要小体积
  const ALL = ['2000kflac', 'flac', '320kmp3', '128kmp3'];
  const floorMap = { hires: 0, lossless: 1, high: 2, standard: 3 };
  const q = (typeof quality === 'string' ? quality : '') || '';
  const start = Object.prototype.hasOwnProperty.call(floorMap, q) ? floorMap[q] : 0;
  const chain = ALL.slice(start);

  // 主路：mobi 签名接口，从高音质往低降级
  for (const br of chain) {
    try {
      const url =
        'https://mobi.kuwo.cn/mobi.s' +
        `?f=web&source=kwplayercar_ar_6.0.0.9_B_jiakong_vh.apk&from=PC` +
        `&type=convert_url_with_sign&br=${br}&rid=${rid}&user=${encodeURIComponent('C_APK_guanwang_' + Date.now())}`;
      const { data } = await getJSON(url, {
        headers: { 'User-Agent': UA, Referer: 'https://www.kuwo.cn/', Origin: 'https://www.kuwo.cn' },
        chinaIP: true,
        timeout: 20000,
      });
      const d = data?.data;
      if (!d?.url) continue;

      // 酷我会「静默降级」：要 flac 时可能只给一条 48k 的 aac（接口里 format/bitrate 会如实返回）。
      // 这种结果比下一档的 320k mp3 还差，必须继续往下降，而不是拿到个 url 就交差。
      const actualBr = (Number(d.bitrate) || 0) * 1000; // 接口给的是 kbps
      const actualType = String(d.format || (br.includes('flac') ? 'flac' : 'mp3')).toLowerCase();
      const wantFlac = br.includes('flac');
      const wantBr = wantFlac ? 600000 : Number(br.replace('kmp3', '')) * 1000;
      const okTier = wantFlac ? actualType === 'flac' || actualBr >= 600000 : actualBr + 1000 >= wantBr;
      if (!okTier) {
        errors.push(`酷我 ${br} 实际只给 ${actualBr / 1000}k ${actualType}`);
        continue;
      }

      return {
        url: d.url,
        type: actualType,
        br: actualBr || wantBr,
        size: d.size || 0,
      };
    } catch (e) {
      errors.push(e.message);
    }
  }

  // 兜底：anti.s
  try {
    const anti = `http://antiserver.kuwo.cn/anti.s?type=convert_url&rid=MUSIC_${rid}&format=mp3&response=url`;
    const res = await getText(anti, { headers: { 'User-Agent': UA }, chinaIP: true, timeout: 20000 });
    const url = res.text.trim();
    if (url.startsWith('http')) return { url, type: 'mp3', br: 128000 };
  } catch (e) {
    errors.push(e.message);
  }

  throw new Error('酷我取流失败：' + (errors[0] || '无可用地址'));
}

async function getLyric(song) {
  const rid = song?.extra?.rid || song?.id;
  const url = `http://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${rid}&httpsStatus=1`;
  const { data } = await getJSON(url, {
    headers: { 'User-Agent': UA },
    chinaIP: true,
    timeout: 20000,
  });
  const list = data?.data?.lrclist || [];
  if (!list.length) throw new Error('酷我暂无歌词');
  const lrc = list
    .map((line) => {
      const secs = parseFloat(line.time) || 0;
      const m = Math.floor(secs / 60);
      const s = Math.floor(secs % 60);
      const ms = Math.round((secs - Math.floor(secs)) * 100);
      return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}]${line.lineLyric || ''}`;
    })
    .join('\n');
  return { lrc, tlyric: '' };
}

async function getPlaylistDetail(id) {
  // rn 超过 100 接口会直接返回空歌单，只能一页 100 地翻
  let meta = null;
  const songs = [];
  const seen = new Set();
  for (let pn = 0; pn < 8; pn++) {
    const url =
      'http://nplserver.kuwo.cn/pl.svc?op=getlistinfo' +
      `&pid=${id}&pn=${pn}&rn=100&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1&vipver=1&newver=1`;
    const res = await getText(url, { headers: { 'User-Agent': UA }, chinaIP: true, timeout: 25000 });
    const data = parseLooseJson(res.text);
    if (!data) throw new Error('酷我歌单解析失败');
    if (!meta) meta = data;
    const list = data.musiclist || [];
    if (!list.length) break;
    for (const it of list) {
      const rid = String(it.id || it.rid || '').replace('MUSIC_', '');
      if (!rid || seen.has(rid)) continue;
      seen.add(rid);
      songs.push({
        id: rid,
        source: 'kuwo',
        name: unescapeHtml(it.name),
        artist: unescapeHtml(it.artist),
        album: unescapeHtml(it.album),
        duration: Number(it.duration) || 0,
        cover: '',
        link: `https://www.kuwo.cn/play_detail/${rid}`,
        rank: songs.length + 1,
        extra: { rid },
      });
    }
    const total = Number(meta.total) || 0;
    if (list.length < 100 || (total && songs.length >= total)) break;
  }
  if (!songs.length) throw new Error('酷我歌单为空或已下架');
  return {
    playlist: {
      id: String(id),
      source: 'kuwo',
      kind: 'playlist',
      name: unescapeHtml(meta.title || '酷我歌单'),
      cover: meta.pic || '',
      trackCount: Number(meta.total) || songs.length,
      playCount: Number(meta.playnum) || 0,
      creator: unescapeHtml(meta.uname || ''),
      description: unescapeHtml(meta.info || ''),
      link: `https://www.kuwo.cn/playlist_detail/${id}`,
    },
    songs,
  };
}

/** 歌单 / 专辑共用同一个搜索入口，只是 ft 不同 */
async function searchCollection(keyword, ft, limit) {
  const url =
    'http://search.kuwo.cn/r.s' +
    `?all=${encodeURIComponent(keyword)}&ft=${ft}&itemset=web_2013&client=kt&pcmp4=1` +
    `&pn=0&rn=${limit}&rformat=json&encoding=utf8`;
  const res = await getText(url, { headers: { 'User-Agent': UA }, chinaIP: true, timeout: 25000 });
  return parseLooseJson(res.text) || {};
}

async function searchPlaylists(keyword, limit = 12) {
  const data = await searchCollection(keyword, 'playlist', limit);
  return (data.abslist || []).map((it) => {
    const pic = String(it.hts_pic || it.pic || '');
    return {
      id: String(it.playlistid),
      source: 'kuwo',
      kind: 'playlist',
      name: unescapeHtml(it.name),
      cover: pic ? pic.replace(/_150\./, '_700.') : '',
      trackCount: Number(it.songnum) || 0,
      playCount: Number(it.playcnt) || 0,
      creator: unescapeHtml(it.nickname || ''),
      description: unescapeHtml(it.intro || ''),
      link: `https://www.kuwo.cn/playlist_detail/${it.playlistid}`,
    };
  });
}

async function searchAlbums(keyword, limit = 12) {
  const data = await searchCollection(keyword, 'album', limit);
  return (data.albumlist || [])
    .map((it) => {
      const id = String(it.albumid || it.DC_TARGETID || '');
      if (!id) return null;
      const cover = String(it.hts_img || it.img || '');
      return {
        id,
        source: 'kuwo',
        kind: 'album',
        name: unescapeHtml(it.name),
        cover: cover ? cover.replace(/_150\./, '_700.') : '',
        trackCount: Number(it.musiccnt) || 0,
        playCount: Number(it.PLAYCNT) || 0,
        creator: unescapeHtml(it.aartist || it.artist || ''),
        artist: unescapeHtml(it.aartist || it.artist || ''),
        description: unescapeHtml(it.info || ''),
        publishTime: it.pub || '',
        link: `https://www.kuwo.cn/album_detail/${id}`,
      };
    })
    .filter(Boolean);
}

/** 专辑曲目：search.kuwo.cn/r.s?stype=albuminfo */
async function getAlbumDetail(id) {
  const url =
    'http://search.kuwo.cn/r.s' +
    `?pn=0&rn=200&stype=albuminfo&albumid=${encodeURIComponent(id)}&sortby=0&alflac=1&show_copyright_off=1&pcmp4=1&encoding=utf8`;
  const res = await getText(url, { headers: { 'User-Agent': UA }, chinaIP: true, timeout: 25000 });
  const data = parseLooseJson(res.text) || {};
  const list = data.musiclist || data.songlist || [];
  const songs = list.map((it, i) => {
    const rid = String(it.id || it.rid || it.MUSICRID || '').replace('MUSIC_', '');
    return {
      id: rid,
      source: 'kuwo',
      name: unescapeHtml(it.name || it.SONGNAME),
      artist: unescapeHtml(it.artist || it.ARTIST),
      album: unescapeHtml(it.album || data.name || ''),
      albumId: String(id),
      duration: Number(it.duration || it.DURATION) || 0,
      cover: '',
      link: `https://www.kuwo.cn/play_detail/${rid}`,
      rank: i + 1,
      extra: { rid },
    };
  });
  const cover = String(data.hts_img || data.pic || '');
  return {
    album: {
      id: String(id),
      source: 'kuwo',
      kind: 'album',
      name: unescapeHtml(data.name || data.album || '酷我专辑'),
      cover: cover ? cover.replace(/_150\./, '_700.') : '',
      trackCount: Number(data.musiccnt) || songs.length,
      creator: unescapeHtml(data.aartist || data.artist || ''),
      artist: unescapeHtml(data.aartist || data.artist || ''),
      description: unescapeHtml(data.info || ''),
      publishTime: data.pub || '',
      link: `https://www.kuwo.cn/album_detail/${id}`,
    },
    songs,
  };
}

module.exports = {
  id: 'kuwo',
  name: '酷我',
  color: '#ffb100',
  search,
  getPlayUrl,
  getLyric,
  getPlaylistDetail,
  searchPlaylists,
  searchAlbums,
  getAlbumDetail,
};

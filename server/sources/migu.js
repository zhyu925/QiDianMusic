'use strict';

/**
 * 咪咕音乐音源
 * 搜索: pd.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do（Android_migu 接口，无需登录）
 * 取流: c.musicapp.migu.cn/MIGUM2.0/v2.1/content/listen-url（toneFlag 指定音质）
 * 歌词: c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do → lrcUrl
 *
 * 会员曲目 listen-url 仍会返回地址，但 dialogInfo 会写「会员歌曲试听中」，
 * 拿到的是试听片段 —— 这类整首丢弃，不要让它进列表。
 */

const { getText, getJSON } = require('../lib/http');

const UA_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 9_1 like Mac OS X) AppleWebKit/601.1.46 (KHTML, like Gecko) Version/9.0 Mobile/13B143 Safari/601.1';
const UA_ANDROID = 'Android_migu/7.41.13 okhttp/3.12.13';
const REFERER = 'http://music.migu.cn/';

const TONE_EXT = {
  LQ: 'mp3', PQ: 'mp3', HQ: 'mp3', SQ: 'flac',
  ZQ: 'flac', ZQ24: 'flac', ZQ32: 'wav', Z3D: 'wav', I3D: 'm4a', '3D60': 'wav',
};

function firstNonEmpty(...vals) {
  for (const v of vals) {
    if (v != null && String(v).trim()) return String(v);
  }
  return '';
}

function pickImage(items, fallback) {
  if (!Array.isArray(items)) return normalizeImage(fallback);
  for (const type of ['02', '01', '03']) {
    const hit = items.find((i) => i && i.imgSizeType === type && i.img);
    if (hit) return normalizeImage(hit.img);
  }
  const any = items.find((i) => i && i.img);
  return normalizeImage(any ? any.img : fallback);
}

function normalizeImage(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (s.startsWith('//')) return 'https:' + s;
  if (s.startsWith('/')) return 'https://d.musicapp.migu.cn' + s;
  return s;
}

function pickArtist(item) {
  const names = [];
  for (const group of [item.singers, item.singerList, item.artists]) {
    if (!Array.isArray(group)) continue;
    for (const a of group) {
      const n = String(a?.name || '').trim();
      if (n && !names.includes(n)) names.push(n);
    }
  }
  if (!names.length && item.singer) {
    String(item.singer)
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((n) => names.includes(n) || names.push(n));
  }
  return names.join('、');
}

function pickFormats(item) {
  const groups = [item.newRateFormats, item.rateFormats, item.audioFormats].filter(Array.isArray);
  const seen = new Set();
  const out = [];
  for (const g of groups) {
    for (const f of g) {
      const fmt = String(f?.formatType || '').toUpperCase();
      const key = fmt + '|' + String(f?.resourceType || '');
      if (!fmt || seen.has(key)) continue;
      seen.add(key);
      out.push({ formatType: fmt, resourceType: String(f.resourceType || '2'), size: Number(f.size) || 0 });
    }
  }
  return out;
}

function normalizeDuration(raw) {
  const n = Number(raw) || 0;
  // 有的接口给毫秒
  return n > 7200 ? Math.round(n / 1000) : n;
}

function mapSong(item) {
  const contentId = firstNonEmpty(item.contentId, item.id, item.songId);
  if (!contentId) return null;
  const formats = pickFormats(item);
  const best = formats.find((f) => f.formatType === 'HQ') || formats[0] || {};
  // 咪咕的可用音质挂在 audioFormats 上：SQ/ZQ=无损、HQ=320k、PQ=128k。
  // 列表里的音质标签用这个，搜索时就能看出这首歌最高能到哪一档。
  const bestFormat = formats.find((f) => f.formatType === 'SQ' || f.formatType === 'ZQ')
    ? 'SQ'
    : formats.find((f) => f.formatType === 'HQ')
      ? 'HQ'
      : formats.length
        ? 'PQ'
        : '';
  const bestBr = bestFormat === 'SQ' ? 1000000 : bestFormat === 'HQ' ? 320000 : bestFormat ? 128000 : 0;
  let duration = normalizeDuration(item.duration);
  // 搜索结果常常不带时长，用「文件大小 ÷ 码率」估一个，列表里才不会显示 -
  // 注意要按 best 这一条自己的格式换算码率，别用「最高档」的码率去算，
  // 否则一首 128k 的歌会被算成四分之一的时长
  if (!duration && best.size > 0) {
    const estBr =
      best.formatType === 'SQ' || best.formatType === 'ZQ'
        ? 1000000
        : best.formatType === 'HQ'
          ? 320000
          : 128000;
    duration = Math.round((best.size * 8) / estBr);
  }
  return {
    id: contentId,
    source: 'migu',
    name: firstNonEmpty(item.name, item.songName, item.title),
    artist: pickArtist(item) || '未知歌手',
    album: firstNonEmpty(item.albums?.[0]?.name, item.album),
    albumId: firstNonEmpty(item.albumId, item.albums?.[0]?.id),
    duration,
    size: best.size || 0,
    bitrate: bestBr,
    cover: pickImage(item.imgItems || item.albumImgs, item.img1 || item.img2 || item.img3),
    link: contentId ? `https://music.migu.cn/v3/music/song/${contentId}` : '',
    // chargeAuditions=1 表示收费试听，直接不让它出现在列表里
    isVip: String(item.chargeAuditions || '') === '1',
    extra: {
      contentId,
      copyrightId: firstNonEmpty(item.copyrightId),
      songId: firstNonEmpty(item.songId),
      albumId: firstNonEmpty(item.albumId, item.albums?.[0]?.id),
      resourceType: best.resourceType || '2',
      formatType: best.formatType || '',
    },
  };
}

async function search(keyword, limit = 10) {
  const tokens = String(keyword || '')
    .trim()
    .split(/[\s,，、/|]+/)
    .filter(Boolean);
  // 咪咕对「稻香 周杰伦」这种整串只返回少量杂项，原唱反而不在前 10；
  // 同时再按每个词单独搜一次，合并后按歌名/歌手命中排序，原唱才不会被截掉。
  const queries = Array.from(new Set([keyword, ...tokens].map((s) => String(s || '').trim()).filter(Boolean)));
  const settled = await Promise.allSettled(queries.map((q) => fetchSearch(q, 20)));
  const fulfilled = settled.filter((r) => r.status === 'fulfilled');
  if (!fulfilled.length) throw settled[0]?.reason || new Error('咪咕搜索失败');

  const merged = [];
  const seen = new Set();
  for (const r of fulfilled) {
    for (const song of r.value) {
      const key = song.extra?.contentId || song.id;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(song);
    }
  }

  const max = Math.min(Math.max(limit, 1), 30);
  const songs = merged
    .map((song, idx) => ({ song, idx, s: localRelevance(keyword, song) }))
    .sort((a, b) => (b.s - a.s) || (a.idx - b.idx))
    .slice(0, max)
    .map((x) => x.song);

  // chargeAuditions=1 只说明「部分音质要会员」，并不代表整首不能播：
  // 不少原唱会保留一条免费的 128k 全曲地址，只看标记会把它们全部误杀。
  // 这里按 go-music-dl 的做法实际探一次 PQ，全曲可用就把 isVip 降回 false，
  // 真正只有试听片段的仍然留在 VIP 里被过滤。
  await mapLimit(songs.filter((s) => s.isVip && s.duration > 0), 4, async (song) => {
    try {
      const r = await withTimeout(getPlayUrl(song, 'standard'), 6000, '咪咕试听探测');
      song.isVip = false;
      song.extra.freeTone = r.tone || 'PQ';
      song.extra.freeBr = r.br;
    } catch (e) {
      song.extra.vipError = e.message;
    }
  });

  return songs;
}

async function fetchSearch(keyword, pageSize) {
  const params = new URLSearchParams({
    ua: 'Android_migu',
    version: '5.0.1',
    text: keyword,
    pageNo: '1',
    pageSize: String(Math.min(Math.max(pageSize, 1), 30)),
    searchSwitch: '{"song":1,"album":0,"singer":0,"tagSong":0,"mvSong":0,"songlist":0,"bestShow":1}',
  });
  const { data } = await getJSON(
    'http://pd.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do?' + params,
    { headers: { 'User-Agent': UA_IOS, Referer: REFERER }, timeout: 20000 }
  );
  if (data?.code && data.code !== '000000') throw new Error(`咪咕：${data.info || data.code}`);
  const list = data?.songResultData?.result || [];
  return list.map(mapSong).filter(Boolean).slice(0, Math.min(Math.max(pageSize, 1), 30));
}

function localNorm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[（(【\[][^）)】\]]*[）)】\]]/g, '')
    .replace(/\s*[-–—·|]\s*.*$/, '')
    .replace(/[^\w\u4e00-\u9fa5]/g, '');
}

function localRelevance(keyword, song) {
  const tokens = String(keyword || '')
    .trim()
    .split(/[\s,，、/|]+/)
    .map(localNorm)
    .filter(Boolean);
  const name = localNorm(song.name);
  const artist = localNorm(song.artist);
  let titleHit = false;
  let artistHit = false;
  for (const t of tokens) {
    if (name === t || name.includes(t) || t.includes(name)) titleHit = true;
    if (artist.includes(t) || t.includes(artist)) artistHit = true;
  }
  let s = (titleHit ? 100 : 0) + (artistHit ? 40 : 0) + (titleHit && artistHit ? 20 : 0);
  if (/(live|cover|remix|dj|伴奏|翻唱|现场|片段|试听|版)/i.test(song.name || '')) s -= 25;
  return s;
}

async function mapLimit(list, limit, fn) {
  const queue = list.slice();
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) {
      const item = queue.shift();
      await fn(item);
    }
  });
  await Promise.all(workers);
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label}超时`)), ms)),
  ]);
}

const MAGIC = [
  Buffer.from('fLaC'),
  Buffer.from('OggS'),
  Buffer.from('ID3'),
  Buffer.from('RIFF'),
];

function looksLikeAudio(buf) {
  if (!buf || buf.length < 4) return false;
  if (MAGIC.some((m) => buf.subarray(0, m.length).equals(m))) return true;
  if (buf.length >= 8 && buf.subarray(4, 8).toString('latin1') === 'ftyp') return true;
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
}

function contentRangeTotal(headers) {
  const range = String(headers?.['content-range'] || '');
  const total = Number(range.split('/').pop());
  if (Number.isFinite(total) && total > 0) return total;
  const len = Number(headers?.['content-length']);
  return Number.isFinite(len) && len > 0 ? len : 0;
}

/**
 * 验证一个地址到底是不是完整音频。
 * 咪咕会给会员歌返回「试听中」但 URL 实际是整首文件；也会真的只给 60 秒片段。
 * 因此不能只看 dialog，必须用 Range 拿总字节数，再按歌曲时长估完整文件大小。
 */
async function probeStream(url, { duration = 0, bitrate = 128000 } = {}) {
  const res = await getText(url, {
    headers: { 'User-Agent': UA_ANDROID, Referer: 'https://music.migu.cn/', Range: 'bytes=0-63' },
    timeout: 8000,
  });
  if (!res.buffer?.length || !looksLikeAudio(res.buffer)) {
    throw new Error('返回的不是音频');
  }
  const total = contentRangeTotal(res.headers);
  const expected = duration > 0 ? (duration * bitrate) / 8 : 0;
  // 明显小于整首体积说明拿到的是试听切片；允许 40% 的码率/封装误差
  if (total > 0 && expected > 0 && total < expected * 0.6) {
    throw new Error(`只拿到试听片段（${Math.round(total / 1024)}KB / 约${Math.round(expected / 1024)}KB）`);
  }
  return { size: total, partial: false };
}

async function getPlayUrl(song, quality) {
  const extra = song.extra || {};
  const contentId = extra.contentId || song.id;
  if (!contentId) throw new Error('缺少咪咕 contentId');

  const errors = [];
  // 音质档位 → tone 候选链：无损档尝试 SQ（多数要会员，失败自动降 HQ/PQ）；
  // 标准档直接要 PQ(128k)，拿不到再退 HQ
  const q = (typeof quality === 'string' ? quality : '') || '';
  const chain = q === 'standard' ? ['PQ', 'HQ'] : q === 'high' ? ['HQ', 'PQ'] : ['SQ', 'HQ', 'PQ'];
  for (const tone of chain) {
    const params = new URLSearchParams({
      netType: '01',
      resourceType: extra.resourceType || '2',
      contentId,
      toneFlag: tone,
    });
    if (extra.copyrightId) params.set('copyrightId', extra.copyrightId);
    if (extra.songId) params.set('songId', extra.songId);
    if (extra.albumId) params.set('albumId', extra.albumId);

    let data;
    try {
      ({ data } = await getJSON(
        'https://c.musicapp.migu.cn/MIGUM2.0/v2.1/content/listen-url?' + params,
        {
          headers: { 'User-Agent': UA_ANDROID, channel: '0146832', version: '7.41.13', Referer: 'https://music.migu.cn/' },
          timeout: 20000,
        }
      ));
    } catch (e) {
      errors.push(e.message);
      continue;
    }

    const dialog = String(data?.data?.dialogInfo?.text || '');
    const dialogNote = dialog ? `${tone}：${dialog}` : '';
    let url = String(data?.data?.url || '').trim();
    if (!url) {
      errors.push(dialogNote || `${tone} 无地址`);
      continue;
    }
    if (url.startsWith('//')) url = 'https:' + url;
    if (url.startsWith('ftp://218.200.160.122:21/')) {
      url = 'https://freetyst.nf.migu.cn/' + url.slice('ftp://218.200.160.122:21/'.length);
    }

    const fmt = String(data?.data?.formatType || tone).toUpperCase();
    const br = fmt === 'SQ' || fmt === 'ZQ' || fmt === 'ZQ24' || fmt === 'ZQ32'
      ? 1000000
      : fmt === 'HQ'
        ? 320000
        : 128000;

    // 不因为「会员歌曲试听中」直接丢弃：有些地址实际就是整首，
    // 必须用文件大小验证；真的只有片段才继续降档/报错。
    try {
      const probe = await probeStream(url, { duration: song.duration || Number(data?.data?.auditionsLength) || 0, bitrate: br });
      return {
        url,
        type: TONE_EXT[fmt] || 'mp3',
        br,
        tone,
        size: probe.size || undefined,
      };
    } catch (e) {
      errors.push(`${tone}：${dialog || e.message}`);
    }
  }

  throw new Error('咪咕取流失败：' + (errors[0] || '无可用地址'));
}

async function getLyric(song) {
  const extra = song.extra || {};
  const contentId = extra.contentId || song.id;
  if (!contentId) throw new Error('缺少咪咕 contentId');
  const params = new URLSearchParams({ resourceId: contentId, resourceType: '2' });
  const { data } = await getJSON(
    'http://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do?' + params,
    { headers: { 'User-Agent': UA_IOS, Referer: REFERER }, timeout: 20000 }
  );
  const lrcUrl = normalizeImage(firstNonEmpty(data?.resource?.[0]?.lrcUrl, data?.resource?.[0]?.lyricUrl));
  if (!lrcUrl) throw new Error('咪咕暂无歌词');
  const res = await getText(lrcUrl, { headers: { 'User-Agent': UA_IOS }, timeout: 15000 });
  if (!res.text.trim()) throw new Error('咪咕暂无歌词');
  return { lrc: res.text, tlyric: '' };
}

/** 歌单搜索：同一个 search_all.do，靠 searchSwitch 只开 songlist */
async function searchPlaylists(keyword, limit = 12) {
  const params = new URLSearchParams({
    ua: 'Android_migu',
    version: '5.0.1',
    text: keyword,
    pageNo: '1',
    pageSize: String(Math.min(Math.max(limit, 1), 30)),
    searchSwitch: '{"song":0,"album":0,"singer":0,"tagSong":0,"mvSong":0,"songlist":1,"bestShow":1}',
  });
  const { data } = await getJSON(
    'http://pd.musicapp.migu.cn/MIGUM2.0/v1.0/content/search_all.do?' + params,
    { headers: { 'User-Agent': UA_IOS, Referer: REFERER }, timeout: 20000 }
  );
  const list = data?.songListResultData?.result || [];
  return list.slice(0, limit).map((it) => ({
    id: String(it.id),
    source: 'migu',
    kind: 'playlist',
    name: String(it.name || '').trim(),
    cover: normalizeImage(it.musicListPicUrl) || pickImage(it.imgItems),
    trackCount: Number(it.musicNum) || 0,
    playCount: Number(it.playNum) || 0,
    creator: String(it.ownerName || it.userName || '').trim(),
    description: (Array.isArray(it.ts) ? it.ts.join(' / ') : '') || '',
    link: `https://music.migu.cn/v3/music/playlist/${it.id}`,
  }));
}

/** 歌单曲目：MIGUM3.0 resource/playlist/song */
async function getPlaylistDetail(id) {
  const info = { name: '', cover: '', description: '', creator: '' };
  try {
    const { data } = await getJSON(
      `https://app.c.nf.migu.cn/MIGUM3.0/resource/playlist/v2.0?playlistId=${encodeURIComponent(id)}`,
      { headers: { 'User-Agent': UA_ANDROID, Referer: REFERER }, timeout: 15000 }
    );
    const d = data?.data || {};
    info.name = String(d.title || d.name || '').trim();
    info.description = String(d.summary || d.intro || '').trim();
    info.creator = String(d.ownerName || d.userName || '').trim();
    info.cover = pickImage(d.imgItems, d.musicListPicUrl || d.pic || '');
  } catch {
    /* 拿不到信息不影响听歌 */
  }

  const songs = [];
  for (let pageNo = 1; pageNo <= 4; pageNo++) {
    const params = new URLSearchParams({
      playlistId: String(id),
      pageNo: String(pageNo),
      pageSize: '50',
    });
    const { data } = await getJSON(
      'https://app.c.nf.migu.cn/MIGUM3.0/resource/playlist/song/v2.0?' + params,
      { headers: { 'User-Agent': UA_ANDROID, Referer: REFERER }, timeout: 22000 }
    );
    const list = data?.data?.songList || [];
    if (!list.length) break;
    for (const item of list) {
      const song = mapSong(item);
      if (song) songs.push({ ...song, rank: songs.length + 1 });
    }
    if (!data?.data?.hasNext) break;
  }
  if (!songs.length) throw new Error('咪咕歌单暂无可用曲目');
  return {
    playlist: {
      id: String(id),
      source: 'migu',
      kind: 'playlist',
      name: info.name || '咪咕歌单',
      cover: info.cover,
      trackCount: songs.length,
      creator: info.creator,
      description: info.description,
      link: `https://music.migu.cn/v3/music/playlist/${id}`,
    },
    songs,
  };
}

module.exports = {
  id: 'migu',
  name: '咪咕',
  color: '#00b8e6',
  search,
  getPlayUrl,
  getLyric,
  searchPlaylists,
  getPlaylistDetail,
};

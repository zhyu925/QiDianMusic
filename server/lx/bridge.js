'use strict';

/**
 * 自有音源 → 洛雪音源脚本 的桥接。
 *
 * 两边的模型不一样：
 *   本项目 song：{ id, source, name, artist, album, extra:{ rid/songmid/hash/copyrightId } }
 *   洛雪 musicInfo：{ songmid, hash, copyrightId, albumId, name, singer, albumName, source }
 * 而且不同脚本挑的字段不一样（酷我读 hash、QQ 读 songmid、咪咕读 copyrightId），
 * 所以这里造一个「全字段兜底对象」：每个 ID 位都填上同名同源的值，
 * 让脚本自己取到它认识的那个，不必为每个脚本写一套映射。
 */

// 自有音源 id → 洛雪平台键
const PLATFORM = {
  netease: 'wy',
  qq: 'tx',
  kuwo: 'kw',
  kugou: 'kg',
  migu: 'mg',
};

// 洛雪平台键 → 自有音源 id（反向，用于展示）
const SOURCE_OF = Object.fromEntries(Object.entries(PLATFORM).map(([k, v]) => [v, k]));

/** 本项目音质档位 → 洛雪音质串（脚本按自己的 qualitys 声明取舍） */
function toLxQuality(level) {
  switch (level) {
    case 'hires':
      return 'flac24bit';
    case 'lossless':
      return 'flac';
    case 'high':
      return '320k';
    case 'standard':
      return '128k';
    default:
      return '320k';
  }
}

/** 洛雪音质串 → 该档的名义码率/格式，取流后当兜底值用 */
const QUALITY_INFO = {
  '128k': { br: 128000, type: 'mp3' },
  '192k': { br: 192000, type: 'mp3' },
  '320k': { br: 320000, type: 'mp3' },
  flac: { br: 999000, type: 'flac' },
  flac24bit: { br: 2400000, type: 'flac' },
  hires: { br: 2400000, type: 'flac' },
  atmos: { br: 448000, type: 'm4a' },
  atmos_plus: { br: 448000, type: 'm4a' },
  master: { br: 2400000, type: 'flac' },
};

/**
 * 本项目的 song → 洛雪 musicInfo。
 * 拿不到对应平台 ID 时返回 null（比如 B 站、千千的曲子没有洛雪平台标识）。
 */
function toMusicInfo(song) {
  const platform = PLATFORM[song?.source];
  if (!platform) return null;
  const e = song.extra || {};

  let id = '';
  if (platform === 'wy') id = e.songId || song.id;
  else if (platform === 'tx') id = e.songmid || e.songId || song.id;
  else if (platform === 'kw') id = e.rid || song.id;
  else if (platform === 'kg') id = e.hash || song.id;
  else if (platform === 'mg') id = e.copyrightId || e.songId || song.id;

  if (!id) return null;

  const info = {
    source: platform,
    name: song.name || '',
    singer: song.artist || '',
    albumName: song.album || '',
    albumId: String(song.albumId || e.albumId || ''),
    interval: song.duration ? `0${String(Math.floor(song.duration / 60)).padStart(2, '0')}:${String(song.duration % 60).padStart(2, '0')}` : '',
    // 各平台自己的主键 + 一堆别名，让不同脚本都能取到
    songmid: String(id),
    songId: String(id),
    id: String(id),
    hash: String(id),
    rid: String(id),
    musicId: String(id),
    musicrid: platform === 'kw' ? `MUSIC_${id}` : String(id),
    mid: String(id),
    albumAudioId: String(id),
    copyrightId: String(id),
  };
  // 平台专有哈希：酷我有独立 hash（MUSIC_xx），酷狗有 HQ/SQ hash
  if (platform === 'kg' && e.hash) {
    info.hash = e.hash;
    info.albumAudioId = e.hash;
  }
  if (platform === 'mg' && e.copyrightId) info.copyrightId = e.copyrightId;
  if (platform === 'kw' && e.rid) info.hash = `MUSIC_${e.rid}`;
  return info;
}

/** 洛雪音质串 → 本项目音质档位名（给 quality.labelOf 用） */
function levelOf(lxQuality) {
  switch (lxQuality) {
    case 'flac24bit':
    case 'hires':
    case 'master':
      return 'hires';
    case 'flac':
      return 'lossless';
    case '320k':
      return 'high';
    default:
      return 'standard';
  }
}

module.exports = { PLATFORM, SOURCE_OF, toMusicInfo, toLxQuality, levelOf, QUALITY_INFO };

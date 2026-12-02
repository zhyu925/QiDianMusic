'use strict';

const sources = require('./sources');
const qualityMod = require('./lib/quality');
const { parseLrc, mergeTranslation } = require('./lib/lrc');
const lxSources = require('./lx/registry');
const store = require('./store');

const SEARCH_TIMEOUT = 12000;
// 音乐磁场要在首查时先走论坛登录，冷启动会比其它源多几秒；单独放宽，
// 避免刚打开 App 搜「大鱼」时 hifini 被判超时，列表里又看不到原唱帖。
const HIFINI_TIMEOUT = 19000;

function timeoutFor(src) {
  return src && src.id === 'hifini' ? HIFINI_TIMEOUT : SEARCH_TIMEOUT;
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} 超时`)), ms)),
  ]);
}

function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s\-_/、,，.。()（）[\]【】'"`~!@#$%^&*+=|\\:;?<>]/g, '')
    .replace(/[\u200b-\u200f\uFEFF]/g, '');
}

/** 搜索框里常写成「歌名 歌手」，拆开分别匹配，不能把整串当成一个歌名。 */
function queryTokens(keyword) {
  return String(keyword || '')
    .trim()
    .split(/[\s,，、/|]+/)
    .map(normalize)
    .filter(Boolean)
    .slice(0, 4);
}

function nameMatchScore(token, song) {
  const n = normalize(song.name);
  const nb = baseTitle(song.name);
  if (!token || (!n && !nb)) return 0;
  if (nb === token || n === token) return 100;
  if (n.startsWith(token)) return 84 - Math.min(n.length - token.length, 20) * 0.5;
  if (n.includes(token)) return 58 - Math.min(n.length - token.length, 20) * 0.5;
  if (token.includes(n) && n.length >= 2) return 46;
  return 0;
}

function artistMatchScore(token, artist) {
  const a = normalize(artist);
  if (!token || !a) return 0;
  if (a === token) return 96;
  if (a.includes(token)) return 88 - Math.min(a.length - token.length, 30) * 0.3;
  if (token.includes(a)) return 70;
  return 0;
}

/**
 * 简易相关度：歌名命中 + 歌手命中，两者取高再叠加。
 * 搜索语是歌手名时（如「王菲」），必须让该歌手本人的作品排在前面，
 * 而不是那些歌名里恰好带着这几个字的合作曲。
 */
function score(keyword, song) {
  const k = normalize(keyword);
  const tokens = queryTokens(keyword);
  const a = normalize(song.artist);
  if (!k || (!normalize(song.name) && !a)) return 0;

  let artistScore = 0;
  let nameScore = 0;
  for (const token of tokens.length ? tokens : [k]) {
    artistScore = Math.max(artistScore, artistMatchScore(token, song.artist));
    nameScore = Math.max(nameScore, nameMatchScore(token, song));
  }

  let s = Math.max(artistScore, nameScore);
  if (artistScore > 0 && nameScore > 0) s += 4;
  // 同时命中歌名和歌手的「歌名 歌手」查询，直接给最高优先级
  if (tokens.length >= 2 && nameScore >= 84 && artistScore >= 70) s = Math.max(s, 104);
  // 「晴天 周杰伦」却出来一个歌手叫「十二月」的翻唱：歌手完全不匹配，降权
  if (tokens.length >= 2 && !tokens.some((t) => artistMatchScore(t, song.artist) >= 70)) s -= 30;
  // 歌名+歌手查询里，只有歌手对上、歌名完全没对上的其它作品，不能跟在原唱旁边
  if (tokens.length >= 2 && nameScore === 0) s -= 35;
  // 合作曲降权：feat. 里带关键词的歌，通常不是用户想找的那首
  if (/(?:feat|ft)\.?\s/i.test(song.name || '') && nameScore < 100) s -= 12;
  // 版本降权：Live / 翻唱 / 伴奏 / 片段版 不该排在录音室版前面；
  // 「唱片版 / 原版 / 录音室版 / Album Version」反而是原唱，不能误伤
  if (isVersionName(song.name)) s *= 0.62;
  // 综艺 / 晚会 / 演唱会现场：这类标题多半是节目翻唱，比普通翻唱还要靠后
  if (SHOW_RE.test(song.name || '')) s *= 0.5;
  // 试听片段：不足 60 秒的基本不是用户想听的那首
  if (song.duration && song.duration < 60) s *= 0.5;
  return Math.max(0, Math.round(s * 10) / 10);
}

function isVersionName(name) {
  const s = String(name || '');
  // 这些「版」是原唱录音室版本，不是翻唱
  if (/唱片版|原版|录音室版|录音室|studio\s*version|album\s*version|original\s*version/i.test(s)) return false;
  return VERSION_RE.test(s);
}

/** 去掉括号里的节目名/版本说明，用来把同一首歌的不同标题归到一起 */
function baseTitle(name) {
  return normalize(
    String(name || '')
      // 括号里的副标题（动漫印象曲 / 节目名 / 版本说明）
      .replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ')
      // 「大鱼 - 动画电影印象曲」这类尾巴
      .replace(/\s*[-–—·|]\s*.*$/, '')
  );
}

/**
 * 原唱加权：同一首歌（同 base 标题）如果某个歌手在多个音源都出现，
 * 大概率是原唱（各平台都收录了录音室版）；节目翻唱往往只有一两家有。
 */
function originSupport(merged) {
  const map = new Map();
  for (const song of merged) {
    const b = baseTitle(song.name);
    const a = normalize(song.artist);
    if (!b || !a) continue;
    const key = `${b}|${a}`;
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(song.source);
  }
  return map;
}

/**
 * 多音源并发搜索。
 * 结果按「与关键词的匹配度」排序，同分时按音源顺序交错，保证各源都能露出。
 */
async function searchAll(keyword, sourceIds, limitPerSource = 10) {
  const list = (sourceIds && sourceIds.length ? sourceIds : sources.ORDER)
    .map((id) => sources.get(id))
    .filter(Boolean);

  const settled = await Promise.all(
    list.map(async (src) => {
      try {
        const songs = await withTimeout(src.search(keyword, limitPerSource), timeoutFor(src), src.name);
        return { id: src.id, songs: songs || [], error: null };
      } catch (e) {
        return { id: src.id, songs: [], error: e.message || '搜索失败' };
      }
    })
  );

  // 交错合并
  const merged = [];
  const max = Math.max(0, ...settled.map((s) => s.songs.length));
  for (let i = 0; i < max; i++) {
    for (const group of settled) {
      if (group.songs[i]) merged.push(group.songs[i]);
    }
  }

  // 先按「同歌同歌手」合并：各家都有一份，列表里没必要重复出现。
  // 同一组里优先留非会员的那个版本（会员那份换源时还能再找回来）。
  const groups = new Map();
  for (const song of merged) {
    const artist = normalize(song.artist);
    const isVersion = isVersionName(song.name || '') || SHOW_RE.test(song.name || '');
    // 版本 / 节目标题单独成组，避免把「晴天」和「晴天 (Live)」并成一首
    const key = `${isVersion ? normalize(song.name) : baseTitle(song.name)}|${artist}|${isVersion ? 'v' : ''}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(song);
  }
  const unique = [];
  // 同名同歌手合并：默认只留一条，但音乐磁场（完整音源帖）和咪咕（原唱最全，
  // 尤其晚会/影视主题曲）这两家要同时保留 —— 用户明确要求「两边都搜出来就都留」。
  // 其余音源仍只留一条，避免列表被同一首歌刷屏。
  const PICK_ORDER = ['hifini', 'migu', 'qq', 'netease', 'kugou', 'kuwo', 'qianqian', 'bilibili'];
  const KEEP_MULTI = ['hifini', 'migu'];
  const pickRank = (s) => {
    const i = PICK_ORDER.indexOf(s.source);
    return i < 0 ? PICK_ORDER.length : i;
  };
  const bestOf = (arr) => {
    const free = arr.filter((s) => !s.isVip);
    const pool = free.length ? free : arr;
    return pool.slice().sort((a, b) => pickRank(a) - pickRank(b))[0];
  };
  for (const [, group] of groups) {
    // 同一音源内部先各自去重（一源多帖只留最优的一条）
    const bySource = new Map();
    for (const song of group) {
      const arr = bySource.get(song.source) || [];
      arr.push(song);
      bySource.set(song.source, arr);
    }
    const others = [];
    let keptMulti = 0;
    for (const [srcId, arr] of bySource) {
      const pick = bestOf(arr);
      if (KEEP_MULTI.includes(srcId)) {
        unique.push(pick);
        keptMulti++;
      } else others.push(pick);
    }
    // 没有 hifini / 咪咕 兜着时才补一个其它源的代表，否则同一首歌会重复出现三次
    if (!keptMulti && others.length) unique.push(bestOf(others));
  }

  const support = originSupport(merged);
  // 原唱判定：同一个 base 标题下，跨源出现最多的歌手
  const topArtist = new Map();
  for (const song of merged) {
    const base = baseTitle(song.name);
    const artist = normalize(song.artist);
    const hits = support.get(`${base}|${artist}`)?.size || 0;
    const cur = topArtist.get(base);
    if (!cur || hits > cur.hits) topArtist.set(base, { artist, hits });
  }

  // 会员曲目一律不进主列表：即使它可能是原唱，取不到流也只会让用户点出一堆「无音源」。
  // 原唱由跨源共识加权负责排位，但不再把会员原唱破格放进可播列表。
  const playable = [];
  const vip = [];
  for (const song of unique) {
    (song.isVip ? vip : playable).push(song);
  }

  const rank = (list) => {
    const tokens = queryTokens(keyword);
    const scored = list.map((song, idx) => {
      let s = score(keyword, song);
      const base = baseTitle(song.name);
      const artist = normalize(song.artist);
      const hits = support.get(`${base}|${artist}`)?.size || 1;
      // 跨源一致 = 原唱候选：每多一个音源 +3 分，最多 +12
      s += Math.min(hits - 1, 4) * 3;
      // 原唱标记：跨源≥2 家都收录、且是该歌出现最多的歌手、标题确实对得上关键词。
      // 这类条目在列表里打「原唱」标，并整体提到最前面（用户明确要求原唱前置）。
      const top = topArtist.get(base);
      const nameRelated = (tokens.length ? tokens : [normalize(keyword)]).some(
        (t) => nameMatchScore(t, song) >= 46
      );
      const isOriginal =
        hits >= 2 &&
        !!top &&
        top.artist === artist &&
        top.hits >= 2 &&
        nameRelated &&
        !isVersionName(song.name || '') &&
        !SHOW_RE.test(song.name || '');
      if (isOriginal) s += 8;
      return { song, idx, s, isOriginal };
    });
    scored.sort((a, b) => (b.isOriginal - a.isOriginal) || (b.s - a.s) || (a.idx - b.idx));
    return scored.map((x) => ({
      ...x.song,
      matchScore: Math.round(x.s),
      isOriginal: x.isOriginal || undefined,
    }));
  };

  return {
    songs: rank(playable),
    vipSongs: rank(vip),
    hidden: vip.length,
    stats: settled.map((g) => ({ source: g.id, count: g.songs.length, error: g.error })),
  };
}

// 版本词：命中即降权（搜索）或排除（换源）。
// 英文词加词边界避免 Alive / Olive 误伤；`（xx版）` 兜住烟嗓版/作业版/奥特曼版这类列举不完的改版。
const VERSION_RE =
  /(\b(?:live|cover|remix|dj|inst|demo|ktv|mashup|acoustic|unplugged|version)\b|翻唱|翻自|伴奏|纯音乐|片段|试听|现场|演唱会|烟嗓|抖音|声版|加快|加速|降速|慢摇|升调|降调|清唱|教学|改编|串烧|致敬|模仿|[（(][^）)]{0,14}版[）)])/i;

// 综艺 / 晚会 / 演出场次：歌名里带这些，几乎都是节目翻唱或现场版
const SHOW_RE =
  /(好声音|歌手20\d{2}|当打之年|蒙面唱将|天赐的声音|我们的歌|声生不息|超女|快男|春晚|中秋晚会|元宵晚会|跨年|晚会|音乐节|巡演|歌友会|粉丝见面会|演唱会|livehouse|[（(][^）)]{0,24}(季|期|盛典|之夜|演唱会|巡演)[）)])/i;

/** 换源时挑选同名同歌手的最佳候选，避免匹配到翻唱/伴奏 */
function pickBestCandidate(original, candidates) {
  const on = normalize(original.name);
  const oa = normalize((original.artist || '').split(/[、,/&]/)[0]);
  const scored = [];
  for (const c of candidates) {
    // 换源换到会员曲，等于把用户送进死角
    if (c.isVip) continue;
    const cn = normalize(c.name);
    const ca = normalize((c.artist || '').split(/[、,/&]/)[0]);
    let s = 0;
    if (cn === on) s += 100;
    else if (cn.includes(on) || on.includes(cn)) s += 35;
    else continue;
    if (oa && ca && (ca.includes(oa) || oa.includes(ca))) s += 60;
    if (isVersionName(c.name)) s -= 40;
    // 时长差超过 25 秒视为不同版本
    if (original.duration && c.duration && Math.abs(original.duration - c.duration) > 25) s -= 30;
    scored.push({ c, s });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored[0] && scored[0].s >= 60 ? scored[0].c : null;
}

/** 取流：本音源失败时自动换源（对应 go-music-dl 的「换源」） */
async function resolvePlayUrl(song, quality) {
  const pref = qualityMod.normalizeQuality(quality);
  const primary = sources.get(song.source);
  const tried = [];
  let best = null;

  // 档位序号：0 = 最高。用来在换源候选里挑「比现在更好」的那个
  const rankOf = (info) => qualityMod.LEVELS.indexOf(qualityMod.levelOf(info.br, info.type));

  if (primary) {
    try {
      const r = await primary.getPlayUrl(song, quality);
      if (r?.url) best = { ...r, source: song.source, song };
    } catch (e) {
      tried.push(`${primary.name}：${e.message}`);
    }
  }

  // 用户明确选了档位、本音源却没给到（静默降级成低码率）：换源找更接近的
  if (best && qualityMod.satisfies(pref, best.br, best.type)) return best;

  // 换源：用「歌名 + 歌手」在其它音源找同名曲
  const query = `${song.name} ${(song.artist || '').split(/[、,/&]/)[0]}`.trim();
  const others = sources.all().filter((s) => s.id !== song.source);
  for (const src of others) {
    try {
      const candidates = await withTimeout(src.search(query, 8), timeoutFor(src), src.name);
      const pick = pickBestCandidate(song, candidates || []);
      if (!pick) continue;
      const r = await src.getPlayUrl(pick, quality);
      if (!r?.url) continue;
      const cand = { ...r, source: src.id, song: pick, switched: true };
      if (!best || rankOf(cand) < rankOf(best)) best = cand;
      if (qualityMod.satisfies(pref, best.br, best.type)) return best;
    } catch (e) {
      tried.push(`${src.name}：${e.message}`);
    }
  }
  // 第三层：洛雪增强源（中转聚合）。只在前两层没拿到目标档位时启用，
  // 它们无法按平台保证音质，返回后仍以实测码率/文件头为准（见 lx/registry.js）。
  if (store.getState()?.settings?.lxFallback !== false) {
    try {
      const hit = await lxSources.resolve(song, pref, best);
      if (hit) {
        return {
          url: hit.url,
          br: hit.br,
          type: hit.type,
          source: song.source,
          song,
          // 记下这次是哪个中转源救回来的，排障时能一眼看出
          lx: hit.plugin,
        };
      }
    } catch (e) {
      tried.push(`增强源：${e.message}`);
    }
  }

  if (best) return best;
  throw new Error(tried[0] || '所有音源都没有可播放的地址');
}

/** 歌词：本音源失败后用网易云按歌名+歌手兜底 */
async function resolveLyric(song) {
  const tidy = (lines) => {
    // 用去掉副标题的主歌名比对，「大鱼-《大鱼海棠》…」这种长标题也能认出署名行
    const name = baseTitle(song.name) || normalize(song.name);
    const artist = normalize((song.artist || '').split(/[、,/&]/)[0]);
    return (lines || []).filter((l) => {
      const text = String(l.text || '').trim();
      if (!text) return false;
      const norm = normalize(text);
      if (!norm) return false;
      // 「大鱼 - 周深」这类把歌名歌手当第一句的署名行，唱出来很怪
      if (name && artist && norm === name + artist) return false;
      return true;
    });
  };

  const primary = sources.get(song.source);
  if (primary?.getLyric) {
    try {
      const r = await primary.getLyric(song);
      if (r?.lrc && r.lrc.trim()) {
        return {
          lrc: r.lrc,
          lines: tidy(mergeTranslation(parseLrc(r.lrc), parseLrc(r.tlyric || ''))),
          from: song.source,
        };
      }
    } catch {
      /* 落到兜底 */
    }
  }

  const netease = sources.get('netease');
  try {
    const query = `${song.name} ${(song.artist || '').split(/[、,/&]/)[0]}`.trim();
    const candidates = await netease.search(query, 5);
    const best = candidates.find((c) => score(song.name, c) >= 50) || candidates[0];
    if (best) {
      const r = await netease.getLyric(best);
      if (r?.lrc) {
        return {
          lrc: r.lrc,
          lines: tidy(mergeTranslation(parseLrc(r.lrc), parseLrc(r.tlyric || ''))),
          from: 'netease',
        };
      }
    }
  } catch {
    /* ignore */
  }
  return { lrc: '', lines: [], from: null };
}

/** 音乐磁场帖子里挂的百度网盘（高音质原文件）地址与提取码 */
async function resolveNetdisk(song) {
  const src = sources.get(song.source);
  if (!src || !src.getNetdisk) throw new Error('该音源没有网盘资源');
  return src.getNetdisk(song);
}

module.exports = { searchAll, resolvePlayUrl, resolveLyric, resolveNetdisk, score, normalize };

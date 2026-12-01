'use strict';

/**
 * B 站音源
 * 搜索: api.bilibili.com/x/web-interface/search/type（按视频搜，标题里往往带「无损/Hi-Res」）
 * 取流: x/player/playurl?fnval=80 → dash.audio 里取最高码率那条
 * 歌词: B 站没有歌词接口，交给 aggregate 用网易云兜底
 *
 * 视频搜索只给 bvid，要再查一次 view 才能拿到 cid，所以并发限制在 6 条以内。
 * 取流出来的地址带 Referer 校验，必须由本地服务代理转发（见 SOURCE_HEADERS）。
 */

const { getJSON } = require('../lib/http');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
// 少任何一个都会被 B 站风控拦成 412 的 HTML 页面
const HEADERS = {
  'User-Agent': UA,
  Referer: 'https://www.bilibili.com/',
  Origin: 'https://www.bilibili.com',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

/**
 * 光有请求头还不够：同一出口 IP 连续请求十几次就开始返回 -412，
 * 拿到 buvid3 / buvid4 种子 cookie 之后再发就稳得多。缓存 30 分钟。
 */
let cookieCache = { value: '', at: 0 };
async function getCookie(force = false) {
  if (!force && cookieCache.value && Date.now() - cookieCache.at < 30 * 60 * 1000) return cookieCache.value;
  try {
    const { data } = await getJSON('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: HEADERS,
      timeout: 10000,
    });
    const b3 = data?.data?.b_3;
    const b4 = data?.data?.b_4;
    if (b3) {
      cookieCache = { value: `buvid3=${b3}${b4 ? `; buvid4=${b4}` : ''}; b_nut=${Math.floor(Date.now() / 1000)}`, at: Date.now() };
      return cookieCache.value;
    }
  } catch {
    /* 拿不到 cookie 也照样试一次裸请求 */
  }
  return '';
}

// -412 / -352 是风控码，换一个 cookie 重试一次通常就好了
async function biliGet(url, timeout = 20000) {
  const cookie = await getCookie();
  const send = (c) => getJSON(url, { headers: c ? { ...HEADERS, Cookie: c } : HEADERS, timeout });
  let first;
  try {
    first = await send(cookie);
  } catch (e) {
    // 被风控时返回的是 412 的 HTML，解析直接抛错——换 cookie 再试一次
    const fresh = await getCookie(true);
    if (fresh && fresh !== cookie) return send(fresh);
    throw e;
  }
  const code = first.data?.code;
  if (code === -412 || code === -352 || code === -403) {
    const fresh = await getCookie(true);
    if (fresh && fresh !== cookie) return send(fresh);
  }
  return first;
}

function cleanTitle(raw) {
  return String(raw || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .trim();
}

function normalizeCover(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  return s.startsWith('//') ? 'https:' + s : s;
}

async function search(keyword, limit = 10) {
  const n = Math.min(Math.max(limit, 1), 20);
  const params = new URLSearchParams({
    search_type: 'video',
    keyword,
    page: '1',
    page_size: String(n),
  });
  const { data } = await biliGet('https://api.bilibili.com/x/web-interface/search/type?' + params, 20000);
  if (data?.code && data.code !== 0) throw new Error(`B站：${data.message || data.code}`);

  const raw = (data?.data?.result || []).filter((it) => it && it.bvid);
  // view 接口一次只能查一个视频，并发抓 cid
  const views = await Promise.all(
    raw.map((it) =>
      biliGet('https://api.bilibili.com/x/web-interface/view?bvid=' + it.bvid, 12000)
        .then((r) => r.data?.data || null)
        .catch(() => null)
    )
  );

  const songs = [];
  raw.forEach((it, i) => {
    const view = views[i];
    const page = view?.pages?.[0];
    if (!page || !page.cid) return;
    const title = cleanTitle(it.title);
    const part = cleanTitle(page.part);
    songs.push({
      id: `${it.bvid}|${page.cid}`,
      source: 'bilibili',
      // UP 主常把歌名放标题、把音质标记放分P名，两段都留着方便检索
      name: part && part !== title ? `${title} - ${part}` : title,
      artist: cleanTitle(it.author) || '未知歌手',
      album: 'B站',
      albumId: it.bvid,
      duration: Number(page.duration) || 0,
      size: 0,
      bitrate: 192,
      cover: normalizeCover(view?.pic || it.pic),
      link: `https://www.bilibili.com/video/${it.bvid}`,
      isVip: false,
      extra: { bvid: it.bvid, cid: String(page.cid) },
    });
  });
  return songs;
}

async function getPlayUrl(song) {
  const extra = song.extra || {};
  let bvid = extra.bvid;
  let cid = extra.cid;
  if ((!bvid || !cid) && String(song.id || '').includes('|')) {
    [bvid, cid] = String(song.id).split('|');
  }
  if (!bvid) throw new Error('缺少 B 站 bvid');

  const url = `https://api.bilibili.com/x/player/playurl?fnval=80&qn=127&bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid || '')}`;
  const { data } = await biliGet(url, 20000);
  if (data?.code && data.code !== 0) throw new Error(`B站：${data.message || data.code}`);

  const audioList = (data?.data?.dash?.audio || []).filter((a) => a && a.baseUrl);
  if (audioList.length) {
    // id 越大码率越高（30280 = 192k，30232 = 132k，30216 = 64k）
    const best = audioList.sort((a, b) => (b.id || 0) - (a.id || 0))[0];
    return { url: best.baseUrl, type: 'm4a', br: 192000 };
  }
  const durl = data?.data?.durl?.[0]?.url;
  if (durl) return { url: durl, type: 'mp4', br: 128000 };
  throw new Error('B站取流失败：没有音频轨');
}

module.exports = {
  id: 'bilibili',
  name: 'B站',
  color: '#fb7299',
  search,
  getPlayUrl,
};

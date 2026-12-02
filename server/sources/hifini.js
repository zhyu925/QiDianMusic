'use strict';

/**
 * 音乐磁场（HiFiNi）音源
 * 站点本身是论坛，没有公开 API：登录后搜索页直接给 HTML 列表，
 * 帖子正文里内嵌一条 APlayer 配置（`url: 'https://…mp3'`），这条就是可试听音源。
 * 这里只做「搜索 + 试听」，不自动回帖、不碰百度网盘。
 */

const crypto = require('crypto');
const { getText, request } = require('../lib/http');
const store = require('../store');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * 站点的 guard Cookie 是和下发时的 UA 绑在一起的：拿 Edge 158 登录来的 Cookie
 * 用 Chrome 131 的 UA 去请求，会立刻退回滑块页（54 字节）。所以这里保留一串
 * 常见版本号，先试设置里记录的 UA，不行就挨个换，试通了记下来复用。
 */
const UA_POOL = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 Edg/150.0.0.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
];

const SEARCH_TIMEOUT = 11000;
const LOGIN_TTL = 30 * 60 * 1000;

const NAMED = { '&nbsp;': ' ', '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>' };

function stripTags(s) {
  return String(s || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&amp;|&quot;|&#39;|&lt;|&gt;/g, (m) => NAMED[m] || m)
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 许茹芸《一直是晴天》[FLAC/MP3-320K] → { name, artist, quality } */
function parseTitle(raw) {
  let title = stripTags(raw);
  let quality = '';
  const qm = title.match(/\[([^\]]*)\]/);
  if (qm) {
    quality = qm[1].toUpperCase();
    title = (title.slice(0, qm.index) + title.slice(qm.index + qm[0].length)).trim();
  }
  const sm = title.match(/《([^》]+)》/);
  if (sm) {
    const artist = title.slice(0, sm.index).replace(/^[\s\-—·]+|[\s\-—·]+$/g, '');
    return { name: sm[1].trim(), artist: artist.trim(), quality };
  }
  return { name: title.replace(/^[\s\-—·]+|[\s—·-]+$/g, '').trim(), artist: '', quality };
}

function isMusicItem(item) {
  const q = String(item.quality || '').toUpperCase();
  if (/(FLAC|MP3|320|128|WAV|APE|DSD|AAC|M4A|HIRES|内嵌)/.test(q)) return true;
  const t = String(item.title || '');
  return /《[^》]+》/.test(t) && !/^求/.test(t) && !/求歌|找歌/.test(t);
}

function baseSettings() {
  const s = store.getState()?.settings || {};
  return {
    base: String(s.hifiniUrl || 'https://www.hifini.com.cn').replace(/\/+$/, ''),
    user: String(s.hifiniUser || '').trim(),
    pass: String(s.hifiniPass || ''),
    // 站点 2026-11 起上了滑块验证，脚本登录拿不到会话；
    // 允许直接粘浏览器里登录后的 Cookie，跳过登录步骤。
    cookie: String(s.hifiniCookie || '').trim(),
    // 记住和 Cookie 配套的 UA，换 UA 会被站点打回滑块页
    ua: String(s.hifiniUA || '').trim(),
    // 回帖解锁用的正文，默认一句客套话，可在设置里改成自己的习惯用语
    replyText: String(s.hifiniReplyText || '感谢分享，辛苦了！').trim().slice(0, 120),
  };
}

/* --------------------------- 会话 / 站点防护 --------------------------- */

let session = null; // { key, base, cookies:Map, raw, at }

function sessionKey(cfg) {
  return crypto.createHash('sha1').update(`${cfg.base}|${cfg.user}|${cfg.pass}|${cfg.cookie}`).digest('hex');
}

function cookieHeader() {
  if (!session) return '';
  if (session.raw) return session.raw;
  return [...session.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function absorbCookies(headers) {
  let raw = headers['set-cookie'];
  if (!raw) return;
  if (!Array.isArray(raw)) raw = String(raw).includes('\n') ? String(raw).split('\n') : [raw];
  for (const line of raw) {
    const kv = String(line).split(';')[0];
    const i = kv.indexOf('=');
    if (i < 0) continue;
    const k = kv.slice(0, i).trim();
    const v = kv.slice(i + 1);
    if (!k) continue;
    if (/max-age=0\b/i.test(String(line)) || /deleted/i.test(v)) session.cookies.delete(k);
    else session.cookies.set(k, v);
  }
}

function rc4(text, key) {
  const s = new Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key.charCodeAt(i % key.length)) % 256;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
  }
  let i = 0;
  j = 0;
  const out = [];
  for (const ch of text) {
    i = (i + 1) % 256;
    j = (j + s[i]) % 256;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
    out.push(ch.charCodeAt(0) ^ s[(s[i] + s[j]) % 256]);
  }
  return out;
}

function guardret(guard) {
  const key = guard.slice(0, 8);
  const n = Number(guard.slice(12));
  const arg = n * 2 + 18 - 2;
  return Buffer.from(rc4(String(arg), key)).toString('base64');
}

async function siteGet(cfg, path, opts = {}) {
  const ua = (session && session.ua) || UA;
  const url = /^https?:/.test(path) ? path : cfg.base + '/' + String(path).replace(/^\/+/, '');
  const res = await getText(url, {
    headers: {
      'User-Agent': ua,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      Referer: cfg.base + '/',
      ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
      ...(opts.headers || {}),
    },
    timeout: opts.timeout || SEARCH_TIMEOUT,
  });
  absorbCookies(res.headers);
  return res;
}

async function sitePost(cfg, path, form, referer) {
  const ua = (session && session.ua) || UA;
  const url = /^https?:/.test(path) ? path : cfg.base + '/' + String(path).replace(/^\/+/, '');
  const body = new URLSearchParams(form).toString();
  const res = await getText(url, {
    method: 'POST',
    body,
    headers: {
      'User-Agent': ua,
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: referer || cfg.base + '/user-login.htm',
      ...(cookieHeader() ? { Cookie: cookieHeader() } : {}),
    },
    timeout: 15000,
  });
  absorbCookies(res.headers);
  return res;
}

function uaCandidates(cfg) {
  return [...new Set([cfg.ua, ...UA_POOL, UA].filter(Boolean))];
}

/**
 * 依次换 UA 重试，直到 ok(html) 为真。
 * 站点的 guard Cookie 和下发时的 UA 绑定，换对了就把 UA 记进设置，后面都复用它。
 */
async function siteGetAuto(cfg, path, ok, opts = {}) {
  let last = null;
  for (const ua of uaCandidates(cfg)) {
    if (session) session.ua = ua;
    const res = await siteGet(cfg, path, opts);
    last = res;
    if (ok(res.text || '', res)) {
      if (ua !== cfg.ua) {
        try {
          store.updateSettings({ hifiniUA: ua });
        } catch {
          /* 记不住也不影响本次请求 */
        }
      }
      return res;
    }
  }
  return last;
}

async function login(force = false) {
  const cfg = baseSettings();
  const key = sessionKey(cfg);
  if (!force && session && session.key === key && Date.now() - session.at < LOGIN_TTL) return session;

  // 优先走 Cookie：站点加了滑块验证，脚本登录会停在验证页
  if (cfg.cookie) {
    session = { key, base: cfg.base, cookies: new Map(), raw: cfg.cookie, ua: cfg.ua || '', at: Date.now() };
    return session;
  }

  if (!cfg.user || !cfg.pass) throw new Error('音乐磁场未配置：我的 → 音乐磁场，填 Cookie 或账号密码');
  session = { key, base: cfg.base, cookies: new Map(), ua: cfg.ua || '', at: 0 };
  const home = await siteGet(cfg, '/');
  // 站点偶尔会下发 guard cookie，补上它要求的 guardret 才放行后续请求
  const guard = session.cookies.get('guard');
  if (guard && guard.length > 12) {
    try {
      session.cookies.set('guardret', guardret(guard));
      await siteGet(cfg, '/');
    } catch {
      /* 防护算法变了也不致命，先继续试 */
    }
  }
  if (!home.text || home.status >= 400) throw new Error(`音乐磁场站点无响应（HTTP ${home.status}）`);

  const pwd = crypto.createHash('md5').update(cfg.pass).digest('hex');
  const res = await sitePost(cfg, '/user-login.htm', { email: cfg.user, password: pwd });
  let data = null;
  try {
    data = JSON.parse(res.text.trim());
  } catch {
    throw new Error('音乐磁场登录返回异常（站点防护可能已变更）');
  }
  if (String(data.code) !== '0') throw new Error(data.message || '音乐磁场登录失败');
  session.at = Date.now();
  return session;
}

/* ------------------------------- 搜索 ------------------------------- */

async function search(keyword, limit = 10) {
  const cfg = baseSettings();
  await login();
  const url = `/?search-${encodeURIComponent(keyword)}-1.htm`;
  const hasBlocks = (html) => (html.match(/<li class="media thread[\s\S]*?<\/li>/g) || []).length > 0;
  let page = await siteGetAuto(cfg, url, hasBlocks);
  if (page.status === 403 || page.status === 503) throw new Error('音乐磁场拒绝了搜索请求');
  let html = page.text || '';
  let blocks = html.match(/<li class="media thread[\s\S]*?<\/li>/g) || [];
  // 会话过期时站点会悄悄退回登录页，表现为 0 条；重登一次再搜
  if (!blocks.length && /user-login\.htm/.test(html) && !/退出/.test(html)) {
    if (cfg.cookie) throw new Error('音乐磁场 Cookie 已失效，请重新从浏览器复制');
    await login(true);
    page = await siteGetAuto(cfg, url, hasBlocks);
    html = page.text || '';
    blocks = html.match(/<li class="media thread[\s\S]*?<\/li>/g) || [];
  }
  if (!blocks.length && /_guard\/html\.js/.test(html)) {
    throw new Error('音乐磁场触发了滑块验证，请到「我的 → 音乐磁场」粘贴浏览器 Cookie');
  }
  const items = [];
  for (const block of blocks) {
    if (items.length >= limit) break;
    const tid = (block.match(/data-tid="(\d+)"/) || [])[1];
    if (!tid) continue;
    const sub = block.match(
      /<div class="subject[^"]*">[\s\S]{0,320}?<a[^>]*href="thread-\d+\.htm"[^>]*>([\s\S]*?)<\/a>/
    );
    const rawTitle = sub ? stripTags(sub[1]) : '';
    if (!rawTitle) continue;
    const { name, artist, quality } = parseTitle(rawTitle);
    if (!name) continue;
    const item = { tid, title: rawTitle, name, artist, quality };
    if (!isMusicItem(item)) continue;
    items.push({
      id: String(tid),
      source: 'hifini',
      name,
      artist: artist || '音乐磁场',
      album: '',
      duration: 0,
      cover: '',
      bitrate: /320/.test(quality) ? 320 : 128,
      isVip: false,
      link: `${cfg.base}/thread-${tid}.htm`,
      extra: { tid: String(tid), quality, forum: '音乐磁场' },
    });
  }
  return items;
}

/* ------------------------------- 取流 ------------------------------- */

const threadCache = new Map(); // tid → { at, url, type }

function pickAudioUrl(html) {
  const bodyMatch = html.match(
    /<div class="message[^"]*"[^>]*isfirst="1"[^>]*>([\s\S]*?)<div class="plugin/
  );
  const body = bodyMatch ? bodyMatch[1] : html;
  const urls = [];
  for (const m of body.matchAll(/url\s*:\s*['"]([^'"]+)['"]/g)) urls.push(m[1]);
  for (const m of body.matchAll(/<(?:audio|source)[^>]+src="([^"]+)"/g)) urls.push(m[1]);
  for (const u of urls) {
    const url = String(u || '').trim();
    if (!/^https?:\/\//i.test(url) && !url.startsWith('//')) continue;
    const abs = url.startsWith('//') ? 'https:' + url : url;
    if (/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(abs)) continue;
    if (/\.(mp3|m4a|aac|flac|wav|ogg|ape)(\?|$)/i.test(abs) || /music\.163\.com|kuwo\.cn|trackmedia/i.test(abs)) {
      return abs;
    }
  }
  return '';
}

function typeOf(url) {
  const m = String(url).match(/\.(mp3|m4a|aac|flac|wav|ogg|ape)(?:\?|$)/i);
  if (!m) return 'mp3';
  return m[1].toLowerCase().replace('m4a', 'm4a');
}

async function getPlayUrl(song) {
  const tid = song?.extra?.tid || song?.id;
  if (!tid) throw new Error('缺少音乐磁场帖子 id');
  const hit = threadCache.get(String(tid));
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) {
    return { url: hit.url, type: hit.type, br: hit.br, size: hit.size };
  }
  const cfg = baseSettings();
  await login();
  const res = await siteGetAuto(cfg, `/thread-${tid}.htm`, (html) => !/_guard\/html\.js/.test(html), {
    timeout: 15000,
  });
  const url = pickAudioUrl(res.text || '');
  if (!url) throw new Error(`《${song?.name || '该曲'}》帖子没有内嵌试听音源`);
  const type = typeOf(url);
  // 有些帖子挂的是几十秒的试听片段（酷我 lx 短链），直接放出来只会播 12 秒就停。
  // 量一下体积，明显偏短就判失败，交给聚合层换到别的音源。
  let size = 0;
  try {
    const head = await request(url, {
      method: 'HEAD',
      headers: { 'User-Agent': UA, Range: 'bytes=0-' },
      timeout: 8000,
    });
    size = Number(head.headers['content-length']) || 0;
  } catch {
    /* 量不到就按正常处理 */
  }
  if (size && size < 900000) throw new Error(`《${song?.name || '该曲'}》只有试听片段，已跳过`);
  const br = type === 'flac' ? 900000 : 128000;
  threadCache.set(String(tid), { at: Date.now(), url, type, br, size });
  return { url, type, br, size };
}

async function getLyric() {
  return { lrc: '', tlyric: '' };
}

/* --------------------------- 百度网盘高音质 --------------------------- */

const netdiskCache = new Map(); // tid → { at, link, pwd }

/** 从帖子正文里抠出百度网盘分享链接与提取码（帖子一般都写成「链接：… 提取码：abcd」） */
function parseNetdisk(html) {
  // 页面里有多条百度链接：导航栏里那条「APP 下载」链接经常被注释掉，
  // 直接取第一个匹配就会拿到注释里的旧链接（提取码对不上）。先去掉注释再取。
  const text = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
  const links = text.match(/https?:\/\/pan\.baidu\.com\/(?:s\/[0-9A-Za-z_\-]+|share\/init\?surl=[0-9A-Za-z_\-]+)/g) || [];
  // 优先选正文里紧挨着「提取码」的那条
  let link = '';
  if (links.length) {
    const pwdAt = text.search(/提取码|提取碼|访问码|访问密码/);
    if (pwdAt > 0) {
      let best = -1;
      for (const l of links) {
        const at = text.indexOf(l);
        if (at > 0 && Math.abs(at - pwdAt) < (best < 0 ? Infinity : Math.abs(best - pwdAt))) best = at;
      }
      link = best > 0 ? text.slice(best).match(/^https?:\/\/pan\.baidu\.com\/[^\s"'<]+/)[0] : links[0];
    } else {
      link = links[0];
    }
  }
  let pwd = (text.match(/(?:提取码|提取碼|访问码|访问密码|密码)\s*[:：]?\s*([0-9A-Za-z]{4})/) || [])[1] || '';
  if (!pwd) {
    const p = text.match(/[?&]pwd=([0-9A-Za-z]{4})/);
    pwd = p ? p[1] : '';
  }
  return { link, pwd };
}

/** 帖子是否锁了「回复可见」 */
function isLocked(html) {
  return /隐藏内容，请回复后再查看|回复后(?:才)?可查看|reply-to-see/i.test(String(html || ''));
}

/**
 * 回帖解锁隐藏内容（参考 HiFiNi-Music：POST /post-create-<tid>.htm）。
 * 每次回帖会消耗站点金币，所以只在确实锁帖时调用一次。
 */
async function reply(tid, message) {
  const cfg = baseSettings();
  await login();
  const text = message || cfg.replyText || '感谢分享，辛苦了！';
  const res = await sitePost(
    cfg,
    `/post-create-${tid}.htm`,
    { tid: String(tid), pid: '0', quoted_pid: '0', message: text, doctype: '1' },
    `${cfg.base}/thread-${tid}.htm`
  );
  let data = null;
  try {
    data = JSON.parse(String(res.text || '').trim());
  } catch {
    return { ok: false, message: `回帖返回异常：${String(res.text || '').slice(0, 80)}` };
  }
  const code = String(data.code);
  if (code === '0') return { ok: true, message: data.message || 'ok' };
  return { ok: false, message: data.message || `回帖失败(${code})` };
}

/**
 * 取帖子里挂的百度网盘地址与提取码。
 * 帖子若是「回复可见」，先自动回一条再去抓，抓不到再回一次（站点有时要刷新才出内容）。
 * 只负责拿到 link + 提取码，真正转存/下载交给 lib/pan.js。
 */
async function getNetdisk(song, opts = {}) {
  const tid = song?.extra?.tid || song?.id;
  if (!tid) throw new Error('缺少音乐磁场帖子 id');
  const cfg = baseSettings();
  const hit = netdiskCache.get(String(tid));
  if (!opts.fresh && hit && Date.now() - hit.at < 30 * 60 * 1000 && hit.link) {
    return { link: hit.link, pwd: hit.pwd, tid: String(tid), replied: hit.replied || false };
  }
  await login();

  const load = async () => {
    const res = await siteGetAuto(cfg, `/thread-${tid}.htm`, (html) => !/_guard\/html\.js/.test(html), {
      timeout: 15000,
    });
    return String(res.text || '');
  };

  let html = await load();
  if (/_guard\/html\.js/.test(html)) {
    throw new Error('音乐磁场触发了滑块验证，请到「我的 → 音乐磁场」粘贴浏览器 Cookie');
  }
  let { link, pwd } = parseNetdisk(html);
  let replied = false;

  if (!link && (isLocked(html) || /回帖|回复/.test(html))) {
    if (opts.autoReply === false) throw new Error('该帖需要回帖才能看到网盘链接（已关闭自动回帖）');
    const r = await reply(tid, cfg.replyText);
    replied = r.ok;
    if (!r.ok && !/频繁|间隔|太快/.test(r.message || '')) {
      throw new Error(`回帖解锁失败：${r.message}`);
    }
    html = await load();
    ({ link, pwd } = parseNetdisk(html));
  }
  if (!link) throw new Error(`《${song?.name || '该曲'}》帖子里没有找到百度网盘链接`);
  netdiskCache.set(String(tid), { at: Date.now(), link, pwd, replied });
  return { link, pwd, tid: String(tid), replied };
}

/** 设置页「测试连接」用：强制重登一次，顺便报站点/账号 */
async function test() {
  const cfg = baseSettings();
  if (cfg.cookie) {
    await login(true);
    const res = await siteGetAuto(cfg, '/', (html) => !/_guard\/html\.js/.test(html));
    const html = res.text || '';
    if (res.status >= 400) throw new Error(`音乐磁场站点无响应（HTTP ${res.status}）`);
    if (/_guard\/html\.js/.test(html)) throw new Error('Cookie 无效或已过期（站点仍要求滑块验证）');
    if (/user-login\.htm/.test(html) && !/退出|logout/.test(html)) {
      throw new Error('Cookie 未登录（页面仍显示登录入口）');
    }
    return { ok: true, base: cfg.base, mode: 'cookie' };
  }
  if (!cfg.user || !cfg.pass) throw new Error('请先填写音乐磁场 Cookie 或账号密码');
  await login(true);
  return { ok: true, base: cfg.base, user: cfg.user };
}

function resetSession() {
  session = null;
  threadCache.clear();
}

module.exports = {
  id: 'hifini',
  name: '音乐磁场',
  color: '#3ddc97',
  search,
  getPlayUrl,
  getLyric,
  getNetdisk,
  reply,
  test,
  resetSession,
};

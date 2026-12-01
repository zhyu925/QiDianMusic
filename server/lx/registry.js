'use strict';

/**
 * 洛雪增强音源（取流兜底通道）。
 *
 * 这 5 个脚本来自 https://github.com/pdone/lx-music-source ，都是「聚合中转」型，
 * 只提供 musicUrl、不提供搜索，所以它们不参与搜索结果，
 * 而是在自有音源取不到流（或拿不到所选音质）时兜底抢救。
 *
 * 设计要点：
 *  - 懒加载 + 缓存：脚本首次用到才在沙箱里跑，之后的 handler 一直复用。
 *  - 并行抢流：谁先给出可用地址用谁，不排成串行等待链。
 *  - 返回地址要验活：部分中转会秒回一个自己已经挂掉的壳地址，
 *    不验的话用户看到的是「点了没反应」。
 *  - 连续失败进冷却：坏源在 5 分钟内不再参与抢流，别让用户每次都白等它。
 */

const { runScript, callMusicUrl } = require('./host');
const { META, CODE } = require('./plugins');
const bridge = require('./bridge');
const qualityMod = require('../lib/quality');
const { request } = require('../lib/http');
const store = require('../store');

/* 音质排序：数字越大越高。flac 排在 atmos 之后是有意的，
 * 448k 的 m4a 全景声在听感上不如无损，不该因为名字更花被优先选中。 */
const QUALITY_ORDER = ['128k', '192k', '320k', 'atmos', 'flac', 'flac24bit', 'hires', 'atmos_plus', 'master'];

/** 用户档位 → 允许尝试的最高音质下标 */
const LEVEL_CAP = {
  standard: 0,
  high: 2,
  lossless: 4,
  hires: 5,
  '': 999,
  max: 999,
};

const PRIORITY = Object.keys(CODE);
const COOLDOWN_MS = 5 * 60 * 1000;

const state = new Map();
for (const id of PRIORITY) {
  state.set(id, {
    id,
    name: META[id]?.name || id,
    version: META[id]?.version || '',
    desc: META[id]?.desc || '',
    ready: false,
    loading: null,
    error: '',
    sources: {},
    handlers: null,
    okCount: 0,
    failCount: 0,
    consecutiveFail: 0,
    cooldownUntil: 0,
    latency: 0,
    lastError: '',
  });
}

/* ---------------- 开关（跟随设置持久化） ---------------- */

const DISABLED_KEY = 'lxDisabled';
let disabledCache = null;

function disabledSet() {
  if (!disabledCache) {
    const raw = store.getState()?.settings?.[DISABLED_KEY];
    disabledCache = new Set(Array.isArray(raw) ? raw : []);
  }
  return disabledCache;
}

function isEnabled(id) {
  return !disabledSet().has(id);
}

function setEnabled(id, on) {
  const cur = disabledSet();
  if (on) cur.delete(id);
  else cur.add(id);
  store.updateSettings({ [DISABLED_KEY]: [...cur] });
  return isEnabled(id);
}

/* ---------------- 脚本加载 ---------------- */

function load(id) {
  const st = state.get(id);
  if (!st) return Promise.resolve(null);
  if (st.ready) return Promise.resolve(st);
  if (st.loading) return st.loading;

  st.loading = (async () => {
    const r = await runScript(CODE[id], { file: `${id}.js`, name: st.name, version: st.version });
    if (r.handlers) st.handlers = r.handlers;
    if (r.ok && Object.keys(r.sources || {}).length) {
      st.ready = true;
      st.sources = r.sources;
      st.error = '';
    } else {
      st.error = r.error || '脚本未声明任何平台';
    }
    return st;
  })();
  return st.loading;
}

/** 启动预热：只加载不发请求，失败不影响主流程 */
async function warmup() {
  await Promise.all(PRIORITY.filter(isEnabled).map((id) => load(id).catch(() => null)));
}

/* ---------------- 音质挑选 ---------------- */

/** 从脚本声明的音质里挑一个不超过用户档位的最高档 */
function pickQuality(st, platform, level) {
  const cap = LEVEL_CAP[level] ?? 999;
  const list = (st.sources[platform]?.qualitys || [])
    .filter((q) => QUALITY_ORDER.includes(q))
    .map((q) => ({ q, i: QUALITY_ORDER.indexOf(q) }))
    .filter((x) => x.i <= cap)
    .sort((a, b) => b.i - a.i);
  return list.length ? list[0].q : null;
}

/* ---------------- 地址验活 ---------------- */

/**
 * 拿前 8 字节确认是真能播的音频，顺便算真实码率。
 *
 * 为什么非要算：这些中转脚本经常无视要来的档位，一律回一条 320k mp3。
 * 若按档位名义值（flac=999k）上报，列表就会把 320k 标成「无损」，
 * 等于重新引入已经被修掉的那个谎报问题。
 * Content-Range 里的总字节数 ÷ 时长就是真实平均码率，比任何自述都可信。
 *
 * 格式必须嗅文件头：网易 CDN 的 FLAC 也回 audio/mpeg，
 * 只看 Content-Type 会把无损当成 mp3、把 646k 的 flac 当成「320k 封顶」。
 */
async function verifyUrl(url, duration = 0) {
  try {
    const res = await Promise.race([
      request(url, { headers: { Range: 'bytes=0-4095', 'User-Agent': 'Mozilla/5.0' }, timeout: 6000, redirects: 3 }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('验活超时')), 7000)),
    ]);
    if (res.status !== 200 && res.status !== 206) return { ok: false, reason: `HTTP ${res.status}` };

    const ct = String(res.headers['content-type'] || '').toLowerCase();
    const buf = res.buffer || Buffer.alloc(0);
    const magic = buf.slice(0, 4).toString('latin1');

    // FLAC 常带一段 ID3v2 标签，开头会被认成 ID3；
    // 所以 mp3/未知都要再往前 4KB 里扫一遍 fLaC，否则无损会被当成超大码率 mp3
    const isFlac = magic.startsWith('fLaC') || buf.indexOf('fLaC') > 0;
    const isM4a = buf.slice(4, 8).toString('latin1') === 'ftyp';

    const isAudio =
      isFlac || isM4a || magic.startsWith('ID3') || magic.startsWith('OggS') ||
      ct.startsWith('audio/') || ct.includes('octet-stream');
    if (!isAudio) return { ok: false, reason: `非音频响应 ${ct.split(';')[0] || '未知类型'}` };

    const type = isFlac ? 'flac' : isM4a ? 'm4a' : magic.startsWith('OggS') ? 'ogg' : 'mp3';

    // 总长：优先 content-range 里的 /TOTAL。
    // 注意不能用 content-length 兜底——我们发的是 Range 请求，
    // 分片响应里的 content-length 只是这 4KB 的长度，当总长会把码率算成个位数。
    const cr = String(res.headers['content-range'] || '');
    const totalFromRange = Number((cr.match(/\/(\d+)\s*$/) || [])[1]) || 0;
    // 服务端忽略 Range、直接 200 全量返回时，content-length 才是文件总长
    const total = totalFromRange || (res.status === 200 ? Number(res.headers['content-length']) || 0 : 0);
    const br = total > 0 && duration > 0 ? Math.round((total * 8) / duration) : 0;

    // 兜一层：ID3 标签里塞了大封面时，fLaC 标记会落在 4KB 之外，被误认成 mp3。
    // mp3 的码率物理上限是 320k，算出 400k 以上只可能是无损容器
    const finalType = type === 'mp3' && br > 400000 ? 'flac' : type;

    return { ok: true, type: finalType, br };
  } catch (e) {
    return { ok: false, reason: (e && e.message) || '无法访问' };
  }
}

/* ---------------- 抢流 ---------------- */

/**
 * 并发向所有可用脚本要地址，按返回先后验活，第一个通过的就用。
 * @returns {Promise<{url,plugin,pluginName,quality,br,type,latency}|null>}
 */
async function raceGetUrl(song, level, { deadline = 12000, wantBest = false } = {}) {
  const platform = bridge.PLATFORM[song?.source];
  if (!platform) return null;
  const musicInfo = bridge.toMusicInfo(song);
  if (!musicInfo) return null;

  const cands = [];
  for (const id of PRIORITY) {
    if (!isEnabled(id)) continue;
    const st = await load(id).catch(() => null);
    if (!st?.ready || !st.handlers) continue;
    if (st.cooldownUntil > Date.now()) continue;
    if (!st.sources[platform]) continue;
    const q = pickQuality(st, platform, level);
    if (!q) continue;
    cands.push({ st, q });
  }
  if (!cands.length) return null;

  return new Promise((resolve) => {
    let pending = cands.length;
    let done = false;
    let best = null;
    let settleTimer = null;
    // 升级模式要等一会儿收更好的结果；抢救模式拿到能播的立刻收工
    const target = level || 'hires';
    const settleIn = wantBest ? 1200 : 300;

    const timer = setTimeout(() => settle(), deadline + 1500);

    function settle() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (settleTimer) clearTimeout(settleTimer);
      resolve(best);
    }

    function consider(hit) {
      if (done) return;
      if (!wantBest) {
        best = hit;
        return settle();
      }
      // 已经达到用户所选档位，没有更高的可等，直接收
      if (qualityMod.satisfies(target, hit.br, hit.type)) {
        best = hit;
        return settle();
      }
      const rank = (x) => qualityMod.LEVELS.indexOf(qualityMod.levelOf(x.br, x.type));
      if (!best || rank(hit) < rank(best)) best = hit;
      // 首个结果到手后再留一小段窗口，等其他源给出更高档
      if (!settleTimer) settleTimer = setTimeout(settle, settleIn);
    }

    cands.forEach(({ st, q }, idx) => {
      // 轻微错峰：不把 5 个请求砸在同一毫秒
      setTimeout(() => {
        if (done) return;
        const t0 = Date.now();
        Promise.race([
          callMusicUrl(st.handlers, { source: platform, musicInfo, quality: q }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('取流超时')), deadline)),
        ])
          .then(async (url) => {
            const ms = Date.now() - t0;
            if (typeof url !== 'string' || !/^https?:\/\//.test(url)) throw new Error('未返回地址');
            if (done) return;
            const v = await verifyUrl(url, song.duration || 0);
            if (done) return;
            if (!v.ok) throw new Error(v.reason);
            st.okCount += 1;
            st.consecutiveFail = 0;
            st.latency = ms;
            st.lastError = '';

            const nominal = bridge.QUALITY_INFO[q] || {};
            let br = v.br;
            // 算不出真实码率时退回名义值，但不能越界：mp3 不可能到无损
            if (!br) {
              br = nominal.br || 320000;
              if ((v.type || nominal.type) !== 'flac') br = Math.min(br, 320000);
            }
            consider({
              url,
              plugin: st.id,
              pluginName: st.name,
              quality: q,
              br,
              type: v.type || nominal.type || 'mp3',
              latency: ms,
            });
          })
          .catch((e) => {
            st.failCount += 1;
            st.consecutiveFail += 1;
            st.lastError = String((e && e.message) || e).slice(0, 80);
            if (st.consecutiveFail >= 3) st.cooldownUntil = Date.now() + COOLDOWN_MS;
          })
          .finally(() => {
            pending -= 1;
            if (pending <= 0) settle();
          });
      }, idx * 40);
    });
  });
}

/**
 * 对外入口：拿一条比现有结果更好的地址。
 * 现有结果已满足用户所选档位时直接跳过，不产生任何网络请求。
 */
async function resolve(song, pref, current) {
  const level = pref || '';
  if (current && qualityMod.satisfies(level, current.br, current.type)) return null;

  // 有现状但不够档＝升级场景，要挑最好的；什么都没有＝抢救场景，求快
  const hit = await raceGetUrl(song, level, { wantBest: !!current?.url });
  if (!hit) return null;

  // 拿到的不能比现状更差，否则不如不换
  if (current?.url) {
    const a = qualityMod.LEVELS.indexOf(qualityMod.levelOf(hit.br, hit.type));
    const b = qualityMod.LEVELS.indexOf(qualityMod.levelOf(current.br, current.type));
    if (a > b) return null;
  }
  return hit;
}

/** 供 UI 展示 */
function status() {
  return PRIORITY.map((id) => {
    const st = state.get(id);
    return {
      id,
      name: st.name,
      version: st.version,
      desc: st.desc,
      enabled: isEnabled(id),
      ready: st.ready,
      error: st.error || st.lastError,
      platforms: Object.keys(st.sources),
      ok: st.okCount,
      fail: st.failCount,
      latency: st.latency,
      cooling: st.cooldownUntil > Date.now(),
    };
  });
}

module.exports = { warmup, resolve, raceGetUrl, status, setEnabled, isEnabled, verifyUrl };

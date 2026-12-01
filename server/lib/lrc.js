'use strict';

/**
 * LRC 解析：输出 [{ time, text }]，供播放页逐行滚动歌词使用。
 */

// 歌词文件开头的制作人信息行，展示时会干扰阅读。
// 咪咕的歌词常在正文里再写一遍「歌曲名 XXX / 歌手名 XXX」，也一并滤掉。
const CREDIT_RE = /^\s*(作词|作曲|编曲|制作人|制作|监制|混音|录音|吉他|贝斯|鼓|和声|统筹|出品|出品方|发行|母带|原唱|词|曲|OP|SP|Producer|Composer|Lyricist|Arranger|Mixing|Mastering|歌曲名|歌手名|专辑名|演唱者|词曲|改编)\s*[:：]/i;

// 咪咕一类歌词没有冒号，写成「歌曲名 晴天」「歌手名 周杰伦」，单独一条规则处理
const CREDIT_LABEL_RE = /^\s*(歌曲名|歌手名|专辑名|演唱者)\s+\S/;

function parseLrc(raw) {
  if (!raw) return [];
  const lines = String(raw).split(/\r?\n/);
  const out = [];
  const timeRe = /\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

  for (const line of lines) {
    if (!line.trim()) continue;
    // 跳过 [ti:] [ar:] 等元信息
    if (/^\[(ti|ar|al|by|offset|re|ve|kana):/i.test(line.trim())) continue;

    timeRe.lastIndex = 0;
    const stamps = [];
    let m;
    while ((m = timeRe.exec(line))) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const frac = m[3] ? Number(String(m[3]).padEnd(3, '0')) / 1000 : 0;
      stamps.push(min * 60 + sec + frac);
    }
    if (!stamps.length) continue;
    const text = line.replace(timeRe, '').trim();
    if (text && (CREDIT_RE.test(text) || CREDIT_LABEL_RE.test(text))) continue;
    for (const t of stamps) out.push({ time: t, text });
  }

  out.sort((a, b) => a.time - b.time);
  // 去掉连续空行，保留一个间隔
  const compact = out.filter((l, i) => !(l.text === '' && i > 0 && out[i - 1].text === ''));
  // 首尾的空行（常见于前奏时间轴）不占显示位
  let start = 0;
  let end = compact.length;
  while (start < end && !compact[start].text) start++;
  while (end > start && !compact[end - 1].text) end--;
  return compact.slice(start, end);
}

/** 把翻译歌词对齐到原文时间轴 */
function mergeTranslation(main, trans) {
  if (!trans.length) return main;
  const map = new Map(trans.map((l) => [Math.round(l.time * 10), l.text]));
  return main.map((l) => ({ ...l, trans: map.get(Math.round(l.time * 10)) || '' }));
}

module.exports = { parseLrc, mergeTranslation };

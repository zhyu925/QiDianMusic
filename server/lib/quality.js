'use strict';

/**
 * 统一音质档位模型（三端共用）。
 *
 * 档位从高到低：hires(Hi-Res) > lossless(无损 FLAC) > high(320K) > standard(128K)
 * 用户偏好 '' / 'max' 表示「最高」：各源按自己能力从最高档往下降级。
 * 各源可及范围不同（见 sources/*.js），取流结果以实际 br/type 为准。
 */

const LEVELS = ['hires', 'lossless', 'high', 'standard'];

/** 档位 → 该档最低码率（推断实际档位用） */
const BR_MIN = {
  hires: 1800000,
  lossless: 600000,
  high: 250000,
  standard: 0,
};

/** 用户偏好归一化：无效值一律回落「最高」 */
function normalizeQuality(q) {
  if (!q || q === 'max' || !LEVELS.includes(q)) return '';
  return q;
}

/** 由实际码率/格式推断档位 */
function levelOf(br, type) {
  const b = Number(br) || 0;
  const t = String(type || '').toLowerCase();
  if (t === 'flac' || t === 'wav' || t === 'ape' || b >= BR_MIN.lossless) {
    // 无损容器 + 高码率才算 Hi-Res，避免把 1Mbps 的 mp3 也说成 Hi-Res
    return b >= BR_MIN.hires ? 'hires' : 'lossless';
  }
  if (b >= BR_MIN.high) return 'high';
  return 'standard';
}

/**
 * 档位中文短标（UI 徽标用）。
 * 中低档直接按实际码率写：源静默降级时（比如要无损却给了 48k aac），
 * 徽标要如实说 48K，而不是含混地标成「128K」骗自己。
 */
function labelOf(br, type) {
  const b = Number(br) || 0;
  switch (levelOf(b, type)) {
    case 'hires': return 'Hi-Res';
    case 'lossless': return '无损';
    case 'high': return '320K';
    default: return b >= 1000 ? `${Math.round(b / 1000)}K` : '128K';
  }
}

/** 档位中文全名（选择菜单用） */
const LEVEL_LABELS = {
  max: '最高',
  hires: 'Hi-Res',
  lossless: '无损 FLAC',
  high: '高品 320K',
  standard: '标准 128K',
};

/** 偏好是否满足实际结果（hires 偏好拿到 lossless 也算达标） */
function satisfies(pref, br, type) {
  const p = normalizeQuality(pref);
  if (!p) return true;
  return LEVELS.indexOf(levelOf(br, type)) <= LEVELS.indexOf(p);
}

module.exports = { LEVELS, BR_MIN, normalizeQuality, levelOf, labelOf, LEVEL_LABELS, satisfies };

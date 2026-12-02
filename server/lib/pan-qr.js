'use strict';

/**
 * 百度网盘扫码登录（移植自 HiFiNi-Music 的 BaiduQRLogin）。
 *
 * 流程：
 *  1. GET passport.baidu.com/v2/api/getqrcode 拿 sign + 二维码图片地址；
 *  2. 后台长轮询 passport.baidu.com/channel/unicast，
 *     status 1 = 已扫码待确认，2 = 手机已确认（带跳转地址），3/4 = 失效；
 *  3. status 2 时访问跳转地址 + pan.baidu.com/disk/home，从 Set-Cookie 里捞 BDUSS/STOKEN；
 *  4. 用取到的整条 cookie 过一遍 /api/loginStatus + /api/list，通过才算成功，
 *     成功后由调用方（server 路由）写入 settings，下次启动直接用。
 */

const { PanClient } = require('./pan');
const { request } = require('./http');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PASSPORT = 'https://passport.baidu.com';
const PAN = 'https://pan.baidu.com';
const TTL = 10 * 60 * 1000;

/**
 * 网络层统一走 lib/http（Node http），不走全局 fetch：
 * 安卓/iOS 内核里 fetch 是浏览器实现，跨域会被 CORS 拦掉（failed to fetch）。
 * 这里固定 redirects:0，由调用方手动跟随，以便收集每一跳的 Set-Cookie。
 */
async function netGet(url, { method = 'GET', headers = {}, timeout = 25000 } = {}) {
  const r = await request(url, { method, headers, redirects: 0, timeout });
  return {
    status: r.status,
    url: r.url || url,
    headers: r.headers,
    buffer: r.buffer,
    text: r.buffer ? r.buffer.toString('utf8') : '',
  };
}

const rand = (n, chars) => {
  let s = '';
  for (let i = 0; i < n; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
};

/** 从 JSONP（bd__cbs__qr({...})）里抠出 JSON */
function jsonp(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return {};
  try {
    return JSON.parse(m[0]);
  } catch {
    return {};
  }
}

class QrLogin {
  constructor() {
    this.jar = new Map();
    this.gid = rand(8, '0123456789ABCDEF');
    this.traceid = rand(32, '0123456789abcdef');
    this.sign = '';
    this.imgurl = '';
    this.state = 'waiting'; // waiting / scanned / ok / expired / fail
    this.bduss = '';
    this.stoken = '';
    this.cookie = '';
    this.error = '';
    this.notes = [];
    this.t0 = Date.now();
    this.stopped = false;
    this.timer = null;
  }

  note(msg) {
    this.notes.push(new Date().toISOString().slice(11, 19) + ' ' + msg);
    if (this.notes.length > 20) this.notes.shift();
  }

  cookieHeader() {
    return [...this.jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  absorb(headers) {
    const raw = headers && (headers['set-cookie'] || headers['Set-Cookie']);
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const c of list) {
      const [kv] = String(c).split(';');
      const i = kv.indexOf('=');
      if (i > 0) this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
  }

  /** 手动跟随跳转，沿途收集 Set-Cookie（自动跟随会丢掉中间响应头） */
  async open(url, { max = 6 } = {}) {
    let cur = url;
    for (let i = 0; i < max; i++) {
      const res = await netGet(cur, {
        headers: {
          'User-Agent': UA,
          Referer: PAN + '/',
          Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          ...(this.jar.size ? { Cookie: this.cookieHeader() } : {}),
        },
      });
      this.absorb(res.headers);
      const loc = res.headers && (res.headers.location || res.headers.Location);
      if (res.status >= 300 && res.status < 400 && loc) {
        cur = new URL(String(loc), cur).toString();
        continue;
      }
      return { status: res.status, url: cur, text: res.text };
    }
    return { status: 0, url: cur, text: '' };
  }

  baseParams() {
    return {
      tpl: 'netdisk',
      apiver: 'v3',
      gid: this.gid,
      callback: 'bd__cbs__qr',
      tt: String(Date.now()),
      traceid: this.traceid,
      charset: 'utf-8',
    };
  }

  async start() {
    try {
      await this.open(PAN + '/', { max: 2 });
    } catch {
      /* 首页拿不到 cookie 不影响取二维码 */
    }
    const params = new URLSearchParams({ ...this.baseParams(), lp: 'pc', qrloginfrom: 'pc' });
    const res = await netGet(`${PASSPORT}/v2/api/getqrcode?${params}`, {
      headers: { 'User-Agent': UA, Referer: PAN + '/' },
    });
    const j = jsonp(res.text);
    if ((j.errno != null && j.errno !== 0) || !j.sign) {
      throw new Error(j.errmsg || '二维码获取失败，请稍后重试');
    }
    this.sign = String(j.sign);
    const img = String(j.imgurl || '').replace(/^\/+/, '');
    this.imgurl = /^https?:/.test(img) ? img : 'https://' + img;
    this.loop();
    return this.sign;
  }

  async image() {
    if (!this.imgurl) throw new Error('二维码地址为空');
    const res = await netGet(this.imgurl, {
      headers: { 'User-Agent': UA, Referer: PAN + '/' },
    });
    if (res.status >= 400) throw new Error(`二维码图片获取失败（HTTP ${res.status}）`);
    return {
      data: res.buffer,
      type: (res.headers && res.headers['content-type']) || 'image/png',
    };
  }

  async unicast() {
    const params = new URLSearchParams({ ...this.baseParams(), channel_id: this.sign });
    const res = await netGet(`${PASSPORT}/channel/unicast?${params}`, {
      headers: { 'User-Agent': UA, Referer: PAN + '/' },
    });
    const j = jsonp(res.text);
    let cv = j.channel_v;
    if (typeof cv === 'string') {
      try {
        cv = JSON.parse(cv);
      } catch {
        cv = {};
      }
    }
    cv = cv || {};
    return { status: Number(cv.status) || 0, v: cv.v || '' };
  }

  /** 手机确认后：访问跳转地址 → 网盘首页，落 BDUSS/STOKEN 并校验 */
  async login(vUrl) {
    const targets = [vUrl, PAN + '/disk/home'].filter(Boolean);
    for (const u of targets) {
      try {
        await this.open(u);
      } catch (e) {
        this.note('跳转失败 ' + (e.message || ''));
        continue;
      }
      const bduss = this.jar.get('BDUSS') || '';
      if (!bduss) {
        this.note('未取到 BDUSS');
        continue;
      }
      this.bduss = bduss;
      this.stoken = this.jar.get('STOKEN') || '';
      this.cookie = ['BDUSS', 'STOKEN', 'PANWEB', 'PANPSC']
        .filter((n) => this.jar.get(n))
        .map((n) => `${n}=${this.jar.get(n)}`)
        .join('; ');
      try {
        const client = new PanClient({ cookie: this.cookie, bduss, stoken: this.stoken });
        await client.check();
        this.state = 'ok';
        this.note('登录态获取成功');
        return true;
      } catch (e) {
        this.note('校验未通过：' + (e.message || ''));
      }
    }
    return false;
  }

  loop() {
    const tick = async () => {
      if (this.stopped) return;
      if (Date.now() - this.t0 > TTL) {
        this.state = 'expired';
        this.error = '二维码已过期，请重新扫码';
        return;
      }
      try {
        const { status, v } = await this.unicast();
        if (status === 1) {
          this.state = 'scanned';
          this.note('已扫码，等待手机确认');
        } else if (status === 2) {
          this.note('手机已确认，正在获取登录态');
          if (this.state !== 'ok' && (await this.login(v))) return;
        } else if (status === 3 || status === 4) {
          this.state = 'expired';
          this.error = '二维码已失效，请重新扫码';
          return;
        }
      } catch (e) {
        this.note((e && e.message) || '轮询异常');
      }
      if (!this.stopped && this.state !== 'ok') this.timer = setTimeout(tick, 900);
    };
    this.timer = setTimeout(tick, 600);
  }

  snap() {
    return {
      status: this.state,
      error: this.error,
      notes: this.notes.slice(-6),
      hasCookie: !!this.cookie,
      // 只回前 6 位，避免整条凭据在日志/前端里裸奔
      cookieHint: this.cookie ? this.cookie.slice(0, 6) + '…' : '',
    };
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}

let current = null;
/** 开始一次扫码登录；上一轮没结束就停掉，避免两个轮询抢同一份状态 */
function start() {
  if (current) current.stop();
  current = new QrLogin();
  return current.start().then(() => current);
}
function image() {
  if (!current) throw new Error('未启动扫码登录');
  return current.image();
}
function poll() {
  if (!current) throw new Error('未启动扫码登录');
  return current.snap();
}
/** 登录成功后取出可持久化的整条 cookie，并把会话收尾 */
function takeCookie() {
  if (!current || current.state !== 'ok' || !current.cookie) return '';
  const c = current.cookie;
  current.stop();
  current = null;
  return c;
}

module.exports = { start, image, poll, takeCookie, QrLogin };

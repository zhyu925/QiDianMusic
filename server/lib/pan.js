'use strict';

/**
 * 百度网盘客户端（移植自 HiFiNi-Music 的 netdisk.py 实现）。
 *
 * 链路：打开分享页 → （必要时）提交提取码 → 读分享文件列表 → 转存到自己的网盘
 *      → 取下载直链 dlink → 带 BDUSS 抓流落盘。
 *
 * 为什么必须整条 cookie：新版网页端要求 BDUSS + STOKEN 一起才放行文件接口，
 * 只填 BDUSS 能过登录状态检查，但 /api/list、/share/transfer 会回 errno=-6。
 */

const fs = require('fs');
const path = require('path');
const { getText, openStream } = require('./http');

const PAN = 'https://pan.baidu.com';
const APP_ID = '250528';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

class PanError extends Error {}

/** https://pan.baidu.com/s/1-RiOiNq...?pwd=abcd -> { surl:'-RiOiNq...', pwd:'abcd' } */
function parseShareUrl(url) {
  const s = String(url || '');
  const m = s.match(/pan\.baidu\.com\/s\/([^?#\s]+)/);
  if (!m) throw new PanError('不是有效的百度网盘分享链接');
  const seg = m[1];
  const surl = seg.startsWith('1') && seg.length > 1 ? seg.slice(1) : seg;
  const mp = s.match(/[?&]pwd=([0-9A-Za-z]{4})/);
  return { surl, pwd: mp ? mp[1] : '' };
}

/** 解析 cookie 串 / “Cookie:” 头 / 单值，返回 { 名: 值 } */
function parseCookieText(text) {
  const out = {};
  const raw = String(text || '').replace(/[\r\n]+/g, ' ').trim();
  for (const part of raw.split(';')) {
    if (!part.includes('=')) continue;
    let [k, ...rest] = part.split('=');
    const v = rest.join('=');
    k = k.trim().replace(/^cookie\s*:/i, '').replace(/^["']|["']$/g, '').trim();
    if (!k || /\s/.test(k) || !/^[A-Za-z0-9_-]+$/.test(k)) continue;
    const val = v.trim().replace(/^["']|["']$/g, '');
    if (val) out[k] = val;
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class PanClient {
  /** @param {{cookie?:string, bduss?:string, stoken?:string}} cfg */
  constructor(cfg = {}) {
    this.jar = parseCookieText(cfg.cookie || '');
    if (cfg.bduss && !this.jar.BDUSS) this.jar.BDUSS = String(cfg.bduss).trim();
    if (cfg.stoken && !this.jar.STOKEN) this.jar.STOKEN = String(cfg.stoken).trim();
    this.bduss = this.jar.BDUSS || '';
    this.stoken = this.jar.STOKEN || '';
    this.bdstoken = '';
    this.uk = 0;
  }

  get loggedIn() {
    return !!this.bduss;
  }

  cookieHeader() {
    return Object.entries(this.jar)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async request(url, { method = 'GET', headers = {}, body, timeout = 25000 } = {}) {
    // 走 lib/http（Node 的 http/https）。安卓/iOS 内核里必须这样：
    // 那里的全局 fetch 是浏览器的，跨域请求会被 CORS 拦掉，表现为「failed to fetch」。
    const res = await getText(url, {
      method,
      body,
      timeout,
      redirects: 5,
      headers: {
        'User-Agent': UA,
        Referer: PAN + '/',
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        ...(this.jar.BDUSS ? { Cookie: this.cookieHeader() } : {}),
        ...headers,
      },
    });
    return { status: res.status, url: res.url || url, headers: res.headers, text: res.text };
  }

  jsonOf(res, label) {
    try {
      return JSON.parse(res.text);
    } catch {
      throw new PanError(`${label}返回异常（可能被风控或需要登录）`);
    }
  }

  /** 校验登录态：先 loginStatus，再确认文件接口是否放行 */
  async check() {
    if (!this.loggedIn) throw new PanError('未配置百度网盘 Cookie（需要 BDUSS 与 STOKEN）');
    const r = await this.request(
      `${PAN}/api/loginStatus?clienttype=0&app_id=${APP_ID}&web=1&channel=chunlei`
    );
    const j = this.jsonOf(r, '网盘登录接口');
    if (j.errno !== 0 && j.errno != null) throw new PanError(`Cookie 未被接受（errno ${j.errno}）`);
    const info = j.login_info || {};
    this.bdstoken = info.bdstoken || '';
    this.uk = Number(info.uk) || 0;
    if (!this.uk) throw new PanError('百度网盘 Cookie 无效或已过期，请重新复制');

    const r2 = await this.request(
      `${PAN}/api/list?dir=%2F&num=3&page=1&web=1&app_id=${APP_ID}&channel=chunlei&bdstoken=${encodeURIComponent(this.bdstoken)}`
    );
    const j2 = this.jsonOf(r2, '网盘文件接口');
    if (j2.errno === -6) throw new PanError('Cookie 缺少文件权限凭据（STOKEN），请粘贴整条 cookie');
    if (j2.errno !== 0 && j2.errno != null) throw new PanError(`网盘文件接口拒绝（errno ${j2.errno}）`);
    return { uk: this.uk, bdstoken: this.bdstoken };
  }

  async ensure() {
    if (!this.bdstoken || !this.uk) await this.check();
  }

  static grab(text, key) {
    const m =
      String(text).match(new RegExp(`"${key}"\\s*:\\s*"?([^",\\s}]+)"?`)) ||
      String(text).match(new RegExp(`${key}:\\s*'([^']+)'`));
    return m ? m[1] : '';
  }

  static parseFileList(text) {
    const m = String(text).match(/"file_list"\s*:\s*(\[[\s\S]*?\])\s*,\s*"/);
    if (!m) return [];
    let raw = [];
    try {
      raw = JSON.parse(m[1]);
    } catch {
      return [];
    }
    return raw.map((f) => ({
      fsId: f.fs_id,
      name: f.server_filename,
      size: f.size || 0,
      isdir: f.isdir || 0,
      path: f.path || '',
    }));
  }

  async listShare(shareid, uk) {
    if (!shareid || !uk) return [];
    const r = await this.request(
      `${PAN}/share/list?shorturl=&shareid=${shareid}&from=${uk}&dir=%2F&order=time&desc=1&showempty=0&web=1&page=1&num=100&channel=chunlei&app_id=${APP_ID}&clienttype=0&bdstoken=${encodeURIComponent(this.bdstoken)}`
    );
    try {
      const j = JSON.parse(r.text);
      return (j.list || []).map((f) => ({
        fsId: f.fs_id,
        name: f.server_filename,
        size: f.size || 0,
        isdir: f.isdir || 0,
        path: f.path || '',
      }));
    } catch {
      return [];
    }
  }

  /** 打开分享页，必要时提交提取码，返回 { need_pwd, error, shareid, uk, files, surl } */
  async resolve(shareUrl, pwd = '') {
    const { surl, pwd: pwdInUrl } = parseShareUrl(shareUrl);
    const code = pwd || pwdInUrl;

    let r = await this.request(`${PAN}/s/1${surl}`);
    let html = r.text;
    let shareid = PanClient.grab(html, 'shareid');
    let uk = PanClient.grab(html, 'share_uk');
    let files = PanClient.parseFileList(html);
    const needPwd = /\/share\/init/.test(r.url) || PanClient.grab(html, 'pwd') === '1';

    if (needPwd && !files.length) {
      if (!code) return { need_pwd: true, shareid, uk, files: [], surl };
      const vr = await this.request(
        `${PAN}/share/verify?surl=${encodeURIComponent(surl)}&t=${Date.now()}&channel=chunlei&web=1&app_id=${APP_ID}&clienttype=0`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: `${PAN}/share/init?surl=${surl}`,
          },
          body: new URLSearchParams({ pwd: code, vcode: '', vcode_str: '' }).toString(),
        }
      );
      let vj = {};
      try {
        vj = JSON.parse(vr.text);
      } catch {
        throw new PanError('提取码校验返回异常');
      }
      if (vj.errno !== 0) {
        const msg =
          { 9: '提取码错误', '-9': '提取码错误', 2: '访问过于频繁' }[String(vj.errno)] ||
          `提取码校验失败(${vj.errno})`;
        return { need_pwd: true, error: msg, shareid, uk, files: [], surl };
      }
      if (vj.randsk) {
        this.jar.BDCLND = vj.randsk;
        this.jar.BDCLND = vj.randsk;
      }
      r = await this.request(`${PAN}/s/1${surl}`);
      html = r.text;
      files = PanClient.parseFileList(html);
      shareid = PanClient.grab(html, 'shareid') || shareid;
      uk = PanClient.grab(html, 'share_uk') || uk;
    }

    if (!files.length) files = await this.listShare(shareid, uk);
    return { need_pwd: false, shareid, uk, files, surl };
  }

  async mkdir(dirPath) {
    await this.ensure();
    await this.request(
      `${PAN}/api/create?a=commit&bdstoken=${encodeURIComponent(this.bdstoken)}&channel=chunlei&web=1&app_id=${APP_ID}&clienttype=0`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ path: dirPath, isdir: '1', block_list: '[]' }).toString(),
      }
    ).catch(() => null);
  }

  async listDir(dirPath) {
    await this.ensure();
    const r = await this.request(
      `${PAN}/api/list?order=name&desc=0&showempty=0&web=1&page=1&num=200&dir=${encodeURIComponent(
        dirPath
      )}&t=${Date.now()}&channel=chunlei&app_id=${APP_ID}&clienttype=0&bdstoken=${encodeURIComponent(this.bdstoken)}`
    );
    try {
      return JSON.parse(r.text).list || [];
    } catch {
      return [];
    }
  }

  /** 转存分享里的文件到我自己的网盘 */
  async transfer(shareid, uk, fsIds, savePath) {
    await this.ensure();
    await this.mkdir(savePath);
    const r = await this.request(
      `${PAN}/share/transfer?shareid=${shareid}&from=${uk}&bdstoken=${encodeURIComponent(
        this.bdstoken
      )}&channel=chunlei&web=1&app_id=${APP_ID}&clienttype=0&ondup=newcopy`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: PAN + '/',
        },
        body: new URLSearchParams({ fsidlist: JSON.stringify(fsIds.map(Number)), path: savePath }).toString(),
        timeout: 30000,
      }
    );
    let j = {};
    try {
      j = JSON.parse(r.text);
    } catch {
      throw new PanError('转存返回异常，可能触发风控');
    }
    if (j.errno === 0 || j.errno === 12) return { ok: true, info: j };
    const msg =
      { 12: '网盘内已存在同名文件', 4: '保存目录不存在', '-33': '一次转存文件过多', 2: '参数错误', '-9': '分享已失效', 110: '转存失败，请稍后重试' }[
        String(j.errno)
      ] || `转存失败(${j.errno})`;
    return { ok: false, message: msg };
  }

  /** 取下载直链 */
  async dlink(remotePath) {
    await this.ensure();
    const r = await this.request(
      `${PAN}/api/filemetas?target=${encodeURIComponent(
        JSON.stringify([remotePath])
      )}&dlink=1&web=1&channel=chunlei&app_id=${APP_ID}&clienttype=0&bdstoken=${encodeURIComponent(this.bdstoken)}`
    );
    let j = {};
    try {
      j = JSON.parse(r.text);
    } catch {
      throw new PanError('获取下载直链返回异常');
    }
    const info = (j.info || [])[0];
    if (!info) throw new PanError(`无法获取下载直链（errno=${j.errno}）`);
    if (!info.dlink) throw new PanError('该文件暂无下载直链（可能违规或需要会员）');
    return { url: info.dlink, size: Number(info.size) || 0 };
  }

  /** 抓流落盘（直链只认 pan.baidu.com 的 UA + BDUSS） */
  async download(dlinkUrl, dest, { onProgress, isCancelled, workers = 8 } = {}) {
    const headers = {
      'User-Agent': 'pan.baidu.com',
      Referer: PAN + '/',
      Cookie: `BDUSS=${this.bduss};`,
    };
    let head;
    try {
      head = await openStream(dlinkUrl, { headers, timeout: 30000 });
    } catch (e) {
      throw new PanError(`下载直链不可用：${e.message}`);
    }
    if (head.status >= 400) {
      try {
        head.close();
      } catch {
        /* ignore */
      }
      throw new PanError(`下载直链不可用（HTTP ${head.status}）`);
    }
    const total = Number(head.headers['content-length']) || 0;
    const acceptRanges = /bytes/i.test(head.headers['accept-ranges'] || '');

    fs.mkdirSync(path.dirname(dest) || '.', { recursive: true });
    let written = 0;

    /** 把一个流写进 fd 的 [start,end] 区间（end<0 表示写到底） */
    const pump = (stream, fd, start, end) =>
      new Promise((resolve, reject) => {
        let pos = start;
        stream.on('data', (chunk) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          if (isCancelled && isCancelled()) {
            reject(new PanError('已取消'));
            return;
          }
          let slice = buf;
          if (end >= 0 && pos + buf.length > end + 1) slice = buf.subarray(0, end - pos + 1);
          try {
            fs.writeSync(fd, slice, 0, slice.length, pos);
          } catch (e) {
            reject(e);
            return;
          }
          pos += slice.length;
          written += slice.length;
          onProgress && onProgress(written, total || pos);
          if (end >= 0 && pos > end) {
            try {
              stream.destroy && stream.destroy();
            } catch {
              /* ignore */
            }
          }
        });
        stream.on('end', resolve);
        stream.on('error', reject);
        stream.on('close', resolve);
      });

    if (!total || !acceptRanges || workers <= 1) {
      // 不用 stream 模块：安卓端 esbuild 打浏览器包时解析不了 stream/promises，
      // 这里手动 openSync + writeSync，桌面和 Android 都能通过编译。
      const fd = fs.openSync(dest, 'w');
      try {
        await pump(head.stream, fd, 0, -1);
      } finally {
        fs.closeSync(fd);
      }
      return fs.statSync(dest).size;
    }
    try {
      head.close();
    } catch {
      /* 只用了头部信息，关掉这条连接 */
    }

    // 分片并发：先按总长把文件撑开，各线程 seek 写自己的区间
    const parts = [];
    const chunk = Math.floor(total / workers);
    for (let i = 0; i < workers; i++) {
      const start = i * chunk;
      const end = i === workers - 1 ? total - 1 : start + chunk - 1;
      parts.push({ start, end });
    }
    fs.writeFileSync(dest, Buffer.alloc(0));
    fs.truncateSync(dest, total);
    const fd = fs.openSync(dest, 'r+');
    const errors = [];
    await Promise.all(
      parts.map(async ({ start, end }) => {
        for (let attempt = 0; attempt < 3; attempt++) {
          let rs = null;
          try {
            rs = await openStream(dlinkUrl, {
              headers: { ...headers, Range: `bytes=${start}-${end}` },
              timeout: 60000,
            });
            if (rs.status !== 200 && rs.status !== 206) throw new PanError(`分片 HTTP ${rs.status}`);
            await pump(rs.stream, fd, start, end);
            return;
          } catch (e) {
            try {
              rs && rs.close();
            } catch {
              /* ignore */
            }
            if (isCancelled && isCancelled()) throw e;
            if (attempt === 2) errors.push(e.message || String(e));
            await sleep(1000);
          }
        }
      })
    );
    fs.closeSync(fd);
    if (errors.length) throw new PanError(`分片下载失败：${errors[0]}`);
    return fs.statSync(dest).size;
  }
}

/** 从网盘文件列表里挑最符合音质偏好的那个音频文件 */
function pickFile(files, quality = 'flac') {
  const q = String(quality || 'flac').toLowerCase();
  let audio = (files || []).filter(
    (f) => !f.isdir && /\.(flac|mp3|m4a|ape|wav|aac|ogg)$/i.test(f.name || '')
  );
  if (!audio.length) audio = (files || []).filter((f) => !f.isdir);
  if (!audio.length) return null;
  const score = (f) => {
    const n = String(f.name || '').toLowerCase();
    let s = 0;
    if (q === 'flac') {
      if (/\.(flac|ape|wav)$/.test(n)) s += 100;
      if (n.includes('320')) s += 60;
      if (n.endsWith('.mp3')) s += 30;
    } else if (q === '320') {
      if (n.includes('320')) s += 100;
      if (n.endsWith('.flac')) s += 40;
      if (n.endsWith('.mp3')) s += 30;
    } else if (q === '128') {
      if (n.includes('128')) s += 100;
      if (n.endsWith('.mp3')) s += 60;
      if (n.endsWith('.flac')) s -= 20;
    }
    return s + (f.size || 0) / 1e9;
  };
  return audio.slice().sort((a, b) => score(b) - score(a))[0];
}

function humanSize(n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Number(n) || 0;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)}${units[i]}`;
}

let cached = null;
let cachedKey = '';
/** 按 settings 里的百度网盘凭据建（或复用）一个客户端 */
function create(settings) {
  const s = settings || {};
  const key = `${s.baiduCookie || ''}|${s.baiduBduss || ''}|${s.baiduStoken || ''}`;
  if (cached && cachedKey === key) return cached;
  cached = new PanClient({ cookie: s.baiduCookie, bduss: s.baiduBduss, stoken: s.baiduStoken });
  cachedKey = key;
  return cached;
}

module.exports = {
  PanClient,
  PanError,
  parseShareUrl,
  parseCookieText,
  pickFile,
  humanSize,
  create,
};

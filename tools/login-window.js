/**
 * 登录窗口：用一个独立浏览器配置（默认 Edge）打开音乐磁场 / 百度网盘登录页，
 * 你在窗口里正常登录（滑块、扫码都行），脚本自动把会话 Cookie 抓出来写进设置。
 *
 *   node tools/login-window.js               # 开窗口并等待登录，成功后自动保存
 *   node tools/login-window.js --dump        # 只看当前登录状态，不开新窗口
 *   node tools/login-window.js --timeout 900 # 自定义等待秒数
 *
 * 音乐磁场的 guard Cookie 和浏览器 UA 绑定，所以保存 Cookie 时会连 UA 一起存
 * （settings.hifiniUA），服务端请求时复用同一个 UA，否则会被打回滑块页。
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 9399;
const appDir = path.join(process.env.APPDATA || os.homedir(), 'qidian-music');
const settingsFile = path.join(appDir, 'library.json');
const profileDir = path.join(appDir, 'browser-profile');
const serverBase = process.env.QD_SERVER || 'http://127.0.0.1:38610';

const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
];

const args = process.argv.slice(2);
const dumpOnly = args.includes('--dump');
const timeoutSec = Number(args[args.indexOf('--timeout') + 1]) || 900;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  return BROWSERS.find((p) => fs.existsSync(p)) || null;
}

function req(method, url, body) {
  return new Promise((res, rej) => {
    const u = new URL(url);
    const r = http.request(
      { host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { 'Content-Type': 'application/json' }, timeout: 8000 },
      (resp) => {
        let d = '';
        resp.on('data', (c) => (d += c));
        resp.on('end', () => res({ status: resp.statusCode, body: d }));
      }
    );
    r.on('error', rej);
    r.on('timeout', () => r.destroy(new Error('timeout')));
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

const getJson = async (url) => JSON.parse((await req('GET', url)).body);

function saveLocal(patch) {
  try {
    const cur = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
    cur.settings = Object.assign({}, cur.settings || {}, patch);
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(cur, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

async function pushSettings(patch) {
  let pushed = false;
  try {
    pushed = (await req('POST', serverBase + '/api/settings', patch)).status === 200;
  } catch {
    pushed = false;
  }
  return { pushed, local: saveLocal(patch) };
}

function buildCookie(cookies, domains) {
  const rank = (d) => (d.startsWith('.') ? d.length - 1 : d.length);
  const picked = cookies
    .filter((c) => domains.some((d) => c.domain === d || c.domain === '.' + d || ('.' + c.domain).endsWith('.' + d)))
    .sort((a, b) => rank(a.domain) - rank(b.domain));
  const map = new Map();
  for (const c of picked) map.set(c.name, c.value);
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        pending.get(m.id)(m);
        pending.delete(m.id);
      }
    };
    ws.onerror = reject;
    ws.onopen = () =>
      resolve({
        send: (method, params = {}) =>
          new Promise((res) => {
            const mid = ++id;
            pending.set(mid, res);
            ws.send(JSON.stringify({ id: mid, method, params }));
          }),
        close: () => ws.close(),
      });
  });
}

async function openCdp() {
  try {
    return (await getJson(`http://127.0.0.1:${PORT}/json/version`)).webSocketDebuggerUrl;
  } catch {
    return null;
  }
}

async function readState() {
  const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) return { cookies: [], ua: '' };
  const c = await connect(page.webSocketDebuggerUrl);
  await c.send('Network.enable', {});
  await sleep(200);
  const all = await c.send('Network.getAllCookies', {});
  const nav = await c.send('Runtime.evaluate', { expression: 'navigator.userAgent', returnByValue: true });
  c.close();
  return {
    cookies: (all.result && all.result.cookies) || [],
    ua: (nav.result && nav.result.result && nav.result.result.value) || '',
  };
}

function launch() {
  const exe = findBrowser();
  if (!exe) throw new Error('没找到 Edge / Chrome');
  fs.mkdirSync(profileDir, { recursive: true });
  spawn(
    exe,
    [
      `--user-data-dir=${profileDir}`,
      `--remote-debugging-port=${PORT}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1200,900',
      'https://www.hifini.com.cn/user-login.htm',
      'https://pan.baidu.com/',
    ],
    { detached: true, stdio: 'ignore' }
  ).unref();
  return exe;
}

(async () => {
  if (!(await openCdp())) {
    if (dumpOnly) {
      console.log('没有正在运行的登录窗口，先跑 node tools/login-window.js 登录一次');
      process.exit(1);
    }
    console.log('已打开登录窗口：' + launch());
    console.log('配置目录：' + profileDir);
    for (let i = 0; i < 30 && !(await openCdp()); i++) await sleep(1000);
  }
  const wsUrl = await openCdp();
  if (!wsUrl) throw new Error('浏览器没起来（调试端口未就绪）');
  const cdp = await connect(wsUrl);

  let hifiniDone = false;
  let baiduDone = false;
  const deadline = Date.now() + timeoutSec * 1000;

  while (Date.now() < deadline) {
    let state = { cookies: [], ua: '' };
    try {
      state = await readState();
    } catch {
      /* 页面跳转中，忽略这一轮 */
    }
    const names = (re) => state.cookies.filter((c) => re.test(c.domain)).map((c) => c.name);

    if (!hifiniDone && names(/hifini/).includes('bbs_token')) {
      const cookie = buildCookie(state.cookies, ['www.hifini.com.cn', 'hifini.com.cn', 'www.hifini.net', 'hifini.net']);
      const patch = { hifiniCookie: cookie };
      if (state.ua) patch.hifiniUA = state.ua;
      const r = await pushSettings(patch);
      console.log(`音乐磁场 Cookie 已保存（${cookie.split('; ').length} 项，UA 已记录：${state.ua.slice(0, 60)}…）`);
      console.log(`  服务器${r.pushed ? '已写入' : '未运行'} / 本地${r.local ? 'ok' : 'fail'}`);
      hifiniDone = true;
    }
    if (!baiduDone && names(/baidu/).includes('BDUSS') && names(/baidu/).includes('STOKEN')) {
      const cookie = buildCookie(state.cookies, ['baidu.com', 'pan.baidu.com', 'passport.baidu.com', 'pcs.baidu.com']);
      const r = await pushSettings({ baiduCookie: cookie });
      console.log(`百度网盘 Cookie 已保存（${cookie.split('; ').length} 项）`);
      console.log(`  服务器${r.pushed ? '已写入' : '未运行'} / 本地${r.local ? 'ok' : 'fail'}`);
      baiduDone = true;
    }
    if (hifiniDone && baiduDone) {
      console.log('两个站点都已登录完成，可以关掉这个窗口了。');
      break;
    }
    if (dumpOnly) {
      console.log('音乐磁场: ' + (names(/hifini/).includes('bbs_token') ? '已登录' : '未登录') + ' | 百度: ' + (names(/baidu/).includes('BDUSS') ? '已登录' : '未登录'));
      break;
    }
    await sleep(2000);
  }

  if (!dumpOnly && !(hifiniDone && baiduDone)) {
    console.log('等待超时，未拿到：' + [!hifiniDone && '音乐磁场', !baiduDone && '百度网盘'].filter(Boolean).join(' / '));
  }
  cdp.close();
})().catch((e) => {
  console.error('出错：' + e.message);
  process.exit(1);
});

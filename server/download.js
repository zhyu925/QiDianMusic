'use strict';

/**
 * 下载管理器（桌面 / Node 环境）。
 *
 * 任务式：start() 立即返回任务句柄，任务进队列，按并发上限依次取流 → 落盘 → 记入下载库；
 * 前端轮询 status(id) 展示进度。文件存 DATA_DIR/downloads/。
 *
 * 三个关键行为：
 *  1. 并发上限：同时在跑的任务不超过 MAX_ACTIVE（默认 2，QIDIAN_DL_CONCURRENCY 可覆盖），
 *     其余排队（status='queued'）。以前是一次性全开，十个歌一起下会把出口 IP 打进风控。
 *  2. 断点续传：先写 `xxx.part`，失败保留残片；重试/下次启动该任务时带 `Range: bytes=N-` 接着下，
 *     服务器回 200（不支持区间）才从头来。完成后再 rename 成正式文件名，下载库里不会出现半截文件。
 *  3. 可取消 / 可重试：cancel() 断流并清残片；retry() 把失败任务重新排队（残片还在就续传）。
 *
 * 安卓端不走这里：route 检测 QIDIAN_ANDROID 后返回直链信息，
 * 由原生层（QidianNative 桥）下载，下载库由前端 localStorage 维护。
 */

const fs = require('fs');
const path = require('path');
const aggregate = require('./aggregate');
const store = require('./store');
const qualityMod = require('./lib/quality');
const { openStream } = require('./lib/http');
// 与 handleStream 同一套防盗链头（各源对 UA/Referer 要求不同）
const { SOURCE_HEADERS } = require('./lib/headers.js');

const DIR = path.join(store.DATA_DIR, 'downloads');

/** 同时下载的任务数；并发太高容易被音源风控，太低又让批量下载看起来卡住 */
const MAX_ACTIVE = Math.max(1, Number(process.env.QIDIAN_DL_CONCURRENCY) || 2);
/** 单任务最多自动重试几次（每次都从残片续传） */
const MAX_ATTEMPTS = 3;

/** 任务表（不持久化，重启即消失；残片留在磁盘上，靠重试续） */
const tasks = new Map();
/** 排队中的任务 id，先进先出 */
const waiting = [];
let active = 0;

function ensureDir() {
  if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 文件名：歌手 - 歌名[源] 音质.ext，去掉路径/保留中文。
 * 带音质后缀是为了同一首歌用不同档位各下一份时互不覆盖 ——
 * 否则后下的会顶掉前一个文件，而下载库里两条记录都还在。
 */
function safeName(song, ext, label) {
  const base = `${song.artist || '未知歌手'} - ${song.name || song.id}`.replace(
    /[\\/:*?"<>|\n\r]/g,
    '_'
  );
  const short = base.slice(0, 80);
  const q = label ? ` ${String(label).replace(/[\\/:*?"<>|\n\r]/g, '')}` : '';
  return `${short}[${song.source}]${q}.${ext}`;
}

function extOf(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'flac' || t === 'wav' || t === 'mp4' || t === 'm4a' || t === 'aac' || t === 'ape') return t;
  return 'mp3';
}

/** 目录名 → 磁盘目录名。文件夹可以在库里叫任意名字，落盘得先洗一遍 */
function folderSlug(name) {
  return (
    String(name == null ? '' : name)
      .replace(/[\\/:*?"<>|\n\r]/g, '_')
      .trim()
      .slice(0, 40) || '未命名'
  );
}

/** 记录里的 file 是相对 downloads/ 的路径（可能带一层目录），这里只放行一层 */
function safeRel(name) {
  const parts = String(name || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((x) => x && x !== '.' && x !== '..');
  return parts.join('/');
}

/** 该目录对应的磁盘目录名；根目录返回 '' */
function slugOf(folderId) {
  if (!folderId) return '';
  const f = store.listFolders('download').find((x) => x.id === folderId);
  return f ? folderSlug(f.name) : '';
}

/** 目录改名后同步磁盘目录，并把记录里的相对路径前缀换掉，别让库和磁盘对不上 */
function renameDir(oldName, newName) {
  const from = folderSlug(oldName);
  const to = folderSlug(newName);
  if (!from || from === to) return false;
  const absFrom = path.join(DIR, from);
  const absTo = path.join(DIR, to);
  try {
    if (fs.existsSync(absFrom)) {
      fs.mkdirSync(path.dirname(absTo), { recursive: true });
      fs.renameSync(absFrom, absTo);
    }
  } catch {
    return false; // 有文件正在播放时 Windows 会锁目录，改名失败不该把整个操作搞挂
  }
  store.updateDownloads((d) => {
    const rel = safeRel(d.file);
    if (rel === from || rel.startsWith(from + '/')) {
      return { ...d, file: to + rel.slice(from.length) };
    }
    return d;
  });
  return true;
}

function list() {
  return store.getDownloads();
}

function taskView(t) {
  const total = Number(t.total) || 0;
  const received = Number(t.received) || 0;
  return {
    id: t.id,
    status: t.status,
    name: t.song?.name || '',
    artist: t.song?.artist || '',
    received,
    total,
    percent: total ? Math.min(100, Math.round((received / total) * 100)) : null,
    error: t.error || '',
    quality: t.actualQuality || t.quality || '',
    label: t.label || '',
    requested: t.requestedQuality || 'max',
    br: t.br || 0,
    folderId: t.folderId || '',
    folder: t.folder || '',
    stage: t.stage || '',
    mode: t.mode || 'stream',
    queuePos: t.status === 'queued' ? waiting.indexOf(t.id) + 1 : 0,
    startedAt: t.startedAt || 0,
    resumable: !!t.resumable,
  };
}

function status(id) {
  const t = tasks.get(id);
  return t ? taskView(t) : null;
}

/** 排队 + 进行中的任务（下载库页轮询这个列表） */
function activeTasks() {
  const out = [];
  for (const t of tasks.values()) {
    if (t.status === 'running') out.push(taskView(t));
  }
  waiting.forEach((id) => {
    const t = tasks.get(id);
    if (t && t.status === 'queued') out.push(taskView(t));
  });
  return out;
}

/** 失败 / 取消的任务：留在内存里给下载库页显示「重试」，重启即清空 */
function failedTasks() {
  const out = [];
  for (const t of tasks.values()) {
    if (t.status === 'error' || t.status === 'cancelled') out.push(taskView(t));
  }
  return out.slice(-10);
}

function start(song, quality, folderId) {
  const id = 'dl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const q = qualityMod.normalizeQuality(quality);
  // 目录名在任务开始时就定下来，下载途中改名不会把文件写丢
  const folder = folderId ? store.listFolders('download').find((f) => f.id === folderId) : null;
  const task = {
    id,
    song,
    quality: q,
    requestedQuality: q || 'max',
    status: 'queued',
    received: 0,
    total: 0,
    error: '',
    file: '',
    folderId: folder ? folder.id : '',
    folder: folder ? folder.name : '',
  };
  tasks.set(id, task);
  waiting.push(id);
  pump();
  return taskView(task);
}

/** 有空位就从队头补任务；上一个结束时（finally）再调一次即可续上 */
function pump() {
  while (active < MAX_ACTIVE && waiting.length) {
    const id = waiting.shift();
    const t = tasks.get(id);
    if (!t || t.status !== 'queued') continue;
    active++;
    (t.mode === 'netdisk' ? runNetdisk(t) : run(t))
      .catch(() => {})
      .finally(() => {
        active--;
        pump();
      });
  }
}

async function run(task) {
  task.status = 'running';
  task.startedAt = Date.now();
  task.error = '';

  try {
    ensureDir();
    const sub = task.folderId ? folderSlug(task.folder) : '';
    const dir = sub ? path.join(DIR, sub) : DIR;
    fs.mkdirSync(dir, { recursive: true });

    const info = await aggregate.resolvePlayUrl(task.song, task.quality);
    // 取流地址还在解析时就被取消：别继续往下跑，否则会白下一整首
    if (task.cancelled) throw new Error('已取消');
    const ext = extOf(info.type);
    const level = qualityMod.levelOf(info.br, info.type);
    const label = qualityMod.labelOf(info.br, info.type);
    // 文件名只算一次：重试时音质标签可能微调，名字一变续传就接不上了
    if (!task.fileName) task.fileName = safeName(task.song, ext, label);
    const fname = task.fileName;
    const absFile = path.join(dir, fname);
    const partFile = absFile + '.part';

    task.actualQuality = level;
    task.label = label;
    task.br = Number(info.br) || 0;
    task.resumable = true;

    let attempt = 0;
    let size = 0;
    while (attempt < MAX_ATTEMPTS) {
      attempt++;
      try {
        size = await transfer(task, info, partFile, absFile);
        break;
      } catch (e) {
        if (task.cancelled) throw e;
        if (attempt >= MAX_ATTEMPTS) throw e;
        // 退避一下再续传：瞬时 403 / 连接重置大多能靠一次重连解决
        await sleep(attempt * 1200);
      }
    }

    if (task.cancelled) throw new Error('已取消');
    task.file = sub ? `${sub}/${fname}` : fname;
    task.size = size;
    task.status = 'done';
    task.resumable = false;
    store.addDownload({
      song: task.song,
      quality: level,
      label,
      requested: task.requestedQuality || 'max',
      br: Number(info.br) || 0,
      type: info.type || ext,
      size,
      file: task.file,
      folderId: task.folderId || '',
      folder: task.folder || '',
      time: Date.now(),
    });
  } catch (e) {
    if (task.cancelled) {
      task.status = 'cancelled';
      task.error = '';
      try {
        if (task.partFile) fs.unlinkSync(task.partFile);
      } catch {
        /* ignore */
      }
      return;
    }
    task.status = 'error';
    task.error = e.message || String(e);
  }
}

/**
 * 把音频流写进 .part（已有残片就续传）。
 * @returns {Promise<number>} 落盘后的字节数
 */
async function transfer(task, info, partFile, absFile) {
  let have = 0;
  try {
    have = fs.statSync(partFile).size;
  } catch {
    have = 0;
  }
  const declared = Number(info.size) || 0;
  // 残片已经够整个文件长了（上次只差 rename），直接收尾
  if (have && declared && have >= declared) {
    fs.renameSync(partFile, absFile);
    task.received = have;
    return have;
  }

  const headers = {
    ...(SOURCE_HEADERS[info.source] || SOURCE_HEADERS[task.song.source] || {}),
    Range: `bytes=${have}-`,
  };
  const up = await openStream(info.url, { headers, timeout: 180000 });
  if (task.cancelled) {
    try {
      up.close();
    } catch {
      /* ignore */
    }
    throw new Error('已取消');
  }
  const status = up.status;

  // 残片比远端文件还长（换了音质/换了源），区间不合法，清掉重来
  if (status === 416) {
    try {
      fs.unlinkSync(partFile);
    } catch {
      /* ignore */
    }
    throw new Error('续传区间无效，重新下载');
  }
  if (status >= 400) throw new Error(`取流失败 ${status}`);

  // 服务器不认 Range（回 200 整包），只能从头写
  if (status === 200 && have > 0) {
    have = 0;
    try {
      fs.unlinkSync(partFile);
    } catch {
      /* ignore */
    }
  }

  const len = Number(up.headers['content-length']) || 0;
  task.received = have;
  task.total = have + (len || Math.max(0, declared - have));
  task.partFile = partFile;
  let closed = false;
  task.closeUpstream = () => {
    if (closed) return;
    closed = true;
    try {
      up.close();
    } catch {
      /* ignore */
    }
  };

  await new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(partFile, have ? { flags: 'a' } : { flags: 'w' });
    let settled = false;
    const done = (fn, arg) => {
      if (settled) return;
      settled = true;
      task.closeUpstream = null;
      fn(arg);
    };
    ws.on('error', (e) => done(reject, e));
    ws.on('finish', () => done(resolve));
    up.stream.on('data', (chunk) => {
      task.received += chunk.length;
      if (!task.total && task.received) task.total = 0; // 未知总长就只显示已下字节
    });
    up.stream.on('error', (e) => {
      ws.destroy();
      done(reject, e);
    });
    up.stream.on('aborted', () => {
      ws.destroy();
      done(reject, new Error('连接中断'));
    });
    up.stream.pipe(ws);
  });

  // 半截文件不能进下载库：先补成 .part 的最终大小，再 rename
  fs.renameSync(partFile, absFile);
  return fs.statSync(absFile).size;
}

/** 取消：排队中的直接出队，进行中的断流并清残片 */
function cancel(id) {
  const t = tasks.get(id);
  if (!t) return null;
  if (t.status === 'queued') {
    t.status = 'cancelled';
    const i = waiting.indexOf(id);
    if (i >= 0) waiting.splice(i, 1);
  } else if (t.status === 'running') {
    t.cancelled = true;
    // 立刻置为 cancelled：断流是异步的，UI 不该等下一个轮询才变状态
    t.status = 'cancelled';
    if (t.closeUpstream) t.closeUpstream();
  }
  return taskView(t);
}

/** 重试：失败/取消的任务重新排队，残片还在就续传 */
function retry(id) {
  const t = tasks.get(id);
  if (!t || t.status === 'running' || t.status === 'queued' || t.status === 'done') return null;
  t.cancelled = false;
  t.error = '';
  t.status = 'queued';
  t.received = 0;
  if (!waiting.includes(id)) waiting.push(id);
  pump();
  return taskView(t);
}

/** 删除记录并删文件（文件缺失不报错） */
function remove(id) {
  const listBefore = store.getDownloads();
  const rec = listBefore.find((d) => d.id === id);
  if (rec?.file) {
    try {
      fs.unlinkSync(path.join(DIR, safeRel(rec.file)));
    } catch {
      /* ignore */
    }
  }
  return store.removeDownload(id);
}

/** 把某条已下载记录挪到另一个目录：文件真的移动，记录跟着改 */
function moveRecord(id, folderId) {
  const rec = store.getDownloads().find((d) => d.id === id);
  if (!rec) throw new Error('下载记录不存在');
  const oldRel = safeRel(rec.file);
  const base = oldRel.split('/').pop();
  const sub = slugOf(folderId);
  const newRel = sub ? `${sub}/${base}` : base;

  if (oldRel && oldRel !== newRel) {
    const absOld = path.join(DIR, oldRel);
    const absNew = path.join(DIR, newRel);
    try {
      fs.mkdirSync(path.dirname(absNew), { recursive: true });
      if (fs.existsSync(absOld)) fs.renameSync(absOld, absNew);
    } catch (e) {
      throw new Error(`文件移动失败：${(e && e.message) || e}`);
    }
  }
  const folder = folderId ? store.listFolders('download').find((f) => f.id === folderId) : null;
  store.updateDownloads((d) =>
    d.id === id ? { ...d, file: newRel || d.file, folderId: folderId || '', folder: folder ? folder.name : '' } : d
  );
  return store.getDownloads().find((d) => d.id === id);
}

function filePath(name) {
  const rel = safeRel(name);
  const full = path.join(DIR, rel);
  // 二次确认没跑出 downloads 目录（safeRel 已经挡了 ..，这里再兜一层）
  if (!path.resolve(full).startsWith(path.resolve(DIR) + path.sep)) return path.join(DIR, '__invalid__');
  return full;
}

/**
 * 音乐磁场帖子的「高音质」任务：帖子 → 百度网盘 → 转存 → 直链 → 落盘。
 * 与走音源直链的任务共用任务表/队列/进度轮询，只是取流路径不同。
 */
function startNetdisk(song, folderId) {
  const id = 'nd_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const folder = folderId ? store.listFolders('download').find((f) => f.id === folderId) : null;
  const task = {
    id,
    mode: 'netdisk',
    song,
    quality: 'hires',
    requestedQuality: 'netdisk',
    status: 'queued',
    stage: '排队中',
    received: 0,
    total: 0,
    error: '',
    file: '',
    folderId: folder ? folder.id : '',
    folder: folder ? folder.name : '',
  };
  tasks.set(id, task);
  waiting.push(id);
  pump();
  return taskView(task);
}

const THROTTLE_MS = 500; // 进度刷太快只会让前端白轮询

async function runNetdisk(task) {
  const pan = require('./lib/pan');
  task.status = 'running';
  task.startedAt = Date.now();
  task.error = '';
  let absFile = '';
  let partFile = '';
  try {
    ensureDir();
    const sub = task.folderId ? folderSlug(task.folder) : '';
    const dir = sub ? path.join(DIR, sub) : DIR;
    fs.mkdirSync(dir, { recursive: true });

    task.stage = '解析帖子网盘链接';
    task.total = 0;
    const share = await aggregate.resolveNetdisk(task.song); // { link, pwd, replied }
    if (task.cancelled) throw new Error('已取消');

    const settings = store.getState()?.settings || {};
    const client = pan.create(settings);
    if (!client.loggedIn) {
      throw new Error('未配置百度网盘 Cookie（BDUSS + STOKEN），无法自动转存下载');
    }

    task.stage = '打开网盘分享';
    const res = await client.resolve(share.link, share.pwd);
    if (res.need_pwd) throw new Error(res.error || '分享需要提取码，且帖子里的提取码无效');
    const files = res.files || [];
    if (!files.length) throw new Error('没能读取网盘文件列表（分享可能已失效）');
    const target = pan.pickFile(files, 'flac');
    if (!target) throw new Error('网盘里没有可下载的音频文件');
    task.total = Number(target.size) || 0;
    if (task.cancelled) throw new Error('已取消');

    const savePath = String(settings.baiduSavePath || '/我的音乐/奇点音乐').replace(/\/+$/, '') || '/我的音乐/奇点音乐';
    task.stage = '转存到网盘';
    const tr = await client.transfer(res.shareid, res.uk, [target.fsId], savePath);
    if (!tr.ok) throw new Error(tr.message || '转存失败');

    task.stage = '获取下载直链';
    let remote = `${savePath}/${target.name}`;
    let dl = null;
    try {
      dl = await client.dlink(remote);
    } catch (e) {
      // 同名文件会以副本形式转存，按目录列表兜底找最新的那个
      const listing = await client.listDir(savePath);
      const cand =
        listing.find((x) => x.server_filename === target.name) ||
        listing.slice().sort((a, b) => (b.server_mtime || 0) - (a.server_mtime || 0))[0];
      if (!cand) throw new Error(`转存后没在网盘里找到文件：${e.message || ''}`);
      remote = cand.path;
      dl = await client.dlink(remote);
    }
    if (dl.size) task.total = dl.size;

    const ext = (String(target.name).match(/\.([A-Za-z0-9]{2,4})$/) || [, 'flac'])[1].toLowerCase();
    if (!task.fileName) task.fileName = safeName(task.song, ext, '网盘原盘');
    absFile = path.join(dir, task.fileName);
    partFile = absFile + '.part';
    task.partFile = partFile;

    task.stage = '下载中';
    let lastAt = 0;
    let lastBytes = 0;
    await client.download(dl.url, partFile, {
      isCancelled: () => !!task.cancelled,
      onProgress: (got, total) => {
        task.received = got;
        if (total) task.total = total;
        const now = Date.now();
        if (now - lastAt > THROTTLE_MS || got === task.total) {
          lastAt = now;
          lastBytes = got;
        }
      },
    });
    if (task.cancelled) throw new Error('已取消');

    fs.renameSync(partFile, absFile);
    const size = fs.statSync(absFile).size;
    task.file = sub ? `${sub}/${task.fileName}` : task.fileName;
    task.size = size;
    task.received = size;
    task.total = size;
    task.status = 'done';
    task.stage = '完成';
    store.addDownload({
      song: task.song,
      quality: 'hires',
      label: `${ext.toUpperCase()} 网盘原盘`,
      requested: 'netdisk',
      br: 0,
      type: ext,
      size,
      file: task.file,
      folderId: task.folderId || '',
      folder: task.folder || '',
      time: Date.now(),
    });
  } catch (e) {
    try {
      if (partFile && fs.existsSync(partFile)) fs.unlinkSync(partFile);
    } catch {
      /* ignore */
    }
    if (task.cancelled) {
      task.status = 'cancelled';
      task.stage = '已取消';
      task.error = '';
      return;
    }
    task.status = 'error';
    task.stage = '失败';
    task.error = e.message || String(e);
  }
}

module.exports = {
  start,
  startNetdisk,
  status,
  activeTasks,
  failedTasks,
  cancel,
  retry,
  list,
  remove,
  moveRecord,
  renameDir,
  filePath,
  DIR,
  MAX_ACTIVE,
};

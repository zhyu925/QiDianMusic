'use strict';

/**
 * 目录选择面板。
 *
 * 「下载」和「添加到歌单」两个按钮共用：鼠标悬停（触屏长按）时浮出，
 * 用来选目标文件夹，也能就地新建；不选直接点按钮时，调用方自己去读
 * settings.lastDownloadFolder / lastPlaylistId 这两条「上次选的目录」。
 *
 * 为什么不做 hover 级联：歌单是两级（文件夹 › 歌单），级联子面板在触屏和
 * 窄窗口下很容易点飞。这里改成面板内前进/返回，桌面和手机一套逻辑。
 */
const FolderPicker = (() => {
  let panel = null;
  let ctx = null; // { kind, anchor, onPick, title, folders, view, loading }
  let closeTimer = null;
  let suppressUntil = 0; // 长按刚打开面板时，别让随后的 click 又触发一次下载
  let locked = 0; // 面板内弹了输入框：这期间不许因为鼠标移开而自动收起

  function close() {
    clearTimeout(closeTimer);
    locked = 0;
    if (panel) {
      panel.remove();
      panel = null;
    }
    ctx = null;
  }

  function isOpen() {
    return !!panel;
  }

  function keepOpen() {
    clearTimeout(closeTimer);
  }

  /** 输入弹窗打开期间锁住面板，免得鼠标一移出去就被收掉 */
  function lock() {
    locked++;
    clearTimeout(closeTimer);
  }
  function unlock() {
    if (locked > 0) locked--;
    // 取消后鼠标往往已经不在面板上了，此时不会有新的 mouseleave，主动收一下
    if (!locked && panel && !panel.matches(':hover')) scheduleClose(420);
  }

  function scheduleClose(ms) {
    clearTimeout(closeTimer);
    if (!panel || locked) return;
    closeTimer = setTimeout(close, ms == null ? 260 : ms);
  }

  /** 长按刚弹过面板，接下来的 click 要吞掉 */
  function consumeSuppress() {
    return Date.now() < suppressUntil;
  }
  function markSuppress(ms) {
    suppressUntil = Date.now() + (ms || 700);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const iconFolder = '<svg class="ic ic-sm"><use href="#i-folder"/></svg>';
  const iconList = '<svg class="ic ic-sm"><use href="#i-list"/></svg>';
  const iconPlus = '<svg class="ic ic-sm"><use href="#i-plus"/></svg>';
  const iconBack = '<svg class="ic ic-sm"><use href="#i-back"/></svg>';
  const iconCheck = '<svg class="ic ic-sm pk-check"><use href="#i-check"/></svg>';

  function place() {
    if (!panel || !ctx?.anchor) return;
    panel.style.maxHeight = '';
    const r = ctx.anchor.getBoundingClientRect();
    // 底栏播放条是固定的，别让面板压在它上面
    const bar = document.querySelector('.playerbar');
    const limit = (bar ? bar.getBoundingClientRect().top : innerHeight) - 10;

    const below = limit - (r.bottom + 6) - 4;
    const above = r.top - 8 - 10;
    // 默认向下展开；下面实在太窄才翻上去（翻上去会盖住触发按钮）
    const useBelow = below >= 220 || below >= above;

    // 空间不够就把面板压矮，内部滚动，而不是顶到边界去遮别的东西
    const space = Math.max(160, useBelow ? below : above);
    panel.style.maxHeight = Math.min(innerHeight * 0.62, space) + 'px';

    const box = panel.getBoundingClientRect();
    const x = Math.min(Math.max(10, r.right - box.width), innerWidth - box.width - 10);
    const y = useBelow ? r.bottom + 6 : Math.max(10, r.top - box.height - 6);
    panel.style.left = x + 'px';
    panel.style.top = y + 'px';
  }

  function item({ act, id, icon, name, sub, active, arrow }) {
    return `<button class="pk-item ${active ? 'is-on' : ''}" data-pk="${act}" data-id="${esc(id)}">
      <span class="pk-ico">${icon}</span>
      <span class="pk-name">${esc(name)}</span>
      ${sub ? `<span class="pk-sub">${esc(sub)}</span>` : ''}
      ${arrow ? '<span class="pk-arrow">›</span>' : active ? iconCheck : ''}
    </button>`;
  }

  function render() {
    if (!panel || !ctx) return;
    // folderOnly：只要选一个文件夹（把歌单挪进目录），不列里面的歌单
    const flat = ctx.kind === 'download' || ctx.folderOnly;
    const folders = ctx.folders || [];
    const lists = (window.APP_BOOT && window.APP_BOOT.playlists) || [];
    const settings = (window.APP_BOOT && window.APP_BOOT.settings) || {};
    const inFolder = !!ctx.view.folderId;
    const cur = inFolder ? folders.find((f) => f.id === ctx.view.folderId) : null;

    let body = '';
    let foot = '';
    if (flat) {
      const last =
        ctx.kind === 'download' && !ctx.folderOnly ? settings.lastDownloadFolder || '' : ctx.currentFolderId || '';
      body += item({
        act: 'dl',
        id: '',
        icon: iconFolder,
        name: ctx.kind === 'download' ? '下载库' : '根目录',
        sub: '不放文件夹',
        active: !last,
      });
      for (const f of folders) {
        const n =
          ctx.kind === 'download'
            ? (window.__qdDownloads || []).filter((d) => d.folderId === f.id).length
            : lists.filter((p) => p.folderId === f.id).length;
        const unit = ctx.kind === 'download' ? ' 首' : ' 个歌单';
        body += item({ act: 'dl', id: f.id, icon: iconFolder, name: f.name, sub: n ? `${n}${unit}` : '', active: last === f.id });
      }
      foot = `<button class="pk-item pk-new" data-pk="new-folder"><span class="pk-ico">${iconPlus}</span><span class="pk-name">新建文件夹…</span></button>`;
    } else if (!inFolder) {
      // 未分组的歌单先平铺：大多数人没有文件夹，不该为了加一首歌多点两层
      const loose = lists.filter((p) => !p.folderId);
      const lastPl = settings.lastPlaylistId || '';
      if (loose.length) {
        for (const p of loose) {
          body += item({
            act: 'pl',
            id: p.id,
            icon: iconList,
            name: p.name,
            sub: `${(p.songs || []).length} 首`,
            active: lastPl === p.id,
          });
        }
        body += `<div class="pk-sep"></div>`;
      }
      if (folders.length) {
        body += `<div class="pk-sec">文件夹</div>`;
        for (const f of folders) {
          const n = lists.filter((p) => p.folderId === f.id).length;
          body += item({ act: 'enter', id: f.id, icon: iconFolder, name: f.name, sub: `${n} 个歌单`, arrow: true });
        }
      }
      foot = `<button class="pk-item pk-new" data-pk="new-folder"><span class="pk-ico">${iconPlus}</span><span class="pk-name">新建文件夹…</span></button>
        <button class="pk-item pk-new" data-pk="new-pl" data-id=""><span class="pk-ico">${iconPlus}</span><span class="pk-name">新建歌单…</span></button>`;
    } else {
      const inside = lists.filter((p) => p.folderId === ctx.view.folderId);
      const lastPl = settings.lastPlaylistId || '';
      if (inside.length) {
        for (const p of inside) {
          body += item({
            act: 'pl',
            id: p.id,
            icon: iconList,
            name: p.name,
            sub: `${(p.songs || []).length} 首`,
            active: lastPl === p.id,
          });
        }
      } else {
        body += `<div class="pk-empty">这个文件夹还没有歌单</div>`;
      }
      foot = `<button class="pk-item pk-new" data-pk="new-pl" data-id="${esc(ctx.view.folderId)}"><span class="pk-ico">${iconPlus}</span><span class="pk-name">在此新建歌单…</span></button>`;
    }

    const head = ctx.loading
      ? `<div class="pk-head"><span class="pk-title">${esc(ctx.title)}</span></div>`
      : inFolder
        ? `<div class="pk-head"><button class="pk-back" data-pk="back" title="返回">${iconBack}</button><span class="pk-title">${esc(cur ? cur.name : '文件夹')}</span></div>`
        : `<div class="pk-head"><span class="pk-title">${esc(ctx.title)}</span></div>`;

    // 新建入口固定在面板底部：目录一多，跟着列表滚到看不见就等于没有
    panel.innerHTML = `${head}<div class="pk-body">${
      ctx.loading ? '<div class="pk-loading">读取目录…</div>' : body
    }</div>${foot ? `<div class="pk-foot">${foot}</div>` : ''}`;
    place();
  }

  async function refresh() {
    try {
      const jobs = [API.folders()];
      if (ctx && ctx.kind === 'download') jobs.push(API.downloads().catch(() => ({ downloads: [] })));
      const [d, dl] = await Promise.all(jobs);
      if (dl) window.__qdDownloads = dl.downloads || [];
      if (!panel || !ctx) return;
      ctx.folders = (d.folders && d.folders[ctx.kind]) || [];
      if (d.folders && window.APP_BOOT) APP_BOOT.folders = d.folders;
    } catch {
      if (ctx) ctx.folders = [];
    }
    if (!ctx) return;
    ctx.loading = false;
    render();
  }

  async function open({ kind, anchor, onPick, title, remember, folderOnly, currentFolderId }) {
    if (panel && ctx && ctx.anchor === anchor && ctx.kind === kind) {
      // 面板还开着就复用，但回调必须换成这一次的 —— 否则连点两次时，
      // 选中的目录会落到上一首歌 / 上一批歌上
      ctx.onPick = onPick;
      if (title) ctx.title = title;
      keepOpen();
      return;
    }
    close();
    ctx = {
      kind,
      anchor,
      onPick,
      remember: remember !== false,
      folderOnly: !!folderOnly,
      // 「移动到」场景要标出文件当前所在的目录，而不是显示上次下载到哪
      currentFolderId: currentFolderId || '',
      title: title || (kind === 'download' ? '下载到' : '加入歌单'),
      folders: [],
      view: { folderId: '' },
      loading: true,
    };
    panel = document.createElement('div');
    panel.className = 'pk-panel';
    panel.id = 'fp-panel';
    document.body.appendChild(panel);
    panel.addEventListener('mouseenter', keepOpen);
    panel.addEventListener('mouseleave', () => scheduleClose());
    panel.addEventListener('click', onClick);
    render();
    refresh();
  }

  /** 记住这次选的目录，下次直接点按钮就用它 */
  function remember(patch) {
    if (window.APP_BOOT) APP_BOOT.settings = { ...(APP_BOOT.settings || {}), ...patch };
    API.settings(patch).catch(() => {});
  }

  /** 已有「新建文件夹」时默认给「新建文件夹 2」，省得用户自己改 */
  function defaultName(base, existing) {
    const taken = new Set((existing || []).map((x) => String(x)));
    if (!taken.has(base)) return base;
    for (let i = 2; i < 99; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
    return base;
  }

  async function newFolder() {
    if (!ctx) return;
    const kind = ctx.kind;
    const folderOnly = !!ctx.folderOnly;
    const names = (ctx.folders || []).map((f) => f.name);
    // 锁要一直持有到「目录建完并落到目录里」，否则弹窗一关面板就被收掉，
    // 请求回来时 ctx 已经是 null，用户建了目录却什么都没发生
    lock();
    try {
      const name = await Dialog.ask({
        title: '新建文件夹',
        label: kind === 'download' ? '建在下载库里' : '建在歌单库里',
        value: defaultName('新建文件夹', names),
        placeholder: '文件夹名称',
        okText: '创建',
        validate: (v) => Dialog.checkName(v, names),
      });
      if (name === null) return;
      let r;
      try {
        r = await API.createFolder(kind, name);
      } catch (e) {
        U.toast(e.message || '新建失败');
        return;
      }
      if (window.APP_BOOT && r.folders) APP_BOOT.folders = r.folders;
      if (!panel || !ctx) {
        U.toast(`已创建「${name}」`);
        return;
      }
      ctx.folders = (r.folders && r.folders[kind]) || [...(ctx.folders || []), r.folder];
      const f = r.folder;
      if (kind === 'download' || folderOnly) {
        pickDownload(f.id, f.name);
      } else {
        // 歌单模式新建文件夹后进去，让用户接着选/建歌单
        ctx.view = { folderId: f.id };
        render();
      }
    } finally {
      unlock();
    }
  }

  async function newPlaylist(folderId) {
    if (!ctx) return;
    const lists = (window.APP_BOOT && APP_BOOT.playlists) || [];
    const scope = lists.filter((p) => (p.folderId || '') === (folderId || '')).map((p) => p.name);
    lock();
    try {
      const name = await Dialog.ask({
        title: '新建歌单',
        value: defaultName('新建歌单', scope),
        placeholder: '歌单名称',
        okText: '创建',
        validate: (v) => Dialog.checkName(v, scope),
      });
      if (name === null) return;
      let r;
      try {
        r = await API.createPlaylist(name, folderId || '');
      } catch (e) {
        U.toast(e.message || '新建失败');
        return;
      }
      if (!window.APP_BOOT) window.APP_BOOT = {};
      APP_BOOT.playlists = [...(APP_BOOT.playlists || []), { ...r.playlist, songs: r.playlist.songs || [] }];
      if (!panel || !ctx) {
        U.toast(`已创建「${r.playlist.name}」`);
        return;
      }
      pickPlaylist(r.playlist.id, r.playlist.name);
    } finally {
      unlock();
    }
  }

  function pickDownload(folderId, folderName) {
    const cb = ctx.onPick;
    if (ctx.remember !== false) remember({ lastDownloadFolder: folderId || '' });
    close();
    cb && cb({ folderId: folderId || '', folder: folderName || '' });
  }

  function pickPlaylist(id, name) {
    const cb = ctx.onPick;
    if (ctx.remember !== false) remember({ lastPlaylistId: id });
    close();
    cb && cb({ playlistId: id, name });
  }

  function onClick(e) {
    if (!panel || !ctx) return;
    const btn = e.target.closest('[data-pk]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const act = btn.dataset.pk;
    const id = btn.dataset.id || '';

    if (act === 'dl') {
      const f = (ctx.folders || []).find((x) => x.id === id);
      pickDownload(id, f ? f.name : '');
    } else if (act === 'pl') {
      const p = ((window.APP_BOOT && APP_BOOT.playlists) || []).find((x) => x.id === id);
      pickPlaylist(id, p ? p.name : '');
    } else if (act === 'enter') {
      ctx.view = { folderId: id };
      render();
    } else if (act === 'back') {
      ctx.view = { folderId: '' };
      render();
    } else if (act === 'new-folder') {
      newFolder();
    } else if (act === 'new-pl') {
      newPlaylist(id);
    }
  }

  return { open, close, isOpen, keepOpen, scheduleClose, consumeSuppress, markSuppress, refresh };
})();

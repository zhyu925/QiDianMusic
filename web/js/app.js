'use strict';

/** 应用装配：路由、主题、侧边栏、播放器控件 */
const App = (() => {
  const content = document.getElementById('content');
  const history = [];
  let currentRoute = '';

  /* ------------------------------ 路由 ------------------------------ */
  function parse(hash) {
    const raw = (hash || '').replace(/^#/, '') || '/discover';
    const parts = raw.split('/').filter(Boolean);
    return { raw, parts };
  }

  async function go(path, opts = {}) {
    if (!opts.replace && currentRoute && currentRoute !== path) history.push(currentRoute);
    if (opts.replace) history.length = 0;
    location.hash = path;
    if (opts.force) {
      currentRoute = '';
      await render();
    }
  }

  async function render() {
    const { raw, parts } = parse(location.hash);
    if (raw === currentRoute) return;
    currentRoute = raw;
    content.scrollTop = 0;
    // 切页面先注销上一页挂在 content 上的委托监听器，避免越积越多
    // （Views 是顶层 const，不会挂到 window 上，这里直接按词法作用域引用）
    if (typeof Views !== 'undefined' && Views.clearBindings) Views.clearBindings();

    // 导航高亮
    const head = parts[0];
    U.$$('.nav-item').forEach((el) => {
      const r = el.dataset.route;
      const on =
        r === head ||
        (r === 'playlists' && head === 'local') ||
        (r === 'playlists' && head === 'playlists');
      el.classList.toggle('active', !!on);
    });
    U.$$('.pl-row').forEach((el) => {
      el.classList.toggle('active', head === 'local' && el.dataset.pl === parts[1]);
    });

    switch (head) {
      case 'charts':
        return Views.charts();
      case 'square':
        return Views.square();
      case 'sources':
        return Views.sourcePage();
      case 'search':
        return Views.search(decodeURIComponent(parts[1] || ''), parts[2] || '');
      case 'chart':
        return Views.chartDetail(parts[2], parts[1]);
      case 'playlist':
        return Views.playlist(parts[2], parts[1]);
      case 'album':
        return Views.album(parts[2], parts[1]);
      case 'liked':
        return Views.liked();
      case 'recent':
        return Views.recent();
      case 'me':
        return Views.me();
      case 'hifini':
        return Views.hifiniPage();
      case 'downloads':
        return Views.downloads();
      case 'playlists':
        return Views.playlists();
      case 'local':
        return Views.localPlaylist(parts[1]);
      case 'discover':
      default:
        return Views.discover();
    }
  }

  function back() {
    const prev = history.pop();
    if (prev) {
      currentRoute = '';
      location.hash = prev;
      render();
    } else {
      go('/discover', { force: true });
    }
  }

  /* ------------------------------ 主题 ------------------------------ */
  function applyTheme(mode) {
    document.documentElement.dataset.mode = mode;
    const gear = document.getElementById('btn-settings');
    if (gear) gear.title = mode === 'dark' ? '切换到浅色皮肤' : '切换到深色皮肤';
    API.settings({ theme: mode }).catch(() => {});
    // 安卓原生状态栏 / 导航栏跟着皮肤走，避免浅色界面顶着一条深色状态栏。
    // 颜色取当前皮肤的 --bg-app，原生端直接刷成同一个色号，才不会在状态栏
    // 与页面顶栏之间留下一条肉眼可见的色差带。
    try {
      const css = getComputedStyle(document.documentElement);
      let bar = (css.getPropertyValue('--bg-app') || '').trim();
      if (!bar) bar = mode === 'light' ? '#F6F7FA' : '#0E1014';
      if (window.QidianNative && window.QidianNative.setAppearance) {
        window.QidianNative.setAppearance(mode, bar);
      }
    } catch (e) {}
  }

  /* ------------------------------ 侧边栏歌单 ------------------------------ */
  function renderSidebarPlaylists() {
    const box = document.getElementById('sidebar-playlists');
    const boot = window.APP_BOOT || {};
    const lists = (boot.playlists || []);
    const likedCount = (boot.liked || []).length;
    box.innerHTML = lists
      .map((p) => {
        const isLiked = p.id === 'pl_default';
        const count = isLiked ? likedCount : p.songs?.length || 0;
        const cover = isLiked ? boot.liked?.[0]?.cover || '' : p.cover || p.songs?.[0]?.cover || '';
        return `
      <div class="pl-row" data-pl="${p.id}" data-liked="${isLiked ? 1 : 0}">
        <div class="pl-cover">${
          cover
            ? `<img src="${U.cover(cover, boot.liked?.[0]?.source)}" onerror="this.parentNode.textContent='♪'"/>`
            : '♪'
        }</div>
        <div class="pl-text">
          <div class="pl-name">${U.esc(p.name)}</div>
          <div class="pl-count">${count} 首</div>
        </div>
      </div>`;
      })
      .join('');
    box.querySelectorAll('.pl-row').forEach((row) => {
      row.addEventListener('click', () => {
        if (row.dataset.liked === '1') go('/liked');
        else go(`/local/${row.dataset.pl}`);
      });
    });
  }

  async function createPlaylist() {
    const names = (window.APP_BOOT?.playlists || []).map((p) => p.name);
    const name = await Dialog.ask({
      title: '新建歌单',
      value: names.includes('新建歌单') ? `新建歌单 ${names.length + 1}` : '新建歌单',
      placeholder: '歌单名称',
      okText: '创建',
      validate: (v) => Dialog.checkName(v, names),
    });
    if (name === null) return;
    try {
      const r = await API.createPlaylist(name);
      window.APP_BOOT.playlists.push({ ...r.playlist, songs: [] });
      renderSidebarPlaylists();
      U.toast(`已创建「${r.playlist.name}」`);
      go(`/local/${r.playlist.id}`, { force: true });
    } catch (e) {
      U.toast(e.message);
    }
  }

  async function refreshBoot() {
    try {
      const b = await API.bootstrap();
      window.APP_BOOT = b;
      Player.state.liked = new Set((b.liked || []).map((s) => `${s.source}:${s.id}`));
      Player.updateLike();
    } catch {
      /* ignore */
    }
  }

  /** 选一个歌单加入（anchor = 触发按钮，面板贴着它浮出；缺省退回底栏「更多」） */
  function pickPlaylist(songs, anchor) {
    const box = anchor || document.getElementById('btn-more');
    FolderPicker.open({
      kind: 'playlist',
      anchor: box,
      onPick: async ({ playlistId, name }) => {
        try {
          await API.addToPlaylist(playlistId, songs);
          await refreshBoot();
          renderSidebarPlaylists();
          U.toast(`已加入「${name}」`);
        } catch (e) {
          U.toast(e.message);
        }
      },
    });
  }

  /**
   * 直接点「添加到歌单」：上次加过哪个歌单就还加到那儿，没记录时才弹面板让用户选。
   * 这是用户明确要的行为 —— 日常加歌不该每次都点两下。
   */
  async function quickAddToPlaylist(song, anchor) {
    const id = window.APP_BOOT?.settings?.lastPlaylistId || '';
    const pl = (window.APP_BOOT?.playlists || []).find((p) => p.id === id);
    if (!pl) return pickPlaylist([song], anchor);
    try {
      await API.addToPlaylist(id, [song]);
      U.toast(`已加入「${pl.name}」`);
    } catch (e) {
      U.toast(e.message);
    }
  }

  /* ------------------------------ 音质 ------------------------------ */
  const QUALITY_OPTIONS = [
    ['max', '最高'],
    ['hires', 'Hi-Res'],
    ['lossless', '无损 FLAC'],
    ['high', '高品 320K'],
    ['standard', '标准 128K'],
  ];
  function qualityPrefLabel() {
    const cur = API.qualityPref();
    return (QUALITY_OPTIONS.find(([id]) => id === cur) || QUALITY_OPTIONS[0])[1];
  }
  /** 音质选择菜单：播放页徽标和列表里的小标签共用一处 */
  function pickQuality(anchor) {
    const cur = API.qualityPref();
    const r = anchor.getBoundingClientRect();
    U.menu(r.left, r.bottom + 8, QUALITY_OPTIONS.map(([id, label]) => ({
      label: `${cur === id ? '●' : '○'} ${label}`,
      onClick: () => Player.setQuality(id),
    })));
  }
  function wireQualityChip() {
    const chip = document.getElementById('np-quality');
    if (!chip) return;
    const render = () => {
      const q = Player.state.quality;
      // 有实际结果显示实际档位；还没播歌时显示当前偏好
      chip.textContent = q?.label ? `音质 ${q.label}` : `音质：${qualityPrefLabel()}`;
      chip.classList.toggle('is-lossless', q?.level === 'lossless' || q?.level === 'hires');
    };
    chip.addEventListener('click', () => pickQuality(chip));
    Player.on('quality', render);
    render();
  }

  /* ------------------------------ 下载 ------------------------------ */
  /** 正在看下载库时，下载完成要顺带刷新列表，否则看着像没成功 */
  function refreshDownloadsIfOpen() {
    if (!/^#\/downloads/.test(location.hash || '')) return;
    if (typeof Views !== 'undefined' && Views.downloads) Views.downloads();
  }
  /** 发起下载（桌面进队列轮询任务，安卓等原生回调补记录）。folder 缺省 → 上次选过的目录 */
  async function downloadSong(song, folder) {
    FolderPicker.close();
    const folderId = folder && 'folderId' in folder ? folder.folderId : window.APP_BOOT?.settings?.lastDownloadFolder || '';
    // 缺省目录时也要让用户看见落到哪儿，否则「上次的目录」是个黑盒
    const folderName =
      (folder && folder.folder) ||
      ((window.APP_BOOT?.folders?.download || []).find((f) => f.id === folderId)?.name || '');
    const to = folderName ? `到「${folderName}」` : '';
    U.toast(`开始下载《${song.name}》${to}`);
    try {
      const r = await API.startDownload(song, folderId);
      if (!r.desktop) return; // 安卓：完成时由 __qdNativeDone 通知
      const poll = setInterval(async () => {
        try {
          const s = await API.downloadStatus(r.taskId);
          const t = s.task;
          if (!t) {
            clearInterval(poll);
            return;
          }
          // 排队 / 下载中都还没结果，继续轮询（以前只认 running，排队会被误判成失败）
          if (t.status === 'queued' || t.status === 'running') return;
          clearInterval(poll);
          const tag = t.label ? `（${t.label}）` : '';
          if (t.status === 'done') {
            U.toast(`已下载《${song.name}》${tag}${t.folder ? ` · ${t.folder}` : ''}`);
          } else if (t.status === 'cancelled') {
            U.toast(`已取消下载《${song.name}》`);
          } else {
            U.toast(`下载失败：${t.error || '未知原因'}`);
          }
          refreshDownloadsIfOpen();
        } catch {
          clearInterval(poll);
        }
      }, 1200);
    } catch (e) {
      U.toast(`下载失败：${e.message}`);
    }
  }

  /**
   * 批量下载：只负责把任务塞进队列，并发与续传都在服务端排。
   * 逐首 await 是为了拿到稳定的入队顺序（服务端队列是 FIFO）。
   */
  async function downloadSongs(songs, folder) {
    FolderPicker.close();
    const list = (songs || []).filter((s) => s && s.source && s.id);
    if (!list.length) {
      U.toast('没有可下载的歌曲');
      return 0;
    }
    const folderId = folder && 'folderId' in folder ? folder.folderId : window.APP_BOOT?.settings?.lastDownloadFolder || '';
    const folderName =
      (folder && folder.folder) ||
      ((window.APP_BOOT?.folders?.download || []).find((f) => f.id === folderId)?.name || '');
    const to = folderName ? `，存到「${folderName}」` : '';
    const total = list.length;

    // 安卓的原生下载没有队列，这里手动串行：上一个结束（done/error）再起下一个，
    // 一次甩 20 个原生线程过去会一起抢带宽、也一起撞风控
    if (API.isAndroid()) {
      U.toast(`开始下载 ${total} 首${to}（逐个进行）`);
      const queue = list.slice();
      let ok = 0;
      let failed = 0;
      const one = async () => {
        const s = queue.shift();
        if (!s) {
          U.toast(`批量下载结束：成功 ${ok} 首${failed ? `，失败 ${failed} 首` : ''}`);
          refreshDownloadsIfOpen();
          return;
        }
        let taskId = '';
        try {
          const r = await API.startDownload(s, folderId);
          taskId = r.taskId || '';
        } catch {
          failed++;
          return one();
        }
        const settled = await new Promise((resolve) => {
          const t0 = Date.now();
          const timer = setInterval(() => {
            let st = 'done';
            try {
              st = JSON.parse(window.QidianNative.taskStatus(taskId)).status;
            } catch {
              /* 桥不可用时按完成处理，别把队卡死 */
            }
            // 原生下载失败只弹 toast、不回调页面，所以只能靠 taskStatus 判断
            if (st !== 'running' || Date.now() - t0 > 90000) {
              clearInterval(timer);
              resolve(st);
            }
          }, 700);
        });
        if (settled === 'error' || settled === 'unknown') failed++;
        else ok++;
        return one();
      };
      one();
      return total;
    }

    U.toast(`已加入 ${total} 首到下载队列${to}`);
    let failed = 0;
    for (const s of list) {
      try {
        await API.startDownload(s, folderId);
      } catch {
        failed++;
      }
    }
    if (failed) U.toast(`${failed} 首没能入队（可能是音源不可用）`);
    refreshDownloadsIfOpen();
    return total - failed;
  }

  /** 安卓原生层下载完成回调：补写下载库记录 */
  window.__qdNativeDone = (recJson) => {
    try {
      const rec = typeof recJson === 'string' ? JSON.parse(recJson) : recJson;
      if (rec && rec.song) API.androidAddDownload(rec);
      U.toast(`已下载《${rec.song.name}》${rec.label ? `（${rec.label}）` : ''}`);
      refreshDownloadsIfOpen();
    } catch {
      /* ignore */
    }
  };

  /* ------------------------------ 播放器主题 ------------------------------ */
  const THEMES = [    { id: 'vinyl', name: '沉浸唱片', preview: 'vinyl' },
    { id: 'card', name: '方形卡片', preview: 'card' },
    { id: 'cover', name: '封面平铺', preview: 'cover' },
    { id: 'disc', name: '唱片居中', preview: 'disc' },
    { id: 'lyrics', name: '全屏歌词', preview: 'lyrics' },
  ];

  // 缩略图是一张迷你版式，而不是一块纯色
  const PREVIEWS = {
    vinyl: '<div class="tp tp-vinyl"><span class="tp-disc"></span><div class="tp-lines"><i class="on" style="width:78%"></i><i style="width:54%"></i><i style="width:66%"></i></div></div>',
    card: '<div class="tp tp-card"><span class="tp-card-sq"></span><div class="tp-lines c"><i style="width:70%"></i><i style="width:44%"></i></div></div>',
    cover: '<div class="tp tp-cover"><span class="tp-cover-img"></span><div class="tp-lines"><i style="width:74%"></i><i class="on" style="width:46%"></i></div></div>',
    disc: '<div class="tp tp-discm"><div class="tp-lines"><i style="width:76%"></i><i style="width:52%"></i></div><span class="tp-disc"></span><div class="tp-lines"><i class="on" style="width:64%"></i><i style="width:46%"></i></div></div>',
    lyrics: '<div class="tp tp-lyr"><div class="tp-lines c"><i style="width:58%"></i><i style="width:42%"></i><i class="on" style="width:66%"></i><i style="width:40%"></i></div></div>',
  };

  function renderThemeTiles(active) {
    const grid = document.getElementById('theme-grid');
    grid.innerHTML = THEMES.map(
      (t) => `<div class="theme-tile ${t.id === active ? 'active' : ''}" data-theme="${t.id}">
        <div class="theme-preview">${PREVIEWS[t.preview] || ''}</div>
        <div class="theme-label"><span>${t.name}</span><span>内置</span></div>
      </div>`
    ).join('');
    grid.querySelectorAll('.theme-tile').forEach((tile) => {
      tile.addEventListener('click', () => {
        const id = tile.dataset.theme;
        document.getElementById('nowplaying').dataset.theme = id;
        renderThemeTiles(id);
        API.settings({ playerTheme: id }).catch(() => {});
      });
    });
    document.getElementById('local-theme-count').textContent = String(THEMES.length);
  }

  /* ------------------------------ 事件装配 ------------------------------ */
  function wire() {
    // 导航
    U.$$('.nav-item').forEach((el) => {
      el.addEventListener('click', () => {
        closeSidebar();
        go(`/${el.dataset.route}`);
      });
    });
    document.getElementById('btn-back').addEventListener('click', back);

    // 平板抽屉侧边栏：汉堡按钮开关 + 遮罩点击关闭
    const sidebar = document.getElementById('sidebar');
    const scrim = document.getElementById('sidebar-scrim');
    function openSidebar() {
      sidebar.classList.add('open');
      scrim.classList.add('show');
    }
    function closeSidebar() {
      sidebar.classList.remove('open');
      scrim.classList.remove('show');
    }
    document.getElementById('btn-menu').addEventListener('click', () => {
      sidebar.classList.contains('open') ? closeSidebar() : openSidebar();
    });
    scrim.addEventListener('click', closeSidebar);
    // 歌单行点击后也收起抽屉
    document.getElementById('sidebar-playlists').addEventListener('click', () => {
      closeSidebar();
    });

    // 播放页音质徽标
    wireQualityChip();

    // 底栏「更多」：对当前歌曲做喜欢 / 加歌单 / 下载（与列表行内三枚图标一致）
    const moreBtn = document.getElementById('btn-more');
    if (moreBtn) {
      moreBtn.addEventListener('click', () => {
        const song = Player.current();
        if (!song) return U.toast('还没有在播放的歌曲');
        const liked = Player.isLiked(song);
        const r = moreBtn.getBoundingClientRect();
        U.menu(r.right - 200, r.top - 120, [
          { label: liked ? '取消喜欢' : '喜欢', icon: liked ? '#i-heart-fill' : '#i-heart', onClick: () => Player.toggleLike(song) },
          { label: '添加到歌单', icon: '#i-playlist-add', onClick: () => pickPlaylist([song], moreBtn) },
          { label: '下载', icon: '#i-download', onClick: () => downloadSong(song) },
        ]);
      });
    }

    // 搜索
    const input = document.getElementById('search-input');    const box = input.closest('.search-box');
    const shPanel = document.getElementById('search-history');
    const shList = document.getElementById('sh-list');
    let searchHistory = [];
    let timer = null;

    // 提交一次搜索（Enter 或点历史条目时调用）
    function commitSearch(v) {
      const q = (v || '').trim();
      if (!q) return;
      clearTimeout(timer);
      input.value = q;
      box.classList.add('has-value');
      hideSearchHistory();
      go(`/search/${encodeURIComponent(q)}`, { force: true });
      render();
      API.pushSearchHistory(q).then((r) => {
        searchHistory = r.history || [];
      }).catch(() => {});
    }

    function renderSearchHistory() {
      if (!searchHistory.length) {
        shList.innerHTML = `<div class="sh-empty">暂无搜索历史</div>`;
        return;
      }
      shList.innerHTML = searchHistory
        .map((q, i) => `
          <div class="sh-item" data-q="${U.esc(q)}" data-i="${i}">
            <svg class="ic"><use href="#i-search"/></svg>
            <span class="sh-text">${U.esc(q)}</span>
            <button class="sh-del" data-del="${U.esc(q)}" title="删除"><svg class="ic"><use href="#i-close"/></svg></button>
          </div>`)
        .join('');
    }

    function showSearchHistory() {
      if (!searchHistory.length) {
        shList.innerHTML = `<div class="sh-empty">暂无搜索历史</div>`;
        shPanel.hidden = false;
        return;
      }
      renderSearchHistory();
      shPanel.hidden = false;
    }

    function hideSearchHistory() {
      shPanel.hidden = true;
    }

    // 点击历史条目 → 搜索
    shList.addEventListener('click', (e) => {
      const del = e.target.closest('.sh-del');
      if (del) {
        const q = del.dataset.del;
        API.removeSearchHistory(q).then((r) => {
          searchHistory = r.history || [];
          renderSearchHistory();
          if (!searchHistory.length) showSearchHistory();
        }).catch(() => {});
        return;
      }
      const item = e.target.closest('.sh-item');
      if (item) commitSearch(item.dataset.q);
    });

    // 清空全部历史
    document.getElementById('sh-clear').addEventListener('click', () => {
      API.clearSearchHistory().then((r) => {
        searchHistory = r.history || [];
        renderSearchHistory();
        if (!searchHistory.length) showSearchHistory();
      }).catch(() => {});
    });

    input.addEventListener('focus', () => {
      // 从后端拉最新历史再展示
      API.searchHistory().then((r) => {
        searchHistory = r.history || [];
        showSearchHistory();
      }).catch(() => {});
    });
    input.addEventListener('blur', () => {
      // 延迟隐藏，避免点击历史条目/删除按钮时 blur 先于 click 触发
      setTimeout(hideSearchHistory, 150);
    });
    input.addEventListener('input', () => {
      box.classList.toggle('has-value', !!input.value.trim());
      if (input.value.trim()) hideSearchHistory();
      clearTimeout(timer);
      const v = input.value.trim();
      if (!v) {
        API.searchHistory().then((r) => {
          searchHistory = r.history || [];
          showSearchHistory();
        }).catch(() => {});
        return;
      }
      timer = setTimeout(() => {
        go(`/search/${encodeURIComponent(v)}`, { force: true });
        render();
      }, 480);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && input.value.trim()) {
        commitSearch(input.value.trim());
      }
      if (e.key === 'Escape') input.blur();
    });

    /* 手机上点输入框以外的地方、切页面、滚列表，都要把历史面板收掉。
       桌面端只靠 blur 就够了，但 Android WebView 里 focus 常常在点了别处
       之后依然留在输入框上（不触发 blur），面板就一路挂着不消失。 */
    document.addEventListener(
      'pointerdown',
      (e) => {
        if (shPanel.hidden) return;
        const t = e.target;
        if (t && (t.closest && (t.closest('.search-box') || t.closest('#search-history')))) return;
        hideSearchHistory();
        if (document.activeElement === input) input.blur();
      },
      true
    );
    window.addEventListener('hashchange', hideSearchHistory);
    content.addEventListener('scroll', hideSearchHistory, { passive: true });
    document.addEventListener(
      'touchmove',
      (e) => {
        const t = e.target;
        if (t && t.closest && t.closest('#search-history')) return;
        hideSearchHistory();
      },
      { passive: true }
    );
    document.getElementById('search-clear').addEventListener('click', () => {
      input.value = '';
      box.classList.remove('has-value');
      input.focus();
    });

    // 主题切换（原太阳图标已移除，改由右上角齿轮按钮接管）
    document.getElementById('btn-settings').addEventListener('click', () => {
      const next = document.documentElement.dataset.mode === 'dark' ? 'light' : 'dark';
      applyTheme(next);
    });

    // 播放器控件
    document.getElementById('btn-play').addEventListener('click', () => Player.toggle());
    document.getElementById('btn-prev').addEventListener('click', () => Player.prev());
    document.getElementById('btn-next').addEventListener('click', () => Player.next());
    document.getElementById('btn-mode').addEventListener('click', () => Player.cycleMode());
    document.getElementById('btn-like').addEventListener('click', () => Player.toggleLike());
    document.getElementById('btn-volume').addEventListener('click', () => Player.toggleMute());

    // 播放详情
    // 底栏的歌曲信息是「开/关」切换，避免只能靠播放页左上角一个入口返回
    document.getElementById('pb-current').addEventListener('click', () => {
      // 手机端迷你条只是展示，进播放页统一走底栏中间那枚唱片键
      if (document.documentElement.classList.contains('m-ui')) return;
      if (!Player.current()) return;
      Player.openNowPlaying(!Player.isNowPlayingOpen());
    });
    document.getElementById('np-collapse').addEventListener('click', () => Player.openNowPlaying(false));
    document.getElementById('np-theme-btn').addEventListener('click', () => {
      const d = document.getElementById('theme-drawer');
      renderThemeTiles(document.getElementById('nowplaying').dataset.theme);
      d.classList.add('open');
    });
    document.getElementById('drawer-close').addEventListener('click', () => {
      document.getElementById('theme-drawer').classList.remove('open');
    });

    // 队列
    document.getElementById('btn-queue').addEventListener('click', () => {
      Player.renderQueue();
      document.getElementById('queue-drawer').classList.add('open');
    });
    document.getElementById('queue-close').addEventListener('click', () => {
      document.getElementById('queue-drawer').classList.remove('open');
    });
    document.getElementById('queue-list').addEventListener('click', (e) => {
      const item = e.target.closest('[data-i]');
      if (!item) return;
      Player.resetSkips();
      Player.playAt(Number(item.dataset.i));
      Player.renderQueue();
    });

    document.getElementById('btn-new-playlist').addEventListener('click', createPlaylist);

    // 下载 / 加歌单按钮的悬停目录面板（document 级，只注册一次）
    wireFolderPicker();

    // 键盘（桌面端）：空格播放/暂停、←/→ 快退快进 5 秒、↑/↓ 音量、M 静音、Shift+←/→ 切歌、Esc 收浮层
    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) return;
      // 带 Ctrl / Cmd 的组合留给系统（Ctrl+← 是切虚拟桌面，别抢）
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Space') {
        e.preventDefault();
        Player.toggle();
      } else if (e.code === 'ArrowRight' && e.shiftKey) {
        Player.next();
      } else if (e.code === 'ArrowLeft' && e.shiftKey) {
        Player.prev();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        Player.seekBy(5);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        Player.seekBy(-5);
      } else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        e.preventDefault();
        const step = e.code === 'ArrowUp' ? 0.05 : -0.05;
        Player.setVolume(Player.state.volume + step, true);
      } else if (e.code === 'KeyM') {
        Player.toggleMute();
        U.toast(Player.state.muted ? '已静音' : '取消静音');
      } else if (e.code === 'Escape') {
        Player.openNowPlaying(false);
        U.closeMenu();
        FolderPicker.close();
        document.getElementById('theme-drawer').classList.remove('open');
        document.getElementById('queue-drawer').classList.remove('open');
      }
    });

    // 播放状态变化 → 刷新列表高亮
    Player.on('playing', () => Views.refreshPlayingRows());
    Player.on('queue', () => Views.refreshPlayingRows());
    // 可播性变化（换源成功 / 无音源）→ 同步行上的灰显标记
    Player.on('availability', () => Views.refreshPlayingRows());
    Player.on('liked', async () => {
      await refreshBoot();
      if (currentRoute.startsWith('/liked')) {
        currentRoute = '';
        render();
      }
    });

    // Electron 窗口按钮
    document.querySelectorAll('[data-win]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (window.kaiduan) window.kaiduan.window(btn.dataset.win);
      });
    });

    window.addEventListener('hashchange', () => {
      Player.openNowPlaying(false);
      render();
    });
  }

  /* ------------------------------ 目录面板 ------------------------------ */
  /**
   * 悬停「下载 / 添加到歌单」按钮时浮出目录面板，触屏上长按效果一致。
   * 不用点击触发，是为了让「直接点 = 沿用上次目录」这条路径保持零摩擦。
   */
  function wireFolderPicker() {
    const btnOf = (t) =>
      t && t.closest ? t.closest('[data-act="download"],[data-act="playlist"]') : null;
    let hoverTimer = null;
    let pressTimer = null;
    let pressX = 0;
    let pressY = 0;

    const openFor = (btn) => {
      const song = btn.__song;
      if (!song) return;
      if (btn.dataset.act === 'download') {
        FolderPicker.open({
          kind: 'download',
          anchor: btn,
          onPick: ({ folderId, folder }) => downloadSong(song, { folderId, folder }),
        });
      } else {
        FolderPicker.open({
          kind: 'playlist',
          anchor: btn,
          onPick: async ({ playlistId, name }) => {
            try {
              await API.addToPlaylist(playlistId, [song]);
              await refreshBoot();
              renderSidebarPlaylists();
              U.toast(`已加入「${name}」`);
            } catch (e) {
              U.toast(e.message);
            }
          },
        });
      }
    };

    document.addEventListener('mouseover', (e) => {
      // 面板里弹出了新建输入框：指针移到弹窗上不算「移出面板」
      if (e.target.closest && e.target.closest('.dlg-mask')) return;
      const btn = btnOf(e.target);
      if (!btn) {
        // 指针已经跑到按钮和面板之外了，收起来（比 mouseout 稳：面板盖住指针时也能收到）
        if (FolderPicker.isOpen() && !(e.target.closest && e.target.closest('#fp-panel'))) {
          FolderPicker.scheduleClose(220);
        }
        return;
      }
      FolderPicker.keepOpen();
      // 每次移入都重新计时，不记住「上次是哪个按钮」——那个状态很容易和真实指针走岔
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => openFor(btn), 320);
    });

    document.addEventListener('mouseout', (e) => {
      const btn = btnOf(e.target);
      if (!btn || btn.contains(e.relatedTarget)) return;
      clearTimeout(hoverTimer);
      if (FolderPicker.isOpen()) FolderPicker.scheduleClose(300);
    });

    // 触屏长按 0.45s 弹面板
    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      const btn = btnOf(e.target);
      if (!btn) return;
      pressX = e.clientX;
      pressY = e.clientY;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(() => {
        FolderPicker.markSuppress(800);
        if (navigator.vibrate) navigator.vibrate(12);
        openFor(btn);
      }, 450);
    });
    const cancelPress = () => clearTimeout(pressTimer);
    document.addEventListener('pointerup', cancelPress);
    document.addEventListener('pointercancel', cancelPress);
    document.addEventListener('pointermove', (e) => {
      if (Math.abs(e.clientX - pressX) > 10 || Math.abs(e.clientY - pressY) > 10) cancelPress();
    });

    // 长按刚弹过面板，紧跟着的 click 要吃掉，否则会同时下一个任务
    document.addEventListener(
      'click',
      (e) => {
        if (FolderPicker.consumeSuppress()) {
          e.stopPropagation();
          e.preventDefault();
        }
      },
      true
    );

    // 点面板和按钮以外的地方就关掉
    document.addEventListener(
      'click',
      (e) => {
        if (!FolderPicker.isOpen()) return;
        if (e.target.closest('#fp-panel')) return;
        // 面板里弹的输入框浮在最上层，点它的「确定」不算点到外面
        if (e.target.closest && e.target.closest('.dlg-mask')) return;
        if (btnOf(e.target)) return;
        FolderPicker.close();
      },
      true
    );
  }

  /* ------------------------------ 启动 ------------------------------ */
  async function boot() {
    if (window.kaiduan) document.body.classList.add('is-electron');

    let data;
    try {
      data = await API.bootstrap();
    } catch (e) {
      // 真机排障用：把构建号、页面地址和内核状态一并显示，截图就能定位
      const build = window.QIDIAN_BUILD || 'dev';
      const engine = typeof window.QidianEngine === 'undefined' ? 'no-engine' : 'engine';
      const host = (typeof location !== 'undefined' ? location.origin : '?');
      content.innerHTML = `<div class="empty">${U.icon('#i-globe')}<div>无法连接本地服务：${U.esc(e.message)}<br><span style="opacity:.6;font-size:12px">build ${U.esc(build)} · ${U.esc(host)} · ${engine}</span></div></div>`;
      return;
    }
    window.APP_BOOT = data;
    window.PlayerState.liked = new Set((data.liked || []).map((s) => `${s.source}:${s.id}`));

    applyTheme(data.settings?.theme || 'light');
    Player.state.mode = data.settings?.playMode || 'list';
    Player.state.volume = data.settings?.volume ?? 0.7;
    Player.setVolume(Player.state.volume);
    document.getElementById('nowplaying').dataset.theme = data.settings?.playerTheme || 'vinyl';

    renderSidebarPlaylists();
    wire();
    renderThemeTiles(data.settings?.playerTheme || 'vinyl');

    if (!location.hash) location.hash = '/discover';
    await render();
  }

  return {
    go,
    back,
    boot,
    render,
    createPlaylist,
    renderSidebarPlaylists,
    pickPlaylist,
    quickAddToPlaylist,
    pickQuality,
    refreshBoot,
    applyTheme,
    downloadSong,
    downloadSongs,
  };
})();

document.addEventListener('DOMContentLoaded', () => App.boot());

'use strict';

/**
 * 手机模式 UI：底部导航（中间是播放键）+ 播放页操作区（全部由 html.m-ui 类驱动）。
 *
 * 生效条件（满足其一）：
 *   1. Android 手机版 APK 注入 window.QIDIAN_DEVICE_MODE === 'mobile'
 *   2. 视口 ≤ 640px（浏览器窄窗 / 未打标记的小屏设备兜底）
 *
 * 桌面端与平板版 APK 不满足任一条件，零影响。
 *
 * 布局约定（照效果图）：
 *   - 顶栏只剩「搜索框 + 主题圆钮」，汉堡与后退都收掉；只有进到二级页才浮出返回
 *   - 底栏 5 格：发现 / 榜单 /[播放键] / 广场 / 我的，播放键抬起到栏外
 *   - 喜欢 / 最近 / 歌单 / 下载库全部收进「我的」（/me）
 */
(() => {
  // 平板（Android pad APK / iPad）走桌面版布局，但列表、卡片要跟手机一样带封面，
  // 这层标记专门给 CSS 用：html.p-ui
  if (window.QIDIAN_DEVICE_MODE === 'pad') {
    document.documentElement.classList.add('p-ui');
  }

  const marked = window.QIDIAN_DEVICE_MODE === 'mobile';
  const narrow = !window.QIDIAN_DEVICE_MODE &&
    window.matchMedia('(max-width: 640px)').matches;
  if (!marked && !narrow) return;

  const html = document.documentElement;
  html.classList.add('m-ui');

  /* 二级页清单：这些路由才显示左上角返回（主 Tab 页保持干净） */
  const DETAIL_ROUTES = [
    'liked', 'recent', 'playlists', 'downloads', 'sources',
    'search', 'playlist', 'album', 'chart', 'local',
  ];

  document.addEventListener('DOMContentLoaded', () => {
    const app = document.getElementById('app');
    if (!app) return;

    injectNowPlayingExtras();
    injectNowPlayingProgress();
    injectTabbar();
    bindPlayerButtons();
    setupLyricsMode();
    bindLiveNotification();
    watchRoute();
    syncSongPresence();
  });

  /* ---------------- 路由同步：底栏高亮 + 二级页返回 + 顶部留白 ---------------- */
  function watchRoute() {
    const sync = () => {
      const parts = (location.hash.replace(/^#/, '') || '/discover').split('/').filter(Boolean);
      const head = parts[0] || 'discover';
      const bar = document.getElementById('m-tabbar');
      if (bar) {
        bar.querySelectorAll('.m-tab').forEach((t) => {
          const r = t.dataset.route;
          // 我的旗下的子页（喜欢/最近/歌单/下载/音源）统一高亮「我的」
          const inMine = r === 'me' && DETAIL_ROUTES.includes(head) && head !== 'search';
          t.classList.toggle('active', r === head || inMine);
        });
      }
      const isDetail = parts.length > 1 || DETAIL_ROUTES.includes(head);
      html.classList.toggle('m-has-back', isDetail);
    };
    window.addEventListener('hashchange', sync);
    sync();
  }

  /* ---------------- 播放状态：中间播放键 + 迷你条显隐 ---------------- */
  function syncSongPresence() {
    const has = !!(typeof Player !== 'undefined' && Player.state.queue.length);
    html.classList.toggle('m-has-song', has);
  }

  function bindPlayerButtons() {
    const playBtn = document.getElementById('m-play');
    const ring = playBtn && playBtn.querySelector('.m-play-ring');
    const art = document.getElementById('m-play-art');
    const audio = document.getElementById('audio');

    const paint = (on) => {
      // 中间键只做入口，外圈显示进度；内圈放当前歌曲封面
      html.classList.toggle('m-playing', on);
    };
    const paintArt = () => {
      if (!art) return;
      const song = Player.state.queue[Player.state.index];
      const url = song ? U.cover(song.cover, song.source) : '';
      art.style.backgroundImage = url ? `url("${url}")` : '';
      art.classList.toggle('has', !!url);
    };
    Player.on('playing', (e) => {
      paint(!!e.detail);
      syncSongPresence();
      paintArt();
    });
    paint(!!Player.state.playing);
    paintArt();

    const paintRing = () => {
      if (!ring) return;
      const d = audio ? audio.duration : 0;
      const p = d ? Math.min(100, (audio.currentTime / d) * 100) : 0;
      ring.style.setProperty('--p', `${p}%`);
    };
    if (audio) {
      audio.addEventListener('timeupdate', paintRing);
      audio.addEventListener('loadedmetadata', paintRing);
    }
    paintRing();

    Player.on('queue', () => {
      syncSongPresence();
      paint(!!Player.state.playing);
      paintArt();
    });
  }

  /* ---------------- 歌词两种形态 ----------------
     默认：唱片 + 当前一句 + 下一句（点歌词进全屏）
     全屏：唱片收起，歌词铺满，当前句带时间与进度圆点（再点当前句收起） */
  function setupLyricsMode() {
    const np = document.getElementById('nowplaying');
    const lyrics = document.getElementById('np-lyrics');
    const themeBtn = document.getElementById('np-theme-btn');
    if (!np || !lyrics || !themeBtn) return;

    np.classList.add('m-np-l2');
    lyrics.classList.add('m-l2');

    const audio = document.getElementById('audio');
    let curIdx = -1;
    let fullIdx = -1;

    const lines = () => [...lyrics.querySelectorAll('.lyric-line')];
    const fmt = (s) => {
      if (!isFinite(s) || s < 0) s = 0;
      return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    };
    const indexAt = () => {
      const ls = lines();
      if (!ls.length) return -1;
      const t = (audio ? audio.currentTime : 0) + 0.15;
      let i = -1;
      for (let n = 0; n < ls.length; n++) {
        const lt = Number(ls[n].dataset.t);
        if (Number.isFinite(lt) && lt <= t) i = n;
      }
      return i;
    };

    /* 全屏模式：当前句（没人唱到的前奏就落在第一句）单独标记 + 时间 */
    const paintFull = () => {
      if (!np.classList.contains('m-np-lyric')) return;
      const ls = lines();
      if (!ls.length) return;
      const i = Math.max(0, indexAt());
      if (i === fullIdx && ls[i] && ls[i].classList.contains('is-fullcur')) return;
      fullIdx = i;
      ls.forEach((l, n) => {
        l.classList.toggle('is-fullcur', n === i);
        if (n === i) l.dataset.tt = fmt(Number(l.dataset.t) || 0);
      });
    };

    const applyCompact = () => {
      if (np.classList.contains('m-np-lyric')) return;
      const ls = lines();
      if (!ls.length) return;
      const i = Math.max(0, indexAt());
      if (i === curIdx && ls[i] && ls[i].classList.contains('is-cur')) return;
      curIdx = i;
      ls.forEach((l, n) => {
        l.classList.toggle('is-cur', n === i);
        l.classList.toggle('is-next', n === i + 1);
      });
    };

    const setFull = (on) => {
      np.classList.toggle('m-np-lyric', on);
      lyrics.classList.toggle('m-full', on);
      if (on) {
        fullIdx = -1;
        lines().forEach((l) => l.classList.remove('is-cur', 'is-next'));
        paintFull();
        // 让播放内核重新定位一次当前句（它自己用 translate 滚动，滚轮/拖拽也归它管）
        if (typeof Player !== 'undefined') Player.state.lyricIndex = -1;
      } else {
        curIdx = -1;
        fullIdx = -1;
        lines().forEach((l) => l.classList.remove('is-fullcur'));
        applyCompact();
      }
      // 歌词区从「两句」变「整屏」时高度差很大，内核缓存的 maxY 必须重新量，
      // 否则全屏里一拖就停在很浅的位置 / 直接拖不动。
      requestAnimationFrame(() => {
        if (typeof Player !== 'undefined' && Player.relayoutLyric) Player.relayoutLyric();
      });
    };

    const exit = document.createElement('button');
    exit.className = 'np-lyric-exit';
    exit.title = '收起歌词';
    exit.innerHTML = '<svg class="ic"><use href="#i-chevron-down"/></svg>';
    themeBtn.after(exit);
    exit.addEventListener('click', () => setFull(false));

    if (audio) {
      audio.addEventListener('timeupdate', () => {
        applyCompact();
        paintFull();
      });
    }
    Player.on('queue', () => {
      curIdx = -1;
      fullIdx = -1;
      applyCompact();
      paintFull();
    });
    Player.on('playing', () => setTimeout(() => { applyCompact(); paintFull(); }, 260));

    new MutationObserver(() => {
      curIdx = -1;
      fullIdx = -1;
      applyCompact();
      paintFull();
    }).observe(lyrics, { childList: true, subtree: true });

    lyrics.addEventListener('click', (e) => {
      // 刚拖过歌词：这次 click 是拖拽尾巴，不能当成「点当前句」收起全屏
      if (lyrics.dataset.lyricDragged === '1') {
        delete lyrics.dataset.lyricDragged;
        return;
      }
      if (np.classList.contains('m-np-lyric')) {
        const line = e.target.closest('.lyric-line');
        // 全屏里点别的句子 = 原来那句跳转，别拦
        if (line && !line.classList.contains('is-fullcur') && !line.classList.contains('active')) return;
        e.preventDefault();
        e.stopPropagation();
        setFull(false);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (!Player.state.queue.length) return;
      setFull(true);
    }, true);

    applyCompact();
  }

  /* ---------------- 灵动岛 / 锁屏播放卡（安卓原生） ---------------- */
  function bindLiveNotification() {
    const bridge = window.QidianNative;
    if (!bridge || typeof bridge.liveUpdate !== 'function') return;

    const audio = document.getElementById('audio');
    let lastAt = 0;

    const push = (force) => {
      const s = Player.current();
      if (!s) {
        try { bridge.liveStop(); } catch (_) { /* 原生未就绪 */ }
        return;
      }
      const now = Date.now();
      if (!force && now - lastAt < 4000) return;
      lastAt = now;
      const d = (audio && audio.duration) || s.duration || 0;
      try {
        bridge.liveUpdate(JSON.stringify({
          title: s.name || '',
          artist: s.artist || '',
          cover: s.cover || '',
          source: s.source || '',
          playing: !!Player.state.playing,
          liked: !!(s && Player.isLiked(s)),
          position: audio ? audio.currentTime : 0,
          duration: isFinite(d) ? d : 0,
        }));
      } catch (_) { /* 通知失败不影响播放 */ }
    };

    ['playing', 'queue', 'quality', 'liked'].forEach((ev) => Player.on(ev, () => push(true)));
    if (audio) {
      audio.addEventListener('timeupdate', () => push(false));
      audio.addEventListener('play', () => push(true));
      audio.addEventListener('pause', () => push(true));
      audio.addEventListener('ended', () => push(true));
    }

    window.__qdMediaCmd = (cmd) => {
      if (cmd === 'play' || cmd === 'pause' || cmd === 'toggle') Player.toggle();
      else if (cmd === 'next') Player.next();
      else if (cmd === 'prev') Player.prev();
      else if (cmd === 'like') {
        const s = Player.current();
        if (s) Player.toggleLike(s);
      }
    };
    window.__qdSeekTo = (sec) => {
      const a = document.getElementById('audio');
      if (!a || !isFinite(a.duration)) return;
      a.currentTime = Math.max(0, Math.min(Number(sec) || 0, a.duration - 0.2));
    };

    push(true);
  }

  /* ---------------- 底部导航 ----------------
     5 格布局，中间是抬起的播放键：发现 / 榜单 / [播] / 广场 / 我的。
     喜欢、最近、歌单、下载库都收进了「我的」。 */
  function injectTabbar() {
    const app = document.getElementById('app');
    const bar = document.createElement('nav');
    bar.className = 'm-tabbar';
    bar.id = 'm-tabbar';
    bar.innerHTML = `
      <a class="m-tab" data-route="discover" href="#/discover">
        <svg class="ic"><use href="#i-wave"/></svg><span>发现</span>
      </a>
      <a class="m-tab" data-route="charts" href="#/charts">
        <svg class="ic"><use href="#i-chart"/></svg><span>榜单</span>
      </a>
      <button class="m-play" id="m-play" title="进入播放页">
        <span class="m-play-ring"></span>
        <span class="m-play-art" id="m-play-art"></span>
        <svg class="ic"><use href="#i-vinyl"/></svg>
      </button>
      <a class="m-tab" data-route="square" href="#/square">
        <svg class="ic"><use href="#i-globe"/></svg><span>广场</span>
      </a>
      <a class="m-tab" data-route="me" href="#/me">
        <svg class="ic"><use href="#i-user"/></svg><span>我的</span>
      </a>`;
    app.appendChild(bar);

    bar.addEventListener('click', (e) => {
      if (e.target.closest('#m-play')) {
        e.preventDefault();
        // 中间这枚是「进入播放页」的入口，不再兼任播放 / 暂停
        if (!Player.state.queue.length) return void U.toast('先选一首歌');
        Player.openNowPlaying(true);
        return;
      }
      const tab = e.target.closest('.m-tab');
      if (!tab) return;
      e.preventDefault();
      App.go(`/${tab.dataset.route}`);
    });
  }

  /* ---------------- 播放页进度条 ----------------
     播放页全屏，底栏被盖住：在操作行下面内嵌一条进度条，
     逻辑与底栏一致（按下即跳、拖动跟手），时间用 0:26 / 3:04 的紧凑样式。 */
  function injectNowPlayingProgress() {
    const npInfo = document.querySelector('.np-info');
    const audio = document.getElementById('audio');
    if (!npInfo || !audio) return;

    const wrap = document.createElement('div');
    wrap.className = 'm-np-progress';
    wrap.innerHTML = `
      <span class="m-np-cur">0:00</span>
      <div class="m-np-bar">
        <div class="m-np-fill"></div>
        <div class="m-np-dot"></div>
      </div>
      <span class="m-np-dur">0:00</span>`;
    npInfo.appendChild(wrap);

    const bar = wrap.querySelector('.m-np-bar');
    const fill = wrap.querySelector('.m-np-fill');
    const dot = wrap.querySelector('.m-np-dot');
    const cur = wrap.querySelector('.m-np-cur');
    const dur = wrap.querySelector('.m-np-dur');

    const fmt = (s) => {
      if (!isFinite(s) || s < 0) s = 0;
      return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    };

    const render = () => {
      const d = audio.duration || 0;
      const ratio = d ? audio.currentTime / d : 0;
      fill.style.width = `${ratio * 100}%`;
      dot.style.left = `${ratio * 100}%`;
      cur.textContent = fmt(audio.currentTime);
      dur.textContent = fmt(d);
    };
    audio.addEventListener('timeupdate', render);
    audio.addEventListener('loadedmetadata', render);

    let dragging = false;
    const moveTo = (e) => {
      const r = bar.getBoundingClientRect();
      if (!r.width) return;
      Player.seek((e.clientX - r.left) / r.width);
    };
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      try { bar.setPointerCapture(e.pointerId); } catch (_) { /* 已捕获 */ }
      moveTo(e);
      e.preventDefault();
    });
    bar.addEventListener('pointermove', (e) => {
      if (dragging) moveTo(e);
    });
    const end = (e) => {
      if (!dragging) return;
      dragging = false;
      try { bar.releasePointerCapture(e.pointerId); } catch (_) { /* 未捕获 */ }
    };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
  }

  /* ---------------- 播放页：操作行 + 底部控制（效果图那套） ---------------- */
  function injectNowPlayingExtras() {
    const np = document.getElementById('nowplaying');
    const npInfo = document.querySelector('.np-info');
    const lyrics = document.getElementById('np-lyrics');
    if (!np || !npInfo || !lyrics) return;

    /* 歌词下方的一排圆角小方块：下载 / 加歌单 / 音质 / 喜欢 / 队列 */
    const acts = document.createElement('div');
    acts.className = 'm-np-acts';
    acts.innerHTML = `
      <button class="m-act" data-npact="download" title="下载这首歌">
        <span class="m-act-box"><svg class="ic"><use href="#i-download"/></svg></span><em>下载</em>
      </button>
      <button class="m-act" data-npact="playlist" title="添加到歌单">
        <span class="m-act-box"><svg class="ic"><use href="#i-playlist-add"/></svg></span><em>歌单</em>
      </button>
      <button class="m-act" data-npact="quality" title="切换音质">
        <span class="m-act-box m-act-q"><svg class="ic"><use href="#i-equalizer"/></svg><span class="m-act-qv">SQ</span></span><em>音质</em>
      </button>
      <button class="m-act" data-npact="like" title="喜欢">
        <span class="m-act-box"><svg class="ic"><use href="#i-heart"/></svg></span><em>喜欢</em>
      </button>
      <button class="m-act" data-npact="queue" title="播放队列">
        <span class="m-act-box"><svg class="ic"><use href="#i-list"/></svg></span><em>队列</em>
      </button>`;
    npInfo.appendChild(acts);

    /* 贴底控制条：模式 / 上一首 / 播放 / 下一首 / 歌单 */
    const ctrl = document.createElement('div');
    ctrl.className = 'm-np-ctrl';
    ctrl.innerHTML = `
      <button class="m-ctrl-btn is-sm" data-npctl="mode" title="播放模式">
        <svg class="ic"><use href="#i-loop"/></svg>
      </button>
      <button class="m-ctrl-btn" data-npctl="prev" title="上一首">
        <svg class="ic"><use href="#i-prev"/></svg>
      </button>
      <button class="m-ctrl-btn m-ctrl-play" data-npctl="play" title="播放 / 暂停">
        <svg class="ic"><use href="#i-play"/></svg>
      </button>
      <button class="m-ctrl-btn" data-npctl="next" title="下一首">
        <svg class="ic"><use href="#i-next"/></svg>
      </button>
      <button class="m-ctrl-btn is-sm" data-npctl="queue" title="播放列表">
        <svg class="ic"><use href="#i-list"/></svg>
      </button>`;
    np.appendChild(ctrl);

    const playIc = ctrl.querySelector('.m-ctrl-play use');
    const modeIc = ctrl.querySelector('[data-npctl="mode"] use');
    const likeIc = acts.querySelector('[data-npact="like"] use');
    const qv = acts.querySelector('.m-act-qv');

    const paintPlay = (on) => playIc.setAttribute('href', on ? '#i-pause' : '#i-play');
    const paintMode = () => {
      modeIc.setAttribute('href', { list: '#i-loop', single: '#i-single', shuffle: '#i-shuffle' }[Player.state.mode] || '#i-loop');
    };
    const paintLike = () => {
      const s = Player.current();
      const on = !!(s && Player.isLiked(s));
      likeIc.setAttribute('href', on ? '#i-heart-fill' : '#i-heart');
      acts.querySelector('[data-npact="like"]').classList.toggle('is-on', on);
    };
    const paintQuality = () => {
      const q = Player.state.quality;
      qv.textContent = q?.label ? String(q.label).replace(/\s*(FLAC|无损)$/i, '').slice(0, 5) : 'SQ';
    };

    Player.on('playing', (e) => paintPlay(!!e.detail));
    Player.on('quality', paintQuality);
    Player.on('liked', paintLike);
    Player.on('queue', () => {
      paintPlay(!!Player.state.playing);
      paintLike();
      paintMode();
      paintQuality();
    });
    paintPlay(!!Player.state.playing);
    paintMode();
    paintLike();
    paintQuality();

    ctrl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-npctl]');
      if (!btn) return;
      const act = btn.dataset.npctl;
      if (act === 'mode') {
        Player.cycleMode();
        paintMode();
      } else if (act === 'prev') Player.prev();
      else if (act === 'play') Player.toggle();
      else if (act === 'next') Player.next();
      else if (act === 'queue') document.getElementById('queue-drawer').classList.add('open');
    });

    acts.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-npact]');
      if (!btn) return;
      const song = Player.current();
      const act = btn.dataset.npact;
      if (act === 'queue') return void document.getElementById('queue-drawer').classList.add('open');
      if (!song) return void U.toast('还没有选择歌曲');
      if (act === 'download') App.downloadSong(song);
      else if (act === 'playlist') App.quickAddToPlaylist(song, btn);
      else if (act === 'quality') App.pickQuality(btn);
      else if (act === 'like') {
        Player.toggleLike(song);
        setTimeout(paintLike, 120);
      }
    });
  }
})();

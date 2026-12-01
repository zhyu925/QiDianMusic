'use strict';

/**
 * 非手机形态（平板 / 桌面壳）的原生播放信息同步。
 *
 * 手机版由 mobile.js 的 bindLiveNotification 负责推锁屏 / 灵动岛卡片；
 * 平板版没有那套底部导航逻辑，但同样需要把播放状态交给原生层，
 * 否则 iPad 的锁屏、控制中心、耳机线控都是空的。
 *
 * 这里只做「补位」：检测到手机版已经绑定过 __qdMediaCmd 就整体跳过。
 */
(function () {
  const bridge = window.QidianNative;
  if (!bridge || typeof bridge.liveUpdate !== 'function') return;

  function boot() {
    // 手机版已接管，避免重复推送
    if (typeof window.__qdMediaCmd === 'function') return;

    const audio = document.getElementById('audio');
    let lastAt = 0;

    const push = (force) => {
      const s = window.Player && Player.current && Player.current();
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
          playing: !!(Player.state && Player.state.playing),
          liked: !!(s && Player.isLiked && Player.isLiked(s)),
          position: audio ? audio.currentTime : 0,
          duration: isFinite(d) ? d : 0,
        }));
      } catch (_) { /* 通知失败不影响播放 */ }
    };

    if (window.Player && Player.on) {
      ['playing', 'queue', 'quality', 'liked'].forEach((ev) => Player.on(ev, () => push(true)));
    }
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

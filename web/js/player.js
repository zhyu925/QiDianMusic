"use strict";
const Player = (() => {
  const audio = document.getElementById("audio");
  const bus = new EventTarget();
  const state = {
    queue: [],
    index: -1,
    playing: false,
    mode: "list",
    // list | single | shuffle
    volume: 0.7,
    muted: false,
    liked: /* @__PURE__ */ new Set(),
    lyric: [],
    lyricIndex: -1,
    lyricLoading: false,
    switching: false
  };
  window.PlayerState = state;
  const el = {
    title: document.getElementById("pb-title"),
    artist: document.getElementById("pb-artist"),
    cover: document.getElementById("pb-cover"),
    play: document.getElementById("btn-play"),
    like: document.getElementById("btn-like"),
    mode: document.getElementById("btn-mode"),
    fill: document.getElementById("pb-progress-fill"),
    dot: document.getElementById("pb-progress-dot"),
    bar: document.getElementById("pb-progress"),
    np: document.getElementById("nowplaying"),
    npTitle: document.getElementById("np-title"),
    npArtist: document.getElementById("np-artist"),
    npCover: document.getElementById("np-disc-cover"),
    npBg: document.getElementById("np-bg"),
    npLyrics: document.getElementById("np-lyrics"),
    count: document.getElementById("pb-count")
  };
  const current = () => state.queue[state.index] || null;
  const key = (s) => s ? `${s.source}:${s.id}` : "";

  /* 音乐磁场只提供音频，不带封面和歌词。用同一首歌在其它音源的结果里找
     封面 / 歌词；标题去掉括号里的版本说明后比较，歌手能对上才采用。 */
  const normText = (s) => String(s || "").toLowerCase()
    .replace(/（.*?）|\(.*?\)|\[.*?\]|【.*?】/g, "")
    .replace(/[^\w\u4e00-\u9fa5]/g, "");
  function sameSong(a, b) {
    const at = normText(a && a.name);
    const bt = normText(b && b.name);
    if (!at || !bt) return false;
    if (at !== bt && !at.includes(bt) && !bt.includes(at)) return false;
    const aa = normText(a && a.artist);
    const ba = normText(b && b.artist);
    if (!aa || !ba) return true;
    return aa === ba || aa.includes(ba) || ba.includes(aa);
  }
  function findCoverDonor(song, list) {
    return (list || []).find((s) => s && s !== song && s.source !== "hifini" && s.cover && sameSong(song, s)) ||
      (list || []).find((s) => s && s !== song && s.cover && sameSong(song, s)) || null;
  }
  async function searchFallback(song) {
    const q = `${song.name || ""} ${song.artist || ""}`.trim();
    if (!q) return null;
    const r = await API.search(q, ["qq", "kugou", "kuwo", "migu", "qianqian", "bilibili"], 10, "song");
    return r.songs || r.items || [];
  }
  async function hydrateCover(song, seq) {
    if (!song || song.cover) return;
    const local = findCoverDonor(song, state.queue);
    if (local) {
      song.cover = local.cover;
      if (seq === loadSeq) refreshMeta(song);
      return;
    }
    try {
      const donor = findCoverDonor(song, await searchFallback(song));
      if (donor && !song.cover) {
        song.cover = donor.cover;
        if (seq === loadSeq) refreshMeta(song);
      }
    } catch (e) { /* 网络失败就继续用占位封面 */ }
  }
  function setQuality(q) {
    API.setQualityPref(q);
    const cur = current();
    if (cur && !cur.localUrl) {
      const names = { max: "\u6700\u9AD8", hires: "Hi-Res", lossless: "\u65E0\u635F", high: "320K", standard: "128K" };
      U.toast(`\u97F3\u8D28\uFF1A${names[q] || q}\uFF08\u4EE5\u6E90\u5B9E\u9645\u53EF\u7528\u4E3A\u51C6\uFF09`);
      load();
    }
  }
  function emit(type, detail) {
    bus.dispatchEvent(new CustomEvent(type, { detail }));
  }
  function setQueue(songs, startIndex = 0) {
    const valid = (songs || []).filter((s) => s && s.id && s.source);
    state.queue = valid;
    state.index = Math.min(Math.max(0, startIndex), Math.max(0, valid.length - 1));
    el.count.textContent = String(valid.length);
    el.count.classList.toggle("is-empty", valid.length === 0);
    emit("queue", valid);
    renderQueue();
  }
  function playAt(index) {
    if (!state.queue.length) return;
    state.index = (index + state.queue.length) % state.queue.length;
    load();
  }
  function playSong(song, queue) {
    if (queue && queue.length) {
      const idx = queue.findIndex((s) => key(s) === key(song));
      setQueue(queue, idx >= 0 ? idx : 0);
    } else if (!state.queue.length) {
      setQueue([song], 0);
    } else {
      const idx = state.queue.findIndex((s) => key(s) === key(song));
      if (idx >= 0) state.index = idx;
      else {
        state.queue.splice(state.index + 1, 0, song);
        state.index += 1;
      }
    }
    load();
  }
  const unavailable = /* @__PURE__ */ new Set();
  const isUnavailable = (song) => song ? unavailable.has(key(song)) : false;
  function markUnavailable(song) {
    if (!song || unavailable.has(key(song))) return;
    unavailable.add(key(song));
    emit("availability", song);
  }
  function clearUnavailable(song) {
    if (!song || !unavailable.delete(key(song))) return;
    emit("availability", song);
  }
  let wantPlay = false;
  let loadSeq = 0;
  async function load() {
    const song = current();
    if (!song) return;
    const seq = ++loadSeq;
    wantPlay = true;
    setPlaying(true);
    refreshMeta(song);
    hydrateCover(song, seq);
    loadLyric(song);
    if (song.localUrl) {
      state.quality = { level: song.quality || "", label: song.qualityLabel || "\u672C\u5730" };
      emit("quality", state.quality);
      audio.src = song.localUrl;
      try {
        await audio.play();
        if (seq !== loadSeq) return;
        state.playing = true;
        setPlaying(true);
      } catch (e) {
        if (e && (e.name === "AbortError" || /interrupted by a new load request/i.test(e.message || ""))) return;
        if (seq !== loadSeq) return;
        failAndSkip(e);
      }
      return;
    }
    API.recent(song).catch(() => {
    });
    let info;
    try {
      info = await API.playurl(song);
    } catch (e) {
      if (seq !== loadSeq) return;
      markUnavailable(song);
      failAndSkip(new Error(`\u300A${song.name}\u300B\u6682\u65F6\u6CA1\u6709\u514D\u8D39\u97F3\u6E90`));
      return;
    }
    if (seq !== loadSeq) return;
    clearUnavailable(song);
    autoSkips = 0;
    if (info.switched) {
      const name = sourceName(info.source);
      U.toast(`\u5DF2\u81EA\u52A8\u6362\u6E90\uFF1A${name}`);
    }
    state.quality = info.quality || null;
    emit("quality", state.quality);
    audio.src = API.streamUrl(song);
    try {
      await audio.play();
      if (seq !== loadSeq) return;
      if (!wantPlay) {
        audio.pause();
        setPlaying(false);
        return;
      }
      state.playing = true;
      setPlaying(true);
    } catch (e) {
      if (e && (e.name === "AbortError" || /interrupted by a new load request/i.test(e.message || ""))) return;
      if (seq !== loadSeq) return;
      failAndSkip(e);
    }
  }
  const SRC_NAME = {
    netease: "\u7F51\u6613\u4E91",
    qq: "QQ \u97F3\u4E50",
    kugou: "\u9177\u72D7",
    kuwo: "\u9177\u6211",
    migu: "\u54AA\u5495\u97F3\u4E50",
    qianqian: "\u5343\u5343\u97F3\u4E50",
    bilibili: "\u54D4\u54E9\u54D4\u54E9",
    hifini: "\u97F3\u4E50\u78C1\u573A"
  };
  function sourceName(id) {
    return SRC_NAME[id] || id || "\u5176\u5B83\u97F3\u6E90";
  }
  let autoSkips = 0;
  function resetSkips() {
    autoSkips = 0;
  }
  function failAndSkip(err) {
    wantPlay = false;
    setPlaying(false);
    const why = (err == null ? void 0 : err.message) || "\u8FD9\u9996\u6B4C\u6682\u65F6\u653E\u4E0D\u4E86";
    if (autoSkips >= 1) {
      autoSkips = 0;
      U.toast(`${why}\uFF0C\u5148\u505C\u4E00\u4E0B\uFF0C\u6362\u4E00\u9996\u8BD5\u8BD5`);
      return;
    }
    autoSkips += 1;
    U.toast(`${why}\uFF0C\u5DF2\u81EA\u52A8\u8DF3\u8FC7`);
    setTimeout(() => next(true), 700);
  }
  function refreshMeta(song) {
    el.title.textContent = song.name || "\u672A\u77E5\u6B4C\u66F2";
    el.artist.textContent = song.artist || "\u672A\u77E5\u6B4C\u624B";
    const src = U.cover(song.cover, song.source);
    el.cover.innerHTML = src ? `<img src="${src}" alt="" onerror="this.remove()"/>` : U.icon("#i-vinyl");
    el.npTitle.textContent = song.name || "";
    el.npArtist.textContent = song.artist || "";
    el.npCover.style.backgroundImage = src ? `url("${src}")` : "none";
    el.npBg.style.backgroundImage = src ? `url("${src}")` : "none";
    document.title = `${song.name} - ${song.artist} \xB7 \u5947\u70B9\u97F3\u4E50`;
    updateLike();
    updateMediaSession(song);
  }
  function setPlaying(on) {
    state.playing = on;
    el.play.innerHTML = U.icon(on ? "#i-pause" : "#i-play");
    el.np.classList.toggle("playing", on);
    emit("playing", on);
  }
  async function toggle() {
    const song = current();
    if (!song) {
      if (state.queue.length) return load();
      U.toast("\u8FD8\u6CA1\u6709\u9009\u62E9\u6B4C\u66F2");
      return;
    }
    if (wantPlay) {
      wantPlay = false;
      audio.pause();
      setPlaying(false);
      return;
    }
    wantPlay = true;
    if (!audio.src) return load();
    try {
      await audio.play();
      if (!wantPlay) {
        audio.pause();
        setPlaying(false);
        return;
      }
      setPlaying(true);
    } catch (e) {
      wantPlay = false;
      failAndSkip(e);
    }
  }
  function next(auto = false) {
    if (!state.queue.length) return;
    if (state.mode === "shuffle" && state.queue.length > 1) {
      let i = state.index;
      while (i === state.index) i = Math.floor(Math.random() * state.queue.length);
      return playAt(i);
    }
    if (auto && state.mode === "single") return playAt(state.index);
    playAt(state.index + 1);
  }
  function prev() {
    if (!state.queue.length) return;
    if (audio.currentTime > 4) {
      audio.currentTime = 0;
      return;
    }
    playAt(state.index - 1);
  }
  function seek(ratio) {
    if (!audio.duration || !isFinite(audio.duration)) return;
    audio.currentTime = Math.max(0, Math.min(1, ratio)) * audio.duration;
  }
  function seekBy(sec) {
    if (!audio.duration || !isFinite(audio.duration)) return;
    const to = Math.max(0, Math.min(audio.duration - 0.2, (audio.currentTime || 0) + sec));
    audio.currentTime = to;
    return to;
  }
  function setVolume(v, persist) {
    state.volume = Math.max(0, Math.min(1, v));
    audio.volume = state.muted ? 0 : state.volume;
    const range = document.getElementById("volume-range");
    if (range) {
      range.value = String(Math.round(state.volume * 100));
      range.style.setProperty("--vol", `${(state.volume * 100).toFixed(1)}%`);
      range.setAttribute("aria-valuetext", `${Math.round(state.volume * 100)}%`);
    }
    document.getElementById("btn-volume").querySelector("use").setAttribute("href", state.muted || state.volume === 0 ? "#i-volume-mute" : "#i-volume");
    if (persist) scheduleSaveVolume();
  }
  let saveVolumeTimer = null;
  function scheduleSaveVolume() {
    clearTimeout(saveVolumeTimer);
    saveVolumeTimer = setTimeout(() => {
      API.settings({ volume: state.volume }).catch(() => {
      });
    }, 400);
  }
  function toggleMute() {
    state.muted = !state.muted;
    setVolume(state.volume);
  }
  function cycleMode() {
    const order = ["list", "single", "shuffle"];
    state.mode = order[(order.indexOf(state.mode) + 1) % order.length];
    const icon = { list: "#i-loop", single: "#i-single", shuffle: "#i-shuffle" }[state.mode];
    el.mode.querySelector("use").setAttribute("href", icon);
    U.toast({ list: "\u5217\u8868\u5FAA\u73AF", single: "\u5355\u66F2\u5FAA\u73AF", shuffle: "\u968F\u673A\u64AD\u653E" }[state.mode]);
    API.settings({ playMode: state.mode }).catch(() => {
    });
  }
  function isLiked(song) {
    return song ? state.liked.has(key(song)) : false;
  }
  function updateLike() {
    const song = current();
    el.like.classList.toggle("active", isLiked(song));
    el.like.querySelector("use").setAttribute("href", isLiked(song) ? "#i-heart-fill" : "#i-heart");
  }
  async function toggleLike(song) {
    const target = song || current();
    if (!target) return;
    try {
      const r = await API.like(target);
      if (r.liked) {
        state.liked.add(key(target));
        U.toast("\u5DF2\u52A0\u5165\u6211\u559C\u6B22\u7684\u97F3\u4E50");
      } else {
        state.liked.delete(key(target));
        U.toast("\u5DF2\u53D6\u6D88\u559C\u6B22");
      }
      if (!song) updateLike();
      emit("liked", target);
    } catch (e) {
      U.toast(e.message);
    }
  }
  const lyricFallbackCache = new Map();
  function lyricDonor(song, list) {
    return (list || []).find((s) => s && s !== song && s.source !== "hifini" && sameSong(song, s)) ||
      (list || []).find((s) => s && s !== song && s.source !== "hifini" && sameSong(song, s)) || null;
  }
  async function lyricSongFor(song) {
    if (!song || song.source !== "hifini") return song;
    const k = key(song);
    if (lyricFallbackCache.has(k)) return lyricFallbackCache.get(k);
    const p = (async () => {
      const local = lyricDonor(song, state.queue);
      if (local) return local;
      try {
        return lyricDonor(song, await searchFallback(song)) || song;
      } catch (e) {
        return song;
      }
    })();
    lyricFallbackCache.set(k, p);
    return p;
  }
  async function loadLyric(song, retry = 1) {
    if (!song) return;
    state.lyric = [];
    state.lyricIndex = -1;
    el.npLyrics.innerHTML = '<div class="lyric-empty">\u6B4C\u8BCD\u52A0\u8F7D\u4E2D\u2026</div>';
    try {
      const target = await lyricSongFor(song);
      const r = await API.lyric(target || song);
      if (key(current()) !== key(song)) return;
      state.lyric = r.lines || [];
      renderLyric();
    } catch (e) {
      if (key(current()) !== key(song)) return;
      if (retry > 0) {
        setTimeout(() => {
          if (key(current()) === key(song) && !state.lyric.length) loadLyric(song, retry - 1);
        }, 900);
        return;
      }
      el.npLyrics.innerHTML = '<div class="lyric-empty">\u6682\u65E0\u6B4C\u8BCD</div>';
    }
  }
  function renderLyric() {
    if (!state.lyric.length) {
      el.npLyrics.innerHTML = '<div class="lyric-empty">\u6682\u65E0\u6B4C\u8BCD</div>';
      return;
    }
    el.npLyrics.innerHTML = '<div class="lyric-scroll" id="lyric-scroll">' + state.lyric.map(
      (l, i) => `<div class="lyric-line" data-i="${i}" data-t="${l.time}">${U.esc(l.text || " ")}${l.trans ? `<span class="tr">${U.esc(l.trans)}</span>` : ""}</div>`
    ).join("") + "</div>";
    lyricScrollY = 0;
    lyricTargetY = 0;
    lyricManual = false;
    requestAnimationFrame(() => {
      measureLyric();
      renderLyricPos();
    });
  }
  let lyricScrollY = 0;
  let lyricTargetY = 0;
  let lyricMaxY = 0;
  let lyricBoxH = 0;
  let lyricRaf = 0;
  let lyricManual = false;
  let lyricIdleTimer = null;
  const lyricEl = () => document.getElementById("lyric-scroll");
  function measureLyric() {
    const scroll = lyricEl();
    lyricBoxH = el.npLyrics.clientHeight;
    lyricMaxY = scroll ? Math.max(0, scroll.offsetHeight - lyricBoxH + 60) : 0;
  }
  function relayoutLyric() {
    measureLyric();
    if (state.lyric.length && !lyricManual) {
      state.lyricIndex = -1;
      syncLyric(audio.currentTime);
    }
  }
  function renderLyricPos() {
    const scroll = lyricEl();
    if (scroll) scroll.style.transform = `translate3d(0, ${-lyricScrollY}px, 0)`;
  }
  function lyricStep() {
    const diff = lyricTargetY - lyricScrollY;
    if (Math.abs(diff) < 0.35) {
      lyricScrollY = lyricTargetY;
      renderLyricPos();
      lyricRaf = 0;
      return;
    }
    lyricScrollY += diff * 0.32;
    renderLyricPos();
    lyricRaf = requestAnimationFrame(lyricStep);
  }
  function scrollLyricTo(y, immediate) {
    lyricTargetY = Math.max(0, Math.min(y, lyricMaxY));
    if (immediate) {
      if (lyricRaf) {
        cancelAnimationFrame(lyricRaf);
        lyricRaf = 0;
      }
      lyricScrollY = lyricTargetY;
      renderLyricPos();
      return;
    }
    if (!lyricRaf) lyricRaf = requestAnimationFrame(lyricStep);
  }
  function resumeLyricFollow() {
    lyricManual = false;
    clearTimeout(lyricIdleTimer);
    lyricIdleTimer = null;
    state.lyricIndex = -1;
    syncLyric(audio.currentTime);
  }
  function suspendLyricFollow() {
    lyricManual = true;
    clearTimeout(lyricIdleTimer);
    lyricIdleTimer = setTimeout(() => {
      if (state.playing) resumeLyricFollow();
    }, 4e3);
  }
  function syncLyric(t) {
    if (!state.lyric.length) return;
    let idx = -1;
    for (let i = 0; i < state.lyric.length; i++) {
      if (state.lyric[i].time <= t + 0.15) idx = i;
      else break;
    }
    if (idx === state.lyricIndex) return;
    state.lyricIndex = idx;
    const scroll = lyricEl();
    if (!scroll) return;
    const lines = scroll.children;
    const prev2 = scroll.dataset.activeIdx;
    const prevIdx = prev2 === void 0 ? -1 : Number(prev2);
    if (prevIdx >= 0 && lines[prevIdx]) lines[prevIdx].classList.remove("active");
    const from = Math.min(prevIdx, idx);
    const to = Math.max(prevIdx, idx);
    if (prevIdx < 0 || Math.abs(idx - prevIdx) > 40) {
      for (let i = 0; i < lines.length; i++) {
        lines[i].classList.toggle("active", i === idx);
        lines[i].classList.toggle("past", i < idx);
      }
    } else {
      for (let i = from; i <= to; i++) {
        if (!lines[i]) continue;
        lines[i].classList.toggle("active", i === idx);
        lines[i].classList.toggle("past", i < idx);
      }
    }
    scroll.dataset.activeIdx = String(idx);
    if (lyricManual) return;
    if (idx < 0) {
      scrollLyricTo(0);
      return;
    }
    const line = lines[idx];
    if (!line) return;
    if (!lyricBoxH) measureLyric();
    scrollLyricTo(line.offsetTop - lyricBoxH * 0.42 + line.offsetHeight / 2);
  }
  function openNowPlaying(open) {
    el.np.classList.toggle("open", open);
    document.body.classList.toggle("np-open", open);
    if (open && !state.lyric.length) loadLyric(current());
    if (open) requestAnimationFrame(() => {
      relayoutLyric();
    });
  }
  function isNowPlayingOpen() {
    return el.np.classList.contains("open");
  }
  function renderQueue() {
    const box = document.getElementById("queue-list");
    if (!box) return;
    document.getElementById("queue-sub").textContent = `\u5171 ${state.queue.length} \u9996`;
    box.innerHTML = state.queue.length ? state.queue.map(
      (s, i) => `
        <div class="queue-item ${i === state.index ? "active" : ""}" data-i="${i}">
          <span class="queue-idx">${i === state.index && state.playing ? "\u266A" : i + 1}</span>
          <div style="min-width:0">
            <div class="queue-name">${U.esc(s.name)}</div>
            <div class="queue-artist">${U.esc(s.artist)}</div>
          </div>
        </div>`
    ).join("") : '<div class="empty">\u961F\u5217\u662F\u7A7A\u7684</div>';
  }
  function updateMediaSession(song) {
    if (!("mediaSession" in navigator)) return;
    try {
      const art = U.cover(song.cover, song.source);
      navigator.mediaSession.metadata = new MediaMetadata({
        title: song.name || "",
        artist: song.artist || "",
        album: song.album || "",
        artwork: art ? [{ src: art, sizes: "300x300", type: "image/jpeg" }] : []
      });
      navigator.mediaSession.setActionHandler("play", () => toggle());
      navigator.mediaSession.setActionHandler("pause", () => toggle());
      navigator.mediaSession.setActionHandler("nexttrack", () => next());
      navigator.mediaSession.setActionHandler("previoustrack", () => prev());
    } catch (e) {
    }
  }
  audio.addEventListener("timeupdate", () => {
    var _a;
    const d = audio.duration || ((_a = current()) == null ? void 0 : _a.duration) || 0;
    const ratio = d ? audio.currentTime / d : 0;
    el.fill.style.width = `${ratio * 100}%`;
    el.dot.style.left = `${ratio * 100}%`;
    syncLyric(audio.currentTime);
  });
  audio.addEventListener("ended", () => next(true));
  audio.addEventListener("error", () => {
    if (!audio.src) return;
    markUnavailable(current());
    failAndSkip(new Error("\u97F3\u6E90\u52A0\u8F7D\u5931\u8D25"));
  });
  audio.addEventListener("play", () => setPlaying(true));
  audio.addEventListener("pause", () => {
    if (!audio.ended) setPlaying(false);
  });
  el.bar.addEventListener("click", (e) => {
    const r = el.bar.getBoundingClientRect();
    seek((e.clientX - r.left) / r.width);
  });
  {
    let progDragging = false;
    const bar = el.bar;
    const moveTo = (e) => {
      const r = bar.getBoundingClientRect();
      seek((e.clientX - r.left) / r.width);
    };
    bar.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      progDragging = true;
      try {
        bar.setPointerCapture(e.pointerId);
      } catch (_) {
      }
      moveTo(e);
      e.preventDefault();
    });
    bar.addEventListener("pointermove", (e) => {
      if (!progDragging) return;
      moveTo(e);
    });
    const endProg = (e) => {
      if (!progDragging) return;
      progDragging = false;
      if (bar.hasPointerCapture(e.pointerId)) bar.releasePointerCapture(e.pointerId);
    };
    bar.addEventListener("pointerup", endProg);
    bar.addEventListener("pointercancel", endProg);
  }
  const volRange = document.getElementById("volume-range");
  const volWrap = volRange.closest(".volume");
  let volDragging = false;
  const endVolDrag = () => {
    if (!volDragging) return;
    volDragging = false;
    volWrap.classList.remove("dragging");
    scheduleSaveVolume();
  };
  volRange.addEventListener("pointerdown", () => {
    volDragging = true;
    volWrap.classList.add("dragging");
  });
  window.addEventListener("pointerup", endVolDrag);
  window.addEventListener("pointercancel", endVolDrag);
  volRange.addEventListener("input", (e) => {
    state.muted = false;
    setVolume(Number(e.target.value) / 100);
  });
  volRange.addEventListener("change", endVolDrag);
  document.getElementById("btn-volume").addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      state.muted = false;
      setVolume(state.volume + (e.deltaY < 0 ? 0.05 : -0.05), true);
    },
    { passive: false }
  );
  window.addEventListener("resize", () => {
    relayoutLyric();
    scrollLyricTo(lyricTargetY, true);
  });
  new MutationObserver(() => {
    if (!el.np.classList.contains("open")) return;
    relayoutLyric();
  }).observe(el.np, { attributes: true, attributeFilter: ["data-theme"] });
  if (typeof ResizeObserver !== "undefined") {
    let lastBoxH = 0;
    new ResizeObserver(() => {
      const h = el.npLyrics.clientHeight;
      if (!h || h === lastBoxH) return;
      lastBoxH = h;
      relayoutLyric();
    }).observe(el.npLyrics);
  }
  el.npLyrics.addEventListener(
    "wheel",
    (e) => {
      if (!state.lyric.length) return;
      e.preventDefault();
      suspendLyricFollow();
      const step = e.deltaMode === 1 ? e.deltaY * 36 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      if (!lyricMaxY) measureLyric();
      scrollLyricTo(lyricTargetY + step);
    },
    { passive: false }
  );
  let lyricDrag = null;
  let suppressLyricClick = false;
  el.npLyrics.addEventListener("pointerdown", (e) => {
    if (!state.lyric.length) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    delete el.npLyrics.dataset.lyricDragged;
    lyricDrag = { startY: e.clientY, baseY: lyricScrollY, moved: false, id: e.pointerId };
    suppressLyricClick = false;
  });
  el.npLyrics.addEventListener("pointermove", (e) => {
    if (!lyricDrag) return;
    const dy = e.clientY - lyricDrag.startY;
    if (!lyricDrag.moved) {
      if (Math.abs(dy) < 6) return;
      lyricDrag.moved = true;
      suspendLyricFollow();
      el.npLyrics.classList.add("dragging");
      el.npLyrics.dataset.lyricDragged = "1";
      try {
        el.npLyrics.setPointerCapture(lyricDrag.id);
      } catch (e2) {
      }
    }
    e.preventDefault();
    scrollLyricTo(lyricDrag.baseY - dy, true);
  });
  const endLyricDrag = () => {
    if (!lyricDrag) return;
    if (lyricDrag.moved) {
      suppressLyricClick = true;
      el.npLyrics.classList.remove("dragging");
      try {
        el.npLyrics.releasePointerCapture(lyricDrag.id);
      } catch (e) {
      }
      suspendLyricFollow();
    }
    lyricDrag = null;
  };
  el.npLyrics.addEventListener("pointerup", endLyricDrag);
  el.npLyrics.addEventListener("pointercancel", endLyricDrag);
  el.npLyrics.addEventListener("pointerleave", endLyricDrag);
  el.npLyrics.addEventListener("click", (e) => {
    if (suppressLyricClick) {
      suppressLyricClick = false;
      delete el.npLyrics.dataset.lyricDragged;
      return;
    }
    delete el.npLyrics.dataset.lyricDragged;
    const line = e.target.closest(".lyric-line");
    if (!line || !state.lyric.length) return;
    const item = state.lyric[Number(line.dataset.i)];
    if (!item || !isFinite(item.time)) return;
    audio.currentTime = Math.max(0, item.time - 0.1);
    lyricManual = false;
    clearTimeout(lyricIdleTimer);
    lyricIdleTimer = null;
    state.lyricIndex = -1;
    syncLyric(audio.currentTime);
    U.toast(`\u5DF2\u8DF3\u8F6C ${U.duration(item.time)}`);
  });
  return {
    state,
    bus,
    on: (t, fn) => bus.addEventListener(t, fn),
    current,
    setQueue,
    playSong,
    playAt,
    toggle,
    next,
    prev,
    seek,
    seekBy,
    setVolume,
    toggleMute,
    cycleMode,
    toggleLike,
    setQuality,
    isLiked,
    isUnavailable,
    markUnavailable,
    clearUnavailable,
    resetSkips,
    updateLike,
    openNowPlaying,
    isNowPlayingOpen,
    renderQueue,
    relayoutLyric,
    setPlaying
  };
})();

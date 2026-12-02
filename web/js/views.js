"use strict";
var __defProp = Object.defineProperty;
var __defProps = Object.defineProperties;
var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
var __getOwnPropSymbols = Object.getOwnPropertySymbols;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __propIsEnum = Object.prototype.propertyIsEnumerable;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __spreadValues = (a, b) => {
  for (var prop in b || (b = {}))
    if (__hasOwnProp.call(b, prop))
      __defNormalProp(a, prop, b[prop]);
  if (__getOwnPropSymbols)
    for (var prop of __getOwnPropSymbols(b)) {
      if (__propIsEnum.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    }
  return a;
};
var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));
const Views = (() => {
  const content = document.getElementById("content");
  const SOURCE_NAME = { netease: "\u7F51\u6613", qq: "QQ", kugou: "\u9177\u72D7", kuwo: "\u9177\u6211", migu: "\u54AA\u5495", qianqian: "\u5343\u5343", bilibili: "B\u7AD9", hifini: "\u97F3\u4E50\u78C1\u573A" };
  const contentBindings = [];
  function onContent(type, handler) {
    content.addEventListener(type, handler);
    contentBindings.push([type, handler]);
  }
  function clearContentBindings() {
    while (contentBindings.length) {
      const [type, handler] = contentBindings.pop();
      content.removeEventListener(type, handler);
    }
  }
  function cache(key, fn) {
    const box = cache.map = cache.map || /* @__PURE__ */ new Map();
    if (!box.has(key)) box.set(key, fn());
    return box.get(key);
  }
  function brBps(v) {
    const n = Number(v) || 0;
    return n > 0 && n < 1e4 ? n * 1e3 : n;
  }
  function dlQualityLabel(rec) {
    const br = Number(rec.br) || 0;
    const type = String(rec.type || "").toLowerCase();
    if (rec.label) return rec.label;
    if (!br && !type) return "";
    const lossless = type === "flac" || type === "wav" || type === "ape" || br >= 6e5;
    if (lossless) return br >= 18e5 ? "Hi-Res" : "\u65E0\u635F";
    if (br >= 25e4) return "320K";
    return br ? `${Math.round(br / 1e3)}K` : "128K";
  }
  function dlQualityTag(rec) {
    const label = dlQualityLabel(rec);
    if (!label) return "";
    const lossy = /无损|Hi-?Res|FLAC/i.test(label);
    return `<span class="tag-q ${lossy ? "is-lossless" : ""}" title="\u5B9E\u9645\u97F3\u8D28 ${label}">${label}</span>`;
  }
  function dlRow(rec, i, n) {
    const s = rec.song || {};
    return `<div class="song-row dl-row" data-dl-i="${i}">
      <div class="song-idx">${String(n + 1).padStart(2, "0")}</div>
      <div class="song-main">
        <div class="song-name">
          <span class="nm">${U.esc(s.name || "")}</span>
          ${dlQualityTag(rec)}
        </div>
        <div class="song-artist">${U.esc(s.artist || "\u672A\u77E5\u6B4C\u624B")}${s.album ? " \xB7 " + U.esc(s.album) : ""}</div>
      </div>
      <div class="song-tags"><span class="song-artist">${rec.size ? formatSize(rec.size) : ""}</span></div>
      <div class="song-actions">
        <button class="row-btn" data-dl-move="${rec.id}" title="\u79FB\u52A8\u5230\u6587\u4EF6\u5939">${U.icon("#i-folder", "ic-sm")}</button>
        <button class="row-btn" data-dl-del="${rec.id}" title="\u5220\u9664">${U.icon("#i-trash", "ic-sm")}</button>
      </div>
    </div>`;
  }
  const SOURCE_CAP = {
    netease: 32e4,
    qq: 32e4,
    kugou: 32e4,
    kuwo: 1e6,
    migu: 128e3,
    qianqian: 32e4,
    bilibili: 192e3
  };
  function qualityTag(song) {
    const raw = brBps(song.bitrate);
    if (!raw) return "";
    const cap = SOURCE_CAP[song.source] || 32e4;
    const bps = Math.min(raw, cap);
    const lossless = bps >= 6e5;
    const label = lossless ? "\u65E0\u635F" : bps >= 25e4 ? "320K" : bps >= 15e4 ? "192K" : "128K";
    return `<span class="tag-q ${lossless ? "is-lossless" : ""}" data-act="quality" title="\u97F3\u8D28 ${label}\uFF0C\u70B9\u51FB\u5207\u6362">${label}</span>`;
  }
  function songRow(song, index, opts = {}) {
    const st = window.PlayerState;
    const cur = st.queue[st.index];
    const active = cur && cur.source === song.source && cur.id === song.id;
    const dead = Player.isUnavailable(song);
    const liked2 = Player.isLiked(song);
    return `
      <div class="song-row ${active ? "playing" : ""} ${active && !st.playing ? "paused" : ""} ${song.isVip ? "vip" : ""} ${dead ? "no-src" : ""}" data-song-i="${index}">
        <div class="song-cover">${U.cover(song.cover, song.source) ? `<img src="${U.cover(song.cover, song.source)}" loading="lazy" alt="" onerror="this.style.display='none'"/>` : U.icon("#i-vinyl", "ic-sm")}</div>
        <div class="song-idx">${active ? '<div class="eq"><i></i><i></i><i></i></div>' : String(index + 1).padStart(2, "0")}</div>
        <div class="song-main">
          <div class="song-name">
            <span class="nm">${U.esc(song.name)}</span>
            ${song.isOriginal ? '<span class="tag-origin">原唱</span>' : ""}
            ${qualityTag(song)}
            <span class="src-tag src-${song.source}">${SOURCE_NAME[song.source] || song.source}</span>
            ${song.isVip ? '<span class="tag-vip">VIP</span>' : ""}
            <span class="tag-none">\u65E0\u97F3\u6E90</span>
          </div>
          <div class="song-artist">${U.esc(song.artist || "\u672A\u77E5\u6B4C\u624B")}${song.album ? " \xB7 " + U.esc(song.album) : ""}</div>
        </div>
        <div class="song-tags">${song.duration ? `<span class="song-artist">${U.duration(song.duration)}</span>` : ""}</div>
        <div class="song-actions">
          <button class="row-btn ${liked2 ? "on" : ""}" data-act="like" title="${liked2 ? "\u53D6\u6D88\u559C\u6B22" : "\u559C\u6B22"}">${U.icon(liked2 ? "#i-heart-fill" : "#i-heart", "ic-sm")}</button>
          <button class="row-btn" data-act="playlist" title="\u6DFB\u52A0\u5230\u6B4C\u5355">${U.icon("#i-playlist-add", "ic-sm")}</button>
          ${song.source === "hifini" ? `<button class="row-btn row-btn-pan" data-act="netdisk" title="\u767E\u5EA6\u7F51\u76D8\u9AD8\u97F3\u8D28">${U.icon("#i-download", "ic-sm")}</button>` : ""}
          <button class="row-btn" data-act="download" title="\u4E0B\u8F7D">${U.icon("#i-download", "ic-sm")}</button>
          ${opts.removable ? `<button class="row-btn row-btn-del" data-act="remove" title="\u4ECE\u6B4C\u5355\u79FB\u9664">${U.icon("#i-close", "ic-sm")}</button>` : ""}
        </div>
      </div>`;
  }
  /** 复制文本：WebView / 桌面 / 手机都尽量落到系统剪贴板 */
  function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {
      /* 掉到下面的兜底 */
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (_) {
      return false;
    }
  }

  /**
   * 音乐磁场的高音质下载：后端自动回帖解锁 → 解析百度网盘 → 转存 → 下载原盘。
   * 前端只负责发起任务 + 轮询进度，落盘和下载库由后端统一处理。
   */
  function openNetdisk(song, anchor) {
    U.toast("\u6B63\u5728\u89E3\u6790\u5E16\u5B50\u4E0E\u7F51\u76D8\u2026");
    API.netdiskDownload({ id: song.id, source: song.source, name: song.name, artist: song.artist, extra: song.extra })
      .then((task) => {
        if (!task || !task.id) throw new Error("\u4EFB\u52A1\u521B\u5EFA\u5931\u8D25");
        pollNetdisk(task.id, song);
      })
      .catch((e) => U.toast((e && e.message) || "\u7F51\u76D8\u4E0B\u8F7D\u542F\u52A8\u5931\u8D25"));
  }

  function pollNetdisk(taskId, song) {
    let lastStage = "";
    let ticks = 0;
    const timer = setInterval(async () => {
      ticks++;
      if (ticks > 400) {
        clearInterval(timer);
        return;
      }
      let t = null;
      try {
        const r = await API.get("/api/download/status", { id: taskId });
        t = r && r.task;
      } catch (_) {
        return;
      }
      if (!t) return;
      if (t.stage && t.stage !== lastStage) {
        lastStage = t.stage;
        U.toast(`${U.esc(song.name || "")} \xB7 ${t.stage}`);
      }
      if (t.status === "done") {
        clearInterval(timer);
        U.toast(`\u5DF2\u4E0B\u8F7D\uFF1A${song.name || ""}${t.label ? " \xB7 " + t.label : ""}`);
        if (window.App && App.refreshDownloads) App.refreshDownloads();
      } else if (t.status === "error" || t.status === "cancelled") {
        clearInterval(timer);
        U.toast(t.error || (t.status === "cancelled" ? "\u5DF2\u53D6\u6D88" : "\u4E0B\u8F7D\u5931\u8D25"));
      }
    }, 1500);
  }

  function bindSongList(container, songs, opts = {}) {
    const handler = (e) => {
      const row = e.target.closest("[data-song-i]");
      if (!row) return;
      const i = Number(row.dataset.songI);
      const song = songs[i];
      if (!song) return;
      const actBtn = e.target.closest("[data-act]");
      if (actBtn) {
        e.stopPropagation();
        const act = actBtn.dataset.act;
        if (act === "like") {
          Player.toggleLike(song);
          const use = actBtn.querySelector("use");
          setTimeout(() => {
            const on = Player.isLiked(song);
            use.setAttribute("href", on ? "#i-heart-fill" : "#i-heart");
            actBtn.classList.toggle("on", on);
            actBtn.title = on ? "\u53D6\u6D88\u559C\u6B22" : "\u559C\u6B22";
          }, 120);
        } else if (act === "quality") {
          App.pickQuality(actBtn);
        } else if (act === "playlist") {
          App.quickAddToPlaylist(song, actBtn);
        } else if (act === "download") {
          App.downloadSong(song);
        } else if (act === "remove") {
          opts.onRemove && opts.onRemove(song, i, row);
        } else if (act === "netdisk") {
          openNetdisk(song, actBtn);
        }
        return;
      }
      playFromList(songs, i);
    };
    container.querySelectorAll("[data-song-i]").forEach((row) => {
      const s = songs[Number(row.dataset.songI)];
      if (!s) return;
      row.querySelectorAll('[data-act="download"],[data-act="playlist"]').forEach((b) => {
        b.__song = s;
      });
    });
    if (container === content) onContent("click", handler);
    else container.addEventListener("click", handler);
  }
  function playFromList(songs, i) {
    Player.resetSkips();
    Player.setQueue(songs, i);
    Player.playAt(i);
  }
  function refreshPlayingRows() {
    const st = window.PlayerState;
    const cur = st.queue[st.index];
    U.$$(".song-row").forEach((row) => {
      const idx = Number(row.dataset.songI);
      const list = row.closest("[data-list-id]");
      const songs = list ? LIST_CACHE.get(list.dataset.listId) : null;
      const song = songs ? songs[idx] : null;
      const active = cur && song && cur.source === song.source && cur.id === song.id;
      row.classList.toggle("playing", !!active);
      row.classList.toggle("paused", !!active && !st.playing);
      row.classList.toggle("no-src", !!song && Player.isUnavailable(song));
      const idxBox = row.querySelector(".song-idx");
      if (active) idxBox.innerHTML = '<div class="eq"><i></i><i></i><i></i></div>';
      else idxBox.textContent = String(idx + 1).padStart(2, "0");
    });
  }
  const LIST_CACHE = /* @__PURE__ */ new Map();
  function coverCard(item, kind = "playlist") {
    const img = U.cover(item.cover, item.source);
    const [main, rest] = String(item.name || "").split(/\s\|\s/);
    return `
      <div class="cover-card" data-open="${kind}" data-id="${item.id}" data-source="${item.source || ""}">
        <div class="cover">
          ${img ? `<img src="${img}" loading="lazy" alt="" onerror="this.style.display='none'"/>` : ""}
          ${item.playCount ? `<div class="cover-badge">${U.icon("#i-play")}${U.count(item.playCount)}</div>` : ""}
          <div class="cover-play"><span>${U.icon("#i-play")}</span></div>
        </div>
        <div class="card-name">${U.esc(main)}${rest ? `<span class="dim"> | ${U.esc(rest)}</span>` : ""}</div>
        ${item.creator ? `<div class="card-sub">${U.esc(item.creator)}</div>` : ""}
      </div>`;
  }
  function bindOpenCards(container) {
    if (container.dataset.openBound === "1") return;
    container.dataset.openBound = "1";
    container.addEventListener("click", (e) => {
      const card = e.target.closest("[data-open]");
      if (!card) return;
      const { open, id, source } = card.dataset;
      if (open === "playlist") App.go(`/playlist/${source}/${id}`);
      else if (open === "chart") App.go(`/chart/${source}/${id}`);
      else if (open === "album") App.go(`/album/${source}/${id}`);
    });
  }
  function skeletonCards(n = 5) {
    return `<div class="card-grid">${Array.from({ length: n }).map(() => '<div><div class="sk" style="aspect-ratio:1;border-radius:14px"></div><div class="sk" style="height:12px;margin-top:10px;width:80%"></div></div>').join("")}</div>`;
  }
  async function discover() {
    content.innerHTML = `
      <div class="discover-top">
        <div class="discover-quote">
          <div class="sk" style="height:16px;width:120px"></div>
          <div class="sk" style="height:34px;margin-top:18px;width:92%"></div>
          <div class="sk" style="height:34px;margin-top:10px;width:64%"></div>
        </div>
        <div class="sk" style="width:322px;height:202px;border-radius:16px"></div>
      </div>
      <div class="sec-head"><div class="sec-title">\u70ED\u95E8\u6B4C\u5355</div></div>
      <div class="chips">${Array.from({ length: 6 }).map(() => '<div class="sk" style="width:96px;height:30px;border-radius:15px"></div>').join("")}</div>
      ${skeletonCards()}`;
    let data;
    try {
      data = await API.discover();
    } catch (e) {
      content.innerHTML = `<div class="empty">${U.icon("#i-globe")}<div>\u5185\u5BB9\u52A0\u8F7D\u5931\u8D25\uFF1A${U.esc(e.message)}</div></div>`;
      return;
    }
    const c = data.comment;
    const hero = data.featured;
    const heroSong = data.heroSong;
    content.innerHTML = `
      <div class="discover-top">
        <div class="discover-quote">
          <div class="hot-ct">
            ${U.icon("#i-fire")}<span>\u70ED\u6B4C\u699C\u70ED\u8BC4</span>
            <button class="refresh" id="refresh-discover" title="\u6362\u4E00\u6761">${U.icon("#i-refresh", "ic-sm")}</button>
          </div>
          <div class="quote">${U.esc(c ? c.content : "\u6682\u65E0\u70ED\u8BC4")}</div>
          <div class="comment-meta">
            ${c && c.avatar ? `<img class="comment-avatar" src="${U.cover(c.avatar)}" onerror="this.style.display='none'"/>` : '<div class="comment-avatar"></div>'}
            <div>
              <div class="comment-song">\u300A${U.esc(heroSong ? heroSong.name : "")}\u300B\xB7 ${U.esc(heroSong ? heroSong.artist : "")}</div>
              <div class="comment-user">\u2014\u2014 ${U.esc(c ? c.user : "")} ${U.icon("#i-heart-fill")} ${U.count(c ? c.likedCount : 0)}</div>
            </div>
          </div>
        </div>
        ${hero ? `<div class="hero" id="hero-card">
                 <img src="${U.cover(hero.cover, "netease")}" alt="" onerror="this.style.display='none'"/>
                 <div class="hero-inner">
                   <div class="hero-kicker">${U.esc(hero.artist)} \u6700\u65B0\u5355\u66F2</div>
                   <div class="hero-title">${U.esc(hero.title)}</div>
                   <div class="hero-sub">\u65B0\u6B4C\u9996\u53D1 \xB7 \u7F51\u6613\u4E91\u97F3\u4E50</div>
                   <div class="hero-tag">\u65B0\u6B4C\u9996\u53D1</div>
                 </div>
                 <div class="hero-dots"><i class="on"></i><i></i><i></i><i></i></div>
                 <button class="hero-play">${U.icon("#i-play")}</button>
               </div>` : ""}
      </div>

      <div class="sec-head"><div class="sec-title">\u70ED\u95E8\u6B4C\u5355</div></div>
      <div class="chips" id="cat-chips">
        ${(data.categories || []).map(
      (cat, i) => `<button class="chip ${i === 0 ? "active" : ""}" data-cat="${U.esc(cat.name)}">
            ${U.esc(cat.name)}<span class="n">${U.count(cat.playTotal)}</span></button>`
    ).join("")}
      </div>
      <div class="card-grid" id="cat-grid"></div>

      <div class="sec-head"><div class="sec-title">\u4E3A\u4F60\u63A8\u8350</div></div>
      <div class="card-grid" id="rec-grid" style="margin-top:16px"></div>
    `;
    const map = data.playlistsByCategory || {};
    const grid = document.getElementById("cat-grid");
    const paint = (name) => {
      const list = map[name] || data.playlists || [];
      grid.innerHTML = list.slice(0, 10).map((p) => coverCard(p)).join("");
    };
    const firstName = data.categories && data.categories[0] && data.categories[0].name || "";
    paint(firstName);
    document.getElementById("cat-chips").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-cat]");
      if (!chip) return;
      U.$$(".chip", document.getElementById("cat-chips")).forEach((c2) => c2.classList.remove("active"));
      chip.classList.add("active");
      paint(chip.dataset.cat);
    });
    document.getElementById("rec-grid").innerHTML = (data.recommend || []).slice(0, 10).map((p) => coverCard(p)).join("");
    bindOpenCards(content);
    const heroCard = document.getElementById("hero-card");
    if (heroCard) {
      heroCard.addEventListener("click", async () => {
        if (!heroSong) return;
        try {
          const r = await API.playlist(hero.id, "netease");
          const songs = r.songs.length ? r.songs : [heroSong];
          playFromList(songs, 0);
        } catch (e) {
          playFromList([heroSong], 0);
        }
      });
    }
    const refresh = document.getElementById("refresh-discover");
    if (refresh) {
      refresh.addEventListener("click", async (e) => {
        e.stopPropagation();
        refresh.style.opacity = "0.4";
        try {
          const fresh = await API.discover(true);
          window.__DISCOVER_CACHE = fresh;
          App.go("/discover", { force: true });
          U.toast("\u5DF2\u6362\u4E00\u6761\u70ED\u8BC4");
        } catch (err) {
          U.toast(err.message);
        } finally {
          refresh.style.opacity = "";
        }
      });
    }
  }
  const GRADS = ["g1", "g2", "g3", "g4", "g5", "g6", "g7", "g8", "g9", "g10"];
  async function charts() {
    content.innerHTML = `<div class="page-head"><h1 class="page-title">\u699C\u5355</h1><span class="page-desc">\u5404\u5927\u97F3\u4E50\u699C\u5355\uFF0C\u53D1\u73B0\u6D41\u884C\u8D8B\u52BF</span></div>
      <div class="sec-head"><div class="sec-title">\u7CBE\u9009\u699C\u5355</div></div>
      <div class="chart-featured">${Array.from({ length: 4 }).map(() => '<div class="sk" style="height:124px;border-radius:16px"></div>').join("")}</div>`;
    let data;
    try {
      data = await API.charts();
    } catch (e) {
      content.innerHTML = `<div class="empty">${U.icon("#i-chart")}<div>\u699C\u5355\u52A0\u8F7D\u5931\u8D25\uFF1A${U.esc(e.message)}</div></div>`;
      return;
    }
    content.innerHTML = `
      <div class="page-head">
        <h1 class="page-title">\u699C\u5355</h1>
        <span class="page-desc">\u5404\u5927\u97F3\u4E50\u699C\u5355\uFF0C\u53D1\u73B0\u6D41\u884C\u8D8B\u52BF</span>
        <button class="icon-btn" id="refresh-charts" title="\u5237\u65B0">${U.icon("#i-refresh")}</button>
      </div>
      <div class="sec-head"><div class="sec-title">\u7CBE\u9009\u699C\u5355</div></div>
      <div class="chart-featured">
        ${(data.featured || []).map(
      (f, i) => `
          <div class="chart-card" data-open="chart" data-id="${f.id}" data-source="netease">
            <div class="chart-cover ${GRADS[i % 4]}">
              <span>${U.esc(f.name)}</span>
              <span class="chart-play">${U.icon("#i-play")}</span>
            </div>
            <div class="chart-info">
              <div class="chart-name">${U.esc(f.name)}</div>
              <div class="chart-freq">${U.icon("#i-refresh")}${U.esc(f.updateFrequency || "\u5B9A\u671F\u66F4\u65B0")}</div>
              <ol class="chart-top3">
                ${(f.top3 || []).map((s, j) => `<li><span>${j + 1}</span>${U.esc(s.name)}</li>`).join("")}
              </ol>
            </div>
          </div>`
    ).join("")}
      </div>

      <div class="sec-head"><div class="sec-title">\u5168\u90E8\u699C\u5355</div></div>
      <div class="chart-all">
        ${(data.all || []).slice(0, 30).map(
      (t, i) => `
          <div class="all-card" data-open="chart" data-id="${t.id}" data-source="netease">
            <div class="all-cover ${t.cover ? "has-img" : GRADS[i % GRADS.length]}">
              ${t.cover ? `<img src="${U.cover(t.cover, "netease")}" loading="lazy" alt="" onerror="this.remove()"/>` : ""}
              <span>${U.esc(t.name.replace(/^网易云|^云音乐/, ""))}</span>
            </div>
            <div class="all-name">${U.esc(t.name)}</div>
            <div class="all-sub">${U.esc((t.description || "\u7F51\u6613\u4E91\u97F3\u4E50").slice(0, 14))}</div>
          </div>`
    ).join("")}
      </div>`;
    bindOpenCards(content);
    const rf = document.getElementById("refresh-charts");
    if (rf) rf.addEventListener("click", () => App.go("/charts", { force: true }));
  }
  async function chartDetail(id, source) {
    content.innerHTML = `<div class="empty">${U.icon("#i-chart")}<div>\u6B63\u5728\u62C9\u53D6\u699C\u5355\u2026</div></div>`;
    let data;
    try {
      data = await API.chartSongs(id, source);
    } catch (e) {
      content.innerHTML = `<div class="empty">${U.icon("#i-chart")}<div>${U.esc(e.message)}</div></div>`;
      return;
    }
    const songs = data.songs || [];
    const listId = `chart-${source}-${id}`;
    LIST_CACHE.set(listId, songs);
    content.innerHTML = `
      <div class="page-head">
        <h1 class="page-title">\u699C\u5355</h1>
        <span class="page-desc">\u5171 ${songs.length} \u9996</span>
      </div>
      <button class="play-all-btn" id="play-all">${U.icon("#i-play")}\u64AD\u653E\u5168\u90E8</button>
      <div class="song-list" data-list-id="${listId}" style="margin-top:18px">
        ${songs.map((s, i) => songRow(s, i)).join("")}
      </div>`;
    bindSongList(content, songs);
    document.getElementById("play-all").addEventListener("click", () => playFromList(songs, 0));
  }
  const SEARCH_TYPES = [
    { id: "song", label: "\u5355\u66F2" },
    { id: "playlist", label: "\u6B4C\u5355" },
    { id: "album", label: "\u4E13\u8F91" }
  ];
  let searchType = "song";
  function searchTabsHtml() {
    return `<div class="search-tabs" role="tablist">${SEARCH_TYPES.map(
      (t) => `<button class="search-tab ${searchType === t.id ? "active" : ""}" data-type="${t.id}" role="tab" aria-selected="${searchType === t.id}">${t.label}</button>`
    ).join("")}</div>`;
  }
  function bindSearchTabs(keyword) {
    const box = document.querySelector(".search-tabs");
    if (!box) return;
    box.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-type]");
      if (!btn || btn.dataset.type === searchType) return;
      searchType = btn.dataset.type;
      search(keyword, "");
    });
  }
  function srcChipsHtml(all, activeSource, srcMeta) {
    return `<div class="src-chips" id="src-chips">
      <button class="src-chip ${!activeSource ? "active" : ""}" data-src="">\u5168\u90E8</button>
      ${srcMeta.map((s) => {
      const n = all.filter((x) => x.source === s.id).length;
      if (!n && activeSource !== s.id) return "";
      return `<button class="src-chip ${activeSource === s.id ? "active" : ""}" data-src="${s.id}">
            <i class="src-dot" style="background:${U.SOURCE_COLOR[s.id] || "#999"}"></i>
            ${U.esc(s.name)}${n ? `<span style="color:var(--text-3);font-size:11px">${n}</span>` : ""}
          </button>`;
    }).join("")}
    </div>`;
  }
  async function search(keyword, activeSource = "") {
    const srcMeta = (window.APP_BOOT || {}).sources || [];
    const isSong = searchType === "song";
    content.innerHTML = `
      <div class="search-head">
        <h1 class="page-title">${U.esc(keyword)}</h1>
        ${searchTabsHtml()}
        <span class="search-count">\u641C\u7D22\u4E2D\u2026</span>
      </div>
      <div class="src-chips" id="src-chips">
        <button class="src-chip active">\u5168\u90E8</button>
        ${srcMeta.map((s) => `<button class="src-chip" data-src="${s.id}">${U.esc(s.name)}</button>`).join("")}
      </div>
      <div class="song-list">${Array.from({ length: isSong ? 8 : 4 }).map(() => '<div class="sk" style="height:60px;border-radius:12px"></div>').join("")}</div>`;
    bindSearchTabs(keyword);
    let data;
    try {
      data = await API.search(keyword, [], isSong ? 12 : 8, searchType);
    } catch (e) {
      content.innerHTML = `
        <div class="search-head">
          <h1 class="page-title">${U.esc(keyword)}</h1>
          ${searchTabsHtml()}
        </div>
        <div class="empty">${U.icon("#i-search")}<div>\u641C\u7D22\u5931\u8D25\uFF1A${U.esc(e.message)}</div></div>`;
      bindSearchTabs(keyword);
      return;
    }
    if (isSong) {
      showVip = false;
      paintSearch(keyword, data, activeSource, srcMeta);
    } else {
      paintCollections(keyword, data, activeSource, srcMeta);
    }
  }
  let showVip = false;
  function paintCollections(keyword, data, activeSource, srcMeta) {
    const isAlbum = searchType === "album";
    const all = data.items || [];
    const items = activeSource ? all.filter((x) => x.source === activeSource) : all;
    const failStats = (data.stats || []).filter((s) => s.error);
    const unit = isAlbum ? "\u5F20\u4E13\u8F91" : "\u4E2A\u6B4C\u5355";
    content.innerHTML = `
      <div class="search-head">
        <h1 class="page-title">${U.esc(keyword)}</h1>
        ${searchTabsHtml()}
        <span class="search-count">\u627E\u5230 ${items.length} ${unit}${failStats.length ? ` \xB7 ${failStats.map((f) => SOURCE_NAME[f.source] + "\u5931\u8D25").join("\uFF0C")}` : ""}</span>
      </div>
      ${srcChipsHtml(all, activeSource, srcMeta)}
      ${items.length ? `<div class="card-grid" style="margin-top:18px">${items.map(
      (x) => coverCard(
        __spreadProps(__spreadValues({}, x), {
          // 专辑卡的副标题用歌手，歌单卡用创建者
          creator: isAlbum ? x.artist || x.creator : x.creator
        }),
        isAlbum ? "album" : "playlist"
      )
    ).join("")}</div>` : `<div class="empty">${U.icon("#i-search")}<div>\u6CA1\u6709\u627E\u5230\u76F8\u5173${isAlbum ? "\u4E13\u8F91" : "\u6B4C\u5355"}\uFF0C\u6362\u4E2A\u5173\u952E\u8BCD\u8BD5\u8BD5</div></div>`}`;
    bindSearchTabs(keyword);
    bindOpenCards(content);
    const chips = document.getElementById("src-chips");
    if (chips) chips.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-src]");
      if (!chip) return;
      paintCollections(keyword, data, chip.dataset.src, srcMeta);
    });
  }
  function enrichHifiniSongs(list) {
    const norm = (s) => String(s || "").toLowerCase()
      .replace(/（.*?）|\(.*?\)|\[.*?\]|【.*?】/g, "")
      .replace(/[^\w\u4e00-\u9fa5]/g, "");
    const same = (a, b) => {
      const at = norm(a.name), bt = norm(b.name);
      if (!at || !bt || (at !== bt && !at.includes(bt) && !bt.includes(at))) return false;
      const aa = norm(a.artist), ba = norm(b.artist);
      return !aa || !ba || aa === ba || aa.includes(ba) || ba.includes(aa);
    };
    const donors = list.filter((s) => s && s.source !== "hifini" && s.cover);
    list.forEach((s) => {
      if (!s || s.source !== "hifini") return;
      const d = donors.find((x) => same(s, x));
      if (!d) return;
      if (!s.cover) s.cover = d.cover;
      if (!s.duration && d.duration) s.duration = d.duration;
      if (!s.album && d.album) s.album = d.album;
    });
  }
  function paintSearch(keyword, data, activeSource, srcMeta) {
    const vipAll = data.vipSongs || [];
    const merged = showVip && vipAll.length ? [...data.songs || [], ...vipAll].sort((a, b) => (b.matchScore || 0) - (a.matchScore || 0)) : data.songs || [];
    enrichHifiniSongs(merged);
    const all = merged.filter((s) => !Player.isUnavailable(s));
    const songs = activeSource ? all.filter((s) => s.source === activeSource) : all;
    const listId = `search-${keyword}-${activeSource}`;
    LIST_CACHE.set(listId, songs);
    const failStats = (data.stats || []).filter((s) => s.error);
    content.innerHTML = `
      <div class="search-head">
        <h1 class="page-title">${U.esc(keyword)}</h1>
        ${searchTabsHtml()}
        <span class="search-count">\u627E\u5230 ${all.length} \u9996${data.hidden ? ` \xB7 <button class="vip-toggle" id="vip-toggle">${showVip ? `\u6536\u8D77 ${data.hidden} \u9996\u4F1A\u5458\u6B4C\u66F2` : `\u5DF2\u9690\u85CF ${data.hidden} \u9996\u4F1A\u5458\u6B4C\u66F2`}</button>` : ""}${failStats.length ? ` \xB7 ${failStats.map((f) => SOURCE_NAME[f.source] + "\u5931\u8D25").join("\uFF0C")}` : ""}</span>
      </div>
      <div class="src-chips" id="src-chips">
        <button class="src-chip ${!activeSource ? "active" : ""}" data-src="">\u5168\u90E8</button>
        ${srcMeta.map((s) => {
      const n = all.filter((x) => x.source === s.id).length;
      return `<button class="src-chip ${activeSource === s.id ? "active" : ""}" data-src="${s.id}">
              <i class="src-dot" style="background:${U.SOURCE_COLOR[s.id] || "#999"}"></i>
              ${U.esc(s.name)}${n ? `<span style="color:var(--text-3);font-size:11px">${n}</span>` : ""}
            </button>`;
    }).join("")}
      </div>
      ${songs.length ? `<div class="song-list" data-list-id="${listId}">${songs.map((s, i) => songRow(s, i)).join("")}</div>` : `<div class="empty">${U.icon("#i-search")}<div>\u6CA1\u6709\u627E\u5230\u76F8\u5173\u6B4C\u66F2\uFF0C\u6362\u4E2A\u5173\u952E\u8BCD\u8BD5\u8BD5</div></div>`}`;
    bindSearchTabs(keyword);
    bindSongList(content, songs);
    const vipToggle = document.getElementById("vip-toggle");
    if (vipToggle) {
      vipToggle.addEventListener("click", () => {
        showVip = !showVip;
        paintSearch(keyword, data, activeSource, srcMeta);
      });
    }
    const chips = document.getElementById("src-chips");
    if (chips) chips.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-src]");
      if (!chip) return;
      paintSearch(keyword, data, chip.dataset.src, srcMeta);
      refreshPlayingRows();
    });
    refreshPlayingRows();
  }
  async function playlist(id, source) {
    content.innerHTML = `<div class="empty">${U.icon("#i-list")}<div>\u6B63\u5728\u6253\u5F00\u6B4C\u5355\u2026</div></div>`;
    let data;
    try {
      data = await API.playlist(id, source);
    } catch (e) {
      content.innerHTML = `<div class="empty">${U.icon("#i-list")}<div>${U.esc(e.message)}</div></div>`;
      return;
    }
    const pl = data.playlist;
    const songs = data.songs || [];
    const listId = `pl-${source}-${id}`;
    LIST_CACHE.set(listId, songs);
    content.innerHTML = `
      <div class="album-hero">
        ${pl.cover ? `<img src="${U.cover(pl.cover, source)}" alt="" onerror="this.style.display='none'"/>` : '<div class="pl-cover" style="width:158px;height:158px;border-radius:14px"></div>'}
        <div class="album-info" style="min-width:0">
          <h1>${U.esc(pl.name)}</h1>
          <div class="album-meta">
            <span>${SOURCE_NAME[source] || source}</span>
            ${pl.creator ? `<span>${U.esc(pl.creator)}</span>` : ""}
            <span>${pl.trackCount || songs.length} \u9996</span>
            ${pl.playCount ? `<span>\u64AD\u653E ${U.count(pl.playCount)}</span>` : ""}
          </div>
          ${pl.description ? `<p class="album-desc">${U.esc(pl.description)}</p>` : ""}
          <button class="play-all-btn" id="play-all">${U.icon("#i-play")}\u64AD\u653E\u5168\u90E8</button>
        </div>
      </div>
      <div class="song-list" data-list-id="${listId}" style="margin-top:22px">
        ${songs.map((s, i) => songRow(s, i)).join("")}
      </div>`;
    bindSongList(content, songs);
    document.getElementById("play-all").addEventListener("click", () => playFromList(songs, 0));
    refreshPlayingRows();
  }
  function publishDate(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/^\d{9,}$/.test(s)) {
      const n = Number(s);
      const d = new Date(s.length >= 12 ? n : n * 1e3);
      if (!isNaN(d.getTime())) {
        return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(
          d.getDate()
        ).padStart(2, "0")}`;
      }
    }
    return s.slice(0, 10).replace(/-/g, ".");
  }
  async function album(id, source) {
    content.innerHTML = `<div class="empty">${U.icon("#i-vinyl")}<div>\u6B63\u5728\u6253\u5F00\u4E13\u8F91\u2026</div></div>`;
    let data;
    try {
      data = await API.album(id, source);
    } catch (e) {
      content.innerHTML = `<div class="empty">${U.icon("#i-vinyl")}<div>${U.esc(e.message)}</div></div>`;
      return;
    }
    const al = data.album || {};
    const songs = data.songs || [];
    const listId = `album-${source}-${id}`;
    LIST_CACHE.set(listId, songs);
    const artist = al.artist || al.creator || "";
    const date = publishDate(al.publishTime);
    content.innerHTML = `
      <div class="album-hero">
        ${al.cover ? `<img src="${U.cover(al.cover, source)}" alt="" onerror="this.style.display='none'"/>` : '<div class="pl-cover" style="width:158px;height:158px;border-radius:14px"></div>'}
        <div class="album-info" style="min-width:0">
          <span class="album-kicker">\u4E13\u8F91</span>
          <h1>${U.esc(al.name || "\u672A\u77E5\u4E13\u8F91")}</h1>
          <div class="album-meta">
            <span>${SOURCE_NAME[source] || source}</span>
            ${artist ? `<span>${U.esc(artist)}</span>` : ""}
            ${songs.length ? `<span>${songs.length} \u9996</span>` : ""}
            ${date ? `<span>${date}</span>` : ""}
          </div>
          ${al.description ? `<p class="album-desc">${U.esc(al.description)}</p>` : ""}
          ${songs.length ? `<button class="play-all-btn" id="play-all">${U.icon("#i-play")}\u64AD\u653E\u5168\u90E8</button>` : ""}
        </div>
      </div>
      ${songs.length ? `<div class="song-list" data-list-id="${listId}" style="margin-top:22px">${songs.map((s, i) => songRow(s, i)).join("")}</div>` : `<div class="empty">${U.icon("#i-vinyl")}<div>\u8FD9\u5F20\u4E13\u8F91\u6682\u65F6\u62FF\u4E0D\u5230\u66F2\u76EE</div></div>`}`;
    if (songs.length) {
      bindSongList(content, songs);
      document.getElementById("play-all").addEventListener("click", () => playFromList(songs, 0));
    }
    refreshPlayingRows();
  }
  function liked() {
    var _a;
    const songs = (((_a = window.APP_BOOT) == null ? void 0 : _a.liked) || []).slice();
    const listId = "liked";
    LIST_CACHE.set(listId, songs);
    content.innerHTML = `
      <div class="page-head"><h1 class="page-title">\u559C\u6B22</h1><span class="page-desc">\u5171 ${songs.length} \u9996</span></div>
      ${songs.length ? `<button class="play-all-btn" id="play-all">${U.icon("#i-play")}\u64AD\u653E\u5168\u90E8</button>
             <div class="song-list" data-list-id="${listId}" style="margin-top:18px">${songs.map((s, i) => songRow(s, i)).join("")}</div>` : `<div class="empty">${U.icon("#i-heart")}<div>\u8FD8\u6CA1\u6709\u559C\u6B22\u7684\u6B4C\uFF0C\u70B9\u6B4C\u5355\u91CC\u7684\u5C0F\u5FC3\u5FC3\u8BD5\u8BD5</div></div>`}`;
    if (songs.length) {
      bindSongList(content, songs);
      document.getElementById("play-all").addEventListener("click", () => playFromList(songs, 0));
    }
  }
  function recent() {
    var _a;
    const songs = (((_a = window.APP_BOOT) == null ? void 0 : _a.recent) || []).slice(0, 60);
    const listId = "recent";
    LIST_CACHE.set(listId, songs);
    content.innerHTML = `
      <div class="page-head"><h1 class="page-title">\u6700\u8FD1\u64AD\u653E</h1><span class="page-desc">\u5171 ${songs.length} \u9996</span></div>
      ${songs.length ? `<button class="play-all-btn" id="play-all">${U.icon("#i-play")}\u64AD\u653E\u5168\u90E8</button>
             <div class="song-list" data-list-id="${listId}" style="margin-top:18px">${songs.map((s, i) => songRow(s, i)).join("")}</div>` : `<div class="empty">${U.icon("#i-clock")}<div>\u8FD8\u6CA1\u6709\u64AD\u653E\u8BB0\u5F55\uFF0C\u53BB\u53D1\u73B0\u9875\u542C\u4E00\u9996</div></div>`}`;
    if (songs.length) {
      bindSongList(content, songs);
      document.getElementById("play-all").addEventListener("click", () => playFromList(songs, 0));
    }
  }
  async function me() {
    var _a, _b;
    const boot = window.APP_BOOT || {};
    const liked2 = boot.liked || [];
    const recents = boot.recent || [];
    const lists = boot.playlists || [];
    const fmt = (n) => n >= 1e4 ? (n / 1e4).toFixed(1) + "\u4E07" : String(n);
    content.innerHTML = `
      <div class="me-hero">
        <img class="me-avatar" src="img/logo.png" alt="" onerror="this.style.display='none'"/>
        <div class="me-id">
          <h1>\u5947\u70B9\u97F3\u4E50</h1>
          <p>\u672C\u5730\u66F2\u5E93 \xB7 \u559C\u6B22 ${fmt(liked2.length)} \u9996 \xB7 \u6700\u8FD1 ${fmt(recents.length)} \u9996</p>
        </div>
        <div class="me-hero-actions">
          <button class="me-round" id="me-search" title="\u641C\u7D22">${U.icon("#i-search")}</button>
          <button class="me-round" id="me-share" title="\u97F3\u6E90\u7BA1\u7406">${U.icon("#i-plug")}</button>
        </div>
      </div>

      <div class="me-stats">
        <button class="me-stat" data-go="/liked">
          <span class="me-stat-ic is-red">${U.icon("#i-heart-fill")}</span>
          <span class="me-stat-t">\u559C\u6B22</span>
          <span class="me-stat-n">${fmt(liked2.length)}</span>
        </button>
        <button class="me-stat" data-go="/recent">
          <span class="me-stat-ic is-blue">${U.icon("#i-clock")}</span>
          <span class="me-stat-t">\u6700\u8FD1</span>
          <span class="me-stat-n">${fmt(recents.length)}</span>
        </button>
        <button class="me-stat" data-go="/downloads">
          <span class="me-stat-ic is-green">${U.icon("#i-download")}</span>
          <span class="me-stat-t">\u4E0B\u8F7D</span>
          <span class="me-stat-n" id="me-dl-count">\u2014</span>
        </button>
        <button class="me-stat" data-go="/playlists">
          <span class="me-stat-ic is-amber">${U.icon("#i-list")}</span>
          <span class="me-stat-t">\u6B4C\u5355</span>
          <span class="me-stat-n">${fmt(lists.length)}</span>
        </button>
      </div>

      <div class="me-sec-head">
        <h2>\u6211\u7684\u6B4C\u5355 <em>${lists.length}</em></h2>
        <button class="me-plus" id="me-new">${U.icon("#i-plus", "ic-sm")}</button>
      </div>
      <div class="me-pls">
        ${lists.length ? lists.map((p) => {
      var _a2, _b2, _c, _d;
      const isLiked = p.id === "pl_default";
      const count = isLiked ? liked2.length : (p.songs || []).length;
      const cover = isLiked ? ((_a2 = liked2[0]) == null ? void 0 : _a2.cover) || "" : p.cover || ((_c = (_b2 = p.songs) == null ? void 0 : _b2[0]) == null ? void 0 : _c.cover) || "";
      return `<button class="me-pl" data-pl="${p.id}" data-liked="${isLiked ? 1 : 0}">
                    <span class="me-pl-cover">${cover ? `<img src="${U.cover(cover, (_d = liked2[0]) == null ? void 0 : _d.source)}" loading="lazy" onerror="this.parentNode.textContent='\u266A'"/>` : "\u266A"}</span>
                    <span class="me-pl-text"><b>${U.esc(p.name)}</b><em>${count} \u9996</em></span>
                    ${U.icon("#i-chevron", "ic-sm")}
                  </button>`;
    }).join("") : `<div class="me-empty">\u8FD8\u6CA1\u6709\u81EA\u5EFA\u6B4C\u5355\uFF0C\u70B9\u53F3\u4E0A\u89D2 + \u65B0\u5EFA</div>`}
      </div>

      <div class="me-sec-head"><h2>\u64AD\u653E\u4E0E\u8BBE\u7F6E</h2></div>
      <div class="me-settings">
        <button class="me-row" id="me-theme">
          <span class="me-row-ic">${U.icon(boot && boot.settings && boot.settings.theme === "dark" ? "#i-moon" : "#i-sun")}</span>
          <span class="me-row-t">\u5916\u89C2\u76AE\u80A4</span>
          <span class="me-row-v" id="me-theme-v">${boot && boot.settings && boot.settings.theme === "dark" ? "\u6DF1\u8272" : "\u6D45\u8272"}</span>
          ${U.icon("#i-chevron", "ic-xs")}
        </button>
        <button class="me-row" id="me-player-theme">
          <span class="me-row-ic">${U.icon("#i-vinyl")}</span>
          <span class="me-row-t">\u64AD\u653E\u5668\u6837\u5F0F</span>
          <span class="me-row-v" id="me-player-theme-v">\u5531\u7247</span>
          ${U.icon("#i-chevron", "ic-xs")}
        </button>
        <button class="me-row" id="me-quality">
          <span class="me-row-ic">${U.icon("#i-equalizer")}</span>
          <span class="me-row-t">\u97F3\u8D28\u504F\u597D</span>
          <span class="me-row-v" id="me-quality-v">\u6700\u9AD8</span>
          ${U.icon("#i-chevron", "ic-xs")}
        </button>
        <button class="me-row" id="me-sources">
          <span class="me-row-ic">${U.icon("#i-plug")}</span>
          <span class="me-row-t">\u97F3\u6E90\u7BA1\u7406</span>
          <span class="me-row-v">\u516B\u6E90 + \u6D1B\u96EA</span>
          ${U.icon("#i-chevron", "ic-xs")}
        </button>
        <button class="me-row" id="me-hifini">
          <span class="me-row-ic">${U.icon("#i-wave")}</span>
          <span class="me-row-t">\u97F3\u4E50\u78C1\u573A</span>
          <span class="me-row-v">${((_a = window.APP_BOOT) == null ? void 0 : _a.hifiniReady) ? "\u5DF2\u914D\u7F6E" : "\u914D\u7F6E\u8D26\u53F7"}</span>
          ${U.icon("#i-chevron", "ic-xs")}
        </button>
        <div class="me-row is-static">
          <span class="me-row-ic">${U.icon("#i-wave")}</span>
          <span class="me-row-t">\u5173\u4E8E</span>
          <span class="me-row-v">\u5947\u70B9\u97F3\u4E50 v${U.esc(window.QIDIAN_VERSION || "1.2.22")}</span>
        </div>
      </div>`;
    API.downloads().then((r) => {
      const n = (r.downloads || []).length;
      const el = document.getElementById("me-dl-count");
      if (el) el.textContent = fmt(n);
    }).catch(() => {
    });
    const themeLabel = (id) => ({ vinyl: "\u6C89\u6D78\u5531\u7247", card: "\u65B9\u5F62\u5361\u7247", grid: "\u5C01\u9762\u5E73\u94FA", center: "\u5531\u7247\u5C45\u4E2D", lyrics: "\u5168\u5C4F\u6B4C\u8BCD" })[id] || "\u5531\u7247";
    const bootTheme = ((_b = boot.settings) == null ? void 0 : _b.playerTheme) || "vinyl";
    const pt = document.getElementById("me-player-theme-v");
    if (pt) pt.textContent = themeLabel(bootTheme);
    onContent("click", (e) => {
      var _a2, _b2;
      const stat = e.target.closest("[data-go]");
      if (stat) return App.go(stat.dataset.go);
      const pl = e.target.closest("[data-pl]");
      if (pl) return App.go(pl.dataset.liked === "1" ? "/liked" : `/local/${pl.dataset.pl}`);
      const themeBtn = e.target.closest("#me-search");
      if (themeBtn) {
        (_a2 = document.getElementById("search-input")) == null ? void 0 : _a2.focus();
        return;
      }
      if (e.target.closest("#me-share") || e.target.closest("#me-sources")) return App.go("/sources");
      if (e.target.closest("#me-hifini")) return App.go("/hifini");
      if (e.target.closest("#me-theme")) {
        // 皮肤切换：桌面端原本藏在右上角齿轮里，手机端没有齿轮，所以「我的」里补一个入口
        var curTheme = document.documentElement.dataset.mode === "dark" ? "dark" : "light";
        var nextTheme = curTheme === "dark" ? "light" : "dark";
        // 走 App.applyTheme：它除了切 data-mode，还会把 --bg-app 同步给安卓原生，
        // 状态栏 / 导航栏颜色和系统图标明暗才会跟着一起变
        App.applyTheme(nextTheme);
        var tv = document.getElementById("me-theme-v");
        if (tv) tv.textContent = nextTheme === "dark" ? "\u6DF1\u8272" : "\u6D45\u8272";
        var tic = e.target.closest("#me-theme");
        if (tic) tic.querySelector(".me-row-ic").innerHTML = U.icon(nextTheme === "dark" ? "#i-moon" : "#i-sun");
        U.toast(nextTheme === "dark" ? "\u5DF2\u5207\u6362\u5230\u6DF1\u8272\u76AE\u80A4" : "\u5DF2\u5207\u6362\u5230\u6D45\u8272\u76AE\u80A4");
        return;
      }
      if (e.target.closest("#me-new")) return App.createPlaylist();
      if (e.target.closest("#me-player-theme")) {
        (_b2 = document.getElementById("np-theme-btn")) == null ? void 0 : _b2.click();
        return;
      }
      const qBtn = e.target.closest("#me-quality");
      if (qBtn) {
        App.pickQuality(qBtn);
        setTimeout(() => {
          const v = document.getElementById("me-quality-v");
          if (v) v.textContent = fenLabel(API.qualityPref());
        }, 1200);
      }
    });
    const qv = document.getElementById("me-quality-v");
    if (qv) qv.textContent = fenLabel(API.qualityPref());
  }
  function fenLabel(id) {
    return { max: "\u6700\u9AD8", hires: "Hi-Res", lossless: "\u65E0\u635F", high: "\u9AD8\u54C1", standard: "\u6807\u51C6" }[id] || "\u6700\u9AD8";
  }
  let qrTimer = null;
  let qrTicks = 0;
  function stopQrPoll() {
    if (qrTimer) clearInterval(qrTimer);
    qrTimer = null;
    qrTicks = 0;
  }

  /** 弹出二维码并轮询：扫完自动把整条 cookie 存进设置，不用手抄 */
  async function startBaiduQr() {
    const box = document.getElementById("hf-qr-box");
    const img = document.getElementById("hf-qr-img");
    const tip = document.getElementById("hf-qr-tip");
    const bStatus = document.getElementById("hf-baidu-status");
    if (!box || !img) return;
    stopQrPoll();
    tip.textContent = "\u6B63\u5728\u83B7\u53D6\u4E8C\u7EF4\u7801\u2026";
    box.hidden = false;
    try {
      await API.netdiskQrStart();
    } catch (e) {
      tip.textContent = (e && e.message) || "\u4E8C\u7EF4\u7801\u83B7\u53D6\u5931\u8D25";
      return;
    }
    img.src = "/api/netdisk/qr/image?t=" + Date.now();
    tip.textContent = "\u7528\u767E\u5EA6\u7F51\u76D8 App \u626B\u7801\uFF0C\u624B\u673A\u786E\u8BA4\u540E\u81EA\u52A8\u4FDD\u5B58";
    qrTimer = setInterval(async () => {
      qrTicks++;
      if (qrTicks > 200) {
        stopQrPoll();
        tip.textContent = "\u4E8C\u7EF4\u7801\u5DF2\u8FC7\u671F\uFF0C\u70B9\u4E0A\u9762\u6309\u94AE\u91CD\u65B0\u83B7\u53D6";
        return;
      }
      let s = null;
      try {
        s = await API.netdiskQrPoll();
      } catch (_) {
        return;
      }
      if (!s) return;
      if (s.status === "scanned") tip.textContent = "\u5DF2\u626B\u7801\uFF0C\u8BF7\u5728\u624B\u673A\u4E0A\u786E\u8BA4";
      if (s.status === "ok" && s.saved) {
        stopQrPoll();
        box.hidden = true;
        if (bStatus) {
          bStatus.textContent = "\u5DF2\u626B\u7801\u767B\u5F55\uFF0C\u767B\u5F55\u6001\u5DF2\u4FDD\u5B58";
          bStatus.classList.add("is-ok");
        }
        const c = document.getElementById("hf-baidu");
        if (c) c.placeholder = "\u5DF2\u4FDD\u5B58\uFF0C\u7559\u7A7A\u5219\u4E0D\u4FEE\u6539";
        window.APP_BOOT = window.APP_BOOT || {};
        window.APP_BOOT.settings = Object.assign({}, window.APP_BOOT.settings || {}, { baiduCookie: "1" });
        U.toast("\u767E\u5EA6\u7F51\u76D8\u5DF2\u767B\u5F55");
      } else if (s.status === "expired" || s.status === "fail") {
        stopQrPoll();
        tip.textContent = s.error || "\u4E8C\u7EF4\u7801\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u83B7\u53D6";
      }
    }, 2000);
  }

  async function hifiniPage() {
    let boot = window.APP_BOOT || {};
    try {
      boot = await API.bootstrap();
      window.APP_BOOT = boot;
    } catch (e) {
    }
    const st = boot.settings || {};
    const ready = !!boot.hifiniReady;
    content.innerHTML = `
      <div class="page-head">
        <h1 class="page-title">\u97F3\u4E50\u78C1\u573A</h1>
        <span class="page-desc">HiFiNi \u8BBA\u575B\u97F3\u6E90 \xB7 \u641C\u7D22\u539F\u5531\u4E0E\u8BD5\u542C</span>
      </div>
      <section class="hf-card">
        <div class="hf-head">
          <span class="hf-dot ${ready ? "is-on" : ""}"></span>
          <div>
            <div class="hf-title">\u8BBA\u575B\u8D26\u53F7</div>
            <div class="hf-sub">${ready ? "\u5DF2\u4FDD\u5B58\u8D26\u53F7\uFF0C\u53EF\u76F4\u63A5\u6D4B\u8BD5\u8FDE\u63A5" : "\u586B\u5199\u540E\u624D\u4F1A\u53C2\u4E0E\u641C\u7D22"}</div>
          </div>
        </div>
        <label class="hf-field">
          <span>\u7AD9\u70B9\u5730\u5740</span>
          <input class="hf-input" id="hf-url" type="url" inputmode="url" autocomplete="off"
                 value="${U.esc(st.hifiniUrl || "https://www.hifini.com.cn")}" placeholder="https://www.hifini.com.cn">
        </label>
        <label class="hf-field">
          <span>\u8BBA\u575B\u8D26\u53F7</span>
          <input class="hf-input" id="hf-user" type="text" inputmode="email" autocomplete="off"
                 value="${U.esc(st.hifiniUser || "")}" placeholder="\u6CE8\u518C\u90AE\u7BB1">
        </label>
        <label class="hf-field">
          <span>\u5BC6\u7801</span>
          <input class="hf-input" id="hf-pass" type="password" autocomplete="new-password"
                 placeholder="${ready ? "\u5DF2\u4FDD\u5B58\uFF0C\u7559\u7A7A\u5219\u4E0D\u4FEE\u6539" : "\u8BBA\u575B\u767B\u5F55\u5BC6\u7801"}">
        </label>
        <div class="hf-foot">
          <button class="hf-btn" id="hf-save">\u4FDD\u5B58\u5E76\u767B\u5F55</button>
          <span class="hf-status" id="hf-status">${ready ? "\u8D26\u53F7\u5DF2\u4FDD\u5B58" : "\u5C1A\u672A\u914D\u7F6E"}</span>
        </div>
        <label class="hf-field">
          <span>Cookie\uFF08\u63A8\u8350\uFF09</span>
          <input class="hf-input" id="hf-cookie" type="text" inputmode="text" autocomplete="off"
                 placeholder="${boot.hifiniCookieMode ? "\u5DF2\u4FDD\u5B58 Cookie\uFF0C\u7559\u7A7A\u5219\u4E0D\u4FEE\u6539" : "\u6D4F\u89C8\u5668\u767B\u5F55\u540E\u590D\u5236 Cookie \u7C98\u5728\u8FD9\u91CC"}">
        </label>
        <p class="hf-note">\u7AD9\u70B9\u5DF2\u52A0\u6ED1\u5757\u9A8C\u8BC1\uFF0C\u8D26\u53F7\u5BC6\u7801\u767B\u5F55\u4F1A\u88AB\u62E6\uFF1B\u5728\u6D4F\u89C8\u5668\u767B\u5F55 www.hifini.com.cn \u540E\uFF0C\u590D\u5236\u6574\u6761 Cookie \u7C98\u5728\u4E0A\u9762\uFF0C\u641C\u7D22\u5C31\u80FD\u7528\u3002</p>
        <p class="hf-note">\u94FE\u63A5\u88AB\u300C\u56DE\u590D\u53EF\u89C1\u300D\u9501\u4F4F\u65F6\uFF0C\u4F1A\u81EA\u52A8\u56DE\u4E00\u5E16\u89E3\u9501\uFF08\u6D88\u8017\u8BBA\u575B\u91D1\u5E01\uFF09\uFF0C\u4E0D\u4F1A\u5237\u5C4F\u3002</p>
      </section>

      <section class="hf-card">
        <div class="hf-head">
          <span class="hf-dot ${st.baiduCookie ? "is-on" : ""}"></span>
          <div>
            <div class="hf-title">\u767E\u5EA6\u7F51\u76D8\uFF08\u9AD8\u97F3\u8D28\u539F\u76D8\uFF09</div>
            <div class="hf-sub">\u56DE\u5E16\u89E3\u9501\u540E\u81EA\u52A8\u8F6C\u5B58\u5230\u4F60\u7684\u7F51\u76D8\u5E76\u4E0B\u8F7D FLAC</div>
          </div>
        </div>
        <label class="hf-field">
          <span>Cookie\uFF08BDUSS + STOKEN\uFF09</span>
          <input class="hf-input" id="hf-baidu" type="text" inputmode="text" autocomplete="off"
                 placeholder="${st.baiduCookie ? "\u5DF2\u4FDD\u5B58\uFF0C\u7559\u7A7A\u5219\u4E0D\u4FEE\u6539" : "pan.baidu.com \u767B\u5F55\u540E\u590D\u5236\u6574\u6761 Cookie"}">
        </label>
        <label class="hf-field">
          <span>\u8F6C\u5B58\u76EE\u5F55</span>
          <input class="hf-input" id="hf-panpath" type="text" autocomplete="off"
                 value="${U.esc(st.baiduSavePath || "/\u6211\u7684\u97F3\u4E50/\u5947\u70B9\u97F3\u4E50")}" placeholder="/\u6211\u7684\u97F3\u4E50/\u5947\u70B9\u97F3\u4E50">
        </label>
        <label class="hf-field">
          <span>\u56DE\u5E16\u5185\u5BB9</span>
          <input class="hf-input" id="hf-reply" type="text" autocomplete="off"
                 value="${U.esc(st.hifiniReplyText || "\u611F\u8C22\u5206\u4EAB\uFF0C\u8F9B\u82E6\u4E86\uFF01")}" placeholder="\u611F\u8C22\u5206\u4EAB\uFF0C\u8F9B\u82E6\u4E86\uFF01">
        </label>
        <div class="hf-foot">
          <button class="hf-btn" id="hf-baidu-save">\u4FDD\u5B58\u5E76\u68C0\u67E5\u7F51\u76D8</button>
          <button class="hf-btn hf-btn-ghost" id="hf-qr-start">\u626B\u7801\u767B\u5F55\u7F51\u76D8</button>
          <span class="hf-status" id="hf-baidu-status">${st.baiduCookie ? "\u5DF2\u914D\u7F6E" : "\u672A\u914D\u7F6E"}</span>
        </div>
        <div class="hf-qr-box" id="hf-qr-box" hidden>
          <img id="hf-qr-img" alt="\u767E\u5EA6\u7F51\u76D8\u4E8C\u7EF4\u7801" />
          <p class="hf-note" id="hf-qr-tip">\u7528\u767E\u5EA6\u7F51\u76D8 App \u626B\u4E00\u4E0B\uFF0C\u624B\u673A\u786E\u8BA4\u540E\u81EA\u52A8\u4FDD\u5B58\u767B\u5F55\u6001</p>
        </div>
        <p class="hf-note">\u5FC5\u987B\u662F\u6574\u6761 cookie\uFF08\u542B BDUSS \u4E0E STOKEN\uFF09\uFF1B\u53EA\u586B BDUSS \u80FD\u901A\u8FC7\u767B\u5F55\u68C0\u67E5\uFF0C\u4F46\u8F6C\u5B58\u4F1A\u88AB\u62D2\u3002\u8F6C\u5B58\u540E\u6587\u4EF6\u4F1A\u7559\u5728\u4F60\u81EA\u5DF1\u7684\u7F51\u76D8\u76EE\u5F55\u91CC\u3002</p>
      </section>`;
    const statusEl = document.getElementById("hf-status");
    const btn = document.getElementById("hf-save");
    const say = (text, ok) => {
      if (!statusEl) return;
      statusEl.textContent = text;
      statusEl.classList.toggle("is-ok", !!ok);
      statusEl.classList.toggle("is-err", ok === false);
    };
    onContent("click", async (e) => {
      var _a, _b, _c;
      if (e.target.closest("#hf-baidu-save")) {
        const bStatus = document.getElementById("hf-baidu-status");
        const bBtn = document.getElementById("hf-baidu-save");
        const bSay = (text, ok) => {
          if (!bStatus) return;
          bStatus.textContent = text;
          bStatus.classList.toggle("is-ok", !!ok);
          bStatus.classList.toggle("is-err", ok === false);
        };
        const cookie = String((document.getElementById("hf-baidu") || {}).value || "").trim();
        const savePath = String((document.getElementById("hf-panpath") || {}).value || "").trim();
        const replyText = String((document.getElementById("hf-reply") || {}).value || "").trim();
        if (!cookie && !st.baiduCookie) return bSay("\u5148\u7C98\u4E00\u6761\u767E\u5EA6\u7F51\u76D8 Cookie", false);
        bBtn.disabled = true;
        bSay("\u4FDD\u5B58\u5E76\u68C0\u67E5\u4E2D\u2026");
        try {
          const patch = { baiduSavePath: savePath || "/\u6211\u7684\u97F3\u4E50/\u5947\u70B9\u97F3\u4E50" };
          if (cookie) patch.baiduCookie = cookie;
          if (replyText) patch.hifiniReplyText = replyText;
          await API.settings(patch);
          const r = await API.netdiskCheck();
          if (!r || !r.ok) throw new Error((r && r.error) || "\u7F51\u76D8\u68C0\u67E5\u672A\u901A\u8FC7");
          bSay("\u7F51\u76D8\u5DF2\u8FDE\u63A5\uFF08uk " + String(r.uk).slice(0, 4) + "\u2026\uFF09", true);
          U.toast("\u767E\u5EA6\u7F51\u76D8\u5DF2\u8FDE\u63A5");
        } catch (err) {
          bSay(err.message || "\u7F51\u76D8\u8FDE\u63A5\u5931\u8D25", false);
        } finally {
          bBtn.disabled = false;
        }
        return;
      }
      if (e.target.closest("#hf-qr-start")) return startBaiduQr();
      if (!e.target.closest("#hf-save")) return;
      const url = String(((_a = document.getElementById("hf-url")) == null ? void 0 : _a.value) || "").trim();
      const user = String(((_b = document.getElementById("hf-user")) == null ? void 0 : _b.value) || "").trim();
      const pass = String(((_c = document.getElementById("hf-pass")) == null ? void 0 : _c.value) || "").trim();
      var _d;
      const cookie = String(((_d = document.getElementById("hf-cookie")) == null ? void 0 : _d.value) || "").trim();
      if (!url) return say("\u7AD9\u70B9\u5730\u5740\u8981\u586B", false);
      if (!cookie && !user) return say("\u586B Cookie\uFF0C\u6216\u586B\u8D26\u53F7\u5BC6\u7801", false);
      if (!cookie && !pass && !ready) return say("\u7B2C\u4E00\u6B21\u914D\u7F6E\u9700\u8981\u586B\u5BC6\u7801\uFF0C\u6216\u76F4\u63A5\u7C98 Cookie", false);
      btn.disabled = true;
      say("\u4FDD\u5B58\u5E76\u9A8C\u8BC1\u4E2D\u2026");
      try {
        const patch = { hifiniUrl: url.replace(/\/+$/, ""), hifiniUser: user };
        if (pass) patch.hifiniPass = pass;
        if (cookie) patch.hifiniCookie = cookie;
        await API.settings(patch);
        const r = await API.hifiniTest();
        window.APP_BOOT = window.APP_BOOT || {};
        window.APP_BOOT.settings = __spreadProps(__spreadValues({}, window.APP_BOOT.settings || {}), {
          hifiniUrl: patch.hifiniUrl,
          hifiniUser: patch.hifiniUser,
          hifiniPass: ""
        });
        window.APP_BOOT.hifiniReady = true;
        window.APP_BOOT.hifiniCookieMode = !!cookie || !!window.APP_BOOT.hifiniCookieMode;
        const input = document.getElementById("hf-pass");
        if (input) {
          input.value = "";
          input.placeholder = "\u5DF2\u4FDD\u5B58\uFF0C\u7559\u7A7A\u5219\u4E0D\u4FEE\u6539";
        }
        const cinput = document.getElementById("hf-cookie");
        if (cinput) {
          cinput.value = "";
          cinput.placeholder = "\u5DF2\u4FDD\u5B58 Cookie\uFF0C\u7559\u7A7A\u5219\u4E0D\u4FEE\u6539";
        }
        say(r.mode === "cookie" ? "\u97F3\u4E50\u78C1\u573A Cookie \u5DF2\u751F\u6548" : `\u767B\u5F55\u6210\u529F\uFF1A${r.user || user}`, true);
        U.toast("\u97F3\u4E50\u78C1\u573A\u5DF2\u63A5\u901A");
      } catch (err) {
        say(err.message || "\u8FDE\u63A5\u5931\u8D25", false);
      } finally {
        btn.disabled = false;
      }
    });
  }
  let dlPollTimer = null;
  function formatSize(n) {
    const v = Number(n) || 0;
    if (!(v > 0)) return "";
    if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + " MB";
    if (v >= 1024) return (v / 1024).toFixed(0) + " KB";
    return v + " B";
  }
  const dlSpeedCache = /* @__PURE__ */ new Map();
  function dlSpeed(t) {
    const now = Date.now();
    const prev = dlSpeedCache.get(t.id);
    dlSpeedCache.set(t.id, { received: t.received || 0, at: now });
    if (!prev || now - prev.at < 400) return "";
    const bps = ((t.received || 0) - prev.received) / ((now - prev.at) / 1e3);
    if (!(bps > 0)) return "";
    return `${formatSize(bps)}/s`;
  }
  function folderMenu(anchor, kind, id, name, count) {
    const r = anchor.getBoundingClientRect();
    U.menu(r.right - 8, r.bottom + 6, [
      { label: "\u91CD\u547D\u540D", icon: "#i-edit", onClick: () => renameFolderDialog(kind, id, name) },
      { sep: true },
      { label: "\u5220\u9664\u6587\u4EF6\u5939", icon: "#i-trash", danger: true, onClick: () => deleteFolderDialog(kind, id, name, count) }
    ]);
  }
  async function renameFolderDialog(kind, id, old) {
    const names = (window.APP_BOOT && APP_BOOT.folders && APP_BOOT.folders[kind] || []).filter((f) => f.id !== id).map((f) => f.name);
    const name = await Dialog.ask({
      title: "\u91CD\u547D\u540D\u6587\u4EF6\u5939",
      value: old,
      placeholder: "\u6587\u4EF6\u5939\u540D\u79F0",
      okText: "\u4FDD\u5B58",
      selectAll: false,
      validate: (v) => Dialog.checkName(v, names)
    });
    if (name === null || name === old) return;
    try {
      await API.renameFolder(kind, id, name);
      await App.refreshBoot();
      U.toast(kind === "download" ? `\u5DF2\u6539\u540D\u4E3A\u300C${name}\u300D\uFF0C\u78C1\u76D8\u76EE\u5F55\u5DF2\u540C\u6B65` : `\u5DF2\u6539\u540D\u4E3A\u300C${name}\u300D`);
      if (kind === "download") downloads();
      else playlists();
    } catch (e) {
      U.toast(e.message);
    }
  }
  async function deleteFolderDialog(kind, id, name, count) {
    const unit = kind === "download" ? "\u9996\u6B4C" : "\u4E2A\u6B4C\u5355";
    const ok = await Dialog.confirm({
      title: `\u5220\u9664\u6587\u4EF6\u5939\u300C${name}\u300D`,
      message: count ? `\u91CC\u9762\u7684 ${count} ${unit}\u4F1A\u9000\u56DE${kind === "download" ? "\u300C\u672A\u5206\u7C7B\u300D" : "\u6839\u76EE\u5F55"}\uFF0C${kind === "download" ? "\u5DF2\u4E0B\u8F7D\u7684\u6587\u4EF6\u4E0D\u4F1A\u88AB\u5220\u9664" : "\u6B4C\u5355\u672C\u8EAB\u4E0D\u4F1A\u88AB\u5220\u9664"}\u3002` : "\u8FD9\u4E2A\u6587\u4EF6\u5939\u8FD8\u662F\u7A7A\u7684\uFF0C\u5220\u9664\u540E\u4E0D\u53EF\u6062\u590D\u3002",
      okText: "\u5220\u9664",
      danger: true
    });
    if (!ok) return;
    try {
      await API.deleteFolder(kind, id);
      await App.refreshBoot();
      U.toast(`\u5DF2\u5220\u9664\u300C${name}\u300D`);
      if (kind === "download") downloads();
      else playlists();
    } catch (e) {
      U.toast(e.message);
    }
  }
  function downloads() {
    if (dlPollTimer) clearInterval(dlPollTimer);
    content.innerHTML = `
      <div class="page-head"><h1 class="page-title">\u4E0B\u8F7D\u5E93</h1><span class="page-desc" id="dl-desc"></span>
        <button class="icon-btn" id="dl-new-folder" title="\u65B0\u5EFA\u6587\u4EF6\u5939">${U.icon("#i-folder")}</button>
      </div>
      <div id="dl-running"></div>
      <div id="dl-list"></div>`;
    document.getElementById("dl-new-folder").addEventListener("click", async () => {
      const names = (window.APP_BOOT && APP_BOOT.folders && APP_BOOT.folders.download || []).map((f) => f.name);
      const name = await Dialog.ask({
        title: "\u65B0\u5EFA\u6587\u4EF6\u5939",
        label: "\u5EFA\u5728\u4E0B\u8F7D\u5E93\u91CC",
        value: names.includes("\u65B0\u5EFA\u6587\u4EF6\u5939") ? `\u65B0\u5EFA\u6587\u4EF6\u5939 ${names.length + 1}` : "\u65B0\u5EFA\u6587\u4EF6\u5939",
        placeholder: "\u6587\u4EF6\u5939\u540D\u79F0",
        okText: "\u521B\u5EFA",
        validate: (v) => Dialog.checkName(v, names)
      });
      if (name === null) return;
      try {
        await API.createFolder("download", name);
        await App.refreshBoot();
        U.toast(`\u5DF2\u521B\u5EFA\u300C${name}\u300D`);
        downloads();
      } catch (e) {
        U.toast(e.message);
      }
    });
    const paint = (records, running, failed) => {
      const list = records || [];
      const shortDesc = document.documentElement.classList.contains("m-ui");
      document.getElementById("dl-desc").textContent = shortDesc ? `\u5171 ${list.length} \u9996` : `\u5171 ${list.length} \u9996 \xB7 ${API.isAndroid() ? "Music/QidianMusic" : "downloads \u6587\u4EF6\u5939\u6309\u76EE\u5F55\u5206\u7C7B"}`;
      const QTARGET = { max: "\u6700\u9AD8", hires: "Hi-Res", lossless: "\u65E0\u635F", high: "320K", standard: "128K" };
      const runBox = document.getElementById("dl-running");
      const failList = (failed || []).filter((t) => t.status === "error" || t.status === "cancelled");
      runBox.innerHTML = (running || []).map((t) => {
        const isQueued = t.status === "queued";
        const pct = t.percent == null ? null : t.percent;
        const speed = isQueued ? "" : dlSpeed(t);
        const state = isQueued ? `\u6392\u961F\u4E2D${t.queuePos ? ` #${t.queuePos}` : ""}` : pct == null ? `\u4E0B\u8F7D\u4E2D\u2026${t.received ? ` ${formatSize(t.received)}` : ""}` : `\u4E0B\u8F7D\u4E2D ${pct}%${speed ? ` \xB7 ${speed}` : ""}`;
        const hint = QTARGET[t.requested] ? `\u76EE\u6807 ${QTARGET[t.requested]}` : "";
        return `<div class="dl-task" data-task="${t.id}">
          ${U.icon("#i-download")}
          <div class="dl-task-main">
            <div class="dl-task-top">
              <span class="nm">${U.esc(t.name || "")}</span>
              <span class="dl-task-hint">${state}${hint ? ` \xB7 ${hint}` : ""}</span>
            </div>
            <div class="dl-task-bar"><i style="width:${isQueued ? 0 : pct == null ? 8 : pct}%"></i></div>
          </div>
          <button class="batch-btn" data-dl-cancel="${t.id}" title="\u53D6\u6D88\u4E0B\u8F7D">\u53D6\u6D88</button>
        </div>`;
      }).join("") + failList.map(
        (t) => `<div class="dl-task is-fail" data-task="${t.id}">
          ${U.icon("#i-download")}
          <div class="dl-task-main">
            <div class="dl-task-top">
              <span class="nm">${U.esc(t.name || "")}</span>
              <span class="dl-task-hint">${t.status === "cancelled" ? "\u5DF2\u53D6\u6D88" : `\u5931\u8D25\uFF1A${U.esc(t.error || "\u672A\u77E5\u539F\u56E0")}`}${t.resumable ? " \xB7 \u53EF\u7EED\u4F20" : ""}</span>
            </div>
          </div>
          <button class="batch-btn" data-dl-retry="${t.id}" title="\u4ECE\u65AD\u70B9\u91CD\u8BD5">\u91CD\u8BD5</button>
        </div>`
      ).join("");
      runBox.onclick = (e) => {
        const cancelBtn = e.target.closest("[data-dl-cancel]");
        const retryBtn = e.target.closest("[data-dl-retry]");
        if (cancelBtn) {
          API.downloadCancel(cancelBtn.dataset.dlCancel).then(() => {
            U.toast("\u5DF2\u53D6\u6D88\u4E0B\u8F7D");
            downloads();
          }).catch((err) => U.toast(err.message));
          return;
        }
        if (retryBtn) {
          API.downloadRetry(retryBtn.dataset.dlRetry).then(() => {
            U.toast("\u5DF2\u91CD\u65B0\u6392\u961F\uFF0C\u4ECE\u65AD\u70B9\u7EE7\u7EED");
            downloads();
          }).catch((err) => U.toast(err.message));
        }
      };
      const listBox = document.getElementById("dl-list");
      const folders = window.APP_BOOT && window.APP_BOOT.folders && window.APP_BOOT.folders.download || [];
      if (!list.length && !folders.length) {
        listBox.innerHTML = `<div class="empty">${U.icon("#i-download")}<div>\u8FD8\u6CA1\u6709\u4E0B\u8F7D\u7684\u6B4C\uFF0C\u53BB\u6B4C\u66F2\u5217\u8868\u70B9\u53F3\u4FA7\u7684\u4E0B\u8F7D\u6309\u94AE\u8BD5\u8BD5</div></div>`;
        return;
      }
      const groups = folders.map((f) => ({ id: f.id, name: f.name, items: [] }));
      groups.push({ id: "", name: "\u672A\u5206\u7C7B", items: [] });
      list.forEach((rec, i) => {
        const g = groups.find((x) => x.id === (rec.folderId || "")) || groups[groups.length - 1];
        g.items.push({ rec, i });
      });
      listBox.innerHTML = `<div class="page-head" style="margin-top:6px"><span class="page-desc">${list.length ? "\u70B9\u6B4C\u76F4\u63A5\u64AD\u653E\u672C\u5730\u6587\u4EF6" : "\u8FD8\u6CA1\u6709\u4E0B\u8F7D\u7684\u6B4C\uFF0C\u53BB\u6B4C\u66F2\u5217\u8868\u70B9\u53F3\u4FA7\u7684\u4E0B\u8F7D\u6309\u94AE\u8BD5\u8BD5"}</span></div>
        ${groups.filter((g) => g.items.length || g.id).map((g) => {
        const head = folders.length ? `<div class="dl-group"><span class="dl-group-ico">${U.icon("#i-folder", "ic-sm")}</span>
                   <span class="dl-group-name">${U.esc(g.name)}</span><em>${g.items.length} \u9996</em>
                   ${g.id ? `<button class="dl-group-more" data-folder-menu="${g.id}" title="\u7BA1\u7406\u8FD9\u4E2A\u6587\u4EF6\u5939">${U.icon(
          "#i-more",
          "ic-xs"
        )}</button>` : ""}</div>` : "";
        const rows = g.items.map(({ rec, i }, n) => dlRow(rec, i, n)).join("");
        return `${head}${rows}`;
      }).join("")}`;
      listBox.onclick = (e) => {
        const fm = e.target.closest("[data-folder-menu]");
        if (fm) {
          e.stopPropagation();
          const g = groups.find((x) => x.id === fm.dataset.folderMenu);
          if (g) folderMenu(fm, "download", g.id, g.name, g.items.length);
          return;
        }
        const mv = e.target.closest("[data-dl-move]");
        if (mv) {
          e.stopPropagation();
          const id = mv.dataset.dlMove;
          const rec2 = list.find((d) => d.id === id);
          FolderPicker.open({
            kind: "download",
            anchor: mv,
            title: "\u79FB\u52A8\u5230",
            remember: false,
            currentFolderId: rec2 && rec2.folderId || "",
            onPick: async ({ folderId }) => {
              try {
                await API.moveDownload(id, folderId);
                U.toast("\u5DF2\u79FB\u52A8");
                downloads();
              } catch (err) {
                U.toast(err.message);
              }
            }
          });
          return;
        }
        const del = e.target.closest("[data-dl-del]");
        if (del) {
          e.stopPropagation();
          const id = del.dataset.dlDel;
          API.downloadsDelete(id).then(() => {
            U.toast("\u5DF2\u4ECE\u4E0B\u8F7D\u5E93\u5220\u9664");
            downloads();
          }).catch((err) => U.toast(err.message));
          return;
        }
        const row = e.target.closest("[data-dl-i]");
        if (!row) return;
        const rec = list[Number(row.dataset.dlI)];
        if (!(rec == null ? void 0 : rec.song)) return;
        const song = __spreadProps(__spreadValues({}, rec.song), {
          localUrl: API.localUrl(rec),
          quality: rec.quality,
          qualityLabel: dlQualityLabel(rec) || "\u672C\u5730"
        });
        Player.playSong(song, [song]);
      };
    };
    API.downloads().then((d) => paint(d.downloads, d.running, d.failed)).catch((e) => {
      document.getElementById("dl-list").innerHTML = `<div class="empty"><div>\u52A0\u8F7D\u5931\u8D25\uFF1A${U.esc(e.message)}</div></div>`;
    });
    const poll = async () => {
      try {
        const d = await API.downloads();
        paint(d.downloads, d.running, d.failed);
        if (!(d.running || []).length) {
          clearInterval(dlPollTimer);
          dlPollTimer = null;
        }
      } catch (e) {
        clearInterval(dlPollTimer);
        dlPollTimer = null;
      }
    };
    API.downloads().then((d) => {
      if (d.running && d.running.length && !dlPollTimer) dlPollTimer = setInterval(poll, 1500);
    }).catch(() => {
    });
  }
  function playlists() {
    const lists = window.APP_BOOT && window.APP_BOOT.playlists || [];
    const folders = window.APP_BOOT && window.APP_BOOT.folders && window.APP_BOOT.folders.playlist || [];
    const card = (p) => {
      var _a, _b, _c, _d, _e;
      const cover = p.cover || ((_b = (_a = p.songs) == null ? void 0 : _a[0]) == null ? void 0 : _b.cover) || "";
      return `<div class="cover-card" data-pl="${p.id}">
        <div class="cover">
          ${cover ? `<img src="${U.cover(cover, (_d = (_c = p.songs) == null ? void 0 : _c[0]) == null ? void 0 : _d.source)}" onerror="this.style.display='none'"/>` : `<div class="cover-ph">${U.icon("#i-list")}</div>`}
          <div class="cover-play"><span>${U.icon("#i-play")}</span></div>
        </div>
        <div class="card-name">${U.esc(p.name)}</div>
        <div class="card-sub">${((_e = p.songs) == null ? void 0 : _e.length) || 0} \u9996</div>
      </div>`;
    };
    const section = (title, items, emptyText, folderId) => `
      ${title ? `<div class="dl-group"><span class="dl-group-ico">${U.icon(
      folderId ? "#i-folder" : "#i-list",
      "ic-sm"
    )}</span>
        <span class="dl-group-name">${U.esc(title)}</span><em>${items.length} \u4E2A</em>
        ${folderId ? `<button class="dl-group-more" data-folder-menu="${folderId}" title="\u7BA1\u7406\u8FD9\u4E2A\u6587\u4EF6\u5939">${U.icon(
      "#i-more",
      "ic-xs"
    )}</button>` : ""}</div>` : ""}
      ${items.length ? `<div class="card-grid">${items.map(card).join("")}</div>` : title ? "" : `<div class="dl-group-empty">${emptyText}</div>`}`;
    let body = "";
    for (const f of folders) {
      body += section(f.name, lists.filter((p) => p.folderId === f.id), "\u7A7A\u6587\u4EF6\u5939", f.id);
    }
    body += section(
      folders.length ? "\u672A\u5206\u7EC4" : "",
      lists.filter((p) => !p.folderId),
      folders.length ? "\u6CA1\u6709\u672A\u5206\u7EC4\u7684\u6B4C\u5355" : "\u8FD8\u6CA1\u6709\u6B4C\u5355\uFF0C\u70B9\u53F3\u4E0A\u89D2 + \u65B0\u5EFA",
      ""
    );
    content.innerHTML = `
      <div class="page-head"><h1 class="page-title">\u6B4C\u5355</h1><span class="page-desc">\u672C\u5730\u6536\u85CF</span>
        <button class="icon-btn" id="new-pl-folder" title="\u65B0\u5EFA\u6587\u4EF6\u5939">${U.icon("#i-folder")}</button>
        <button class="icon-btn" id="new-pl" title="\u65B0\u5EFA\u6B4C\u5355">${U.icon("#i-plus")}</button>
      </div>
      <div class="pl-folders">${body}</div>`;
    document.getElementById("new-pl").addEventListener("click", () => App.createPlaylist());
    document.getElementById("new-pl-folder").addEventListener("click", async () => {
      const names = (window.APP_BOOT && APP_BOOT.folders && APP_BOOT.folders.playlist || []).map((f) => f.name);
      const name = await Dialog.ask({
        title: "\u65B0\u5EFA\u6587\u4EF6\u5939",
        label: "\u5EFA\u5728\u6B4C\u5355\u5E93\u91CC",
        value: names.includes("\u65B0\u5EFA\u6587\u4EF6\u5939") ? `\u65B0\u5EFA\u6587\u4EF6\u5939 ${names.length + 1}` : "\u65B0\u5EFA\u6587\u4EF6\u5939",
        placeholder: "\u6587\u4EF6\u5939\u540D\u79F0",
        okText: "\u521B\u5EFA",
        validate: (v) => Dialog.checkName(v, names)
      });
      if (name === null) return;
      try {
        await API.createFolder("playlist", name);
        await App.refreshBoot();
        U.toast(`\u5DF2\u521B\u5EFA\u300C${name}\u300D`);
        playlists();
      } catch (e) {
        U.toast(e.message);
      }
    });
    onContent("click", (e) => {
      const fm = e.target.closest("[data-folder-menu]");
      if (fm) {
        const f = folders.find((x) => x.id === fm.dataset.folderMenu);
        if (f) folderMenu(fm, "playlist", f.id, f.name, lists.filter((p) => p.folderId === f.id).length);
        return;
      }
      const cardEl = e.target.closest("[data-pl]");
      if (!cardEl) return;
      App.go(`/local/${cardEl.dataset.pl}`);
    });
  }
  async function removeSongFromPlaylist(pl, song, row) {
    if (row.dataset.removing) return;
    row.dataset.removing = "1";
    row.classList.add("row-out");
    try {
      await API.removeFromPlaylist(pl.id, song);
      await App.refreshBoot();
      U.toast(`\u5DF2\u4ECE\u300C${pl.name}\u300D\u79FB\u9664`);
      const top = content.scrollTop;
      localPlaylist(pl.id);
      content.scrollTop = top;
    } catch (e) {
      delete row.dataset.removing;
      row.classList.remove("row-out");
      U.toast(e.message);
    }
  }
  let plSelGuard = null;
  function wireBatchDownload(songs) {
    const listBox = content.querySelector(".song-list");
    const bar = document.getElementById("pl-batch");
    const btnSelect = document.getElementById("pl-select");
    if (!listBox || !bar || !btnSelect) return;
    const selected = /* @__PURE__ */ new Set();
    let selecting = false;
    const rows = () => [...listBox.querySelectorAll(".song-row")];
    const paintRow = (row, on, i) => {
      row.classList.toggle("selected", on);
      const idx = row.querySelector(".song-idx");
      if (idx) idx.textContent = on ? "\u2713" : String(i + 1).padStart(2, "0");
    };
    const refresh = () => {
      bar.classList.toggle("open", selecting);
      btnSelect.classList.toggle("on", selecting);
      const n = selected.size;
      const count = document.getElementById("pl-batch-count");
      if (count) count.textContent = n ? `\u5DF2\u9009 ${n} \u9996` : "\u672A\u9009\u6B4C\u66F2";
      const dl = document.getElementById("pl-batch-dl");
      if (dl) dl.disabled = !n;
      const all = document.getElementById("pl-batch-all");
      if (all) all.textContent = n === songs.length && n > 0 ? "\u53D6\u6D88\u5168\u9009" : "\u5168\u9009";
    };
    const setSelecting = (on) => {
      selecting = on;
      listBox.classList.toggle("selecting", on);
      if (!on) {
        selected.clear();
        rows().forEach((row, i) => paintRow(row, false, i));
      }
      refresh();
    };
    const toggle = (i) => {
      const row = listBox.querySelector(`[data-song-i="${i}"]`);
      if (!row) return;
      const on = !selected.has(i);
      if (on) selected.add(i);
      else selected.delete(i);
      paintRow(row, on, i);
      refresh();
    };
    plSelGuard = (e) => {
      if (!selecting) return;
      const row = e.target.closest("[data-song-i]");
      if (!row || !listBox.contains(row)) return;
      e.stopPropagation();
      e.preventDefault();
      toggle(Number(row.dataset.songI));
    };
    content.addEventListener("click", plSelGuard, true);
    btnSelect.addEventListener("click", () => setSelecting(!selecting));
    document.getElementById("pl-batch-exit").addEventListener("click", () => setSelecting(false));
    document.getElementById("pl-batch-all").addEventListener("click", () => {
      const all = selected.size === songs.length && songs.length > 0;
      selected.clear();
      if (!all) songs.forEach((_, i) => selected.add(i));
      rows().forEach((row, i) => paintRow(row, !all, i));
      refresh();
    });
    document.getElementById("pl-batch-dl").addEventListener("click", (e) => {
      const picked = songs.filter((_, i) => selected.has(i));
      if (!picked.length) return;
      FolderPicker.open({
        kind: "download",
        anchor: e.currentTarget,
        title: `\u4E0B\u8F7D ${picked.length} \u9996\u5230`,
        onPick: ({ folderId, folder }) => {
          App.downloadSongs(picked, { folderId, folder });
          setSelecting(false);
        }
      });
    });
    refresh();
  }
  function localPlaylist(id) {
    var _a;
    const pl = (((_a = window.APP_BOOT) == null ? void 0 : _a.playlists) || []).find((p) => p.id === id);
    if (!pl) {
      content.innerHTML = `<div class="empty">\u6B4C\u5355\u4E0D\u5B58\u5728</div>`;
      return;
    }
    const songs = pl.songs || [];
    const listId = `local-${id}`;
    LIST_CACHE.set(listId, songs);
    clearContentBindings();
    if (plSelGuard) {
      content.removeEventListener("click", plSelGuard, true);
      plSelGuard = null;
    }
    content.innerHTML = `
      <div class="page-head"><h1 class="page-title">${U.esc(pl.name)}</h1><span class="page-desc">\u5171 ${songs.length} \u9996</span>
        <button class="icon-btn" id="pl-select" title="\u591A\u9009\u4E0B\u8F7D">${U.icon("#i-check")}</button>
        <button class="icon-btn" id="pl-more" title="\u6B4C\u5355\u8BBE\u7F6E">${U.icon("#i-more")}</button>
      </div>
      <div class="batch-bar" id="pl-batch">
        <button class="batch-btn" id="pl-batch-all">\u5168\u9009</button>
        <span class="batch-count" id="pl-batch-count">\u672A\u9009\u6B4C\u66F2</span>
        <div class="batch-actions">
          <button class="batch-btn" id="pl-batch-exit">\u53D6\u6D88</button>
          <button class="batch-btn is-primary" id="pl-batch-dl">${U.icon("#i-download", "ic-sm")}\u4E0B\u8F7D</button>
        </div>
      </div>
      ${songs.length ? `<button class="play-all-btn" id="play-all">${U.icon("#i-play")}\u64AD\u653E\u5168\u90E8</button>
             <div class="song-list" data-list-id="${listId}" style="margin-top:18px">${songs.map((s, i) => songRow(s, i, { removable: true })).join("")}</div>` : `<div class="empty">${U.icon("#i-list")}<div>\u8FD9\u4E2A\u6B4C\u5355\u8FD8\u662F\u7A7A\u7684\uFF0C\u53BB\u641C\u7D22\u9875\u628A\u559C\u6B22\u7684\u6B4C\u52A0\u8FDB\u6765</div></div>`}`;
    if (songs.length) {
      bindSongList(content, songs, {
        onRemove: (song, i, row) => removeSongFromPlaylist(pl, song, row)
      });
      document.getElementById("play-all").addEventListener("click", () => playFromList(songs, 0));
      refreshPlayingRows();
      wireBatchDownload(songs);
    }
    document.getElementById("pl-more").addEventListener("click", (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      const items = [];
      if (!pl.builtin) items.push({ label: "\u91CD\u547D\u540D\u6B4C\u5355", icon: "#i-edit", onClick: () => renamePlaylistDialog(pl) });
      items.push({ label: "\u79FB\u52A8\u5230\u6587\u4EF6\u5939", icon: "#i-folder", onClick: () => movePlaylistDialog(pl) });
      if (!pl.builtin) {
        items.push({ sep: true });
        items.push({ label: "\u5220\u9664\u6B4C\u5355", icon: "#i-trash", danger: true, onClick: () => deletePlaylistDialog(pl) });
      }
      U.menu(r.right - 150, r.bottom + 8, items);
    });
  }
  async function renamePlaylistDialog(pl) {
    var _a;
    const scope = (((_a = window.APP_BOOT) == null ? void 0 : _a.playlists) || []).filter((p) => p.id !== pl.id && (p.folderId || "") === (pl.folderId || "")).map((p) => p.name);
    const name = await Dialog.ask({
      title: "\u91CD\u547D\u540D\u6B4C\u5355",
      value: pl.name,
      placeholder: "\u6B4C\u5355\u540D\u79F0",
      okText: "\u4FDD\u5B58",
      validate: (v) => Dialog.checkName(v, scope)
    });
    if (name === null) return;
    try {
      await API.renamePlaylist(pl.id, name);
      await App.refreshBoot();
      U.toast("\u5DF2\u91CD\u547D\u540D");
      localPlaylist(pl.id);
      App.renderSidebarPlaylists && App.renderSidebarPlaylists();
    } catch (e) {
      U.toast(e.message);
    }
  }
  function movePlaylistDialog(pl) {
    const anchor = document.getElementById("pl-more");
    FolderPicker.open({
      kind: "playlist",
      anchor,
      title: "\u79FB\u52A8\u5230",
      folderOnly: true,
      remember: false,
      currentFolderId: pl.folderId || "",
      onPick: async ({ folderId }) => {
        try {
          await API.movePlaylist(pl.id, folderId);
          await App.refreshBoot();
          U.toast("\u5DF2\u79FB\u52A8");
          localPlaylist(pl.id);
        } catch (err) {
          U.toast(err.message);
        }
      }
    });
  }
  async function deletePlaylistDialog(pl) {
    const n = (pl.songs || []).length;
    const ok = await Dialog.confirm({
      title: `\u5220\u9664\u6B4C\u5355\u300C${pl.name}\u300D`,
      message: n ? `\u91CC\u9762\u7684 ${n} \u9996\u6B4C\u4F1A\u4E00\u5E76\u79FB\u9664\uFF0C\u5DF2\u4E0B\u8F7D\u7684\u6587\u4EF6\u4E0D\u53D7\u5F71\u54CD\u3002\u5220\u9664\u540E\u4E0D\u53EF\u6062\u590D\u3002` : "\u8FD9\u4E2A\u6B4C\u5355\u8FD8\u662F\u7A7A\u7684\uFF0C\u5220\u9664\u540E\u4E0D\u53EF\u6062\u590D\u3002",
      okText: "\u5220\u9664",
      danger: true
    });
    if (!ok) return;
    try {
      await API.deletePlaylist(pl.id);
      await App.refreshBoot();
      U.toast(`\u5DF2\u5220\u9664\u300C${pl.name}\u300D`);
      App.go("/playlists", { force: true });
    } catch (e) {
      U.toast(e.message);
    }
  }
  async function square() {
    const head = `<div class="page-head"><h1 class="page-title">\u5E7F\u573A</h1><span class="page-desc">\u6309\u8BED\u79CD\u3001\u98CE\u683C\u3001\u573A\u666F\u901B\u6B4C\u5355</span></div>`;
    content.innerHTML = `${head}
      <div class="sq-groups">${Array.from({ length: 5 }).map(() => '<div class="sk" style="width:64px;height:30px;border-radius:15px"></div>').join("")}</div>
      ${skeletonCards()}`;
    let data;
    try {
      data = await API.categories();
    } catch (e) {
      content.innerHTML = `${head}<div class="empty">${U.esc(e.message)}</div>`;
      return;
    }
    const groups = (data.groups || []).filter((g) => {
      var _a;
      return (_a = g.items) == null ? void 0 : _a.length;
    });
    if (!groups.length) {
      content.innerHTML = `${head}<div class="empty">\u6682\u65F6\u62FF\u4E0D\u5230\u5206\u7C7B</div>`;
      return;
    }
    let group = groups[0];
    let cat = group.items[0].name;
    const paintShell = () => {
      content.innerHTML = `${head}
        <div class="sq-groups" id="sq-groups">${groups.map(
        (g) => `<button class="sq-group ${g.name === group.name ? "active" : ""}" data-group="${U.esc(g.name)}">${U.esc(
          g.name
        )}</button>`
      ).join("")}</div>
        <div class="chips" id="sq-chips"></div>
        <div class="sq-meta" id="sq-meta"></div>
        <div class="card-grid" id="sq-grid"></div>`;
      paintChips();
      paintGrid(cat);
    };
    const paintChips = () => {
      document.getElementById("sq-chips").innerHTML = group.items.map(
        (c) => `<button class="chip ${c.name === cat ? "active" : ""}" data-cat="${U.esc(c.name)}">${U.esc(
          c.name
        )}</button>`
      ).join("");
    };
    let gridSeq = 0;
    async function paintGrid(name) {
      cat = name;
      const meta = document.getElementById("sq-meta");
      const grid = document.getElementById("sq-grid");
      const seq = ++gridSeq;
      meta.innerHTML = `<span class="sq-name">${U.esc(name)}</span><span class="sq-sub">\u6B63\u5728\u6311\u6B4C\u5355\u2026</span>`;
      grid.innerHTML = Array.from({ length: 10 }).map(
        () => '<div><div class="sk" style="aspect-ratio:1;border-radius:14px"></div><div class="sk" style="height:12px;margin-top:10px;width:80%"></div></div>'
      ).join("");
      let res;
      try {
        res = await API.category(name, 20);
      } catch (e) {
        if (seq !== gridSeq) return;
        meta.innerHTML = `<span class="sq-name">${U.esc(name)}</span><span class="sq-sub">${U.esc(e.message)}</span>`;
        grid.innerHTML = "";
        return;
      }
      if (seq !== gridSeq) return;
      const list = res.playlists || [];
      meta.innerHTML = `<span class="sq-name">${U.esc(name)}</span><span class="sq-sub">\u5171 ${list.length} \u5F20\u6B4C\u5355</span>`;
      grid.innerHTML = list.length ? list.map((p) => coverCard(p)).join("") : '<div class="empty">\u8FD9\u4E2A\u5206\u7C7B\u4E0B\u8FD8\u6CA1\u6709\u6B4C\u5355</div>';
    }
    paintShell();
    onContent("click", (e) => {
      const gBtn = e.target.closest("[data-group]");
      if (gBtn) {
        const next = groups.find((g) => g.name === gBtn.dataset.group);
        if (!next || next.name === group.name) return;
        group = next;
        cat = group.items[0].name;
        U.$$(".sq-group", content).forEach(
          (b) => b.classList.toggle("active", b.dataset.group === group.name)
        );
        paintChips();
        paintGrid(cat);
        return;
      }
      const chip = e.target.closest("#sq-chips [data-cat]");
      if (chip) {
        U.$$("#sq-chips .chip", content).forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        paintGrid(chip.dataset.cat);
      }
    });
    bindOpenCards(content);
  }
  const LX_PLATFORM = { wy: "\u7F51\u6613", tx: "QQ", kw: "\u9177\u6211", kg: "\u9177\u72D7", mg: "\u54AA\u5495", qs: "\u6C7D\u6C34", local: "\u672C\u5730" };
  function lxState(s) {
    if (!s.enabled) return { cls: "off", text: "\u5DF2\u5173\u95ED" };
    if (s.cooling) return { cls: "warn", text: "\u6682\u65F6\u51B7\u5374" };
    if (!s.ready) return { cls: "bad", text: s.error ? "\u52A0\u8F7D\u5931\u8D25" : "\u672A\u5C31\u7EEA" };
    return { cls: "ok", text: "\u5C31\u7EEA" };
  }
  async function sourcePage() {
    var _a, _b, _c, _d, _e, _f;
    content.innerHTML = `<div class="page-head"><h1 class="page-title">\u97F3\u6E90</h1><span class="page-desc">\u52A0\u8F7D\u4E2D\u2026</span></div>`;
    let lx = [];
    try {
      const r = await API.lxSources();
      lx = r.sources || [];
    } catch (e) {
      content.innerHTML = `<div class="empty">${U.icon("#i-plug")}<div>\u589E\u5F3A\u97F3\u6E90\u72B6\u6001\u8BFB\u53D6\u5931\u8D25\uFF1A${U.esc(e.message)}</div></div>`;
      return;
    }
    if (location.hash.indexOf("/sources") < 0) return;
    const builtin = ((_a = window.APP_BOOT) == null ? void 0 : _a.sources) || [];
    const fallbackOn = ((_c = (_b = window.APP_BOOT) == null ? void 0 : _b.settings) == null ? void 0 : _c.lxFallback) !== false;
    content.innerHTML = `
      <div class="page-head">
        <h1 class="page-title">\u97F3\u6E90</h1>
        <span class="page-desc">${builtin.length} \u4E2A\u641C\u7D22\u97F3\u6E90 \xB7 ${lx.length} \u4E2A\u589E\u5F3A\u97F3\u6E90</span>
      </div>

      <section class="src-sec">
        <div class="src-sec-head">
          <h2 class="src-sec-title">\u641C\u7D22\u97F3\u6E90</h2>
          <span class="src-sec-desc">\u8D1F\u8D23\u641C\u7D22\u3001\u4E13\u8F91\u3001\u6B4C\u5355\u4E0E\u6B4C\u8BCD\uFF0C\u5185\u7F6E\u4E0D\u53EF\u5173\u95ED</span>
        </div>
        <div class="src-chips">
          ${builtin.map(
      (s) => `<span class="src-chip is-static">
                <i class="src-dot" style="background:${U.SOURCE_COLOR[s.id] || "#999"}"></i>${U.esc(s.name)}
              </span>`
    ).join("")}
        </div>
      </section>

      <section class="src-sec">
        <div class="src-sec-head">
          <h2 class="src-sec-title">\u97F3\u4E50\u78C1\u573A</h2>
          <span class="src-sec-desc">HiFiNi \u8BBA\u575B\u97F3\u6E90 \xB7 \u641C\u7D22\u539F\u5531\u4E0E\u8BD5\u542C</span>
          <span class="src-sec-flag">${(_d = window.APP_BOOT) == null ? void 0 : _d.hifiniReady ? "\u5DF2\u914D\u7F6E" : "\u914D\u7F6E\u8D26\u53F7"}</span>
        </div>
        <button class="me-row" id="src-hifini">
          <span class="me-row-ic">${U.icon("#i-wave")}</span>
          <span class="me-row-t">\u97F3\u4E50\u78C1\u573A\u8D26\u53F7\u4E0E Cookie</span>
          <span class="me-row-v">${(_e = window.APP_BOOT) == null ? void 0 : _e.hifiniCookieMode ? "Cookie \u6A21\u5F0F" : ((_f = window.APP_BOOT) == null ? void 0 : _f.hifiniReady) ? "\u8D26\u53F7\u5DF2\u914D" : "\u53BB\u914D\u7F6E"}</span>
          ${U.icon("#i-chevron", "ic-xs")}
        </button>
      </section>

      <section class="src-sec">
        <div class="src-sec-head">
          <h2 class="src-sec-title">\u589E\u5F3A\u97F3\u6E90</h2>
          <span class="src-sec-desc">\u81EA\u6709\u97F3\u6E90\u53D6\u4E0D\u5230\u6D41\u3001\u6216\u8FBE\u4E0D\u5230\u6240\u9009\u97F3\u8D28\u65F6\uFF0C\u518D\u5411\u8FD9\u4E9B\u4E2D\u8F6C\u6E90\u8981\u4E00\u6B21</span>
          <span class="src-sec-flag">\u81EA\u52A8\u515C\u5E95</span>
          <button class="sw ${fallbackOn ? "on" : ""}" data-lx-master role="switch"
                  aria-checked="${fallbackOn}" title="\u603B\u5F00\u5173"><i></i></button>
        </div>
        <div class="lx-list">
          ${lx.map((s) => {
      const st = lxState(s);
      const plats = s.platforms.filter((p) => LX_PLATFORM[p]).map((p) => LX_PLATFORM[p]);
      const total = s.ok + s.fail;
      const rate = total ? Math.round(s.ok / total * 100) : null;
      const metas = [
        plats.length ? `\u8986\u76D6 ${plats.join(" / ")}` : "\u672A\u58F0\u660E\u5E73\u53F0",
        rate === null ? "\u5C1A\u672A\u4F7F\u7528" : `\u6210\u529F ${s.ok} / ${s.fail}`,
        s.latency ? `${s.latency}ms` : ""
      ].filter(Boolean);
      return `<div class="lx-card ${s.enabled ? "" : "is-off"}" data-id="${s.id}">
                <div class="lx-main">
                  <div class="lx-name">
                    <i class="lx-dot ${st.cls}"></i>
                    <span>${U.esc(s.name)}</span>
                    ${s.version ? `<span class="lx-ver">v${U.esc(String(s.version).replace(/^v/i, ""))}</span>` : ""}
                    <span class="lx-state ${st.cls}">${st.text}</span>
                  </div>
                  <div class="lx-meta">${metas.map(U.esc).join(" \xB7 ")}</div>
                  ${s.enabled && !s.ready && s.error ? `<div class="lx-err">${U.esc(s.error)}</div>` : ""}
                </div>
                <button class="sw ${s.enabled ? "on" : ""}" data-lx="${s.id}" role="switch"
                        aria-checked="${s.enabled}" title="${s.enabled ? "\u5173\u95ED" : "\u5F00\u542F"}"><i></i></button>
              </div>`;
    }).join("")}
        </div>
        <p class="src-note">
          \u589E\u5F3A\u97F3\u6E90\u6765\u81EA\u6D1B\u96EA\u97F3\u4E50\uFF08lx-music\uFF09\u793E\u533A\u811A\u672C\uFF0C\u8D70\u7B2C\u4E09\u65B9\u4E2D\u8F6C\u53D6\u6D41\uFF0C\u4E0D\u53C2\u4E0E\u641C\u7D22\u7ED3\u679C\u3002
          \u8FD4\u56DE\u5730\u5740\u4F1A\u5148\u9A8C\u6D3B\u3001\u5E76\u6309\u6587\u4EF6\u5B9E\u9645\u5927\u5C0F\u6362\u7B97\u771F\u5B9E\u7801\u7387\uFF0C\u6240\u4EE5\u8FD9\u91CC\u6551\u56DE\u6765\u7684\u97F3\u8D28\u6807\u6CE8\u4EE5\u5B9E\u6D4B\u4E3A\u51C6\u3002
        </p>
      </section>`;
    onContent("click", (e) => {
      if (e.target.closest("#src-hifini")) return App.go("/hifini");
      const sw = e.target.closest(".sw");
      if (!sw) return;
      const on = sw.getAttribute("aria-checked") !== "true";
      sw.setAttribute("aria-checked", String(on));
      sw.classList.toggle("on", on);
      if (sw.hasAttribute("data-lx-master")) {
        if (window.APP_BOOT) window.APP_BOOT.settings = __spreadProps(__spreadValues({}, window.APP_BOOT.settings || {}), { lxFallback: on });
        API.settings({ lxFallback: on }).catch(() => {
        });
        return;
      }
      const id = sw.dataset.lx;
      const card = sw.closest(".lx-card");
      if (card) card.classList.toggle("is-off", !on);
      API.lxToggle(id, on).catch(() => {
        sw.setAttribute("aria-checked", String(!on));
        sw.classList.toggle("on", !on);
        if (card) card.classList.toggle("is-off", on);
      });
    });
  }
  return {
    discover,
    charts,
    chartDetail,
    search,
    playlist,
    album,
    liked,
    recent,
    me,
    playlists,
    downloads,
    localPlaylist,
    square,
    sourcePage,
    hifiniPage,
    refreshPlayingRows,
    clearBindings: clearContentBindings,
    LIST_CACHE,
    playFromList,
    songRow
  };
})();

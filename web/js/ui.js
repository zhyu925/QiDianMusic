'use strict';

/** 通用小工具：DOM、格式化、提示 */
const U = (() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function h(html) {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** 播放量：14.0万 / 1.2亿 */
  function count(n) {
    const v = Number(n) || 0;
    if (v >= 1e8) return (v / 1e8).toFixed(1) + '亿';
    if (v >= 1e4) return (v / 1e4).toFixed(1) + '万';
    return String(v);
  }

  function duration(sec) {
    const v = Math.max(0, Math.round(Number(sec) || 0));
    const m = Math.floor(v / 60);
    const s = v % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function clock(sec) {
    const v = Math.max(0, Number(sec) || 0);
    return duration(v);
  }

  const SOURCE_COLOR = {
    netease: '#e8493c',
    qq: '#31c27c',
    kugou: '#2ba3ff',
    kuwo: '#ffb100',
    migu: '#00b8e6',
    qianqian: '#2e6be6',
    bilibili: '#fb7299',
    hifini: '#3ddc97',
  };

  function cover(url, source) {
    if (!url) return '';
    return API.imgUrl(url, source);
  }

  const ICONS = {
    play: '#i-play',
    more: '#i-more',
    plus: '#i-plus',
    heart: '#i-heart',
    download: '#i-download',
    list: '#i-list',
    trash: '#i-trash',
    search: '#i-search',
  };

  function icon(name, cls = '') {
    return `<svg class="ic ${cls}"><use href="${name}"/></svg>`;
  }

  let toastTimer = null;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  /** 轻量右键/更多菜单 */
  let menuEl = null;
  let menuBound = false;
  function menu(x, y, items) {
    closeMenu();
    const m = document.createElement('div');
    m.className = 'ctx-menu';
    m.id = 'ctx-menu';
    m.innerHTML = items
      .map((it, i) =>
        it.sep
          ? '<div class="ctx-sep"></div>'
          : `<button data-i="${i}" class="${it.danger ? 'is-danger' : ''}">${it.icon ? icon(it.icon) : ''}<span>${esc(it.label)}</span></button>`
      )
      .join('');
    document.body.appendChild(m);
    menuEl = m;
    const rect = m.getBoundingClientRect();
    m.style.left = Math.min(x, innerWidth - rect.width - 10) + 'px';
    m.style.top = Math.min(y, innerHeight - rect.height - 10) + 'px';
    m.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const it = items[Number(btn.dataset.i)];
      closeMenu();
      it && it.onClick && it.onClick();
    });
    // 只在捕获阶段挂一个常驻监听：它比触发按钮的 click 先跑，
    // 所以「点另一个 … 打开新菜单」不会把刚建好的菜单一起关掉
    if (!menuBound) {
      menuBound = true;
      document.addEventListener(
        'pointerdown',
        (ev) => {
          if (!menuEl) return;
          if (menuEl.contains(ev.target)) return; // 点菜单项，菜单自己收
          closeMenu();
        },
        true
      );
    }
  }
  function closeMenu() {
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
    }
    const old = document.getElementById('ctx-menu');
    if (old) old.remove();
  }

  return { $, $$, h, esc, count, duration, clock, cover, icon, toast, menu, closeMenu, SOURCE_COLOR };
})();

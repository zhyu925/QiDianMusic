'use strict';

/**
 * 轻量弹窗：输入框 / 确认框。
 *
 * 为什么不用原生 prompt / confirm —— Electron 里 window.prompt 是被禁用的
 * （返回 null，控制台报 "prompt() is and will not be supported"），
 * 结果就是「按钮点了没反应」。所有需要用户输入的地方统一走这里。
 *
 * Dialog.ask({...})  → Promise<string|null>  取消返回 null
 * Dialog.confirm({...}) → Promise<boolean>
 */
const Dialog = (() => {
  let cur = null; // { root, resolve, submit }
  const MAX_NAME = 40;
  // 这些字符做目录名会出事：/ 建出多级目录、: * ? 在部分文件系统非法
  const BAD_NAME = /[\\/:*?"<>|]/;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function close(result) {
    if (!cur) return;
    const { root, resolve } = cur;
    cur = null;
    document.removeEventListener('keydown', onKey, true);
    root.classList.add('dlg-out');
    // 退场动画期间这层遮罩还在，必须让它不再吃点击，
    // 否则用户手快时点到的可能是已经作废的弹窗
    root.style.pointerEvents = 'none';
    const done = () => root.remove();
    setTimeout(done, 120);
    resolve(result);
  }

  function onKey(e) {
    if (!cur) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(cur.mode === 'confirm' ? false : null);
    } else if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      cur.submit();
    }
  }

  /** 名称合法性：返回错误文案，通过则返回 '' */
  function checkName(name, existing) {
    const v = String(name == null ? '' : name).trim();
    if (!v) return '名称不能为空';
    if (v.length > MAX_NAME) return `名称最多 ${MAX_NAME} 个字`;
    if (BAD_NAME.test(v)) return '不能包含 \\ / : * ? " < > | 这些字符';
    if (Array.isArray(existing) && existing.some((x) => String(x).trim() === v)) return '已有同名项';
    return '';
  }

  function open(opts) {
    const {
      mode = 'input',
      title = '',
      label = '',
      message = '',
      value = '',
      placeholder = '',
      okText = '确定',
      cancelText = '取消',
      danger = false,
      maxlength = MAX_NAME,
      validate = null,
      selectAll = true,
    } = opts || {};

    if (cur) close(null);
    // 上一个弹窗可能还在 120ms 退场动画里，先清干净：
    // 否则页面上会同时存在两层遮罩，查询和点击都可能落到作废的那层上
    document.querySelectorAll('.dlg-mask.dlg-out').forEach((el) => el.remove());

    return new Promise((resolve) => {
      const root = document.createElement('div');
      root.className = 'dlg-mask';
      root.innerHTML = `
        <div class="dlg ${mode === 'confirm' ? 'dlg-confirm' : ''}" role="dialog" aria-modal="true">
          ${title ? `<div class="dlg-title">${esc(title)}</div>` : ''}
          <div class="dlg-body">
            ${message ? `<div class="dlg-msg">${esc(message)}</div>` : ''}
            ${
              mode === 'input'
                ? `${label ? `<div class="dlg-label">${esc(label)}</div>` : ''}
                   <input class="dlg-input" type="text" maxlength="${maxlength}"
                     value="${esc(value)}" placeholder="${esc(placeholder)}" spellcheck="false" autocomplete="off">`
                : ''
            }
            <div class="dlg-err"></div>
          </div>
          <div class="dlg-foot">
            <button class="dlg-btn" data-dlg="cancel">${esc(cancelText)}</button>
            <button class="dlg-btn dlg-ok ${danger ? 'is-danger' : ''}" data-dlg="ok">${esc(okText)}</button>
          </div>
        </div>`;

      document.body.appendChild(root);
      const input = root.querySelector('.dlg-input');
      const errEl = root.querySelector('.dlg-err');

      const submit = () => {
        if (mode !== 'input') return close(true);
        const v = input ? input.value : '';
        const err = validate ? validate(v) : checkName(v);
        if (err) {
          errEl.textContent = err;
          root.querySelector('.dlg').classList.remove('dlg-shake');
          // reflow 后再加，确保动画能重放
          void root.offsetWidth;
          root.querySelector('.dlg').classList.add('dlg-shake');
          input && input.focus();
          return;
        }
        close(String(v).trim());
      };

      cur = { root, resolve, submit, mode };

      root.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-dlg]');
        if (btn) {
          if (btn.dataset.dlg === 'ok') submit();
          else close(mode === 'confirm' ? false : null);
          return;
        }
        // 点遮罩空白处 = 取消
        if (e.target === root) close(mode === 'confirm' ? false : null);
      });

      if (input) {
        input.addEventListener('input', () => {
          errEl.textContent = '';
        });
        input.focus();
        // 新建时默认名是占位性质的，全选让用户直接覆盖输入；
        // 重命名时用户多半只想改几个字，光标放末尾更顺手
        if (selectAll) input.select();
        else input.setSelectionRange(input.value.length, input.value.length);
      } else {
        root.querySelector('.dlg-ok').focus();
      }

      document.addEventListener('keydown', onKey, true);
    });
  }

  return {
    ask: (opts) => open({ ...opts, mode: 'input' }),
    confirm: (opts) => open({ ...opts, mode: 'confirm' }),
    checkName,
    close: () => close(null),
    isOpen: () => !!cur,
  };
})();

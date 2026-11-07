/* 通用 UI 工具：图标、toast、模态框、剪贴板、格式化 */

const ICONS = {
  layers:
    '<path d="M12 2 2 7l10 5 10-5-10-5Z"/><path d="m2 12 10 5 10-5"/><path d="m2 17 10 5 10-5"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>',
  filing:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="m8.5 14.5 2 2 4-4"/>',
  police:
    '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m12 8.1 1.13 2.29 2.53.37-1.83 1.78.43 2.52L12 13.87l-2.26 1.19.43-2.52-1.83-1.78 2.53-.37L12 8.1Z"/>',
  tv: '<rect x="2" y="7" width="20" height="13" rx="2"/><path d="m17 2-5 5-5-5"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/>',
  file:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/>',
  settings:
    '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z"/><circle cx="12" cy="12" r="3"/>',
  logout:
    '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  copy:
    '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  check: '<path d="m20 6-11 11-5-5"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  trash:
    '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  download:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  upload:
    '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
  sparkles:
    '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M19 17v4"/><path d="M17 19h4"/>',
  code: '<path d="m16 18 6-6-6-6"/><path d="m8 6-6 6 6 6"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  more:
    '<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/>',
  external:
    '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6"/><path d="M10 14 21 3"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
  refresh:
    '<path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 21v-5h5"/>',
  alert:
    '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  link:
    '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  save:
    '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',
  menu: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/>',
  sun:
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/>',
  monitor:
    '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
  eye:
    '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff:
    '<path d="m3 3 18 18"/><path d="M10.58 10.58a2 2 0 0 0 2.84 2.84"/><path d="M9.88 5.09A10.94 10.94 0 0 1 12 5c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19"/><path d="M6.61 6.61A18.4 18.4 0 0 0 2 12s3.5 7 10 7a10.9 10.9 0 0 0 5.39-1.39"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  edit:
    '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5Z"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  arrowUp: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
  arrowDown: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  globe:
    '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 0 20 15.3 15.3 0 0 1 0-20Z"/>',
  lock:
    '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  unlock:
    '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
  folder:
    '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/>',
  database:
    '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/>',
  play: '<path d="m7 4 13 8-13 8V4Z"/>',
  stop2: '<circle cx="12" cy="12" r="9"/><rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none"/>',
  chart:
    '<path d="M3 3v18h18"/><rect x="7" y="11" width="3" height="6" rx="1"/><rect x="12" y="7" width="3" height="10" rx="1"/><rect x="17" y="4" width="3" height="13" rx="1"/>',
  list: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  scroll:
    '<path d="M8 2h9a2 2 0 0 1 2 2v16a2 2 0 0 0 2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z"/><path d="M8 2a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2"/><path d="M11 8h5"/><path d="M11 12h5"/><path d="M11 16h5"/>',
};

export function icon(name, size = 18, className = '') {
  const content = ICONS[name];
  if (!content) return '';
  return (
    `<svg class="icon ${className}" width="${size}" height="${size}" viewBox="0 0 24 24" ` +
    `fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" ` +
    `stroke-linejoin="round" aria-hidden="true" focusable="false">${content}</svg>`
  );
}

const LOGO_SVG =
  '<svg viewBox="0 0 48 48" width="100%" height="100%" fill="none" aria-hidden="true">' +
  '<defs>' +
  '<linearGradient id="sd-bg" x1="6" y1="3" x2="42" y2="46" gradientUnits="userSpaceOnUse">' +
  '<stop stop-color="#16294b"/><stop offset="1" stop-color="#070c16"/>' +
  '</linearGradient>' +
  '<linearGradient id="sd-top" x1="10" y1="10" x2="38" y2="25" gradientUnits="userSpaceOnUse">' +
  '<stop stop-color="#a9e7ff"/><stop offset=".55" stop-color="#5fa7ff"/><stop offset="1" stop-color="#3d7bf0"/>' +
  '</linearGradient>' +
  '<linearGradient id="sd-mid" x1="9" y1="14" x2="39" y2="30" gradientUnits="userSpaceOnUse">' +
  '<stop stop-color="#4f8ef5"/><stop offset="1" stop-color="#2b55b8"/>' +
  '</linearGradient>' +
  '<linearGradient id="sd-bottom" x1="8" y1="19" x2="40" y2="36" gradientUnits="userSpaceOnUse">' +
  '<stop stop-color="#2c55a8"/><stop offset="1" stop-color="#162f63"/>' +
  '</linearGradient>' +
  '</defs>' +
  '<rect x="1" y="1" width="46" height="46" rx="13" fill="url(#sd-bg)" stroke="#2a4468"/>' +
  '<path d="M24 38 41 28.5 24 19 7 28.5Z" fill="url(#sd-bottom)"/>' +
  '<path d="M24 33 41 23.5 24 14 7 23.5Z" fill="url(#sd-mid)"/>' +
  '<path d="M24 28 41 18.5 24 9 7 18.5Z" fill="url(#sd-top)"/>' +
  '<path d="M24 28 41 18.5 24 9 7 18.5Z" stroke="#c9efff" stroke-opacity=".35" stroke-width=".8"/>' +
  '<circle cx="24" cy="18.5" r="4.2" fill="#081120" fill-opacity=".72"/>' +
  '<circle cx="24" cy="18.5" r="1.5" fill="#eaf7ff"/>' +
  '</svg>';

export function logoMark(size = 38) {
  return `<span class="logo-mark" style="width:${size}px;height:${size}px">${LOGO_SVG}</span>`;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

/* ---------------------------------- toast --------------------------------- */

const TOAST_ICONS = {
  success: 'check',
  error: 'alert',
  warn: 'alert',
  info: 'info',
};

export function toast(message, type = 'info', duration = 3200) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `<span class="toast-icon">${icon(TOAST_ICONS[type] || 'info', 16)}</span><span class="toast-text"></span>`;
  el.querySelector('.toast-text').textContent = String(message);
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const timer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 220);
  }, duration);
  el.addEventListener('click', () => {
    clearTimeout(timer);
    el.classList.remove('show');
    setTimeout(() => el.remove(), 220);
  });
}

/* --------------------------------- 模态框 --------------------------------- */

export function mountModal({
  title,
  subtitle = '',
  bodyHtml = '',
  footerHtml = '',
  width = 540,
  drawer = false,
  trapFocus = false,
  onMount,
  beforeClose,
  onClose,
  closeOnBackdrop = true,
}) {
  // 关闭后把焦点还给触发元素（键盘/读屏器可继续操作）。弹窗内部嵌套弹窗时，
  // 由内层关闭恢复焦点到外层的触发按钮。
  const returnFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const overlay = document.createElement('div');
  // drawer 变体：同一套 ESC / 遮罩关闭逻辑，样式改为从右侧滑出（日志详情用）。
  overlay.className = drawer ? 'modal-overlay drawer' : 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}" style="max-width:${Number(width) || 540}px">
      <div class="modal-head">
        <div class="modal-heading">
          <h2>${escapeHtml(title)}</h2>
          ${subtitle ? `<p>${escapeHtml(subtitle)}</p>` : ''}
        </div>
        <button type="button" class="icon-btn" data-modal-close aria-label="关闭">${icon('x', 18)}</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      ${footerHtml ? `<div class="modal-foot">${footerHtml}</div>` : ''}
    </div>`;

  const el = overlay.querySelector('.modal');
  const bodyEl = overlay.querySelector('.modal-body');
  const footerEl = overlay.querySelector('.modal-foot');

  let closed = false;
  let closing = false;
  const focusableSelector =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  const onKey = (event) => {
    if (closed) return;
    // 只处理最上层弹窗，避免嵌套弹窗（例如预览）一起关闭或抢焦点。
    const overlays = document.querySelectorAll('.modal-overlay');
    const top = overlays[overlays.length - 1];
    if (top && top !== overlay) return;
    if (event.key === 'Escape') {
      close();
      return;
    }
    // 抽屉等需要焦点陷阱的场景显式开启；默认关闭，保持其他弹窗行为不变。
    if (!trapFocus || event.key !== 'Tab') return;
    const nodes = Array.from(el.querySelectorAll(focusableSelector)).filter(
      (node) => node.getClientRects().length > 0
    );
    if (!nodes.length) {
      event.preventDefault();
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
      el.focus();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const activeEl = document.activeElement;
    // 移动端为避免弹出软键盘会把焦点放在弹窗容器本身（tabindex=-1）。
    // 此时正向/反向 Tab 都应进入弹窗内部循环，不能落到背景页面。
    if (activeEl === el) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
    if (!el.contains(activeEl)) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (event.shiftKey && activeEl === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && activeEl === last) {
      event.preventDefault();
      first.focus();
    }
  };
  const close = async (result) => {
    if (closed || closing) return;
    // beforeClose 可返回 false / Promise<false> 取消关闭（例如未保存修改的二次确认）。
    // 默认没有该钩子时行为与旧版完全一致。
    if (typeof beforeClose === 'function') {
      closing = true;
      let allowed = true;
      try {
        allowed = await beforeClose(result);
      } catch {
        allowed = true;
      } finally {
        closing = false;
      }
      if (closed || allowed === false) return;
    }
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    overlay.classList.remove('show');
    setTimeout(() => {
      overlay.remove();
      if (!document.querySelector('.modal-overlay')) {
        document.body.classList.remove('modal-open');
      }
      // 只有焦点没有被更新打开的弹窗接管时才恢复，避免抢走新弹窗焦点。
      const activeEl = document.activeElement;
      const otherModal = activeEl && activeEl.closest ? activeEl.closest('.modal-overlay') : null;
      if (returnFocus && returnFocus.isConnected && (!otherModal || otherModal === overlay)) {
        try {
          returnFocus.focus({ preventScroll: true });
        } catch {
          /* 忽略已移除元素 */
        }
      }
    }, 180);
    if (typeof onClose === 'function') onClose(result);
  };

  overlay.querySelector('[data-modal-close]').addEventListener('click', () => close());
  overlay.addEventListener('mousedown', (event) => {
    if (closeOnBackdrop && event.target === overlay) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.classList.add('modal-open');
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('show'));

  const controller = { overlay, el, bodyEl, footerEl, close };
  if (typeof onMount === 'function') onMount(controller);

  // 移动端不自动聚焦文本输入框：否则弹窗会滚到输入位置并弹出软键盘，
  // 顶部的类型选择等内容会被挤出可视区。此时把焦点移到弹窗容器本身，
  // 保留键盘/读屏器的焦点上下文；确认类弹窗的按钮仍按 data-autofocus 聚焦。
  const explicitFocus = overlay.querySelector('[data-autofocus]') || overlay.querySelector('[autofocus]');
  const mobile = window.matchMedia('(max-width: 900px)').matches;
  const explicitIsText = explicitFocus && explicitFocus.matches('input, textarea, select');
  let focusTarget;
  if (mobile && (!explicitFocus || explicitIsText)) {
    el.setAttribute('tabindex', '-1');
    focusTarget = el;
  } else {
    focusTarget = explicitFocus || overlay.querySelector('input, textarea, select') || overlay.querySelector('.modal-foot .btn');
  }
  if (focusTarget) setTimeout(() => focusTarget.focus({ preventScroll: true }), 50);

  return controller;
}

export function confirmDialog({
  title,
  message,
  confirmText = '确认',
  cancelText = '取消',
  danger = false,
}) {
  return new Promise((resolve) => {
    let confirmed = false;
    const modal = mountModal({
      title,
      bodyHtml: `<p class="modal-text">${escapeHtml(message)}</p>`,
      footerHtml: `
        <button type="button" class="btn ghost" data-cancel>${escapeHtml(cancelText)}</button>
        <button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-confirm data-autofocus>${escapeHtml(confirmText)}</button>`,
      onClose: () => resolve(confirmed),
      width: 440,
    });
    modal.footerEl.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
    modal.footerEl.querySelector('[data-confirm]').addEventListener('click', () => {
      confirmed = true;
      modal.close();
    });
  });
}

/* ------------------------------- 说明帮助层 ------------------------------- */

// 每个触发按钮同时只保留一个说明弹层；再次点击同一按钮即关闭。
const OPEN_HELP = new WeakMap();

/**
 * 「?」说明按钮（1.30.1）：原生 button，可读名称由 .sr-only 文本提供，
 * ? 字形对读屏器隐藏。点击区固定 32×32，样式见 .help-btn。
 */
export function helpButtonHtml(scope, label, options = {}) {
  const name = String(label ?? '');
  const title = options && options.title !== undefined ? String(options.title) : name;
  // 默认 help-<scope>；个别位置（如 AI Token 的 ai-token-help）按 UI 方案覆盖。
  const testid =
    options && options.testid !== undefined ? String(options.testid) : `help-${scope}`;
  return (
    `<button type="button" class="help-btn" data-help-scope="${escapeHtml(scope)}" ` +
    `data-testid="${escapeHtml(testid)}" aria-haspopup="dialog" aria-expanded="false" ` +
    `aria-controls="${escapeHtml(scope)}-help-dialog" title="${escapeHtml(title)}">` +
    `<span class="help-glyph" aria-hidden="true">?</span>` +
    `<span class="sr-only">${escapeHtml(name)}</span>` +
    `</button>`
  );
}

/**
 * 打开静态说明弹层（复用 mountModal）：Esc / 遮罩 / 关闭按钮 / 再次点击触发按钮
 * 均可关闭；打开期间 aria-expanded=true，关闭后复位并移除 aria-controls，
 * 焦点由 mountModal 还给触发按钮。正文不改动 mountModal 既有行为。
 */
export function openHelpDialog({
  trigger,
  title,
  bodyHtml,
  scope,
  width = 520,
  onClose,
}) {
  if (!trigger || !scope) return null;
  const opened = OPEN_HELP.get(trigger);
  if (opened) {
    opened();
    return null;
  }
  // mountModal 关闭时把焦点还给打开前的 activeElement；先确保就是触发按钮。
  if (document.activeElement !== trigger) {
    try {
      trigger.focus({ preventScroll: true });
    } catch {
      /* 忽略不可聚焦的触发元素 */
    }
  }
  const dialogId = `${scope}-help-dialog`;
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', dialogId);

  let modal = null;
  const close = () => {
    if (modal) modal.close();
  };
  modal = mountModal({
    title,
    bodyHtml: `<div class="help-body" data-testid="${escapeHtml(scope)}-help-body">${bodyHtml || ''}</div>`,
    width,
    trapFocus: true,
    onMount(controller) {
      const dialog = controller.el;
      dialog.id = dialogId;
      dialog.setAttribute('data-testid', dialogId);
      dialog.setAttribute('tabindex', '-1');
      // 长正文可滚动时允许键盘聚焦后滚动，关闭按钮始终在滚动区外。
      controller.bodyEl?.setAttribute('tabindex', '0');
      try {
        dialog.focus({ preventScroll: true });
      } catch {
        /* 忽略聚焦异常 */
      }
    },
    onClose() {
      OPEN_HELP.delete(trigger);
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-controls');
      if (typeof onClose === 'function') onClose();
    },
  });
  OPEN_HELP.set(trigger, close);
  return modal;
}

/* --------------------------------- 小工具 --------------------------------- */

export async function copyText(text, { fallback = true } = {}) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(String(text));
      return true;
    }
  } catch {
    /* 回退 */
  }
  // 严格模式：含密钥的文本只允许走系统剪贴板，禁止用隐藏 textarea 兜底，
  // 避免一次性链接/密钥进入 DOM。
  if (fallback === false) return false;
  try {
    const area = document.createElement('textarea');
    area.value = String(text);
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n < 1024 * 1024 * 1024 * 1024) {
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }
  return `${(n / 1024 / 1024 / 1024 / 1024).toFixed(2)} TB`;
}

export function formatDateTime(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function timeAgo(iso) {
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return '';
  const diff = Date.now() - time;
  if (diff < 60 * 1000) return '刚刚';
  const mins = Math.floor(diff / 60 / 1000);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function debounce(fn, delay = 300) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/[-._]+$/, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 64);
}

/* --------------------------------- 主题 ---------------------------------- */

const THEME_KEY = 'subdeck:theme';
const LEGACY_THEME_KEY = 'configdeck:theme';
const THEME_ORDER = ['auto', 'light', 'dark'];
const THEME_LABELS = { auto: '跟随系统', light: '浅色', dark: '深色' };
const THEME_ICONS = { auto: 'monitor', light: 'sun', dark: 'moon' };

export function getThemeMode() {
  try {
    let value = localStorage.getItem(THEME_KEY);
    if (!value) {
      value = localStorage.getItem(LEGACY_THEME_KEY);
      if (value) localStorage.setItem(THEME_KEY, value);
    }
    return THEME_ORDER.includes(value) ? value : 'auto';
  } catch {
    return 'auto';
  }
}

export function cycleTheme() {
  const current = getThemeMode();
  const next = THEME_ORDER[(THEME_ORDER.indexOf(current) + 1) % THEME_ORDER.length];
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    /* 忽略 */
  }
  if (typeof window.__subdeckApplyTheme === 'function') window.__subdeckApplyTheme(next);
  return next;
}

export function themeModeLabel(mode) {
  return THEME_LABELS[mode] || THEME_LABELS.auto;
}

export function themeModeIcon(mode) {
  return THEME_ICONS[mode] || THEME_ICONS.auto;
}

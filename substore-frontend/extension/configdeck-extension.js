/*
 * ConfigDeck extension for Sub-Store Front-End.
 *
 * Sub-Store 是主界面。扩展把 ConfigDeck 的资源、聚合、设置和退出登录
 * 作为原生菜单项插到 Sub-Store 自己的侧栏里；选中后，ConfigDeck 以
 * content-only 模式嵌入同一页面的内容区，不离开 Sub-Store。
 *
 * 这个文件保持独立、无构建依赖，只在上游构建完成后注入 dist。
 */
(function () {
  'use strict';

  if (window.__configdeckExtensionLoaded) return;
  window.__configdeckExtensionLoaded = true;

  var APP_ORIGIN_KEY = 'configdeck:app-origin';
  var params = new URLSearchParams(window.location.search);

  function normalizeOrigin(value) {
    try {
      var url = new URL(value || '', window.location.href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
      return url.origin && url.origin !== window.location.origin ? url.origin : '';
    } catch (error) {
      return '';
    }
  }

  var parentApp = normalizeOrigin(params.get('cd_app'));
  if (!parentApp) {
    try {
      parentApp = normalizeOrigin(localStorage.getItem(APP_ORIGIN_KEY) || '');
    } catch (error) {
      parentApp = '';
    }
  }
  if (parentApp) {
    try {
      localStorage.setItem(APP_ORIGIN_KEY, parentApp);
    } catch (error) {
      /* 隐私模式下忽略 */
    }
  }

  var state = {
    menuOpen: false,
    appOpen: false,
    frameLoaded: false,
    frameReady: false,
    frameBase: '',
    currentHash: '',
    theme: '',
    aiOpen: false,
  };

  var icons = {
    deck:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 21 7.5 12 12 3 7.5 12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/></svg>',
    layers:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 21 7.5 12 12 3 7.5 12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/></svg>',
    globe:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg>',
    settings:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1Z"/></svg>',
    sparkles:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z"/></svg>',
    logout:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 17l5-5-5-5M15 12H3"/><path d="M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5"/></svg>',
    back:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6-6 6 6 6"/><path d="M3 12h18"/></svg>',
    close:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>',
    chevron:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>',
  };

  function parseColor(value) {
    var text = String(value || '').trim();
    var match = text.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (match) return [Number(match[1]), Number(match[2]), Number(match[3])];
    match = text.match(/^#([0-9a-f]{3,8})$/i);
    if (match) {
      var hex = match[1];
      if (hex.length === 3 || hex.length === 4) {
        hex = hex
          .slice(0, 3)
          .split('')
          .map(function (char) {
            return char + char;
          })
          .join('');
      }
      if (hex.length >= 6) {
        return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
      }
    }
    return null;
  }

  function currentTheme() {
    var rgb = null;
    try {
      rgb = parseColor(getComputedStyle(document.documentElement).getPropertyValue('--background-color'));
    } catch (error) {
      rgb = null;
    }
    if (rgb) {
      var luminance = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
      return luminance < 0.5 ? 'dark' : 'light';
    }
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch (error) {
      return 'dark';
    }
  }

  function buildAppUrl(hash) {
    if (!parentApp) return '';
    try {
      var url = new URL(parentApp + '/', window.location.href);
      url.searchParams.set('cd_embed', '1');
      url.searchParams.set('cd_parent', window.location.origin);
      url.searchParams.set('cd_theme', currentTheme());
      url.hash = hash || '#/';
      return url.toString();
    } catch (error) {
      return '';
    }
  }

  /* 去掉 hash 与主题参数后的基地址，用来判断是否只是文档内导航。 */
  function frameBaseOf(value) {
    try {
      var url = new URL(value, window.location.href);
      url.hash = '';
      url.searchParams.delete('cd_theme');
      return url.toString();
    } catch (error) {
      return '';
    }
  }

  /* ------------------------------------------------------------------ */
  /* ConfigDeck 内容面板                                                  */
  /* ------------------------------------------------------------------ */

  var panel = null;
  var frame = null;
  var loading = null;
  var pendingLogout = false;
  var pendingAi = false;

  function ensurePanel() {
    if (panel && document.body.contains(panel)) return;
    panel = document.createElement('div');
    panel.className = 'cd-ext-app-panel';
    panel.setAttribute('data-cd-app-panel', '');
    panel.innerHTML =
      '<div class="cd-ext-app-loading" data-cd-app-loading><span class="cd-ext-spinner"></span><span>正在打开工作台…</span></div>' +
      '<iframe class="cd-ext-app-frame" title="ConfigDeck 工作台" allow="clipboard-read; clipboard-write"></iframe>';
    document.body.appendChild(panel);
    frame = panel.querySelector('iframe');
    loading = panel.querySelector('[data-cd-app-loading]');

    frame.addEventListener('load', function () {
      state.frameLoaded = true;
      loading.classList.add('hidden');
      syncFrameTheme();
    });
  }

  function layoutPanel() {
    if (!panel) return;
    if (window.innerWidth < 768) {
      var tabbar = document.querySelector('.tab-bar-wrapper .tabbar');
      var bottom = 0;
      if (tabbar) {
        var tabRect = tabbar.getBoundingClientRect();
        bottom = Math.max(0, Math.round(window.innerHeight - tabRect.top));
      }
      panel.style.left = '0px';
      panel.style.top = '0px';
      panel.style.right = '0px';
      panel.style.bottom = bottom + 'px';
      return;
    }
    var sidebar = document.querySelector('.side-bar-wrapper');
    var left = 0;
    if (sidebar) {
      var sideRect = sidebar.getBoundingClientRect();
      if (sideRect.width > 0) left = Math.round(sideRect.right + 12);
    }
    panel.style.left = Math.max(0, left) + 'px';
    panel.style.top = '0px';
    panel.style.right = '0px';
    panel.style.bottom = '0px';
  }

  function syncFrameTheme() {
    if (!frame || !state.frameLoaded || !parentApp) return;
    try {
      frame.contentWindow.postMessage({ type: 'configdeck:theme', theme: currentTheme() }, parentApp);
    } catch (error) {
      /* 忽略 */
    }
  }

  function markActive(hash) {
    document.querySelectorAll('[data-cd-app-item]').forEach(function (item) {
      var isAi = item.getAttribute('data-cd-action') === 'ai';
      var active = isAi
        ? state.aiOpen
        : Boolean(hash) && !state.aiOpen && item.getAttribute('data-cd-app') === hash;
      item.classList.toggle('active', active);
    });
    document.querySelectorAll('[data-cd-sheet-item]').forEach(function (item) {
      item.classList.toggle('cd-ext-current', Boolean(hash) && item.getAttribute('data-cd-app') === hash);
    });
  }

  function openApp(hash) {
    if (!parentApp) return;
    var next = buildAppUrl(hash);
    if (!next) return;
    closeMenu();
    ensurePanel();

    // 从侧栏切换到其它工作台页面时，先收起覆盖在内容区上的 AI 全屏界面。
    if (state.appOpen && state.aiOpen) {
      sendCloseAi();
      state.aiOpen = false;
    }

    /*
     * 只在 iframe 真正整页加载时重置握手状态。仅切换 hash 属于同文档
     * 导航，不会再触发 load / ready；若此时重置，退出登录会一直等不到
     * ready，同时 loading 遮罩也会一直留在面板上。
     */
    var base = frameBaseOf(next);
    var sameDocument = Boolean(state.frameBase) && state.frameBase === base && Boolean(frame.src);
    if (sameDocument) {
      // 同文档导航只改 hash，避免主题参数变化把整页重新加载。
      try {
        var current = new URL(frame.src);
        current.hash = hash || '#/';
        next = current.toString();
      } catch (error) {
        sameDocument = false;
      }
    }

    state.appOpen = true;
    state.currentHash = hash;
    if (!sameDocument) {
      state.frameBase = base;
      state.frameLoaded = false;
      state.frameReady = false;
      loading.classList.remove('hidden');
    }
    document.documentElement.classList.add('cd-ext-app-open');
    frame.src = next;
    markActive(hash);
    layoutPanel();
  }

  function closeApp() {
    if (!state.appOpen) return;
    if (state.aiOpen) {
      sendCloseAi();
      state.aiOpen = false;
    }
    state.appOpen = false;
    state.currentHash = '';
    document.documentElement.classList.remove('cd-ext-app-open');
    markActive('');
  }

  function sendLogout() {
    if (!frame || !parentApp) return;
    try {
      frame.contentWindow.postMessage({ type: 'configdeck:logout' }, parentApp);
    } catch (error) {
      /* 忽略 */
    }
  }

  function requestLogout() {
    closeMenu();
    if (!parentApp) return;
    if (frame && state.frameReady) {
      sendLogout();
      return;
    }
    pendingLogout = true;
    if (!state.appOpen) openApp('#/settings');
  }

  function sendAi() {
    if (!frame || !parentApp) return;
    try {
      frame.contentWindow.postMessage({ type: 'configdeck:ai' }, parentApp);
    } catch (error) {
      /* 忽略 */
    }
  }

  function sendCloseAi() {
    if (!frame || !parentApp) return;
    try {
      frame.contentWindow.postMessage({ type: 'configdeck:close-ai' }, parentApp);
    } catch (error) {
      /* 忽略 */
    }
  }

  /* 打开 ConfigDeck 的全屏 AI 界面；未就绪时等 ready 后再发。 */
  function requestAi() {
    closeMenu();
    if (!parentApp) return;
    state.aiOpen = true;
    markActive(state.currentHash);
    if (frame && state.frameReady) {
      if (!state.appOpen) openApp('#/');
      sendAi();
      return;
    }
    pendingAi = true;
    if (!state.appOpen) openApp('#/');
  }

  /* ------------------------------------------------------------------ */
  /* 原生侧栏菜单                                                        */
  /* ------------------------------------------------------------------ */

  function nativeItem(attribute, value, iconName, label) {
    return (
      '<div class="menu-item cd-ext-app-item" ' +
      attribute +
      '="' +
      value +
      '" data-cd-app-item role="button" tabindex="0">' +
      '<span class="icon-container">' +
      icons[iconName] +
      '</span>' +
      '<span class="label">' +
      label +
      '</span>' +
      '</div>'
    );
  }

  function buildAppMenu() {
    var group = document.createElement('div');
    group.className = 'cd-ext-app-group';
    group.setAttribute('data-cd-ext', '');
    group.innerHTML =
      '<div class="cd-ext-app-divider"></div>' +
      '<div class="cd-ext-app-section">工作台</div>' +
      nativeItem('data-cd-app', '#/', 'layers', '资源列表') +
      nativeItem('data-cd-app', '#/aggregates', 'globe', '聚合配置') +
      nativeItem('data-cd-action', 'ai', 'sparkles', 'AI 助手') +
      nativeItem('data-cd-app', '#/settings', 'settings', '设置') +
      '<div class="cd-ext-app-divider"></div>' +
      nativeItem('data-cd-action', 'logout', 'logout', '退出登录');
    return group;
  }

  function ensureSidebar() {
    if (!parentApp) return;
    var menu = document.querySelector('.side-bar-wrapper .menu-items');
    if (!menu || menu.querySelector('[data-cd-ext]')) return;
    var items = menu.querySelectorAll('.menu-item');
    var last = items.length ? items[items.length - 1] : null;
    var group = buildAppMenu();
    if (last && last.nextSibling) menu.insertBefore(group, last.nextSibling);
    else menu.appendChild(group);
    markActive(state.currentHash);
  }

  /* ------------------------------------------------------------------ */
  /* 移动端「工作台」入口与弹层                                           */
  /* ------------------------------------------------------------------ */

  function buildTab() {
    var tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'cd-ext-tab';
    tab.setAttribute('data-cd-ext-tab', '');
    tab.setAttribute('data-cd-open-menu', '');
    tab.setAttribute('aria-label', '打开 ConfigDeck 工作台菜单');
    tab.innerHTML = icons.deck + '<span>工作台</span>';
    return tab;
  }

  function ensureTabbar() {
    if (!parentApp) return;
    var tabbar = document.querySelector('.tab-bar-wrapper .tabbar');
    if (!tabbar || tabbar.querySelector('[data-cd-ext-tab]')) return;
    tabbar.appendChild(buildTab());
  }

  function sheetItem(attrs, iconName, label) {
    return (
      '<button type="button" class="cd-ext-menu-item" ' +
      attrs +
      '>' +
      '<span class="cd-ext-menu-icon">' +
      icons[iconName] +
      '</span>' +
      '<span class="cd-ext-menu-text">' +
      label +
      '</span>' +
      '<span class="cd-ext-menu-arrow">' +
      icons.chevron +
      '</span>' +
      '</button>'
    );
  }

  function buildSheet() {
    var wrap = document.createElement('div');
    wrap.className = 'cd-ext-sheet-wrap';
    wrap.setAttribute('data-cd-ext-sheet', '');
    wrap.innerHTML =
      '<div class="cd-ext-scrim" data-cd-close></div>' +
      '<div class="cd-ext-sheet" role="dialog" aria-modal="true" aria-label="ConfigDeck 工作台菜单">' +
      '<div class="cd-ext-sheet-grip" aria-hidden="true"></div>' +
      '<div class="cd-ext-sheet-head">' +
      '<span class="cd-ext-brand">' +
      icons.deck +
      '</span>' +
      '<div class="cd-ext-brand-text"><strong>ConfigDeck</strong><span>配置工作台</span></div>' +
      '<button type="button" class="cd-ext-close" data-cd-close aria-label="关闭菜单">' +
      icons.close +
      '</button>' +
      '</div>' +
      '<div class="cd-ext-menu-group">' +
      sheetItem('data-cd-app="#/" data-cd-sheet-item', 'layers', '资源列表') +
      sheetItem('data-cd-app="#/aggregates" data-cd-sheet-item', 'globe', '聚合配置') +
      sheetItem('data-cd-action="ai"', 'sparkles', 'AI 助手') +
      sheetItem('data-cd-app="#/settings" data-cd-sheet-item', 'settings', '设置') +
      '</div>' +
      '<div class="cd-ext-menu-sep"></div>' +
      '<div class="cd-ext-menu-group">' +
      '<button type="button" class="cd-ext-menu-item" data-cd-action="close-app">' +
      '<span class="cd-ext-menu-icon">' +
      icons.back +
      '</span>' +
      '<span class="cd-ext-menu-text">返回 Sub-Store</span>' +
      '</button>' +
      '<button type="button" class="cd-ext-menu-item cd-ext-danger" data-cd-action="logout">' +
      '<span class="cd-ext-menu-icon">' +
      icons.logout +
      '</span>' +
      '<span class="cd-ext-menu-text">退出登录</span>' +
      '</button>' +
      '</div>' +
      '<div class="cd-ext-sheet-foot"><span>资源、聚合与设置会直接打开在 Sub-Store 内容区，不会离开当前页面。</span></div>' +
      '</div>';
    return wrap;
  }

  var sheet = null;

  function openMenu() {
    if (!sheet) return;
    state.menuOpen = true;
    sheet.classList.add('open');
    document.documentElement.classList.add('cd-ext-sheet-open');
    markActive(state.currentHash);
  }

  function closeMenu() {
    if (!sheet) return;
    state.menuOpen = false;
    sheet.classList.remove('open');
    document.documentElement.classList.remove('cd-ext-sheet-open');
  }

  function ensureSheet() {
    if (!parentApp) return;
    if (sheet && document.body.contains(sheet)) return;
    sheet = buildSheet();
    document.body.appendChild(sheet);
    markActive(state.currentHash);
  }

  /* ------------------------------------------------------------------ */
  /* 事件                                                                */
  /* ------------------------------------------------------------------ */

  function activate(target) {
    var hash = target.getAttribute('data-cd-app');
    if (hash) {
      openApp(hash);
      return true;
    }
    var action = target.getAttribute('data-cd-action');
    if (action === 'close-app') {
      closeApp();
      closeMenu();
      return true;
    }
    if (action === 'ai') {
      requestAi();
      return true;
    }
    if (action === 'logout') {
      requestLogout();
      return true;
    }
    return false;
  }

  function onDocumentClick(event) {
    var target = event.target instanceof Element
      ? event.target.closest('[data-cd-app], [data-cd-action], [data-cd-close], [data-cd-open-menu]')
      : null;

    if (!target) {
      var original = event.target instanceof Element
        ? event.target.closest('.side-bar-wrapper .menu-item, .tab-bar-wrapper .tabbar-item')
        : null;
      if (original && state.appOpen) closeApp();
      return;
    }

    if (target.hasAttribute('data-cd-close')) {
      closeMenu();
      return;
    }
    if (target.hasAttribute('data-cd-open-menu')) {
      openMenu();
      return;
    }
    if (activate(target)) {
      event.preventDefault();
    }
  }

  function onKeydown(event) {
    if (event.key === 'Escape') {
      if (state.menuOpen) {
        event.preventDefault();
        closeMenu();
        return;
      }
      if (state.appOpen) {
        event.preventDefault();
        closeApp();
      }
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof Element) {
      var target = event.target.closest('[data-cd-app], [data-cd-action]');
      if (target && activate(target)) event.preventDefault();
    }
  }

  function onMessage(event) {
    if (!parentApp || event.origin !== parentApp) return;
    var data = event.data;
    if (!data || typeof data.type !== 'string') return;
    if (data.type === 'configdeck:ready') {
      state.frameLoaded = true;
      state.frameReady = true;
      if (loading) loading.classList.add('hidden');
      syncFrameTheme();
      if (pendingLogout) {
        pendingLogout = false;
        pendingAi = false;
        sendLogout();
        return;
      }
      if (pendingAi) {
        pendingAi = false;
        sendAi();
      }
      return;
    }
    if (data.type === 'configdeck:ai-open') {
      state.aiOpen = true;
      markActive(state.currentHash);
      return;
    }
    if (data.type === 'configdeck:ai-closed') {
      state.aiOpen = false;
      markActive(state.currentHash);
      return;
    }
    if (data.type === 'configdeck:logged-out') {
      window.location.href = parentApp + '/#/login';
    }
  }

  /* ------------------------------------------------------------------ */
  /* 挂载                                                                */
  /* ------------------------------------------------------------------ */

  var observedSidebar = null;
  var observedTabbar = null;
  var resizeObserver = window.ResizeObserver
    ? new ResizeObserver(function () {
        if (state.appOpen) layoutPanel();
      })
    : null;

  function observeLayoutTargets() {
    if (!resizeObserver) return;
    var sidebar = document.querySelector('.side-bar-wrapper');
    if (sidebar && sidebar !== observedSidebar) {
      if (observedSidebar) resizeObserver.unobserve(observedSidebar);
      resizeObserver.observe(sidebar);
      observedSidebar = sidebar;
    }
    var tabbar = document.querySelector('.tab-bar-wrapper .tabbar');
    if (tabbar && tabbar !== observedTabbar) {
      if (observedTabbar) resizeObserver.unobserve(observedTabbar);
      resizeObserver.observe(tabbar);
      observedTabbar = tabbar;
    }
  }

  function ensureAll() {
    ensureSidebar();
    ensureTabbar();
    ensureSheet();
    observeLayoutTargets();
    if (state.appOpen) layoutPanel();
  }

  var scheduled = false;
  function scheduleEnsure() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(function () {
      scheduled = false;
      ensureAll();
    });
  }

  function mount() {
    state.theme = currentTheme();
    ensureAll();
    document.addEventListener('click', onDocumentClick);
    document.addEventListener('keydown', onKeydown);
    window.addEventListener('message', onMessage);
    window.addEventListener('resize', layoutPanel);

    new MutationObserver(scheduleEnsure).observe(document.body, { childList: true, subtree: true });

    // Sub-Store 切换明暗主题时会改写 html 上的 CSS 变量。
    new MutationObserver(function () {
      var theme = currentTheme();
      if (theme === state.theme) return;
      state.theme = theme;
      syncFrameTheme();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });

    if (resizeObserver) observeLayoutTargets();
    setInterval(ensureAll, 2000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
})();

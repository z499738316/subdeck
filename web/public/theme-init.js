/* 首屏主题初始化：外部脚本（CSP script-src 'self'），在 CSS 绘制前设置 data-theme。 */
(function () {
  try {
    var legacy = localStorage.getItem('configdeck:theme');
    if (legacy === 'light' || legacy === 'dark' || legacy === 'auto' || legacy === 'system') {
      var migrated = legacy === 'auto' ? 'system' : legacy;
      localStorage.setItem('subdeck:theme', migrated);
      localStorage.removeItem('configdeck:theme');
    }
    var saved = localStorage.getItem('subdeck:theme');
    var mode = saved === 'light' || saved === 'dark' ? saved : 'system';
    var resolved =
      mode === 'system'
        ? window.matchMedia('(prefers-color-scheme: light)').matches
          ? 'light'
          : 'dark'
        : mode;
    var root = document.documentElement;
    root.setAttribute('data-theme', resolved);
    root.setAttribute('data-theme-mode', mode);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'light' ? '#f2f3ed' : '#0a0c0b');
  } catch {
    document.documentElement.setAttribute('data-theme', 'dark');
    document.documentElement.setAttribute('data-theme-mode', 'system');
  }
})();

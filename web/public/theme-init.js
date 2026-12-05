/* 首屏主题初始化：外部脚本（CSP script-src 'self'），在 CSS 绘制前设置 data-theme。 */
(function () {
  function normalize(value) {
    return value === 'light' || value === 'dark' ? value : 'auto';
  }

  var mode = 'auto';
  try {
    var saved = localStorage.getItem('subdeck:theme');
    if (saved !== null) mode = normalize(saved);
  } catch {
    mode = 'auto';
  }

  var resolved =
    mode === 'auto'
      ? window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : mode;
  var root = document.documentElement;
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-theme-mode', mode);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', resolved === 'light' ? '#dbe8f2' : '#0a1220');
  }
})();

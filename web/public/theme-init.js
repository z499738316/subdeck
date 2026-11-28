/* 首屏主题初始化：外部脚本（CSP script-src 'self'），在 CSS 绘制前设置 data-theme。 */
(function () {
  function normalize(value) {
    if (value === 'light' || value === 'dark') return value;
    // 已删除的霓虹主题直接回落深色，不保留兼容分支。
    if (value === 'neon') return 'dark';
    return 'auto';
  }

  var mode = 'auto';
  try {
    var legacy = localStorage.getItem('configdeck:theme');
    if (legacy !== null) {
      localStorage.setItem('subdeck:theme', normalize(legacy));
      localStorage.removeItem('configdeck:theme');
    }
    var saved = localStorage.getItem('subdeck:theme');
    if (saved !== null) {
      mode = normalize(saved);
      // neon / system / 未知值统一回写，保证存储值与 data-theme-mode 一致。
      if (saved !== mode) localStorage.setItem('subdeck:theme', mode);
    }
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
    meta.setAttribute('content', resolved === 'light' ? '#dbe8f2' : '#050913');
  }
})();

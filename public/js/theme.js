/* 在首屏渲染前应用主题，避免闪烁 */
(function () {
  var KEY = 'subdeck:theme';
  var LEGACY_KEY = 'configdeck:theme';

  function readMode() {
    try {
      var value = localStorage.getItem(KEY);
      if (!value) {
        value = localStorage.getItem(LEGACY_KEY);
        if (value) localStorage.setItem(KEY, value);
      }
      return value || 'auto';
    } catch (e) {
      return 'auto';
    }
  }

  function resolve(mode) {
    if (mode === 'light' || mode === 'dark') return mode;
    try {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch (e) {
      return 'dark';
    }
  }

  function apply(mode) {
    var resolved = resolve(mode);
    var root = document.documentElement;
    root.setAttribute('data-theme', resolved);
    root.setAttribute('data-theme-mode', mode);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'light' ? '#f3f6fa' : '#080b10');
  }

  apply(readMode());

  try {
    var mq = window.matchMedia('(prefers-color-scheme: light)');
    var onChange = function () {
      if (readMode() === 'auto') apply('auto');
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  } catch (e) {
    /* 忽略 */
  }

  window.__subdeckApplyTheme = apply;
})();

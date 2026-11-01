/* 在首屏渲染前应用主题，避免闪烁 */
(function () {
  var KEY = 'configdeck:theme';
  var params = new URLSearchParams(window.location.search);
  var embedded = params.get('cd_embed') === '1';
  var requested = params.get('cd_theme');

  if (embedded) document.documentElement.classList.add('cd-embed-substore');

  function readMode() {
    try {
      return localStorage.getItem(KEY) || 'auto';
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

  apply(requested === 'light' || requested === 'dark' ? requested : readMode());

  // 嵌在 Sub-Store 中时，父页面会通过 postMessage 同步主题。
  // Referrer-Policy 是 no-referrer，父页面 origin 由扩展通过 cd_parent 传入。
  var parentOrigin = '';
  if (embedded) {
    var explicitParent = params.get('cd_parent');
    if (explicitParent) {
      try {
        var parentUrl = new URL(explicitParent);
        if (parentUrl.protocol === 'http:' || parentUrl.protocol === 'https:') {
          parentOrigin = parentUrl.origin;
        }
      } catch (e) {
        parentOrigin = '';
      }
    }
    if (!parentOrigin) {
      try {
        parentOrigin = document.referrer ? new URL(document.referrer).origin : '';
      } catch (e) {
        parentOrigin = '';
      }
    }
  }
  if (embedded && parentOrigin) {
    window.addEventListener('message', function (event) {
      if (event.origin !== parentOrigin) return;
      var data = event.data;
      if (!data || data.type !== 'configdeck:theme') return;
      if (data.theme === 'light' || data.theme === 'dark') apply(data.theme);
    });
  }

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

  window.__configdeckApplyTheme = apply;
})();

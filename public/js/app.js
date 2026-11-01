import { api } from './api.js';
import {
  icon,
  logoMark,
  escapeHtml,
  toast,
  mountModal,
  confirmDialog,
  copyText,
  formatBytes,
  timeAgo,
  debounce,
  slugify,
  getThemeMode,
  cycleTheme,
  themeModeLabel,
  themeModeIcon,
} from './ui.js';
import { openAiAssistant, closeActiveAiAssistant } from './ai.js';

/* ------------------------------------------------------------------ */
/* 常量                                                                 */
/* ------------------------------------------------------------------ */

const KIND_UI = {
  mihomo_rules: {
    label: 'Nikki 规则集',
    short: '规则集',
    desc: 'mihomo / Clash rule-provider 规则列表',
    icon: 'shield',
    theme: 'mihomo',
    ext: 'list',
  },
  tvbox_json: {
    label: '影视仓源',
    short: '影视仓',
    desc: 'TVBox / 影视仓 JSON 订阅配置',
    icon: 'tv',
    theme: 'tvbox',
    ext: 'json',
  },
  raw: {
    label: '通用文件',
    short: '通用',
    desc: '任意文本、YAML 或 JSON 内容',
    icon: 'file',
    theme: 'raw',
    ext: 'txt',
  },
};

const PUBLIC_PATH = {
  mihomo_rules: (slug) => `/rules/${slug}.list`,
  tvbox_json: (slug) => `/tvbox/${slug}.json`,
  raw: (slug) => `/raw/${slug}.txt`,
};

const AGG_GROUPS = {
  proxy: '🚀 节点选择',
  auto: '♻️ 自动选择',
  direct: '🎯 全球直连',
  match: '🐟 漏网之鱼',
};

const AGG_POLICIES = [
  AGG_GROUPS.proxy,
  AGG_GROUPS.auto,
  AGG_GROUPS.direct,
  'DIRECT',
  'REJECT',
];

const AGG_DEFAULT_OPTIONS = {
  mixedPort: 7890,
  allowLan: false,
  ipv6: true,
  dns: 'fake-ip',
};

const TEMPLATES = {
  mihomo_rules: `# Nikki / mihomo 规则集
# 每行一条规则，以 # 开头的是注释
# 示例：
# DOMAIN-SUFFIX,google.com,PROXY
# DOMAIN-KEYWORD,netflix,PROXY
# IP-CIDR,192.168.0.0/16,DIRECT,no-resolve
`,
  tvbox_json: `{
  "sites": [
    {
      "key": "example",
      "name": "示例站点",
      "type": 3,
      "api": "https://example.com/api.php/provide/vod",
      "searchable": 1,
      "quickSearch": 1,
      "filterable": 1
    }
  ],
  "lives": [],
  "spider": "",
  "wallpaper": ""
}
`,
  raw: '',
};

/* ------------------------------------------------------------------ */
/* 全局状态                                                             */
/* ------------------------------------------------------------------ */

const state = {
  me: null,
  settings: null,
  resources: [],
  aggregates: [],
  filter: 'all',
  search: '',
  route: null,
  leaveGuard: null,
};

let version = '1.4.0';
let cleanups = [];
let lastHash = '';
let skipGuard = false;

// Sub-Store 通过 cd_embed=1 把 ConfigDeck 作为内容面板嵌入。
const embedParams = new URLSearchParams(location.search);
const embeddedInSubStore = embedParams.get('cd_embed') === '1';
let embedParentOrigin = '';
if (embeddedInSubStore) {
  // Referrer-Policy 是 no-referrer，不能依赖 document.referrer。
  const explicitParent = embedParams.get('cd_parent');
  if (explicitParent) {
    try {
      const parentUrl = new URL(explicitParent);
      if (parentUrl.protocol === 'http:' || parentUrl.protocol === 'https:') {
        embedParentOrigin = parentUrl.origin;
      }
    } catch {
      embedParentOrigin = '';
    }
  }
  if (!embedParentOrigin) {
    try {
      embedParentOrigin = document.referrer ? new URL(document.referrer).origin : '';
    } catch {
      embedParentOrigin = '';
    }
  }
}

function registerCleanup(fn) {
  cleanups.push(fn);
}

function runCleanups() {
  for (const fn of cleanups) {
    try {
      fn();
    } catch {
      /* 忽略清理错误 */
    }
  }
  cleanups = [];
  state.leaveGuard = null;
}

function notifyEmbeddedLoggedOut() {
  if (!embeddedInSubStore || !embedParentOrigin) return;
  try {
    window.parent.postMessage({ type: 'configdeck:logged-out' }, embedParentOrigin);
  } catch {
    /* 父页面可能已关闭 */
  }
}

function handleSessionExpired() {
  state.me = { ...(state.me || {}), authenticated: false };
  state.settings = null;
  state.resources = [];
  state.aggregates = [];
  toast('登录已失效，请重新登录', 'warn');
  render();
  notifyEmbeddedLoggedOut();
}

async function performLogout() {
  if (state.leaveGuard && !state.leaveGuard()) return;
  try {
    await api.logout();
  } catch {
    /* 忽略网络错误，本地仍然退出 */
  }
  state.me = { ...(state.me || {}), authenticated: false };
  state.settings = null;
  state.resources = [];
  state.aggregates = [];
  history.replaceState(null, '', '#/login');
  render();
  toast('已退出登录', 'success');
  notifyEmbeddedLoggedOut();
}

function aiIsConfigured() {
  return Boolean(state.settings && state.settings.aiApiKeySet);
}

function publicPathFor(resource) {
  const builder = PUBLIC_PATH[resource.kind];
  return builder ? builder(resource.slug) : `/raw/${resource.slug}.txt`;
}

function resourceUrl(resource) {
  const base = ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(/\/+$/, '');
  const token = resource.accessToken ? `?token=${encodeURIComponent(resource.accessToken)}` : '';
  return `${base}${publicPathFor(resource)}${token}`;
}

function syncResourceToState(resource) {
  const index = state.resources.findIndex((item) => item.id === resource.id);
  if (index >= 0) state.resources[index] = resource;
  else state.resources.unshift(resource);
}

function notifyEmbedAi(type) {
  if (!embeddedInSubStore || !embedParentOrigin) return;
  try {
    window.parent.postMessage({ type }, embedParentOrigin);
  } catch {
    /* 父页面可能已关闭 */
  }
}

/* 统一打开 AI 全屏界面，并把开合状态同步给 Sub-Store 侧栏。 */
function openAiAssistantBridged(options = {}) {
  const assistant = openAiAssistant({
    ...options,
    onClose: () => {
      notifyEmbedAi('configdeck:ai-closed');
      if (typeof options.onClose === 'function') options.onClose();
    },
  });
  notifyEmbedAi('configdeck:ai-open');
  return assistant;
}

/* 工作台「AI 助手」菜单：在任意页面打开全局 AI 创建对话。 */
function openGlobalAiCreate() {
  openAiAssistantBridged({
    mode: 'create',
    aiConfigured: aiIsConfigured(),
    onCreated: (resource) => {
      syncResourceToState(resource);
      go(`#/r/${resource.id}`);
    },
  });
}

async function copyResourceLink(resource) {
  const ok = await copyText(resourceUrl(resource));
  if (ok) toast('订阅链接已复制', 'success');
  else toast('复制失败，请手动复制：' + resourceUrl(resource), 'error', 6000);
}

/* ------------------------------------------------------------------ */
/* 启动与路由                                                           */
/* ------------------------------------------------------------------ */

async function boot() {
  try {
    state.me = await api.me();
  } catch {
    state.me = { authenticated: false, initialized: true, version: '1.4.0' };
  }
  version = state.me.version || version;

  // 已登录时，Sub-Store 就是主界面：顶层访问 ConfigDeck 直接进入嵌入页。
  // iframe 内部（cd_embed=1）必须留在 ConfigDeck，不能重定向。
  if (state.me.authenticated && !embeddedInSubStore) {
    try {
      const status = await api.embedStatus();
      if (status && status.configured && status.url) {
        window.location.replace(buildSubStoreEntryUrl(status.url));
        return;
      }
    } catch {
      /* Sub-Store 未配置或暂时不可用时继续进入工作台 */
    }
  }

  if (state.me.authenticated) {
    try {
      await ensureGlobals(true);
    } catch (err) {
      if (err.status === 401) state.me.authenticated = false;
    }
  }

  setupEmbedBridge();
  window.addEventListener('hashchange', onRouteChange);
  render();
}

// 嵌入在 Sub-Store 中时，接收工作台菜单发来的退出登录指令。
function setupEmbedBridge() {
  if (!embeddedInSubStore || !embedParentOrigin) return;
  window.addEventListener('message', (event) => {
    if (event.origin !== embedParentOrigin) return;
    const data = event.data;
    if (!data || typeof data.type !== 'string') return;
    if (data.type === 'configdeck:logout') performLogout();
    if (data.type === 'configdeck:ai') openGlobalAiCreate();
    if (data.type === 'configdeck:close-ai') closeActiveAiAssistant();
  });
  try {
    window.parent.postMessage({ type: 'configdeck:ready' }, embedParentOrigin);
  } catch {
    /* 父页面可能已关闭 */
  }
}

async function ensureGlobals(force = false) {
  if (state.settings && !force) return;
  const [resources, settings, aggregates] = await Promise.all([
    api.resources(),
    api.settings(),
    api.aggregates(),
  ]);
  state.resources = resources.items || [];
  state.settings = settings.settings;
  state.aggregates = aggregates.items || [];
}

function parseRoute() {
  const raw = location.hash.replace(/^#/, '') || '/';
  if (raw === '/login') return { name: 'login' };
  if (raw === '/settings') return { name: 'settings' };
  if (raw === '/aggregates') return { name: 'aggregates' };
  if (raw === '/substore') return { name: 'substore' };
  const editor = raw.match(/^\/r\/(\d+)$/);
  if (editor) return { name: 'editor', id: Number(editor[1]) };
  return { name: 'list' };
}

function go(hash) {
  if (state.leaveGuard && !state.leaveGuard()) return;
  if (location.hash === hash) {
    render();
    return;
  }
  skipGuard = true;
  location.hash = hash;
}

function onRouteChange() {
  if (!skipGuard && state.leaveGuard && !state.leaveGuard()) {
    if (lastHash) history.replaceState(null, '', lastHash);
    return;
  }
  skipGuard = false;
  render();
}

async function render() {
  runCleanups();
  const app = document.getElementById('app');
  if (!app || !state.me) return;

  if (!state.me.authenticated) {
    if (state.me.initialized === false) renderSetup(app);
    else renderLogin(app);
    return;
  }

  if (!state.settings) {
    try {
      await ensureGlobals(true);
    } catch (err) {
      if (err.status === 401) {
        handleSessionExpired();
        return;
      }
    }
  }

  const route = parseRoute();
  if (route.name === 'login') {
    history.replaceState(null, '', '#/');
    return render();
  }
  state.route = route;
  lastHash = location.hash;

  app.innerHTML = shellHtml(route);
  bindShell(app);

  const page = app.querySelector('#page');
  try {
    if (route.name === 'editor') {
      page.classList.add('editor-mode');
      await renderEditor(page, route.id);
    } else if (route.name === 'settings') {
      await renderSettings(page);
    } else if (route.name === 'aggregates') {
      await renderAggregates(page);
    } else if (route.name === 'substore') {
      await renderSubStore(page);
    } else {
      await renderList(page);
    }
  } catch (err) {
    if (err.status === 401) {
      handleSessionExpired();
      return;
    }
    toast(err.message || '页面加载失败', 'error', 5200);
  }
}

/* ------------------------------------------------------------------ */
/* 登录页                                                               */
/* ------------------------------------------------------------------ */

/* 登录或首次初始化成功后进入应用；配置了 Sub-Store 时直接进入其界面。 */
async function enterAfterAuth() {
  state.me = await api.me();
  version = state.me.version || version;

  // Sub-Store 是主界面：登录后直接进入，不再停留在 ConfigDeck 外壳。
  if (!embeddedInSubStore) {
    try {
      const status = await api.embedStatus();
      if (status && status.configured && status.url) {
        window.location.replace(buildSubStoreEntryUrl(status.url));
        return;
      }
    } catch {
      /* 未配置或暂时不可用时继续进入工作台 */
    }
  }

  await ensureGlobals(true);
  history.replaceState(null, '', '#/');
  render();
}

function renderSetup(app) {
  document.title = '初始化 · ConfigDeck';
  app.innerHTML = `
    <div class="login-screen">
      <div class="login-halo"></div>
      <div class="login-card setup-card">
        <div class="login-brand">${logoMark(52)}</div>
        <h1>ConfigDeck</h1>
        <p class="login-sub">首次部署 · 创建管理员账号</p>
        <form id="setup-form" class="login-form" novalidate>
          <label class="field">
            <span>管理员账号</span>
            <input id="setup-username" type="text" autocomplete="username" placeholder="设置账号，例如 admin" spellcheck="false" maxlength="32">
          </label>
          <label class="field">
            <span>管理员密码</span>
            <input id="setup-password" type="password" autocomplete="new-password" placeholder="至少 6 个字符" maxlength="128">
          </label>
          <label class="field">
            <span>确认密码</span>
            <input id="setup-confirm" type="password" autocomplete="new-password" placeholder="再次输入密码" maxlength="128">
          </label>
          <button type="submit" class="btn primary block" id="setup-btn">创建管理员并登录</button>
          <p class="form-error login-error" id="setup-error" hidden></p>
        </form>
        <div class="login-hint">
          <p>这是首次启动的初始化入口，仅在尚未设置管理员时出现。</p>
          <p>账号 3 到 32 个字符；密码至少 6 个字符。请妥善保存，忘记密码需要通过 <code>ADMIN_PASSWORD</code> 重置。</p>
        </div>
      </div>
      <div class="login-foot">ConfigDeck v${escapeHtml(version)} · 自托管配置中心</div>
    </div>`;

  const form = app.querySelector('#setup-form');
  const usernameInput = app.querySelector('#setup-username');
  const passwordInput = app.querySelector('#setup-password');
  const confirmInput = app.querySelector('#setup-confirm');
  const button = app.querySelector('#setup-btn');
  const errorEl = app.querySelector('#setup-error');

  if (!embeddedInSubStore) setTimeout(() => usernameInput.focus(), 40);

  const showError = (message, focusEl) => {
    errorEl.hidden = false;
    errorEl.textContent = message;
    const card = app.querySelector('.login-card');
    card.classList.remove('shake');
    void card.offsetWidth;
    card.classList.add('shake');
    focusEl?.focus();
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    const confirm = confirmInput.value;

    if (username.length < 3 || username.length > 32 || /\s/.test(username)) {
      showError('账号需要 3 到 32 个字符，且不能包含空格', usernameInput);
      return;
    }
    if (password.length < 6) {
      showError('密码至少需要 6 个字符', passwordInput);
      return;
    }
    if (password !== confirm) {
      showError('两次输入的密码不一致', confirmInput);
      return;
    }

    errorEl.hidden = true;
    button.disabled = true;
    button.textContent = '正在创建…';
    try {
      await api.setup(username, password);
      await enterAfterAuth();
    } catch (err) {
      if (err.status === 409) {
        // 已被其它页面完成初始化，切换到登录页。
        state.me = await api.me().catch(() => ({ ...state.me, initialized: true }));
        render();
        return;
      }
      showError(err.message || '初始化失败', passwordInput);
    } finally {
      if (document.body.contains(button)) {
        button.disabled = false;
        button.textContent = '创建管理员并登录';
      }
    }
  });
}

function renderLogin(app) {
  document.title = '登录 · ConfigDeck';
  app.innerHTML = `
    <div class="login-screen">
      <div class="login-halo"></div>
      <div class="login-card">
        <div class="login-brand">${logoMark(52)}</div>
        <h1>ConfigDeck</h1>
        <p class="login-sub">Nikki 规则集 · 影视仓源 · AI 配置助手</p>
        <form id="login-form" class="login-form" novalidate>
          <label class="field">
            <span>管理员账号</span>
            <input id="login-username" type="text" autocomplete="username" placeholder="输入账号" spellcheck="false">
          </label>
          <label class="field">
            <span>管理员密码</span>
            <input id="login-password" type="password" autocomplete="current-password" placeholder="输入密码">
          </label>
          <button type="submit" class="btn primary block" id="login-btn">登录</button>
          <p class="form-error login-error" id="login-error" hidden></p>
        </form>
        <div class="login-hint">
          <p>管理员账号和密码在首次部署时由您自行设置。</p>
          <p>忘记密码时，可通过 <code>ADMIN_PASSWORD</code> 环境变量重置。</p>
        </div>
      </div>
      <div class="login-foot">ConfigDeck v${escapeHtml(version)} · 自托管配置中心</div>
    </div>`;

  const form = app.querySelector('#login-form');
  const usernameInput = app.querySelector('#login-username');
  const passwordInput = app.querySelector('#login-password');
  const button = app.querySelector('#login-btn');
  const errorEl = app.querySelector('#login-error');
  // 嵌入 iframe 里自动聚焦会被浏览器以跨域子框架为由拦截。
  if (!embeddedInSubStore) setTimeout(() => usernameInput.focus(), 40);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    if (!username || !password) {
      errorEl.hidden = false;
      errorEl.textContent = '请输入管理员账号和密码';
      (username ? passwordInput : usernameInput).focus();
      return;
    }
    errorEl.hidden = true;
    button.disabled = true;
    button.textContent = '验证中…';
    try {
      await api.login(username, password);
      await enterAfterAuth();
    } catch (err) {
      errorEl.hidden = false;
      errorEl.textContent = err.message || '登录失败';
      const card = app.querySelector('.login-card');
      card.classList.remove('shake');
      void card.offsetWidth;
      card.classList.add('shake');
      passwordInput.select();
    } finally {
      button.disabled = false;
      button.textContent = '登录';
    }
  });
}

/* ------------------------------------------------------------------ */
/* 应用外壳                                                             */
/* ------------------------------------------------------------------ */

function countByFilter(key) {
  if (key === 'all') return state.resources.length;
  return state.resources.filter((r) => r.kind === key).length;
}

function shellHtml(route) {
  const counts = {
    all: countByFilter('all'),
    mihomo_rules: countByFilter('mihomo_rules'),
    tvbox_json: countByFilter('tvbox_json'),
    raw: countByFilter('raw'),
  };
  const onList = route.name === 'list';
  const onSettings = route.name === 'settings';
  const onAggregates = route.name === 'aggregates';
  const onSubstore = route.name === 'substore';
  const theme = getThemeMode();

  const navItem = (key, label, iconName, count) => `
    <button type="button" class="nav-item ${onList && state.filter === key ? 'active' : ''}" data-filter-nav="${key}">
      <span class="nav-icon">${icon(iconName, 17)}</span>
      <span class="nav-text">${label}</span>
      <em>${count}</em>
    </button>`;

  return `
    <div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="brand">
          <button type="button" class="brand-btn" data-home aria-label="回到资源列表">
            ${logoMark(40)}
            <span class="brand-text"><strong>ConfigDeck</strong><span>配置工作台</span></span>
          </button>
        </div>
        <nav class="nav" aria-label="主导航">
          <div class="nav-section">工作区</div>
          ${navItem('all', '全部资源', 'layers', counts.all)}
          <div class="nav-section">配置类型</div>
          ${navItem('mihomo_rules', 'Nikki 规则集', 'shield', counts.mihomo_rules)}
          ${navItem('tvbox_json', '影视仓源', 'tv', counts.tvbox_json)}
          ${navItem('raw', '通用文件', 'file', counts.raw)}
          <div class="nav-section">订阅聚合</div>
          <button type="button" class="nav-item ${onAggregates ? 'active' : ''}" data-aggregates-nav>
            <span class="nav-icon">${icon('layers', 17)}</span>
            <span class="nav-text">聚合配置</span>
            <em>${state.aggregates.length}</em>
          </button>
          <button type="button" class="nav-item ${onSubstore ? 'active' : ''}" data-substore-nav>
            <span class="nav-icon">${icon('globe', 17)}</span>
            <span class="nav-text">Sub-Store</span>
          </button>
          <div class="nav-section">管理</div>
          <button type="button" class="nav-item ${onSettings ? 'active' : ''}" data-settings-nav>
            <span class="nav-icon">${icon('settings', 17)}</span>
            <span class="nav-text">设置</span>
          </button>
        </nav>
        <div class="sidebar-foot">
          <button type="button" class="nav-item theme-toggle" id="theme-toggle" title="切换主题">
            <span class="nav-icon">${icon(themeModeIcon(theme), 17)}</span>
            <span class="nav-text" id="theme-label">${themeModeLabel(theme)}</span>
          </button>
          <button type="button" class="nav-item logout-item" id="logout-btn">
            <span class="nav-icon">${icon('logout', 17)}</span>
            <span class="nav-text">退出登录</span>
          </button>
          <div class="sidebar-version">v${escapeHtml(version)}</div>
        </div>
      </aside>
      <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
      <main class="main">
        <div class="mobile-bar">
          <button type="button" class="icon-btn" id="mobile-menu" aria-label="打开菜单">${icon('menu', 19)}</button>
          <button type="button" class="mobile-brand" data-home>${logoMark(26)}<span>ConfigDeck</span></button>
          <button type="button" class="icon-btn" id="mobile-settings" aria-label="设置">${icon('settings', 18)}</button>
        </div>
        <div id="page" class="page"></div>
      </main>
    </div>`;
}

function bindShell(app) {
  const sidebar = app.querySelector('#sidebar');
  const backdrop = app.querySelector('#sidebar-backdrop');
  const closeMenu = () => {
    sidebar.classList.remove('open');
    backdrop.classList.remove('show');
  };
  const openMenu = () => {
    sidebar.classList.add('open');
    backdrop.classList.add('show');
  };

  app.querySelector('#mobile-menu')?.addEventListener('click', openMenu);
  app.querySelector('#mobile-settings')?.addEventListener('click', () => go('#/settings'));
  backdrop?.addEventListener('click', closeMenu);

  app.querySelectorAll('[data-home]').forEach((el) =>
    el.addEventListener('click', () => {
      closeMenu();
      go('#/');
    })
  );

  app.querySelectorAll('[data-filter-nav]').forEach((button) => {
    button.addEventListener('click', () => {
      closeMenu();
      state.filter = button.dataset.filterNav;
      state.search = '';
      go('#/');
    });
  });

  app.querySelectorAll('[data-settings-nav]').forEach((button) => {
    button.addEventListener('click', () => {
      closeMenu();
      go('#/settings');
    });
  });

  app.querySelectorAll('[data-aggregates-nav]').forEach((button) => {
    button.addEventListener('click', () => {
      closeMenu();
      go('#/aggregates');
    });
  });

  app.querySelectorAll('[data-substore-nav]').forEach((button) => {
    button.addEventListener('click', () => {
      closeMenu();
      enterSubStore();
    });
  });

  const themeBtn = app.querySelector('#theme-toggle');
  themeBtn?.addEventListener('click', () => {
    const mode = cycleTheme();
    themeBtn.innerHTML = `<span class="nav-icon">${icon(themeModeIcon(mode), 17)}</span><span class="nav-text">${themeModeLabel(mode)}</span>`;
  });

  app.querySelector('#logout-btn')?.addEventListener('click', () => performLogout());
}

/* ------------------------------------------------------------------ */
/* 资源列表                                                             */
/* ------------------------------------------------------------------ */

function filteredResources() {
  const keyword = state.search.trim().toLowerCase();
  return state.resources.filter((resource) => {
    if (state.filter !== 'all' && resource.kind !== state.filter) return false;
    if (!keyword) return true;
    return (
      resource.name.toLowerCase().includes(keyword) ||
      resource.slug.toLowerCase().includes(keyword) ||
      (resource.description || '').toLowerCase().includes(keyword)
    );
  });
}

function cardStat(resource) {
  const stats = resource.stats || {};
  if (resource.kind === 'mihomo_rules') {
    return `${stats.entries || 0} 条规则 · ${formatBytes(stats.bytes || 0)}`;
  }
  if (resource.kind === 'tvbox_json') {
    return `${stats.sites || 0} 个站点${stats.lives ? ` · ${stats.lives} 个直播` : ''} · ${formatBytes(stats.bytes || 0)}`;
  }
  return `${stats.entries || 0} 行 · ${formatBytes(stats.bytes || 0)}`;
}

function cardHtml(resource) {
  const info = KIND_UI[resource.kind] || KIND_UI.raw;
  return `
    <article class="resource-card" data-resource-id="${resource.id}" tabindex="0" role="link" aria-label="${escapeHtml(resource.name)}">
      <div class="card-top">
        <span class="kind-chip kind-${info.theme}">${icon(info.icon, 14)}${info.label}</span>
        <button type="button" class="icon-btn card-copy" data-copy-link="${resource.id}" title="复制订阅链接" aria-label="复制订阅链接">${icon('link', 15)}</button>
      </div>
      <h3 class="card-title">${escapeHtml(resource.name)}</h3>
      <div class="card-path">${escapeHtml(resource.publicPath)}</div>
      <p class="card-desc">${escapeHtml(resource.description || '暂无描述')}</p>
      <div class="card-meta">
        <span>${cardStat(resource)}</span>
        <span class="meta-dot">·</span>
        <span>${timeAgo(resource.updatedAt)}</span>
      </div>
      <div class="card-foot">
        <span class="status ${resource.enabled ? '' : 'off'}"><i></i>${resource.enabled ? '已发布' : '已停用'}</span>
        <span class="card-badges">
          ${resource.accessToken ? `<span class="mini-badge">${icon('lock', 11)}受保护</span>` : ''}
          <span class="card-edit">编辑 ${icon('arrowRight', 13)}</span>
        </span>
      </div>
    </article>`;
}

async function renderList(page) {
  document.title = 'ConfigDeck · 配置工作台';
  const tabs = [
    ['all', '全部'],
    ['mihomo_rules', '规则集'],
    ['tvbox_json', '影视仓'],
    ['raw', '通用'],
  ];

  page.innerHTML = `
    <div class="page-inner">
      <header class="page-head">
        <div class="page-title">
          <h1>资源配置</h1>
          <p>集中管理 Nikki 规则集、影视仓源与通用配置。保存即发布，客户端会按设定间隔自动拉取。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn ghost" id="ai-new-btn">${icon('sparkles', 16)}<span>AI 生成</span></button>
          <button type="button" class="btn primary" id="create-btn">${icon('plus', 16)}<span>新建资源</span></button>
        </div>
      </header>

      <div class="list-toolbar">
        <div class="tabs" id="filter-tabs" role="tablist">
          ${tabs
            .map(
              ([key, label]) => `
            <button type="button" class="tab ${state.filter === key ? 'active' : ''}" data-tab="${key}" role="tab">
              ${label}<span class="tab-count">${countByFilter(key)}</span>
            </button>`
            )
            .join('')}
        </div>
        <label class="search">
          ${icon('search', 16)}
          <input id="search-input" type="search" placeholder="搜索名称或标识" value="${escapeHtml(state.search)}" aria-label="搜索资源">
        </label>
      </div>

      <div class="grid" id="resource-grid"></div>
    </div>`;

  const grid = page.querySelector('#resource-grid');
  const searchInput = page.querySelector('#search-input');
  const tabsEl = page.querySelector('#filter-tabs');

  const renderGrid = () => {
    const items = filteredResources();
    if (!items.length) {
      const hasAny = state.resources.length > 0;
      grid.innerHTML = `
        <div class="empty">
          <div class="empty-icon">${icon(hasAny ? 'search' : 'layers', 26)}</div>
          <h2>${hasAny ? '没有匹配的资源' : '还没有任何资源'}</h2>
          <p>${hasAny ? '换个关键词或切换类型筛选试试。' : '创建第一份规则集或影视仓源，保存后即可获得订阅链接。'}</p>
          ${
            hasAny
              ? ''
              : `<div class="empty-actions">
                  <button type="button" class="btn ghost" data-empty-ai>${icon('sparkles', 16)}AI 生成</button>
                  <button type="button" class="btn primary" data-empty-create>${icon('plus', 16)}新建资源</button>
                </div>`
          }
        </div>`;
      return;
    }
    grid.innerHTML = items.map(cardHtml).join('');
  };

  const openCreate = () => openCreateModal();
  const openAiCreate = openGlobalAiCreate;

  page.querySelector('#create-btn').addEventListener('click', openCreate);
  page.querySelector('#ai-new-btn').addEventListener('click', openAiCreate);

  tabsEl.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (!tab) return;
    state.filter = tab.dataset.tab;
    tabsEl.querySelectorAll('[data-tab]').forEach((el) => el.classList.toggle('active', el === tab));
    renderGrid();
  });

  searchInput.addEventListener('input', () => {
    state.search = searchInput.value;
    renderGrid();
  });

  grid.addEventListener('click', (event) => {
    const emptyCreate = event.target.closest('[data-empty-create]');
    if (emptyCreate) {
      openCreate();
      return;
    }
    const emptyAi = event.target.closest('[data-empty-ai]');
    if (emptyAi) {
      openAiCreate();
      return;
    }
    const copyBtn = event.target.closest('[data-copy-link]');
    if (copyBtn) {
      event.stopPropagation();
      const resource = state.resources.find((r) => r.id === Number(copyBtn.dataset.copyLink));
      if (resource) copyResourceLink(resource);
      return;
    }
    const card = event.target.closest('[data-resource-id]');
    if (card) go(`#/r/${card.dataset.resourceId}`);
  });

  grid.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('[data-resource-id]');
    if (!card) return;
    event.preventDefault();
    go(`#/r/${card.dataset.resourceId}`);
  });

  renderGrid();
}

/* ------------------------------------------------------------------ */
/* 新建资源弹窗                                                         */
/* ------------------------------------------------------------------ */

function openCreateModal(preset = {}) {
  let selectedKind = preset.kind || 'mihomo_rules';
  const bodyHtml = `
    <div class="kind-picker" role="radiogroup" aria-label="资源类型">
      ${Object.entries(KIND_UI)
        .map(
          ([key, info]) => `
        <button type="button" class="kind-option ${key === selectedKind ? 'active' : ''}" data-kind="${key}" role="radio" aria-checked="${key === selectedKind}">
          <span class="kind-option-icon kind-${info.theme}">${icon(info.icon, 19)}</span>
          <span class="kind-option-text"><strong>${info.label}</strong><small>${info.desc}</small></span>
          <span class="kind-check">${icon('check', 15)}</span>
        </button>`
        )
        .join('')}
    </div>
    <div class="form-grid">
      <label class="field">
        <span>名称</span>
        <input id="new-name" maxlength="80" placeholder="例如：私人代理规则" autocomplete="off">
      </label>
      <label class="field">
        <span>标识 slug</span>
        <input id="new-slug" maxlength="64" placeholder="例如：private_proxy_rules" autocomplete="off" spellcheck="false">
        <small>用于生成链接 <code>/rules/&lt;slug&gt;.list</code>，仅限字母、数字、点、下划线、短横线</small>
      </label>
    </div>
    <p class="form-error" id="new-error" hidden></p>`;

  let slugTouched = false;
  const modal = mountModal({
    title: '新建资源',
    subtitle: '选择类型并命名，创建后进入编辑器。',
    bodyHtml,
    footerHtml: `<button type="button" class="btn ghost" data-cancel>取消</button><button type="button" class="btn primary" data-create>创建并编辑</button>`,
    width: 640,
    onMount(m) {
      const nameInput = m.bodyEl.querySelector('#new-name');
      const slugInput = m.bodyEl.querySelector('#new-slug');
      nameInput.addEventListener('input', () => {
        if (slugTouched) return;
        const auto = slugify(nameInput.value);
        if (auto) slugInput.value = auto;
      });
      slugInput.addEventListener('input', () => {
        slugTouched = true;
      });
      m.bodyEl.querySelectorAll('[data-kind]').forEach((option) => {
        option.addEventListener('click', () => {
          selectedKind = option.dataset.kind;
          m.bodyEl.querySelectorAll('[data-kind]').forEach((el) => {
            const active = el === option;
            el.classList.toggle('active', active);
            el.setAttribute('aria-checked', String(active));
          });
        });
      });
    },
  });

  modal.footerEl.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
  const createBtn = modal.footerEl.querySelector('[data-create]');
  createBtn.addEventListener('click', async () => {
    const nameInput = modal.bodyEl.querySelector('#new-name');
    const slugInput = modal.bodyEl.querySelector('#new-slug');
    const errorEl = modal.bodyEl.querySelector('#new-error');
    const name = nameInput.value.trim();
    let slug = slugInput.value.trim();
    if (!slug) slug = `config-${Math.random().toString(36).slice(2, 6)}`;
    if (!name) {
      errorEl.hidden = false;
      errorEl.textContent = '请填写名称';
      nameInput.focus();
      return;
    }
    errorEl.hidden = true;
    createBtn.disabled = true;
    createBtn.textContent = '创建中…';
    try {
      const result = await api.createResource({
        name,
        slug,
        kind: selectedKind,
        behavior: 'classical',
        format: 'text',
        interval: 86400,
        description: '',
        content: TEMPLATES[selectedKind] || '',
        accessToken: '',
        enabled: true,
      });
      syncResourceToState(result.resource);
      modal.close();
      toast('资源已创建', 'success');
      go(`#/r/${result.resource.id}`);
    } catch (err) {
      if (err.status === 401) {
        modal.close();
        handleSessionExpired();
        return;
      }
      errorEl.hidden = false;
      errorEl.textContent = err.message;
      createBtn.disabled = false;
      createBtn.textContent = '创建并编辑';
    }
  });
}

/* ------------------------------------------------------------------ */
/* 编辑器                                                               */
/* ------------------------------------------------------------------ */

async function renderEditor(page, id) {
  let resource;
  try {
    const data = await api.resource(id);
    resource = data.resource;
  } catch (err) {
    if (err.status === 401) {
      handleSessionExpired();
      return;
    }
    page.classList.remove('editor-mode');
    page.innerHTML = `
      <div class="page-inner">
        <div class="empty">
          <div class="empty-icon">${icon('alert', 26)}</div>
          <h2>无法打开资源</h2>
          <p>${escapeHtml(err.message)}</p>
          <div class="empty-actions"><button type="button" class="btn primary" id="back-notfound">返回资源列表</button></div>
        </div>
      </div>`;
    page.querySelector('#back-notfound').addEventListener('click', () => go('#/'));
    return;
  }

  document.title = `${resource.name} · ConfigDeck`;
  syncResourceToState(resource);

  const info = KIND_UI[resource.kind] || KIND_UI.raw;
  const isMihomo = resource.kind === 'mihomo_rules';
  const isTvbox = resource.kind === 'tvbox_json';
  const draftKey = `configdeck:draft:${resource.id}`;
  let content = resource.content;
  let savedContent = resource.content;
  let revision = resource.revision;
  let metaDirty = false;
  let saving = false;

  const loadDraft = () => {
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return null;
      const draft = JSON.parse(raw);
      if (!draft || typeof draft.content !== 'string') return null;
      if (draft.baseRevision !== resource.revision) return null;
      if (draft.content === resource.content) {
        localStorage.removeItem(draftKey);
        return null;
      }
      return draft;
    } catch {
      return null;
    }
  };
  const draft = loadDraft();

  page.innerHTML = `
    <div class="editor-page">
      <header class="editor-head">
        <button type="button" class="icon-btn" id="back-btn" title="返回资源列表" aria-label="返回">${icon('chevronLeft', 18)}</button>
        <div class="editor-title">
          <div class="title-row">
            <h1 id="editor-name">${escapeHtml(resource.name)}</h1>
            <span class="kind-chip small kind-${info.theme}">${info.label}</span>
          </div>
          <div class="editor-sub">
            <code id="editor-path">${escapeHtml(publicPathFor(resource))}</code>
            <span class="sub-dot">·</span>
            <span id="save-sub">已保存</span>
          </div>
        </div>
        <div class="editor-actions">
          <button type="button" class="btn ghost" id="copy-link" title="复制订阅链接">${icon('link', 15)}<span>链接</span></button>
          <button type="button" class="btn ghost" id="open-ai" title="打开 AI 助手">${icon('sparkles', 15)}<span>AI</span></button>
          <button type="button" class="btn primary" id="save-btn" title="保存并发布（Ctrl+S）">${icon('save', 15)}<span>保存</span></button>
          <button type="button" class="icon-btn" id="more-btn" title="更多操作" aria-haspopup="menu">${icon('more', 18)}</button>
          <div class="menu" id="more-menu" hidden>
            <button type="button" data-action="settings">${icon('settings', 15)}资源设置</button>
            <button type="button" data-action="duplicate">${icon('copy', 15)}创建副本</button>
            <button type="button" data-action="download">${icon('download', 15)}下载已发布版本</button>
            ${isMihomo ? `<button type="button" data-action="snippet">${icon('code', 15)}rule-providers 片段</button>` : ''}
            <div class="menu-sep"></div>
            <button type="button" class="danger" data-action="delete">${icon('trash', 15)}删除资源</button>
          </div>
        </div>
      </header>

      <div class="editor-toolbar">
        <div class="tool-group">
          <button type="button" class="tool" id="import-btn">${icon('upload', 15)}导入</button>
          <button type="button" class="tool" id="download-btn">${icon('download', 15)}下载</button>
          <button type="button" class="tool" id="copy-content-btn">${icon('copy', 15)}复制</button>
          ${isTvbox ? `<button type="button" class="tool" id="format-btn">${icon('code', 15)}格式化 JSON</button>` : ''}
          ${isMihomo ? `<button type="button" class="tool" id="snippet-btn">${icon('code', 15)}配置片段</button>` : ''}
        </div>
        <div class="tool-right" id="tool-stat"></div>
      </div>

      <div class="banner" id="draft-banner" hidden>
        <span>${icon('clock', 15)}<span>发现 <span id="draft-time"></span> 的未保存草稿</span></span>
        <span class="banner-actions">
          <button type="button" class="btn small" id="restore-draft">恢复</button>
          <button type="button" class="btn small ghost" id="discard-draft">丢弃</button>
        </span>
      </div>

      <div class="code-wrap">
        <div class="line-numbers" id="line-numbers" aria-hidden="true"></div>
        <textarea id="code" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="配置内容"></textarea>
      </div>

      <footer class="editor-foot">
        <span id="foot-stat"></span>
        <span id="foot-state">已保存</span>
        <span class="foot-hint">Ctrl / ⌘ + S 保存</span>
      </footer>
    </div>
    <input type="file" id="import-file" accept=".list,.txt,.yaml,.yml,.json,text/plain,application/json" hidden>`;

  const textarea = page.querySelector('#code');
  const lineNumbers = page.querySelector('#line-numbers');
  const saveBtn = page.querySelector('#save-btn');
  const saveSub = page.querySelector('#save-sub');
  const footState = page.querySelector('#foot-state');
  const footStat = page.querySelector('#foot-stat');
  const toolStat = page.querySelector('#tool-stat');
  const moreBtn = page.querySelector('#more-btn');
  const moreMenu = page.querySelector('#more-menu');
  const importFile = page.querySelector('#import-file');
  const draftBanner = page.querySelector('#draft-banner');

  textarea.value = content;
  let lastLineCount = 0;

  const isDirty = () => content !== savedContent || metaDirty;

  function updateLineNumbers() {
    const count = content.split('\n').length;
    if (count !== lastLineCount) {
      const numbers = new Array(count);
      for (let i = 0; i < count; i += 1) numbers[i] = i + 1;
      lineNumbers.textContent = numbers.join('\n');
      lastLineCount = count;
    }
    lineNumbers.scrollTop = textarea.scrollTop;
  }

  function updateStats() {
    let entries = 0;
    let text = '';
    const bytes = new Blob([content]).size;
    const lines = content ? content.split('\n').length : 0;

    if (isMihomo) {
      const ruleLines = content.split('\n').filter((line) => {
        const trimmed = line.trim();
        return trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('//') && !trimmed.startsWith(';');
      });
      entries = ruleLines.length;
      text = `${lines} 行 · ${entries} 条规则 · ${formatBytes(bytes)}`;
      toolStat.classList.remove('invalid');
    } else if (isTvbox) {
      let valid = false;
      let sites = 0;
      let lives = 0;
      try {
        const parsed = JSON.parse(content || '{}');
        valid = Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
        if (valid) {
          sites = Array.isArray(parsed.sites) ? parsed.sites.length : 0;
          lives = Array.isArray(parsed.lives) ? parsed.lives.length : 0;
        }
      } catch {
        valid = false;
      }
      entries = sites + lives;
      text = `${valid ? 'JSON 有效' : 'JSON 无效'} · ${sites} 个站点${lives ? ` · ${lives} 个直播` : ''} · ${formatBytes(bytes)}`;
      toolStat.classList.toggle('invalid', !valid);
    } else {
      entries = content.split('\n').filter((line) => line.trim()).length;
      text = `${lines} 行 · ${formatBytes(bytes)}`;
      toolStat.classList.remove('invalid');
    }

    toolStat.textContent = text;
    footStat.textContent = text;
  }

  function updateSaveUi() {
    const dirty = isDirty();
    saveSub.textContent = dirty ? '有未保存的修改' : '已保存';
    saveSub.classList.toggle('dirty', dirty);
    footState.textContent = saving ? '保存中…' : dirty ? '未保存' : '已保存';
    footState.classList.toggle('dirty', dirty);
    saveBtn.classList.toggle('has-changes', dirty);
    saveBtn.disabled = saving || !dirty;
  }

  function updateHeader() {
    page.querySelector('#editor-name').textContent = resource.name;
    page.querySelector('#editor-path').textContent = publicPathFor(resource);
    document.title = `${resource.name} · ConfigDeck`;
  }

  const saveDraft = debounce(() => {
    if (!isDirty()) return;
    try {
      localStorage.setItem(
        draftKey,
        JSON.stringify({ content, baseRevision: revision, at: Date.now() })
      );
    } catch {
      /* 忽略存储失败 */
    }
  }, 700);

  function setContent(next) {
    content = next;
    textarea.value = next;
    updateStats();
    updateLineNumbers();
    updateSaveUi();
    saveDraft();
  }

  function markChanged() {
    content = textarea.value;
    updateStats();
    updateLineNumbers();
    updateSaveUi();
    saveDraft();
  }

  textarea.addEventListener('input', markChanged);
  textarea.addEventListener('scroll', () => {
    lineNumbers.scrollTop = textarea.scrollTop;
  });
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Tab') {
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.setRangeText('  ', start, end, 'end');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });

  const onGlobalKeydown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      save();
    }
  };
  document.addEventListener('keydown', onGlobalKeydown);
  registerCleanup(() => document.removeEventListener('keydown', onGlobalKeydown));

  const onBeforeUnload = (event) => {
    if (isDirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onBeforeUnload);
  registerCleanup(() => window.removeEventListener('beforeunload', onBeforeUnload));

  state.leaveGuard = () => !isDirty() || window.confirm('编辑器还有未保存的修改，确定离开吗？');
  registerCleanup(() => {
    state.leaveGuard = null;
  });

  updateStats();
  updateLineNumbers();
  updateSaveUi();

  if (draft) {
    draftBanner.hidden = false;
    page.querySelector('#draft-time').textContent = timeAgo(new Date(draft.at).toISOString());
  }

  page.querySelector('#restore-draft').addEventListener('click', () => {
    if (!draft) return;
    draftBanner.hidden = true;
    setContent(draft.content);
    toast('草稿已恢复', 'success');
  });
  page.querySelector('#discard-draft').addEventListener('click', () => {
    localStorage.removeItem(draftKey);
    draftBanner.hidden = true;
    toast('草稿已丢弃', 'info');
  });

  page.querySelector('#back-btn').addEventListener('click', () => go('#/'));
  page.querySelector('#copy-link').addEventListener('click', () => copyResourceLink(resource));

  page.querySelector('#open-ai').addEventListener('click', () => {
    openAiAssistantBridged({
      mode: 'edit',
      resource,
      aiConfigured: aiIsConfigured(),
      getContent: () => content,
      onApply: (newContent) => {
        setContent(newContent);
        textarea.focus();
      },
    });
  });

  /* 保存 */
  async function save() {
    if (saving || !isDirty()) return;
    saving = true;
    saveBtn.disabled = true;
    const label = saveBtn.querySelector('span');
    const originalLabel = label.textContent;
    label.textContent = '保存中';
    updateSaveUi();

    let force = false;
    try {
      while (true) {
        try {
          const result = await api.updateResource(resource.id, {
            name: resource.name,
            slug: resource.slug,
            kind: resource.kind,
            behavior: resource.behavior,
            format: resource.format,
            interval: resource.interval,
            description: resource.description,
            accessToken: resource.accessToken,
            enabled: resource.enabled,
            content,
            revision,
            force,
          });

          resource = result.resource;
          revision = resource.revision;
          savedContent = content;
          metaDirty = false;
          saving = false;
          saveDraft.cancel();
          localStorage.removeItem(draftKey);
          updateHeader();
          updateStats();
          updateSaveUi();
          syncResourceToState(resource);
          toast('已保存并发布', 'success');
          if (result.warnings && result.warnings.length) {
            toast(result.warnings[0], 'warn', 5200);
          }
          return;
        } catch (err) {
          if (err.status === 401) {
            handleSessionExpired();
            return;
          }
          if (err.status === 409 && !force) {
            const serverResource =
              (err.data && (err.data.resource || (err.data.error && err.data.error.resource))) || null;
            const ok = await confirmDialog({
              title: '保存冲突',
              message: `该资源已在其他地方被修改（服务器版本 ${serverResource ? serverResource.revision : '未知'}）。要用当前编辑器的内容覆盖吗？`,
              confirmText: '覆盖保存',
              danger: true,
            });
            if (!ok) {
              toast('已取消保存', 'info');
              return;
            }
            force = true;
            if (serverResource) revision = serverResource.revision;
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      toast(err.message || '保存失败', 'error', 5200);
    } finally {
      saving = false;
      label.textContent = originalLabel;
      updateSaveUi();
    }
  }

  saveBtn.addEventListener('click', save);

  /* 更多菜单 */
  const closeMenu = () => {
    moreMenu.hidden = true;
  };
  moreBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    moreMenu.hidden = !moreMenu.hidden;
  });
  const onDocumentClick = (event) => {
    if (moreMenu.hidden) return;
    if (moreMenu.contains(event.target) || moreBtn.contains(event.target)) return;
    closeMenu();
  };
  document.addEventListener('click', onDocumentClick);
  registerCleanup(() => document.removeEventListener('click', onDocumentClick));

  async function downloadResource() {
    try {
      const response = await fetch(resourceUrl(resource), { cache: 'no-store' });
      if (!response.ok) throw new Error('public fetch failed');
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = `${resource.slug}.${info.ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 3000);
      toast('已开始下载已发布版本', 'success');
    } catch {
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = `${resource.slug}.${info.ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 3000);
      toast('已下载编辑器中的内容', 'info');
    }
  }

  function showSnippet() {
    const base = ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(/\/+$/, '');
    const token = resource.accessToken ? `?token=${encodeURIComponent(resource.accessToken)}` : '';
    const snippet = [
      'rule-providers:',
      `  ${resource.slug}:`,
      '    type: http',
      `    behavior: ${resource.behavior}`,
      `    format: ${resource.format}`,
      `    url: "${base}${publicPathFor(resource)}${token}"`,
      `    interval: ${resource.interval}`,
    ].join('\n');
    const modal = mountModal({
      title: 'mihomo / Nikki 配置片段',
      subtitle: '将片段合并到配置的 rule-providers 中，并在 rules 里引用它。',
      bodyHtml: `
        <pre class="code-block" id="snippet-code">${escapeHtml(snippet)}</pre>
        <p class="modal-note">在 <code>rules:</code> 中添加引用，例如 <code>RULE-SET,${escapeHtml(resource.slug)},PROXY</code>。策略组名称请按你的配置调整。</p>`,
      footerHtml: `<button type="button" class="btn ghost" data-close>关闭</button><button type="button" class="btn primary" data-copy>${icon('copy', 15)}复制片段</button>`,
      width: 680,
    });
    modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
    modal.footerEl.querySelector('[data-copy]').addEventListener('click', async () => {
      const ok = await copyText(snippet);
      toast(ok ? '配置片段已复制' : '复制失败，请手动选择复制', ok ? 'success' : 'error');
    });
    registerCleanup(() => modal.close());
  }

  async function duplicateResource() {
    if (isDirty()) {
      const ok = await confirmDialog({
        title: '存在未保存的修改',
        message: '副本将基于已保存的版本创建，当前未保存的修改不会包含在内。继续创建吗？',
        confirmText: '继续创建',
      });
      if (!ok) return;
    }
    try {
      const result = await api.duplicateResource(resource.id);
      syncResourceToState(result.resource);
      toast('副本已创建', 'success');
      state.leaveGuard = null;
      dirtyResetForLeave();
      go(`#/r/${result.resource.id}`);
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast(err.message, 'error');
    }
  }

  async function deleteResourceById() {
    const ok = await confirmDialog({
      title: '删除资源',
      message: `确定删除「${resource.name}」吗？公开链接会立即失效，此操作不可恢复。`,
      confirmText: '删除资源',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteResource(resource.id);
      state.resources = state.resources.filter((item) => item.id !== resource.id);
      state.leaveGuard = null;
      dirtyResetForLeave();
      toast('资源已删除', 'success');
      go('#/');
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      toast(err.message, 'error');
    }
  }

  function dirtyResetForLeave() {
    savedContent = content;
    metaDirty = false;
    saving = false;
    updateSaveUi();
  }

  function openResourceSettings() {
    const tokenEnabled = Boolean(resource.accessToken);
    const behaviorOptions = ['classical', 'domain', 'ipcidr']
      .map((value) => `<option value="${value}" ${resource.behavior === value ? 'selected' : ''}>${value}</option>`)
      .join('');
    const formatOptions = ['text', 'yaml']
      .map((value) => `<option value="${value}" ${resource.format === value ? 'selected' : ''}>${value}</option>`)
      .join('');

    const modal = mountModal({
      title: '资源设置',
      subtitle: '修改元信息。应用后还需点击「保存」才会发布。',
      width: 640,
      bodyHtml: `
        <div class="form-grid">
          <label class="field">
            <span>名称</span>
            <input id="set-name" maxlength="80" value="${escapeHtml(resource.name)}">
          </label>
          <label class="field">
            <span>标识 slug</span>
            <input id="set-slug" maxlength="64" value="${escapeHtml(resource.slug)}" spellcheck="false">
            <small>修改后旧链接会立即失效</small>
          </label>
        </div>
        <label class="field">
          <span>描述</span>
          <textarea id="set-desc" rows="2" maxlength="500">${escapeHtml(resource.description)}</textarea>
        </label>
        ${
          isMihomo
            ? `<div class="form-grid three">
                <label class="field"><span>behavior</span><select id="set-behavior">${behaviorOptions}</select></label>
                <label class="field"><span>输出 format</span><select id="set-format">${formatOptions}</select></label>
                <label class="field"><span>更新间隔（秒）</span><input id="set-interval" type="number" min="60" value="${resource.interval}"></label>
              </div>`
            : ''
        }
        <div class="settings-divider"></div>
        <label class="switch-row">
          <input type="checkbox" id="set-enabled" ${resource.enabled ? 'checked' : ''}>
          <span>发布到公开链接</span>
        </label>
        <div class="secure-box">
          <label class="switch-row">
            <input type="checkbox" id="token-enabled" ${tokenEnabled ? 'checked' : ''}>
            <span>启用访问密钥</span>
          </label>
          <div class="token-row">
            <input id="set-token" value="${escapeHtml(resource.accessToken)}" placeholder="至少 6 个字符" spellcheck="false" autocomplete="off" ${tokenEnabled ? '' : 'disabled'}>
            <button type="button" class="btn small" id="gen-token">随机生成</button>
          </div>
          <small>启用后，订阅链接需追加 <code>?token=密钥</code></small>
        </div>
        <p class="form-error" id="set-error" hidden></p>`,
      footerHtml: `<button type="button" class="btn ghost" data-cancel>取消</button><button type="button" class="btn primary" data-apply>应用设置</button>`,
    });

    const tokenCheckbox = modal.bodyEl.querySelector('#token-enabled');
    const tokenInput = modal.bodyEl.querySelector('#set-token');
    const errorEl = modal.bodyEl.querySelector('#set-error');

    tokenCheckbox.addEventListener('change', () => {
      tokenInput.disabled = !tokenCheckbox.checked;
      if (tokenCheckbox.checked && !tokenInput.value) {
        tokenInput.value = generateToken();
      }
    });

    modal.bodyEl.querySelector('#gen-token').addEventListener('click', () => {
      tokenInput.value = generateToken();
      tokenInput.disabled = false;
      tokenCheckbox.checked = true;
    });

    modal.footerEl.querySelector('[data-cancel]').addEventListener('click', () => modal.close());
    modal.footerEl.querySelector('[data-apply]').addEventListener('click', () => {
      const name = modal.bodyEl.querySelector('#set-name').value.trim();
      const slug = modal.bodyEl.querySelector('#set-slug').value.trim();
      const description = modal.bodyEl.querySelector('#set-desc').value.trim();
      const enabled = modal.bodyEl.querySelector('#set-enabled').checked;
      const useToken = tokenCheckbox.checked;
      const token = useToken ? tokenInput.value.trim() : '';

      if (!name) {
        errorEl.hidden = false;
        errorEl.textContent = '名称不能为空';
        return;
      }
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(slug)) {
        errorEl.hidden = false;
        errorEl.textContent = 'slug 只能包含字母、数字、点、下划线和短横线，且不超过 64 个字符';
        return;
      }
      if (useToken && token.length < 6) {
        errorEl.hidden = false;
        errorEl.textContent = '访问密钥至少需要 6 个字符';
        return;
      }

      resource.name = name;
      resource.slug = slug;
      resource.description = description;
      resource.enabled = enabled;
      resource.accessToken = token;
      if (isMihomo) {
        resource.behavior = modal.bodyEl.querySelector('#set-behavior').value;
        resource.format = modal.bodyEl.querySelector('#set-format').value;
        const interval = Number(modal.bodyEl.querySelector('#set-interval').value);
        resource.interval = Number.isFinite(interval) && interval >= 60 ? Math.round(interval) : 86400;
      }
      metaDirty = true;
      updateHeader();
      updateStats();
      updateSaveUi();
      modal.close();
      toast('设置已修改，点击「保存」后发布', 'info');
    });
  }

  moreMenu.addEventListener('click', async (event) => {
    const actionBtn = event.target.closest('[data-action]');
    if (!actionBtn) return;
    closeMenu();
    const action = actionBtn.dataset.action;
    if (action === 'settings') openResourceSettings();
    else if (action === 'duplicate') await duplicateResource();
    else if (action === 'download') await downloadResource();
    else if (action === 'snippet') showSnippet();
    else if (action === 'delete') await deleteResourceById();
  });

  page.querySelector('#download-btn').addEventListener('click', downloadResource);
  page.querySelector('#snippet-btn')?.addEventListener('click', showSnippet);
  page.querySelector('#copy-content-btn').addEventListener('click', async () => {
    const ok = await copyText(content);
    toast(ok ? '内容已复制' : '复制失败，请手动选择', ok ? 'success' : 'error');
  });

  page.querySelector('#format-btn')?.addEventListener('click', () => {
    try {
      const formatted = JSON.stringify(JSON.parse(content), null, 2);
      setContent(formatted);
      toast('JSON 已格式化', 'success');
    } catch (err) {
      toast(`JSON 语法错误：${err.message}`, 'error', 5200);
    }
  });

  page.querySelector('#import-btn').addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', async () => {
    const file = importFile.files && importFile.files[0];
    importFile.value = '';
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      toast('文件超过 4 MB，无法导入', 'error');
      return;
    }
    let text;
    try {
      text = await file.text();
    } catch {
      toast('读取文件失败', 'error');
      return;
    }
    if (isDirty()) {
      const ok = await confirmDialog({
        title: '替换当前内容',
        message: '编辑器中有未保存的修改，导入会替换它们。继续吗？',
        confirmText: '导入并替换',
      });
      if (!ok) return;
    }
    setContent(text);
    toast(`已导入 ${file.name}`, 'success');
  });
}

function generateToken() {
  try {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    let binary = '';
    bytes.forEach((byte) => {
      binary += String.fromCharCode(byte);
    });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  } catch {
    return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }
}

/* ------------------------------------------------------------------ */
/* 订阅聚合                                                             */
/* ------------------------------------------------------------------ */

function aggregatePath(aggregate) {
  return `/sub/${aggregate.slug}.yaml`;
}

function aggregateUrl(aggregate) {
  const base = ((state.settings && state.settings.publicBaseUrl) || location.origin).replace(/\/+$/, '');
  const token = aggregate.accessToken ? `?token=${encodeURIComponent(aggregate.accessToken)}` : '';
  return `${base}${aggregatePath(aggregate)}${token}`;
}

function syncAggregateToState(aggregate) {
  const index = state.aggregates.findIndex((item) => item.id === aggregate.id);
  if (index >= 0) state.aggregates[index] = aggregate;
  else state.aggregates.unshift(aggregate);
}

async function copyAggregateLink(aggregate) {
  const url = aggregateUrl(aggregate);
  const ok = await copyText(url);
  if (ok) toast('聚合订阅链接已复制', 'success');
  else toast(`复制失败，请手动复制：${url}`, 'error', 6000);
}

function canCreateAggregate(overview) {
  return Boolean(
    overview &&
      overview.configured &&
      overview.reachable &&
      Array.isArray(overview.collections) &&
      overview.collections.length
  );
}

function aggregateStatusHtml(overview, loading, error) {
  if (loading) {
    return `<div class="agg-status">
      <span class="agg-status-icon"><span class="agg-spinner"></span></span>
      <div class="agg-status-body">
        <strong>正在检查 Sub-Store…</strong>
        <p>读取组合订阅与单订阅列表。</p>
      </div>
    </div>`;
  }

  if (error) {
    return `<div class="agg-status warn">
      <span class="agg-status-icon">${icon('alert', 18)}</span>
      <div class="agg-status-body">
        <strong>无法读取 Sub-Store 状态</strong>
        <p>${escapeHtml(error)}</p>
      </div>
      <button type="button" class="btn small ghost" data-agg-recheck>重试</button>
    </div>`;
  }

  if (!overview || !overview.configured) {
    return `<div class="agg-status warn">
      <span class="agg-status-icon">${icon('alert', 18)}</span>
      <div class="agg-status-body">
        <strong>Sub-Store 尚未接入</strong>
        <p>启动 Sub-Store 服务并配置 <code>SUBSTORE_API_URL</code> 与 <code>SUBSTORE_FRONTEND_URL</code> 后重启 ConfigDeck。</p>
      </div>
      <button type="button" class="btn small ghost" data-open-substore>接入说明</button>
    </div>`;
  }

  if (!overview.reachable) {
    return `<div class="agg-status warn">
      <span class="agg-status-icon">${icon('alert', 18)}</span>
      <div class="agg-status-body">
        <strong>无法连接 Sub-Store</strong>
        <p>${escapeHtml(overview.error || '请确认 Sub-Store 容器正在运行，且连接地址填写正确。')}</p>
      </div>
      <button type="button" class="btn small ghost" data-agg-recheck>重试</button>
    </div>`;
  }

  const collections = Array.isArray(overview.collections) ? overview.collections : [];
  const subscriptions = Array.isArray(overview.subscriptions) ? overview.subscriptions : [];
  const names = collections.map((item) => item.name).filter(Boolean);
  const preview = names.slice(0, 4).join('、');
  return `<div class="agg-status ok">
    <span class="agg-status-icon">${icon('check', 17)}</span>
    <div class="agg-status-body">
      <strong>Sub-Store 已连接</strong>
      <p>${collections.length} 个组合订阅 · ${subscriptions.length} 个单订阅${
        preview ? ` · ${escapeHtml(preview)}${names.length > 4 ? ' 等' : ''}` : ' · 还没有组合订阅'
      }</p>
    </div>
    <button type="button" class="link-btn" data-open-substore>打开 Sub-Store ${icon('arrowRight', 13)}</button>
  </div>`;
}

function aggregateCardHtml(aggregate) {
  const ruleCount = Number(aggregate.ruleCount ?? (aggregate.ruleIds || []).length) || 0;
  const cacheLabel = aggregate.cachedBytes ? `缓存 ${formatBytes(aggregate.cachedBytes)}` : '尚未缓存';
  return `
    <article class="aggregate-card" data-agg-id="${aggregate.id}" tabindex="0" role="link" aria-label="${escapeHtml(aggregate.name)}">
      <div class="card-top">
        <span class="status-pill ${aggregate.enabled ? 'on' : ''}">${aggregate.enabled ? '已发布' : '已停用'}</span>
        <button type="button" class="icon-btn card-copy" data-agg-copy="${aggregate.id}" title="复制聚合订阅链接" aria-label="复制聚合订阅链接">${icon('link', 15)}</button>
      </div>
      <h3 class="card-title">${escapeHtml(aggregate.name)}</h3>
      <div class="card-path">${escapeHtml(aggregatePath(aggregate))}</div>
      <div class="agg-card-meta">
        <span class="agg-meta-item">${icon('layers', 13)}${escapeHtml(aggregate.collection)}</span>
        <span class="agg-meta-item">${icon('shield', 13)}${ruleCount} 个规则集</span>
        <span class="agg-meta-item">${icon('database', 13)}${cacheLabel}</span>
      </div>
      <div class="card-foot">
        <span class="card-meta">${timeAgo(aggregate.updatedAt)}更新</span>
        <span class="card-badges">
          ${aggregate.accessToken ? `<span class="mini-badge">${icon('lock', 11)}受保护</span>` : ''}
          <span class="card-edit">配置 ${icon('arrowRight', 13)}</span>
        </span>
      </div>
    </article>`;
}

async function renderAggregates(page) {
  document.title = '订阅聚合 · ConfigDeck';
  let overview = null;
  let loadError = '';

  page.innerHTML = `
    <div class="page-inner aggregates-page">
      <header class="page-head">
        <div class="page-title">
          <h1>订阅聚合</h1>
          <p>把 Sub-Store 组合订阅里的节点，与 ConfigDeck 规则集组合成一份完整的 mihomo 配置，发布为可直接订阅的 YAML。</p>
        </div>
        <div class="page-actions">
          <button type="button" class="btn ghost" id="agg-refresh" disabled>${icon('refresh', 16)}<span>刷新状态</span></button>
          <button type="button" class="btn primary" id="agg-create" disabled>${icon('plus', 16)}<span>新建聚合</span></button>
        </div>
      </header>
      <div id="agg-status">${aggregateStatusHtml(null, true)}</div>
      <div class="grid aggregates-grid" id="aggregate-grid"></div>
    </div>`;

  const grid = page.querySelector('#aggregate-grid');
  const statusEl = page.querySelector('#agg-status');
  const createBtn = page.querySelector('#agg-create');
  const refreshBtn = page.querySelector('#agg-refresh');

  const paintGrid = () => {
    if (!state.aggregates.length) {
      if (!overview && !loadError) {
        grid.innerHTML = `<div class="agg-loading-card"><span class="agg-spinner"></span><span>正在获取聚合列表与 Sub-Store 状态…</span></div>`;
        return;
      }
      const canCreate = canCreateAggregate(overview);
      grid.innerHTML = `
        <div class="empty">
          <div class="empty-icon">${icon('layers', 26)}</div>
          <h2>还没有聚合配置</h2>
          <p>${
            canCreate
              ? '选择一个组合订阅和若干规则集，生成可直接导入 mihomo / Nikki 的完整配置。'
              : '请先接入 Sub-Store，并在 Sub-Store 中创建至少一个组合订阅。'
          }</p>
          ${
            canCreate
              ? `<div class="empty-actions"><button type="button" class="btn primary" data-agg-empty-create>${icon('plus', 16)}新建聚合</button></div>`
              : ''
          }
        </div>`;
      return;
    }
    grid.innerHTML = state.aggregates.map(aggregateCardHtml).join('');
  };

  const paintStatus = () => {
    statusEl.innerHTML = aggregateStatusHtml(overview, false, loadError);
  };

  const updateCreateBtn = () => {
    const allowed = canCreateAggregate(overview);
    createBtn.disabled = !allowed;
    createBtn.title = allowed ? '' : '需要先接入 Sub-Store 并创建组合订阅';
  };

  const openCreate = () => {
    if (!canCreateAggregate(overview)) {
      toast('请先接入 Sub-Store 并创建组合订阅', 'warn');
      return;
    }
    openAggregateModal(null, overview);
  };

  const refreshAll = async () => {
    if (refreshBtn.disabled) return;
    refreshBtn.disabled = true;
    const label = refreshBtn.querySelector('span');
    const originalLabel = label.textContent;
    label.textContent = '刷新中…';
    loadError = '';
    try {
      overview = await api.substoreOverview();
      try {
        const list = await api.aggregates();
        state.aggregates = list.items || [];
      } catch {
        /* 保留当前列表 */
      }
      paintGrid();
      paintStatus();
      updateCreateBtn();
      toast('状态已刷新', 'success');
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      loadError = err.message || '刷新失败';
      paintStatus();
    } finally {
      refreshBtn.disabled = false;
      label.textContent = originalLabel;
    }
  };

  paintGrid();
  updateCreateBtn();

  refreshBtn.addEventListener('click', refreshAll);
  createBtn.addEventListener('click', openCreate);

  statusEl.addEventListener('click', (event) => {
    if (event.target.closest('[data-open-substore]')) {
      go('#/substore');
      return;
    }
    if (event.target.closest('[data-agg-recheck]')) refreshAll();
  });

  grid.addEventListener('click', (event) => {
    const copyBtn = event.target.closest('[data-agg-copy]');
    if (copyBtn) {
      event.stopPropagation();
      const aggregate = state.aggregates.find((item) => item.id === Number(copyBtn.dataset.aggCopy));
      if (aggregate) copyAggregateLink(aggregate);
      return;
    }
    if (event.target.closest('[data-agg-empty-create]')) {
      openCreate();
      return;
    }
    const card = event.target.closest('[data-agg-id]');
    if (card) {
      const aggregate = state.aggregates.find((item) => item.id === Number(card.dataset.aggId));
      if (aggregate) openAggregateModal(aggregate, overview);
    }
  });

  grid.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('[data-agg-id]');
    if (!card) return;
    event.preventDefault();
    const aggregate = state.aggregates.find((item) => item.id === Number(card.dataset.aggId));
    if (aggregate) openAggregateModal(aggregate, overview);
  });

  try {
    overview = await api.substoreOverview();
  } catch (err) {
    if (err.status === 401) {
      handleSessionExpired();
      return;
    }
    loadError = err.message || '无法连接 Sub-Store';
  }

  if (!page.isConnected) return;
  paintGrid();
  paintStatus();
  updateCreateBtn();
  refreshBtn.disabled = false;
}

function aggregatePolicySelect(selected) {
  return AGG_POLICIES.map(
    (policy) =>
      `<option value="${escapeHtml(policy)}" ${policy === selected ? 'selected' : ''}>${escapeHtml(policy)}</option>`
  ).join('');
}

function aggregateRuleRow(resource, checked, policy) {
  return `
    <div class="agg-rule ${checked ? 'selected' : ''}" data-rule-id="${resource.id}">
      <input type="checkbox" id="agg-rule-${resource.id}" data-rule-check ${checked ? 'checked' : ''}>
      <label class="agg-rule-main" for="agg-rule-${resource.id}">
        <span class="agg-rule-name">${escapeHtml(resource.name)}</span>
        <span class="agg-rule-meta">${icon('shield', 11)}${escapeHtml(resource.slug)}${resource.enabled ? '' : ' · 未发布，将跳过'}</span>
      </label>
      <select class="agg-rule-policy" data-rule-policy aria-label="${escapeHtml(resource.name)} 的命中策略" ${checked ? '' : 'disabled'}>
        ${aggregatePolicySelect(policy)}
      </select>
    </div>`;
}

function openAggregateModal(existing, overview) {
  const isEdit = Boolean(existing);
  const initial = existing
    ? {
        name: existing.name,
        slug: existing.slug,
        collection: existing.collection,
        ruleIds: [...(existing.ruleIds || [])],
        rulePolicies: { ...(existing.rulePolicies || {}) },
        accessToken: existing.accessToken || '',
        enabled: existing.enabled !== false,
        options: { ...AGG_DEFAULT_OPTIONS, ...(existing.options || {}) },
        revision: existing.revision,
      }
    : {
        name: '',
        slug: '',
        collection: overview?.collections?.[0]?.name || '',
        ruleIds: [],
        rulePolicies: {},
        accessToken: '',
        enabled: true,
        options: { ...AGG_DEFAULT_OPTIONS },
        revision: null,
      };

  const collectionNames = (overview?.collections || []).map((item) => item.name);
  const collectionChoices = [...collectionNames];
  if (initial.collection && !collectionChoices.includes(initial.collection)) {
    collectionChoices.unshift(initial.collection);
  }
  const collectionOptions = collectionChoices.length
    ? collectionChoices
        .map((name) => {
          const missing = !collectionNames.includes(name);
          return `<option value="${escapeHtml(name)}" ${name === initial.collection ? 'selected' : ''}>${escapeHtml(name)}${missing ? '（Sub-Store 中未找到）' : ''}</option>`;
        })
        .join('')
    : '<option value="">Sub-Store 中没有组合订阅</option>';

  const rules = state.resources
    .filter((resource) => resource.kind === 'mihomo_rules')
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  const selectedRules = new Set(initial.ruleIds.map(Number));
  const ruleRows = rules
    .map((resource) =>
      aggregateRuleRow(
        resource,
        selectedRules.has(resource.id),
        initial.rulePolicies[String(resource.id)] || AGG_GROUPS.proxy
      )
    )
    .join('');

  const tokenEnabled = Boolean(initial.accessToken);
  const bodyHtml = `
    <div class="form-grid">
      <label class="field">
        <span>名称</span>
        <input id="agg-name" maxlength="80" value="${escapeHtml(initial.name)}" placeholder="例如：家庭代理" autocomplete="off" data-autofocus>
      </label>
      <label class="field">
        <span>标识 slug</span>
        <input id="agg-slug" maxlength="64" value="${escapeHtml(initial.slug)}" placeholder="例如：home" autocomplete="off" spellcheck="false">
        <small>发布地址 <code>/sub/&lt;slug&gt;.yaml</code></small>
      </label>
    </div>

    <label class="field">
      <span>节点来源 · Sub-Store 组合订阅</span>
      <select id="agg-collection" ${collectionChoices.length ? '' : 'disabled'}>${collectionOptions}</select>
      <small>组合订阅中的节点会全部写入 <code>proxies</code>。Sub-Store 更新后，聚合配置会在下次请求时自动同步。</small>
    </label>

    <div class="agg-rules-box">
      <div class="agg-rules-head">
        <div>
          <strong>规则集与策略</strong>
          <p>选择要合并进配置的 Nikki 规则集，并指定命中后的策略。</p>
        </div>
        <span class="status-pill">${rules.length} 个可用</span>
      </div>
      <div class="agg-rules-list">
        ${
          ruleRows ||
          '<p class="modal-note">还没有 Nikki 规则集。先到资源列表创建规则集，再回来配置聚合。</p>'
        }
      </div>
    </div>

    <div class="secure-box">
      <label class="switch-row">
        <input type="checkbox" id="agg-token-enabled" ${tokenEnabled ? 'checked' : ''}>
        <span>启用访问密钥</span>
      </label>
      <div class="token-row">
        <input id="agg-token" value="${escapeHtml(initial.accessToken)}" placeholder="至少 6 个字符" spellcheck="false" autocomplete="off" ${tokenEnabled ? '' : 'disabled'}>
        <button type="button" class="btn small" id="agg-gen-token">随机生成</button>
      </div>
      <small>启用后，订阅链接需追加 <code>?token=密钥</code>。复制链接时会自动带上。</small>
    </div>

    <label class="switch-row">
      <input type="checkbox" id="agg-enabled" ${initial.enabled ? 'checked' : ''}>
      <span>发布到公开链接</span>
    </label>

    <details class="agg-advanced">
      <summary>高级选项</summary>
      <div class="form-grid three agg-advanced-grid">
        <label class="field">
          <span>混合端口</span>
          <input id="agg-port" type="number" min="1" max="65535" value="${Number(initial.options.mixedPort) || 7890}">
          <small>写入客户端配置，不监听服务器端口</small>
        </label>
        <label class="field">
          <span>DNS 模式</span>
          <select id="agg-dns">
            <option value="fake-ip" ${initial.options.dns !== 'system' ? 'selected' : ''}>fake-ip（推荐）</option>
            <option value="system" ${initial.options.dns === 'system' ? 'selected' : ''}>system</option>
          </select>
        </label>
        <div class="agg-switches">
          <label class="switch-row">
            <input type="checkbox" id="agg-allow-lan" ${initial.options.allowLan ? 'checked' : ''}>
            <span>允许局域网连接</span>
          </label>
          <label class="switch-row">
            <input type="checkbox" id="agg-ipv6" ${initial.options.ipv6 !== false ? 'checked' : ''}>
            <span>启用 IPv6</span>
          </label>
        </div>
      </div>
    </details>

    <p class="form-error" id="agg-error" hidden></p>`;

  const modal = mountModal({
    title: isEdit ? '编辑聚合配置' : '新建聚合配置',
    subtitle: isEdit
      ? '保存后会重新生成配置；公开链接与客户端无需修改。'
      : '节点来自 Sub-Store，规则来自 ConfigDeck，保存后立即生成完整配置。',
    width: 780,
    bodyHtml,
    footerHtml: `
      ${isEdit ? `<button type="button" class="btn ghost danger-text" data-delete>${icon('trash', 15)}删除</button><span class="foot-spacer"></span>` : ''}
      <button type="button" class="btn ghost" data-cancel>取消</button>
      <button type="button" class="btn" data-preview>${icon('eye', 15)}预览</button>
      <button type="button" class="btn primary" data-save>${isEdit ? '保存并发布' : '创建聚合'}</button>`,
  });

  const nameInput = modal.bodyEl.querySelector('#agg-name');
  const slugInput = modal.bodyEl.querySelector('#agg-slug');
  const collectionSelect = modal.bodyEl.querySelector('#agg-collection');
  const rulesList = modal.bodyEl.querySelector('.agg-rules-list');
  const tokenCheckbox = modal.bodyEl.querySelector('#agg-token-enabled');
  const tokenInput = modal.bodyEl.querySelector('#agg-token');
  const genTokenBtn = modal.bodyEl.querySelector('#agg-gen-token');
  const errorEl = modal.bodyEl.querySelector('#agg-error');
  const previewBtn = modal.footerEl.querySelector('[data-preview]');
  const saveBtn = modal.footerEl.querySelector('[data-save]');
  const deleteBtn = modal.footerEl.querySelector('[data-delete]');

  let busy = false;
  let slugTouched = isEdit;

  const showError = (message) => {
    errorEl.hidden = false;
    errorEl.textContent = message;
  };
  const clearError = () => {
    errorEl.hidden = true;
    errorEl.textContent = '';
  };

  nameInput.addEventListener('input', () => {
    if (slugTouched) return;
    const auto = slugify(nameInput.value);
    if (auto) slugInput.value = auto;
  });
  slugInput.addEventListener('input', () => {
    slugTouched = true;
  });

  rulesList.addEventListener('change', (event) => {
    const check = event.target.closest('[data-rule-check]');
    if (!check) return;
    const row = check.closest('[data-rule-id]');
    if (!row) return;
    row.classList.toggle('selected', check.checked);
    const policy = row.querySelector('[data-rule-policy]');
    if (policy) policy.disabled = !check.checked;
  });

  tokenCheckbox.addEventListener('change', () => {
    tokenInput.disabled = !tokenCheckbox.checked;
    if (tokenCheckbox.checked && !tokenInput.value) tokenInput.value = generateToken();
  });
  genTokenBtn.addEventListener('click', () => {
    tokenInput.value = generateToken();
    tokenInput.disabled = false;
    tokenCheckbox.checked = true;
  });

  const readForm = () => {
    const ruleIds = [];
    const rulePolicies = {};
    rulesList.querySelectorAll('[data-rule-id]').forEach((row) => {
      const check = row.querySelector('[data-rule-check]');
      if (!check || !check.checked) return;
      const id = Number(row.dataset.ruleId);
      ruleIds.push(id);
      rulePolicies[String(id)] = row.querySelector('[data-rule-policy]').value;
    });
    let slug = slugInput.value.trim();
    if (!slug) slug = slugify(nameInput.value.trim()) || `sub-${Math.random().toString(36).slice(2, 6)}`;
    return {
      name: nameInput.value.trim(),
      slug,
      collection: collectionSelect.value,
      ruleIds,
      rulePolicies,
      accessToken: tokenCheckbox.checked ? tokenInput.value.trim() : '',
      enabled: modal.bodyEl.querySelector('#agg-enabled').checked,
      options: {
        mixedPort: Number(modal.bodyEl.querySelector('#agg-port').value),
        allowLan: modal.bodyEl.querySelector('#agg-allow-lan').checked,
        ipv6: modal.bodyEl.querySelector('#agg-ipv6').checked,
        dns: modal.bodyEl.querySelector('#agg-dns').value,
      },
    };
  };

  const validate = (payload) => {
    if (!payload.name) return '请填写名称';
    if (payload.name.length > 80) return '名称不能超过 80 个字符';
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(payload.slug)) {
      return '标识只能包含字母、数字、点、下划线和短横线，且不超过 64 个字符';
    }
    if (!payload.collection) return '请选择 Sub-Store 组合订阅';
    if (payload.accessToken && payload.accessToken.length < 6) return '访问密钥至少需要 6 个字符';
    if (!Number.isInteger(payload.options.mixedPort) || payload.options.mixedPort < 1 || payload.options.mixedPort > 65535) {
      return '混合端口需要在 1 - 65535 之间';
    }
    return '';
  };

  const setBusy = (value) => {
    busy = value;
    saveBtn.disabled = value;
    previewBtn.disabled = value;
    if (deleteBtn) deleteBtn.disabled = value;
  };

  const finishSuccess = (result) => {
    syncAggregateToState(result.aggregate);
    modal.close();
    toast(isEdit ? '聚合配置已更新' : '聚合配置已创建', 'success');
    if (Array.isArray(result.warnings) && result.warnings.length) {
      toast(result.warnings[0], 'warn', 5200);
    }
    render();
  };

  const submit = async () => {
    if (busy) return;
    clearError();
    const payload = readForm();
    const message = validate(payload);
    if (message) {
      showError(message);
      return;
    }
    slugInput.value = payload.slug;
    setBusy(true);
    const label = saveBtn.textContent;
    saveBtn.textContent = '保存中…';
    let revision = initial.revision;
    let force = false;
    try {
      while (true) {
        try {
          const result = isEdit
            ? await api.updateAggregate(existing.id, { ...payload, revision, force })
            : await api.createAggregate(payload);
          finishSuccess(result);
          return;
        } catch (err) {
          if (err.status === 409 && isEdit && !force) {
            const serverAggregate = err.data && err.data.aggregate;
            const ok = await confirmDialog({
              title: '保存冲突',
              message: '该聚合配置已在其他地方被修改。要用当前内容覆盖服务器版本吗？',
              confirmText: '覆盖保存',
              danger: true,
            });
            if (!ok) {
              showError('已取消保存');
              return;
            }
            force = true;
            revision = serverAggregate ? serverAggregate.revision : undefined;
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      if (err.status === 401) {
        modal.close();
        handleSessionExpired();
        return;
      }
      showError(err.message || '保存失败');
    } finally {
      setBusy(false);
      saveBtn.textContent = label;
    }
  };

  const preview = async () => {
    if (busy) return;
    clearError();
    const payload = readForm();
    const message = validate(payload);
    if (message) {
      showError(message);
      return;
    }
    setBusy(true);
    const previewLabel = previewBtn.innerHTML;
    previewBtn.textContent = '生成中…';
    try {
      const result = await api.previewAggregate(payload);
      showAggregatePreview(result);
    } catch (err) {
      if (err.status === 401) {
        modal.close();
        handleSessionExpired();
        return;
      }
      showError(err.message || '预览生成失败');
    } finally {
      setBusy(false);
      previewBtn.innerHTML = previewLabel;
    }
  };

  saveBtn.addEventListener('click', submit);
  previewBtn.addEventListener('click', preview);
  modal.footerEl.querySelector('[data-cancel]').addEventListener('click', () => modal.close());

  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      if (busy) return;
      const ok = await confirmDialog({
        title: '删除聚合配置',
        message: `确定删除「${existing.name}」吗？公开链接 ${aggregatePath(existing)} 会立即失效，此操作不可恢复。`,
        confirmText: '删除聚合',
        danger: true,
      });
      if (!ok) return;
      setBusy(true);
      try {
        await api.deleteAggregate(existing.id);
        state.aggregates = state.aggregates.filter((item) => item.id !== existing.id);
        modal.close();
        toast('聚合配置已删除', 'success');
        render();
      } catch (err) {
        if (err.status === 401) {
          modal.close();
          handleSessionExpired();
          return;
        }
        showError(err.message || '删除失败');
        setBusy(false);
      }
    });
  }

  registerCleanup(() => modal.close());
}

function showAggregatePreview(result) {
  const stats = result.stats || {};
  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  const modal = mountModal({
    title: '聚合配置预览',
    subtitle: '规则集链接会使用当前公开地址；实际发布时会按请求地址重新生成。',
    width: 880,
    bodyHtml: `
      <div class="preview-stats">
        <span class="mini-badge">${icon('globe', 12)}${Number(stats.proxies) || 0} 个节点</span>
        <span class="mini-badge">${icon('shield', 12)}${Number(stats.providers) || 0} 个规则集</span>
        <span class="mini-badge">${icon('code', 12)}${Number(stats.rules) || 0} 条规则</span>
        ${Number(stats.skipped) ? `<span class="mini-badge warn-badge">${Number(stats.skipped)} 个规则集已跳过</span>` : ''}
      </div>
      ${
        warnings.length
          ? `<div class="agg-status warn compact">${icon('alert', 16)}<div class="agg-status-body">${warnings
              .map((warning) => `<p>${escapeHtml(warning)}</p>`)
              .join('')}</div></div>`
          : ''
      }
      <pre class="code-block agg-preview-code">${escapeHtml(result.content || '')}</pre>`,
    footerHtml: `<button type="button" class="btn ghost" data-close>关闭</button><button type="button" class="btn primary" data-copy>${icon('copy', 15)}复制 YAML</button>`,
  });

  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
  modal.footerEl.querySelector('[data-copy]').addEventListener('click', async () => {
    const ok = await copyText(result.content || '');
    toast(ok ? '配置已复制' : '复制失败，请手动选择', ok ? 'success' : 'error');
  });
  registerCleanup(() => modal.close());
}

/* ------------------------------------------------------------------ */
/* Sub-Store 嵌入页                                                     */
/* ------------------------------------------------------------------ */

async function renderSubStore(page) {
  document.title = 'Sub-Store · ConfigDeck';
  page.classList.add('embed-mode');
  page.innerHTML = `<div class="embed-page embed-centered"><span class="agg-spinner"></span><p>正在进入 Sub-Store…</p></div>`;

  try {
    const status = await api.embedStatus();
    if (!page.isConnected) return;
    if (status && status.configured && status.url) {
      // Sub-Store 现在是主界面，ConfigDeck 通过它的菜单嵌入；直接进入，
      // 不再在外层再套一层 iframe。
      window.location.replace(buildSubStoreEntryUrl(status.url));
      return;
    }
    renderSubStoreGuide(page, status, '');
  } catch (err) {
    if (!page.isConnected) return;
    if (err?.status === 401) {
      handleSessionExpired();
      return;
    }
    renderSubStoreGuide(page, null, err?.message || '无法读取嵌入服务状态');
  }
}

function resolvedTheme() {
  const value = document.documentElement.getAttribute('data-theme');
  if (value === 'light' || value === 'dark') return value;
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function buildSubStoreEntryUrl(url) {
  try {
    const next = new URL(url, location.href);
    // 扩展层用 cd_app 找到工作台地址，并把当前主题带过去。
    next.searchParams.set('cd_app', location.origin);
    next.searchParams.set('cd_theme', resolvedTheme());
    return next.toString();
  } catch {
    return url;
  }
}

async function enterSubStore() {
  try {
    const status = await api.embedStatus();
    if (status && status.configured && status.url) {
      window.location.assign(buildSubStoreEntryUrl(status.url));
      return;
    }
  } catch (err) {
    if (err?.status === 401) {
      handleSessionExpired();
      return;
    }
  }
  go('#/substore');
}

function renderSubStoreGuide(page, status, statusError) {
  const embedDown = Boolean(status && status.substoreConfigured && !status.configured);
  const port = status?.port || 8788;
  page.innerHTML = `
    <div class="embed-guide-wrap">
      <div class="embed-guide">
        <span class="embed-guide-icon">${icon('globe', 26)}</span>
        <h1>${embedDown ? '嵌入服务未启动' : 'Sub-Store 尚未接入'}</h1>
        <p>${
          embedDown
            ? `Sub-Store 连接已配置，但嵌入端口 ${port} 未能监听。请检查端口是否被占用，或查看服务端日志。`
            : 'ConfigDeck 已内置 Sub-Store 管理页的登录保护与代理。按下面的步骤完成接入，即可在这里直接使用 Sub-Store。'
        }</p>
        ${statusError ? `<div class="embed-tip error-tip">${icon('alert', 14)}<span>${escapeHtml(statusError)}</span></div>` : ''}
        <ol class="embed-steps">
          <li>
            <strong>启动 Sub-Store 服务</strong>
            <span>使用项目自带的 <code>docker-compose.yml</code>。Sub-Store 只在内部网络运行，不对外暴露端口。</span>
          </li>
          <li>
            <strong>配置连接地址</strong>
            <span>给 ConfigDeck 设置以下环境变量并重启：</span>
            <pre class="code-block">SUBSTORE_API_URL=http://substore:3000
SUBSTORE_FRONTEND_URL=http://substore:3001
EMBED_PORT=${port}</pre>
          </li>
          <li>
            <strong>放行嵌入端口</strong>
            <span>确保反向代理或防火墙允许访问 <code>${port}</code> 端口，或通过 <code>EMBED_PUBLIC_URL</code> 指定对外地址。</span>
          </li>
        </ol>
        <div class="embed-guide-actions">
          <button type="button" class="btn ghost" id="embed-guide-back">返回资源列表</button>
          <button type="button" class="btn primary" id="embed-guide-retry">${icon('refresh', 15)}重新检查</button>
        </div>
      </div>
    </div>`;

  page.querySelector('#embed-guide-back').addEventListener('click', () => go('#/'));
  page.querySelector('#embed-guide-retry').addEventListener('click', () => render());
}

/* ------------------------------------------------------------------ */
/* 设置页                                                               */
/* ------------------------------------------------------------------ */

async function renderSettings(page) {
  document.title = '设置 · ConfigDeck';
  try {
    const data = await api.settings();
    state.settings = data.settings;
  } catch (err) {
    if (err.status === 401) {
      handleSessionExpired();
      return;
    }
  }

  const settings = state.settings || {
    aiBaseUrl: 'https://api.openai.com/v1',
    aiModel: '',
    aiApiKeySet: false,
    aiApiKeyMask: '',
    publicBaseUrl: '',
  };

  page.innerHTML = `
    <div class="page-inner settings-page">
      <header class="page-head">
        <div class="page-title">
          <h1>设置</h1>
          <p>配置 AI 助手、公开链接地址与管理员账号密码。</p>
        </div>
        ${
          embeddedInSubStore
            ? `<div class="page-actions"><button type="button" class="btn ghost" id="embed-logout">${icon('logout', 15)}退出登录</button></div>`
            : ''
        }
      </header>

      <div class="settings-grid">
        <section class="panel wide">
          <div class="panel-head">
            <div class="panel-icon">${icon('sparkles', 18)}</div>
            <div class="panel-heading">
              <h2>AI 助手</h2>
              <p>兼容 OpenAI Chat Completions 协议：DeepSeek、OpenAI、Moonshot、各类中转站均可。</p>
            </div>
            <span class="status-pill ${settings.aiApiKeySet ? 'on' : ''}">${settings.aiApiKeySet ? '已配置' : '未配置'}</span>
          </div>
          <form class="panel-body" id="ai-form">
            <div class="form-grid">
              <label class="field">
                <span>接口地址 baseURL</span>
                <input id="ai-base" value="${escapeHtml(settings.aiBaseUrl)}" placeholder="https://api.deepseek.com/v1" spellcheck="false">
                <small>一般以 <code>/v1</code> 结尾，系统会请求 <code>{baseURL}/chat/completions</code></small>
              </label>
              <label class="field">
                <span>模型</span>
                <input id="ai-model" value="${escapeHtml(settings.aiModel)}" placeholder="deepseek-chat" spellcheck="false">
              </label>
            </div>
            <label class="field">
              <span>API Key</span>
              <div class="input-with-btn">
                <input id="ai-key" type="password" autocomplete="off" spellcheck="false" placeholder="${
                  settings.aiApiKeySet
                    ? `已保存 ${escapeHtml(settings.aiApiKeyMask)}，留空保持不变`
                    : 'sk-...'
                }">
                <button type="button" class="icon-btn" id="toggle-key" title="显示或隐藏密钥">${icon('eye', 16)}</button>
              </div>
              <small>
                密钥使用 AES-256-GCM 加密保存在数据目录。
                ${settings.aiApiKeySet ? '<button type="button" class="link-btn danger-text" id="clear-key">清除密钥</button>' : ''}
              </small>
            </label>
            <div class="panel-actions">
              <button type="button" class="btn ghost" id="test-ai">保存并测试</button>
              <button type="submit" class="btn primary">${icon('save', 15)}保存设置</button>
            </div>
            <p class="form-note" id="ai-note"></p>
          </form>
        </section>

        <section class="panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('globe', 18)}</div>
            <div class="panel-heading">
              <h2>公开地址</h2>
              <p>生成订阅链接时使用的站点地址。</p>
            </div>
          </div>
          <form class="panel-body" id="public-form">
            <label class="field">
              <span>站点访问地址</span>
              <input id="public-base" value="${escapeHtml(settings.publicBaseUrl)}" placeholder="https://config.example.com" spellcheck="false">
              <small>留空则使用浏览器当前地址。放在反向代理后面时建议填写。</small>
            </label>
            <div class="panel-actions">
              <button type="submit" class="btn primary">保存</button>
            </div>
            <p class="form-note" id="public-note"></p>
          </form>
        </section>

        <section class="panel">
          <div class="panel-head">
            <div class="panel-icon">${icon('lock', 18)}</div>
            <div class="panel-heading">
              <h2>管理员账号与密码</h2>
              <p>更新登录账号或密码；修改密码后，所有会话将立即失效。</p>
            </div>
          </div>
          <form class="panel-body" id="password-form">
            <label class="field">
              <span>管理员账号</span>
              <input id="pw-username" value="${escapeHtml((state.me && state.me.username) || 'admin')}" autocomplete="username" spellcheck="false">
            </label>
            <label class="field">
              <span>当前密码</span>
              <input id="pw-current" type="password" autocomplete="current-password">
            </label>
            <div class="form-grid">
              <label class="field">
                <span>新密码（留空则不修改）</span>
                <input id="pw-new" type="password" autocomplete="new-password">
              </label>
              <label class="field">
                <span>确认新密码</span>
                <input id="pw-confirm" type="password" autocomplete="new-password">
              </label>
            </div>
            <small class="field-hint">账号 3 到 32 个字符；密码至少 6 个字符。若通过 <code>ADMIN_PASSWORD</code> 环境变量启动，重启后密码会以环境变量为准。</small>
            <div class="panel-actions">
              <button type="submit" class="btn primary">保存账号与密码</button>
            </div>
            <p class="form-note" id="pw-note"></p>
          </form>
        </section>

        <section class="panel wide about-panel">
          <div class="about-row">
            <div>
              <h2>ConfigDeck <span class="version-tag">v${escapeHtml(version)}</span></h2>
              <p>自托管配置工作台。所有配置保存在本地 SQLite 数据库，不依赖任何外部服务。</p>
            </div>
            <div class="about-tags">
              <span class="mini-badge">${icon('shield', 12)}Nikki</span>
              <span class="mini-badge">${icon('tv', 12)}影视仓</span>
              <span class="mini-badge">${icon('sparkles', 12)}AI</span>
            </div>
          </div>
        </section>
      </div>
    </div>`;

  page.querySelector('#embed-logout')?.addEventListener('click', () => performLogout());

  const aiForm = page.querySelector('#ai-form');
  const aiNote = page.querySelector('#ai-note');
  const keyInput = page.querySelector('#ai-key');
  const keyToggle = page.querySelector('#toggle-key');
  const clearKeyBtn = page.querySelector('#clear-key');

  const updateAiPill = () => {
    const pill = page.querySelector('.status-pill');
    if (!pill) return;
    const configured = Boolean(state.settings && state.settings.aiApiKeySet);
    pill.textContent = configured ? '已配置' : '未配置';
    pill.classList.toggle('on', configured);
  };

  async function persistAiSettings(test = false) {
    const baseUrl = page.querySelector('#ai-base').value.trim();
    const model = page.querySelector('#ai-model').value.trim();
    const key = keyInput.value.trim();
    const payload = { aiBaseUrl: baseUrl, aiModel: model };
    if (key) payload.aiApiKey = key;
    aiNote.className = 'form-note';
    aiNote.textContent = test ? '正在保存并测试连接…' : '正在保存…';
    try {
      const saved = await api.saveSettings(payload);
      state.settings = saved.settings;
      keyInput.value = '';
      if (state.settings.aiApiKeySet) {
        keyInput.placeholder = `已保存 ${state.settings.aiApiKeyMask}，留空保持不变`;
      }
      updateAiPill();
      aiNote.className = 'form-note success-text';
      aiNote.textContent = '设置已保存';
      toast('设置已保存', 'success');
      if (test) {
        aiNote.textContent = '正在测试 AI 接口连接…';
        try {
          const result = await api.testAi();
          aiNote.className = 'form-note success-text';
          aiNote.textContent = `连接成功 · ${result.model} · ${result.latencyMs} ms`;
          toast('AI 接口连接正常', 'success');
        } catch (err) {
          aiNote.className = 'form-note error-text';
          aiNote.textContent = `连接失败：${err.message}`;
          toast('AI 接口连接失败', 'error');
        }
      }
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      aiNote.className = 'form-note error-text';
      aiNote.textContent = err.message;
    }
  }

  aiForm.addEventListener('submit', (event) => {
    event.preventDefault();
    persistAiSettings(false);
  });
  page.querySelector('#test-ai').addEventListener('click', () => persistAiSettings(true));

  keyToggle.addEventListener('click', () => {
    const visible = keyInput.type === 'text';
    keyInput.type = visible ? 'password' : 'text';
    keyToggle.innerHTML = icon(visible ? 'eye' : 'eyeOff', 16);
  });

  clearKeyBtn?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '清除 API Key',
      message: '清除后 AI 助手将无法使用，直到重新填写密钥。',
      confirmText: '清除密钥',
      danger: true,
    });
    if (!ok) return;
    try {
      const saved = await api.saveSettings({ aiApiKey: '' });
      state.settings = saved.settings;
      keyInput.value = '';
      keyInput.placeholder = 'sk-...';
      clearKeyBtn.remove();
      updateAiPill();
      aiNote.className = 'form-note success-text';
      aiNote.textContent = '密钥已清除';
      toast('密钥已清除', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  const publicForm = page.querySelector('#public-form');
  const publicNote = page.querySelector('#public-note');
  publicForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = page.querySelector('#public-base').value.trim();
    publicNote.className = 'form-note';
    publicNote.textContent = '正在保存…';
    try {
      const saved = await api.saveSettings({ publicBaseUrl: value });
      state.settings = saved.settings;
      publicNote.className = 'form-note success-text';
      publicNote.textContent = '公开地址已保存';
      toast('公开地址已保存', 'success');
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      publicNote.className = 'form-note error-text';
      publicNote.textContent = err.message;
    }
  });

  const passwordForm = page.querySelector('#password-form');
  const passwordNote = page.querySelector('#pw-note');
  passwordForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = page.querySelector('#pw-username').value.trim();
    const currentPassword = page.querySelector('#pw-current').value;
    const newPassword = page.querySelector('#pw-new').value;
    const confirmPassword = page.querySelector('#pw-confirm').value;
    const currentUsername = (state.me && state.me.username) || 'admin';
    passwordNote.className = 'form-note';
    if (!username) {
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = '请输入管理员账号';
      return;
    }
    if (!currentPassword) {
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = '请输入当前密码';
      return;
    }
    if (newPassword && newPassword.length < 6) {
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = '新密码至少需要 6 个字符';
      return;
    }
    if (newPassword !== confirmPassword) {
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = '两次输入的新密码不一致';
      return;
    }
    if (!newPassword && username === currentUsername) {
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = '账号和密码都没有变化';
      return;
    }
    passwordNote.textContent = '正在保存…';
    try {
      await api.changePassword({ username, currentPassword, newPassword });
      if (newPassword) {
        toast('密码已更新，请重新登录', 'success');
        state.me = { ...(state.me || {}), authenticated: false };
        state.settings = null;
        state.resources = [];
        history.replaceState(null, '', '#/login');
        render();
        notifyEmbeddedLoggedOut();
      } else {
        state.me = { ...(state.me || {}), username };
        toast('管理员账号已更新', 'success');
        passwordNote.textContent = '管理员账号已更新';
        page.querySelector('#pw-current').value = '';
        page.querySelector('#pw-confirm').value = '';
      }
    } catch (err) {
      if (err.status === 401) return handleSessionExpired();
      passwordNote.className = 'form-note error-text';
      passwordNote.textContent = err.message;
    }
  });
}

/* ------------------------------------------------------------------ */

boot();

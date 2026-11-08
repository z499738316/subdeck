import { api } from './api.js';
import {
  confirmDialog,
  copyText,
  debounce,
  escapeHtml,
  formatDateTime,
  helpButtonHtml,
  icon,
  mountModal,
  openHelpDialog,
  timeAgo,
  toast,
} from './ui.js';

/*
 * 1.32.0 MCP 共享前端能力：
 * - buildEndpointUrl：用当前入口 + 管理页挂载前缀拼地址，复制失败时给出只读输入框；
 * - 内置 subdeck 卡片（id=0，只能启停）；
 * - 按端点参数化的工具开关、Token、导出弹窗。
 *
 * 工具草稿只保存在内存；Token 明文只存在于创建/轮换后的独立弹窗，关闭即清空。
 */

const CATEGORY_ORDER = ['resource', 'content', 'check', 'subscription', 'ai', 'system', 'admin'];

const CATEGORY_LABELS = {
  resource: '资源',
  content: '内容',
  check: '校验',
  subscription: '订阅',
  ai: 'AI 模型',
  system: '系统',
  admin: '管理',
};

const PERMISSION_LABELS = { read: '只读', propose: '提案', admin: '管理' };
const RISK_LABELS = { low: '低风险', medium: '中风险', high: '高风险' };

const FALLBACK_PROFILES = [
  { key: 'readonly', name: '只读', description: '不发起外部请求的读取工具。' },
  { key: 'builder', name: '构建', description: '只读 + 抓取/搜索/实测。' },
  { key: 'full', name: '完整只读', description: '全部非管理只读工具。' },
  { key: 'admin', name: '管理', description: 'P0 与 full 相同；管理工具不通过 MCP 暴露。' },
];

const TOKEN_STATUS_UI = {
  active: { label: '有效', className: 'on' },
  expired: { label: '已过期', className: 'bad' },
  revoked: { label: '已撤销', className: 'pending' },
};

const HEALTH_UI = {
  on: { label: '正常', className: 'on' },
  warn: { label: '警告', className: 'warn' },
  bad: { label: '异常', className: 'bad' },
  unknown: { label: '未检查', className: 'pending' },
};

let tokenModalSeq = 0;

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asList(value) {
  return Array.isArray(value) ? value : [];
}

function errorPayload(err) {
  const data = err && typeof err === 'object' ? err.data : null;
  if (!data || typeof data !== 'object') return null;
  if (data.error && typeof data.error === 'object') return data.error;
  return data;
}

function safeErrorMessage(err, fallback) {
  if (!err) return fallback;
  if (err.status === 0) return '网络连接失败，请检查服务是否正常运行';
  const payload = errorPayload(err);
  const message = payload && typeof payload.message === 'string' ? payload.message.trim() : '';
  if (message) return message;
  if (typeof err.message === 'string' && err.message.trim()) return err.message.trim();
  return fallback;
}

function categoryLabel(id) {
  return CATEGORY_LABELS[id] || String(id || '');
}

function profileLabel(key, profiles = []) {
  const list = Array.isArray(profiles) && profiles.length ? profiles : FALLBACK_PROFILES;
  const found = list.find((item) => (item.key || item.id) === key);
  const name = (found && (found.name || found.label)) || key;
  const base = `${name} ${key}`;
  return key === 'admin' ? `${base}（与 full 相同）` : base;
}

function prefixText(prefix) {
  const value = String(prefix || '');
  if (!value) return '—';
  return value.endsWith('…') ? value : `${value}…`;
}

function healthInfo(status) {
  return HEALTH_UI[status] || HEALTH_UI.unknown;
}

function selectElementText(el) {
  if (!el || typeof window === 'undefined') return;
  try {
    el.focus({ preventScroll: false });
  } catch {
    /* 忽略不可聚焦元素 */
  }
  if (typeof el.select === 'function') {
    el.select();
    return;
  }
  try {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  } catch {
    /* 浏览器不支持时忽略 */
  }
}

/* ------------------------------------------------------------------ */
/* 地址拼装与复制                                                      */
/* ------------------------------------------------------------------ */

/** 当前管理页挂载前缀：去掉末尾 / 与 index.html。 */
export function currentMountPrefix() {
  let pathname = '';
  try {
    pathname = String(window.location.pathname || '');
  } catch {
    pathname = '';
  }
  pathname = pathname.replace(/\/index\.html$/i, '').replace(/\/+$/, '');
  return pathname === '/' ? '' : pathname;
}

/** location.origin + 当前管理页挂载前缀 + path；无法生成绝对地址时返回相对路径。 */
export function buildEndpointUrl(path) {
  const value = String(path || '');
  const suffix = value.startsWith('/') ? value : `/${value}`;
  let origin = '';
  let protocol = '';
  try {
    origin = String(window.location.origin || '');
    protocol = String(window.location.protocol || '');
  } catch {
    origin = '';
    protocol = '';
  }
  if (!origin || origin === 'null' || !/^https?:$/.test(protocol)) return suffix;
  return `${origin}${currentMountPrefix()}${suffix}`;
}

function hasAbsoluteEndpoint() {
  try {
    return (
      Boolean(window.location.origin) &&
      window.location.origin !== 'null' &&
      /^https?:$/.test(String(window.location.protocol || ''))
    );
  } catch {
    return false;
  }
}

function fallbackInput(container, url) {
  if (!container || typeof document === 'undefined') return null;
  const existing = container.querySelector('[data-mcp-url-fallback]');
  if (existing) {
    existing.value = url;
    selectElementText(existing);
    return existing;
  }
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'mono-input mcp-url-fallback';
  input.dataset.mcpUrlFallback = '';
  input.readOnly = true;
  input.value = url;
  input.setAttribute('aria-label', 'MCP 地址（复制失败，请手动复制）');
  const code = container.querySelector('[data-mcp-url], .mcp-builtin-url-value, [data-mcp-agg-url]');
  if (code) code.replaceWith(input);
  else container.appendChild(input);
  selectElementText(input);
  return input;
}

/**
 * 复制端点地址。成功时短暂显示“已复制”；失败时把地址展示区替换为只读输入框。
 * 返回值：true 表示已复制到剪贴板。
 */
export async function copyEndpointUrl({
  path,
  container = null,
  button = null,
  successMessage = '已复制直连地址',
} = {}) {
  const url = buildEndpointUrl(path);
  let ok = false;
  try {
    ok = await copyText(url);
  } catch {
    ok = false;
  }
  if (ok) {
    if (button) {
      const original = button.innerHTML;
      button.textContent = '已复制';
      window.setTimeout(() => {
        if (button.isConnected) button.innerHTML = original;
      }, 1500);
    }
    if (hasAbsoluteEndpoint()) toast(successMessage, 'success');
    else toast('无法获取当前访问地址，已复制相对路径', 'warn');
    return true;
  }
  fallbackInput(container, url);
  toast('复制失败，请手动选择并复制', 'error');
  return false;
}

/** 从触发按钮读取 data-copy-path；没有 path 时退化为按钮所在卡片里的展示地址。 */
export function copyEndpointFromButton(button, { successMessage } = {}) {
  if (!button) return Promise.resolve(false);
  const path = String(button.dataset.copyPath || '');
  if (!path) return Promise.resolve(false);
  const container =
    button.closest('.mcp-url-line, .mcp-builtin-url, .mcp-agg-url') ||
    button.closest('[data-mcp-card], [data-mcp-builtin], [data-mcp-row], [data-mcp-agg-card], [data-mcp-agg-detail]') ||
    button.parentElement;
  return copyEndpointUrl({
    path,
    container,
    button,
    successMessage: successMessage || button.dataset.copySuccess || '已复制直连地址',
  });
}

/* ------------------------------------------------------------------ */
/* 内置数据归一化                                                      */
/* ------------------------------------------------------------------ */

export function normalizeBuiltin(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const health = item.health && typeof item.health === 'object' ? item.health : {};
  return {
    id: 0,
    builtin: true,
    locked: true,
    name: typeof item.name === 'string' && item.name ? item.name : 'subdeck',
    slug: typeof item.slug === 'string' && item.slug ? item.slug : 'subdeck',
    transport: typeof item.transport === 'string' && item.transport ? item.transport : 'http',
    directPath: typeof item.directPath === 'string' && item.directPath ? item.directPath : '/mcp/s/subdeck',
    aliasPath: typeof item.aliasPath === 'string' && item.aliasPath ? item.aliasPath : '/mcp',
    enabled: Boolean(item.enabled),
    directEnabled: true,
    totalToolCount: num(item.totalToolCount),
    exposedToolCount: num(item.exposedToolCount),
    readonlyToolCount: num(item.readonlyToolCount),
    availableToolCount: Number.isFinite(Number(item.availableToolCount))
      ? num(item.availableToolCount)
      : num(item.effectiveToolCount),
    effectiveToolCount: num(item.effectiveToolCount),
    tokenCount: num(item.tokenCount),
    activeTokenCount: num(item.activeTokenCount),
    expiredTokenCount: num(item.expiredTokenCount),
    revokedTokenCount: num(item.revokedTokenCount),
    healthStatus: typeof health.status === 'string' ? health.status : item.enabled ? 'on' : 'unknown',
    lastCheckAt: typeof item.lastCheckAt === 'string' ? item.lastCheckAt : '',
    lastError: typeof item.lastError === 'string' ? item.lastError : '',
    publicUrlAvailable: Boolean(item.publicUrlAvailable),
    toolsVersion: num(item.toolsVersion),
  };
}

/* ------------------------------------------------------------------ */
/* 内置卡片                                                            */
/* ------------------------------------------------------------------ */

function skeletonCardHtml() {
  return `<article class="resource-card card-skeleton mcp-builtin-card mcp-builtin-skeleton" data-mcp-builtin aria-busy="true" aria-label="正在读取内置 MCP">
    <div class="card-top"><span class="sk-chip"></span></div>
    <div class="card-title sk-title"></div>
    <div class="card-path sk-path"></div>
    <div class="card-desc sk-desc"></div>
    <div class="card-meta"><span class="sk-meta"></span></div>
    <div class="card-extension"><span class="sk-meta"></span></div>
    <div class="card-foot"><span class="sk-foot"></span></div>
  </article>`;
}

function missingCardHtml(error) {
  return `<article class="resource-card mcp-builtin-card mcp-builtin-missing" data-mcp-builtin>
    <div class="card-top">
      <span class="kind-chip kind-mcp">MCP 内置</span>
    </div>
    <h3 class="card-title"><strong class="mcp-name">未读取到内置 MCP</strong></h3>
    <p class="card-desc mcp-builtin-note">${
      error
        ? `加载失败：${escapeHtml(error)}`
        : '内置 MCP 状态随服务器列表一起加载；加载失败后重试即可。'
    }</p>
    <div class="card-foot">
      <span class="card-foot-left"></span>
      <div class="card-foot-right">
        <span class="card-ops mcp-builtin-actions">
          <button type="button" class="btn small ghost" data-mcp-builtin-retry>${icon(
            'refresh',
            14
          )}重试</button>
        </span>
      </div>
    </div>
  </article>`;
}

function builtinTokenSummary(builtin) {
  if (!builtin.tokenCount) return 'Token 0 个';
  return `Token ${builtin.tokenCount} 个（可用 ${builtin.activeTokenCount}）`;
}

function builtinStatHtml(kind, label, value) {
  return `<span class="mcp-builtin-stat" data-mcp-builtin-stat="${kind}">${escapeHtml(
    label
  )} <strong>${escapeHtml(String(value))}</strong></span>`;
}

/**
 * 内置 subdeck 卡：名称固定 subdeck，只能启停；不渲染编辑、删除、直连开关。
 */
export function builtinCardHtml(builtin, { loading = false, missing = false, error = '' } = {}) {
  if (loading) return skeletonCardHtml();
  if (!builtin) return missing ? missingCardHtml(error) : '';
  const health = healthInfo(builtin.enabled ? builtin.healthStatus : 'unknown');
  const directUrl = buildEndpointUrl(builtin.directPath);
  const aliasUrl = buildEndpointUrl(builtin.aliasPath);
  const note = builtin.enabled
    ? '直连固定开启；只读工具默认开启，写/提案工具不会通过端点暴露。'
    : '已停用：/mcp 与 /mcp/s/subdeck 返回 403（server_disabled）；Token 保留，重新启用后恢复。';
  return `<article class="resource-card mcp-builtin-card" data-mcp-builtin>
    <div class="card-top">
      <span class="kind-chip kind-mcp">MCP 内置</span>
      <div class="card-top-actions mcp-builtin-head-actions">
        <span class="mcp-lock-badge" data-mcp-lock title="内置项不可删除、改名、改 slug 或改传输方式">${icon(
          'lock',
          14
        )}锁定</span>
        <span class="mini-badge mcp-transport-badge">${escapeHtml(
          String(builtin.transport || 'http').toUpperCase()
        )}</span>
        ${helpButtonHtml('mcp-builtin', '连接排查')}
      </div>
    </div>
    <h3 class="card-title"><strong class="mcp-name">subdeck</strong></h3>
    <div class="card-path">内置 · 只读资源</div>
    <p class="card-desc mcp-builtin-note">${escapeHtml(note)}</p>
    <div class="card-meta mcp-builtin-meta">
      <span class="mcp-builtin-health">健康 <span class="status-pill ${health.className}">${health.label}</span></span>
      <span class="meta-dot">·</span>
      <span>${builtin.enabled ? '已启用' : '已停用'}</span>
      <span class="meta-dot">·</span>
      <span>直连固定开启</span>
    </div>
    <div class="card-extension mcp-builtin-extension">
      <div class="mcp-builtin-url">
        <span class="mcp-builtin-url-label">直连地址</span>
        <code class="mcp-builtin-url-value" data-mcp-url>${escapeHtml(directUrl)}</code>
        <button type="button" class="btn small ghost" data-mcp-copy-url data-copy-path="${escapeHtml(
          builtin.directPath
        )}" data-copy-success="已复制直连地址" aria-label="复制 subdeck 的直连地址">${icon(
          'copy',
          14
        )}复制地址</button>
      </div>
      <div class="mcp-builtin-url">
        <span class="mcp-builtin-url-label">别名</span>
        <code class="mcp-builtin-url-value" data-mcp-url>${escapeHtml(aliasUrl)}</code>
        <button type="button" class="btn small ghost" data-mcp-copy-url data-copy-path="${escapeHtml(
          builtin.aliasPath
        )}" data-copy-success="已复制直连地址" aria-label="复制 subdeck 的别名地址">${icon(
          'copy',
          14
        )}复制地址</button>
      </div>
      <div class="mcp-builtin-stats">
        <div class="mcp-builtin-stat-line">
          ${builtinStatHtml('total', '工具总数', builtin.totalToolCount)}
          <span class="mcp-builtin-stat-sep">·</span>
          ${builtinStatHtml('exposed', '可暴露', builtin.exposedToolCount)}
          <span class="mcp-builtin-stat-sep">·</span>
          ${builtinStatHtml('readonly', '只读', builtin.readonlyToolCount)}
          <span class="mcp-builtin-stat-sep">·</span>
          ${builtinStatHtml('available', '当前可用', builtin.availableToolCount)}
          ${helpButtonHtml('mcp-builtin-count', '工具数口径')}
        </div>
        <div class="mcp-builtin-stat-line">
          <span class="mcp-builtin-stat">${escapeHtml(builtinTokenSummary(builtin))}</span>
        </div>
      </div>
    </div>
    <div class="card-foot mcp-builtin-foot">
      <div class="card-foot-left">
        <label class="switch-row mcp-builtin-toggle-row">
          <input type="checkbox" data-mcp-builtin-toggle${builtin.enabled ? ' checked' : ''} aria-label="启用 subdeck">
          <span>${builtin.enabled ? '已启用' : '已停用'}</span>
        </label>
      </div>
      <div class="card-foot-right">
        <span class="card-ops mcp-builtin-actions">
          <button type="button" class="btn small ghost" data-mcp-builtin-tools>${icon(
            'settings',
            14
          )}配置工具</button>
          <button type="button" class="btn small ghost" data-mcp-builtin-tokens>${icon(
            'key',
            14
          )}Token 管理</button>
          <button type="button" class="btn small ghost" data-mcp-builtin-export>${icon(
            'download',
            14
          )}导出配置</button>
        </span>
      </div>
    </div>
  </article>`;
}

function builtinConnectHelpHtml() {
  return `<p><strong>401</strong>：未带 Token，或 Token 错误 / 过期 / 撤销。请到「Token 管理」创建或轮换。</p>
    <p><strong>403 server_disabled</strong>：内置 MCP 已停用。打开卡片开关后，同一 Token 会自动恢复。</p>
    <p><strong>429 rate_limited</strong>：超过限流。按响应中的 <code>Retry-After</code> 重试；操作日志可查 <code>mcp.rate_limited</code>。</p>
    <p><strong>404 / 5xx</strong>：检查当前访问地址、反向代理与 <code>/mcp</code> 路径。</p>
    <p>地址由当前管理页入口拼接，不再依赖公开地址配置。</p>`;
}

function builtinCountHelpHtml(trigger) {
  const card = trigger?.closest?.('[data-mcp-builtin]');
  const read = (kind) => {
    const el = card?.querySelector(`[data-mcp-builtin-stat="${kind}"] strong`);
    return el ? el.textContent.trim() : '—';
  };
  return `<p>工具总数 ${read('total')}：内置工具注册表中的全部工具。</p>
    <p>可暴露 ${read('exposed')}：非写工具，MCP 端点的暴露上限。</p>
    <p>只读 ${read('readonly')}：Profile <code>readonly</code> 允许的工具数。</p>
    <p>当前可用 ${read('available')}：同时满足分类开、工具开关开与依赖可用；例如 <code>web_search</code> 的联网依赖不可用时会比可暴露数少。</p>
    <p>四项均来自接口字段，网页 AI 不受这些开关影响。</p>`;
}

export function openBuiltinHelp(trigger) {
  if (!trigger) return;
  const scope = String(trigger.dataset?.helpScope || 'mcp-builtin');
  if (scope === 'mcp-builtin-count') {
    openHelpDialog({
      trigger,
      title: '内置工具数口径',
      scope,
      bodyHtml: builtinCountHelpHtml(trigger),
    });
    return;
  }
  openHelpDialog({
    trigger,
    title: '连接排查',
    scope: scope || 'mcp-builtin',
    bodyHtml: builtinConnectHelpHtml(),
  });
}

/* ------------------------------------------------------------------ */
/* 内置启停                                                            */
/* ------------------------------------------------------------------ */

export async function toggleBuiltinEnabled({ builtin, input, onSessionExpired } = {}) {
  if (!builtin || !input) return null;
  const enabled = Boolean(input.checked);
  if (!enabled) {
    const confirmed = await confirmDialog({
      title: '停用内置 MCP？',
      message:
        '/mcp 与 /mcp/s/subdeck 将返回 403（server_disabled）；Token 保留，重新启用后恢复；已连接客户端会断开。',
      confirmText: '停用',
      danger: true,
    });
    if (!confirmed) {
      input.checked = true;
      return null;
    }
  }
  input.disabled = true;
  input.setAttribute('aria-busy', 'true');
  try {
    const data = await api.updateMcpServer(0, { enabled });
    const saved = normalizeBuiltin(data?.server || { ...builtin, enabled });
    toast(enabled ? '已启用内置 MCP' : '已停用内置 MCP，Token 已保留', 'success');
    return saved;
  } catch (err) {
    input.checked = !enabled;
    input.disabled = false;
    input.removeAttribute('aria-busy');
    if (err && err.status === 401) {
      onSessionExpired?.();
      return null;
    }
    toast(safeErrorMessage(err, '状态更新失败，请稍后重试'), 'error');
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 工具配置弹窗                                                        */
/* ------------------------------------------------------------------ */

function normalizeTool(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const name = typeof item.name === 'string' ? item.name : '';
  const finalName =
    typeof item.finalName === 'string' && item.finalName ? item.finalName : name;
  return {
    key: finalName,
    name,
    finalName,
    originalName:
      typeof item.originalName === 'string' && item.originalName
        ? item.originalName
        : typeof item.toolName === 'string' && item.toolName
          ? item.toolName
          : name,
    title: typeof item.title === 'string' ? item.title : '',
    label:
      typeof item.label === 'string' && item.label
        ? item.label
        : typeof item.title === 'string' && item.title
          ? item.title
          : finalName,
    description: typeof item.description === 'string' ? item.description : '',
    category: typeof item.category === 'string' ? item.category : '',
    permission: PERMISSION_LABELS[item.permission] ? item.permission : 'read',
    risk: RISK_LABELS[item.risk] ? item.risk : 'low',
    riskKind: typeof item.riskKind === 'string' ? item.riskKind : '',
    riskNotes: typeof item.riskNotes === 'string' ? item.riskNotes : '',
    mcpExposed: item.mcpExposed !== false,
    defaultEnabled: Boolean(item.defaultEnabled),
    enabled: Boolean(item.enabled),
    available: item.available !== false,
    unavailableReason: typeof item.unavailableReason === 'string' ? item.unavailableReason : '',
    lastUsedAt: typeof item.lastUsedAt === 'string' ? item.lastUsedAt : '',
    serverId: Number.isFinite(Number(item.serverId)) ? Number(item.serverId) : 0,
    serverName: typeof item.serverName === 'string' ? item.serverName : '',
    serverSlug: typeof item.serverSlug === 'string' ? item.serverSlug : '',
    memberEnabled: item.memberEnabled === undefined ? true : Boolean(item.memberEnabled),
  };
}

function normalizeCategory(raw, fallbackId = '') {
  const item = raw && typeof raw === 'object' ? raw : {};
  const id = String(item.id || item.key || fallbackId);
  const triState = ['on', 'off', 'partial'].includes(item.triState)
    ? item.triState
    : ['on', 'off', 'partial'].includes(item.state)
      ? item.state
      : 'off';
  return {
    id,
    key: id,
    name: typeof item.name === 'string' && item.name ? item.name : categoryLabel(id),
    label:
      typeof item.label === 'string' && item.label
        ? item.label
        : typeof item.name === 'string' && item.name
          ? item.name
          : categoryLabel(id),
    description: typeof item.description === 'string' ? item.description : '',
    defaultEnabled: Boolean(item.defaultEnabled),
    toolCount: num(item.toolCount),
    exposedCount: num(item.exposedCount),
    enabledCount: num(item.enabledCount),
    availableCount: num(item.availableCount),
    triState,
    available: item.available !== false,
    unavailableReason: typeof item.unavailableReason === 'string' ? item.unavailableReason : '',
  };
}

function normalizeToolsResponse(raw, { groups = false } = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawTools = asList(source.tools);
  const tools = rawTools.map(normalizeTool).filter((tool) => tool.key);
  const duplicates = new Map();
  for (const tool of tools) duplicates.set(tool.key, (duplicates.get(tool.key) || 0) + 1);
  for (const tool of tools) {
    if (duplicates.get(tool.key) > 1) {
      tool.available = false;
      tool.unavailableReason = tool.unavailableReason || '名称冲突';
    }
  }
  const rawCategories = asList(source.categories);
  const categories = [];
  const seen = new Set();
  const addCategory = (category) => {
    if (!category.id || seen.has(category.id)) return;
    seen.add(category.id);
    categories.push(category);
  };
  if (!groups) {
    for (const id of CATEGORY_ORDER) {
      const found = rawCategories.find((item) => String(item?.id || item?.key || '') === id);
      if (found) addCategory(normalizeCategory(found, id));
      else if (tools.some((tool) => tool.category === id)) {
        addCategory(normalizeCategory({ id, defaultEnabled: id !== 'admin' }, id));
      }
    }
    for (const item of rawCategories) addCategory(normalizeCategory(item));
    for (const tool of tools) {
      if (!seen.has(tool.category)) addCategory(normalizeCategory({ id: tool.category }));
    }
  }
  return {
    tools,
    categories,
    profiles: asList(source.profiles),
    totalToolCount: num(source.totalToolCount),
    exposedToolCount: num(source.exposedToolCount),
    readonlyToolCount: num(source.readonlyToolCount),
    availableToolCount: num(source.availableToolCount),
    notice: typeof source.notice === 'string' ? source.notice : '',
  };
}

function toolUnavailableNote(tool) {
  if (!tool.available) return tool.unavailableReason || '不可用';
  if (tool.mcpExposed === false) return 'P0 不通过 MCP 暴露，仅网页 AI 可用';
  return '';
}

function toolsModalHtml(notice) {
  return `<div class="mcp-tools-modal" data-mcp-tools-modal>
    <p class="mcp-tools-notice" data-mcp-tools-notice>${escapeHtml(notice)}</p>
    <div class="mcp-tools-toolbar">
      <div class="mcp-tools-filter">
        <input type="search" data-mcp-tools-search placeholder="搜索工具名称/描述…" aria-label="搜索工具" autocomplete="off">
      </div>
      <div class="mcp-tools-bulk">
        <label class="switch-row mcp-tools-only">
          <input type="checkbox" data-mcp-tools-only>
          <span>仅显示已启用</span>
        </label>
        <button type="button" class="btn small ghost" data-mcp-tools-select-all>全选</button>
        <button type="button" class="btn small ghost" data-mcp-tools-select-none>全不选</button>
        <button type="button" class="btn small ghost" data-mcp-tools-reset>恢复默认</button>
      </div>
    </div>
    <p class="mcp-tools-summary" data-mcp-tools-summary aria-live="polite"></p>
    <p class="mcp-tools-feedback" data-mcp-tools-feedback role="status" hidden></p>
    <p class="mcp-tools-filter-note" data-mcp-tools-filter-note hidden>筛选只影响显示，全选/全不选作用于全部工具。</p>
    <div class="mcp-tools-list" data-mcp-tools-list aria-live="polite" aria-busy="true"></div>
    <p class="form-error mcp-tools-error" data-mcp-tools-error role="alert" hidden></p>
  </div>`;
}

/**
 * 按端点配置工具。
 * endpointType: resource | aggregation；endpointId=0 表示内置 subdeck。
 */
export function openMcpToolsDialog({
  endpointType = 'resource',
  endpointId = 0,
  name = '',
  slug = '',
  builtin = false,
  onSessionExpired,
  onSaved,
  onAddMember,
} = {}) {
  const isAggregation = endpointType === 'aggregation';
  const isBuiltin = builtin || (!isAggregation && Number(endpointId) === 0);
  let data = null;
  let categories = [];
  let tools = [];
  let loading = true;
  let error = '';
  let saving = false;
  let saved = false;
  let search = '';
  let onlyEnabled = false;
  let loadSeq = 0;
  const collapsed = new Set();
  const draft = { categories: new Map(), tools: new Map() };
  let baseline = '';

  const notice = isBuiltin
    ? '只读工具默认开启；写/提案工具不会通过端点暴露。'
    : isAggregation
      ? '外部 MCP 无法识别读写；新发现工具默认关闭，请确认用途后开启。成员停用后其工具不可用；聚合工具名始终带成员前缀。'
      : '外部 MCP 无法识别读写；新发现工具默认关闭，请确认用途后开启。';

  const modal = mountModal({
    title: `配置工具 · ${name || 'MCP'}`,
    subtitle: isAggregation ? '工具名始终为 <成员 slug>__<工具名>' : '',
    width: 920,
    trapFocus: true,
    bodyHtml: toolsModalHtml(notice),
    footerHtml: `<button type="button" class="btn ghost" data-mcp-tools-cancel>取消</button>
      <button type="button" class="btn primary" data-mcp-tools-save disabled>${icon(
        'save',
        15
      )}保存</button>`,
    beforeClose: async () => {
      if (saved || !isDirty()) return true;
      return confirmDialog({
        title: '放弃未保存的工具配置？',
        message: '关闭后当前草稿会被丢弃，服务端配置不会改变。',
        confirmText: '放弃修改',
        danger: true,
      });
    },
    onClose: () => {
      loadSeq += 1;
      scheduleSearch.cancel();
    },
  });

  const body = modal.bodyEl;
  if (!body) return;
  const listEl = body.querySelector('[data-mcp-tools-list]');
  const summaryEl = body.querySelector('[data-mcp-tools-summary]');
  const filterNoteEl = body.querySelector('[data-mcp-tools-filter-note]');
  const errorEl = body.querySelector('[data-mcp-tools-error]');
  const searchInput = body.querySelector('[data-mcp-tools-search]');
  const onlyInput = body.querySelector('[data-mcp-tools-only]');
  const saveBtn = modal.footerEl?.querySelector('[data-mcp-tools-save]');
  const cancelBtn = modal.footerEl?.querySelector('[data-mcp-tools-cancel]');

  const scheduleSearch = debounce(() => {
    search = String(searchInput?.value || '');
    renderTools();
  }, 120);

  searchInput?.addEventListener('input', scheduleSearch);
  onlyInput?.addEventListener('change', () => {
    onlyEnabled = Boolean(onlyInput.checked);
    renderTools();
  });
  body.querySelector('[data-mcp-tools-select-all]')?.addEventListener('click', applySelectAll);
  body.querySelector('[data-mcp-tools-select-none]')?.addEventListener('click', applySelectNone);
  body.querySelector('[data-mcp-tools-reset]')?.addEventListener('click', () => void applyReset());
  cancelBtn?.addEventListener('click', () => modal.close());
  saveBtn?.addEventListener('click', () => void submit());
  body.addEventListener('change', onListChange);
  body.addEventListener('click', onListClick);

  void load();

  function categoryTools(categoryId) {
    return tools.filter((tool) => tool.category === categoryId);
  }

  function exposedTools(categoryId) {
    return categoryTools(categoryId).filter((tool) => tool.mcpExposed && tool.available);
  }

  function isDraftOn(tool) {
    if (!isBuiltin) return Boolean(draft.tools.get(tool.key));
    return Boolean(draft.categories.get(tool.category)) && Boolean(draft.tools.get(tool.key));
  }

  function isEffectiveOn(tool) {
    return isDraftOn(tool) && tool.available && tool.mcpExposed !== false;
  }

  function categoryTriState(categoryId) {
    const exposed = exposedTools(categoryId);
    if (!exposed.length) return 'off';
    let on = 0;
    for (const tool of exposed) if (isDraftOn(tool)) on += 1;
    if (on === 0) return 'off';
    return on === exposed.length ? 'on' : 'partial';
  }

  function payload() {
    if (isBuiltin) {
      const categoryDraft = {};
      for (const category of categories) {
        categoryDraft[category.id] = Boolean(draft.categories.get(category.id));
      }
      const toolDraft = {};
      for (const tool of tools) {
        // 后端会拒绝写/提案/未暴露工具，即使值为 false；只提交 MCP 可暴露工具。
        if (!tool.mcpExposed) continue;
        toolDraft[tool.name] = Boolean(draft.tools.get(tool.key));
      }
      return { categories: categoryDraft, tools: toolDraft };
    }
    return {
      tools: tools.map((tool) => ({
        name: isAggregation ? tool.finalName : tool.name,
        enabled: Boolean(draft.tools.get(tool.key)),
      })),
    };
  }

  function serializeDraft() {
    return JSON.stringify(payload());
  }

  function isDirty() {
    return Boolean(data) && !loading && !error && serializeDraft() !== baseline;
  }

  function resetDraft() {
    draft.categories.clear();
    draft.tools.clear();
    for (const category of categories) {
      draft.categories.set(category.id, category.triState !== 'off');
    }
    for (const tool of tools) {
      const defaultOn = isBuiltin ? tool.defaultEnabled : false;
      draft.tools.set(tool.key, Boolean(tool.enabled ?? defaultOn));
    }
    // 外部/聚合在接口未返回 enabled 字段时按默认关闭处理。
    if (!isBuiltin) {
      for (const tool of tools) draft.tools.set(tool.key, Boolean(tool.enabled));
    }
  }

  function updateSaveState() {
    if (!saveBtn) return;
    const disabled = saving || loading || Boolean(error) || !data || !isDirty();
    saveBtn.disabled = disabled;
    saveBtn.setAttribute('aria-busy', saving ? 'true' : 'false');
    saveBtn.textContent = saving ? '保存中…' : '保存';
  }

  function updateSummary() {
    if (!summaryEl) return;
    if (!data || loading) {
      summaryEl.textContent = loading ? '正在读取工具配置…' : '';
      return;
    }
    let enabledCount = 0;
    let unavailable = 0;
    for (const tool of tools) {
      if (isDraftOn(tool)) enabledCount += 1;
      if (!tool.available || tool.mcpExposed === false) unavailable += 1;
    }
    summaryEl.textContent = `共 ${tools.length} 个，已启用 ${enabledCount} 个；不可用 ${unavailable} 个`;
  }

  function updateFilterNote() {
    if (!filterNoteEl) return;
    const active = Boolean(search.trim()) || onlyEnabled;
    filterNoteEl.hidden = !active;
    if (active) {
      filterNoteEl.textContent = `筛选只影响显示，全选/全不选作用于全部 ${tools.length} 个工具。`;
    }
  }

  function syncCategoryInputs() {
    if (!listEl) return;
    for (const input of listEl.querySelectorAll('[data-mcp-tools-category-toggle]')) {
      const id = input.dataset.mcpToolsCategoryToggle || '';
      const tri = categoryTriState(id);
      input.indeterminate = tri === 'partial';
      input.setAttribute('aria-checked', tri === 'partial' ? 'mixed' : tri === 'on' ? 'true' : 'false');
    }
  }

  function toolBadges(tool) {
    if (isBuiltin) {
      const permission = PERMISSION_LABELS[tool.permission] || '只读';
      const risk = RISK_LABELS[tool.risk] || '低风险';
      return `<span class="mini-badge mcp-tools-badge">${permission}</span><span class="mini-badge mcp-tools-badge">${risk}</span>`;
    }
    if (isAggregation) {
      return tool.memberEnabled
        ? ''
        : '<span class="mini-badge warn-badge mcp-tools-badge">成员已停用</span>';
    }
    return '';
  }

  function toolHtml(tool) {
    const checked = isDraftOn(tool);
    const disabled = !tool.available || tool.mcpExposed === false;
    const reason = toolUnavailableNote(tool);
    const lastUsed =
      isBuiltin && tool.lastUsedAt
        ? `<span class="mcp-tools-last" title="${escapeHtml(
            formatDateTime(tool.lastUsedAt) || ''
          )}">最近使用 ${escapeHtml(
            timeAgo(tool.lastUsedAt) || formatDateTime(tool.lastUsedAt)
          )}</span>`
        : '';
    const displayName = isAggregation ? tool.finalName : tool.label || tool.name;
    const secondaryName = isAggregation
      ? tool.originalName && tool.originalName !== tool.finalName
        ? tool.originalName
        : ''
      : tool.name && tool.name !== displayName
        ? tool.name
        : '';
    return `<label class="mcp-tools-tool${disabled ? ' is-unavailable' : ''}" data-mcp-tool-row="${escapeHtml(
      tool.key
    )}"${isAggregation ? ` data-mcp-tool-final="${escapeHtml(tool.finalName)}"` : ''}>
      <input type="checkbox" data-mcp-tool="${escapeHtml(
        tool.key
      )}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''} aria-label="启用 ${escapeHtml(
        displayName
      )}">
      <span class="mcp-tools-tool-main">
        <span class="mcp-tools-tool-title">
          <strong>${escapeHtml(displayName)}</strong>
          ${secondaryName ? `<code class="mcp-tools-tool-name">${escapeHtml(secondaryName)}</code>` : ''}
          ${isAggregation ? `<code class="mcp-tool-name-final">${escapeHtml(tool.finalName)}</code>` : ''}
        </span>
        <span class="mcp-tools-tool-desc">${escapeHtml(tool.description)}</span>
        <span class="mcp-tools-tool-badges">${toolBadges(tool)}${lastUsed}</span>
        ${
          reason
            ? `<span class="mcp-tools-tool-reason" data-mcp-tool-unavailable>${escapeHtml(
                reason
              )}</span>`
            : ''
        }
        ${
          isBuiltin && tool.risk === 'high' && tool.riskNotes
            ? `<span class="mcp-tools-risk-note">${escapeHtml(tool.riskNotes)}</span>`
            : ''
        }
      </span>
    </label>`;
  }

  function categoryHtml(category, toolList, expanded) {
    const exposed = toolList.filter((tool) => tool.mcpExposed);
    const exposedCount = category.exposedCount || exposed.length;
    let onCount = 0;
    for (const tool of exposed) if (isDraftOn(tool)) onCount += 1;
    const tri = categoryTriState(category.id);
    const note =
      category.unavailableReason ||
      (category.id === 'admin' ? '管理工具 P0 不通过 MCP 暴露' : category.description);
    const disabled = !category.available;
    return `<section class="mcp-tools-category" data-mcp-tools-category="${escapeHtml(
      category.id
    )}">
      <div class="mcp-tools-category-head">
        <input type="checkbox" data-mcp-tools-category-toggle="${escapeHtml(
          category.id
        )}"${tri === 'on' ? ' checked' : ''}${
          disabled ? ' disabled' : ''
        } aria-checked="${tri === 'partial' ? 'mixed' : tri === 'on' ? 'true' : 'false'}" aria-label="全选分类 ${escapeHtml(
          category.label
        )}">
        <button type="button" class="mcp-tools-category-toggle" data-mcp-tools-category-expand="${escapeHtml(
          category.id
        )}" aria-expanded="${expanded ? 'true' : 'false'}">
          <span class="mcp-tools-category-name">
            <strong>${escapeHtml(category.label)}</strong>
            <code class="mcp-tools-category-id">${escapeHtml(category.id)}</code>
          </span>
          <span class="mcp-tools-category-count">${onCount}/${exposedCount}</span>
          <span class="mcp-tools-category-arrow">${icon('chevronDown', 15)}</span>
        </button>
      </div>
      ${note ? `<p class="mcp-tools-category-note">${escapeHtml(note)}</p>` : ''}
      <div class="mcp-tools-tools" data-mcp-tools-tools="${escapeHtml(
        category.id
      )}"${expanded ? '' : ' hidden'}>
        ${toolList.map(toolHtml).join('')}
      </div>
    </section>`;
  }

  function groupedTools() {
    const groups = new Map();
    for (const tool of tools) {
      const key = tool.serverSlug || '—';
      if (!groups.has(key)) {
        groups.set(key, {
          slug: key,
          name: tool.serverName || key,
          enabled: tool.memberEnabled,
          tools: [],
        });
      }
      groups.get(key).tools.push(tool);
      const group = groups.get(key);
      group.enabled = group.enabled && tool.memberEnabled;
    }
    return [...groups.values()].sort((left, right) => left.slug.localeCompare(right.slug));
  }

  function groupHtml(group, toolList) {
    const id = `mcp-tools-group-${group.slug.replace(/[^a-z0-9_-]/gi, '_')}`;
    return `<section class="mcp-tools-group" data-mcp-tools-group="${escapeHtml(
      group.slug
    )}" role="group" aria-labelledby="${escapeHtml(id)}">
      <div class="mcp-tools-group-head">
        <strong id="${escapeHtml(id)}">${escapeHtml(group.name)}</strong>
        <code>${escapeHtml(group.slug)}</code>
        <span class="status-pill ${group.enabled ? 'on' : 'warn'}">${
          group.enabled ? '已启用' : '已停用'
        }</span>
        <span class="mcp-tools-group-count">工具 ${toolList.length}</span>
      </div>
      <div class="mcp-tools-tools">${toolList.map(toolHtml).join('')}</div>
    </section>`;
  }

  function emptyStateHtml(kind) {
    if (kind === 'search') {
      return `<div class="empty mcp-empty mcp-tools-empty">
        <div class="empty-icon">${icon('search', 24)}</div>
        <p>没有匹配「${escapeHtml(search.trim())}」的工具</p>
        <div class="empty-actions">
          <button type="button" class="btn small ghost" data-mcp-tools-clear-search>清除搜索</button>
        </div>
      </div>`;
    }
    if (kind === 'enabled') {
      return `<div class="empty mcp-empty mcp-tools-empty">
        <div class="empty-icon">${icon('check', 24)}</div>
        <p>没有已启用的工具</p>
        <div class="empty-actions">
          <button type="button" class="btn small ghost" data-mcp-tools-clear-filter>关闭筛选</button>
        </div>
      </div>`;
    }
    if (isAggregation) {
      return `<div class="empty mcp-empty mcp-tools-empty">
        <div class="empty-icon">${icon('code', 24)}</div>
        <h2>暂无工具</h2>
        <p>聚合内还没有 MCP，或成员尚未发现工具。</p>
        <div class="empty-actions">
          <button type="button" class="btn small ghost" data-mcp-tools-add-member>添加 MCP</button>
        </div>
      </div>`;
    }
    return `<div class="empty mcp-empty mcp-tools-empty">
      <div class="empty-icon">${icon('code', 24)}</div>
      <h2>暂无工具</h2>
      <p>上游尚未发现工具，或全部工具不可用。可先检查上游连接。</p>
      <div class="empty-actions">
        <button type="button" class="btn small ghost" data-mcp-tools-check>检查</button>
      </div>
    </div>`;
  }

  function renderTools() {
    if (!listEl) return;
    listEl.setAttribute('aria-busy', loading ? 'true' : 'false');
    if (loading || !data) {
      if (loading) {
        listEl.innerHTML = Array.from({ length: 3 })
          .map(
            () => `<div class="mcp-tools-category mcp-tools-skeleton" aria-hidden="true">
              <span class="mcp-builtin-skeleton-line mcp-builtin-skeleton-title"></span>
              <span class="mcp-builtin-skeleton-line"></span>
            </div>`
          )
          .join('');
      } else if (error) {
        listEl.innerHTML = `<div class="mcp-tools-empty" role="alert">
          <p>工具配置加载失败：${escapeHtml(error)}</p>
          <div class="empty-actions">
            <button type="button" class="btn small ghost" data-mcp-tools-retry>重试</button>
          </div>
        </div>`;
      }
      updateSummary();
      updateFilterNote();
      updateSaveState();
      return;
    }
    if (!tools.length) {
      listEl.innerHTML = emptyStateHtml('empty');
      updateSummary();
      updateFilterNote();
      updateSaveState();
      return;
    }

    const query = search.trim().toLowerCase();
    const matches = (tool) => {
      if (!query) return true;
      return [
        tool.label,
        tool.title,
        tool.name,
        tool.finalName,
        tool.originalName,
        tool.description,
        tool.serverName,
        tool.serverSlug,
        categoryLabel(tool.category),
      ]
        .map((value) => String(value || '').toLowerCase())
        .some((value) => value.includes(query));
    };
    const visible = (tool) => (!onlyEnabled || isDraftOn(tool)) && matches(tool);

    if (isBuiltin) {
      const sections = [];
      for (const category of categories) {
        const catTools = categoryTools(category.id);
        const categoryMatches =
          Boolean(query) &&
          [category.id, category.label, category.name, category.description]
            .map((value) => String(value || '').toLowerCase())
            .some((value) => value.includes(query));
        const visibleTools = catTools.filter(
          (tool) => (!onlyEnabled || isDraftOn(tool)) && (categoryMatches || matches(tool))
        );
        if (!visibleTools.length) continue;
        sections.push({
          category,
          tools: visibleTools,
          expanded: Boolean(query) || !collapsed.has(category.id),
        });
      }
      if (!sections.length) {
        listEl.innerHTML = emptyStateHtml(query ? 'search' : 'enabled');
      } else {
        listEl.innerHTML = sections
          .map((section) => categoryHtml(section.category, section.tools, section.expanded))
          .join('');
        syncCategoryInputs();
      }
    } else if (isAggregation) {
      const sections = groupedTools()
        .map((group) => ({
          group,
          tools: group.tools.filter((tool) => visible(tool)),
        }))
        .filter((section) => section.tools.length);
      listEl.innerHTML = sections.length
        ? sections.map((section) => groupHtml(section.group, section.tools)).join('')
        : emptyStateHtml(query || onlyEnabled ? (query ? 'search' : 'enabled') : 'empty');
    } else {
      const visibleTools = tools.filter((tool) => visible(tool));
      listEl.innerHTML = visibleTools.length
        ? `<div class="mcp-tools-flat">${visibleTools.map(toolHtml).join('')}</div>`
        : emptyStateHtml(query || onlyEnabled ? (query ? 'search' : 'enabled') : 'empty');
    }
    updateSummary();
    updateFilterNote();
    updateSaveState();
  }

  function applySelectAll() {
    if (isBuiltin) {
      for (const category of categories) {
        if (category.id === 'admin') continue;
        draft.categories.set(category.id, true);
        for (const tool of categoryTools(category.id)) {
          if (!tool.mcpExposed || !tool.available) draft.tools.set(tool.key, false);
          else draft.tools.set(tool.key, true);
        }
      }
    } else {
      for (const tool of tools) {
        draft.tools.set(tool.key, Boolean(tool.available && tool.mcpExposed !== false));
      }
    }
    renderTools();
  }

  function applySelectNone() {
    for (const category of categories) draft.categories.set(category.id, false);
    for (const tool of tools) draft.tools.set(tool.key, false);
    renderTools();
  }

  async function applyReset() {
    const confirmed = await confirmDialog({
      title: '恢复默认工具配置？',
      message: isBuiltin
        ? '恢复默认只会修改当前草稿，点击保存后才生效；取消则保留当前草稿。'
        : '恢复默认会在草稿中关闭全部工具；点击保存后才生效。',
      confirmText: '恢复默认',
    });
    if (!confirmed) return;
    if (isBuiltin) {
      for (const category of categories) {
        draft.categories.set(category.id, Boolean(category.defaultEnabled));
      }
      for (const tool of tools) {
        draft.tools.set(tool.key, Boolean(tool.defaultEnabled));
      }
    } else {
      for (const tool of tools) draft.tools.set(tool.key, false);
    }
    renderTools();
  }

  function onListChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.disabled) return;
    const categoryId = target.dataset.mcpToolsCategoryToggle;
    if (categoryId) {
      const on = target.checked;
      draft.categories.set(categoryId, on);
      for (const tool of categoryTools(categoryId)) {
        if (!on || !tool.mcpExposed || !tool.available) draft.tools.set(tool.key, false);
        else draft.tools.set(tool.key, true);
      }
      renderTools();
      return;
    }
    const toolKey = target.dataset.mcpTool;
    if (!toolKey) return;
    const tool = tools.find((entry) => entry.key === toolKey);
    if (!tool || !tool.available || tool.mcpExposed === false) return;
    draft.tools.set(toolKey, target.checked);
    if (isBuiltin && target.checked) draft.categories.set(tool.category, true);
    renderTools();
  }

  function onListClick(event) {
    const button = event.target?.closest?.('button');
    if (!button || button.disabled) return;
    const expandId = button.dataset.mcpToolsCategoryExpand;
    if (expandId) {
      if (collapsed.has(expandId)) collapsed.delete(expandId);
      else collapsed.add(expandId);
      renderTools();
      return;
    }
    if (button.matches('[data-mcp-tools-retry]')) {
      void load();
      return;
    }
    if (button.matches('[data-mcp-tools-clear-search]')) {
      if (searchInput) searchInput.value = '';
      search = '';
      renderTools();
      return;
    }
    if (button.matches('[data-mcp-tools-clear-filter]')) {
      onlyEnabled = false;
      if (onlyInput) onlyInput.checked = false;
      renderTools();
      return;
    }
    if (button.matches('[data-mcp-tools-check]')) {
      void checkEndpoint();
      return;
    }
    if (button.matches('[data-mcp-tools-add-member]')) {
      modal.close();
      onAddMember?.();
    }
  }

  async function checkEndpoint() {
    if (!listEl) return;
    listEl.setAttribute('aria-busy', 'true');
    try {
      if (isBuiltin) await api.checkMcpServer(0);
      else if (isAggregation) await api.checkMcpAggregation(endpointId);
      else await api.checkMcpServer(endpointId);
      await load();
    } catch (err) {
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '检查失败，请稍后重试'), 'error');
      await load();
    }
  }

  async function load() {
    const seq = ++loadSeq;
    loading = true;
    error = '';
    data = null;
    renderTools();
    try {
      const response = isBuiltin
        ? await api.mcpServerTools(0)
        : isAggregation
          ? await api.mcpAggregationTools(endpointId)
          : await api.mcpServerTools(endpointId);
      if (seq !== loadSeq || !modal.overlay.isConnected) return;
      data = normalizeToolsResponse(response, { groups: isAggregation });
      categories = data.categories;
      tools = data.tools;
      resetDraft();
      baseline = serializeDraft();
      loading = false;
      renderTools();
    } catch (err) {
      if (seq !== loadSeq || !modal.overlay.isConnected) return;
      if (err && err.status === 401) {
        modal.close();
        onSessionExpired?.();
        return;
      }
      loading = false;
      error = safeErrorMessage(err, '加载失败，请稍后重试');
      renderTools();
    }
  }

  async function submit() {
    if (!saveBtn || saveBtn.disabled || saving) return;
    saving = true;
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
    updateSaveState();
    try {
      const result = isBuiltin
        ? await api.updateMcpServerTools(0, payload())
        : isAggregation
          ? await api.updateMcpAggregationTools(endpointId, payload())
          : await api.updateMcpServerTools(endpointId, payload());
      if (!modal.overlay.isConnected) return;
      baseline = serializeDraft();
      saved = true;
      saving = false;
      modal.close();
      toast('工具配置已保存，已通知已连接客户端', 'success');
      onSaved?.(result || {});
    } catch (err) {
      saving = false;
      if (err && err.status === 401) {
        saved = true;
        modal.close();
        onSessionExpired?.();
        return;
      }
      if (errorEl) {
        errorEl.textContent = `工具配置保存失败，草稿已保留。${safeErrorMessage(
          err,
          '请稍后重试'
        )}`;
        errorEl.hidden = false;
      }
      updateSaveState();
    }
  }
}

/* ------------------------------------------------------------------ */
/* Token 管理                                                          */
/* ------------------------------------------------------------------ */

function normalizeToken(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const expiresAt = typeof item.expiresAt === 'string' ? item.expiresAt : '';
  const revokedAt = typeof item.revokedAt === 'string' ? item.revokedAt : '';
  let status = ['active', 'expired', 'revoked'].includes(item.status) ? item.status : '';
  if (!status) {
    if (revokedAt) status = 'revoked';
    else if (expiresAt && new Date(expiresAt).getTime() <= Date.now()) status = 'expired';
    else status = 'active';
  }
  return {
    id: num(item.id),
    name: typeof item.name === 'string' ? item.name : '',
    prefix: typeof item.prefix === 'string' ? item.prefix : item.tokenPrefix || '',
    profile: typeof item.profile === 'string' ? item.profile : 'readonly',
    scope: typeof item.scope === 'string' ? item.scope : 'read',
    rateLimit: num(item.rateLimit),
    expiresAt,
    permanent: item.permanent === undefined ? !expiresAt : Boolean(item.permanent),
    revokedAt,
    lastUsedAt: typeof item.lastUsedAt === 'string' ? item.lastUsedAt : '',
    status,
    visibleToolCount: Number.isFinite(Number(item.visibleToolCount))
      ? Number(item.visibleToolCount)
      : null,
  };
}

function tokenExpiryText(item) {
  if (item.permanent || !item.expiresAt) return '永不过期';
  const time = new Date(item.expiresAt).getTime();
  const formatted = formatDateTime(item.expiresAt);
  if (!Number.isFinite(time)) return '永不过期';
  if (item.status === 'expired' || time <= Date.now()) return `已于 ${formatted} 过期`;
  const days = Math.max(1, Math.ceil((time - Date.now()) / (24 * 60 * 60 * 1000)));
  return `到期 ${formatted}（剩余 ${days} 天）`;
}

function tokenStatusUi(status) {
  return TOKEN_STATUS_UI[status] || { label: '未知', className: 'pending' };
}

function tokenModalHtml() {
  return `<div class="mcp-token-modal" data-mcp-token-modal>
    <div class="mcp-token-head">
      <p class="mcp-token-head-text">Token 只保存哈希，明文只显示一次。</p>
      <button type="button" class="btn primary" data-mcp-token-create>${icon(
        'plus',
        15
      )}创建 Token</button>
    </div>
    <p class="mcp-token-summary" data-mcp-token-summary aria-live="polite"></p>
    <div class="mcp-token-list" data-mcp-token-list aria-live="polite"></div>
  </div>`;
}

function profileHelpHtml(profiles = []) {
  const list = profiles.length ? profiles : FALLBACK_PROFILES;
  const rows = list
    .map(
      (profile) =>
        `<p><strong>${escapeHtml(profile.name || profile.key)} ${escapeHtml(
          profile.key || profile.id || ''
        )}</strong>：${escapeHtml(profile.description || '')}</p>`
    )
    .join('');
  return `${rows}<p>Scope 固定为只读 <code>read</code>；外部 MCP 的 Profile 只作标签，不构成安全边界。</p>`;
}

/**
 * 按端点管理 Token。endpointType: resource | aggregation；resource id=0 为内置。
 */
export function openMcpTokensDialog({
  endpointType = 'resource',
  endpointId = 0,
  name = '',
  slug = '',
  builtin = null,
  onSessionExpired,
  onChanged,
  onOpenTools,
} = {}) {
  const isAggregation = endpointType === 'aggregation';
  const isBuiltin = !isAggregation && Number(endpointId) === 0;
  const endpointSlug = slug || (isBuiltin ? 'subdeck' : '');
  const endpointPath = isAggregation
    ? `/mcp/g/${endpointSlug || '<slug>'}`
    : `/mcp/s/${endpointSlug || '<slug>'}`;
  const profileCounts = builtin
    ? {
        readonly: num(builtin.readonlyToolCount),
        exposed: num(builtin.exposedToolCount),
      }
    : null;

  let items = [];
  let summary = { active: 0, expired: 0, revoked: 0 };
  let profiles = [];
  let loading = true;
  let error = '';
  let loadSeq = 0;

  const modal = mountModal({
    title: `Token · ${name || 'MCP'}`,
    subtitle: isAggregation
      ? `此 Token 仅能访问 ${endpointPath}；不能访问资源直连或其他聚合。Token 只保存哈希，明文只显示一次。`
      : `此 Token 仅能访问 ${endpointPath}；Token 只保存哈希，明文只显示一次。`,
    width: 860,
    trapFocus: true,
    bodyHtml: tokenModalHtml(),
    footerHtml: '<button type="button" class="btn ghost" data-mcp-token-close>关闭</button>',
    onClose: () => {
      loadSeq += 1;
    },
  });

  const body = modal.bodyEl;
  if (!body) return;
  const listEl = body.querySelector('[data-mcp-token-list]');
  const summaryEl = body.querySelector('[data-mcp-token-summary]');
  modal.footerEl
    ?.querySelector('[data-mcp-token-close]')
    ?.addEventListener('click', () => modal.close());

  body.addEventListener('click', onClick);
  void reload();

  function findItem(id) {
    return items.find((item) => item.id === Number(id)) || null;
  }

  function summaryText() {
    const parts = [
      `可用 ${summary.active || 0}`,
      `已过期 ${summary.expired || 0}`,
      `已撤销 ${summary.revoked || 0}`,
    ];
    return parts.join(' · ');
  }

  function currentProfiles() {
    return profiles.length ? profiles : FALLBACK_PROFILES;
  }

  function tokenRowHtml(item) {
    const status = tokenStatusUi(item.status);
    const actions = [];
    if (item.status === 'revoked') {
      actions.push('<span class="mcp-token-note">已撤销，无法恢复</span>');
    } else {
      actions.push(
        `<button type="button" class="btn small ghost" data-mcp-token-rotate="${item.id}" aria-label="轮换 ${escapeHtml(
          item.name
        )}">轮换</button>`
      );
      actions.push(
        `<button type="button" class="btn small ghost mcp-danger" data-mcp-token-revoke="${item.id}" aria-label="撤销 ${escapeHtml(
          item.name
        )}">撤销</button>`
      );
    }
    const lastUsed = item.lastUsedAt
      ? timeAgo(item.lastUsedAt) || formatDateTime(item.lastUsedAt)
      : '从未使用';
    const visible =
      item.visibleToolCount === null ? '—' : String(item.visibleToolCount);
    const preview = isBuiltin
      ? `<button type="button" class="btn small ghost" data-mcp-token-preview="${
          item.id
        }" aria-label="预览 ${escapeHtml(item.name)} 的可见工具">预览</button>`
      : '';
    return `<article class="mcp-token-row" data-mcp-token-row="${item.id}" data-mcp-token-status="${escapeHtml(
      item.status
    )}">
      <div class="mcp-token-main">
        <div class="mcp-token-title">
          <strong class="mcp-token-name">${escapeHtml(item.name)}</strong>
          <code class="mcp-token-prefix" data-mcp-token-prefix>${escapeHtml(
            prefixText(item.prefix)
          )}</code>
          <span class="status-pill ${status.className}">${status.label}</span>
        </div>
        <div class="mcp-token-meta">Profile ${escapeHtml(
          profileLabel(item.profile, currentProfiles())
        )} · Scope 只读 ${escapeHtml(item.scope || 'read')} · 限流 ${escapeHtml(
          String(item.rateLimit || 0)
        )} 次/分</div>
        <div class="mcp-token-meta">${escapeHtml(tokenExpiryText(item))} · 最后使用 ${escapeHtml(
          lastUsed
        )}</div>
        <div class="mcp-token-meta">${
          isBuiltin
            ? `可见工具 ${escapeHtml(visible)} 个 ${preview}`
            : '可见工具数由端点工具开关决定'
        }</div>
      </div>
      <div class="mcp-token-actions">${actions.join('')}</div>
    </article>`;
  }

  function renderTokens() {
    if (!listEl) return;
    listEl.setAttribute('aria-busy', loading ? 'true' : 'false');
    if (summaryEl) summaryEl.textContent = loading || error ? '' : summaryText();
    if (loading) {
      listEl.innerHTML = Array.from({ length: 3 })
        .map(
          () => `<div class="mcp-token-row mcp-token-skeleton" aria-hidden="true">
            <span class="mcp-builtin-skeleton-line mcp-builtin-skeleton-title"></span>
            <span class="mcp-builtin-skeleton-line"></span>
          </div>`
        )
        .join('');
      return;
    }
    if (error) {
      listEl.innerHTML = `<div class="empty mcp-empty mcp-token-empty" role="alert">
        <div class="empty-icon">${icon('alert', 24)}</div>
        <h2>Token 列表加载失败</h2>
        <p>${escapeHtml(error)}</p>
        <div class="empty-actions">
          <button type="button" class="btn small ghost" data-mcp-token-retry>重试</button>
        </div>
      </div>`;
      return;
    }
    if (!items.length) {
      listEl.innerHTML = `<div class="empty mcp-empty mcp-token-empty">
        <div class="empty-icon">${icon('key', 26)}</div>
        <h2>还没有 Token</h2>
        <p>创建后明文只显示一次，请及时保存。</p>
        <div class="empty-actions">
          <button type="button" class="btn primary" data-mcp-token-create>创建 Token</button>
        </div>
      </div>`;
      return;
    }
    listEl.innerHTML = items.map(tokenRowHtml).join('');
  }

  async function reload() {
    const seq = ++loadSeq;
    loading = true;
    error = '';
    renderTokens();
    try {
      const response = isAggregation
        ? await api.mcpAggregationTokens(endpointId)
        : await api.mcpServerTokens(endpointId);
      if (seq !== loadSeq || !modal.overlay.isConnected) return;
      items = asList(response?.items).map(normalizeToken);
      summary = response?.summary && typeof response.summary === 'object'
        ? {
            active: num(response.summary.active),
            expired: num(response.summary.expired),
            revoked: num(response.summary.revoked),
          }
        : {
            active: items.filter((item) => item.status === 'active').length,
            expired: items.filter((item) => item.status === 'expired').length,
            revoked: items.filter((item) => item.status === 'revoked').length,
          };
      profiles = asList(response?.profiles);
      loading = false;
      renderTokens();
    } catch (err) {
      if (seq !== loadSeq || !modal.overlay.isConnected) return;
      if (err && err.status === 401) {
        modal.close();
        onSessionExpired?.();
        return;
      }
      loading = false;
      error = safeErrorMessage(err, '加载 Token 列表失败，请稍后重试');
      renderTokens();
    }
  }

  function onClick(event) {
    const button = event.target?.closest?.('button');
    if (!button || button.disabled || !body.contains(button)) return;
    if (button.matches('[data-mcp-token-create]')) {
      openCreateTokenModal();
      return;
    }
    if (button.matches('[data-mcp-token-retry]')) {
      void reload();
      return;
    }
    const rotateId = Number(button.dataset.mcpTokenRotate || 0);
    if (rotateId) {
      const item = findItem(rotateId);
      if (item) void rotateToken(item);
      return;
    }
    const revokeId = Number(button.dataset.mcpTokenRevoke || 0);
    if (revokeId) {
      const item = findItem(revokeId);
      if (item) void revokeToken(item);
      return;
    }
    const previewId = Number(button.dataset.mcpTokenPreview || 0);
    if (previewId) {
      const item = findItem(previewId);
      if (item) openTokenToolsPreview(item);
    }
  }

  async function rotateToken(item) {
    const confirmed = await confirmDialog({
      title: `轮换「${item.name}」？`,
      message: '旧 Token 立即失效并断开已连接客户端；新 Token 只显示一次。',
      confirmText: '轮换',
    });
    if (!confirmed) return;
    try {
      const response = await api.rotateMcpToken(item.id);
      const updated = response?.item ? normalizeToken(response.item) : null;
      if (updated) {
        items = items.map((entry) => (entry.id === updated.id ? updated : entry));
        renderTokens();
      }
      void reload();
      onChanged?.();
      if (response?.token) {
        openOneTimeToken({
          title: 'Token 已轮换',
          token: response.token,
          item: updated || item,
          previousPrefix: response.previousPrefix,
        });
      }
    } catch (err) {
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '轮换失败，请稍后重试'), 'error');
    }
  }

  async function revokeToken(item) {
    const confirmed = await confirmDialog({
      title: `撤销「${item.name}」？`,
      message: '调用将立即返回 401，已连接的 SSE 会断开；记录保留用于审计，不能恢复。',
      confirmText: '撤销',
      danger: true,
    });
    if (!confirmed) return;
    try {
      const response = await api.revokeMcpToken(item.id);
      const updated = response?.item ? normalizeToken(response.item) : null;
      if (updated) {
        items = items.map((entry) => (entry.id === updated.id ? updated : entry));
        renderTokens();
      }
      void reload();
      onChanged?.();
      toast(`已撤销「${item.name}」`, 'success');
    } catch (err) {
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '撤销失败，请稍后重试'), 'error');
    }
  }

  function openCreateTokenModal() {
    const seq = ++tokenModalSeq;
    const group = `mcp-token-profile-${seq}`;
    const validityGroup = `mcp-token-validity-${seq}`;
    const list = currentProfiles();
    let profile = 'readonly';
    let validity = '90';
    let submitting = false;
    const isBuiltinProfile = isBuiltin;

    const profileOptions = list
      .map((entry, index) => {
        const key = String(entry.key || entry.id || 'readonly');
        const label = String(entry.name || entry.label || key);
        const description = String(entry.description || '');
        if (isBuiltinProfile) {
          return `<label class="mcp-token-profile-option${index === 0 ? ' is-active' : ''}">
            <input type="radio" name="${group}" value="${escapeHtml(key)}" data-mcp-token-profile${
              index === 0 ? ' checked' : ''
            }>
            <span class="mcp-token-profile-text">
              <strong>${escapeHtml(label)} ${escapeHtml(key)}</strong>
              <small>${escapeHtml(description)}</small>
            </span>
          </label>`;
        }
        return `<option value="${escapeHtml(key)}">${escapeHtml(label)} ${escapeHtml(
          key
        )}</option>`;
      })
      .join('');

    const profileField = isBuiltinProfile
      ? `<fieldset class="mcp-token-profiles">
          <legend>Profile ${helpButtonHtml('mcp-token-profile', 'Profile 说明')}</legend>
          ${profileOptions}
        </fieldset>`
      : `<label class="field mcp-token-field">
          <span>Profile</span>
          <select data-mcp-token-profile>${profileOptions}</select>
          <small class="mcp-token-profile-note" data-mcp-token-profile-note>外部 MCP 无法识别读写，Profile 仅作标签，不作为安全边界；请用工具开关控制。</small>
        </label>`;

    const createModal = mountModal({
      title: `创建 Token · ${name || 'MCP'}`,
      width: 560,
      trapFocus: true,
      bodyHtml: `<form class="mcp-token-create" data-mcp-token-form novalidate>
        <label class="field mcp-token-field">
          <span>名称</span>
          <input type="text" maxlength="64" data-mcp-token-name placeholder="例如：Claude Code 笔记本" autocomplete="off" spellcheck="false" data-autofocus>
          <small>1–64 个字符，必填。</small>
          <small class="mcp-field-error" data-mcp-token-name-error role="alert" hidden></small>
        </label>
        ${profileField}
        ${
          isBuiltinProfile
            ? `<p class="mcp-token-profile-note" data-mcp-token-profile-note>readonly ${escapeHtml(
                String(profileCounts?.readonly ?? '—')
              )} / builder·full·admin 可暴露 ${escapeHtml(String(profileCounts?.exposed ?? '—'))}</p>`
            : ''
        }
        <fieldset class="mcp-token-validity">
          <legend>有效期</legend>
          <label class="switch-row"><input type="radio" name="${validityGroup}" value="90" data-mcp-token-validity checked><span>90 天（默认）</span></label>
          <label class="switch-row"><input type="radio" name="${validityGroup}" value="365" data-mcp-token-validity><span>365 天</span></label>
          <label class="switch-row"><input type="radio" name="${validityGroup}" value="permanent" data-mcp-token-validity><span>永久</span></label>
          <label class="switch-row"><input type="radio" name="${validityGroup}" value="custom" data-mcp-token-validity><span>自定义</span></label>
          <input type="number" min="1" max="3650" step="1" value="30" data-mcp-token-validity-custom aria-label="自定义有效天数" hidden>
          <p class="mcp-token-expiry" data-mcp-token-expiry></p>
          <p class="mcp-token-warning mcp-token-permanent-warning" data-mcp-token-permanent-warning hidden>永久 Token 不会自动过期，泄露后长期有效，建议只在可信设备使用。</p>
        </fieldset>
        <label class="field mcp-token-field">
          <span>限流</span>
          <div class="mcp-token-rate">
            <input type="number" min="1" max="600" step="1" value="60" data-mcp-token-rate-limit>
            <span>次/分钟</span>
          </div>
          <small>仅对 tools/call 计数。</small>
        </label>
        <p class="mcp-token-preview-note">工具范围将在后续版本提供。</p>
        <p class="form-error" data-mcp-token-form-error role="alert" hidden></p>
      </form>`,
      footerHtml: `<button type="button" class="btn ghost" data-mcp-token-create-cancel>取消</button>
        <button type="button" class="btn primary" data-mcp-token-create-submit>创建 Token</button>`,
    });

    const createBody = createModal.bodyEl;
    if (!createBody) return;
    const nameInput = createBody.querySelector('[data-mcp-token-name]');
    const nameError = createBody.querySelector('[data-mcp-token-name-error]');
    const formError = createBody.querySelector('[data-mcp-token-form-error]');
    const expiryEl = createBody.querySelector('[data-mcp-token-expiry]');
    const permanentWarning = createBody.querySelector('[data-mcp-token-permanent-warning]');
    const customInput = createBody.querySelector('[data-mcp-token-validity-custom]');
    const rateInput = createBody.querySelector('[data-mcp-token-rate-limit]');
    const profileSelect = createBody.querySelector('select[data-mcp-token-profile]');
    const submitBtn = createModal.footerEl?.querySelector('[data-mcp-token-create-submit]');
    const cancelBtn = createModal.footerEl?.querySelector('[data-mcp-token-create-cancel]');

    function days() {
      if (validity === 'permanent') return null;
      if (validity === 'custom') return Number(customInput?.value || 0);
      return Number(validity);
    }

    function updateExpiry() {
      const value = days();
      if (expiryEl) {
        if (value === null) expiryEl.textContent = '到期：永不过期';
        else if (!Number.isInteger(value) || value < 1 || value > 3650) {
          expiryEl.textContent = '到期：请输入 1–3650 天';
        } else {
          expiryEl.textContent = `到期：${formatDateTime(
            new Date(Date.now() + value * 24 * 60 * 60 * 1000).toISOString()
          )}`;
        }
      }
      if (permanentWarning) permanentWarning.hidden = validity !== 'permanent';
      if (customInput) customInput.hidden = validity !== 'custom';
    }

    function clearErrors() {
      if (nameError) {
        nameError.hidden = true;
        nameError.textContent = '';
      }
      if (formError) {
        formError.hidden = true;
        formError.textContent = '';
      }
      nameInput?.removeAttribute('aria-invalid');
    }

    createBody.querySelectorAll('[data-mcp-token-profile]').forEach((input) => {
      input.addEventListener('change', () => {
        if (input.type === 'radio' && !input.checked) return;
        profile = input.value;
        createBody.querySelectorAll('.mcp-token-profile-option').forEach((label) => {
          const control = label.querySelector('[data-mcp-token-profile]');
          label.classList.toggle('is-active', Boolean(control?.checked));
        });
      });
    });
    profileSelect?.addEventListener('change', () => {
      profile = profileSelect.value;
    });

    createBody.querySelectorAll('[data-mcp-token-validity]').forEach((input) => {
      input.addEventListener('change', () => {
        if (!input.checked) return;
        validity = input.value;
        updateExpiry();
      });
    });
    customInput?.addEventListener('input', updateExpiry);

    createBody.querySelector('[data-help-scope="mcp-token-profile"]')?.addEventListener('click', (event) => {
      openHelpDialog({
        trigger: event.currentTarget,
        title: 'Token Profile 说明',
        scope: 'mcp-token-profile',
        bodyHtml: profileHelpHtml(currentProfiles()),
      });
    });

    cancelBtn?.addEventListener('click', () => createModal.close());
    createBody.querySelector('[data-mcp-token-form]')?.addEventListener('submit', (event) => {
      event.preventDefault();
      void submit();
    });
    submitBtn?.addEventListener('click', () => void submit());

    async function submit() {
      if (!submitBtn || submitBtn.disabled || submitting) return;
      clearErrors();
      const tokenName = String(nameInput?.value || '').trim();
      if (!tokenName) {
        if (nameError) {
          nameError.textContent = '名称不能为空';
          nameError.hidden = false;
        }
        nameInput?.setAttribute('aria-invalid', 'true');
        nameInput?.focus();
        return;
      }
      if (tokenName.length > 64) {
        if (nameError) {
          nameError.textContent = '名称不能超过 64 个字符';
          nameError.hidden = false;
        }
        nameInput?.setAttribute('aria-invalid', 'true');
        nameInput?.focus();
        return;
      }
      const value = days();
      if (value !== null && (!Number.isInteger(value) || value < 1 || value > 3650)) {
        if (formError) {
          formError.textContent = '有效期必须是 1–3650 天，或选择永久。';
          formError.hidden = false;
        }
        customInput?.focus();
        return;
      }
      const rateLimit = Number(rateInput?.value || 0);
      if (!Number.isInteger(rateLimit) || rateLimit < 1 || rateLimit > 600) {
        if (formError) {
          formError.textContent = '限流必须是 1–600 次/分钟。';
          formError.hidden = false;
        }
        rateInput?.focus();
        return;
      }
      submitting = true;
      submitBtn.disabled = true;
      submitBtn.setAttribute('aria-busy', 'true');
      submitBtn.textContent = '创建中…';
      try {
        const payload = {
          name: tokenName,
          profile,
          expiresInDays: value,
          rateLimit,
        };
        const response = isAggregation
          ? await api.createMcpAggregationToken(endpointId, payload)
          : await api.createMcpServerToken(endpointId, payload);
        if (!createModal.overlay.isConnected) return;
        submitting = false;
        createModal.close();
        void reload();
        onChanged?.();
        if (response?.token) {
          openOneTimeToken({
            title: 'Token 已创建',
            token: response.token,
            item: response.item ? normalizeToken(response.item) : null,
          });
        }
      } catch (err) {
        submitting = false;
        if (submitBtn.isConnected) {
          submitBtn.disabled = false;
          submitBtn.removeAttribute('aria-busy');
          submitBtn.textContent = '创建 Token';
        }
        if (err && err.status === 401) {
          createModal.close();
          onSessionExpired?.();
          return;
        }
        if (formError) {
          formError.textContent = `创建失败：${safeErrorMessage(err, '请稍后重试')}`;
          formError.hidden = false;
        }
      }
    }

    updateExpiry();
  }

  function openOneTimeToken({ title, token, item, previousPrefix = '' }) {
    let plain = String(token || '');
    const tokenItem = item || null;
    const modalOnce = mountModal({
      title,
      width: 560,
      trapFocus: true,
      bodyHtml: `<div class="mcp-token-once" data-mcp-token-once>
        <p class="banner mcp-token-warning" role="alert">${icon(
          'alert',
          15
        )}关闭后无法再次查看。请立即复制并保存到客户端。</p>
        <textarea class="mcp-token-plaintext mono-input" data-mcp-token-plaintext readonly rows="3" aria-label="Token 明文">${escapeHtml(
          plain
        )}</textarea>
        <p class="mcp-token-meta">名称 ${escapeHtml(tokenItem?.name || '—')} · Profile ${escapeHtml(
          profileLabel(tokenItem?.profile || 'readonly', currentProfiles())
        )} · Scope 只读 read</p>
        <p class="mcp-token-meta">${
          tokenItem ? escapeHtml(tokenExpiryText(tokenItem)) : '到期 —'
        }${previousPrefix ? ` · 旧前缀 ${escapeHtml(prefixText(previousPrefix))}` : ''}</p>
      </div>`,
      footerHtml: `<button type="button" class="btn ghost" data-mcp-token-copy>${icon(
        'copy',
        14
      )}复制 Token</button>
        <button type="button" class="btn primary" data-mcp-token-once-close>我已保存，关闭</button>`,
      onClose: () => {
        plain = '';
        const area = modalOnce?.bodyEl?.querySelector('[data-mcp-token-plaintext]');
        if (area) area.value = '';
      },
    });
    const onceBody = modalOnce.bodyEl;
    if (!onceBody) return;
    const plainEl = onceBody.querySelector('[data-mcp-token-plaintext]');
    const copyBtn = modalOnce.footerEl?.querySelector('[data-mcp-token-copy]');
    copyBtn?.addEventListener('click', async () => {
      if (!plain) return;
      const text = plain;
      const ok = await copyText(text, { fallback: false });
      if (ok) {
        copyBtn.textContent = '已复制';
        toast('已复制 Token', 'success');
      } else {
        if (plainEl) {
          plainEl.value = text;
          selectElementText(plainEl);
        }
        toast('复制失败：请手动选择并复制（需要 HTTPS 或本地访问）。', 'error');
      }
    });
    modalOnce.footerEl
      ?.querySelector('[data-mcp-token-once-close]')
      ?.addEventListener('click', () => modalOnce.close());
  }

  function openTokenToolsPreview(item) {
    let seq = 0;
    const previewModal = mountModal({
      title: `Token 可见工具 · ${item.name}`,
      width: 720,
      trapFocus: true,
      bodyHtml: `<div class="mcp-token-preview" data-mcp-token-preview-body>
        <p class="mcp-token-preview-meta" data-mcp-token-preview-meta>正在读取可见工具…</p>
        <div class="mcp-token-preview-list" data-mcp-token-preview-list aria-busy="true"></div>
        <p class="mcp-token-preview-note">实际可见工具 = 全局分类开 AND 全局工具开 AND Profile 允许 AND Scope 允许 AND 依赖可用。</p>
        <p class="form-error" data-mcp-token-preview-error role="alert" hidden></p>
      </div>`,
      footerHtml: '<button type="button" class="btn ghost" data-mcp-token-preview-close>关闭</button>',
      onClose: () => {
        seq += 1;
      },
    });
    const previewBody = previewModal.bodyEl;
    if (!previewBody) return;
    const meta = previewBody.querySelector('[data-mcp-token-preview-meta]');
    const previewListEl = previewBody.querySelector('[data-mcp-token-preview-list]');
    const errorEl = previewBody.querySelector('[data-mcp-token-preview-error]');
    previewModal.footerEl
      ?.querySelector('[data-mcp-token-preview-close]')
      ?.addEventListener('click', () => previewModal.close());

    previewBody.addEventListener('click', (event) => {
      const button = event.target?.closest?.('button');
      if (!button || button.disabled) return;
      if (button.matches('[data-mcp-token-preview-retry]')) {
        void run();
        return;
      }
      if (button.matches('[data-mcp-token-open-tools]')) {
        previewModal.close();
        onOpenTools?.();
      }
    });

    async function run() {
      const current = ++seq;
      if (meta) meta.textContent = '正在读取可见工具…';
      if (previewListEl) {
        previewListEl.setAttribute('aria-busy', 'true');
        previewListEl.innerHTML = `<div class="mcp-loading" role="status">
          <span class="mcp-spinner" aria-hidden="true"></span>
          <span>正在读取可见工具…</span>
        </div>`;
      }
      if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = '';
      }
      try {
        const response = await api.mcpTokenTools(item.id);
        if (current !== seq || !previewModal.overlay.isConnected) return;
        const tools = asList(response?.tools);
        const count = num(response?.count ?? response?.toolCount ?? tools.length);
        const activeProfile = response?.profile || item.profile;
        if (meta) {
          meta.textContent = `Profile ${profileLabel(
            activeProfile,
            currentProfiles()
          )} · Scope 只读 read · ${count} 个工具`;
        }
        if (previewListEl) {
          previewListEl.setAttribute('aria-busy', 'false');
          if (!tools.length) {
            previewListEl.innerHTML = `<div class="empty mcp-empty">
              <p>当前全局工具开关下，该 Token 看不到任何工具。</p>
              <div class="empty-actions">
                <button type="button" class="btn small ghost" data-mcp-token-open-tools>打开工具配置</button>
              </div>
            </div>`;
          } else {
            const groups = new Map();
            for (const tool of tools) {
              const id = String(tool?.category || '');
              if (!groups.has(id)) groups.set(id, []);
              groups.get(id).push(tool);
            }
            const order = [
              ...CATEGORY_ORDER,
              ...Array.from(groups.keys()).filter((id) => !CATEGORY_ORDER.includes(id)),
            ];
            previewListEl.innerHTML = order
              .filter((id) => groups.has(id))
              .map((id) => {
                const groupTools = groups.get(id);
                const itemsHtml = groupTools
                  .map((tool) => {
                    const label = tool?.label || tool?.title || tool?.name || '';
                    return `<li class="mcp-token-preview-tool"><strong>${escapeHtml(
                      label
                    )}</strong> <code>${escapeHtml(tool?.name || '')}</code></li>`;
                  })
                  .join('');
                return `<section class="mcp-token-preview-group">
                  <h4>${escapeHtml(categoryLabel(id))}</h4>
                  <ul>${itemsHtml}</ul>
                </section>`;
              })
              .join('');
          }
        }
      } catch (err) {
        if (current !== seq || !previewModal.overlay.isConnected) return;
        if (err && err.status === 401) {
          previewModal.close();
          onSessionExpired?.();
          return;
        }
        if (previewListEl) {
          previewListEl.setAttribute('aria-busy', 'false');
          previewListEl.innerHTML = '';
        }
        if (errorEl) {
          errorEl.innerHTML = `<span>${escapeHtml(
            `可见工具加载失败：${safeErrorMessage(err, '请稍后重试')}`
          )}</span> <button type="button" class="btn small ghost" data-mcp-token-preview-retry>重试</button>`;
          errorEl.hidden = false;
        }
        if (meta) meta.textContent = '无法读取可见工具';
      }
    }

    void run();
  }
}

/* ------------------------------------------------------------------ */
/* 导出弹窗                                                            */
/* ------------------------------------------------------------------ */

function downloadText(text, filename) {
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportFilename(format, plaintext, slug) {
  const safeSlug = String(slug || 'config').replace(/[^a-z0-9-]/gi, '-') || 'config';
  return `${safeSlug}-mcp-${format === 'ccswitch' ? 'ccswitch' : 'claude'}${
    plaintext ? '-plaintext' : ''
  }.json`;
}

function exportDialogHtml() {
  return `<div class="mcp-export" data-mcp-export-modal>
    <div class="mcp-export-endpoint" data-mcp-export-endpoint></div>
    <div class="mcp-export-warning" data-mcp-export-warning role="status" hidden></div>
    <fieldset class="mcp-export-group">
      <legend>格式</legend>
      <div class="mcp-export-options">
        <label class="mcp-export-option">
          <input type="radio" name="mcp-export-format" value="claude" data-mcp-format checked>
          <span class="mcp-export-option-text"><strong>Claude Code</strong><small>.mcp.json</small></span>
        </label>
        <label class="mcp-export-option">
          <input type="radio" name="mcp-export-format" value="ccswitch" data-mcp-format>
          <span class="mcp-export-option-text"><strong>CC Switch</strong><small>mcpServers 片段</small></span>
        </label>
      </div>
    </fieldset>
    <fieldset class="mcp-export-group">
      <legend>模式</legend>
      <div class="mcp-export-options">
        <label class="mcp-export-option">
          <input type="radio" name="mcp-export-mode" value="placeholder" data-mcp-mode checked>
          <span class="mcp-export-option-text"><strong>占位符（默认）</strong><small>不包含密钥</small></span>
        </label>
        <label class="mcp-export-option">
          <input type="radio" name="mcp-export-mode" value="plaintext" data-mcp-mode data-mcp-export-plaintext>
          <span class="mcp-export-option-text"><strong>明文</strong><small>包含环境变量与请求头值，不包含 MCP Token 明文</small></span>
        </label>
      </div>
    </fieldset>
    <div class="mcp-export-preview-wrap">
      <div class="mcp-export-preview-head">
        <span>JSON 预览</span>
        <span class="mcp-export-meta" data-mcp-export-meta></span>
      </div>
      <div class="mcp-export-loading" data-mcp-export-loading>正在生成配置…</div>
      <div class="mcp-export-error" data-mcp-export-error role="alert" hidden>
        <span data-mcp-export-error-text></span>
        <button type="button" class="btn small ghost" data-mcp-export-retry>重试</button>
      </div>
      <pre class="mcp-export-preview" data-mcp-export-preview tabindex="0" aria-label="导出的 JSON 预览"></pre>
      <div class="mcp-export-vars">
        <h4>需要设置的变量</h4>
        <ul class="mcp-export-var-list" data-mcp-export-vars></ul>
      </div>
      <div class="mcp-export-actions">
        <button type="button" class="btn ghost" data-mcp-export-copy disabled>${icon(
          'copy',
          15
        )}复制配置</button>
        <button type="button" class="btn ghost" data-mcp-export-download disabled>${icon(
          'download',
          15
        )}下载</button>
      </div>
    </div>
  </div>`;
}

/**
 * 按目标导出：target=resource|aggregation，id=0 为内置 subdeck。
 */
export function openMcpExportDialog({
  target = 'resource',
  id = 0,
  name = '',
  slug = '',
  enabled = true,
  directEnabled = true,
  emptyAggregation = false,
  onSessionExpired,
} = {}) {
  const canonicalTarget = target === 'aggregation' ? 'aggregation' : 'resource';
  const numericId = Number(id) || 0;
  const isBuiltin = canonicalTarget === 'resource' && numericId === 0;
  const path =
    canonicalTarget === 'aggregation'
      ? `/mcp/g/${slug || '<slug>'}`
      : isBuiltin
        ? '/mcp/s/subdeck'
        : `/mcp/s/${slug || '<slug>'}`;
  let activeFormat = 'claude';
  let mode = 'placeholder';
  let requestSeq = 0;
  const previewCache = new Map();
  let currentData = null;

  const modal = mountModal({
    title: `导出配置 · ${name || 'MCP'}`,
    width: 760,
    trapFocus: true,
    bodyHtml: exportDialogHtml(),
    footerHtml: '<button type="button" class="btn ghost" data-mcp-export-close>关闭</button>',
    onClose: () => {
      requestSeq += 1;
      previewCache.clear();
      currentData = null;
    },
  });

  const body = modal.bodyEl;
  if (!body) return;
  const endpointEl = body.querySelector('[data-mcp-export-endpoint]');
  const warningEl = body.querySelector('[data-mcp-export-warning]');
  const previewEl = body.querySelector('[data-mcp-export-preview]');
  const varsList = body.querySelector('[data-mcp-export-vars]');
  const metaEl = body.querySelector('[data-mcp-export-meta]');
  const loadingEl = body.querySelector('[data-mcp-export-loading]');
  const errorEl = body.querySelector('[data-mcp-export-error]');
  const copyBtn = body.querySelector('[data-mcp-export-copy]');
  const downloadBtn = body.querySelector('[data-mcp-export-download]');
  const modeInputs = Array.from(body.querySelectorAll('[data-mcp-mode]'));
  const placeholderInput = modeInputs.find((input) => input.value === 'placeholder');
  const formatInputs = Array.from(body.querySelectorAll('[data-mcp-format]'));

  if (endpointEl) {
    endpointEl.innerHTML = `<span class="mcp-export-endpoint-label">${
      canonicalTarget === 'resource' && !isBuiltin ? '网关地址' : '端点地址'
    }</span><code>${escapeHtml(
      buildEndpointUrl(path)
    )}</code>${
      canonicalTarget === 'resource' && !isBuiltin
        ? '<span class="mcp-export-endpoint-note">导出内容为该资源的上游配置</span>'
        : ''
    }`;
  }
  modal.footerEl
    .querySelector('[data-mcp-export-close]')
    ?.addEventListener('click', () => modal.close());
  errorEl
    ?.querySelector('[data-mcp-export-retry]')
    ?.addEventListener('click', () => void loadPreview(activeFormat));

  function warningMessages(data) {
    const messages = [];
    if (!enabled || (canonicalTarget === 'resource' && numericId > 0 && !directEnabled)) {
      messages.push('端点当前不可用，客户端连接会返回 403。');
    }
    if (canonicalTarget === 'aggregation' && emptyAggregation) {
      messages.push('聚合内没有启用的 MCP，仍可导出，但 tools/list 为空。');
    }
    const warnings = Array.isArray(data?.warnings) ? data.warnings : [];
    for (const warning of warnings) {
      if (!warning || typeof warning !== 'object') continue;
      if (warning.code === 'public_url_unavailable') {
        messages.push('无法生成绝对地址，导出将使用相对路径。');
      } else if (warning.code === 'empty_aggregation') {
        messages.push('聚合内没有启用的 MCP，仍可导出，但 tools/list 为空。');
      } else if (warning.code === 'endpoint_disabled') {
        messages.push('端点当前不可用，客户端连接会返回 403。');
      } else if (typeof warning.message === 'string' && warning.message.trim()) {
        messages.push(warning.message.trim());
      }
    }
    return [...new Set(messages)];
  }

  function applyPreview(data, plaintext) {
    currentData = data || null;
    if (loadingEl) loadingEl.hidden = true;
    if (errorEl) errorEl.hidden = true;
    if (previewEl) {
      const config =
        data && data.config && typeof data.config === 'object' ? data.config : { mcpServers: {} };
      previewEl.textContent = JSON.stringify(config, null, 2);
    }
    if (metaEl) {
      metaEl.textContent = plaintext ? '明文配置' : '占位符配置';
    }
    const messages = warningMessages(data);
    if (warningEl) {
      warningEl.hidden = !messages.length;
      warningEl.innerHTML = messages.length
        ? `${icon('alert', 15)}<div class="mcp-export-warning-text">${messages
            .map((message) => `<p>${escapeHtml(message)}</p>`)
            .join('')}</div>`
        : '';
    }
    if (varsList) {
      const variables = Array.isArray(data?.variables) ? data.variables : [];
      varsList.innerHTML = variables.length
        ? variables
            .map((variable) => {
              const variableName = String(variable?.name || '');
              const serverName = String(variable?.serverName || '');
              const key = String(variable?.key || '');
              const metaText =
                variable?.kind === 'token' || variable?.builtin || Number(variable?.serverId) === 0
                  ? '端点 Token；在 Token 管理创建后填入'
                  : `${serverName} · ${variable?.kind === 'header' ? '请求头' : '环境变量'} ${key}`;
              return `<li class="mcp-export-var">
                <code class="mcp-export-var-name">${escapeHtml('${' + variableName + '}')}</code>
                <span class="mcp-export-var-meta">${escapeHtml(metaText)}</span>
              </li>`;
            })
            .join('')
        : '<li class="mcp-export-var-empty">没有需要额外设置的变量。</li>';
    }
    const hasConfig = Number(data?.serverCount) > 0;
    if (copyBtn) copyBtn.disabled = !hasConfig;
    if (downloadBtn) downloadBtn.disabled = !hasConfig;
  }

  async function loadPreview(format, plaintext = false) {
    if (!modal.overlay.isConnected) return;
    const seq = ++requestSeq;
    if (loadingEl) loadingEl.hidden = false;
    if (errorEl) errorEl.hidden = true;
    if (previewEl) previewEl.textContent = '';
    if (varsList) varsList.innerHTML = '';
    if (metaEl) metaEl.textContent = '';
    if (warningEl) {
      warningEl.hidden = true;
      warningEl.innerHTML = '';
    }
    if (copyBtn) copyBtn.disabled = true;
    if (downloadBtn) downloadBtn.disabled = true;
    try {
      const params = {
        target: canonicalTarget,
        id: numericId,
        format,
        plaintext: plaintext ? 1 : 0,
      };
      if (plaintext) params.confirm = 1;
      const data = await api.exportMcpConfig(params);
      if (seq !== requestSeq || !modal.overlay.isConnected) return;
      if (!plaintext) previewCache.set(format, data);
      applyPreview(data, plaintext);
    } catch (err) {
      if (seq !== requestSeq || !modal.overlay.isConnected) return;
      if (loadingEl) loadingEl.hidden = true;
      if (errorEl) {
        errorEl.hidden = false;
        const textEl = errorEl.querySelector('[data-mcp-export-error-text]');
        if (textEl) textEl.textContent = safeErrorMessage(err, '导出配置加载失败，请稍后重试');
      }
      if (err && err.status === 401) onSessionExpired?.();
    }
  }

  formatInputs.forEach((input) => {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      activeFormat = input.value === 'ccswitch' ? 'ccswitch' : 'claude';
      if (mode === 'plaintext') void loadPreview(activeFormat, true);
      else {
        const cached = previewCache.get(activeFormat);
        if (cached) applyPreview(cached, false);
        else void loadPreview(activeFormat, false);
      }
    });
  });

  modeInputs.forEach((input) => {
    input.addEventListener('change', async () => {
      if (!input.checked) return;
      if (input.value === 'plaintext') {
        modeInputs.forEach((entry) => {
          entry.disabled = true;
        });
        const confirmed = await confirmDialog({
          title: '导出明文配置？',
          message:
            '将包含环境变量与请求头值（不包含 MCP Token）。请只发送给可信客户端，并避免截图/转发到聊天群。',
          confirmText: '导出明文',
        });
        modeInputs.forEach((entry) => {
          entry.disabled = false;
        });
        if (!confirmed) {
          if (placeholderInput) placeholderInput.checked = true;
          return;
        }
        mode = 'plaintext';
        void loadPreview(activeFormat, true);
        return;
      }
      mode = 'placeholder';
      const cached = previewCache.get(activeFormat);
      if (cached) applyPreview(cached, false);
      else void loadPreview(activeFormat, false);
    });
  });

  copyBtn?.addEventListener('click', async () => {
    if (!currentData) return;
    const text = JSON.stringify(currentData.config || { mcpServers: {} }, null, 2);
    const ok = await copyText(text);
    if (ok) toast('已复制配置', 'success');
    else {
      if (previewEl) selectElementText(previewEl);
      toast('复制失败，请手动选择预览内容', 'error');
    }
  });

  downloadBtn?.addEventListener('click', () => {
    if (!currentData) return;
    const filename = exportFilename(activeFormat, mode === 'plaintext', isBuiltin ? 'subdeck' : slug);
    try {
      downloadText(JSON.stringify(currentData.config || { mcpServers: {} }, null, 2), filename);
      toast(`已下载 ${filename}`, 'success');
    } catch (err) {
      toast(safeErrorMessage(err, '下载失败，请稍后重试'), 'error');
    }
  });

  void loadPreview('claude', false);
}

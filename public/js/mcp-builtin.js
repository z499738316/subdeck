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
 * 1.31.0 内置 MCP（id=0）前端模块。
 *
 * 只负责内置卡片、工具配置弹窗、Token 管理弹窗与可见工具预览：
 * - 内置服务器不进入外部列表，也不提供删除/改名/改地址/改 transport；
 * - 工具配置提交完整草稿（分类 + 工具），筛选只影响显示；
 * - Token 明文只在创建/轮换响应中出现一次，关闭弹窗时清空 DOM；
 * - 所有弹窗复用 ui.js 的 mountModal / confirmDialog / toast / copyText。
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
  {
    key: 'readonly',
    name: '只读',
    description: '不发起外部请求的读取工具。',
  },
  {
    key: 'builder',
    name: '构建',
    description: '只读 + 抓取/搜索/实测。',
  },
  {
    key: 'full',
    name: '完整只读',
    description: '全部非管理只读工具。',
  },
  {
    key: 'admin',
    name: '管理',
    description: 'P0 与 full 相同；管理工具不通过 MCP 暴露。',
  },
];

const TOKEN_STATUS_UI = {
  active: { label: '可用', className: 'on' },
  expired: { label: '已过期', className: 'bad' },
  revoked: { label: '已撤销', className: 'pending' },
  disabled: { label: '已停用', className: 'warn' },
};

let tokenModalSeq = 0;

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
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
  return key === 'admin' ? `${base}（P0 同 full）` : base;
}

function prefixText(prefix) {
  const value = String(prefix || '');
  if (!value) return '—';
  return value.endsWith('…') ? value : `${value}…`;
}

function asList(value) {
  return Array.isArray(value) ? value : [];
}

/* ------------------------------------------------------------------ */
/* 数据归一化                                                          */
/* ------------------------------------------------------------------ */

export function normalizeBuiltin(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const url = typeof item.url === 'string' ? item.url.trim() : '';
  return {
    id: 0,
    builtin: true,
    name: typeof item.name === 'string' && item.name ? item.name : 'subdeck',
    transport: typeof item.transport === 'string' && item.transport ? item.transport : 'http',
    url,
    urlConfigured: item.urlConfigured === undefined ? Boolean(url) : Boolean(item.urlConfigured),
    enabled: Boolean(item.enabled),
    status: typeof item.status === 'string' ? item.status : '',
    effectiveToolCount: num(item.effectiveToolCount),
    readonlyToolCount: num(item.readonlyToolCount),
    tokenCount: num(item.tokenCount),
    activeTokenCount: num(item.activeTokenCount),
    expiredTokenCount: num(item.expiredTokenCount),
    revokedTokenCount: num(item.revokedTokenCount),
    toolsVersion: num(item.toolsVersion),
    lastUsedAt: typeof item.lastUsedAt === 'string' ? item.lastUsedAt : '',
    notice: typeof item.notice === 'string' ? item.notice : '',
  };
}

/* ------------------------------------------------------------------ */
/* 内置卡片                                                            */
/* ------------------------------------------------------------------ */

function builtinStatus(builtin) {
  if (!builtin.enabled) return { label: '已停用', className: 'warn' };
  if (builtin.activeTokenCount > 0) return { label: '运行中', className: 'on' };
  if (builtin.tokenCount === 0) return { label: '已启用 · 无 Token', className: 'warn' };
  return { label: '已启用 · Token 全部失效', className: 'bad' };
}

function builtinTokenSummary(builtin) {
  if (builtin.tokenCount === 0) return '无 Token';
  if (builtin.activeTokenCount === 0) return 'Token 全部失效';
  return `Token ${builtin.activeTokenCount} 可用 / 共 ${builtin.tokenCount}`;
}

function skeletonCardHtml() {
  return `<article class="mcp-builtin-card mcp-builtin-skeleton" data-mcp-builtin aria-busy="true" aria-label="正在读取内置 MCP">
    <span class="mcp-builtin-skeleton-line mcp-builtin-skeleton-title" aria-hidden="true"></span>
    <span class="mcp-builtin-skeleton-line" aria-hidden="true"></span>
    <span class="mcp-builtin-skeleton-line mcp-builtin-skeleton-short" aria-hidden="true"></span>
  </article>`;
}

function missingCardHtml(error) {
  return `<article class="mcp-builtin-card mcp-builtin-missing" data-mcp-builtin>
    <div class="mcp-builtin-head">
      <strong class="mcp-name">未读取到内置 MCP</strong>
    </div>
    <p class="mcp-builtin-note">${
      error
        ? `加载失败：${escapeHtml(error)}`
        : '请确认服务已升级到 1.31.0，或稍后重试。外部 MCP 服务器不受影响。'
    }</p>
    <div class="mcp-builtin-actions">
      <button type="button" class="btn small ghost" data-mcp-builtin-retry>${icon(
        'refresh',
        14
      )}重试</button>
    </div>
  </article>`;
}

/**
 * 内置卡片从不进入外部列表；始终渲染在列表最前面。
 * 不支持删除 / 改名 / 改 URL / 改 transport。
 */
export function builtinCardHtml(builtin, { loading = false, missing = false, error = '' } = {}) {
  if (loading) return skeletonCardHtml();
  if (!builtin) return missing ? missingCardHtml(error) : '';

  const status = builtinStatus(builtin);
  const tokenSummary = builtinTokenSummary(builtin);
  const urlText =
    builtin.urlConfigured && builtin.url ? builtin.url : '未配置公网地址';
  const transport = String(builtin.transport || 'http');
  const readonlyCount = builtin.readonlyToolCount || 0;
  const effectiveCount = builtin.effectiveToolCount || 0;
  const noUrl = !builtin.urlConfigured || !builtin.url;
  const noActiveToken = builtin.activeTokenCount <= 0;
  const copyDisabled = noUrl || noActiveToken;
  const copyReason = noUrl
    ? '先配置公网地址，才能复制内置 MCP 配置。'
    : noActiveToken
      ? '创建并启用至少一个 Token 后，才能复制可用配置。'
      : '';

  let note = '';
  let inlineAction = '';
  if (!builtin.enabled) {
    note = '停用后 /mcp 返回 403（server_disabled）；Token 保留，重新启用后同一 Token 自动恢复。';
  } else if (builtin.tokenCount === 0) {
    note = '已启用 · 客户端连接会收到 401；创建 Token 后才能连接。';
    inlineAction =
      ' <button type="button" class="btn small ghost" data-mcp-builtin-tokens>创建第一个 Token</button>';
  } else if (builtin.activeTokenCount === 0) {
    note = 'Token 全部失效；请轮换或创建新 Token。';
    inlineAction =
      ' <button type="button" class="btn small ghost" data-mcp-builtin-tokens>去 Token 管理</button>';
  } else {
    note = '只读 MCP：propose_* 与管理写工具不会通过 /mcp 暴露。';
  }

  const warnings = [];
  if (noUrl) {
    warnings.push(`<div class="mcp-builtin-warning" role="status">
      ${icon('alert', 15)}
      <span>未配置公网地址，Claude Code / CC Switch 无法使用内置 MCP。在「系统设置 → 服务与集成 → 公开地址」填写站点访问地址。</span>
      <a href="#/settings">去设置</a>
    </div>`);
  }
  if (transport !== 'http') {
    warnings.push(`<div class="mcp-builtin-warning" role="status">
      ${icon('alert', 15)}
      <span>内置传输方式异常，请检查服务版本（当前 ${escapeHtml(transport)}）。</span>
    </div>`);
  }

  return `<article class="mcp-builtin-card" data-mcp-builtin>
    <div class="mcp-builtin-head">
      <div class="mcp-builtin-title">
        <strong class="mcp-name">Sub-Deck（内置）</strong>
        <span class="mcp-builtin-badges">
          <span class="mini-badge">内置</span>
          <span class="mini-badge">${escapeHtml(transport.toUpperCase())}</span>
          <span class="status-pill mcp-status ${status.className}">${status.label}</span>
        </span>
      </div>
      <div class="mcp-builtin-side">
        <label class="switch-row mcp-builtin-toggle-row">
          <input type="checkbox" data-mcp-builtin-toggle${
            builtin.enabled ? ' checked' : ''
          } aria-label="启用内置 MCP">
          <span>${builtin.enabled ? '已启用' : '已停用'}</span>
        </label>
        ${helpButtonHtml('mcp-builtin', '连接排查')}
      </div>
    </div>
    <div class="mcp-builtin-url">
      <span class="mcp-builtin-url-label">地址</span>
      <code class="mcp-builtin-url-value">${escapeHtml(urlText)}</code>
      <button type="button" class="btn small ghost" data-mcp-builtin-copy-url${
        noUrl ? ' disabled' : ''
      } title="${noUrl ? '先配置公网地址' : '复制内置 MCP 地址'}">${icon(
        'copy',
        14
      )}复制地址</button>
    </div>
    <div class="mcp-builtin-stats">
      <span class="mcp-builtin-stat">有效工具 <strong>${effectiveCount}/${readonlyCount}</strong>${helpButtonHtml(
        'mcp-builtin-count',
        '有效工具口径'
      )}</span>
      <span class="mcp-builtin-stat">${escapeHtml(tokenSummary)}</span>
    </div>
    <p class="mcp-builtin-note">${escapeHtml(note)}${inlineAction}</p>
    <div class="mcp-builtin-actions">
      <button type="button" class="btn small ghost" data-mcp-builtin-tools>${icon(
        'settings',
        14
      )}配置工具</button>
      <button type="button" class="btn small ghost" data-mcp-builtin-tokens>${icon(
        'key',
        14
      )}Token 管理</button>
      <button type="button" class="btn small ghost" data-mcp-builtin-copy${
        copyDisabled ? ' disabled' : ''
      } title="${escapeHtml(copyDisabled ? copyReason : '复制仅含内置项的 Claude Code 片段')}">${icon(
        'copy',
        14
      )}复制配置</button>
    </div>
    ${copyDisabled ? `<p class="mcp-builtin-copy-note">${escapeHtml(copyReason)}</p>` : ''}
    ${warnings.join('')}
  </article>`;
}

function builtinConnectHelpHtml() {
  return `<p><strong>401</strong>：未带 Token，或 Token 错误 / 过期 / 撤销。请到「Token 管理」创建或轮换。</p>
    <p><strong>403 server_disabled</strong>：内置 MCP 已停用。打开卡片开关后，同一 Token 会自动恢复。</p>
    <p><strong>429 rate_limited</strong>：超过限流。按响应中的 <code>Retry-After</code> 重试；操作日志可查 <code>mcp.rate_limited</code>。</p>
    <p><strong>404 / 5xx</strong>：检查公网地址、反向代理与 <code>/mcp</code> 路径。</p>`;
}

function builtinCountHelpHtml() {
  return `<p>有效工具数按全局口径统计：分类开 AND 工具开关开 AND 依赖可用；不包含 Profile 收窄，MCP 可暴露上限 22 个只读工具。</p>
    <p>每个 Token 的精确可见数量，请在该 Token 的「预览」中查看。</p>`;
}

export function openBuiltinHelp(trigger) {
  if (!trigger) return;
  const scope = String(trigger.dataset?.helpScope || 'mcp-builtin');
  if (scope === 'mcp-builtin-count') {
    openHelpDialog({
      trigger,
      title: '有效工具数口径',
      scope,
      bodyHtml: builtinCountHelpHtml(),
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
/* 内置启停 / 复制                                                      */
/* ------------------------------------------------------------------ */

export async function toggleBuiltinEnabled({ builtin, input, onSessionExpired } = {}) {
  if (!builtin || !input) return null;
  const enabled = Boolean(input.checked);
  if (!enabled) {
    const confirmed = await confirmDialog({
      title: '停用内置 MCP？',
      message:
        '停用后 /mcp 返回 403（server_disabled），所有客户端立即无法连接；Token 不会被删除，重新启用后恢复。',
      confirmText: '停用',
      danger: true,
    });
    if (!confirmed) {
      input.checked = true;
      return null;
    }
  }
  input.disabled = true;
  try {
    const data = await api.updateMcpServer(0, { enabled });
    const saved = normalizeBuiltin(data?.server || { ...builtin, enabled });
    toast(enabled ? '已启用内置 MCP' : '已停用内置 MCP，Token 已保留', 'success');
    return saved;
  } catch (err) {
    input.checked = !enabled;
    input.disabled = false;
    if (err && err.status === 401) {
      onSessionExpired?.();
      return null;
    }
    toast(safeErrorMessage(err, '状态更新失败，请稍后重试'), 'error');
    return null;
  }
}

export async function copyBuiltinUrl(builtin) {
  const url = builtin?.url;
  if (!url) {
    toast('未配置公网地址，无法复制地址', 'warn');
    return;
  }
  const ok = await copyText(url);
  toast(ok ? '已复制内置 MCP 地址' : '复制失败：请使用 HTTPS，或手动选择地址', ok ? 'success' : 'error');
}

export async function copyBuiltinConfig({ builtin, onSessionExpired } = {}) {
  if (!builtin) return;
  if (!builtin.urlConfigured || !builtin.url) {
    toast('未配置公网地址，无法复制内置 MCP 配置', 'warn');
    return;
  }
  if (builtin.activeTokenCount <= 0) {
    toast('没有可用 Token，复制配置前请先创建 Token', 'warn');
    return;
  }
  try {
    const data = await api.exportMcpConfig({ format: 'claude', plaintext: 0, builtinOnly: 1 });
    if (!data || !data.builtinIncluded) {
      toast('未配置公网地址，无法复制内置 MCP 配置', 'warn');
      return;
    }
    const config =
      data.config && typeof data.config === 'object' ? data.config : { mcpServers: {} };
    const text = JSON.stringify(config, null, 2);
    const ok = await copyText(text);
    toast(
      ok ? '已复制内置 MCP 配置（Token 使用占位符）' : '复制失败：请确认使用 HTTPS，或改用导出配置',
      ok ? 'success' : 'error'
    );
  } catch (err) {
    if (err && err.status === 401) {
      onSessionExpired?.();
      return;
    }
    toast(safeErrorMessage(err, '复制内置 MCP 配置失败，请稍后重试'), 'error');
  }
}

/* ------------------------------------------------------------------ */
/* 工具配置弹窗                                                        */
/* ------------------------------------------------------------------ */

function normalizeTool(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const name = typeof item.name === 'string' ? item.name : '';
  return {
    name,
    title: typeof item.title === 'string' ? item.title : '',
    label:
      typeof item.label === 'string' && item.label
        ? item.label
        : typeof item.title === 'string' && item.title
          ? item.title
          : name,
    description: typeof item.description === 'string' ? item.description : '',
    category: typeof item.category === 'string' ? item.category : '',
    permission: PERMISSION_LABELS[item.permission] ? item.permission : 'read',
    risk: RISK_LABELS[item.risk] ? item.risk : 'low',
    riskKind: typeof item.riskKind === 'string' ? item.riskKind : '',
    riskNotes: typeof item.riskNotes === 'string' ? item.riskNotes : '',
    scopes: asList(item.scopes),
    mcpExposed: item.mcpExposed !== false,
    defaultEnabled: Boolean(item.defaultEnabled),
    enabled: Boolean(item.enabled),
    available: item.available !== false,
    dependencyAvailable: item.dependencyAvailable !== false,
    unavailableReason: typeof item.unavailableReason === 'string' ? item.unavailableReason : '',
    lastUsedAt: typeof item.lastUsedAt === 'string' ? item.lastUsedAt : '',
    settingsHash: typeof item.settingsHash === 'string' ? item.settingsHash : '',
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
    unavailableReason:
      typeof item.unavailableReason === 'string' ? item.unavailableReason : '',
  };
}

function normalizeToolsResponse(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const tools = asList(source.tools).map(normalizeTool).filter((tool) => tool.name);
  const rawCategories = asList(source.categories);
  const categories = [];
  const seen = new Set();
  const addCategory = (category) => {
    if (!category.id || seen.has(category.id)) return;
    seen.add(category.id);
    categories.push(category);
  };
  for (const id of CATEGORY_ORDER) {
    const found = rawCategories.find((item) => String(item?.id || item?.key || '') === id);
    if (found) addCategory(normalizeCategory(found, id));
    else if (tools.some((tool) => tool.category === id)) {
      addCategory(normalizeCategory({ id, defaultEnabled: id !== 'admin' }, id));
    }
  }
  for (const item of rawCategories) {
    addCategory(normalizeCategory(item));
  }
  for (const tool of tools) {
    if (!seen.has(tool.category)) addCategory(normalizeCategory({ id: tool.category }));
  }
  return {
    tools,
    categories,
    profiles: asList(source.profiles),
    effectiveCount: num(source.effectiveCount),
    readonlyToolCount: num(source.readonlyToolCount),
    toolsVersion: num(source.toolsVersion) || num(source.version),
    notice: typeof source.notice === 'string' ? source.notice : '',
  };
}

function toolUnavailableNote(tool) {
  if (!tool.mcpExposed) return '';
  if (!tool.dependencyAvailable) {
    return `依赖不可用：${tool.unavailableReason || '依赖不可用'}`;
  }
  return tool.unavailableReason ? `不可用：${tool.unavailableReason}` : '';
}

function toolsModalHtml() {
  return `<div class="mcp-tools-modal">
    <p class="mcp-tools-notice">P0 只读：写/提案工具不会通过 /mcp 执行；网页 AI 不受此开关影响。</p>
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
    <p class="mcp-tools-filter-note" data-mcp-tools-filter-note hidden>筛选只影响显示，全选/全不选作用于全部工具。</p>
    <div class="mcp-tools-list" data-mcp-tools-list aria-live="polite" aria-busy="true"></div>
    <p class="form-error mcp-tools-error" data-mcp-tools-error role="alert" hidden></p>
  </div>`;
}

export function openMcpToolsDialog({ onSessionExpired, onSaved } = {}) {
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

  const modal = mountModal({
    title: '配置 MCP 工具',
    width: 920,
    bodyHtml: toolsModalHtml(),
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
    return categoryTools(categoryId).filter((tool) => tool.mcpExposed);
  }

  function isDraftOn(tool) {
    return Boolean(draft.categories.get(tool.category)) && Boolean(draft.tools.get(tool.name));
  }

  function isEffectiveOn(tool) {
    return isDraftOn(tool) && Boolean(tool.available);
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
    const categoryDraft = {};
    for (const category of categories) {
      categoryDraft[category.id] = Boolean(draft.categories.get(category.id));
    }
    const toolDraft = {};
    for (const tool of tools) toolDraft[tool.name] = Boolean(draft.tools.get(tool.name));
    return { categories: categoryDraft, tools: toolDraft };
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
      draft.tools.set(tool.name, Boolean(tool.enabled));
    }
  }

  function triStateOf(categoryId) {
    return categoryTriState(categoryId);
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
    let exposedOn = 0;
    for (const tool of tools) {
      if (!isDraftOn(tool)) continue;
      enabledCount += 1;
      if (tool.mcpExposed && tool.available) exposedOn += 1;
    }
    const exposedLimit =
      data.readonlyToolCount || tools.filter((tool) => tool.mcpExposed).length;
    summaryEl.textContent = `已启用 ${enabledCount}/${tools.length} · MCP 可暴露 ${exposedOn}/${exposedLimit}`;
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
      const tri = triStateOf(id);
      input.indeterminate = tri === 'partial';
      input.setAttribute('aria-checked', tri === 'partial' ? 'mixed' : tri === 'on' ? 'true' : 'false');
    }
  }

  function toolHtml(tool) {
    const checked = isDraftOn(tool);
    const disabled = !tool.available;
    const permission = PERMISSION_LABELS[tool.permission] || '只读';
    const risk = RISK_LABELS[tool.risk] || '低风险';
    const lastUsed = tool.lastUsedAt
      ? `<span class="mcp-tools-last" title="${escapeHtml(
          formatDateTime(tool.lastUsedAt) || ''
        )}">最近使用 ${escapeHtml(timeAgo(tool.lastUsedAt) || formatDateTime(tool.lastUsedAt))}</span>`
      : '<span class="mcp-tools-last">从未使用</span>';
    const reason = toolUnavailableNote(tool);
    const riskNotes =
      tool.risk === 'high' && tool.riskNotes
        ? `<span class="mcp-tools-risk-note">${escapeHtml(tool.riskNotes)}</span>`
        : '';
    return `<label class="mcp-tools-tool${disabled ? ' is-unavailable' : ''}" data-mcp-tool-row="${escapeHtml(
      tool.name
    )}">
      <input type="checkbox" data-mcp-tool="${escapeHtml(tool.name)}"${
        checked ? ' checked' : ''
      }${disabled ? ' disabled' : ''} aria-label="启用 ${escapeHtml(tool.label)}">
      <span class="mcp-tools-tool-main">
        <span class="mcp-tools-tool-title">
          <strong>${escapeHtml(tool.label)}</strong>
          <code class="mcp-tools-tool-name">${escapeHtml(tool.name)}</code>
        </span>
        <span class="mcp-tools-tool-desc">${escapeHtml(tool.description)}</span>
        <span class="mcp-tools-tool-badges">
          <span class="mini-badge mcp-tools-badge">${permission}</span>
          <span class="mini-badge mcp-tools-badge">${risk}</span>
          ${lastUsed}
        </span>
        ${reason ? `<span class="mcp-tools-tool-reason">${escapeHtml(reason)}</span>` : ''}
        ${riskNotes}
        ${
          tool.mcpExposed
            ? ''
            : '<span class="mcp-tools-tool-note">P0 不通过 /mcp 暴露，仅网页 AI 可用</span>'
        }
      </span>
    </label>`;
  }

  function categoryHtml(category, toolList, expanded) {
    const exposed = toolList.filter((tool) => tool.mcpExposed);
    const exposedCount = category.exposedCount || exposed.length;
    let onCount = 0;
    for (const tool of exposed) if (isDraftOn(tool)) onCount += 1;
    const tri = triStateOf(category.id);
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
    return `<div class="empty mcp-empty mcp-tools-empty">
      <div class="empty-icon">${icon('code', 24)}</div>
      <p>当前没有可配置的工具。请检查服务版本。</p>
      <div class="empty-actions">
        <button type="button" class="btn small ghost" data-mcp-tools-retry>重试</button>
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
      return [tool.label, tool.title, tool.name, tool.description, categoryLabel(tool.category)]
        .map((value) => String(value || '').toLowerCase())
        .some((value) => value.includes(query));
    };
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
      sections.push({ category, tools: visibleTools, expanded: Boolean(query) || !collapsed.has(category.id) });
    }

    if (!sections.length) {
      listEl.innerHTML = emptyStateHtml(query ? 'search' : 'enabled');
      updateSummary();
      updateFilterNote();
      updateSaveState();
      return;
    }

    listEl.innerHTML = sections
      .map((section) => categoryHtml(section.category, section.tools, section.expanded))
      .join('');
    syncCategoryInputs();
    updateSummary();
    updateFilterNote();
    updateSaveState();
  }

  function applySelectAll() {
    for (const category of categories) {
      if (category.id === 'admin') continue;
      draft.categories.set(category.id, true);
      for (const tool of categoryTools(category.id)) {
        if (!tool.mcpExposed) draft.tools.set(tool.name, false);
        else if (tool.available) draft.tools.set(tool.name, true);
      }
    }
    renderTools();
  }

  function applySelectNone() {
    for (const category of categories) draft.categories.set(category.id, false);
    for (const tool of tools) draft.tools.set(tool.name, false);
    renderTools();
  }

  async function applyReset() {
    const confirmed = await confirmDialog({
      title: '恢复默认工具配置？',
      message: '恢复默认只会修改当前草稿，点击保存后才生效；取消则保留当前草稿。',
      confirmText: '恢复默认',
    });
    if (!confirmed) return;
    for (const category of categories) {
      draft.categories.set(category.id, Boolean(category.defaultEnabled));
    }
    for (const tool of tools) {
      draft.tools.set(tool.name, Boolean(tool.defaultEnabled));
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
        if (!on || !tool.mcpExposed) draft.tools.set(tool.name, false);
        else if (tool.available) draft.tools.set(tool.name, true);
      }
      renderTools();
      return;
    }
    const toolName = target.dataset.mcpTool;
    if (!toolName) return;
    const tool = tools.find((entry) => entry.name === toolName);
    if (!tool || !tool.available) return;
    draft.tools.set(toolName, target.checked);
    if (target.checked) draft.categories.set(tool.category, true);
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
    }
  }

  async function load() {
    const seq = ++loadSeq;
    loading = true;
    error = '';
    data = null;
    renderTools();
    try {
      const response = await api.mcpTools();
      if (seq !== loadSeq || !modal.overlay.isConnected) return;
      data = normalizeToolsResponse(response);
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
      const result = await api.updateMcpTools(payload());
      if (!modal.overlay.isConnected) return;
      baseline = serializeDraft();
      saved = true;
      saving = false;
      modal.close();
      const affected = num(result?.affectedTokens);
      toast(`工具配置已保存，影响 ${affected} 个 Token`, 'success');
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
        errorEl.textContent = `保存失败：${safeErrorMessage(err, '请稍后重试')}`;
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
  let status = ['active', 'expired', 'revoked', 'disabled'].includes(item.status)
    ? item.status
    : '';
  if (!status) {
    if (revokedAt) status = 'revoked';
    else if (expiresAt && new Date(expiresAt).getTime() <= Date.now()) status = 'expired';
    else status = 'active';
  }
  return {
    id: num(item.id),
    name: typeof item.name === 'string' ? item.name : '',
    prefix: typeof item.prefix === 'string' ? item.prefix : '',
    profile: typeof item.profile === 'string' ? item.profile : 'readonly',
    scope: typeof item.scope === 'string' ? item.scope : 'read',
    rateLimit: num(item.rateLimit),
    expiresAt,
    permanent: item.permanent === undefined ? !expiresAt : Boolean(item.permanent),
    revokedAt,
    lastUsedAt: typeof item.lastUsedAt === 'string' ? item.lastUsedAt : '',
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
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
      <p class="mcp-token-head-text">Token 只保存哈希，明文只显示一次；P0 固定只读。</p>
      <button type="button" class="btn primary" data-mcp-token-create>${icon(
        'plus',
        15
      )}创建 Token</button>
    </div>
    <p class="mcp-token-summary" data-mcp-token-summary aria-live="polite"></p>
    <div class="mcp-token-list" data-mcp-token-list aria-live="polite"></div>
  </div>`;
}

function profileHelpHtml() {
  const rows = FALLBACK_PROFILES.map(
    (profile) =>
      `<p><strong>${escapeHtml(profile.name)} ${escapeHtml(profile.key)}</strong>：${escapeHtml(
        profile.description
      )}</p>`
  ).join('');
  return `${rows}<p>Scope 固定为只读 <code>read</code>；P0 不会获得任何写能力。</p>`;
}

export function openMcpTokensDialog({ builtin = null, onSessionExpired, onChanged, onOpenTools } = {}) {
  let items = [];
  let summary = { active: 0, expired: 0, revoked: 0 };
  let profiles = [];
  let loading = true;
  let error = '';
  let loadSeq = 0;

  const modal = mountModal({
    title: 'MCP Token',
    subtitle: 'Token 只保存哈希，明文只显示一次；P0 固定只读。',
    width: 860,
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
  modal.footerEl?.querySelector('[data-mcp-token-close]')?.addEventListener('click', () => modal.close());

  body.addEventListener('click', onClick);
  void reload();

  function findItem(id) {
    return items.find((item) => item.id === Number(id)) || null;
  }

  function summaryText() {
    const disabled = items.filter((item) => item.status === 'disabled').length;
    const parts = [
      `可用 ${summary.active || 0}`,
      `已过期 ${summary.expired || 0}`,
      `已撤销 ${summary.revoked || 0}`,
    ];
    if (disabled) parts.push(`已停用 ${disabled}`);
    return parts.join(' · ');
  }

  function tokenRowHtml(item) {
    const status = tokenStatusUi(item.status);
    const actions = [];
    if (item.status === 'revoked') {
      actions.push('<span class="mcp-token-note">已撤销，无法恢复</span>');
    } else if (item.status === 'disabled') {
      actions.push('<span class="mcp-token-note">P0 不提供 Token 级启停</span>');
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
    const visible =
      item.visibleToolCount === null ? '—' : String(item.visibleToolCount);
    const lastUsed = item.lastUsedAt
      ? timeAgo(item.lastUsedAt) || formatDateTime(item.lastUsedAt)
      : '从未使用';
    return `<article class="mcp-token-row" data-mcp-token-row="${item.id}" data-mcp-token-status="${escapeHtml(
      item.status
    )}">
      <div class="mcp-token-main">
        <div class="mcp-token-title">
          <strong class="mcp-token-name">${escapeHtml(item.name)}</strong>
          <code class="mcp-token-prefix">${escapeHtml(prefixText(item.prefix))}</code>
          <span class="status-pill ${status.className}">${status.label}</span>
        </div>
        <div class="mcp-token-meta">Profile ${escapeHtml(profileLabel(item.profile, profiles))} · Scope 只读 read</div>
        <div class="mcp-token-meta">${escapeHtml(tokenExpiryText(item))} · 最后使用 ${escapeHtml(
          lastUsed
        )}</div>
        <div class="mcp-token-meta">可见工具 ${escapeHtml(visible)} 个
          <button type="button" class="btn small ghost" data-mcp-token-preview="${
            item.id
          }" aria-label="预览 ${escapeHtml(item.name)} 的可见工具">预览</button>
        </div>
      </div>
      <div class="mcp-token-actions">${actions.join('')}</div>
    </article>`;
  }

  function renderTokens() {
    if (!listEl) return;
    listEl.setAttribute('aria-busy', loading ? 'true' : 'false');
    if (summaryEl) {
      summaryEl.textContent = loading || error ? '' : summaryText();
    }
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
        <h2>还没有 MCP Token</h2>
        <p>创建 Token 后，Claude Code / CC Switch 才能连接 /mcp。</p>
        <div class="empty-actions">
          <button type="button" class="btn primary" data-mcp-token-create>创建第一个 Token</button>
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
      const response = await api.mcpTokens();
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
      title: '轮换 MCP Token？',
      message: `轮换「${item.name}」？旧 Token 立即失效，已连接客户端需要更新配置；其他 Token 和 Server 启停不受影响。`,
      confirmText: '轮换',
      danger: true,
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
      title: '撤销 MCP Token？',
      message: `撤销「${item.name}」？撤销后立即失效，无法恢复；审计记录保留。`,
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

  function currentProfiles() {
    return profiles.length ? profiles : FALLBACK_PROFILES;
  }

  function openCreateTokenModal() {
    const group = `mcp-token-profile-${++tokenModalSeq}`;
    const validityGroup = `mcp-token-validity-${tokenModalSeq}`;
    const list = currentProfiles();
    let profile = 'readonly';
    let validity = '90';
    let submitting = false;
    let previewSeq = 0;
    let previewData = null;

    const profileOptions = list
      .map((entry, index) => {
        const key = String(entry.key || entry.id || 'readonly');
        const name = String(entry.name || entry.label || key);
        const description = String(entry.description || '');
        return `<label class="mcp-token-profile-option${index === 0 ? ' is-active' : ''}">
          <input type="radio" name="${group}" value="${escapeHtml(key)}" data-mcp-token-profile${
            index === 0 ? ' checked' : ''
          }>
          <span class="mcp-token-profile-text">
            <strong>${escapeHtml(name)} ${escapeHtml(key)}</strong>
            <small>${escapeHtml(description)}</small>
          </span>
        </label>`;
      })
      .join('');

    const createModal = mountModal({
      title: '创建 MCP Token',
      width: 620,
      bodyHtml: `<form class="mcp-token-create" data-mcp-token-form novalidate>
        <label class="field mcp-token-field">
          <span>名称</span>
          <input type="text" maxlength="60" data-mcp-token-name placeholder="例如：Claude Code 笔记本" autocomplete="off" spellcheck="false" data-autofocus>
          <small>1–60 个字符，必填。</small>
          <small class="mcp-field-error" data-mcp-token-name-error role="alert" hidden></small>
        </label>
        <fieldset class="mcp-token-profiles">
          <legend>Profile ${helpButtonHtml('mcp-token-profile', 'Profile 说明')}</legend>
          ${profileOptions}
        </fieldset>
        <div class="field mcp-token-field">
          <span>Scope</span>
          <div class="mcp-token-scope">${icon('lock', 14)}只读 read</div>
          <small>P0 固定只读，接口拒绝其他值。</small>
        </div>
        <fieldset class="mcp-token-validity">
          <legend>有效期</legend>
          <label class="switch-row">
            <input type="radio" name="${validityGroup}" value="90" data-mcp-token-validity checked>
            <span>90 天</span>
          </label>
          <label class="switch-row">
            <input type="radio" name="${validityGroup}" value="permanent" data-mcp-token-validity>
            <span>永久</span>
          </label>
          <p class="mcp-token-expiry" data-mcp-token-expiry></p>
          <p class="mcp-token-warning mcp-token-permanent-warning" data-mcp-token-permanent-warning hidden>永久 Token 不会自动过期，泄露后长期有效，建议只在可信设备使用。</p>
        </fieldset>
        <p class="mcp-token-preview-line" data-mcp-token-preview-line>
          该 Token 可见 <strong data-mcp-token-preview-count>计算中…</strong> 个工具
          <button type="button" class="btn small ghost" data-mcp-token-preview-open disabled>查看列表</button>
        </p>
        <p class="mcp-token-preview-error" data-mcp-token-preview-error hidden>无法预览，不影响创建。</p>
        <p class="form-error" data-mcp-token-form-error role="alert" hidden></p>
      </form>`,
      footerHtml: `<button type="button" class="btn ghost" data-mcp-token-create-cancel>取消</button>
        <button type="button" class="btn primary" data-mcp-token-create-submit>创建 Token</button>`,
      onClose: () => {
        previewSeq += 1;
      },
    });

    const createBody = createModal.bodyEl;
    if (!createBody) return;
    const nameInput = createBody.querySelector('[data-mcp-token-name]');
    const nameError = createBody.querySelector('[data-mcp-token-name-error]');
    const formError = createBody.querySelector('[data-mcp-token-form-error]');
    const previewCount = createBody.querySelector('[data-mcp-token-preview-count]');
    const previewOpen = createBody.querySelector('[data-mcp-token-preview-open]');
    const previewError = createBody.querySelector('[data-mcp-token-preview-error]');
    const expiryEl = createBody.querySelector('[data-mcp-token-expiry]');
    const permanentWarning = createBody.querySelector('[data-mcp-token-permanent-warning]');
    const submitBtn = createModal.footerEl?.querySelector('[data-mcp-token-create-submit]');
    const cancelBtn = createModal.footerEl?.querySelector('[data-mcp-token-create-cancel]');

    function updateExpiry() {
      if (expiryEl) {
        expiryEl.textContent =
          validity === 'permanent'
            ? '到期：永不过期'
            : `到期：${formatDateTime(new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString())}`;
      }
      if (permanentWarning) permanentWarning.hidden = validity !== 'permanent';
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

    async function refreshPreview() {
      const seq = ++previewSeq;
      previewData = null;
      if (previewCount) previewCount.textContent = '计算中…';
      if (previewOpen) previewOpen.disabled = true;
      if (previewError) previewError.hidden = true;
      try {
        const response = await api.mcpTokenPreview(profile);
        if (seq !== previewSeq || !createModal.overlay.isConnected) return;
        previewData = response;
        const count = num(response?.count ?? response?.toolCount);
        if (previewCount) previewCount.textContent = String(count);
        if (previewOpen) previewOpen.disabled = false;
      } catch (err) {
        if (seq !== previewSeq || !createModal.overlay.isConnected) return;
        if (previewCount) previewCount.textContent = '—';
        if (previewError) previewError.hidden = false;
        if (err && err.status === 401) onSessionExpired?.();
      }
    }

    createBody.querySelectorAll('[data-mcp-token-profile]').forEach((input) => {
      input.addEventListener('change', () => {
        if (!input.checked) return;
        profile = input.value;
        createBody.querySelectorAll('.mcp-token-profile-option').forEach((label) => {
          const control = label.querySelector('[data-mcp-token-profile]');
          label.classList.toggle('is-active', Boolean(control?.checked));
        });
        void refreshPreview();
      });
    });

    createBody.querySelectorAll('[data-mcp-token-validity]').forEach((input) => {
      input.addEventListener('change', () => {
        if (!input.checked) return;
        validity = input.value === 'permanent' ? 'permanent' : '90';
        updateExpiry();
      });
    });

    createBody.querySelector('[data-help-scope="mcp-token-profile"]')?.addEventListener('click', (event) => {
      const trigger = event.currentTarget;
      openHelpDialog({
        trigger,
        title: 'Token Profile 说明',
        scope: 'mcp-token-profile',
        bodyHtml: profileHelpHtml(),
      });
    });

    previewOpen?.addEventListener('click', () => {
      openTokenToolsPreview({
        title: `Token 可见工具 · ${profileLabel(profile, list)}`,
        profile,
        loader: () =>
          previewData && previewData.profile === profile
            ? Promise.resolve(previewData)
            : api.mcpTokenPreview(profile),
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
      const name = String(nameInput?.value || '').trim();
      if (!name) {
        if (nameError) {
          nameError.textContent = '名称不能为空';
          nameError.hidden = false;
        }
        nameInput?.setAttribute('aria-invalid', 'true');
        nameInput?.focus();
        return;
      }
      if (name.length > 60) {
        if (nameError) {
          nameError.textContent = '名称不能超过 60 个字符';
          nameError.hidden = false;
        }
        nameInput?.setAttribute('aria-invalid', 'true');
        nameInput?.focus();
        return;
      }
      submitting = true;
      submitBtn.disabled = true;
      submitBtn.setAttribute('aria-busy', 'true');
      const originalText = submitBtn.textContent;
      submitBtn.textContent = '创建中…';
      try {
        const response = await api.createMcpToken({
          name,
          profile,
          expiresInDays: validity === 'permanent' ? null : 90,
        });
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
          submitBtn.textContent = originalText;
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
    void refreshPreview();
  }

  function openOneTimeToken({ title, token, item, previousPrefix = '' }) {
    let copied = false;
    let plain = String(token || '');
    const tokenItem = item || null;
    const modalOnce = mountModal({
      title,
      width: 620,
      bodyHtml: `<div class="mcp-token-once" data-mcp-token-once>
        <p class="mcp-token-warning" role="alert">${icon(
          'alert',
          15
        )}这是唯一一次显示明文。关闭后只能看到前缀，无法找回。</p>
        <div class="mcp-token-plain">
          <code data-mcp-token-plain>${escapeHtml(plain)}</code>
          <button type="button" class="btn small ghost" data-mcp-token-copy>${icon(
            'copy',
            14
          )}复制</button>
        </div>
        <p class="mcp-token-meta">名称 ${escapeHtml(tokenItem?.name || '—')} · Profile ${escapeHtml(
          profileLabel(tokenItem?.profile || 'readonly', currentProfiles())
        )} · Scope 只读 read</p>
        <p class="mcp-token-meta">${
          tokenItem ? escapeHtml(tokenExpiryText(tokenItem)) : '到期 —'
        }${previousPrefix ? ` · 旧前缀 ${escapeHtml(prefixText(previousPrefix))}` : ''}</p>
      </div>`,
      footerHtml:
        '<button type="button" class="btn primary" data-mcp-token-once-close>我已保存，关闭</button>',
      beforeClose: async () => {
        if (copied) return true;
        return confirmDialog({
          title: '关闭 Token 弹窗？',
          message: '尚未复制 Token，关闭后无法再次查看。确认关闭？',
          confirmText: '确认关闭',
          danger: true,
        });
      },
      onClose: () => {
        plain = '';
        const codeEl = modalOnce?.bodyEl?.querySelector('[data-mcp-token-plain]');
        if (codeEl) codeEl.textContent = '';
      },
    });
    const onceBody = modalOnce.bodyEl;
    if (!onceBody) return;
    const copyBtn = onceBody.querySelector('[data-mcp-token-copy]');
    copyBtn?.addEventListener('click', async () => {
      if (!plain) return;
      const text = plain;
      const ok = await copyText(text, { fallback: false });
      if (ok) {
        copied = true;
        if (copyBtn.isConnected) copyBtn.textContent = '已复制';
        toast('已复制 Token', 'success');
      } else {
        toast('复制失败：请使用 HTTPS，或手动选择文本复制', 'error');
      }
    });
    modalOnce.footerEl
      ?.querySelector('[data-mcp-token-once-close]')
      ?.addEventListener('click', () => modalOnce.close());
  }

  function openTokenToolsPreview({ title, profile, loader }) {
    let seq = 0;
    const previewModal = mountModal({
      title,
      width: 720,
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
    const listEl = previewBody.querySelector('[data-mcp-token-preview-list]');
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
      if (listEl) {
        listEl.setAttribute('aria-busy', 'true');
        listEl.innerHTML = `<div class="mcp-loading" role="status">
          <span class="mcp-spinner" aria-hidden="true"></span>
          <span>正在读取可见工具…</span>
        </div>`;
      }
      if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = '';
      }
      try {
        const response = await loader();
        if (current !== seq || !previewModal.overlay.isConnected) return;
        const tools = asList(response?.tools);
        const count = num(response?.count ?? response?.toolCount ?? tools.length);
        const activeProfile = response?.profile || profile;
        if (meta) {
          meta.textContent = `Profile ${profileLabel(
            activeProfile,
            currentProfiles()
          )} · Scope 只读 read · ${count} 个工具`;
        }
        if (listEl) {
          listEl.setAttribute('aria-busy', 'false');
          if (!tools.length) {
            listEl.innerHTML = `<div class="empty mcp-empty">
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
            listEl.innerHTML = order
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
        if (listEl) {
          listEl.setAttribute('aria-busy', 'false');
          listEl.innerHTML = '';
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

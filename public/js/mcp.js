import { api } from './api.js';
import {
  confirmDialog,
  escapeHtml,
  formatDateTime,
  icon,
  mountModal,
  timeAgo,
  toast,
} from './ui.js';
import {
  buildEndpointUrl,
  builtinCardHtml,
  copyEndpointFromButton,
  normalizeBuiltin,
  openBuiltinHelp,
  openMcpExportDialog,
  openMcpTokensDialog,
  openMcpToolsDialog,
  toggleBuiltinEnabled,
} from './mcp-builtin.js';
import { errorBannerHtml } from './error-state.js';
import { cardSkeletonRow } from './card-shell.js';

/*
 * 1.32.0 MCP 服务页（资源层）与共享编辑器。
 *
 * - 列表/内置卡/外部行只读取 API 字段，复制地址时用当前入口重新拼；
 * - 工具/Token/导出均按端点参数化，共享弹窗在 mcp-builtin.js；
 * - 编辑器同时服务资源层与 MCP 聚合成员（scope='aggregation'），成员表单不出现直连字段。
 */

export const MCP_TRANSPORTS = ['stdio', 'http', 'sse', 'ws'];

const TRANSPORT_SET = new Set(MCP_TRANSPORTS);
const MAX_NAME = 64;
const MAX_SLUG = 40;
const MAX_COMMAND = 512;
const MAX_ARGS = 50;
const MAX_ARG = 2048;
const MAX_ARGS_TOTAL = 8 * 1024;
const MAX_CWD = 1024;
const MAX_URL = 2048;
const MAX_ENV = 30;
const MAX_HEADERS = 20;
const MAX_VALUE = 4096;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const REMOTE_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const RESERVED_SLUG = 'subdeck';

const STATUS_UI = {
  on: { label: '正常', className: 'on' },
  warn: { label: '警告', className: 'warn' },
  bad: { label: '异常', className: 'bad' },
  unknown: { label: '未检查', className: 'pending' },
};

const CHECK_FAILURE_TEXT = {
  timeout: '连接超时',
  network: '网络不可达',
  redirect_limit: '重定向次数过多',
  redirect_blocked: '重定向目标被阻止',
  target_blocked: '目标地址被阻止（可能属于内网）',
  tool_limit_exceeded: '工具数量超过上限，已截断',
  upstream_unavailable: '上游不可用',
  unauthorized: '上游要求登录',
};

const TRANSPORT_HINTS = {
  stdio:
    'stdio 仅管理员可配置；命令不经过 shell；环境变量只传白名单基础变量和下方显式配置；cwd 必须在数据目录内。',
  http: 'Streamable HTTP 上游；网关会先 initialize 并维护上游会话。',
  sse: 'HTTP+SSE 上游；网关先建立事件流并等待 endpoint 事件。',
  ws: '非标准 MCP 传输；上游不兼容时会明确报错，不会降级为 http/sse。',
};

let sectionSeq = 0;
let editorSeq = 0;

export function mcpStatusInfo(status) {
  return STATUS_UI[status] || STATUS_UI.unknown;
}

export function mcpCheckFailureText(code) {
  return CHECK_FAILURE_TEXT[String(code || '')] || '';
}

export function mcpExportFilename(format, plaintext = false) {
  const name = format === 'ccswitch' ? 'ccswitch' : 'claude';
  return `subdeck-mcp-${name}${plaintext ? '-plaintext' : ''}.json`;
}

/** MCP slug 规则：小写、数字、连字符；首尾字母/数字；最长 40。 */
export function mcpSlugify(value) {
  return String(value ?? '')
    .toLowerCase()
    .trim()
    .replace(/[\s_.]+/g, '-')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/^-+|-+$/g, '');
}

/* ------------------------------------------------------------------ */
/* 通用小工具                                                          */
/* ------------------------------------------------------------------ */

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function transportName(value) {
  return TRANSPORT_SET.has(value) ? value : 'stdio';
}

function isRemoteTransport(value) {
  return transportName(value) !== 'stdio';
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

function truncateText(value, max = 200) {
  const text = String(value || '');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function normalizeItem(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const health = item.health && typeof item.health === 'object' ? item.health : {};
  const envKeys = Array.isArray(item.envKeys)
    ? item.envKeys.filter((key) => typeof key === 'string')
    : [];
  const headerKeys = Array.isArray(item.headerKeys)
    ? item.headerKeys.filter((key) => typeof key === 'string')
    : [];
  const transport = transportName(item.transport);
  const lastCheckStatus =
    typeof item.lastCheckStatus === 'string'
      ? item.lastCheckStatus
      : typeof health.status === 'string'
        ? health.status
        : '';
  return {
    id: num(item.id),
    name: typeof item.name === 'string' ? item.name : '',
    slug: typeof item.slug === 'string' ? item.slug : '',
    builtin: Boolean(item.builtin),
    transport,
    host: typeof item.host === 'string' ? item.host : '',
    enabled: Boolean(item.enabled),
    directEnabled: Boolean(item.directEnabled),
    directPath:
      typeof item.directPath === 'string' && item.directPath
        ? item.directPath
        : typeof item.path === 'string' && item.path
          ? item.path
          : `/mcp/s/${item.slug || ''}`,
    allowPrivate: Boolean(item.allowPrivate),
    envKeys,
    headerKeys,
    envCount: Number.isFinite(Number(item.envCount)) ? Number(item.envCount) : envKeys.length,
    headerCount: Number.isFinite(Number(item.headerCount))
      ? Number(item.headerCount)
      : headerKeys.length,
    lastCheckStatus,
    lastCheckAt:
      typeof item.lastCheckAt === 'string'
        ? item.lastCheckAt
        : typeof health.lastCheckAt === 'string'
          ? health.lastCheckAt
          : '',
    lastError:
      typeof item.lastError === 'string'
        ? item.lastError
        : typeof health.lastError === 'string'
          ? health.lastError
          : '',
    toolCount: num(item.toolCount ?? health.toolCount),
    tokenCount: num(item.tokenCount),
    activeTokenCount: num(item.activeTokenCount),
    expiredTokenCount: num(item.expiredTokenCount),
    revokedTokenCount: num(item.revokedTokenCount),
  };
}

function isBuiltinItem(item) {
  return Boolean(
    item && typeof item === 'object' && (item.builtin === true || Number(item.id) === 0)
  );
}

function endpointState(item) {
  if (!item.enabled) return { label: '已停用', className: 'bad' };
  if (!item.directEnabled) return { label: '直连未开启', className: 'warn' };
  return { label: '地址可用', className: 'on' };
}

function closestField(el) {
  if (!el || typeof el.closest !== 'function') {
    return el && el.parentElement ? el.parentElement : null;
  }
  return el.closest('.field, .mcp-pair-row, .mcp-arg-row, .mcp-pairs') || el.parentElement || null;
}

function focusElement(el) {
  if (!el || typeof el.focus !== 'function') return;
  try {
    el.focus({ preventScroll: false });
  } catch {
    /* 忽略不可聚焦元素 */
  }
}

/* ------------------------------------------------------------------ */
/* MCP 服务列表                                                        */
/* ------------------------------------------------------------------ */

export function mountMcpSection(page, { onSessionExpired } = {}) {
  const host =
    page && typeof page.querySelector === 'function'
      ? page.matches?.('[data-services-stage]')
        ? page
        : page.querySelector('[data-services-stage]') || page
      : null;
  if (!host) return { refresh: async () => {}, destroy: () => {} };

  const section = document.createElement('section');
  section.className = 'mcp-section';
  section.dataset.mcpSection = '';
  const titleId = `mcp-section-title-${++sectionSeq}`;
  section.setAttribute('aria-labelledby', titleId);
  section.innerHTML = `<div class="mcp-toolbar">
    <div class="mcp-toolbar-title">
      <h2 id="${titleId}">MCP 服务</h2>
      <p>每个 MCP 可独立生成直连地址；聚合在「MCP 聚合」中管理。</p>
    </div>
    <div class="mcp-toolbar-actions">
      <button type="button" class="btn primary" data-mcp-create>${icon(
        'plus',
        15
      )}新建 MCP</button>
    </div>
  </div>
  <div class="mcp-list" data-mcp-list aria-live="polite"></div>`;

  const previous = host.querySelector('[data-mcp-section]');
  if (previous) previous.replaceWith(section);
  else host.appendChild(section);

  const listEl = section.querySelector('[data-mcp-list]');
  if (!listEl) return { refresh: async () => {}, destroy: () => {} };

  const state = {
    items: [],
    builtin: null,
    loading: true,
    error: '',
    checking: new Set(),
    feedback: null,
  };

  function handleAuthError(err) {
    if (err && err.status === 401) {
      onSessionExpired?.();
      return true;
    }
    return false;
  }

  function feedbackHtml() {
    if (!state.feedback) return '';
    const affected = num(state.feedback.affectedTokens);
    const sent = Boolean(state.feedback.listChangedSent);
    const detail = sent
      ? '已发送 tools/list_changed；已连接客户端也会收到更新。'
      : '当前没有已连接的客户端通知流；客户端重新连接后可获取新工具。';
    return `<div class="mcp-tools-feedback" data-mcp-tools-feedback role="status">
      <div class="mcp-tools-feedback-text">
        <strong>工具配置已保存，已通知已连接客户端</strong>
        ${
          affected > 0
            ? `<span>影响 ${escapeHtml(String(affected))} 个 Token。</span>`
            : ''
        }
        <span>${escapeHtml(detail)}</span>
      </div>
      <button type="button" class="btn small ghost" data-mcp-feedback-close>关闭</button>
    </div>`;
  }

  function builtinHtml() {
    if (state.loading) return builtinCardHtml(null, { loading: true });
    if (state.builtin) return builtinCardHtml(state.builtin);
    return builtinCardHtml(null, {
      missing: true,
      error: state.error ? truncateText(state.error) : '',
    });
  }

  function rowHtml(item) {
    const endpoint = endpointState(item);
    const health = mcpStatusInfo(item.lastCheckStatus);
    const checking = state.checking.has(item.id);
    const url = buildEndpointUrl(item.directPath);
    const lastCheck = item.lastCheckAt
      ? `<span class="mcp-check-time" title="${escapeHtml(
          formatDateTime(item.lastCheckAt) || ''
        )}">最近检查 ${escapeHtml(timeAgo(item.lastCheckAt) || formatDateTime(item.lastCheckAt))}</span>`
      : '<span class="mcp-check-time">最近检查 —</span>';
    const lastError = String(item.lastError || '').trim();
    const errorText = lastError ? truncateText(lastError, 200) : '';
    const unavailableHint =
      !item.enabled || !item.directEnabled
        ? '<p class="mcp-endpoint-hint">地址当前不可用；Token 保留，重新开启后恢复。</p>'
        : '';
    return `<article class="mcp-row${item.enabled ? '' : ' is-disabled'}" data-mcp-row="${item.id}">
      <div class="mcp-row-main">
        <div class="mcp-title-row">
          <strong class="mcp-name">${escapeHtml(item.name)}</strong>
          <code class="mcp-slug">${escapeHtml(item.slug || '—')}</code>
          <span class="mini-badge mcp-transport-badge mcp-transport-${escapeHtml(
            item.transport
          )}" data-mcp-transport="${escapeHtml(item.transport)}">${escapeHtml(item.transport)}</span>
          <span class="status-pill mcp-endpoint-state ${endpoint.className}" data-mcp-endpoint-state="${escapeHtml(
            item.enabled ? (item.directEnabled ? 'ready' : 'direct_off') : 'disabled'
          )}">${endpoint.label}</span>
          <span class="status-pill mcp-health ${health.className}" data-mcp-health="${escapeHtml(
            item.lastCheckStatus || 'unknown'
          )}">${health.label}</span>
        </div>
        <div class="mcp-url-line">
          <span class="mcp-url-label">直连地址</span>
          <code class="mcp-url" data-mcp-url>${escapeHtml(url)}</code>
          <button type="button" class="btn small ghost" data-mcp-copy-url data-copy-path="${escapeHtml(
            item.directPath
          )}" aria-label="复制 ${escapeHtml(item.name)} 的直连地址">${icon(
            'copy',
            14
          )}复制地址</button>
          <label class="switch-row mcp-direct">
            <input type="checkbox" data-mcp-direct-toggle="${item.id}"${
              item.directEnabled ? ' checked' : ''
            } aria-label="开启 ${escapeHtml(item.name)} 直连">
            <span>直连</span>
          </label>
        </div>
        ${unavailableHint}
        <div class="mcp-meta">
          ${lastCheck}
          <span class="mcp-tool-count">工具 ${item.toolCount}
            <button type="button" class="link-btn" data-mcp-tools-open="${item.id}" aria-label="配置 ${escapeHtml(
              item.name
            )} 的工具">配置</button>
          </span>
          <span class="mcp-token-count">Token ${item.tokenCount}
            <button type="button" class="link-btn" data-mcp-tokens-open="${item.id}" aria-label="管理 ${escapeHtml(
              item.name
            )} 的 Token">管理</button>
          </span>
          ${
            errorText
              ? `<button type="button" class="link-btn mcp-error-toggle" data-mcp-error-toggle="${item.id}" aria-expanded="false">查看原因</button>`
              : ''
          }
        </div>
        ${
          errorText
            ? `<p class="mcp-error-text" data-mcp-error-detail="${item.id}" hidden>${escapeHtml(
                errorText
              )}</p>`
            : ''
        }
      </div>
      <div class="mcp-row-side">
        <label class="switch-row mcp-toggle-row">
          <input type="checkbox" data-mcp-toggle="${item.id}"${
            item.enabled ? ' checked' : ''
          } aria-label="启用 ${escapeHtml(item.name)}">
          <span>${item.enabled ? '已启用' : '已停用'}</span>
        </label>
        <div class="mcp-row-actions">
          <button type="button" class="btn small ghost mcp-check-btn" data-mcp-check="${
            item.id
          }"${checking ? ' disabled aria-busy="true"' : ''} aria-label="检查 ${escapeHtml(
            item.name
          )}">${checking ? '检查中…' : '检查'}</button>
          <button type="button" class="btn small ghost" data-mcp-edit="${
            item.id
          }" aria-label="编辑 ${escapeHtml(item.name)}">编辑</button>
          <button type="button" class="btn small ghost" data-mcp-export-row="${
            item.id
          }" aria-label="导出 ${escapeHtml(item.name)} 的配置">导出配置</button>
          <button type="button" class="btn small ghost mcp-danger" data-mcp-delete="${
            item.id
          }" aria-label="删除 ${escapeHtml(item.name)}">删除</button>
        </div>
      </div>
    </article>`;
  }

  function renderList() {
    if (!listEl.isConnected) return;
    let externalHtml = '';
    if (state.loading) {
      externalHtml = `<div class="mcp-loading" role="status" aria-busy="true">
        <span class="mcp-spinner" aria-hidden="true"></span>
        <span>正在读取 MCP 服务…</span>
      </div>`;
    } else if (state.error) {
      externalHtml = `<div class="empty mcp-empty mcp-error" role="alert">
        <div class="empty-icon">${icon('alert', 26)}</div>
        <h2>MCP 服务加载失败</h2>
        <p>${escapeHtml(state.error)}</p>
        <div class="empty-actions">
          <button type="button" class="btn ghost" data-mcp-retry>重试</button>
        </div>
      </div>`;
    } else if (!state.items.length) {
      externalHtml = `<div class="empty mcp-empty mcp-external-empty">
        <div class="empty-icon">${icon('code', 26)}</div>
        <h2>还没有外部 MCP</h2>
        <p>新建后即可生成 <code>/mcp/s/&lt;slug&gt;</code> 直连地址；内置 subdeck 已在上方提供。</p>
        <div class="empty-actions">
          <button type="button" class="btn primary" data-mcp-create>${icon(
            'plus',
            15
          )}新建 MCP</button>
        </div>
      </div>`;
    } else {
      externalHtml = `<div class="mcp-rows">${state.items.map((item) => rowHtml(item)).join('')}</div>`;
    }
    listEl.innerHTML = `${builtinHtml()}${feedbackHtml()}${externalHtml}`;
  }

  async function load() {
    state.loading = true;
    state.error = '';
    renderList();
    try {
      const data = await api.mcpServers();
      if (!listEl.isConnected) return;
      const rawItems = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
      const rawBuiltin =
        data?.builtin && typeof data.builtin === 'object'
          ? data.builtin
          : rawItems.find((item) => isBuiltinItem(item)) || null;
      state.builtin = rawBuiltin ? normalizeBuiltin(rawBuiltin) : null;
      state.items = rawItems
        .filter((item) => !isBuiltinItem(item))
        .map(normalizeItem)
        .filter((item) => item.id > 0);
      state.loading = false;
      renderList();
    } catch (err) {
      if (!listEl.isConnected) return;
      state.items = [];
      state.builtin = null;
      state.loading = false;
      if (err && err.status === 401) {
        state.error = '';
        renderList();
        onSessionExpired?.();
        return;
      }
      state.error = safeErrorMessage(err, '加载失败，请稍后重试');
      renderList();
    }
  }

  function findItem(id) {
    return state.items.find((item) => item.id === Number(id)) || null;
  }

  function updateFeedback(result) {
    state.feedback = {
      affectedTokens: num(result?.affectedTokens),
      listChangedSent: Boolean(result?.listChangedSent),
    };
    renderList();
  }

  function openToolsFor(item) {
    openMcpToolsDialog({
      endpointType: 'resource',
      endpointId: item.id,
      name: item.name,
      slug: item.slug,
      builtin: false,
      onSessionExpired,
      onSaved: (result) => {
        updateFeedback(result);
        void load();
      },
    });
  }

  function openTokensFor(item) {
    openMcpTokensDialog({
      endpointType: 'resource',
      endpointId: item.id,
      name: item.name,
      slug: item.slug,
      builtin: false,
      onSessionExpired,
      onChanged: () => void load(),
      onOpenTools: () => openToolsFor(item),
    });
  }

  function exportFor(item) {
    openMcpExportDialog({
      target: 'resource',
      id: item.id,
      name: item.name,
      slug: item.slug,
      enabled: item.enabled,
      directEnabled: item.directEnabled,
      onSessionExpired,
    });
  }

  function openBuiltinTools() {
    if (!state.builtin) return;
    openMcpToolsDialog({
      endpointType: 'resource',
      endpointId: 0,
      name: 'subdeck',
      slug: 'subdeck',
      builtin: true,
      onSessionExpired,
      onSaved: (result) => {
        updateFeedback(result);
        void load();
      },
    });
  }

  function openBuiltinTokens() {
    if (!state.builtin) return;
    openMcpTokensDialog({
      endpointType: 'resource',
      endpointId: 0,
      name: 'subdeck',
      slug: 'subdeck',
      builtin: state.builtin,
      onSessionExpired,
      onChanged: () => void load(),
      onOpenTools: openBuiltinTools,
    });
  }

  function openBuiltinExport() {
    if (!state.builtin) return;
    openMcpExportDialog({
      target: 'resource',
      id: 0,
      name: 'subdeck',
      slug: 'subdeck',
      enabled: state.builtin.enabled,
      directEnabled: true,
      onSessionExpired,
    });
  }

  function openResourceEditor(item) {
    openMcpEditorDialog({
      scope: 'resource',
      server: item,
      onSessionExpired,
      onSaved: () => void load(),
    });
  }

  async function handleBuiltinToggle(input) {
    if (!state.builtin) return;
    const enabled = Boolean(input.checked);
    const saved = await toggleBuiltinEnabled({
      builtin: state.builtin,
      input,
      onSessionExpired,
    });
    if (saved) {
      state.builtin = normalizeBuiltin(saved);
      renderList();
    }
    return enabled;
  }

  async function toggleEndpoint(item, input, { direct = false } = {}) {
    if (!input || !item) return;
    const field = direct ? 'directEnabled' : 'enabled';
    const next = Boolean(input.checked);
    const previous = Boolean(item[field]);
    if (next === previous) return;
    input.disabled = true;
    input.setAttribute('aria-busy', 'true');
    try {
      const data = await api.updateMcpServer(item.id, { [field]: next });
      if (!listEl.isConnected) return;
      const saved = data?.server ? normalizeItem(data.server) : { ...item, [field]: next };
      state.items = state.items.map((entry) => (entry.id === saved.id ? saved : entry));
      renderList();
      toast(
        direct
          ? next
            ? `已开启「${saved.name}」直连`
            : `已关闭「${saved.name}」直连`
          : next
            ? `已启用「${saved.name}」`
            : `已停用「${saved.name}」`,
        'success'
      );
    } catch (err) {
      if (input.isConnected) {
        input.checked = previous;
        input.disabled = false;
        input.removeAttribute('aria-busy');
      }
      if (handleAuthError(err)) return;
      toast(safeErrorMessage(err, '状态更新失败，请稍后重试'), 'error');
    }
  }

  function announceCheckResult(server, result) {
    const name = server && server.name ? server.name : '该 MCP';
    const httpStatus = Number(result?.httpStatus) || 0;
    const status = String(result?.status || server?.lastCheckStatus || '');
    if (status === 'on') {
      toast(`「${name}」正常${httpStatus ? `（HTTP ${httpStatus}）` : ''}`, 'success');
      return;
    }
    if (status === 'warn') {
      toast(`「${name}」检查通过但有警告${httpStatus ? `（HTTP ${httpStatus}）` : ''}`, 'warn');
      return;
    }
    const reason =
      mcpCheckFailureText(result?.errorCode) ||
      (typeof result?.error === 'string' ? result.error : '');
    toast(`「${name}」检查失败${reason ? `：${reason}` : ''}`, 'error');
  }

  async function checkServer(id, trigger) {
    const item = findItem(id);
    if (!item || state.checking.has(item.id)) return;
    const hadFocus = document.activeElement === trigger;
    state.checking.add(item.id);
    renderList();
    try {
      const data = await api.checkMcpServer(item.id);
      const result = data && data.result ? data.result : {};
      const saved = data?.server
        ? normalizeItem(data.server)
        : {
            ...item,
            lastCheckStatus: result.status || item.lastCheckStatus,
            lastCheckAt: result.checkedAt || item.lastCheckAt,
            lastError: result.error || item.lastError,
          };
      state.items = state.items.map((entry) => (entry.id === item.id ? saved : entry));
      state.checking.delete(item.id);
      renderList();
      if (hadFocus) {
        const next = section.querySelector(`[data-mcp-check="${item.id}"]`);
        if (next && !next.disabled) focusElement(next);
      }
      announceCheckResult(saved, result);
    } catch (err) {
      state.checking.delete(item.id);
      renderList();
      if (hadFocus) {
        const next = section.querySelector(`[data-mcp-check="${item.id}"]`);
        if (next) focusElement(next);
      }
      if (handleAuthError(err)) return;
      toast(safeErrorMessage(err, '检查失败，请稍后重试'), 'error');
    }
  }

  async function removeServer(item) {
    const confirmed = await confirmDialog({
      title: `删除 MCP「${item.name}」？`,
      message: `直连地址 /mcp/s/${item.slug} 将立即返回 404；该资源的 ${item.tokenCount} 个 Token 全部失效，工具开关与缓存会被清除。不会影响任何 MCP 聚合。`,
      confirmText: '删除 MCP',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteMcpServer(item.id);
      state.items = state.items.filter((entry) => entry.id !== item.id);
      state.checking.delete(item.id);
      renderList();
      toast(`已删除「${item.name}」`, 'success');
    } catch (err) {
      if (handleAuthError(err)) return;
      toast(safeErrorMessage(err, '删除失败，请稍后重试'), 'error');
    }
  }

  function onClick(event) {
    const button = event.target?.closest?.('button, [data-help-scope]');
    if (!button || !section.contains(button) || button.disabled) return;

    if (button.matches('[data-help-scope]')) {
      const scope = String(button.dataset.helpScope || '');
      if (scope.startsWith('mcp-builtin')) openBuiltinHelp(button);
      return;
    }
    if (button.matches('[data-mcp-feedback-close]')) {
      state.feedback = null;
      renderList();
      return;
    }
    if (button.matches('[data-mcp-builtin-retry]')) {
      void load();
      return;
    }
    if (button.matches('[data-mcp-builtin-tools]')) {
      openBuiltinTools();
      return;
    }
    if (button.matches('[data-mcp-builtin-tokens]')) {
      openBuiltinTokens();
      return;
    }
    if (button.matches('[data-mcp-builtin-export]')) {
      openBuiltinExport();
      return;
    }
    if (button.matches('[data-mcp-copy-url]')) {
      void copyEndpointFromButton(button);
      return;
    }
    if (button.matches('[data-mcp-create]')) {
      openResourceEditor(null);
      return;
    }
    if (button.matches('[data-mcp-retry]')) {
      void load();
      return;
    }
    const toolsId = Number(button.dataset.mcpToolsOpen || 0);
    if (toolsId) {
      const item = findItem(toolsId);
      if (item) openToolsFor(item);
      return;
    }
    const tokensId = Number(button.dataset.mcpTokensOpen || 0);
    if (tokensId) {
      const item = findItem(tokensId);
      if (item) openTokensFor(item);
      return;
    }
    const errorId = Number(button.dataset.mcpErrorToggle || 0);
    if (errorId) {
      const detail = section.querySelector(`[data-mcp-error-detail="${errorId}"]`);
      if (!detail) return;
      const expanded = button.getAttribute('aria-expanded') === 'true';
      button.setAttribute('aria-expanded', expanded ? 'false' : 'true');
      button.textContent = expanded ? '查看原因' : '收起原因';
      detail.hidden = expanded;
      return;
    }
    const checkId = Number(button.dataset.mcpCheck || 0);
    if (checkId) {
      void checkServer(checkId, button);
      return;
    }
    const editId = Number(button.dataset.mcpEdit || 0);
    if (editId) {
      const item = findItem(editId);
      if (item) openResourceEditor(item);
      return;
    }
    const exportId = Number(button.dataset.mcpExportRow || 0);
    if (exportId) {
      const item = findItem(exportId);
      if (item) exportFor(item);
      return;
    }
    const deleteId = Number(button.dataset.mcpDelete || 0);
    if (deleteId) {
      const item = findItem(deleteId);
      if (item) void removeServer(item);
    }
  }

  function onChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.matches('[data-mcp-builtin-toggle]')) {
      void handleBuiltinToggle(target);
      return;
    }
    const directId = Number(target.dataset.mcpDirectToggle || 0);
    if (directId) {
      const item = findItem(directId);
      if (item) void toggleEndpoint(item, target, { direct: true });
      return;
    }
    const id = Number(target.dataset.mcpToggle || 0);
    if (id) {
      const item = findItem(id);
      if (item) void toggleEndpoint(item, target, { direct: false });
    }
  }

  section.addEventListener('click', onClick);
  section.addEventListener('change', onChange);
  renderList();
  void load();

  return {
    refresh: () => load(),
    destroy: () => {
      section.removeEventListener('click', onClick);
      section.removeEventListener('change', onChange);
      section.remove();
    },
  };
}

/* ------------------------------------------------------------------ */
/* 资源配置页 · MCP 卡片网格                                            */
/* ------------------------------------------------------------------ */

/*
 * 资源层 MCP 在「资源配置」中以卡片展示：内置 subdeck 固定首张并跨整行，
 * 外部 MCP 与资源卡同网格。数据独立于 state.resources，计数由回调交给页面。
 */
export function mountMcpResourceGrid(
  host,
  { search = '', onSessionExpired, onCountChange } = {}
) {
  if (!host) {
    return {
      refresh: async () => {},
      setSearch: () => {},
      openCreate: () => {},
      destroy: () => {},
    };
  }

  const state = {
    items: [],
    builtin: null,
    loading: true,
    error: '',
    checking: new Set(),
    keyword: String(search || '').trim().toLowerCase(),
  };
  let destroyed = false;

  function notifyCount() {
    if (destroyed) return;
    onCountChange?.({
      total: state.loading || state.error ? 0 : 1 + state.items.length,
      external: state.items.length,
      loaded: !state.loading && !state.error,
      error: state.error,
    });
  }

  function filteredItems() {
    if (!state.keyword) return state.items;
    return state.items.filter((item) =>
      `${item.name} ${item.slug}`.toLowerCase().includes(state.keyword)
    );
  }

  function cardHtml(item) {
    const endpoint = endpointState(item);
    const health = mcpStatusInfo(item.lastCheckStatus);
    const checking = state.checking.has(item.id);
    const url = buildEndpointUrl(item.directPath);
    const unavailableHint =
      !item.enabled || !item.directEnabled
        ? '<p class="mcp-endpoint-hint">地址当前不可用；Token 保留，重新开启后恢复。</p>'
        : '';
    const lastCheck = item.lastCheckAt
      ? `<span class="mcp-check-time" title="${escapeHtml(
          formatDateTime(item.lastCheckAt) || ''
        )}">最近检查 ${escapeHtml(
          timeAgo(item.lastCheckAt) || formatDateTime(item.lastCheckAt)
        )}</span>`
      : '<span class="mcp-check-time">最近检查 —</span>';
    const lastError = String(item.lastError || '').trim();
    const errorText = lastError ? truncateText(lastError, 200) : '';
    const errorId = `mcp-error-${item.id}`;
    const pathText = item.directPath || `/mcp/s/${item.slug || ''}`;
    return `<article class="resource-card mcp-resource-card${
      item.enabled ? '' : ' is-disabled'
    }" data-mcp-card="${item.id}" tabindex="0" role="link" aria-label="打开 MCP ${escapeHtml(
      item.name
    )}">
      <div class="card-top">
        <span class="kind-chip kind-mcp">MCP</span>
        <div class="card-top-actions mcp-card-head-actions">
          <span class="mini-badge mcp-transport-badge mcp-transport-${escapeHtml(
            item.transport
          )}" data-mcp-transport="${escapeHtml(item.transport)}">${escapeHtml(
            item.transport.toUpperCase()
          )}</span>
          <button type="button" class="icon-btn card-copy" data-mcp-copy-url data-copy-path="${escapeHtml(
            item.directPath
          )}" title="复制直连地址" aria-label="复制 ${escapeHtml(item.name)} 的直连地址">${icon('copy', 16)}</button>
        </div>
      </div>
      <h3 class="card-title">${escapeHtml(item.name)}</h3>
      <div class="card-path mcp-card-path" title="${escapeHtml(pathText)}"><code>${escapeHtml(
        pathText
      )}</code></div>
      <p class="card-desc mcp-card-endpoint" data-mcp-endpoint-url>${escapeHtml(
        url || '尚未生成直连地址'
      )}</p>
      <div class="card-meta mcp-card-meta">
        <span class="status-pill mcp-endpoint-state ${endpoint.className}" data-mcp-endpoint-state="${escapeHtml(
          item.enabled ? (item.directEnabled ? 'ready' : 'direct_off') : 'disabled'
        )}">${endpoint.label}</span>
        <span class="status-pill mcp-health ${health.className}" data-mcp-health="${escapeHtml(
          item.lastCheckStatus || 'unknown'
        )}">${health.label}</span>
        ${lastCheck}
        ${
          errorText
            ? `<button type="button" class="link-btn mcp-error-toggle" data-mcp-error-toggle="${item.id}" aria-controls="${errorId}" aria-expanded="false">查看原因</button>`
            : ''
        }
      </div>
      <div class="card-extension mcp-card-extension">
        <div class="mcp-card-stats">
          <span class="mcp-tool-count">工具 ${item.toolCount}
            <button type="button" class="link-btn" data-mcp-tools-open="${
              item.id
            }" aria-label="配置 ${escapeHtml(item.name)} 的工具">配置</button>
          </span>
          <span class="meta-dot">·</span>
          <span class="mcp-token-count">Token ${item.tokenCount}
            <button type="button" class="link-btn" data-mcp-tokens-open="${
              item.id
            }" aria-label="管理 ${escapeHtml(item.name)} 的 Token">管理</button>
          </span>
        </div>
        ${unavailableHint}
        ${
          errorText
            ? `<p class="mcp-error-text" id="${errorId}" data-mcp-error-detail="${item.id}" hidden>${escapeHtml(
                errorText
              )}</p>`
            : ''
        }
      </div>
      <div class="card-foot mcp-card-foot">
        <div class="card-foot-left mcp-card-switches">
          <label class="switch-row mcp-toggle-row">
            <input type="checkbox" data-mcp-toggle="${item.id}"${
              item.enabled ? ' checked' : ''
            } aria-label="启用 ${escapeHtml(item.name)}">
            <span>${item.enabled ? '已启用' : '已停用'}</span>
          </label>
          <label class="switch-row mcp-toggle-row">
            <input type="checkbox" data-mcp-direct-toggle="${item.id}"${
              item.directEnabled ? ' checked' : ''
            } aria-label="开启 ${escapeHtml(item.name)} 直连">
            <span>直连</span>
          </label>
        </div>
        <div class="card-foot-right">
          <span class="card-ops mcp-card-actions">
            <button type="button" class="btn small ghost mcp-check-btn" data-mcp-check="${
              item.id
            }"${checking ? ' disabled aria-busy="true"' : ''} aria-label="检查 ${escapeHtml(
              item.name
            )}">${checking ? '检查中…' : '检查'}</button>
            <button type="button" class="btn small ghost" data-mcp-export-row="${
              item.id
            }" aria-label="导出 ${escapeHtml(item.name)} 的配置">导出配置</button>
            <button type="button" class="btn small ghost mcp-danger" data-mcp-delete="${
              item.id
            }" aria-label="删除 ${escapeHtml(item.name)}">删除</button>
          </span>
          <button type="button" class="card-edit" data-mcp-edit="${
            item.id
          }" aria-label="编辑 ${escapeHtml(item.name)}">编辑 ${icon('arrowRight', 13)}</button>
        </div>
      </div>
    </article>`;
  }

  function builtinHtml() {
    if (state.loading) return builtinCardHtml(null, { loading: true });
    if (state.builtin) return builtinCardHtml(state.builtin);
    return builtinCardHtml(null, {
      missing: true,
      error: state.error ? truncateText(state.error) : '',
    });
  }

  function render() {
    if (destroyed || !host.isConnected) return;
    const items = filteredItems();
    let externalHtml = '';
    if (state.loading) {
      externalHtml = cardSkeletonRow(4, 'mcp-card-skeleton');
    } else if (state.error) {
      externalHtml = errorBannerHtml({
        part: 'mcpResource',
        title: 'MCP 服务加载失败',
        message: state.error,
        detail: '只影响 MCP 页签，其他资源配置不受影响。',
        testId: 'mcp-resource-error',
      });
    } else if (state.keyword && !items.length && state.items.length) {
      externalHtml = `<div class="grid-note mcp-search-empty" role="status">
        <span class="grid-note-icon">${icon('search', 17)}</span>
        <span class="grid-note-text"><strong>没有匹配的 MCP</strong><small>换个关键词试试；内置 subdeck 不受搜索影响。</small></span>
      </div>`;
    } else if (!state.items.length) {
      externalHtml = `<div class="empty mcp-empty mcp-external-empty">
        <div class="empty-icon">${icon('code', 26)}</div>
        <h2>还没有外部 MCP</h2>
        <p>新建后即可生成 <code>/mcp/s/&lt;slug&gt;</code> 直连地址；内置 subdeck 已在上方提供。</p>
        <div class="empty-actions">
          <button type="button" class="btn primary" data-mcp-create>${icon(
            'plus',
            15
          )}新建 MCP</button>
        </div>
      </div>`;
    } else {
      externalHtml = items.map((item) => cardHtml(item)).join('');
    }
    host.innerHTML = `${builtinHtml()}${externalHtml}`;
    notifyCount();
  }

  async function load() {
    state.loading = true;
    state.error = '';
    render();
    try {
      const data = await api.mcpServers();
      if (destroyed || !host.isConnected) return;
      const rawItems = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
      const rawBuiltin =
        data?.builtin && typeof data.builtin === 'object'
          ? data.builtin
          : rawItems.find((item) => isBuiltinItem(item)) || null;
      state.builtin = rawBuiltin ? normalizeBuiltin(rawBuiltin) : null;
      state.items = rawItems
        .filter((item) => !isBuiltinItem(item))
        .map(normalizeItem)
        .filter((item) => item.id > 0);
      state.loading = false;
      render();
    } catch (err) {
      if (destroyed || !host.isConnected) return;
      state.items = [];
      state.builtin = null;
      state.loading = false;
      if (err && err.status === 401) {
        state.error = '';
        render();
        onSessionExpired?.();
        return;
      }
      state.error = safeErrorMessage(err, '加载失败，请稍后重试');
      render();
    }
  }

  function findItem(id) {
    return state.items.find((item) => item.id === Number(id)) || null;
  }

  function openToolsFor(item) {
    openMcpToolsDialog({
      endpointType: 'resource',
      endpointId: item.id,
      name: item.name,
      slug: item.slug,
      builtin: false,
      onSessionExpired,
      onSaved: () => void load(),
    });
  }

  function openTokensFor(item) {
    openMcpTokensDialog({
      endpointType: 'resource',
      endpointId: item.id,
      name: item.name,
      slug: item.slug,
      builtin: false,
      onSessionExpired,
      onChanged: () => void load(),
      onOpenTools: () => openToolsFor(item),
    });
  }

  function exportFor(item) {
    openMcpExportDialog({
      target: 'resource',
      id: item.id,
      name: item.name,
      slug: item.slug,
      enabled: item.enabled,
      directEnabled: item.directEnabled,
      onSessionExpired,
    });
  }

  function openResourceEditor(item) {
    openMcpEditorDialog({
      scope: 'resource',
      server: item,
      onSessionExpired,
      onSaved: () => void load(),
    });
  }

  function openBuiltinTools() {
    if (!state.builtin) return;
    openMcpToolsDialog({
      endpointType: 'resource',
      endpointId: 0,
      name: 'subdeck',
      slug: 'subdeck',
      builtin: true,
      onSessionExpired,
      onSaved: () => void load(),
    });
  }

  function openBuiltinTokens() {
    if (!state.builtin) return;
    openMcpTokensDialog({
      endpointType: 'resource',
      endpointId: 0,
      name: 'subdeck',
      slug: 'subdeck',
      builtin: state.builtin,
      onSessionExpired,
      onChanged: () => void load(),
      onOpenTools: openBuiltinTools,
    });
  }

  function openBuiltinExport() {
    if (!state.builtin) return;
    openMcpExportDialog({
      target: 'resource',
      id: 0,
      name: 'subdeck',
      slug: 'subdeck',
      enabled: state.builtin.enabled,
      directEnabled: true,
      onSessionExpired,
    });
  }

  async function handleBuiltinToggle(input) {
    if (!state.builtin) return;
    const saved = await toggleBuiltinEnabled({
      builtin: state.builtin,
      input,
      onSessionExpired,
    });
    if (saved) {
      state.builtin = normalizeBuiltin(saved);
      render();
    }
  }

  async function toggleEndpoint(item, input, { direct = false } = {}) {
    if (!input || !item) return;
    const field = direct ? 'directEnabled' : 'enabled';
    const next = Boolean(input.checked);
    const previous = Boolean(item[field]);
    if (next === previous) return;
    input.disabled = true;
    input.setAttribute('aria-busy', 'true');
    try {
      const data = await api.updateMcpServer(item.id, { [field]: next });
      if (destroyed || !host.isConnected) return;
      const saved = data?.server ? normalizeItem(data.server) : { ...item, [field]: next };
      state.items = state.items.map((entry) => (entry.id === saved.id ? saved : entry));
      render();
      toast(
        direct
          ? next
            ? `已开启「${saved.name}」直连`
            : `已关闭「${saved.name}」直连`
          : next
            ? `已启用「${saved.name}」`
            : `已停用「${saved.name}」`,
        'success'
      );
    } catch (err) {
      if (input.isConnected) {
        input.checked = previous;
        input.disabled = false;
        input.removeAttribute('aria-busy');
      }
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '状态更新失败，请稍后重试'), 'error');
    }
  }

  function announceCheckResult(server, result) {
    const name = server && server.name ? server.name : '该 MCP';
    const httpStatus = Number(result?.httpStatus) || 0;
    const status = String(result?.status || server?.lastCheckStatus || '');
    if (status === 'on') {
      toast(`「${name}」正常${httpStatus ? `（HTTP ${httpStatus}）` : ''}`, 'success');
      return;
    }
    if (status === 'warn') {
      toast(`「${name}」检查通过但有警告${httpStatus ? `（HTTP ${httpStatus}）` : ''}`, 'warn');
      return;
    }
    const reason =
      mcpCheckFailureText(result?.errorCode) ||
      (typeof result?.error === 'string' ? result.error : '');
    toast(`「${name}」检查失败${reason ? `：${reason}` : ''}`, 'error');
  }

  async function checkServer(id, trigger) {
    const item = findItem(id);
    if (!item || state.checking.has(item.id)) return;
    const hadFocus = document.activeElement === trigger;
    state.checking.add(item.id);
    render();
    try {
      const data = await api.checkMcpServer(item.id);
      const result = data && data.result ? data.result : {};
      const saved = data?.server
        ? normalizeItem(data.server)
        : {
            ...item,
            lastCheckStatus: result.status || item.lastCheckStatus,
            lastCheckAt: result.checkedAt || item.lastCheckAt,
            lastError: result.error || item.lastError,
          };
      state.items = state.items.map((entry) => (entry.id === item.id ? saved : entry));
      state.checking.delete(item.id);
      render();
      if (hadFocus) {
        const next = host.querySelector(`[data-mcp-check="${item.id}"]`);
        if (next && !next.disabled) focusElement(next);
      }
      announceCheckResult(saved, result);
    } catch (err) {
      state.checking.delete(item.id);
      render();
      if (hadFocus) {
        const next = host.querySelector(`[data-mcp-check="${item.id}"]`);
        if (next) focusElement(next);
      }
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '检查失败，请稍后重试'), 'error');
    }
  }

  async function removeServer(item) {
    const confirmed = await confirmDialog({
      title: `删除 MCP「${item.name}」？`,
      message: `直连地址 /mcp/s/${item.slug} 将立即返回 404；该资源的 ${item.tokenCount} 个 Token 全部失效，工具开关与缓存会被清除。不会影响任何 MCP 聚合。`,
      confirmText: '删除 MCP',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteMcpServer(item.id);
      if (destroyed) return;
      state.items = state.items.filter((entry) => entry.id !== item.id);
      state.checking.delete(item.id);
      render();
      toast(`已删除「${item.name}」`, 'success');
    } catch (err) {
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '删除失败，请稍后重试'), 'error');
    }
  }

  function onClick(event) {
    const button = event.target?.closest?.('button, [data-help-scope]');
    if (button && host.contains(button) && !button.disabled) {
      if (button.matches('[data-help-scope]')) {
        const scope = String(button.dataset.helpScope || '');
        if (scope.startsWith('mcp-builtin')) openBuiltinHelp(button);
        return;
      }
      if (button.matches('[data-mcp-builtin-retry]')) {
        void load();
        return;
      }
      if (button.matches('[data-mcp-builtin-tools]')) {
        openBuiltinTools();
        return;
      }
      if (button.matches('[data-mcp-builtin-tokens]')) {
        openBuiltinTokens();
        return;
      }
      if (button.matches('[data-mcp-builtin-export]')) {
        openBuiltinExport();
        return;
      }
      if (button.matches('[data-mcp-copy-url]')) {
        void copyEndpointFromButton(button);
        return;
      }
      if (button.matches('[data-mcp-create]')) {
        openResourceEditor(null);
        return;
      }
      if (button.matches('[data-mcp-resource-retry], [data-retry-part="mcpResource"]')) {
        void load();
        return;
      }
      const toolsId = Number(button.dataset.mcpToolsOpen || 0);
      if (toolsId) {
        const item = findItem(toolsId);
        if (item) openToolsFor(item);
        return;
      }
      const tokensId = Number(button.dataset.mcpTokensOpen || 0);
      if (tokensId) {
        const item = findItem(tokensId);
        if (item) openTokensFor(item);
        return;
      }
      const errorId = Number(button.dataset.mcpErrorToggle || 0);
      if (errorId) {
        const detail = host.querySelector(`[data-mcp-error-detail="${errorId}"]`);
        if (!detail) return;
        const expanded = button.getAttribute('aria-expanded') === 'true';
        button.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        button.textContent = expanded ? '查看原因' : '收起原因';
        detail.hidden = expanded;
        return;
      }
      const checkId = Number(button.dataset.mcpCheck || 0);
      if (checkId) {
        void checkServer(checkId, button);
        return;
      }
      const editId = Number(button.dataset.mcpEdit || 0);
      if (editId) {
        const item = findItem(editId);
        if (item) openResourceEditor(item);
        return;
      }
      const exportId = Number(button.dataset.mcpExportRow || 0);
      if (exportId) {
        const item = findItem(exportId);
        if (item) exportFor(item);
        return;
      }
      const deleteId = Number(button.dataset.mcpDelete || 0);
      if (deleteId) {
        const item = findItem(deleteId);
        if (item) void removeServer(item);
        return;
      }
      return;
    }
    if (event.target?.closest?.('label, input, a')) return;
    const card = event.target?.closest?.('[data-mcp-card]');
    if (card) {
      const item = findItem(card.dataset.mcpCard);
      if (item) openResourceEditor(item);
    }
  }

  function onChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.matches('[data-mcp-builtin-toggle]')) {
      void handleBuiltinToggle(target);
      return;
    }
    const directId = Number(target.dataset.mcpDirectToggle || 0);
    if (directId) {
      const item = findItem(directId);
      if (item) void toggleEndpoint(item, target, { direct: true });
      return;
    }
    const id = Number(target.dataset.mcpToggle || 0);
    if (id) {
      const item = findItem(id);
      if (item) void toggleEndpoint(item, target, { direct: false });
    }
  }

  function onKeydown(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target?.closest?.('[data-mcp-card]');
    if (!card || event.target !== card) return;
    event.preventDefault();
    const item = findItem(card.dataset.mcpCard);
    if (item) openResourceEditor(item);
  }

  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  host.addEventListener('keydown', onKeydown);
  render();
  void load();

  return {
    refresh: () => load(),
    setSearch: (value) => {
      state.keyword = String(value || '').trim().toLowerCase();
      render();
    },
    openCreate: () => openResourceEditor(null),
    destroy: () => {
      destroyed = true;
      host.removeEventListener('click', onClick);
      host.removeEventListener('change', onChange);
      host.removeEventListener('keydown', onKeydown);
      host.innerHTML = '';
    },
  };
}

/* ------------------------------------------------------------------ */
/* 共享编辑器：资源层 / MCP 聚合成员                                    */
/* ------------------------------------------------------------------ */

function transportButtonHtml(value, active) {
  return `<button type="button" class="mcp-transport-btn${
    value === active ? ' is-active' : ''
  }" data-mcp-transport="${value}" aria-pressed="${value === active}">${value}</button>`;
}

function pairsSectionHtml(kind, title, label, max, hidden, hint) {
  return `<section class="mcp-pairs" data-mcp-pairs="${kind}"${hidden ? ' hidden' : ''}>
    <div class="mcp-pairs-head">
      <h3>${escapeHtml(title)}</h3>
      <span class="mcp-pairs-hint">最多 ${max} 对；只显示键名，值不回显</span>
    </div>
    <div class="mcp-pair-list" data-mcp-pair-list></div>
    <div class="mcp-pair-foot">
      <button type="button" class="btn small ghost" data-mcp-add-pair="${kind}">+ 添加${escapeHtml(
        label
      )}</button>
      <small class="mcp-pairs-rule">${escapeHtml(hint)}</small>
    </div>
  </section>`;
}

function editorHtml({ server, isMember, aggregationName }) {
  const isEdit = Boolean(server);
  const transport = server ? normalizeItem(server).transport : 'stdio';
  const remote = isRemoteTransport(transport);
  const name = server ? String(server.name || '') : '';
  const slug = server ? String(server.slug || '') : '';
  const enabled = isEdit ? Boolean(server.enabled) : true;
  const allowPrivate = isEdit ? Boolean(server.allowPrivate) : false;
  const commandPlaceholder =
    isEdit && !remote ? '留空保持原命令不变' : '例如 npx';
  const urlPlaceholder = isEdit && remote ? '留空保持原地址不变' : 'https://example.com/mcp';
  const memberHint = isMember
    ? `<p class="mcp-form-hint">此 MCP 只属于「${escapeHtml(
        aggregationName || 'MCP 聚合'
      )}」，不生成直连地址，也不会出现在资源层；slug 仅在本聚合内唯一。</p>`
    : '';
  return `<form class="mcp-form" data-mcp-form data-mcp-scope="${
    isMember ? 'aggregation' : 'resource'
  }" novalidate>
    ${memberHint}
    <div class="mcp-form-grid">
      <label class="field mcp-field">
        <span>名称</span>
        <input data-mcp-field="name" type="text" maxlength="${MAX_NAME}" value="${escapeHtml(
          name
        )}" placeholder="例如：家庭文件" autocomplete="off" spellcheck="false" data-autofocus>
        <small>1–${MAX_NAME} 个字符，允许重名。</small>
      </label>
      <div class="field mcp-field mcp-transport-field">
        <span>传输方式</span>
        <div class="mcp-transport-group" role="group" aria-label="传输方式">
          ${MCP_TRANSPORTS.map((value) => transportButtonHtml(value, transport)).join('')}
        </div>
        <small data-mcp-transport-hint>${escapeHtml(TRANSPORT_HINTS[transport])}</small>
      </div>
    </div>
    <label class="field mcp-field mcp-slug-field">
      <span>slug</span>
      <input data-mcp-field="slug" type="text" maxlength="${MAX_SLUG}" value="${escapeHtml(
        slug
      )}" placeholder="留空由服务端按名称生成" autocomplete="off" spellcheck="false">
      <small class="mcp-slug-preview" data-mcp-slug-preview></small>
      <small class="mcp-slug-warning" data-mcp-slug-warning role="status" hidden></small>
    </label>
    <div class="mcp-stdio-fields" data-mcp-stdio ${remote ? 'hidden' : ''}>
      <label class="field mcp-field">
        <span>命令</span>
        <input data-mcp-field="command" type="text" maxlength="${MAX_COMMAND}" placeholder="${escapeHtml(
          commandPlaceholder
        )}" autocomplete="off" spellcheck="false">
        <small>仅管理员可配置；命令不经过 shell，不会经过 sh/bash 执行。</small>
      </label>
      <div class="field mcp-field mcp-args-field">
        <span>参数</span>
        <div class="mcp-arg-list" data-mcp-args></div>
        <div class="mcp-arg-foot">
          <button type="button" class="btn small ghost" data-mcp-add-arg>+ 添加参数</button>
          <small class="mcp-arg-hint">最多 ${MAX_ARGS} 个，单个不超过 ${MAX_ARG} 个字符，总计不超过 8 KB${
            isEdit && !remote ? '；添加或删除后会替换原有参数列表' : ''
          }。</small>
        </div>
      </div>
      <label class="field mcp-field">
        <span>cwd</span>
        <input data-mcp-field="cwd" type="text" maxlength="${MAX_CWD}" placeholder="留空使用默认 ${escapeHtml(
          'DATA_DIR/mcp-work'
        )}" autocomplete="off" spellcheck="false">
        <small>可空；自定义必须是数据目录内的绝对路径，不允许 <code>..</code> 或符号链接逃逸。</small>
      </label>
    </div>
    <div class="mcp-remote-fields" data-mcp-remote ${remote ? '' : 'hidden'}>
      <label class="field mcp-field">
        <span>URL</span>
        <input data-mcp-field="url" type="url" maxlength="${MAX_URL}" placeholder="${escapeHtml(
          urlPlaceholder
        )}" autocomplete="off" spellcheck="false" inputmode="url">
        <small>http/sse 使用 http(s)，ws 使用 ws(s)；不能包含账号密码。</small>
      </label>
    </div>
    ${pairsSectionHtml(
      'env',
      '环境变量',
      '环境变量',
      MAX_ENV,
      remote,
      '只传白名单基础变量和下方显式配置；值加密保存、不回显。'
    )}
    ${pairsSectionHtml(
      'headers',
      '请求头',
      '请求头',
      MAX_HEADERS,
      !remote,
      '请求头名只含字母、数字与连字符；值加密保存、不回显。'
    )}
    <div class="mcp-switches">
      <label class="switch-row mcp-switch mcp-allow-private" data-mcp-allow-private ${
        remote ? '' : 'hidden'
      }>
        <input type="checkbox" data-mcp-field="allowPrivate" ${allowPrivate ? 'checked' : ''}>
        <span>允许访问内网</span>
        <small class="mcp-switch-hint" data-mcp-switch-hint>允许访问内网会增加 SSRF 风险，仅在你信任该地址时开启。</small>
      </label>
      <label class="switch-row mcp-switch">
        <input type="checkbox" data-mcp-field="enabled" ${enabled ? 'checked' : ''}>
        <span>启用</span>
      </label>
    </div>
    <p class="mcp-note">环境变量与请求头的值加密保存，页面不回显；不会启动外部命令。</p>
    <p class="form-error mcp-form-error" data-mcp-form-error role="alert" hidden></p>
  </form>`;
}

function newArgRow() {
  const row = document.createElement('div');
  row.className = 'mcp-arg-row';
  row.innerHTML = `<input class="mcp-arg-input" data-mcp-arg type="text" maxlength="${MAX_ARG}" placeholder="参数值" autocomplete="off" spellcheck="false" aria-label="参数值"><button type="button" class="icon-btn" data-mcp-arg-remove aria-label="删除参数" title="删除参数">${icon(
    'trash',
    15
  )}</button>`;
  return row;
}

function savedPairRow(kind, key) {
  const row = document.createElement('div');
  row.className = 'mcp-pair-row is-saved';
  row.dataset.mcpPair = kind;
  row.dataset.mcpPairState = 'saved';
  row.dataset.mcpPairKey = key;
  row.innerHTML = `<code class="mcp-pair-key">${escapeHtml(key)}</code>
    <span class="mcp-pair-value">已设置（不显示）</span>
    <div class="mcp-pair-actions">
      <button type="button" class="btn small ghost" data-mcp-pair-replace>替换</button>
      <button type="button" class="btn small ghost mcp-danger" data-mcp-pair-clear>清除</button>
    </div>`;
  return row;
}

function newPairRow(kind) {
  const row = document.createElement('div');
  row.className = 'mcp-pair-row is-new';
  row.dataset.mcpPair = kind;
  row.dataset.mcpPairState = 'new';
  const env = kind === 'env';
  row.innerHTML = `<input class="mcp-pair-key-input" data-mcp-pair-key type="text" maxlength="64" placeholder="${
    env ? 'KEY' : 'Header-Name'
  }" autocomplete="off" spellcheck="false" aria-label="${
    env ? '环境变量键名' : '请求头名称'
  }"><input class="mcp-pair-value mcp-pair-input" data-mcp-pair-value type="password" maxlength="${MAX_VALUE}" placeholder="值" autocomplete="new-password" spellcheck="false" aria-label="${
    env ? '环境变量值' : '请求头值'
  }"><div class="mcp-pair-actions"><button type="button" class="btn small ghost" data-mcp-pair-remove>删除</button></div>`;
  return row;
}

function startReplace(row) {
  const kind = row.dataset.mcpPair === 'headers' ? 'headers' : 'env';
  const key = row.dataset.mcpPairKey || '';
  const current = row.querySelector('.mcp-pair-value');
  if (!current) return;
  row.classList.remove('is-saved');
  row.classList.add('is-replaced');
  row.dataset.mcpPairState = 'replaced';
  const input = document.createElement('input');
  input.type = 'password';
  input.className = 'mcp-pair-value mcp-pair-input';
  input.setAttribute('data-mcp-pair-value', '');
  input.autocomplete = 'new-password';
  input.spellcheck = false;
  input.maxLength = MAX_VALUE;
  input.placeholder = '输入新值（留空保持不变）';
  input.setAttribute('aria-label', `${key} 的新值`);
  current.replaceWith(input);
  const actions = row.querySelector('.mcp-pair-actions');
  if (actions) {
    actions.innerHTML = `<button type="button" class="btn small ghost" data-mcp-pair-cancel>取消</button>
      <button type="button" class="btn small ghost mcp-danger" data-mcp-pair-clear>清除</button>`;
  }
  row.dataset.mcpPair = kind;
  focusElement(input);
}

async function clearPair(row) {
  const kind = row.dataset.mcpPair === 'headers' ? 'headers' : 'env';
  const key = row.dataset.mcpPairKey || '';
  const label = kind === 'env' ? '环境变量' : '请求头';
  const confirmed = await confirmDialog({
    title: `清除${label}「${key}」？`,
    message: `保存后「${key}」及已保存的值会被删除，无法恢复。`,
    confirmText: '清除',
    danger: true,
  });
  if (!confirmed || !row.isConnected) return;
  row.classList.remove('is-replaced');
  row.classList.add('is-cleared');
  row.dataset.mcpPairState = 'cleared';
  const current = row.querySelector('.mcp-pair-value, .mcp-pair-input');
  if (current) {
    const span = document.createElement('span');
    span.className = 'mcp-pair-value mcp-pair-cleared';
    span.textContent = '保存后清除';
    current.replaceWith(span);
  }
  const actions = row.querySelector('.mcp-pair-actions');
  if (actions) {
    actions.innerHTML =
      '<button type="button" class="btn small ghost" data-mcp-pair-restore>撤销</button>';
    focusElement(actions.querySelector('[data-mcp-pair-restore]'));
  }
}

export function openMcpEditorDialog({
  scope = 'resource',
  aggregationId = null,
  aggregationName = '',
  server = null,
  onSaved,
  onSessionExpired,
} = {}) {
  const isMember = scope === 'aggregation';
  const isEdit = Boolean(server && Number(server.id) > 0);
  const original = server ? normalizeItem(server) : null;
  const originalTransport = original ? original.transport : 'stdio';
  const originalSlug = original ? original.slug : '';
  const uid = ++editorSeq;

  const modal = mountModal({
    title: isMember
      ? isEdit
        ? `编辑 MCP（聚合：${aggregationName || 'MCP 聚合'}）`
        : `添加 MCP（聚合：${aggregationName || 'MCP 聚合'}）`
      : isEdit
        ? '编辑 MCP'
        : '新建 MCP',
    width: 720,
    trapFocus: true,
    bodyHtml: editorHtml({ server: original, isMember, aggregationName }),
    footerHtml: `<button type="button" class="btn ghost" data-mcp-cancel>取消</button>
      <button type="button" class="btn primary" data-mcp-save>${icon('save', 15)}保存</button>`,
  });

  const form = modal.bodyEl.querySelector('[data-mcp-form]');
  if (!form) return modal;
  const saveBtn = modal.footerEl?.querySelector('[data-mcp-save]');
  const cancelBtn = modal.footerEl?.querySelector('[data-mcp-cancel]');
  const formError = form.querySelector('[data-mcp-form-error]');
  const nameInput = form.querySelector('[data-mcp-field="name"]');
  const slugInput = form.querySelector('[data-mcp-field="slug"]');
  const commandInput = form.querySelector('[data-mcp-field="command"]');
  const cwdInput = form.querySelector('[data-mcp-field="cwd"]');
  const urlInput = form.querySelector('[data-mcp-field="url"]');
  const enabledInput = form.querySelector('[data-mcp-field="enabled"]');
  const allowPrivateInput = form.querySelector('[data-mcp-field="allowPrivate"]');
  const slugPreview = form.querySelector('[data-mcp-slug-preview]');
  const slugWarning = form.querySelector('[data-mcp-slug-warning]');
  const transportHint = form.querySelector('[data-mcp-transport-hint]');
  const envList = form.querySelector('[data-mcp-pairs="env"] [data-mcp-pair-list]');
  const headerList = form.querySelector('[data-mcp-pairs="headers"] [data-mcp-pair-list]');
  let autoSlug = !isEdit;
  let submitting = false;

  (original?.envKeys || []).forEach((key) => envList?.appendChild(savedPairRow('env', key)));
  (original?.headerKeys || []).forEach((key) =>
    headerList?.appendChild(savedPairRow('headers', key))
  );

  cancelBtn?.addEventListener('click', () => modal.close());

  function currentTransport() {
    const active = form.querySelector('[data-mcp-transport].is-active');
    return active && TRANSPORT_SET.has(active.dataset.mcpTransport)
      ? active.dataset.mcpTransport
      : 'stdio';
  }

  function updateSlugPreview() {
    if (!slugPreview) return;
    const value = String(slugInput?.value || '').trim();
    if (isMember) {
      slugPreview.textContent = value
        ? `工具前缀：${value}__`
        : '工具前缀：保存后按名称生成';
    } else {
      slugPreview.textContent = value
        ? `直连地址：${buildEndpointUrl(`/mcp/s/${value}`)}`
        : '直连地址：留空由服务端按名称生成';
    }
  }

  function updateSlugWarning() {
    if (!slugWarning) return;
    const value = String(slugInput?.value || '').trim();
    const changed = isEdit && value !== '' && value !== originalSlug;
    if (!changed) {
      slugWarning.hidden = true;
      slugWarning.textContent = '';
      return;
    }
    slugWarning.hidden = false;
    slugWarning.textContent = isMember
      ? `保存后旧工具前缀 ${originalSlug}__ 立即失效；聚合工具列表需要更新。`
      : `保存后旧地址 /mcp/s/${originalSlug} 立即返回 404；已有 Token 仍可用，但外部客户端需要更新地址。`;
  }

  nameInput?.addEventListener('input', () => {
    if (!autoSlug || !slugInput) return;
    slugInput.value = mcpSlugify(nameInput.value);
    updateSlugPreview();
    updateSlugWarning();
  });

  slugInput?.addEventListener('input', () => {
    autoSlug = false;
    updateSlugPreview();
    updateSlugWarning();
  });

  form.querySelectorAll('[data-mcp-transport]').forEach((button) => {
    button.addEventListener('click', () => {
      const value = button.dataset.mcpTransport;
      if (!TRANSPORT_SET.has(value)) return;
      form.querySelectorAll('[data-mcp-transport]').forEach((entry) => {
        const active = entry === button;
        entry.classList.toggle('is-active', active);
        entry.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      form.dataset.transport = value;
      const stdio = value === 'stdio';
      const stdioFields = form.querySelector('[data-mcp-stdio]');
      const remoteFields = form.querySelector('[data-mcp-remote]');
      const envSection = form.querySelector('[data-mcp-pairs="env"]');
      const headerSection = form.querySelector('[data-mcp-pairs="headers"]');
      const allowPrivate = form.querySelector('[data-mcp-allow-private]');
      if (stdioFields) stdioFields.hidden = !stdio;
      if (remoteFields) remoteFields.hidden = stdio;
      if (envSection) envSection.hidden = !stdio;
      if (headerSection) headerSection.hidden = stdio;
      if (allowPrivate) allowPrivate.hidden = stdio;
      if (transportHint) transportHint.textContent = TRANSPORT_HINTS[value];
      clearFormErrors();
      focusElement(button);
    });
  });

  form.querySelector('[data-mcp-add-arg]')?.addEventListener('click', () => {
    const list = form.querySelector('[data-mcp-args]');
    if (!list) return;
    if (list.querySelectorAll('.mcp-arg-row').length >= MAX_ARGS) {
      toast(`参数最多 ${MAX_ARGS} 个`, 'warn');
      return;
    }
    const row = newArgRow();
    list.appendChild(row);
    form.dataset.mcpArgsTouched = '1';
    updateArgAddState();
    focusElement(row.querySelector('[data-mcp-arg]'));
  });

  form.querySelector('[data-mcp-args]')?.addEventListener('click', (event) => {
    const button = event.target?.closest?.('[data-mcp-arg-remove]');
    if (!button) return;
    const row = button.closest('.mcp-arg-row');
    if (!row) return;
    row.remove();
    form.dataset.mcpArgsTouched = '1';
    updateArgAddState();
  });

  form.querySelectorAll('[data-mcp-add-pair]').forEach((button) => {
    button.addEventListener('click', () => {
      const kind = button.dataset.mcpAddPair === 'headers' ? 'headers' : 'env';
      const sectionEl = form.querySelector(`[data-mcp-pairs="${kind}"]`);
      const list = sectionEl?.querySelector('[data-mcp-pair-list]');
      if (!sectionEl || !list) return;
      const max = kind === 'env' ? MAX_ENV : MAX_HEADERS;
      if (list.querySelectorAll('[data-mcp-pair]').length >= max) {
        toast(kind === 'env' ? `环境变量最多 ${MAX_ENV} 对` : `请求头最多 ${MAX_HEADERS} 对`, 'warn');
        return;
      }
      const row = newPairRow(kind);
      list.appendChild(row);
      updatePairAddState(kind);
      focusElement(row.querySelector('[data-mcp-pair-key]'));
    });
  });

  form.querySelectorAll('[data-mcp-pair-list]').forEach((list) => {
    list.addEventListener('click', (event) => {
      const button = event.target?.closest?.('button');
      if (!button) return;
      const row = button.closest('[data-mcp-pair]');
      if (!row) return;
      const kind = row.dataset.mcpPair === 'headers' ? 'headers' : 'env';
      if (button.matches('[data-mcp-pair-replace]')) {
        startReplace(row);
        return;
      }
      if (button.matches('[data-mcp-pair-cancel]') || button.matches('[data-mcp-pair-restore]')) {
        row.replaceWith(savedPairRow(kind, row.dataset.mcpPairKey || ''));
        return;
      }
      if (button.matches('[data-mcp-pair-clear]')) {
        void clearPair(row);
        return;
      }
      if (button.matches('[data-mcp-pair-remove]')) {
        row.remove();
        updatePairAddState(kind);
      }
    });
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit();
  });
  saveBtn?.addEventListener('click', () => void submit());

  function updateArgAddState() {
    const list = form.querySelector('[data-mcp-args]');
    const button = form.querySelector('[data-mcp-add-arg]');
    if (!list || !button) return;
    button.disabled = list.querySelectorAll('.mcp-arg-row').length >= MAX_ARGS;
  }

  function updatePairAddState(kind) {
    const sectionEl = form.querySelector(`[data-mcp-pairs="${kind}"]`);
    if (!sectionEl) return;
    const list = sectionEl.querySelector('[data-mcp-pair-list]');
    const button = sectionEl.querySelector('[data-mcp-add-pair]');
    if (!list || !button) return;
    const max = kind === 'env' ? MAX_ENV : MAX_HEADERS;
    button.disabled = list.querySelectorAll('[data-mcp-pair]').length >= max;
  }

  function collectPairs(kind) {
    const rows = Array.from(form.querySelectorAll(`[data-mcp-pair="${kind}"]`));
    const result = [];
    for (const row of rows) {
      const state = row.dataset.mcpPairState || 'new';
      if (state === 'cleared') {
        result.push({ row, pair: { key: row.dataset.mcpPairKey || '', remove: true } });
        continue;
      }
      if (state === 'new') {
        const keyInputEl = row.querySelector('[data-mcp-pair-key]');
        const valueInputEl = row.querySelector('[data-mcp-pair-value]');
        const key = keyInputEl ? keyInputEl.value.trim() : '';
        const value = valueInputEl ? valueInputEl.value : '';
        if (!key && !value) continue;
        result.push({ row, pair: { key, value } });
        continue;
      }
      const key = row.dataset.mcpPairKey || '';
      if (state === 'replaced') {
        const input = row.querySelector('[data-mcp-pair-value]');
        const value = input ? input.value : '';
        result.push({ row, pair: value === '' ? { key } : { key, value } });
        continue;
      }
      result.push({ row, pair: { key } });
    }
    return result;
  }

  function buildPayload() {
    const transport = currentTransport();
    const args = [];
    const argRows = [];
    form.querySelectorAll('[data-mcp-arg]').forEach((input) => {
      if (input.value === '') return;
      args.push(input.value);
      argRows.push(input);
    });
    const env = collectPairs('env');
    const headers = collectPairs('headers');
    const payload = {
      name: nameInput ? nameInput.value.trim() : '',
      transport,
      allowPrivate: transport === 'stdio' ? false : Boolean(allowPrivateInput?.checked),
      enabled: enabledInput ? Boolean(enabledInput.checked) : true,
    };
    const slug = String(slugInput?.value || '').trim();
    if (slug) payload.slug = slug;
    if (transport === 'stdio') {
      payload.env = env.map((entry) => entry.pair);
      const command = commandInput ? commandInput.value : '';
      const keepCommand = isEdit && originalTransport === 'stdio' && command.trim() === '';
      if (!keepCommand) payload.command = command;
      const keepArgs =
        isEdit && originalTransport === 'stdio' && form.dataset.mcpArgsTouched !== '1';
      if (!keepArgs) payload.args = args;
      const cwd = cwdInput ? cwdInput.value.trim() : '';
      if (!isEdit || originalTransport !== 'stdio' || cwdInput?.value) payload.cwd = cwd;
    } else {
      const url = urlInput ? urlInput.value.trim() : '';
      const keepUrl = isEdit && originalTransport !== 'stdio' && url === '';
      if (!keepUrl) payload.url = url;
      payload.headers = headers.map((entry) => entry.pair);
    }
    return {
      payload,
      transport,
      args,
      argRows,
      env,
      headers,
      envSection: form.querySelector('[data-mcp-pairs="env"]'),
      headerSection: form.querySelector('[data-mcp-pairs="headers"]'),
    };
  }

  function validateRemoteUrl(value) {
    if (!value) return 'http / sse / ws 服务器必须填写 URL';
    if (value.length > MAX_URL) return `URL 不能超过 ${MAX_URL} 个字符`;
    let parsed = null;
    try {
      parsed = new URL(value);
    } catch {
      return 'URL 不是合法的地址';
    }
    if (!REMOTE_PROTOCOLS.has(parsed.protocol)) return 'URL 只支持 http/https/ws/wss';
    if (parsed.username || parsed.password) return 'URL 不能包含账号密码';
    return '';
  }

  function validatePairs(kind, sectionEl, pairs, rows, issues) {
    const max = kind === 'env' ? MAX_ENV : MAX_HEADERS;
    const keyRe = kind === 'env' ? ENV_KEY_RE : HEADER_KEY_RE;
    const label = kind === 'env' ? '环境变量' : '请求头';
    if (pairs.length > max) {
      const addButton = sectionEl?.querySelector('[data-mcp-add-pair]');
      issues.push({
        el: addButton || sectionEl,
        container: sectionEl,
        message: `${label}最多支持 ${max} 对`,
      });
    }
    const seen = new Set();
    pairs.forEach((pair, index) => {
      const row = rows[index];
      if (!row || pair.remove) return;
      const key = pair.key;
      const keyInputEl = row.querySelector('[data-mcp-pair-key]');
      if (!key) {
        issues.push({
          el: keyInputEl || row,
          container: row,
          message: '键名不能为空',
        });
        return;
      }
      if (!keyRe.test(key)) {
        issues.push({
          el: keyInputEl || row,
          container: row,
          message: '键名格式不合法',
        });
        return;
      }
      const compareKey = kind === 'headers' ? key.toLowerCase() : key;
      if (seen.has(compareKey)) {
        issues.push({
          el: keyInputEl || row,
          container: row,
          message: `键名「${key}」重复`,
        });
        return;
      }
      seen.add(compareKey);
      if (pair.value !== undefined) {
        const valueInputEl = row.querySelector('[data-mcp-pair-value]');
        if (!pair.value) {
          issues.push({
            el: valueInputEl || row,
            container: row,
            message: '值不能为空',
          });
        } else if (pair.value.length > MAX_VALUE) {
          issues.push({
            el: valueInputEl || row,
            container: row,
            message: `值不能超过 ${MAX_VALUE} 个字符`,
          });
        }
      }
    });
  }

  function validate(built) {
    const issues = [];
    const name = nameInput ? nameInput.value.trim() : '';
    if (!name) {
      issues.push({ el: nameInput, container: closestField(nameInput), message: '名称不能为空' });
    } else if (name.length > MAX_NAME) {
      issues.push({
        el: nameInput,
        container: closestField(nameInput),
        message: `名称不能超过 ${MAX_NAME} 个字符`,
      });
    }
    const slug = String(slugInput?.value || '').trim();
    if (slug) {
      if (slug === RESERVED_SLUG) {
        issues.push({
          el: slugInput,
          container: closestField(slugInput),
          message: 'subdeck 是内置保留 slug，请换一个。',
        });
      } else if (!SLUG_RE.test(slug)) {
        issues.push({
          el: slugInput,
          container: closestField(slugInput),
          message: 'slug 只能包含小写字母、数字和连字符，首尾必须是字母或数字（1–40 字符）。',
        });
      }
    }
    if (built.transport === 'stdio') {
      const command = commandInput ? commandInput.value : '';
      const keepCommand = isEdit && originalTransport === 'stdio' && command.trim() === '';
      if (!keepCommand) {
        if (!command.trim()) {
          issues.push({
            el: commandInput,
            container: closestField(commandInput),
            message: 'stdio 服务器必须填写命令',
          });
        } else if (command.length > MAX_COMMAND) {
          issues.push({
            el: commandInput,
            container: closestField(commandInput),
            message: `命令不能超过 ${MAX_COMMAND} 个字符`,
          });
        }
      }
      if (built.payload.args) {
        if (built.payload.args.length > MAX_ARGS) {
          issues.push({
            el: form.querySelector('[data-mcp-args]'),
            container: closestField(form.querySelector('[data-mcp-args]')),
            message: `参数最多 ${MAX_ARGS} 个`,
          });
        }
        let total = 0;
        built.payload.args.forEach((value, index) => {
          total += value.length;
          if (value.length > MAX_ARG) {
            const input = built.argRows[index];
            issues.push({
              el: input || form.querySelector('[data-mcp-args]'),
              container: input ? input.closest('.mcp-arg-row') : closestField(form.querySelector('[data-mcp-args]')),
              message: `参数不能超过 ${MAX_ARG} 个字符`,
            });
          }
        });
        if (total > MAX_ARGS_TOTAL) {
          issues.push({
            el: form.querySelector('[data-mcp-args]'),
            container: closestField(form.querySelector('[data-mcp-args]')),
            message: '参数总长度不能超过 8 KB',
          });
        }
      }
    } else {
      const url = urlInput ? urlInput.value.trim() : '';
      const keepUrl = isEdit && originalTransport !== 'stdio' && url === '';
      if (!keepUrl) {
        const problem = validateRemoteUrl(url);
        if (problem) {
          issues.push({ el: urlInput, container: closestField(urlInput), message: problem });
        }
      }
    }
    validatePairs('env', built.envSection, built.env.map((entry) => entry.pair), built.env.map((entry) => entry.row), issues);
    if (built.transport !== 'stdio') {
      validatePairs(
        'headers',
        built.headerSection,
        built.headers.map((entry) => entry.pair),
        built.headers.map((entry) => entry.row),
        issues
      );
    }
    return issues;
  }

  function markInvalidField({ el, container, message }) {
    if (el && typeof el.setAttribute === 'function') el.setAttribute('aria-invalid', 'true');
    const holder =
      container ||
      (el && typeof el.closest === 'function'
        ? el.closest('.field, .mcp-pair-row, .mcp-arg-row, .mcp-pairs')
        : null);
    if (!holder) return;
    if (holder.classList) holder.classList.add('is-invalid');
    let errorEl = holder.querySelector('.mcp-field-error');
    if (!errorEl) {
      errorEl = document.createElement('small');
      errorEl.className = 'mcp-field-error';
      errorEl.setAttribute('role', 'alert');
      holder.appendChild(errorEl);
    }
    errorEl.textContent = message || '格式不正确';
  }

  function showFormError(message) {
    if (!formError) return;
    formError.textContent = message || '保存失败，请检查输入后重试';
    formError.hidden = false;
  }

  function clearFormErrors() {
    form.querySelectorAll('.mcp-field-error').forEach((el) => el.remove());
    form.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
    form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
    if (formError) {
      formError.hidden = true;
      formError.textContent = '';
    }
  }

  function applyIssues(issues) {
    if (!issues.length) return;
    issues.forEach(markInvalidField);
    showFormError(issues[0].message);
    focusElement(issues[0].el);
  }

  function locateDetailField(detail) {
    const field = String(detail?.field || '');
    if (!field) return null;
    const wrap = (el, container) =>
      el ? { el, container: container || closestField(el) || el } : null;
    if (field === 'name') return wrap(nameInput, closestField(nameInput));
    if (field === 'slug') return wrap(slugInput, closestField(slugInput));
    if (field === 'command') return wrap(commandInput, closestField(commandInput));
    if (field === 'cwd') return wrap(cwdInput, closestField(cwdInput));
    if (field === 'url') return wrap(urlInput, closestField(urlInput));
    if (field === 'allowPrivate') return wrap(allowPrivateInput, closestField(allowPrivateInput));
    if (field === 'enabled') return wrap(enabledInput, closestField(enabledInput));
    if (field === 'transport') {
      return wrap(form.querySelector('[data-mcp-transport].is-active'));
    }
    if (field === 'args') return wrap(form.querySelector('[data-mcp-args]'));
    const argMatch = field.match(/^args\[(\d+)\]/);
    if (argMatch) {
      const inputs = Array.from(form.querySelectorAll('[data-mcp-arg]')).filter(
        (input) => input.value !== ''
      );
      const input = inputs[Number(argMatch[1])];
      return wrap(input || form.querySelector('[data-mcp-args]'));
    }
    const pairMatch = field.match(/^(环境变量|请求头|env|headers)(?:\[(\d+)\])?(?:\.(key|value))?$/);
    if (pairMatch) {
      const kind = pairMatch[1] === '请求头' || pairMatch[1] === 'headers' ? 'headers' : 'env';
      const index = pairMatch[2] === undefined ? null : Number(pairMatch[2]);
      const sectionEl = form.querySelector(`[data-mcp-pairs="${kind}"]`);
      if (index === null) return wrap(sectionEl, sectionEl);
      const row = collectPairs(kind)[index]?.row || null;
      if (!row) return wrap(sectionEl, sectionEl);
      const part = pairMatch[3];
      const input = part ? row.querySelector(`[data-mcp-pair-${part}]`) : null;
      return wrap(input || row, row);
    }
    return null;
  }

  function errorCode(payload) {
    return String(payload?.code || payload?.error?.code || '');
  }

  function showServerError(err) {
    clearFormErrors();
    const payload = errorPayload(err) || {};
    const code = errorCode(payload);
    const details = Array.isArray(payload.errorDetails)
      ? payload.errorDetails
      : Array.isArray(payload.errors) && payload.errors.every((item) => typeof item === 'object')
        ? payload.errors
        : [];
    let focused = false;
    const mark = (target, message) => {
      if (!target) return;
      markInvalidField({ ...target, message: message || '格式不正确' });
      if (!focused) {
        focusElement(target.el);
        focused = true;
      }
    };
    if (code === 'invalid_slug') {
      mark(
        { el: slugInput, container: closestField(slugInput) },
        'slug 只能包含小写字母、数字和连字符，首尾必须是字母或数字（1–40 字符）。'
      );
    } else if (code === 'slug_conflict') {
      mark({ el: slugInput, container: closestField(slugInput) }, '该 slug 已被使用，请换一个。');
    } else if (code === 'reserved_slug' || payload.message === 'subdeck 是内置保留 slug') {
      mark(
        { el: slugInput, container: closestField(slugInput) },
        'subdeck 是内置保留 slug，请换一个。'
      );
    } else if (code === 'unsafe_command') {
      mark(
        { el: commandInput, container: closestField(commandInput) },
        '该命令不允许执行；不能使用 sh/bash 等 shell。'
      );
    } else if (code === 'invalid_cwd') {
      mark(
        { el: cwdInput, container: closestField(cwdInput) },
        'cwd 必须是数据目录内的绝对路径，且不能通过 .. 或符号链接逃逸。'
      );
    } else if (code === 'invalid_url' || code === 'private_address_blocked' || code === 'url_blocked') {
      mark(
        { el: urlInput, container: closestField(urlInput) },
        'URL 不合法或指向不允许的地址；如确需内网访问，请开启“允许访问内网”。'
      );
    } else if (code === 'admin_required') {
      showFormError('stdio 仅管理员可配置。');
    } else if (code === 'invalid_field') {
      showFormError('不支持跨层关联字段。');
    }
    details.forEach((detail) => {
      if (!detail || typeof detail !== 'object') return;
      const target = locateDetailField(detail);
      if (!target) return;
      const detailMessage =
        detail.field === 'url'
          ? 'URL 不合法或指向不允许的地址；如确需内网访问，请开启“允许访问内网”。'
          : typeof detail.message === 'string'
            ? detail.message
            : '格式不正确';
      mark(target, detailMessage);
    });
    if (payload.field) {
      const target = locateDetailField(payload);
      if (target) mark(target, typeof payload.message === 'string' ? payload.message : '');
    }
    if (err && err.status === 401) return;
    let summary = '';
    if (code === 'admin_required') {
      summary = 'stdio 仅管理员可配置。';
    } else if (code === 'invalid_field') {
      summary = '不支持跨层关联字段。';
    } else if (err && (err.status === 0 || err.status >= 500)) {
      summary = '保存失败，请稍后重试。';
    } else if (payload.message) {
      summary = `保存失败：${payload.message}`;
    } else {
      summary = '保存失败，请稍后重试。';
    }
    showFormError(summary);
  }

  async function confirmSlugChange() {
    const slug = String(slugInput?.value || '').trim();
    if (!isEdit || !slug || slug === originalSlug) return true;
    return confirmDialog({
      title: isMember ? '修改工具前缀？' : '修改直连地址？',
      message: isMember
        ? `保存后旧工具前缀 ${originalSlug}__ 立即失效；已有 Token 仍可用，但外部客户端需要更新工具列表。`
        : `保存后旧地址 /mcp/s/${originalSlug} 立即返回 404；已有 Token 仍可用，但所有外部客户端都必须改成新地址。`,
      confirmText: '保存并更换地址',
      danger: true,
    });
  }

  async function submit() {
    if (!saveBtn || saveBtn.disabled || submitting) return;
    clearFormErrors();
    const built = buildPayload();
    const issues = validate(built);
    if (issues.length) {
      applyIssues(issues);
      return;
    }
    const confirmed = await confirmSlugChange();
    if (!confirmed) return;
    submitting = true;
    saveBtn.disabled = true;
    saveBtn.setAttribute('aria-busy', 'true');
    saveBtn.textContent = '保存中…';
    try {
      let response = null;
      if (isMember) {
        if (!aggregationId) throw new Error('缺少 MCP 聚合 ID');
        response = isEdit
          ? await api.updateMcpAggregationServer(aggregationId, original.id, built.payload)
          : await api.addMcpAggregationServer(aggregationId, built.payload);
      } else {
        response = isEdit
          ? await api.updateMcpServer(original.id, built.payload)
          : await api.createMcpServer(built.payload);
      }
      if (!modal.overlay.isConnected) return;
      const saved = response?.server || response?.aggregation || null;
      const savedName = saved?.name || built.payload.name;
      submitting = false;
      modal.close();
      toast(
        isEdit ? `已保存「${savedName}」` : isMember ? `已添加「${savedName}」` : `已创建「${savedName}」`,
        'success'
      );
      onSaved?.(saved, { created: !isEdit });
    } catch (err) {
      submitting = false;
      if (err && err.status === 401) {
        if (modal.overlay.isConnected) modal.close();
        onSessionExpired?.();
        return;
      }
      showServerError(err);
      if (saveBtn.isConnected) {
        saveBtn.disabled = false;
        saveBtn.removeAttribute('aria-busy');
        saveBtn.innerHTML = `${icon('save', 15)}保存`;
      }
    }
  }

  form.dataset.transport = originalTransport;
  updateArgAddState();
  updatePairAddState('env');
  updatePairAddState('headers');
  if (isEdit) autoSlug = false;
  updateSlugPreview();
  updateSlugWarning();
  // uid 只用于与并发弹窗区分，避免同一表单 id 冲突。
  form.dataset.mcpEditor = String(uid);
  return modal;
}

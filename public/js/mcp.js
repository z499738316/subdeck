import { api } from './api.js';
import {
  confirmDialog,
  copyText,
  escapeHtml,
  formatDateTime,
  icon,
  mountModal,
  timeAgo,
  toast,
} from './ui.js';
import {
  builtinCardHtml,
  copyBuiltinConfig,
  copyBuiltinUrl,
  normalizeBuiltin,
  openBuiltinHelp,
  openMcpToolsDialog,
  openMcpTokensDialog,
  toggleBuiltinEnabled,
} from './mcp-builtin.js';

/*
 * D9：MCP 服务器配置中心（接入与状态 → MCP 服务器）。
 *
 * 只负责列表、编辑器、健康检查与导出弹窗：
 * - 列表只展示名称、transport、host、键名与数量，不展示任何密钥值；
 * - 编辑时已保存的值只显示「已保存（不显示）」，替换才出现新值输入；
 * - 明文导出每次点击都重新请求，结果只进入剪贴板 / Blob，不写入 DOM，
 *   不保存到页面变量，关闭弹窗后随闭包一起释放；
 * - 不启动任何子进程，健康检查只调用后端 GET 探测接口。
 */

export const MCP_TRANSPORTS = ['stdio', 'http', 'sse', 'ws'];

const TRANSPORT_SET = new Set(MCP_TRANSPORTS);
const MAX_NAME = 60;
const MAX_COMMAND = 500;
const MAX_URL = 1000;
const MAX_ARGS = 20;
const MAX_ARG = 500;
const MAX_ENV = 30;
const MAX_HEADERS = 20;
const MAX_VALUE = 4096;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const REMOTE_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);

const STATUS_UI = {
  on: { label: '在线', className: 'on' },
  warn: { label: '异常', className: 'warn' },
  bad: { label: '异常', className: 'bad' },
};

const CHECK_FAILURE_TEXT = {
  timeout: '连接超时',
  network: '网络不可达',
  redirect_limit: '重定向次数过多',
  redirect_blocked: '重定向目标被阻止',
  target_blocked: '目标地址被阻止（可能属于内网）',
};

// 兼容既有文案断言：导出的 JSON 将包含明文密钥。请仅在可信设备上使用，不要上传到仓库或聊天。
const PLAINTEXT_CONFIRM_MESSAGE = [
  '导出的 JSON 将包含外部 MCP 的明文环境变量/请求头值。',
  '内置项始终使用 ${SUBDECK_MCP_TOKEN} 占位，不会导出 MCP Token 明文。',
  '请仅在可信设备使用，不要上传到仓库或聊天。',
].join('\n');

let sectionSeq = 0;
let exportSeq = 0;

export function mcpStatusInfo(status) {
  return STATUS_UI[status] || { label: '未检查', className: 'pending' };
}

export function mcpCheckFailureText(code) {
  return CHECK_FAILURE_TEXT[code] || '';
}

export function mcpExportFilename(format, plaintext = false) {
  const name = format === 'ccswitch' ? 'ccswitch' : 'claude';
  return `subdeck-mcp-${name}${plaintext ? '-plaintext' : ''}.json`;
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

function transportName(value) {
  return TRANSPORT_SET.has(value) ? value : 'stdio';
}

function isRemoteTransport(value) {
  return transportName(value) !== 'stdio';
}

function normalizeItem(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const envKeys = Array.isArray(item.envKeys)
    ? item.envKeys.filter((key) => typeof key === 'string')
    : [];
  const headerKeys = Array.isArray(item.headerKeys)
    ? item.headerKeys.filter((key) => typeof key === 'string')
    : [];
  const envCount = Number(item.envCount);
  const headerCount = Number(item.headerCount);
  return {
    id: Number(item.id) || 0,
    name: typeof item.name === 'string' ? item.name : '',
    transport: transportName(item.transport),
    host: typeof item.host === 'string' ? item.host : '',
    enabled: Boolean(item.enabled),
    allowPrivate: Boolean(item.allowPrivate),
    lastCheckStatus: typeof item.lastCheckStatus === 'string' ? item.lastCheckStatus : '',
    lastCheckAt: typeof item.lastCheckAt === 'string' ? item.lastCheckAt : '',
    envKeys,
    headerKeys,
    envCount: Number.isFinite(envCount) ? envCount : envKeys.length,
    headerCount: Number.isFinite(headerCount) ? headerCount : headerKeys.length,
  };
}

function isBuiltinItem(item) {
  return Boolean(
    item && typeof item === 'object' && (item.builtin === true || Number(item.id) === 0)
  );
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

function downloadJson(text, filename) {
  // 内容只进入 Blob 与临时 object URL，不写入页面。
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

function closestField(el) {
  if (!el || typeof el.closest !== 'function') return el && el.parentElement ? el.parentElement : null;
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
/* 挂载                                                                */
/* ------------------------------------------------------------------ */

export function mountMcpSection(page, { onSessionExpired } = {}) {
  const host = resolveHost(page);
  if (!host) return { refresh: async () => {}, destroy: () => {} };

  const section = document.createElement('section');
  section.className = 'mcp-section';
  section.dataset.mcpSection = '';
  const titleId = `mcp-section-title-${++sectionSeq}`;
  section.setAttribute('aria-labelledby', titleId);
  section.innerHTML = sectionShellHtml(titleId);

  const previous = host.querySelector('[data-mcp-section]');
  if (previous) previous.replaceWith(section);
  else host.appendChild(section);

  const listEl = section.querySelector('[data-mcp-list]');
  if (!listEl) return { refresh: async () => {}, destroy: () => {} };

  const state = {
    items: [],
    builtin: null,
    serverCount: 0,
    loading: true,
    error: '',
    checking: new Set(),
    feedback: null,
  };
  let destroyed = false;

  function handleApiError(err) {
    if (err && err.status === 401) {
      onSessionExpired?.();
      return true;
    }
    return false;
  }

  function feedbackHtml() {
    const feedback = state.feedback;
    if (!feedback) return '';
    const affected = Number(feedback.affectedTokens) || 0;
    const detail = feedback.listChangedSent
      ? '已连接的客户端需重新连接，或等待 tools/list_changed（已发送）。'
      : '当前没有已连接的通知流；客户端需重新连接或重新拉取 tools/list。';
    return `<div class="mcp-tools-feedback" data-mcp-feedback role="status">
      <div class="mcp-tools-feedback-text">
        <strong>工具配置已保存，影响 ${affected} 个 Token。</strong>
        <span>${escapeHtml(detail)}</span>
      </div>
      <button type="button" class="btn small ghost" data-mcp-feedback-close>关闭</button>
    </div>`;
  }

  function renderList() {
    if (!listEl.isConnected) return;
    const builtinHtml = state.loading
      ? builtinCardHtml(null, { loading: true })
      : state.builtin
        ? builtinCardHtml(state.builtin)
        : state.error
          ? `<article class="mcp-builtin-card mcp-builtin-missing" data-mcp-builtin>
              <div class="mcp-builtin-head"><strong class="mcp-name">内置 MCP</strong></div>
              <p class="mcp-builtin-note">内置 MCP 状态随服务器列表一起加载；加载失败后重试即可。</p>
            </article>`
          : builtinCardHtml(null, { missing: true });

    let externalHtml = '';
    if (state.loading) {
      externalHtml = `<div class="mcp-loading" role="status" aria-busy="true">
        <span class="mcp-spinner" aria-hidden="true"></span>
        <span>正在读取外部 MCP 服务器…</span>
      </div>`;
    } else if (state.error) {
      externalHtml = `<div class="empty mcp-empty mcp-error" role="alert">
        <div class="empty-icon">${icon('alert', 26)}</div>
        <h2>MCP 服务器加载失败</h2>
        <p>${escapeHtml(state.error)}</p>
        <div class="empty-actions">
          <button type="button" class="btn ghost" data-mcp-retry>重试</button>
        </div>
      </div>`;
    } else if (!state.items.length) {
      externalHtml = `<div class="empty mcp-empty mcp-external-empty">
        <div class="empty-icon">${icon('code', 26)}</div>
        <h2>还没有外部 MCP 服务器</h2>
        <p>内置 MCP 已在上面提供；也可以添加外部服务器，导出时一并包含。</p>
        <div class="empty-actions">
          <button type="button" class="btn primary" data-mcp-create>${icon('plus', 15)}新建服务器</button>
        </div>
      </div>`;
    } else {
      externalHtml = `<div class="mcp-rows">${state.items
        .map((item) => rowHtml(item))
        .join('')}</div>`;
    }

    listEl.innerHTML = `${builtinHtml}${feedbackHtml()}${externalHtml}`;
  }

  function keysGroupHtml(label, keys, count) {
    const total = Number.isFinite(Number(count)) ? Number(count) : keys.length;
    if (!keys.length && total <= 0) return '';
    const shown = keys.slice(0, 8);
    const more =
      total > shown.length ? `<span class="mcp-key-more">+${total - shown.length}</span>` : '';
    const items = shown
      .map((key) => `<code class="mcp-key">${escapeHtml(key)}</code>`)
      .join('');
    return `<span class="mcp-key-group">
      <span class="mcp-key-label">${escapeHtml(label)} ${total}</span>
      ${items}${more}
    </span>`;
  }

  function rowHtml(item) {
    const status = mcpStatusInfo(item.lastCheckStatus);
    const remote = isRemoteTransport(item.transport);
    const checking = state.checking.has(item.id);
    const envGroup = keysGroupHtml('环境变量', item.envKeys, item.envCount);
    const headerGroup = keysGroupHtml('请求头', item.headerKeys, item.headerCount);
    const keysHtml = [envGroup, headerGroup].filter(Boolean).join('');
    const lastCheck = item.lastCheckAt
      ? `<span class="mcp-check-time" title="${escapeHtml(
          formatDateTime(item.lastCheckAt) || ''
        )}">最近检查 ${escapeHtml(timeAgo(item.lastCheckAt) || formatDateTime(item.lastCheckAt))}</span>`
      : '<span class="mcp-check-time">最近检查 —</span>';
    const checkButton = remote
      ? `<button type="button" class="btn small ghost mcp-check-btn" data-mcp-check="${item.id}"${
          checking ? ' disabled aria-busy="true"' : ''
        } aria-label="检查 ${escapeHtml(item.name)}">${checking ? '检查中…' : '检查'}</button>`
      : `<button type="button" class="btn small ghost mcp-check-btn" data-mcp-check-disabled disabled title="stdio 不启动进程，无法检查" aria-label="检查 ${escapeHtml(
          item.name
        )}（stdio 不启动进程，无法检查）">检查</button>`;
    return `<article class="mcp-row${item.enabled ? '' : ' is-disabled'}" data-mcp-row="${item.id}">
      <div class="mcp-row-main">
        <div class="mcp-title-row">
          <strong class="mcp-name">${escapeHtml(item.name)}</strong>
          <span class="mini-badge mcp-transport-badge mcp-transport-${item.transport}">${escapeHtml(
            item.transport
          )}</span>
          ${item.enabled ? '' : '<span class="mini-badge warn-badge mcp-disabled-badge">已停用</span>'}
          <span class="status-pill mcp-status ${status.className}">${status.label}</span>
        </div>
        <div class="mcp-meta">
          <span class="mcp-host">${remote ? escapeHtml(item.host || '远程地址') : '本地命令'}</span>
          ${lastCheck}
          ${remote ? '' : '<span class="mcp-check-note">stdio 不启动进程，无法检查</span>'}
        </div>
        ${keysHtml ? `<div class="mcp-keys">${keysHtml}</div>` : ''}
      </div>
      <div class="mcp-row-side">
        <label class="switch-row mcp-toggle-row">
          <input type="checkbox" data-mcp-toggle="${item.id}"${
            item.enabled ? ' checked' : ''
          } aria-label="启用 ${escapeHtml(item.name)}">
          <span>${item.enabled ? '已启用' : '已停用'}</span>
        </label>
        <div class="mcp-row-actions">
          ${checkButton}
          <button type="button" class="btn small ghost" data-mcp-edit="${item.id}" aria-label="编辑 ${escapeHtml(
            item.name
          )}">编辑</button>
          <button type="button" class="btn small ghost" data-mcp-export-row="${item.id}" aria-label="导出 ${escapeHtml(
            item.name
          )} 的配置（包含全部服务器）">导出</button>
          <button type="button" class="btn small ghost mcp-danger" data-mcp-delete="${item.id}" aria-label="删除 ${escapeHtml(
            item.name
          )}">删除</button>
        </div>
      </div>
    </article>`;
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
        .map((item) => normalizeItem(item))
        .filter((item) => item.id > 0);
      state.serverCount =
        Number(data?.serverCount) || state.items.length + (state.builtin ? 1 : 0);
      state.loading = false;
      renderList();
    } catch (err) {
      if (!listEl.isConnected) return;
      state.items = [];
      state.builtin = null;
      state.serverCount = 0;
      state.loading = false;
      state.error =
        err && err.status === 401
          ? '登录已失效，请重新登录后再试。'
          : safeErrorMessage(err, '加载失败，请稍后重试');
      renderList();
      if (err && err.status === 401) onSessionExpired?.();
    }
  }

  function findItem(id) {
    return state.items.find((item) => item.id === Number(id)) || null;
  }

  async function toggleServer(input) {
    const item = findItem(input.dataset.mcpToggle);
    if (!item) return;
    const enabled = Boolean(input.checked);
    input.disabled = true;
    try {
      const data = await api.updateMcpServer(item.id, { enabled });
      const saved = data?.server ? normalizeItem(data.server) : { ...item, enabled };
      state.items = state.items.map((entry) => (entry.id === item.id ? saved : entry));
      renderList();
      toast(enabled ? `已启用「${saved.name}」` : `已停用「${saved.name}」`, 'success');
    } catch (err) {
      input.checked = !enabled;
      input.disabled = false;
      if (handleApiError(err)) return;
      toast(safeErrorMessage(err, '状态更新失败，请稍后重试'), 'error');
    }
  }

  function openToolsDialog() {
    openMcpToolsDialog({
      onSessionExpired,
      onSaved: (result) => {
        state.feedback = {
          affectedTokens: Number(result?.affectedTokens) || 0,
          listChangedSent: Boolean(result?.listChangedSent),
        };
        renderList();
        void load();
      },
    });
  }

  function openTokensDialog() {
    if (!state.builtin) return;
    openMcpTokensDialog({
      builtin: state.builtin,
      onSessionExpired,
      onChanged: () => void load(),
      onOpenTools: () => openToolsDialog(),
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
      state.builtin = saved;
      renderList();
    }
  }

  function focusCheckButton(id) {
    const button = section.querySelector(`[data-mcp-check="${Number(id)}"]`);
    if (button && !button.disabled) focusElement(button);
  }

  function announceCheckResult(server, result) {
    const name = server && server.name ? server.name : '该服务器';
    const httpStatus = Number(result?.httpStatus) || 0;
    const status = String(result?.status || server?.lastCheckStatus || '');
    if (status === 'on') {
      if (httpStatus === 401 || httpStatus === 403) {
        toast(`「${name}」需要登录（HTTP ${httpStatus}）`, 'warn');
      } else {
        toast(`「${name}」在线${httpStatus ? `（HTTP ${httpStatus}）` : ''}`, 'success');
      }
      return;
    }
    if (status === 'warn') {
      toast(`「${name}」响应异常${httpStatus ? `（HTTP ${httpStatus}）` : ''}`, 'warn');
      return;
    }
    const reason = mcpCheckFailureText(result?.error);
    toast(`「${name}」检查失败${reason ? `：${reason}` : ''}`, 'error');
  }

  async function checkServer(id, trigger) {
    const item = findItem(id);
    if (!item || state.checking.has(item.id) || !isRemoteTransport(item.transport)) return;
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
          };
      state.items = state.items.map((entry) => (entry.id === item.id ? saved : entry));
      state.checking.delete(item.id);
      renderList();
      if (hadFocus) focusCheckButton(item.id);
      announceCheckResult(saved, result);
    } catch (err) {
      state.checking.delete(item.id);
      renderList();
      if (hadFocus) focusCheckButton(item.id);
      if (handleApiError(err)) return;
      toast(safeErrorMessage(err, '检查失败，请稍后重试'), 'error');
    }
  }

  async function removeServer(item) {
    const confirmed = await confirmDialog({
      title: '删除 MCP 服务器？',
      message: `删除「${item.name}」后，已保存的配置与密钥会一并删除，导出的片段将不再包含它。`,
      confirmText: '删除',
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
      if (handleApiError(err)) return;
      toast(safeErrorMessage(err, '删除失败，请稍后重试'), 'error');
    }
  }

  function onClick(event) {
    const button = event.target?.closest?.('button');
    if (!button || !section.contains(button) || button.disabled) return;

    if (button.matches('[data-mcp-feedback-close]')) {
      state.feedback = null;
      renderList();
      return;
    }
    const helpTrigger = button.closest('[data-help-scope]');
    if (helpTrigger && section.contains(helpTrigger)) {
      const scope = String(helpTrigger.dataset.helpScope || '');
      if (scope.startsWith('mcp-builtin')) {
        openBuiltinHelp(helpTrigger);
        return;
      }
    }
    if (button.matches('[data-mcp-builtin-retry]')) {
      void load();
      return;
    }
    if (button.matches('[data-mcp-builtin-tools]')) {
      openToolsDialog();
      return;
    }
    if (button.matches('[data-mcp-builtin-tokens]')) {
      openTokensDialog();
      return;
    }
    if (button.matches('[data-mcp-builtin-copy]')) {
      void copyBuiltinConfig({ builtin: state.builtin, onSessionExpired });
      return;
    }
    if (button.matches('[data-mcp-builtin-copy-url]')) {
      void copyBuiltinUrl(state.builtin);
      return;
    }

    if (button.matches('[data-mcp-create]')) {
      openEditor(null);
      return;
    }
    if (button.matches('[data-mcp-retry]')) {
      void load();
      return;
    }
    if (button.matches('[data-mcp-export]')) {
      openExportDialog();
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
      if (item) openEditor(item);
      return;
    }
    const exportId = Number(button.dataset.mcpExportRow || 0);
    if (exportId) {
      const item = findItem(exportId);
      openExportDialog({ fromServer: item });
      return;
    }
    const deleteId = Number(button.dataset.mcpDelete || 0);
    if (deleteId) {
      const item = findItem(deleteId);
      if (item) void removeServer(item);
    }
  }

  function onChange(event) {
    const builtinInput = event.target?.closest?.('[data-mcp-builtin-toggle]');
    if (builtinInput) {
      void handleBuiltinToggle(builtinInput);
      return;
    }
    const input = event.target?.closest?.('[data-mcp-toggle]');
    if (!input) return;
    void toggleServer(input);
  }

  section.addEventListener('click', onClick);
  section.addEventListener('change', onChange);
  renderList();
  void load();

  return {
    refresh: () => load(),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      section.remove();
    },
  };

  /* ---------------------------------------------------------------- */
  /* 编辑器                                                            */
  /* ---------------------------------------------------------------- */

  function openEditor(server) {
    const isEdit = Boolean(server);
    const item = server ? normalizeItem(server) : null;
    const modal = mountModal({
      title: isEdit ? '编辑 MCP 服务器' : '新建 MCP 服务器',
      width: 720,
      bodyHtml: editorHtml(item),
      footerHtml: `
        <button type="button" class="btn ghost" data-mcp-cancel>取消</button>
        <button type="button" class="btn primary" data-mcp-save>${icon('save', 15)}保存</button>`,
    });
    const form = modal.bodyEl.querySelector('[data-mcp-form]');
    if (!form) return;
    const formError = form.querySelector('[data-mcp-form-error]');
    const saveBtn = modal.footerEl.querySelector('[data-mcp-save]');
    const cancelBtn = modal.footerEl.querySelector('[data-mcp-cancel]');
    cancelBtn?.addEventListener('click', () => modal.close());

    wireEditor(form, { server: item });

    const submit = async () => {
      if (!saveBtn || saveBtn.disabled) return;
      clearFormErrors(form);
      const built = buildEditorPayload(form, item);
      const issues = validateEditor(item, built);
      if (issues.length) {
        applyIssues(form, issues);
        return;
      }
      const originalHtml = saveBtn.innerHTML;
      saveBtn.disabled = true;
      saveBtn.setAttribute('aria-busy', 'true');
      saveBtn.textContent = '保存中…';
      try {
        const data = isEdit
          ? await api.updateMcpServer(item.id, built.payload)
          : await api.createMcpServer(built.payload);
        const saved = data?.server ? normalizeItem(data.server) : null;
        if (saved) {
          state.items = isEdit
            ? state.items.map((entry) => (entry.id === saved.id ? saved : entry))
            : [...state.items, saved];
          renderList();
        } else {
          void load();
        }
        if (modal.overlay.isConnected) modal.close();
        const name = saved ? saved.name : built.payload.name;
        toast(isEdit ? `已保存「${name}」` : `已创建「${name}」`, 'success');
      } catch (err) {
        if (err && err.status === 401) {
          if (modal.overlay.isConnected) modal.close();
          onSessionExpired?.();
          return;
        }
        showServerError(form, errorPayload(err), built, err);
        if (saveBtn.isConnected) {
          saveBtn.disabled = false;
          saveBtn.removeAttribute('aria-busy');
          saveBtn.innerHTML = originalHtml;
        }
      }
    };

    saveBtn?.addEventListener('click', () => void submit());
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void submit();
    });
    // 让错误提示区域在切换字段后仍可复用；提交成功后弹窗随之关闭。
    if (formError) formError.hidden = true;
  }

  function editorHtml(server) {
    const isEdit = Boolean(server);
    const transport = server ? normalizeItem(server).transport : 'stdio';
    const originalRemote = server ? isRemoteTransport(transport) : false;
    const remote = isRemoteTransport(transport);
    const name = server ? String(server.name || '') : '';
    const enabled = isEdit ? Boolean(server.enabled) : true;
    const allowPrivate = isEdit ? Boolean(server.allowPrivate) : false;
    const commandHint =
      isEdit && !originalRemote
        ? '已保存的命令不显示；留空保持不变。'
        : '只保存配置，不会执行命令。';
    const commandPlaceholder =
      isEdit && !originalRemote ? '留空保持原命令不变' : '例如 npx';
    const hostHint = server && server.host ? `（当前主机 ${escapeHtml(server.host)}）` : '';
    const urlHint =
      isEdit && originalRemote
        ? `已保存的地址不显示${hostHint}；留空保持不变。`
        : '只支持 http / https / ws / wss，不能包含账号密码。';
    const urlPlaceholder =
      isEdit && originalRemote ? '留空保持原地址不变' : 'https://example.com/mcp';

    return `<form class="mcp-form" data-mcp-form novalidate>
      <div class="mcp-form-grid">
        <label class="field mcp-field">
          <span>名称</span>
          <input data-mcp-field="name" type="text" maxlength="${MAX_NAME}" value="${escapeHtml(
            name
          )}" placeholder="例如：家庭文件" autocomplete="off" spellcheck="false" data-autofocus>
          <small>1–${MAX_NAME} 个字符，不能与已有服务器重名。</small>
        </label>
        <div class="field mcp-field mcp-transport-field">
          <span>transport</span>
          <div class="mcp-transport-group" role="group" aria-label="transport">
            ${MCP_TRANSPORTS.map(
              (value) => `<button type="button" class="mcp-transport-btn${
                value === transport ? ' is-active' : ''
              }" data-mcp-transport="${value}" aria-pressed="${value === transport}">${value}</button>`
            ).join('')}
          </div>
          <small>stdio 保存命令与参数；http/sse/ws 保存 URL。</small>
        </div>
      </div>
      <div class="mcp-stdio-fields" data-mcp-stdio ${remote ? 'hidden' : ''}>
        <label class="field mcp-field">
          <span>命令</span>
          <input data-mcp-field="command" type="text" maxlength="${MAX_COMMAND}" placeholder="${escapeHtml(
            commandPlaceholder
          )}" autocomplete="off" spellcheck="false">
          <small>${escapeHtml(commandHint)}</small>
        </label>
        <div class="field mcp-field mcp-args-field">
          <span>参数</span>
          <div class="mcp-arg-list" data-mcp-args></div>
          <div class="mcp-arg-foot">
            <button type="button" class="btn small ghost" data-mcp-add-arg>+ 添加参数</button>
            <small class="mcp-arg-hint">最多 ${MAX_ARGS} 个，每个不超过 ${MAX_ARG} 个字符${
              isEdit && !originalRemote ? '；添加后会替换原有参数列表' : ''
            }。</small>
          </div>
        </div>
      </div>
      <div class="mcp-remote-fields" data-mcp-remote ${remote ? '' : 'hidden'}>
        <label class="field mcp-field">
          <span>URL</span>
          <input data-mcp-field="url" type="url" maxlength="${MAX_URL}" placeholder="${escapeHtml(
            urlPlaceholder
          )}" autocomplete="off" spellcheck="false" inputmode="url">
          <small>${escapeHtml(urlHint)}</small>
        </label>
      </div>
      ${pairsSectionHtml('env', '环境变量', '环境变量', MAX_ENV, false, '变量名以字母或下划线开头，最多 64 个字符。')}
      ${pairsSectionHtml(
        'headers',
        '请求头',
        '请求头',
        MAX_HEADERS,
        !remote,
        '请求头名只含字母、数字与连字符。'
      )}
      <div class="mcp-switches">
        <label class="switch-row mcp-switch mcp-allow-private" data-mcp-allow-private ${
          remote ? '' : 'hidden'
        }>
          <input type="checkbox" data-mcp-field="allowPrivate" ${allowPrivate ? 'checked' : ''}>
          <span>允许访问内网</span>
          <small class="mcp-switch-hint">仍会阻断云元数据等危险地址。</small>
        </label>
        <label class="switch-row mcp-switch">
          <input type="checkbox" data-mcp-field="enabled" ${enabled ? 'checked' : ''}>
          <span>启用</span>
        </label>
      </div>
      <p class="mcp-note">只保存配置，不启动进程、不执行命令；环境变量与请求头的值不会回显。</p>
      <p class="form-error mcp-form-error" data-mcp-form-error role="alert" hidden></p>
    </form>`;
  }

  function pairsSectionHtml(kind, title, label, max, hidden, hint) {
    return `<section class="mcp-pairs" data-mcp-pairs="${kind}"${hidden ? ' hidden' : ''}>
      <div class="mcp-pairs-head">
        <h3>${escapeHtml(title)}</h3>
        <span class="mcp-pairs-hint">最多 ${max} 对；只显示键名，不显示值</span>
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
      <span class="mcp-pair-value">已保存（不显示）</span>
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
    const kind = row.dataset.mcpPair || 'env';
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
    input.focus();
    row.dataset.mcpPair = kind;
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

  function updateArgAddState(form) {
    const list = form.querySelector('[data-mcp-args]');
    const button = form.querySelector('[data-mcp-add-arg]');
    if (!list || !button) return;
    button.disabled = list.querySelectorAll('.mcp-arg-row').length >= MAX_ARGS;
  }

  function updatePairAddState(form, kind) {
    const sectionEl = form.querySelector(`[data-mcp-pairs="${kind}"]`);
    if (!sectionEl) return;
    const list = sectionEl.querySelector('[data-mcp-pair-list]');
    const button = sectionEl.querySelector('[data-mcp-add-pair]');
    if (!list || !button) return;
    const max = kind === 'env' ? MAX_ENV : MAX_HEADERS;
    button.disabled = list.querySelectorAll('[data-mcp-pair]').length >= max;
  }

  function wireEditor(form, { server }) {
    form.dataset.transport = server ? normalizeItem(server).transport : 'stdio';
    const originalTransport = server ? normalizeItem(server).transport : '';
    const envList = form.querySelector('[data-mcp-pairs="env"] [data-mcp-pair-list]');
    const headerList = form.querySelector('[data-mcp-pairs="headers"] [data-mcp-pair-list]');
    const envKeys = server && Array.isArray(server.envKeys) ? server.envKeys : [];
    const headerKeys =
      server && Array.isArray(server.headerKeys) && isRemoteTransport(originalTransport)
        ? server.headerKeys
        : [];
    envKeys.forEach((key) => envList?.appendChild(savedPairRow('env', key)));
    headerKeys.forEach((key) => headerList?.appendChild(savedPairRow('headers', key)));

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
        const headerSection = form.querySelector('[data-mcp-pairs="headers"]');
        const allowPrivate = form.querySelector('[data-mcp-allow-private]');
        if (stdioFields) stdioFields.hidden = !stdio;
        if (remoteFields) remoteFields.hidden = stdio;
        if (headerSection) headerSection.hidden = stdio;
        if (allowPrivate) allowPrivate.hidden = stdio;
        clearFormErrors(form);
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
      updateArgAddState(form);
      focusElement(row.querySelector('[data-mcp-arg]'));
    });

    form.querySelector('[data-mcp-args]')?.addEventListener('click', (event) => {
      const button = event.target?.closest?.('[data-mcp-arg-remove]');
      if (!button) return;
      const row = button.closest('.mcp-arg-row');
      if (!row) return;
      row.remove();
      form.dataset.mcpArgsTouched = '1';
      updateArgAddState(form);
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
        updatePairAddState(form, kind);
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
          updatePairAddState(form, kind);
        }
      });
    });

    updateArgAddState(form);
    updatePairAddState(form, 'env');
    updatePairAddState(form, 'headers');
  }

  function currentTransport(form) {
    const active = form.querySelector('[data-mcp-transport].is-active');
    return active && TRANSPORT_SET.has(active.dataset.mcpTransport)
      ? active.dataset.mcpTransport
      : 'stdio';
  }

  function collectPairs(form, kind) {
    const rows = Array.from(form.querySelectorAll(`[data-mcp-pair="${kind}"]`));
    const result = [];
    for (const row of rows) {
      const pairState = row.dataset.mcpPairState || 'new';
      if (pairState === 'cleared') {
        result.push({ row, pair: { key: row.dataset.mcpPairKey || '', remove: true } });
        continue;
      }
      if (pairState === 'new') {
        const keyInput = row.querySelector('[data-mcp-pair-key]');
        const valueInput = row.querySelector('[data-mcp-pair-value]');
        const key = keyInput ? keyInput.value.trim() : '';
        const value = valueInput ? valueInput.value : '';
        if (!key && !value) continue;
        result.push({ row, pair: { key, value } });
        continue;
      }
      const key = row.dataset.mcpPairKey || '';
      if (pairState === 'replaced') {
        const input = row.querySelector('[data-mcp-pair-value]');
        const value = input ? input.value : '';
        // 替换但留空 = 保留旧值，不把空字符串发给服务端。
        result.push({ row, pair: value === '' ? { key } : { key, value } });
        continue;
      }
      result.push({ row, pair: { key } });
    }
    return result;
  }

  function buildEditorPayload(form, server) {
    const isEdit = Boolean(server);
    const originalTransport = server ? normalizeItem(server).transport : '';
    const transport = currentTransport(form);
    const nameInput = form.querySelector('[data-mcp-field="name"]');
    const commandInput = form.querySelector('[data-mcp-field="command"]');
    const urlInput = form.querySelector('[data-mcp-field="url"]');
    const enabledInput = form.querySelector('[data-mcp-field="enabled"]');
    const allowPrivateInput = form.querySelector('[data-mcp-field="allowPrivate"]');
    const argRows = [];
    const args = [];
    form.querySelectorAll('[data-mcp-arg]').forEach((input) => {
      if (input.value === '') return;
      args.push(input.value);
      argRows.push(input);
    });
    const env = collectPairs(form, 'env');
    const headers = collectPairs(form, 'headers');
    const payload = {
      name: nameInput ? nameInput.value.trim() : '',
      transport,
      env: env.map((entry) => entry.pair),
      allowPrivate: transport === 'stdio' ? false : Boolean(allowPrivateInput?.checked),
      enabled: enabledInput ? Boolean(enabledInput.checked) : true,
    };

    if (transport === 'stdio') {
      const keepCommand = isEdit && originalTransport === 'stdio' && commandInput.value.trim() === '';
      if (!keepCommand) payload.command = commandInput ? commandInput.value : '';
      const keepArgs = isEdit && originalTransport === 'stdio' && form.dataset.mcpArgsTouched !== '1';
      if (!keepArgs) payload.args = args;
    } else {
      const keepUrl = isEdit && originalTransport !== 'stdio' && urlInput.value.trim() === '';
      if (!keepUrl) payload.url = urlInput ? urlInput.value.trim() : '';
      payload.headers = headers.map((entry) => entry.pair);
    }

    return {
      payload,
      transport,
      isEdit,
      originalTransport,
      nameInput,
      commandInput,
      urlInput,
      transportButton: form.querySelector('[data-mcp-transport].is-active'),
      argList: form.querySelector('[data-mcp-args]'),
      argRows,
      envRows: env.map((entry) => entry.row),
      headerRows: headers.map((entry) => entry.row),
      envPairs: env.map((entry) => entry.pair),
      headerPairs: headers.map((entry) => entry.pair),
      envSection: form.querySelector('[data-mcp-pairs="env"]'),
      headerSection: form.querySelector('[data-mcp-pairs="headers"]'),
    };
  }

  function validateEditor(server, built) {
    const issues = [];
    const name = built.nameInput ? built.nameInput.value.trim() : '';
    if (!name) {
      issues.push({
        el: built.nameInput,
        container: closestField(built.nameInput),
        message: '名称不能为空',
      });
    } else if (name.length > MAX_NAME) {
      issues.push({
        el: built.nameInput,
        container: closestField(built.nameInput),
        message: `名称不能超过 ${MAX_NAME} 个字符`,
      });
    }

    if (!TRANSPORT_SET.has(built.transport)) {
      issues.push({
        el: built.transportButton,
        container: closestField(built.transportButton),
        message: '不支持的 transport',
      });
    }

    if (built.transport === 'stdio') {
      const command = built.commandInput ? built.commandInput.value : '';
      const keepCommand =
        built.isEdit && built.originalTransport === 'stdio' && command.trim() === '';
      if (!keepCommand) {
        if (!command.trim()) {
          issues.push({
            el: built.commandInput,
            container: closestField(built.commandInput),
            message: 'stdio 服务器必须填写命令',
          });
        } else if (command.length > MAX_COMMAND) {
          issues.push({
            el: built.commandInput,
            container: closestField(built.commandInput),
            message: `命令不能超过 ${MAX_COMMAND} 个字符`,
          });
        }
      }
    } else {
      const url = built.urlInput ? built.urlInput.value.trim() : '';
      const keepUrl = built.isEdit && built.originalTransport !== 'stdio' && url === '';
      if (!keepUrl) {
        const problem = validateRemoteUrl(url);
        if (problem) {
          issues.push({
            el: built.urlInput,
            container: closestField(built.urlInput),
            message: problem,
          });
        }
      }
    }

    if (built.payload.args) {
      if (built.payload.args.length > MAX_ARGS) {
        issues.push({
          el: built.argList,
          container: closestField(built.argList),
          message: `参数最多 ${MAX_ARGS} 个`,
        });
      }
      built.payload.args.forEach((value, index) => {
        if (value.length > MAX_ARG) {
          const input = built.argRows[index];
          issues.push({
            el: input || built.argList,
            container: input ? input.closest('.mcp-arg-row') : closestField(built.argList),
            message: `参数不能超过 ${MAX_ARG} 个字符`,
          });
        }
      });
    }

    validatePairGroup('env', built.envSection, built.envPairs, built.envRows, issues);
    if (built.payload.headers) {
      validatePairGroup(
        'headers',
        built.headerSection,
        built.headerPairs,
        built.headerRows,
        issues
      );
    }
    return issues;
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

  function validatePairGroup(kind, sectionEl, pairs, rows, issues) {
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
      const keyInput = row.querySelector('[data-mcp-pair-key]');
      if (!key) {
        issues.push({
          el: keyInput || row,
          container: row,
          message: '键名不能为空',
        });
        return;
      }
      if (!keyRe.test(key)) {
        issues.push({
          el: keyInput || row,
          container: row,
          message: '键名格式不合法',
        });
        return;
      }
      const compareKey = kind === 'headers' ? key.toLowerCase() : key;
      if (seen.has(compareKey)) {
        issues.push({
          el: keyInput || row,
          container: row,
          message: `键名「${key}」重复`,
        });
        return;
      }
      seen.add(compareKey);
      if (pair.value !== undefined) {
        const valueInput = row.querySelector('[data-mcp-pair-value]');
        if (!pair.value) {
          issues.push({
            el: valueInput || row,
            container: row,
            message: '值不能为空',
          });
        } else if (pair.value.length > MAX_VALUE) {
          issues.push({
            el: valueInput || row,
            container: row,
            message: `值不能超过 ${MAX_VALUE} 个字符`,
          });
        }
      }
    });
  }

  function markInvalidField({ el, container, message }) {
    if (el && typeof el.setAttribute === 'function') {
      el.setAttribute('aria-invalid', 'true');
    }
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

  function showFormError(form, message) {
    const errorEl = form.querySelector('[data-mcp-form-error]');
    if (!errorEl) return;
    errorEl.textContent = message || '保存失败，请检查输入后重试';
    errorEl.hidden = false;
  }

  function clearFormErrors(form) {
    form.querySelectorAll('.mcp-field-error').forEach((el) => el.remove());
    form.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
    form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
    const errorEl = form.querySelector('[data-mcp-form-error]');
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }
  }

  function applyIssues(form, issues) {
    if (!issues.length) return;
    issues.forEach((issue) => markInvalidField(issue));
    showFormError(form, issues[0].message);
    focusElement(issues[0].el);
  }

  function locateDetailField(form, detail, built) {
    const field = String(detail?.field || '');
    if (!field) return null;
    const wrap = (el, container) =>
      el ? { el, container: container || closestField(el) || el } : null;
    if (field === 'name') return wrap(built.nameInput, closestField(built.nameInput));
    if (field === 'command') return wrap(built.commandInput, closestField(built.commandInput));
    if (field === 'url') return wrap(built.urlInput, closestField(built.urlInput));
    if (field === 'transport') {
      return wrap(built.transportButton, closestField(built.transportButton));
    }
    if (field === 'args') return wrap(built.argList, closestField(built.argList));
    const argMatch = field.match(/^args\[(\d+)\](?:\.\w+)?$/);
    if (argMatch) {
      const input = built.argRows[Number(argMatch[1])] || built.argList;
      return wrap(input, input?.closest('.mcp-arg-row') || closestField(built.argList));
    }
    const pairMatch = field.match(/^(环境变量|请求头)\[(\d+)\](?:\.(key|value))?$/);
    if (pairMatch) {
      const kind = pairMatch[1] === '环境变量' ? 'env' : 'headers';
      const row = (kind === 'env' ? built.envRows : built.headerRows)[Number(pairMatch[2])];
      if (!row) {
        const sectionEl = form.querySelector(`[data-mcp-pairs="${kind}"]`);
        return wrap(sectionEl, sectionEl);
      }
      const part = pairMatch[3];
      const input = part ? row.querySelector(`[data-mcp-pair-${part}]`) : null;
      return wrap(input || row, row);
    }
    if (field === '环境变量' || field === '请求头') {
      const kind = field === '环境变量' ? 'env' : 'headers';
      const sectionEl = form.querySelector(`[data-mcp-pairs="${kind}"]`);
      return wrap(sectionEl, sectionEl);
    }
    return null;
  }

  function showServerError(form, payload, built, err) {
    clearFormErrors(form);
    const details = Array.isArray(payload?.errorDetails) ? payload.errorDetails : [];
    const messages = [];
    if (payload && typeof payload.message === 'string') messages.push(payload.message);
    if (payload && Array.isArray(payload.errors)) {
      payload.errors.forEach((message) => {
        if (typeof message === 'string' && message) messages.push(message);
      });
    }
    let focused = false;
    details.forEach((detail) => {
      if (!detail || typeof detail !== 'object') return;
      const message = typeof detail.message === 'string' ? detail.message : '';
      if (message) messages.push(message);
      const target = locateDetailField(form, detail, built);
      if (!target) return;
      markInvalidField({ ...target, message: message || '格式不正确' });
      if (!focused) {
        focusElement(target.el);
        focused = true;
      }
    });
    if (payload?.field) {
      const target = locateDetailField(form, { field: payload.field }, built);
      if (target) {
        markInvalidField({ ...target, message: payload.message || '格式不正确' });
        if (!focused) {
          focusElement(target.el);
          focused = true;
        }
      }
    }
    const first = messages.find((message) => typeof message === 'string' && message.trim());
    showFormError(form, first || safeErrorMessage(err, '保存失败，请检查输入后重试'));
  }

  /* ---------------------------------------------------------------- */
  /* 导出弹窗                                                          */
  /* ---------------------------------------------------------------- */

  function openExportDialog({ fromServer = null } = {}) {
    const group = `mcp-export-${++exportSeq}`;
    const builtinCount = state.builtin ? 1 : 0;
    const externalCount = state.items.length;
    const totalCount = state.serverCount || builtinCount + externalCount;
    const countHint = `内置 ${builtinCount} + 外部 ${externalCount}`;
    const subtitle = fromServer
      ? `从「${fromServer.name}」打开；导出内容包含全部 ${totalCount} 个服务器（${countHint}）。`
      : `导出全部 MCP 服务器（${countHint}）；占位符模式不会包含任何密钥。`;
    let activeFormat = 'claude';
    let mode = 'placeholder';
    let requestSeq = 0;
    const previewCache = new Map();

    const modal = mountModal({
      title: '导出 MCP 配置',
      subtitle,
      width: 760,
      bodyHtml: exportDialogHtml(group),
      footerHtml: '<button type="button" class="btn ghost" data-mcp-export-close>关闭</button>',
      onClose: () => {
        requestSeq += 1;
      },
    });

    const body = modal.bodyEl;
    const warningEl = body.querySelector('[data-mcp-export-warning]');
    const builtinEl = body.querySelector('[data-mcp-export-builtin]');
    const previewWrap = body.querySelector('[data-mcp-export-preview-wrap]');
    const plainWrap = body.querySelector('[data-mcp-export-plain]');
    const previewEl = body.querySelector('[data-mcp-export-preview]');
    const varsList = body.querySelector('[data-mcp-export-vars]');
    const metaEl = body.querySelector('[data-mcp-export-meta]');
    const loadingEl = body.querySelector('[data-mcp-export-loading]');
    const errorEl = body.querySelector('[data-mcp-export-error]');
    const copyBtn = body.querySelector('[data-mcp-export-copy]');
    const downloadBtn = body.querySelector('[data-mcp-export-download]');
    const copyPlainBtn = body.querySelector('[data-mcp-export-copy-plain]');
    const downloadPlainBtn = body.querySelector('[data-mcp-export-download-plain]');

    modal.footerEl
      .querySelector('[data-mcp-export-close]')
      ?.addEventListener('click', () => modal.close());
    errorEl
      ?.querySelector('[data-mcp-export-retry]')
      ?.addEventListener('click', () => void loadPreview(activeFormat));

    function renderExportWarnings(data) {
      if (!warningEl) return;
      const warnings = Array.isArray(data?.warnings) ? data.warnings : [];
      const messages = [];
      let urlMissing = false;
      for (const warning of warnings) {
        if (!warning || typeof warning !== 'object') continue;
        if (
          warning.code === 'public_base_url_missing' ||
          warning.code === 'builtin_url_missing'
        ) {
          urlMissing = true;
          messages.push('未配置公网地址，内置 subdeck 已省略；外部 MCP 仍可导出。');
        } else if (typeof warning.message === 'string' && warning.message.trim()) {
          messages.push(warning.message.trim());
        }
      }
      const config =
        data && data.config && typeof data.config === 'object' ? data.config : null;
      const keys =
        config && config.mcpServers && typeof config.mcpServers === 'object'
          ? Object.keys(config.mcpServers)
          : [];
      if (data?.builtinIncluded && keys.length && keys[0] !== 'subdeck') {
        messages.push('导出顺序异常，请检查服务版本');
      }
      if (!messages.length) {
        warningEl.hidden = true;
        warningEl.innerHTML = '';
        return;
      }
      warningEl.hidden = false;
      warningEl.innerHTML = `${icon('alert', 15)}<div class="mcp-export-warning-text">${messages
        .map((message) => `<p>${escapeHtml(message)}</p>`)
        .join('')}</div>${urlMissing ? '<a href="#/settings">去设置</a>' : ''}`;
    }

    function renderBuiltinSummary(data) {
      if (!builtinEl) return;
      const config =
        data && data.config && typeof data.config === 'object' ? data.config : null;
      const entry =
        config && config.mcpServers && typeof config.mcpServers === 'object'
          ? config.mcpServers.subdeck
          : null;
      if (!data?.builtinIncluded || !entry || typeof entry !== 'object') {
        builtinEl.hidden = true;
        builtinEl.innerHTML = '';
        return;
      }
      const url = typeof entry.url === 'string' ? entry.url : '';
      builtinEl.hidden = false;
      builtinEl.innerHTML = `<span class="mcp-export-builtin-label">内置项</span>
        <strong>subdeck</strong>
        <code>${escapeHtml(url)}</code>
        <span class="mcp-export-builtin-token">Token 占位 <code>\${SUBDECK_MCP_TOKEN}</code></span>`;
    }

    function renderVariables(variables) {
      if (!varsList) return;
      const list = Array.isArray(variables) ? variables : [];
      if (!list.length) {
        varsList.innerHTML =
          '<li class="mcp-export-var-empty">没有需要额外设置的变量。</li>';
        return;
      }
      varsList.innerHTML = list
        .map((variable) => {
          const name = String(variable?.name || '');
          const serverName = String(variable?.serverName || '');
          const key = String(variable?.key || '');
          const builtin =
            Number(variable?.serverId) === 0 ||
            variable?.kind === 'builtin' ||
            variable?.builtin === true;
          const meta = builtin
            ? '内置项 Token；在 Token 管理创建后填入'
            : `${serverName} · ${
                variable?.kind === 'header' ? '请求头' : '环境变量'
              } ${key}`;
          return `<li class="mcp-export-var">
            <code class="mcp-export-var-name">${escapeHtml('${' + name + '}')}</code>
            <span class="mcp-export-var-meta">${escapeHtml(meta)}</span>
          </li>`;
        })
        .join('');
    }

    function applyPreview(data) {
      if (loadingEl) loadingEl.hidden = true;
      if (errorEl) errorEl.hidden = true;
      if (previewEl) {
        const config =
          data && data.config && typeof data.config === 'object'
            ? data.config
            : { mcpServers: {} };
        previewEl.textContent = JSON.stringify(config, null, 2);
      }
      if (metaEl) {
        const total = Number(data?.serverCount) || 0;
        const builtin = Number(data?.builtinCount) || 0;
        const external = Math.max(0, total - builtin);
        if (!total) metaEl.textContent = '没有可导出的服务器';
        else if (builtin && !external) metaEl.textContent = '仅内置项';
        else if (builtin) metaEl.textContent = `内置 ${builtin} + 外部 ${external}`;
        else metaEl.textContent = `外部 ${external}`;
      }
      renderBuiltinSummary(data);
      renderExportWarnings(data);
      const hasServers = Number(data?.serverCount) > 0;
      if (copyBtn) copyBtn.disabled = !hasServers;
      if (downloadBtn) downloadBtn.disabled = !hasServers;
    }

    async function loadPreview(format) {
      if (mode !== 'placeholder' || !modal.overlay.isConnected) return;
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
      if (builtinEl) {
        builtinEl.hidden = true;
        builtinEl.innerHTML = '';
      }
      if (copyBtn) copyBtn.disabled = true;
      if (downloadBtn) downloadBtn.disabled = true;
      try {
        const data = await api.exportMcpConfig({ format, plaintext: 0 });
        if (seq !== requestSeq || mode !== 'placeholder' || !modal.overlay.isConnected) return;
        previewCache.set(format, data);
        applyPreview(data);
      } catch (err) {
        if (seq !== requestSeq || mode !== 'placeholder' || !modal.overlay.isConnected) return;
        if (loadingEl) loadingEl.hidden = true;
        if (errorEl) {
          errorEl.hidden = false;
          const textEl = errorEl.querySelector('[data-mcp-export-error-text]');
          if (textEl) {
            textEl.textContent = safeErrorMessage(err, '导出配置加载失败，请稍后重试');
          }
        }
        if (err && err.status === 401) onSessionExpired?.();
      }
    }

    const formatInputs = Array.from(body.querySelectorAll('[data-mcp-format]'));
    formatInputs.forEach((input) => {
      input.addEventListener('change', () => {
        if (!input.checked) return;
        activeFormat = input.value === 'ccswitch' ? 'ccswitch' : 'claude';
        if (mode !== 'placeholder') return;
        const cached = previewCache.get(activeFormat);
        if (cached) applyPreview(cached);
        else void loadPreview(activeFormat);
      });
    });

    const modeInputs = Array.from(body.querySelectorAll('[data-mcp-mode]'));
    const placeholderInput = modeInputs.find((input) => input.value === 'placeholder');
    modeInputs.forEach((input) => {
      input.addEventListener('change', async () => {
        if (!input.checked) return;
        if (input.value === 'plaintext') {
          modeInputs.forEach((entry) => {
            entry.disabled = true;
          });
          const confirmed = await confirmDialog({
            title: '导出明文密钥？',
            message: PLAINTEXT_CONFIRM_MESSAGE,
            confirmText: '包含明文导出',
            danger: true,
          });
          modeInputs.forEach((entry) => {
            entry.disabled = false;
          });
          if (!confirmed) {
            if (placeholderInput) placeholderInput.checked = true;
            return;
          }
          mode = 'plaintext';
          requestSeq += 1;
          if (previewWrap) previewWrap.hidden = true;
          if (plainWrap) plainWrap.hidden = false;
          if (previewEl) previewEl.textContent = '';
          if (varsList) varsList.innerHTML = '';
          if (metaEl) metaEl.textContent = '';
          if (loadingEl) loadingEl.hidden = true;
          if (errorEl) errorEl.hidden = true;
          return;
        }
        mode = 'placeholder';
        if (plainWrap) plainWrap.hidden = true;
        if (previewWrap) previewWrap.hidden = false;
        const cached = previewCache.get(activeFormat);
        if (cached) applyPreview(cached);
        else void loadPreview(activeFormat);
      });
    });

    copyBtn?.addEventListener('click', async () => {
      const data = previewCache.get(activeFormat);
      if (!data) return;
      const text = JSON.stringify(data.config || { mcpServers: {} }, null, 2);
      const ok = await copyText(text);
      toast(ok ? '已复制 JSON' : '复制失败，请手动选择预览文本', ok ? 'success' : 'error');
    });

    downloadBtn?.addEventListener('click', () => {
      const data = previewCache.get(activeFormat);
      if (!data) return;
      downloadJson(
        JSON.stringify(data.config || { mcpServers: {} }, null, 2),
        mcpExportFilename(activeFormat, false)
      );
      toast('已下载 JSON', 'success');
    });

    async function withPlaintext(action) {
      if (!modal.overlay.isConnected) return;
      const buttons = [copyPlainBtn, downloadPlainBtn].filter(Boolean);
      buttons.forEach((button) => {
        button.disabled = true;
      });
      try {
        // 每次点击都重新请求；明文结果只存在于本函数的局部变量。
        const data = await api.exportMcpConfig({
          format: activeFormat,
          plaintext: 1,
          confirm: 1,
        });
        if (!modal.overlay.isConnected) return;
        let text = JSON.stringify(
          data && data.config && typeof data.config === 'object'
            ? data.config
            : { mcpServers: {} },
          null,
          2
        );
        await action(text);
        text = '';
      } catch (err) {
        if (err && err.status === 401) {
          onSessionExpired?.();
          return;
        }
        toast(safeErrorMessage(err, '明文导出失败，请稍后重试'), 'error');
      } finally {
        buttons.forEach((button) => {
          if (button.isConnected) button.disabled = false;
        });
      }
    }

    copyPlainBtn?.addEventListener('click', () => {
      void withPlaintext(async (text) => {
        const ok = await copyText(text, { fallback: false });
        if (ok) toast('已复制明文 JSON', 'success');
        else toast('复制失败：请确认使用 HTTPS，或改用下载明文 .json', 'error');
      });
    });

    downloadPlainBtn?.addEventListener('click', () => {
      void withPlaintext(async (text) => {
        downloadJson(text, mcpExportFilename(activeFormat, true));
        toast('已下载明文 JSON', 'success');
      });
    });

    void loadPreview('claude');
  }

  function exportDialogHtml(group) {
    return `<div class="mcp-export">
      <div class="mcp-export-warning" data-mcp-export-warning role="status" hidden></div>
      <fieldset class="mcp-export-group">
        <legend>格式</legend>
        <div class="mcp-export-options">
          <label class="mcp-export-option">
            <input type="radio" name="${group}-format" value="claude" data-mcp-format checked>
            <span class="mcp-export-option-text"><strong>Claude Code</strong><small>.mcp.json</small></span>
          </label>
          <label class="mcp-export-option">
            <input type="radio" name="${group}-format" value="ccswitch" data-mcp-format>
            <span class="mcp-export-option-text"><strong>CC Switch</strong><small>mcpServers 片段</small></span>
          </label>
        </div>
      </fieldset>
      <fieldset class="mcp-export-group">
        <legend>模式</legend>
        <div class="mcp-export-options">
          <label class="mcp-export-option">
            <input type="radio" name="${group}-mode" value="placeholder" data-mcp-mode checked>
            <span class="mcp-export-option-text"><strong>占位符</strong><small>推荐；不包含密钥</small></span>
          </label>
          <label class="mcp-export-option">
            <input type="radio" name="${group}-mode" value="plaintext" data-mcp-mode>
            <span class="mcp-export-option-text"><strong>包含明文值</strong><small>危险；仅可信设备使用</small></span>
          </label>
        </div>
      </fieldset>
      <div class="mcp-export-preview-wrap" data-mcp-export-preview-wrap>
        <div class="mcp-export-preview-head">
          <span>JSON 预览（内置项第一）</span>
          <span class="mcp-export-meta" data-mcp-export-meta></span>
        </div>
        <div class="mcp-export-builtin" data-mcp-export-builtin hidden></div>
        <div class="mcp-export-loading" data-mcp-export-loading>正在生成占位符配置…</div>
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
          )}复制 JSON</button>
          <button type="button" class="btn ghost" data-mcp-export-download disabled>${icon(
            'download',
            15
          )}下载 .json</button>
        </div>
      </div>
      <div class="mcp-export-plain" data-mcp-export-plain hidden>
        <p class="mcp-export-warning">${icon(
          'alert',
          15
        )}明文导出不提供页面预览，避免密钥进入 DOM。导出响应不缓存（no-store）；明文不写入浏览器存储、不写日志。每次复制或下载都会重新请求，内容只进入剪贴板或下载文件。</p>
        <div class="mcp-export-actions">
          <button type="button" class="btn danger" data-mcp-export-copy-plain>复制明文 JSON</button>
          <button type="button" class="btn ghost" data-mcp-export-download-plain>下载明文 .json</button>
        </div>
      </div>
    </div>`;
  }
}

/* ------------------------------------------------------------------ */
/* 页面外壳                                                            */
/* ------------------------------------------------------------------ */

function resolveHost(page) {
  if (!page || typeof page.querySelector !== 'function') return null;
  if (typeof page.matches === 'function' && page.matches('[data-services-stage]')) return page;
  return page.querySelector('[data-services-stage]') || page;
}

function sectionShellHtml(titleId) {
  return `<div class="mcp-toolbar">
    <div class="mcp-toolbar-title">
      <h2 id="${titleId}">MCP 服务器</h2>
      <p>内置只读 MCP（/mcp）与外部服务器配置；不启动进程、不执行命令，密钥不回显。</p>
    </div>
    <div class="mcp-toolbar-actions">
      <button type="button" class="btn ghost" data-mcp-export>${icon(
        'download',
        15
      )}导出配置</button>
      <button type="button" class="btn primary" data-mcp-create>${icon('plus', 15)}新建服务器</button>
    </div>
  </div>
  <div class="mcp-list" data-mcp-list aria-live="polite"></div>`;
}

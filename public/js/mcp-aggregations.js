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
  copyEndpointFromButton,
  openMcpExportDialog,
  openMcpTokensDialog,
  openMcpToolsDialog,
} from './mcp-builtin.js';
import {
  mcpCheckFailureText,
  mcpSlugify,
  mcpStatusInfo,
  openMcpEditorDialog,
} from './mcp.js';
import { errorBannerHtml } from './error-state.js';

/*
 * 1.32.0 MCP 聚合：聚合配置页第 7 种类型 + 详情。
 *
 * 聚合与资源层完全隔离，成员只能在此新建/编辑；成员没有直连地址。
 * 列表与详情共用 section 上的事件委托，重绘不会丢监听。
 */

const MAX_NAME = 64;
const MAX_SLUG = 40;
const MAX_DESCRIPTION = 500;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const RESERVED_SLUG = 'subdeck';
export const MCP_AGGREGATES_HASH = '#/aggregates?kind=mcp';

let pendingFocusAggregation = 0;

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function aggregationHash(id) {
  return `#/aggregates/mcp/${Number(id)}`;
}

function navigateToAggregation(id) {
  const hash = aggregationHash(id);
  if (window.location.hash === hash) return;
  window.location.hash = hash;
}

function navigateToList() {
  if (window.location.hash === MCP_AGGREGATES_HASH) return;
  window.location.hash = MCP_AGGREGATES_HASH;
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

function focusElement(el) {
  if (!el || typeof el.focus !== 'function') return;
  try {
    el.focus({ preventScroll: false });
  } catch {
    /* 忽略不可聚焦元素 */
  }
}

export function normalizeMember(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const health = item.health && typeof item.health === 'object' ? item.health : {};
  const envKeys = Array.isArray(item.envKeys)
    ? item.envKeys.filter((key) => typeof key === 'string')
    : [];
  const headerKeys = Array.isArray(item.headerKeys)
    ? item.headerKeys.filter((key) => typeof key === 'string')
    : [];
  return {
    id: num(item.id),
    aggregationId: num(item.aggregationId),
    name: typeof item.name === 'string' ? item.name : '',
    slug: typeof item.slug === 'string' ? item.slug : '',
    transport: ['stdio', 'http', 'sse', 'ws'].includes(item.transport)
      ? item.transport
      : 'stdio',
    enabled: Boolean(item.enabled),
    // 成员编辑复用资源共享编辑器，必须保留 allowPrivate；
    // 否则私网地址成员保存时会被后端 400 拒绝。
    allowPrivate: Boolean(item.allowPrivate),
    host: typeof item.host === 'string' ? item.host : '',
    envKeys,
    headerKeys,
    envCount: Number.isFinite(Number(item.envCount)) ? Number(item.envCount) : envKeys.length,
    headerCount: Number.isFinite(Number(item.headerCount))
      ? Number(item.headerCount)
      : headerKeys.length,
    toolCount: num(item.toolCount ?? health.toolCount),
    lastCheckStatus:
      typeof item.lastCheckStatus === 'string'
        ? item.lastCheckStatus
        : typeof health.status === 'string'
          ? health.status
          : '',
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
  };
}

function normalizeAggregation(raw) {
  const item = raw && typeof raw === 'object' ? raw : {};
  const health = item.health && typeof item.health === 'object' ? item.health : {};
  const members = Array.isArray(item.members) ? item.members.map(normalizeMember) : [];
  const slug = typeof item.slug === 'string' ? item.slug : '';
  return {
    id: num(item.id),
    name: typeof item.name === 'string' ? item.name : '',
    slug,
    description: typeof item.description === 'string' ? item.description : '',
    enabled: Boolean(item.enabled),
    directPath:
      typeof item.directPath === 'string' && item.directPath
        ? item.directPath
        : typeof item.path === 'string' && item.path
          ? item.path
          : `/mcp/g/${slug}`,
    serverCount: num(item.serverCount ?? members.length),
    enabledServerCount: num(
      item.enabledServerCount ?? members.filter((member) => member.enabled).length
    ),
    toolCount: num(item.toolCount ?? members.reduce((total, member) => total + member.toolCount, 0)),
    tokenCount: num(item.tokenCount),
    activeTokenCount: num(item.activeTokenCount),
    expiredTokenCount: num(item.expiredTokenCount),
    revokedTokenCount: num(item.revokedTokenCount),
    healthStatus:
      typeof item.health?.status === 'string'
        ? item.health.status
        : typeof health.status === 'string'
          ? health.status
          : 'unknown',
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
    members,
  };
}

function aggregationHealth(aggregation) {
  if (!aggregation.enabledServerCount) {
    return { label: '正常（无启用成员）', className: 'on' };
  }
  return mcpStatusInfo(aggregation.healthStatus);
}

function memberToolHint(member) {
  return member.enabled ? '' : '该成员的工具不会出现在聚合 tools/list 中。';
}

function checkTimeHtml(iso) {
  if (!iso) return '<span class="mcp-check-time">最近检查 —</span>';
  return `<span class="mcp-check-time" title="${escapeHtml(
    formatDateTime(iso) || ''
  )}">最近检查 ${escapeHtml(timeAgo(iso) || formatDateTime(iso))}</span>`;
}

/* ------------------------------------------------------------------ */
/* 聚合列表                                                            */
/* ------------------------------------------------------------------ */

function aggCardHtml(item) {
  const health = aggregationHealth(item);
  const description =
    item.description || (item.serverCount === 0 ? '空聚合，暂无 MCP' : '');
  const emptyBadge =
    item.serverCount === 0
      ? '<span class="mini-badge mcp-agg-empty-badge">空聚合</span>'
      : '';
  const disabledHint = item.enabled
    ? ''
    : `<p class="mcp-agg-endpoint-hint">聚合已停用，/mcp/g/${escapeHtml(
        item.slug
      )} 返回 403；Token 保留。</p>`;
  const healthTitle =
    item.enabledServerCount === 0 ? ' title="无启用成员"' : '';
  return `<article class="aggregate-card mcp-agg-card${
    item.enabled ? '' : ' is-disabled'
  }" data-mcp-agg-card="${item.id}" tabindex="0" role="link" aria-label="打开 MCP 聚合 ${escapeHtml(
    item.name
  )}">
    <div class="card-top">
      <span class="kind-chip kind-mcp">MCP 聚合</span>
      <div class="card-actions mcp-agg-card-actions">
        <button type="button" class="icon-btn card-copy" data-mcp-agg-copy-url data-copy-path="${escapeHtml(
          item.directPath
        )}" aria-label="复制 ${escapeHtml(item.name)} 的聚合地址">${icon('copy', 16)}</button>
        <button type="button" class="icon-btn" data-mcp-agg-edit="${
          item.id
        }" aria-label="编辑聚合 ${escapeHtml(item.name)}">${icon('pencil', 16)}</button>
        <button type="button" class="icon-btn mcp-danger" data-mcp-agg-delete="${
          item.id
        }" aria-label="删除聚合 ${escapeHtml(item.name)}">${icon('trash', 16)}</button>
      </div>
    </div>
    <h3 class="card-title">${escapeHtml(item.name)}</h3>
    <div class="card-path mcp-agg-url"><code data-mcp-agg-url>${escapeHtml(
      buildEndpointUrl(item.directPath)
    )}</code></div>
    <p class="card-desc mcp-agg-desc${
      description ? '' : ' is-empty'
    }">${escapeHtml(description || '暂无描述')}</p>
    ${disabledHint}
    <div class="card-meta mcp-agg-meta">
      <span data-mcp-agg-count>MCP ${item.serverCount}（启用 ${item.enabledServerCount}）</span>
      <span>工具 ${item.toolCount}</span>
      <span class="status-pill mcp-health ${health.className}" data-mcp-agg-health="${escapeHtml(
        item.healthStatus || 'unknown'
      )}"${healthTitle}>健康 ${health.label}</span>
    </div>
    <div class="card-foot mcp-agg-foot">
      <button type="button" class="status-btn ${
        item.enabled ? 'on' : 'off'
      }" data-mcp-agg-toggle="${item.id}" aria-pressed="${
        item.enabled
      }" aria-label="${item.enabled ? '停用' : '启用'}聚合 ${escapeHtml(item.name)}">${
        item.enabled ? '已启用' : '已停用'
      }</button>
      ${emptyBadge}
      <button type="button" class="link-btn mcp-agg-token-link" data-mcp-agg-tokens-open="${
        item.id
      }" aria-label="管理聚合 ${escapeHtml(item.name)} 的 Token">Token ${item.tokenCount} 管理</button>
      <button type="button" class="card-edit" data-mcp-agg-open="${
        item.id
      }" aria-label="打开聚合 ${escapeHtml(item.name)}">打开 ${icon(
        'arrowRight',
        13
      )}</button>
    </div>
  </article>`;
}

/*
 * 聚合配置页内嵌的 MCP 聚合网格。
 * host 是 .aggregates-grid 里的 display:contents 容器，卡片直接参与网格。
 * mode='all' 时与通用聚合并列；mode='mcp' 时仅显示 MCP 聚合。
 */
export function mountMcpAggregationGrid(
  host,
  { onSessionExpired, onCreate, onOpen, onCountChange } = {}
) {
  if (!host) {
    return { refresh: async () => {}, setMode: () => {}, destroy: () => {} };
  }
  const state = { items: [], loading: true, error: '', mode: 'all' };
  let destroyed = false;

  function notifyCount() {
    if (destroyed) return;
    onCountChange?.({
      total: state.items.length,
      loaded: !state.loading && !state.error,
      error: state.error,
    });
  }

  function emptyHtml() {
    return `<div class="empty mcp-agg-empty" data-mcp-agg-empty>
      <div class="empty-icon">${icon('layers', 26)}</div>
      <h2>还没有 MCP 聚合</h2>
      <p>聚合可以包含 0 个 MCP，先建地址、后加成员。</p>
      <div class="empty-actions">
        <button type="button" class="btn primary" data-mcp-agg-create>${icon(
          'plus',
          15
        )}新建 MCP 聚合</button>
      </div>
    </div>`;
  }

  function render() {
    if (destroyed || !host.isConnected) return;
    let html = '';
    if (state.loading) {
      html = `<div class="grid-note mcp-agg-loading" role="status" aria-busy="true">
        <span class="grid-note-icon spin">${icon('refresh', 17)}</span>
        <span class="grid-note-text"><strong>正在读取 MCP 聚合…</strong><small>与通用聚合分开加载，互不影响。</small></span>
      </div>`;
    } else if (state.error) {
      html = errorBannerHtml({
        part: 'mcpAggregations',
        title: 'MCP 聚合加载失败',
        message: state.error,
        detail: '只影响 MCP 聚合；其他聚合仍可正常使用。',
        testId: 'mcp-agg-error',
      });
    } else if (!state.items.length) {
      html = state.mode === 'mcp' ? emptyHtml() : '';
    } else {
      html = state.items.map((item) => aggCardHtml(item)).join('');
    }
    host.innerHTML = html;
    notifyCount();
  }

  async function load() {
    state.loading = true;
    state.error = '';
    render();
    try {
      const data = await api.mcpAggregations();
      if (destroyed || !host.isConnected) return;
      const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
      state.items = items.map(normalizeAggregation).filter((item) => item.id > 0);
      state.loading = false;
      render();
    } catch (err) {
      if (destroyed || !host.isConnected) return;
      state.items = [];
      state.loading = false;
      if (err && err.status === 401) {
        state.error = '';
        render();
        onSessionExpired?.();
        return;
      }
      state.error = safeErrorMessage(err, '加载失败，请稍后重试。');
      render();
    }
  }

  function findItem(id) {
    return state.items.find((item) => item.id === Number(id)) || null;
  }

  function openTokens(item) {
    openMcpTokensDialog({
      endpointType: 'aggregation',
      endpointId: item.id,
      name: item.name,
      slug: item.slug,
      builtin: false,
      onSessionExpired,
      onChanged: () => void load(),
    });
  }

  function openEditor(item) {
    openMcpAggregationEditor({
      aggregation: item,
      onSessionExpired,
      onSaved: () => void load(),
    });
  }

  async function toggleAggregation(item) {
    if (!item) return;
    const next = !item.enabled;
    const button = host.querySelector(`[data-mcp-agg-toggle="${item.id}"]`);
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    }
    try {
      const data = await api.updateMcpAggregation(item.id, { enabled: next });
      if (destroyed || !host.isConnected) return;
      const saved = data?.aggregation
        ? normalizeAggregation(data.aggregation)
        : { ...item, enabled: next };
      state.items = state.items.map((entry) => (entry.id === saved.id ? saved : entry));
      render();
      toast(next ? `已启用聚合「${saved.name}」` : `已停用聚合「${saved.name}」`, 'success');
    } catch (err) {
      if (button?.isConnected) {
        button.disabled = false;
        button.removeAttribute('aria-busy');
      }
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '状态更新失败，请稍后重试'), 'error');
    }
  }

  async function removeAggregation(item) {
    if (!item) return;
    const confirmed = await confirmDialog({
      title: `删除聚合「${item.name}」？`,
      message: `将同时删除 ${item.serverCount} 个内部 MCP、${item.tokenCount} 个 Token 与全部工具开关；/mcp/g/${item.slug} 立即返回 404。此操作不可撤销。`,
      confirmText: '删除聚合',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteMcpAggregation(item.id);
      if (destroyed || !host.isConnected) return;
      state.items = state.items.filter((entry) => entry.id !== item.id);
      render();
      toast(`已删除聚合「${item.name}」`, 'success');
    } catch (err) {
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '删除失败，请稍后重试'), 'error');
    }
  }

  function onClick(event) {
    const button = event.target?.closest?.('button');
    if (button && host.contains(button) && !button.disabled) {
      if (button.matches('[data-mcp-agg-create]')) {
        onCreate?.();
        return;
      }
      if (button.matches('[data-mcp-agg-retry], [data-retry-part="mcpAggregations"]')) {
        void load();
        return;
      }
      if (button.matches('[data-mcp-agg-copy-url]')) {
        void copyEndpointFromButton(button, { successMessage: '已复制聚合地址' });
        return;
      }
      const tokensId = Number(button.dataset.mcpAggTokensOpen || 0);
      if (tokensId) {
        const item = findItem(tokensId);
        if (item) openTokens(item);
        return;
      }
      const toggleId = Number(button.dataset.mcpAggToggle || 0);
      if (toggleId) {
        const item = findItem(toggleId);
        if (item) void toggleAggregation(item);
        return;
      }
      const editId = Number(button.dataset.mcpAggEdit || 0);
      if (editId) {
        const item = findItem(editId);
        if (item) openEditor(item);
        return;
      }
      const deleteId = Number(button.dataset.mcpAggDelete || 0);
      if (deleteId) {
        const item = findItem(deleteId);
        if (item) void removeAggregation(item);
        return;
      }
      const openId = Number(button.dataset.mcpAggOpen || 0);
      if (openId) {
        onOpen?.(openId);
        return;
      }
      return;
    }
    if (event.target?.closest?.('label, input, a')) return;
    const card = event.target?.closest?.('[data-mcp-agg-card]');
    if (!card) return;
    const item = findItem(card.dataset.mcpAggCard);
    if (item) onOpen?.(item.id);
  }

  function onKeydown(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target?.closest?.('[data-mcp-agg-card]');
    if (!card || event.target !== card) return;
    event.preventDefault();
    const item = findItem(card.dataset.mcpAggCard);
    if (item) onOpen?.(item.id);
  }

  host.addEventListener('click', onClick);
  host.addEventListener('keydown', onKeydown);
  render();
  void load();

  return {
    refresh: () => load(),
    setMode: (mode) => {
      const next = mode === 'mcp' ? 'mcp' : 'all';
      if (state.mode === next) return;
      state.mode = next;
      render();
    },
    destroy: () => {
      destroyed = true;
      host.removeEventListener('click', onClick);
      host.removeEventListener('keydown', onKeydown);
      host.innerHTML = '';
    },
  };
}

/* ------------------------------------------------------------------ */
/* 聚合编辑器                                                          */
/* ------------------------------------------------------------------ */

function aggregationEditorHtml(aggregation) {
  const isEdit = Boolean(aggregation);
  return `<form class="mcp-form" data-mcp-agg-form novalidate>
    <label class="field mcp-field">
      <span>名称</span>
      <input data-mcp-agg-field="name" type="text" maxlength="${MAX_NAME}" value="${escapeHtml(
        isEdit ? aggregation.name : ''
      )}" placeholder="例如：桌面客户端" autocomplete="off" spellcheck="false" data-autofocus>
      <small>1–${MAX_NAME} 个字符，不能为空。</small>
    </label>
    <label class="field mcp-field mcp-slug-field">
      <span>slug</span>
      <input data-mcp-agg-field="slug" type="text" maxlength="${MAX_SLUG}" value="${escapeHtml(
        isEdit ? aggregation.slug : ''
      )}" placeholder="留空由服务端按名称生成" autocomplete="off" spellcheck="false">
      <small class="mcp-slug-preview" data-mcp-agg-slug-preview></small>
      <small class="mcp-slug-warning" data-mcp-agg-slug-warning role="status" hidden></small>
    </label>
    <label class="field mcp-field">
      <span>描述</span>
      <textarea data-mcp-agg-field="description" rows="3" maxlength="${MAX_DESCRIPTION}" placeholder="可选">${escapeHtml(
        isEdit ? aggregation.description : ''
      )}</textarea>
      <small>可选，≤${MAX_DESCRIPTION} 字；仅用于自己识别，不影响服务。</small>
    </label>
    <label class="switch-row mcp-agg-enabled-field">
      <input type="checkbox" data-mcp-agg-field="enabled" ${
        !isEdit || aggregation.enabled ? 'checked' : ''
      }>
      <span>启用聚合</span>
    </label>
    <p class="mcp-note">可以先创建 0 个 MCP 的聚合；成员在详情页添加。</p>
    <p class="form-error mcp-form-error" data-mcp-agg-form-error role="alert" hidden></p>
  </form>`;
}

function markAggregationField(el, message) {
  if (!el) return;
  el.setAttribute('aria-invalid', 'true');
  const field = el.closest?.('.field') || el.parentElement;
  if (field) {
    field.classList.add('is-invalid');
    let error = field.querySelector('.mcp-field-error');
    if (!error) {
      error = document.createElement('small');
      error.className = 'mcp-field-error';
      error.setAttribute('role', 'alert');
      field.appendChild(error);
    }
    error.textContent = message;
  }
}

function clearAggregationErrors(form) {
  form.querySelectorAll('.mcp-field-error').forEach((el) => el.remove());
  form.querySelectorAll('[aria-invalid="true"]').forEach((el) => el.removeAttribute('aria-invalid'));
  form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
  const formError = form.querySelector('[data-mcp-agg-form-error]');
  if (formError) {
    formError.hidden = true;
    formError.textContent = '';
  }
}

function showAggregationFormError(form, message) {
  const formError = form.querySelector('[data-mcp-agg-form-error]');
  if (!formError) return;
  formError.textContent = message || '保存失败，请稍后重试。';
  formError.hidden = false;
}

export function openMcpAggregationEditor({ aggregation = null, onSaved, onSessionExpired } = {}) {
  const isEdit = Boolean(aggregation && aggregation.id > 0);
  const originalSlug = isEdit ? aggregation.slug : '';
  const modal = mountModal({
    title: isEdit ? '编辑 MCP 聚合' : '新建 MCP 聚合',
    width: 560,
    trapFocus: true,
    bodyHtml: aggregationEditorHtml(isEdit ? normalizeAggregation(aggregation) : null),
    footerHtml: `<button type="button" class="btn ghost" data-mcp-agg-cancel>取消</button>
      <button type="button" class="btn primary" data-mcp-agg-save>${icon('save', 15)}保存</button>`,
  });

  const form = modal.bodyEl.querySelector('[data-mcp-agg-form]');
  if (!form) return modal;
  const nameInput = form.querySelector('[data-mcp-agg-field="name"]');
  const slugInput = form.querySelector('[data-mcp-agg-field="slug"]');
  const descriptionInput = form.querySelector('[data-mcp-agg-field="description"]');
  const enabledInput = form.querySelector('[data-mcp-agg-field="enabled"]');
  const slugPreview = form.querySelector('[data-mcp-agg-slug-preview]');
  const slugWarning = form.querySelector('[data-mcp-agg-slug-warning]');
  const saveBtn = modal.footerEl?.querySelector('[data-mcp-agg-save]');
  const cancelBtn = modal.footerEl?.querySelector('[data-mcp-agg-cancel]');
  let autoSlug = !isEdit;
  let submitting = false;

  cancelBtn?.addEventListener('click', () => modal.close());

  function updateSlugPreview() {
    if (!slugPreview) return;
    const value = String(slugInput?.value || '').trim();
    slugPreview.textContent = value
      ? `聚合地址：${buildEndpointUrl(`/mcp/g/${value}`)}`
      : '聚合地址：留空由服务端按名称生成';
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
    slugWarning.textContent = `保存后旧地址 /mcp/g/${originalSlug} 立即返回 404；已有 Token 仍可用，但外部客户端需要更新地址。`;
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

  function buildPayload() {
    const payload = {
      name: nameInput ? nameInput.value.trim() : '',
      description: descriptionInput ? descriptionInput.value.trim() : '',
      enabled: enabledInput ? Boolean(enabledInput.checked) : true,
    };
    const slug = String(slugInput?.value || '').trim();
    if (slug) payload.slug = slug;
    return payload;
  }

  function validate(payload) {
    clearAggregationErrors(form);
    if (!payload.name) {
      markAggregationField(nameInput, '名称不能为空');
      focusElement(nameInput);
      return false;
    }
    if (payload.name.length > MAX_NAME) {
      markAggregationField(nameInput, `名称不能超过 ${MAX_NAME} 个字符`);
      focusElement(nameInput);
      return false;
    }
    if (payload.description.length > MAX_DESCRIPTION) {
      markAggregationField(descriptionInput, `描述不能超过 ${MAX_DESCRIPTION} 个字符`);
      focusElement(descriptionInput);
      return false;
    }
    const slug = payload.slug || '';
    if (slug) {
      if (slug === RESERVED_SLUG) {
        markAggregationField(slugInput, 'subdeck 是内置保留 slug，请换一个。');
        focusElement(slugInput);
        return false;
      }
      if (!SLUG_RE.test(slug)) {
        markAggregationField(
          slugInput,
          'slug 只能包含小写字母、数字和连字符，首尾必须是字母或数字（1–40 字符）。'
        );
        focusElement(slugInput);
        return false;
      }
    }
    return true;
  }

  function showServerError(err) {
    clearAggregationErrors(form);
    const payload = errorPayload(err) || {};
    const code = String(payload.code || '');
    let fieldEl = null;
    let fieldMessage = '';
    if (code === 'invalid_name') {
      fieldEl = nameInput;
      fieldMessage = typeof payload.message === 'string' ? payload.message : '名称格式不正确';
    } else if (code === 'invalid_slug') {
      fieldEl = slugInput;
      fieldMessage = 'slug 只能包含小写字母、数字和连字符，首尾必须是字母或数字（1–40 字符）。';
    } else if (code === 'slug_conflict') {
      fieldEl = slugInput;
      fieldMessage = '该 slug 已被使用，请换一个。';
    } else if (code === 'reserved_slug') {
      fieldEl = slugInput;
      fieldMessage = 'subdeck 是内置保留 slug，请换一个。';
    } else if (code === 'invalid_field') {
      showAggregationFormError(form, '不支持跨层关联字段。');
      return;
    }
    if (fieldEl) {
      markAggregationField(fieldEl, fieldMessage);
      focusElement(fieldEl);
    }
    if (err && err.status === 401) return;
    if (err && (err.status === 0 || err.status >= 500)) {
      showAggregationFormError(form, '保存失败，请稍后重试。');
    } else if (payload.message) {
      showAggregationFormError(form, `保存失败：${payload.message}`);
    } else {
      showAggregationFormError(form, '保存失败，请稍后重试。');
    }
  }

  async function submit() {
    if (!saveBtn || saveBtn.disabled || submitting) return;
    const payload = buildPayload();
    if (!validate(payload)) return;
    if (isEdit && payload.slug && payload.slug !== originalSlug) {
      const confirmed = await confirmDialog({
        title: '修改聚合地址？',
        message: `保存后旧地址 /mcp/g/${originalSlug} 立即返回 404；已有 Token 仍可用，但所有外部客户端都必须改成新地址。`,
        confirmText: '保存并更换地址',
        danger: true,
      });
      if (!confirmed) return;
    }
    submitting = true;
    saveBtn.disabled = true;
    saveBtn.setAttribute('aria-busy', 'true');
    saveBtn.textContent = '保存中…';
    try {
      const data = isEdit
        ? await api.updateMcpAggregation(aggregation.id, payload)
        : await api.createMcpAggregation(payload);
      const saved = normalizeAggregation(data?.aggregation || {});
      if (!modal.overlay.isConnected) return;
      submitting = false;
      modal.close();
      toast(
        isEdit ? `已保存「${saved.name || payload.name}」` : `已创建聚合「${saved.name || payload.name}」`,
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

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit();
  });
  saveBtn?.addEventListener('click', () => void submit());
  updateSlugPreview();
  updateSlugWarning();
  return modal;
}

/* ------------------------------------------------------------------ */
/* 聚合详情                                                            */
/* ------------------------------------------------------------------ */

function memberRowHtml(member, checking = false) {
  const health = mcpStatusInfo(member.lastCheckStatus);
  const lastError = String(member.lastError || '').trim();
  const errorText = lastError ? truncateText(lastError, 200) : '';
  const hint = memberToolHint(member);
  return `<article class="mcp-row mcp-agg-member${member.enabled ? '' : ' is-disabled'}" data-mcp-agg-member="${
    member.id
  }">
    <div class="mcp-row-main">
      <div class="mcp-title-row">
        <strong class="mcp-name">${escapeHtml(member.name)}</strong>
        <code class="mcp-slug">${escapeHtml(member.slug)}</code>
        <span class="mini-badge mcp-transport-badge mcp-transport-${escapeHtml(
          member.transport
        )}" data-mcp-transport="${escapeHtml(member.transport)}">${escapeHtml(
          member.transport
        )}</span>
        <span class="status-pill ${member.enabled ? 'on' : 'bad'}" data-mcp-agg-member-state="${
          member.enabled ? 'enabled' : 'disabled'
        }">${member.enabled ? '已启用' : '已停用'}</span>
        <span class="status-pill mcp-health ${health.className}" data-mcp-health="${escapeHtml(
          member.lastCheckStatus || 'unknown'
        )}">${health.label}</span>
        <span class="mcp-tool-count">工具 ${member.toolCount}</span>
      </div>
      <div class="mcp-meta">
        <span class="mcp-member-slug-note">slug ${escapeHtml(
          member.slug
        )} · 仅本聚合内唯一，不生成直连地址</span>
        ${checkTimeHtml(member.lastCheckAt)}
        ${
          errorText
            ? `<button type="button" class="link-btn mcp-error-toggle" data-mcp-error-toggle="${
                member.id
              }" aria-expanded="false">查看原因</button>`
            : ''
        }
      </div>
      ${
        hint
          ? `<p class="mcp-endpoint-hint">${escapeHtml(hint)}</p>`
          : ''
      }
      ${
        errorText
          ? `<p class="mcp-error-text" data-mcp-error-detail="${member.id}" hidden>${escapeHtml(
              errorText
            )}</p>`
          : ''
      }
    </div>
    <div class="mcp-row-side">
      <label class="switch-row mcp-toggle-row">
        <input type="checkbox" data-mcp-agg-member-toggle="${member.id}"${
          member.enabled ? ' checked' : ''
        } aria-label="启用成员 ${escapeHtml(member.name)}">
        <span>${member.enabled ? '已启用' : '已停用'}</span>
      </label>
      <div class="mcp-row-actions">
        <button type="button" class="btn small ghost mcp-check-btn" data-mcp-agg-member-check="${
          member.id
        }"${checking ? ' disabled aria-busy="true"' : ''} aria-label="检查成员 ${escapeHtml(
          member.name
        )}">${checking ? '检查中…' : '检查'}</button>
        <button type="button" class="btn small ghost" data-mcp-agg-member-edit="${
          member.id
        }" aria-label="编辑成员 ${escapeHtml(member.name)}">编辑</button>
        <button type="button" class="btn small ghost mcp-danger" data-mcp-agg-member-delete="${
          member.id
        }" aria-label="删除成员 ${escapeHtml(member.name)}">删除</button>
      </div>
    </div>
  </article>`;
}

function detailHtml(aggregation, checking = new Set()) {
  const health = aggregationHealth(aggregation);
  const disabledHint = aggregation.enabled
    ? ''
    : `<p class="mcp-agg-endpoint-hint" role="status">聚合已停用，/mcp/g/${escapeHtml(
        aggregation.slug
      )} 返回 403；Token 保留。</p>`;
  const membersHtml = aggregation.members.length
    ? `<div class="mcp-rows">${aggregation.members
        .map((member) => memberRowHtml(member, checking.has(member.id)))
        .join('')}</div>`
    : `<div class="empty mcp-agg-empty" data-mcp-agg-empty>
        <div class="empty-icon">${icon('layers', 24)}</div>
        <h2>空聚合，暂无 MCP</h2>
        <p>仍可复制地址、启用和创建 Token；添加成员后工具才会出现。</p>
        <div class="empty-actions">
          <button type="button" class="btn primary" data-mcp-agg-add-member>${icon(
            'plus',
            15
          )}添加第一个 MCP</button>
        </div>
      </div>`;
  return `<a class="mcp-back-link" href="${MCP_AGGREGATES_HASH}">${icon(
    'chevronLeft',
    16
  )}返回聚合配置</a>
  <header class="page-head mcp-agg-head">
    <div class="page-title">
      <h1><span class="kind-chip kind-mcp">MCP 聚合</span> ${escapeHtml(aggregation.name)} <span class="status-pill ${
        aggregation.enabled ? 'on' : 'bad'
      }">${aggregation.enabled ? '已启用' : '已停用'}</span></h1>
      <p><code data-mcp-agg-url>${escapeHtml(
        buildEndpointUrl(aggregation.directPath)
      )}</code>${
        aggregation.description ? ` · ${escapeHtml(aggregation.description)}` : ''
      }</p>
    </div>
    <div class="page-actions mcp-agg-actions">
      <button type="button" class="btn small ghost" data-mcp-agg-copy-url data-copy-path="${escapeHtml(
        aggregation.directPath
      )}" aria-label="复制 ${escapeHtml(aggregation.name)} 的聚合地址">${icon(
        'copy',
        15
      )}复制地址</button>
      <button type="button" class="btn small ghost" data-mcp-agg-tokens-open aria-label="管理聚合 ${escapeHtml(
        aggregation.name
      )} 的 Token">Token 管理</button>
      <button type="button" class="btn small ghost" data-mcp-agg-export aria-label="导出聚合 ${escapeHtml(
        aggregation.name
      )} 的配置">导出配置</button>
      <button type="button" class="btn small ghost" data-mcp-agg-edit aria-label="编辑聚合 ${escapeHtml(
        aggregation.name
      )}">编辑</button>
      <label class="switch-row mcp-agg-toggle">
        <input type="checkbox" data-mcp-agg-toggle${
          aggregation.enabled ? ' checked' : ''
        } aria-label="启用聚合 ${escapeHtml(aggregation.name)}">
        <span>${aggregation.enabled ? '已启用' : '已停用'}</span>
      </label>
    </div>
  </header>
  ${disabledHint}
  <div class="mcp-agg-summary" data-mcp-agg-summary>
    <span data-mcp-agg-count>MCP ${aggregation.serverCount}（启用 ${
      aggregation.enabledServerCount
    }）</span>
    <span>工具 ${aggregation.toolCount}</span>
    <span>Token ${aggregation.tokenCount}</span>
    <span class="mcp-health ${health.className}" data-mcp-agg-health="${escapeHtml(
      aggregation.healthStatus || 'unknown'
    )}">健康 ${health.label}</span>
    <p class="mcp-agg-toolnote">工具名始终为 &lt;成员 slug&gt;__&lt;工具名&gt;，调用按前缀路由。</p>
  </div>
  <section class="panel mcp-agg-members">
    <div class="panel-head">
      <h2>成员 MCP <span class="mcp-agg-member-count">${
        aggregation.serverCount
      }</span></h2>
      <div class="panel-actions">
        <button type="button" class="btn small ghost" data-mcp-agg-tools-open aria-label="配置聚合 ${escapeHtml(
          aggregation.name
        )} 的工具">配置聚合工具</button>
        <button type="button" class="btn small primary" data-mcp-agg-add-member>${icon(
          'plus',
          15
        )}添加 MCP</button>
      </div>
    </div>
    ${membersHtml}
  </section>
  <section class="mcp-danger-zone">
    <p>删除聚合会同时删除 ${aggregation.serverCount} 个成员、${
      aggregation.tokenCount
    } 个 Token 与全部工具开关，且不可撤销。</p>
    <button type="button" class="btn danger" data-mcp-agg-delete aria-label="删除聚合 ${escapeHtml(
      aggregation.name
    )}">删除聚合</button>
  </section>`;
}

function notFoundHtml() {
  return `<a class="mcp-back-link" href="${MCP_AGGREGATES_HASH}">${icon(
    'chevronLeft',
    16
  )}返回聚合配置</a>
  <div class="empty mcp-empty mcp-agg-notfound" role="alert">
    <div class="empty-icon">${icon('alert', 26)}</div>
    <h2>聚合不存在或已删除</h2>
    <p>该 MCP 聚合可能已被删除，返回列表确认。</p>
    <div class="empty-actions">
      <a class="btn ghost" href="${MCP_AGGREGATES_HASH}" data-mcp-agg-back>返回聚合配置</a>
    </div>
  </div>`;
}

function mountAggregationDetail(section, { id, onSessionExpired, onNotFound }) {
  const state = {
    aggregation: null,
    loading: true,
    error: '',
    notFound: false,
    checking: new Set(),
  };
  const aggregationId = Number(id);

  function render() {
    if (!section.isConnected) return;
    if (state.loading) {
      section.innerHTML = `<a class="mcp-back-link" href="${MCP_AGGREGATES_HASH}">${icon(
        'chevronLeft',
        16
      )}返回聚合配置</a>
      <div class="mcp-loading" role="status" aria-busy="true">
        <span class="mcp-spinner" aria-hidden="true"></span>
        <span>正在读取 MCP 聚合…</span>
      </div>`;
      return;
    }
    if (state.notFound) {
      section.innerHTML = notFoundHtml();
      return;
    }
    if (state.error || !state.aggregation) {
      section.innerHTML = `<a class="mcp-back-link" href="${MCP_AGGREGATES_HASH}">${icon(
        'chevronLeft',
        16
      )}返回聚合配置</a>
      <div class="empty mcp-empty mcp-error" role="alert">
        <div class="empty-icon">${icon('alert', 26)}</div>
        <h2>MCP 聚合加载失败</h2>
        <p>${escapeHtml(state.error || '加载失败，请稍后重试。')}</p>
        <div class="empty-actions">
          <button type="button" class="btn ghost" data-mcp-agg-retry>重试</button>
        </div>
      </div>`;
      return;
    }
    section.innerHTML = detailHtml(state.aggregation, state.checking);
    focusPendingAddMember();
  }

  function focusPendingAddMember() {
    if (!state.aggregation || pendingFocusAggregation !== state.aggregation.id) return;
    pendingFocusAggregation = 0;
    const button = section.querySelector('[data-mcp-agg-add-member]');
    focusElement(button);
  }

  async function load({ silent = false } = {}) {
    if (!silent) {
      state.loading = true;
      state.error = '';
      state.notFound = false;
      render();
    }
    try {
      const data = await api.mcpAggregation(aggregationId);
      if (!section.isConnected) return;
      const aggregation = normalizeAggregation(data?.aggregation || {});
      if (!aggregation.id) throw Object.assign(new Error('聚合不存在'), { status: 404 });
      state.aggregation = aggregation;
      state.loading = false;
      state.error = '';
      state.notFound = false;
      document.title = `${aggregation.name} · MCP 聚合 · Sub-Deck`;
      render();
    } catch (err) {
      if (!section.isConnected) return;
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      if (silent && state.aggregation) {
        toast(safeErrorMessage(err, '加载失败，请稍后重试。'), 'error');
        return;
      }
      state.loading = false;
      if (err && err.status === 404) {
        state.notFound = true;
        state.aggregation = null;
        document.title = 'MCP 聚合 · Sub-Deck';
        render();
        onNotFound?.();
        return;
      }
      state.error = safeErrorMessage(err, '加载失败，请稍后重试。');
      state.aggregation = null;
      render();
    }
  }

  function findMember(memberId) {
    const aggregation = state.aggregation;
    if (!aggregation) return null;
    return aggregation.members.find((member) => member.id === Number(memberId)) || null;
  }

  function replaceMember(saved) {
    const aggregation = state.aggregation;
    if (!aggregation || !saved) return;
    aggregation.members = aggregation.members.map((member) =>
      member.id === saved.id ? saved : member
    );
    aggregation.serverCount = aggregation.members.length;
    aggregation.enabledServerCount = aggregation.members.filter(
      (member) => member.enabled
    ).length;
    aggregation.toolCount = aggregation.members.reduce(
      (total, member) => total + member.toolCount,
      0
    );
  }

  function openTokens() {
    const aggregation = state.aggregation;
    if (!aggregation) return;
    openMcpTokensDialog({
      endpointType: 'aggregation',
      endpointId: aggregation.id,
      name: aggregation.name,
      slug: aggregation.slug,
      builtin: false,
      onSessionExpired,
      onChanged: () => void load({ silent: true }),
      onOpenTools: openTools,
    });
  }

  function openTools() {
    const aggregation = state.aggregation;
    if (!aggregation) return;
    openMcpToolsDialog({
      endpointType: 'aggregation',
      endpointId: aggregation.id,
      name: aggregation.name,
      slug: aggregation.slug,
      builtin: false,
      onSessionExpired,
      onSaved: () => void load({ silent: true }),
      onAddMember: openAddMember,
    });
  }

  function openExport() {
    const aggregation = state.aggregation;
    if (!aggregation) return;
    openMcpExportDialog({
      target: 'aggregation',
      id: aggregation.id,
      name: aggregation.name,
      slug: aggregation.slug,
      enabled: aggregation.enabled,
      directEnabled: true,
      emptyAggregation: aggregation.enabledServerCount === 0,
      onSessionExpired,
    });
  }

  function openEditAggregation() {
    const aggregation = state.aggregation;
    if (!aggregation) return;
    openMcpAggregationEditor({
      aggregation,
      onSessionExpired,
      onSaved: () => void load({ silent: true }),
    });
  }

  function openAddMember() {
    const aggregation = state.aggregation;
    if (!aggregation) return;
    openMcpEditorDialog({
      scope: 'aggregation',
      aggregationId: aggregation.id,
      aggregationName: aggregation.name,
      server: null,
      onSessionExpired,
      onSaved: () => void load({ silent: true }),
    });
  }

  function openEditMember(member) {
    const aggregation = state.aggregation;
    if (!aggregation || !member) return;
    openMcpEditorDialog({
      scope: 'aggregation',
      aggregationId: aggregation.id,
      aggregationName: aggregation.name,
      server: member,
      onSessionExpired,
      onSaved: () => void load({ silent: true }),
    });
  }

  function announceMemberCheck(member, result) {
    const httpStatus = Number(result?.httpStatus) || 0;
    const status = String(result?.status || member?.lastCheckStatus || '');
    if (status === 'on') {
      toast(`「${member.name}」正常${httpStatus ? `（HTTP ${httpStatus}）` : ''}`, 'success');
      return;
    }
    if (status === 'warn') {
      toast(`「${member.name}」检查通过但有警告${httpStatus ? `（HTTP ${httpStatus}）` : ''}`, 'warn');
      return;
    }
    const reason =
      mcpCheckFailureText(result?.errorCode) ||
      (typeof result?.error === 'string' ? result.error : '');
    toast(`「${member.name}」检查失败${reason ? `：${reason}` : ''}`, 'error');
  }

  async function checkMember(member, trigger) {
    if (!member || state.checking.has(member.id)) return;
    const hadFocus = document.activeElement === trigger;
    state.checking.add(member.id);
    render();
    try {
      const data = await api.checkMcpAggregationServer(aggregationId, member.id);
      const result = data?.result || {};
      const saved = data?.member ? normalizeMember(data.member) : null;
      if (saved) replaceMember(saved);
      state.checking.delete(member.id);
      render();
      if (hadFocus) {
        const next = section.querySelector(`[data-mcp-agg-member-check="${member.id}"]`);
        if (next && !next.disabled) focusElement(next);
      }
      announceMemberCheck({ ...member, ...(saved || {}) }, result);
      void load({ silent: true });
    } catch (err) {
      state.checking.delete(member.id);
      render();
      if (hadFocus) {
        const next = section.querySelector(`[data-mcp-agg-member-check="${member.id}"]`);
        if (next) focusElement(next);
      }
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '检查失败，请稍后重试'), 'error');
    }
  }

  async function toggleAggregation(input) {
    const aggregation = state.aggregation;
    if (!aggregation || !input) return;
    const previous = aggregation.enabled;
    const next = Boolean(input.checked);
    if (next === previous) return;
    input.disabled = true;
    input.setAttribute('aria-busy', 'true');
    try {
      const data = await api.updateMcpAggregation(aggregation.id, { enabled: next });
      const saved = data?.aggregation
        ? normalizeAggregation(data.aggregation)
        : { ...aggregation, enabled: next };
      state.aggregation = saved;
      render();
      toast(next ? `已启用聚合「${saved.name}」` : `已停用聚合「${saved.name}」`, 'success');
    } catch (err) {
      input.checked = previous;
      input.disabled = false;
      input.removeAttribute('aria-busy');
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '状态更新失败，请稍后重试'), 'error');
    }
  }

  async function toggleMember(member, input) {
    const aggregation = state.aggregation;
    if (!aggregation || !member || !input) return;
    const previous = member.enabled;
    const next = Boolean(input.checked);
    if (next === previous) return;
    input.disabled = true;
    input.setAttribute('aria-busy', 'true');
    try {
      const data = await api.updateMcpAggregationServer(aggregation.id, member.id, {
        enabled: next,
      });
      const saved = normalizeMember(data?.server || { ...member, enabled: next });
      replaceMember(saved);
      render();
      toast(next ? `已启用「${saved.name}」` : `已停用「${saved.name}」`, 'success');
      void load({ silent: true });
    } catch (err) {
      input.checked = previous;
      input.disabled = false;
      input.removeAttribute('aria-busy');
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '状态更新失败，请稍后重试'), 'error');
    }
  }

  async function deleteMember(member) {
    const aggregation = state.aggregation;
    if (!aggregation || !member) return;
    const confirmed = await confirmDialog({
      title: `从聚合中删除「${member.name}」？`,
      message:
        '该成员的工具会立即从 /mcp/g/' +
        aggregation.slug +
        ' 移除，已连接客户端会收到工具列表变化；不影响资源层或其他聚合。',
      confirmText: '删除成员',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteMcpAggregationServer(aggregation.id, member.id);
      aggregation.members = aggregation.members.filter((entry) => entry.id !== member.id);
      aggregation.serverCount = aggregation.members.length;
      aggregation.enabledServerCount = aggregation.members.filter(
        (entry) => entry.enabled
      ).length;
      aggregation.toolCount = aggregation.members.reduce(
        (total, entry) => total + entry.toolCount,
        0
      );
      state.checking.delete(member.id);
      render();
      toast(`已删除成员「${member.name}」`, 'success');
      void load({ silent: true });
    } catch (err) {
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '删除失败，请稍后重试'), 'error');
    }
  }

  async function deleteAggregation() {
    const aggregation = state.aggregation;
    if (!aggregation) return;
    const confirmed = await confirmDialog({
      title: `删除聚合「${aggregation.name}」？`,
      message: `将同时删除 ${aggregation.serverCount} 个内部 MCP、${aggregation.tokenCount} 个 Token 与全部工具开关；/mcp/g/${aggregation.slug} 立即返回 404。此操作不可撤销。`,
      confirmText: '删除聚合',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteMcpAggregation(aggregation.id);
      toast(`已删除聚合「${aggregation.name}」`, 'success');
      navigateToList();
    } catch (err) {
      if (err && err.status === 401) {
        onSessionExpired?.();
        return;
      }
      toast(safeErrorMessage(err, '删除失败，请稍后重试'), 'error');
    }
  }

  function onClick(event) {
    const button = event.target?.closest?.('button');
    if (!button || !section.contains(button) || button.disabled) return;
    if (button.matches('[data-mcp-agg-retry]')) {
      void load();
      return;
    }
    if (button.matches('[data-mcp-agg-copy-url]')) {
      void copyEndpointFromButton(button, { successMessage: '已复制聚合地址' });
      return;
    }
    if (button.matches('[data-mcp-agg-tokens-open]')) {
      openTokens();
      return;
    }
    if (button.matches('[data-mcp-agg-tools-open]')) {
      openTools();
      return;
    }
    if (button.matches('[data-mcp-agg-export]')) {
      openExport();
      return;
    }
    if (button.matches('[data-mcp-agg-edit]')) {
      openEditAggregation();
      return;
    }
    if (button.matches('[data-mcp-agg-add-member]')) {
      openAddMember();
      return;
    }
    if (button.matches('[data-mcp-agg-delete]')) {
      void deleteAggregation();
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
    const checkId = Number(button.dataset.mcpAggMemberCheck || 0);
    if (checkId) {
      const member = findMember(checkId);
      if (member) void checkMember(member, button);
      return;
    }
    const editId = Number(button.dataset.mcpAggMemberEdit || 0);
    if (editId) {
      const member = findMember(editId);
      if (member) openEditMember(member);
      return;
    }
    const deleteId = Number(button.dataset.mcpAggMemberDelete || 0);
    if (deleteId) {
      const member = findMember(deleteId);
      if (member) void deleteMember(member);
    }
  }

  function onChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    const memberId = Number(target.dataset.mcpAggMemberToggle || 0);
    if (memberId) {
      const member = findMember(memberId);
      if (member) void toggleMember(member, target);
      return;
    }
    if (target.matches('[data-mcp-agg-toggle]')) void toggleAggregation(target);
  }

  section.addEventListener('click', onClick);
  section.addEventListener('change', onChange);
  render();
  void load();

  return {
    refresh: () => load({ silent: true }),
    destroy: () => {
      section.removeEventListener('click', onClick);
      section.removeEventListener('change', onChange);
      section.innerHTML = '';
    },
  };
}

/* ------------------------------------------------------------------ */
/* 入口                                                                */
/* ------------------------------------------------------------------ */

export function mountMcpAggregationDetailSection(
  host,
  { id, onSessionExpired, onNotFound } = {}
) {
  if (!host) return { refresh: async () => {}, destroy: () => {} };
  const aggregationId = Number(id);
  const section = document.createElement('section');
  section.className = 'mcp-agg-detail';
  section.dataset.mcpAggDetail = String(aggregationId);
  section.setAttribute('aria-label', 'MCP 聚合详情');
  host.appendChild(section);

  const instance = mountAggregationDetail(section, {
    id: aggregationId,
    onSessionExpired,
    onNotFound,
  });

  return {
    refresh: () => instance.refresh?.(),
    destroy: () => {
      instance.destroy?.();
      section.remove();
    },
  };
}

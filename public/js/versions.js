/* D6 资源配置版本历史：列表、diff、恢复确认（原生 DOM，无框架） */

import {
  confirmDialog,
  escapeHtml,
  formatBytes,
  formatDateTime,
  icon,
  mountModal,
  toast,
} from './ui.js';
import { api } from './api.js';

const SOURCE_LABELS = {
  manual: '手动保存',
  sync: '自动同步',
  ai: 'AI 应用',
  restore: '版本恢复',
};

const FIELD_LABELS = {
  behavior: '规则行为',
  format: '输出格式',
  protocol: '协议',
  endpoints: '端点',
  baseUrl: '接口地址',
  model: '模型',
  auth: '鉴权方式',
  thinkingPolicy: 'thinking 策略',
  allowPrivate: '允许局域网',
  pricing: '计费',
  'ai.pricing.mode': '计费方式',
  'ai.pricing.expression': '计费表达式',
};

const BILLING_MODE_LABELS = {
  usage: '按量',
  per_request: '按次',
  expression: '表达式',
};

const KIND_LABELS = {
  rules: '规则',
  tvbox_json: 'TVBox 源',
  legado_book_source: '书源合集',
  ai_model: 'AI 模型',
  raw: '通用文件',
};

const RULE_TYPE_LABELS = {
  proxy: '代理规则',
  replace: '书源净化规则',
  toc: '书源目录规则',
};

const PAGE_SIZE = 20;
const MAX_SELECTOR_VERSIONS = 200;
const RENDER_ROW_LIMIT = 600;
const REFRESH_ERROR = '已恢复，但版本列表刷新失败';

/* 模块级：同一资源只保留一个版本弹窗；恢复 422 后本次页面会话禁用该版本。 */
const openPanels = new Map();
const invalidVersionIds = new Set();

function h(value) {
  return escapeHtml(String(value ?? ''));
}

function errorCode(err) {
  return err && err.data && err.data.error ? err.data.error.code : '';
}

function sourceLabel(source) {
  return SOURCE_LABELS[source] || String(source || '');
}

function resourceTypeLabel(resource) {
  if (!resource) return '';
  if (resource.kind === 'rules' && RULE_TYPE_LABELS[resource.ruleType]) {
    return RULE_TYPE_LABELS[resource.ruleType];
  }
  return KIND_LABELS[resource.kind] || resource.kind || '';
}

function sourceBadge(source) {
  const known = SOURCE_LABELS[source] ? `source-${source}` : '';
  const restoreIcon = source === 'restore' ? icon('refresh', 12) : '';
  return `<span class="mini-badge version-source ${known}">${restoreIcon}${h(sourceLabel(source))}</span>`;
}

function summaryObject(summary) {
  if (summary && typeof summary === 'object' && !Array.isArray(summary)) return summary;
  if (typeof summary === 'string') {
    try {
      const parsed = JSON.parse(summary);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function fieldLabels(keys) {
  return (Array.isArray(keys) ? keys : []).map((key) => FIELD_LABELS[key] || key);
}

function changedFieldsText(keys) {
  const labels = fieldLabels(keys);
  if (!labels.length) return '';
  if (labels.length <= 3) return labels.join('、');
  return `${labels.slice(0, 3).join('、')} 等 ${labels.length} 项`;
}

function summaryText(summary) {
  const value = summaryObject(summary);
  if (!value) return typeof summary === 'string' && summary.trim() ? '变更摘要不可用' : '内容已更新';
  const mode = value.mode || '';
  const lineText = () => {
    const parts = [`+${Number(value.addedLines) || 0} 行`, `−${Number(value.removedLines) || 0} 行`];
    if (value.charsDelta) {
      const delta = Number(value.charsDelta) || 0;
      parts.push(`字符 ${delta > 0 ? '+' : '−'}${Math.abs(delta)}`);
    }
    return parts.join(' / ');
  };
  const fieldsText = () => {
    const labels = changedFieldsText(value.changedFields);
    return labels ? `配置变更：${labels}` : '';
  };
  if (mode === 'initial') return '初始版本';
  if (mode === 'lines') return lineText();
  if (mode === 'items') {
    const text = `新增 ${Number(value.added) || 0} · 删除 ${Number(value.removed) || 0} · 修改 ${Number(value.modified) || 0}`;
    return value.truncated ? `${text}（按行统计）` : text;
  }
  if (mode === 'fields') return fieldsText() || '配置已更新';
  if (mode === 'mixed') {
    const parts = [lineText(), fieldsText()].filter(Boolean);
    return parts.join(' · ') || '内容已更新';
  }
  return '内容已更新';
}

function bytesDeltaText(item) {
  const delta = Number(item?.summary?.bytesDelta) || 0;
  if (!delta) return '';
  return `（${delta > 0 ? '+' : '−'}${formatBytes(Math.abs(delta))}）`;
}

function shortHash(hash) {
  return hash ? `${String(hash).slice(0, 8)}…` : '';
}

function actorText(actor) {
  return actor === 'system' ? '系统' : actor || '未知';
}

function aiFlagsBadges(item) {
  if (!item || !item.aiFlags || typeof item.aiFlags !== 'object') return '';
  const badges = [];
  if (item.aiFlags.allowPrivate) badges.push('<span class="mini-badge version-ai-flag">允许局域网</span>');
  if (item.aiFlags.requiresAuth) badges.push('<span class="mini-badge version-ai-flag">需鉴权</span>');
  return badges.join('');
}

function formatFieldValue(value, key = '') {
  if (value === null || value === undefined || value === '') return '—';
  if (key === 'ai.pricing.mode') return h(BILLING_MODE_LABELS[value] || value);
  if (typeof value === 'object') return h(JSON.stringify(value, null, 2));
  const text = String(value);
  if (key === 'ai.pricing.expression') {
    const chars = Array.from(text).length;
    const pre = `<pre class="version-field-code">${h(text)}</pre>`;
    if (chars > 600 || text.split('\n').length > 12) {
      return `<details class="version-field-details"><summary>展开完整表达式（${chars} 字符）</summary>${pre}</details>`;
    }
    return pre;
  }
  return h(text);
}

function fieldNameHtml(field) {
  const label = field.label || FIELD_LABELS[field.key] || field.key;
  if (field.key === 'ai.pricing.expression') {
    const chars = Array.from(String(field.newValue || '')).length;
    return `${h(label)}${chars ? `<span class="version-field-count">（${chars} 字符）</span>` : ''}`;
  }
  return h(label);
}

function selectorLabel(item) {
  return `#${item.versionNo} · ${formatDateTime(item.createdAt)} · ${sourceLabel(item.source)}`;
}

function renderDiffRow(row) {
  if (row.type === 'gap') {
    const text = Number(row.count) > 0 ? `… 其余 ${row.count} 行未变化 …` : '… 差异过大，其余部分未展示 …';
    return `<div class="diff-row gap"><span class="diff-no"></span><span class="diff-no"></span><span class="diff-sign"></span><span class="diff-text">${h(text)}</span></div>`;
  }
  const sign = row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' ';
  const sensitive = row.sensitive
    ? '<span class="version-sensitive-tag">敏感字段</span>'
    : '';
  return `<div class="diff-row ${row.type}"><span class="diff-no" aria-hidden="true">${row.oldNo ?? ''}</span><span class="diff-no" aria-hidden="true">${row.newNo ?? ''}</span><span class="diff-sign">${sign}</span><span class="diff-text">${h(row.text || '')}${sensitive}</span></div>`;
}

export function openVersionHistory({
  resourceId,
  getResource,
  getRevision,
  isDirty,
  reloadResource,
  onSessionExpired,
}) {
  if (!resourceId) return null;
  const existing = openPanels.get(resourceId);
  if (existing) {
    existing.focus();
    return existing;
  }

  const state = {
    resourceId,
    getResource,
    getRevision,
    isDirty,
    reloadResource,
    onSessionExpired,
    items: [],
    total: 0,
    page: 1,
    hasMore: false,
    currentVersionId: null,
    currentVersionNo: null,
    retention: null,
    note: '',
    loading: false,
    loadError: null,
    listRequest: 0,
    allVersions: null,
    allTotal: 0,
    lastFocusedDiff: null,
    listScrollTop: 0,
    diffRequest: 0,
    diffTimer: null,
    diffDefault: null,
    view: 'list',
    destroyed: false,
    topError: null,
    announced: false,
  };

  const initialResource = (() => {
    try {
      return getResource ? getResource() : {};
    } catch {
      return {};
    }
  })();
  const modal = mountModal({
    title: '版本历史',
    subtitle: [initialResource.name, resourceTypeLabel(initialResource)].filter(Boolean).join(' · '),
    width: 920,
    trapFocus: true,
    closeOnBackdrop: false,
    bodyHtml: `
      <div class="version-modal">
        <div class="version-list-view" data-list-view>
          <div class="version-toolbar">
            <div class="version-toolbar-info">
              <span class="version-resource-name" data-resource-name></span>
              <span class="version-retention" data-retention></span>
              <span class="version-total" data-total></span>
            </div>
            <button type="button" class="icon-btn" data-refresh-list aria-label="刷新版本历史" title="刷新版本历史">${icon('refresh', 16)}</button>
          </div>
          <div class="version-notice">${icon('info', 15)}<span>版本历史从本功能上线后开始记录，升级前的修改不可追溯。</span></div>
          <div class="version-dirty-note" data-dirty-note hidden>${icon('alert', 15)}<span>编辑器有未保存的修改；版本历史只包含已保存的内容。</span></div>
          <div class="version-single-note" data-single-note hidden>${icon('info', 15)}<span>至少需要两个版本才能查看差异。</span></div>
          <div class="version-top-error" data-top-error hidden></div>
          <p class="version-sr" data-version-announce aria-live="polite"></p>
          <div class="version-state" data-list-state></div>
          <ul class="version-list" data-version-list tabindex="-1" hidden></ul>
          <div class="version-more" data-more hidden></div>
          <div class="version-footnote" data-footnote></div>
        </div>
        <div class="version-diff-view" data-diff-view hidden>
          <div class="version-diff-head">
            <button type="button" class="btn ghost small" data-back-list>${icon('chevronLeft', 15)}<span>返回版本列表</span></button>
            <span class="version-diff-title">版本差异</span>
          </div>
          <div class="version-selectors">
            <label class="version-selector">
              <span>旧版本</span>
              <select data-from-select></select>
            </label>
            <span class="version-selector-arrow">${icon('arrowRight', 16)}</span>
            <label class="version-selector">
              <span>新版本</span>
              <select data-to-select></select>
            </label>
          </div>
          <div class="version-selector-note" data-selector-note role="status" hidden></div>
          <div class="version-diff-status" data-diff-status></div>
          <div class="version-diff-meta" data-diff-meta hidden></div>
          <div class="version-diff-body" data-diff-body></div>
        </div>
      </div>`,
    footerHtml: `<button type="button" class="btn ghost" data-close-modal>关闭</button>`,
    onClose: () => {
      state.destroyed = true;
      if (state.diffTimer) clearTimeout(state.diffTimer);
      if (restoreModal) {
        const pending = restoreModal;
        restoreModal = null;
        pending.close();
      }
      openPanels.delete(resourceId);
    },
  });

  const body = modal.bodyEl;
  const listView = body.querySelector('[data-list-view]');
  const diffView = body.querySelector('[data-diff-view]');
  const listEl = body.querySelector('[data-version-list]');
  const stateEl = body.querySelector('[data-list-state]');
  const moreEl = body.querySelector('[data-more]');
  const footnoteEl = body.querySelector('[data-footnote]');
  const topErrorEl = body.querySelector('[data-top-error]');
  const dirtyEl = body.querySelector('[data-dirty-note]');
  const singleNoteEl = body.querySelector('[data-single-note]');
  const announceEl = body.querySelector('[data-version-announce]');
  const toolbarTotal = body.querySelector('[data-total]');
  const retentionEl = body.querySelector('[data-retention]');
  const resourceNameEl = body.querySelector('[data-resource-name]');
  const fromSelect = body.querySelector('[data-from-select]');
  const toSelect = body.querySelector('[data-to-select]');
  const selectorNote = body.querySelector('[data-selector-note]');
  const diffStatus = body.querySelector('[data-diff-status]');
  const diffMeta = body.querySelector('[data-diff-meta]');
  const diffBody = body.querySelector('[data-diff-body]');

  let selectorNoteTimer = null;
  // 恢复确认是嵌套弹窗；关闭版本历史（含路由切换/会话失效）时一并关闭，
  // 避免旧资源的恢复确认留在新页面上并继续对旧资源发起请求。
  let restoreModal = null;

  function currentResource() {
    try {
      return state.getResource ? state.getResource() : {};
    } catch {
      return {};
    }
  }

  function currentRevision() {
    const value = Number(state.getRevision ? state.getRevision() : 0);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }

  function dirty() {
    try {
      return Boolean(state.isDirty && state.isDirty());
    } catch {
      return false;
    }
  }

  function handleExpired() {
    modal.close();
    if (state.onSessionExpired) state.onSessionExpired();
  }

  function refreshHeader() {
    const resource = currentResource();
    resourceNameEl.textContent = resource.name || '';
    const subtitle = [resource.name, resourceTypeLabel(resource)].filter(Boolean).join(' · ');
    const subtitleEl = modal.el.querySelector('.modal-heading p');
    if (subtitleEl && subtitle) subtitleEl.textContent = subtitle;
    retentionEl.textContent = state.retention
      ? `保留 ${state.retention.count} 个 / ${state.retention.days} 天`
      : '保留 50 个 / 180 天';
    toolbarTotal.textContent = state.loading
      ? '正在读取版本…'
      : state.total
        ? `共 ${state.total} 个版本`
        : '';
    dirtyEl.hidden = !dirty();
    singleNoteEl.hidden = state.total !== 1;
    footnoteEl.textContent = state.note || '版本只记录内容与 AI 连接配置；名称、启停、访问密钥、来源链接与自动更新设置不记录，恢复也不会改变它们。';
  }

  function renderLoading() {
    stateEl.hidden = false;
    listEl.hidden = true;
    stateEl.innerHTML = `
      <div class="version-loading" aria-busy="true">
        <div class="check-skeleton-row" aria-hidden="true"></div>
        <div class="check-skeleton-row" aria-hidden="true"></div>
        <div class="check-skeleton-row" aria-hidden="true"></div>
        <p class="version-loading-text">正在读取版本…</p>
      </div>`;
  }

  function renderListState() {
    if (state.loading) {
      renderLoading();
      return;
    }
    if (state.loadError) {
      const is404 = state.loadError.status === 404;
      stateEl.hidden = false;
      listEl.hidden = true;
      stateEl.innerHTML = `
        <div class="grid-note error">
          <strong>${is404 ? '资源不存在或已删除' : '版本历史加载失败'}</strong>
          <p>${h(is404 ? '' : state.loadError.message || '请稍后重试')}</p>
          <div class="panel-actions">
            ${is404 ? '<button type="button" class="btn ghost small" data-error-close>关闭</button>' : '<button type="button" class="btn secondary small" data-error-retry>重试</button>'}
          </div>
        </div>`;
      stateEl.querySelector('[data-error-retry]')?.addEventListener('click', () => loadPage(1));
      stateEl.querySelector('[data-error-close]')?.addEventListener('click', () => modal.close());
      return;
    }
    if (!state.total) {
      stateEl.hidden = false;
      listEl.hidden = true;
      stateEl.innerHTML = `
        <div class="empty check-empty-inline version-empty">
          ${icon('clock', 26)}
          <h3>暂无版本记录</h3>
          <p>暂无版本记录。版本历史从本功能上线后开始记录，升级前的修改不可追溯；此后每次内容保存都会自动生成版本。若刚保存过仍未出现版本，可能本次版本写入失败，请重试保存。</p>
          <div class="panel-actions">
            <button type="button" class="btn ghost small" data-empty-refresh>刷新</button>
            <button type="button" class="btn secondary small" data-empty-close>关闭</button>
          </div>
        </div>`;
      stateEl.querySelector('[data-empty-refresh]').addEventListener('click', () => loadPage(1));
      stateEl.querySelector('[data-empty-close]').addEventListener('click', () => modal.close());
      return;
    }
    stateEl.hidden = true;
  }

  function renderList() {
    stateEl.hidden = state.total > 0;
    listEl.hidden = !state.total;
    if (!state.total) {
      renderListState();
      renderMore();
      refreshHeader();
      return;
    }
    const oneVersion = state.total <= 1;
    listEl.innerHTML = state.items
      .map((item) => {
        const isCurrent = item.isCurrent === true;
        const invalid = invalidVersionIds.has(item.id);
        const summary = summaryText(item.summary);
        const ariaParts = [
          `版本 ${item.versionNo}`,
          formatDateTime(item.createdAt),
          sourceLabel(item.source),
          actorText(item.actor),
          formatBytes(item.contentBytes),
          isCurrent ? '当前版本' : '',
          item.restoredFromVersionNo ? `从版本 ${item.restoredFromVersionNo} 恢复` : '',
          summary,
        ].filter(Boolean);
        const diffTitle = oneVersion ? '至少需要两个版本才能查看差异' : '查看与上一版本的差异';
        return `
          <li class="version-row" ${isCurrent ? 'aria-current="true"' : ''} aria-label="${h(ariaParts.join('，'))}">
            <div class="version-no-wrap">
              <span class="version-no">#${item.versionNo}</span>
              ${isCurrent ? '<span class="version-current">当前</span>' : ''}
            </div>
            <div class="version-meta">
              <time datetime="${h(item.createdAt)}">${h(formatDateTime(item.createdAt))}</time>
              <div class="version-meta-line">
                ${sourceBadge(item.source)}
                <span class="version-actor">${h(actorText(item.actor))}</span>
                <span class="version-size">${h(formatBytes(item.contentBytes))}${h(bytesDeltaText(item))}</span>
                <span class="version-hash" title="">sha256 ${h(shortHash(item.contentHash))}</span>
              </div>
            </div>
            <div class="version-summary-wrap">
              <div class="version-summary">${h(summary)}</div>
              ${item.restoredFromVersionNo ? `<div class="version-restored">↻ 从 #${item.restoredFromVersionNo} 恢复</div>` : ''}
              <div class="version-flags">${aiFlagsBadges(item)}${invalid ? '<span class="version-invalid-badge">内容校验失败</span>' : ''}</div>
            </div>
            <div class="version-actions">
              <button type="button" class="btn small ghost" data-diff="${item.id}" ${oneVersion ? 'disabled' : ''} title="${h(diffTitle)}">查看差异</button>
              <button type="button" class="btn small secondary" data-restore="${item.id}" ${isCurrent || invalid ? 'disabled' : ''} title="${isCurrent ? '当前内容已是此版本' : invalid ? '版本内容校验失败' : '恢复此版本'}">恢复此版本</button>
            </div>
          </li>`;
      })
      .join('');

    listEl.querySelectorAll('[data-diff]').forEach((button) => {
      button.addEventListener('click', () => {
        const item = state.items.find((row) => String(row.id) === button.dataset.diff);
        if (item) openDiff(item);
      });
    });
    listEl.querySelectorAll('[data-restore]').forEach((button) => {
      button.addEventListener('click', () => {
        const item = state.items.find((row) => String(row.id) === button.dataset.restore);
        if (item) openRestore(item);
      });
    });
    renderMore();
    refreshHeader();
  }

  function renderMore() {
    if (!state.total) {
      moreEl.hidden = true;
      return;
    }
    moreEl.hidden = false;
    const loaded = state.items.length;
    const parts = [`<span class="version-loaded">已显示 ${loaded} / ${state.total}</span>`];
    if (state.hasMore) {
      parts.push(
        `<button type="button" class="btn secondary small" data-load-more>加载更多</button>`
      );
    } else {
      parts.push(`<span class="version-all">已显示全部 ${state.total} 个版本</span>`);
      const oldest = state.items.length
        ? Math.min(...state.items.map((item) => Number(item.versionNo) || 0))
        : 1;
      if (oldest > 1) parts.push('<span class="version-cleaned">更早的版本已按保留策略清理。</span>');
    }
    moreEl.innerHTML = parts.join('');
    moreEl.querySelector('[data-load-more]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.innerHTML = '<span class="agg-spinner"></span>加载中…';
      const ok = await loadPage(state.page + 1, { append: true });
      if (!ok && button.isConnected) {
        button.disabled = false;
        button.textContent = '加载更多';
      }
    });
  }

  async function loadPage(page, { append = false } = {}) {
    if (state.loading) return false;
    const requestId = ++state.listRequest;
    state.loading = true;
    if (!append) {
      state.loadError = null;
      renderListState();
    }
    refreshHeader();
    try {
      const data = await api.resourceVersions(state.resourceId, {
        page,
        pageSize: PAGE_SIZE,
      });
      if (state.destroyed || requestId !== state.listRequest) return false;
      state.items = append ? [...state.items, ...(data.items || [])] : data.items || [];
      state.page = Number(data.page) || page;
      state.total = Number(data.total) || 0;
      state.hasMore = Boolean(data.hasMore);
      state.currentVersionId = data.currentVersionId ?? null;
      state.currentVersionNo = data.currentVersionNo ?? null;
      state.retention = data.retention || state.retention;
      state.note = data.note || '';
      state.loading = false;
      state.loadError = null;
      renderList();
      announceEl.textContent = `版本历史，共 ${state.total} 个版本`;
      if (!state.announced && state.total > 0) {
        state.announced = true;
        listEl.focus({ preventScroll: true });
      }
      if (append) {
        const firstNew = listEl.querySelectorAll('[data-diff]')[state.items.length - (data.items || []).length];
        firstNew?.focus({ preventScroll: true });
      }
      return true;
    } catch (err) {
      if (state.destroyed || requestId !== state.listRequest) return false;
      state.loading = false;
      if (err.status === 401) {
        handleExpired();
        return false;
      }
      if (append) {
        renderList();
        moreEl.insertAdjacentHTML(
          'beforeend',
          '<div class="grid-note error version-more-error"><span>加载更多失败</span><button type="button" class="btn ghost small" data-more-retry>重试</button></div>'
        );
        moreEl.querySelector('[data-more-retry]').addEventListener('click', () => {
          loadPage(state.page + 1, { append: true });
        });
      } else {
        state.loadError = { status: err.status, message: err.message };
        renderListState();
        refreshHeader();
      }
      return false;
    }
  }

  function showTopError(message, actionLabel, action) {
    topErrorEl.hidden = false;
    topErrorEl.className = 'grid-note error version-top-error';
    topErrorEl.innerHTML = `<span>${h(message)}</span><button type="button" class="btn ghost small">${h(actionLabel)}</button>`;
    topErrorEl.querySelector('button').addEventListener('click', action, { once: true });
  }

  function clearTopError() {
    topErrorEl.hidden = true;
    topErrorEl.innerHTML = '';
  }

  function showSelectorNote(text, persist = false) {
    selectorNote.hidden = false;
    selectorNote.textContent = text;
    selectorNote.setAttribute('role', 'status');
    if (selectorNoteTimer) clearTimeout(selectorNoteTimer);
    if (!persist) {
      selectorNoteTimer = setTimeout(() => {
        selectorNote.hidden = true;
      }, 4000);
    }
  }

  function setView(view) {
    state.view = view;
    listView.hidden = view !== 'list';
    diffView.hidden = view !== 'diff';
    if (view === 'diff') {
      state.listScrollTop = modal.bodyEl.scrollTop || 0;
    } else {
      requestAnimationFrame(() => {
        if (modal.bodyEl.isConnected) modal.bodyEl.scrollTop = state.listScrollTop;
      });
    }
  }

  async function loadAllVersions({ force = false } = {}) {
    if (state.allVersions && !force) return state.allVersions;
    const data = await api.resourceVersions(state.resourceId, {
      page: 1,
      pageSize: MAX_SELECTOR_VERSIONS,
    });
    state.allTotal = Number(data.total) || 0;
    state.allVersions = (data.items || [])
      .slice()
      .sort((a, b) => Number(a.versionNo) - Number(b.versionNo));
    return state.allVersions;
  }

  function fillSelectors(versions) {
    const options = versions
      .map((item) => `<option value="${item.id}">${h(selectorLabel(item))}</option>`)
      .join('');
    fromSelect.innerHTML = options;
    toSelect.innerHTML = options;
  }

  function setSelectorValues(fromId, toId) {
    fromSelect.value = String(fromId);
    toSelect.value = String(toId);
  }

  function findVersion(id) {
    return (state.allVersions || []).find((item) => String(item.id) === String(id));
  }

  function defaultRangeFor(index) {
    const versions = state.allVersions || [];
    if (versions.length < 2) return null;
    if (index > 0) return { from: versions[index - 1], to: versions[index], note: '' };
    return {
      from: versions[0],
      to: versions[1],
      note: '该版本是最早版本，已与后一版本对比',
    };
  }

  async function openDiff(item) {
    try {
      setView('diff');
      diffStatus.innerHTML = '<div class="version-loading-inline"><span class="agg-spinner"></span>正在读取版本列表…</div>';
      diffMeta.hidden = true;
      diffBody.innerHTML = '';
      const versions = await loadAllVersions();
      if (state.destroyed) return;
      if (versions.length < 2) {
        diffStatus.innerHTML = '<div class="diff-empty">至少需要两个版本才能查看差异。</div>';
        return;
      }
      fillSelectors(versions);
      const index = versions.findIndex((row) => String(row.id) === String(item.id));
      const range = defaultRangeFor(Math.max(0, index));
      state.diffDefault = range;
      state.lastFocusedDiff = item.id;
      if (!range) return;
      setSelectorValues(range.from.id, range.to.id);
      if (range.note) showSelectorNote(range.note);
      if (state.allTotal > MAX_SELECTOR_VERSIONS) {
        showSelectorNote(`仅加载最近 ${MAX_SELECTOR_VERSIONS} 个版本用于对比`, true);
      }
      requestDiff(range.from.id, range.to.id, { immediate: true });
    } catch (err) {
      if (state.destroyed) return;
      if (err.status === 401) return handleExpired();
      diffStatus.innerHTML = `
        <div class="grid-note error">
          <strong>无法读取全部版本</strong>
          <p>${h(err.message || '')}</p>
          <div class="panel-actions">
            <button type="button" class="btn ghost small" data-diff-back>返回列表</button>
            <button type="button" class="btn secondary small" data-diff-retry>重试</button>
          </div>
        </div>`;
      diffStatus.querySelector('[data-diff-back]').addEventListener('click', () => setView('list'));
      diffStatus.querySelector('[data-diff-retry]').addEventListener('click', () => openDiff(item));
    }
  }

  function scheduleDiff() {
    if (state.diffTimer) clearTimeout(state.diffTimer);
    state.diffTimer = setTimeout(() => {
      const fromItem = findVersion(fromSelect.value);
      const toItem = findVersion(toSelect.value);
      if (!fromItem || !toItem) return;
      if (fromItem.versionNo === toItem.versionNo) {
        state.diffRequest += 1;
        diffMeta.hidden = true;
        diffBody.innerHTML = '';
        showSelectorNote('请选择两个不同的版本');
        diffStatus.hidden = false;
        diffStatus.innerHTML = '<div class="diff-empty">请选择两个不同的版本</div>';
        return;
      }
      if (fromItem.versionNo > toItem.versionNo) {
        setSelectorValues(toItem.id, fromItem.id);
        showSelectorNote('已按旧→新顺序调整');
        const swappedFrom = toItem;
        const swappedTo = fromItem;
        requestDiff(swappedFrom.id, swappedTo.id);
        return;
      }
      requestDiff(fromItem.id, toItem.id);
    }, 250);
  }

  async function requestDiff(fromId, toId, { immediate = false } = {}) {
    if (immediate && state.diffTimer) clearTimeout(state.diffTimer);
    const requestId = ++state.diffRequest;
    diffStatus.hidden = false;
    diffStatus.innerHTML = '<div class="version-loading-inline" aria-busy="true"><span class="agg-spinner"></span>正在计算差异…</div>';
    diffMeta.hidden = true;
    diffBody.innerHTML = '';
    try {
      const data = await api.resourceVersionDiff(state.resourceId, fromId, toId);
      if (state.destroyed || requestId !== state.diffRequest) return;
      renderDiff(data);
    } catch (err) {
      if (state.destroyed || requestId !== state.diffRequest) return;
      if (err.status === 401) return handleExpired();
      const code = errorCode(err);
      if (code === 'invalid_range') {
        diffStatus.innerHTML = '<div class="diff-empty">请选择两个不同版本，且旧版本在前</div>';
        if (state.diffDefault) {
          setSelectorValues(state.diffDefault.from.id, state.diffDefault.to.id);
        }
        return;
      }
      if (code === 'version_not_found' || err.status === 404) {
        diffStatus.innerHTML = `
          <div class="grid-note error">
            <strong>该版本不存在或已被保留策略清理</strong>
            <p>${h(err.message || '')}</p>
            <div class="panel-actions">
              <button type="button" class="btn secondary small" data-diff-refresh>返回列表并刷新</button>
            </div>
          </div>`;
        diffStatus.querySelector('[data-diff-refresh]').addEventListener('click', () => {
          setView('list');
          resetList();
        });
        return;
      }
      diffStatus.innerHTML = `
        <div class="grid-note error">
          <strong>版本差异加载失败</strong>
          <p>${h(err.message || '请稍后重试')}</p>
          <div class="panel-actions">
            <button type="button" class="btn ghost small" data-diff-back>返回列表</button>
            <button type="button" class="btn secondary small" data-diff-retry>重试</button>
          </div>
        </div>`;
      diffStatus.querySelector('[data-diff-back]').addEventListener('click', () => setView('list'));
      diffStatus.querySelector('[data-diff-retry]').addEventListener('click', () => requestDiff(fromId, toId));
    }
  }

  function renderDiff(data) {
    diffStatus.hidden = true;
    diffStatus.innerHTML = '';
    const from = data.from || {};
    const to = data.to || {};
    const counts = data.counts || {};
    const fields = Array.isArray(data.fields) ? data.fields : [];
    const lines = Array.isArray(data.lines) ? data.lines : [];
    const addedCount = Number.isFinite(Number(counts.addedLines))
      ? Number(counts.addedLines)
      : lines.filter((row) => row.type === 'add').length;
    const removedCount = Number.isFinite(Number(counts.removedLines))
      ? Number(counts.removedLines)
      : lines.filter((row) => row.type === 'del').length;
    const changedCount = Number.isFinite(Number(counts.changedFields))
      ? Number(counts.changedFields)
      : fields.length;
    diffMeta.hidden = false;
    diffMeta.innerHTML = `
      <div class="version-diff-meta-line">
        <span class="version-diff-side">#${from.versionNo} · ${h(formatDateTime(from.createdAt))}</span>
        <span class="version-diff-arrow" aria-hidden="true">→</span>
        <span class="version-diff-side">#${to.versionNo} · ${h(formatDateTime(to.createdAt))}</span>
        <span class="diff-add">+${addedCount} 行</span>
        <span class="diff-del">−${removedCount} 行</span>
        ${changedCount ? `<span>${changedCount} 处配置变更</span>` : ''}
      </div>
      <div class="version-diff-meta-sub">
        <span>${h(sourceLabel(from.source))} · ${h(actorText(from.actor))} · ${h(formatBytes(from.contentBytes))}</span>
        <span aria-hidden="true">→</span>
        <span>${h(sourceLabel(to.source))} · ${h(actorText(to.actor))} · ${h(formatBytes(to.contentBytes))}</span>
      </div>`;

    const warnings = [];
    if (lines.length > RENDER_ROW_LIMIT) {
      warnings.push({ icon: 'alert', text: '差异较大，仅展示部分内容；新增/删除计数按完整差异计算。' });
    } else if (data.truncated) {
      warnings.push({
        icon: 'alert',
        text: '差异较大，仅展示部分内容；新增/删除计数按完整差异计算。',
      });
    }
    if (Number(from.contentBytes) > 1_000_000 || Number(to.contentBytes) > 1_000_000) {
      warnings.push({ icon: 'alert', text: '内容较大，已折叠未变化行并限制渲染行数。' });
    }
    const redaction = data.redaction || {};
    const sensitiveKeys = Array.isArray(redaction.sensitiveKeys) ? redaction.sensitiveKeys : [];
    const isBookSource = currentResource().kind === 'legado_book_source';
    if (isBookSource || redaction.applied || sensitiveKeys.length || lines.some((row) => row.sensitive)) {
      warnings.push({
        icon: 'lock',
        text: '书源 header 等敏感字段已隐藏，仅显示键名与是否变更。',
      });
    }
    const hasSensitiveChange =
      lines.some((row) => row.sensitive) ||
      sensitiveKeys.some((row) => row.changed === true);
    if (hasSensitiveChange && addedCount + removedCount > 0) {
      warnings.push({
        icon: 'alert',
        text: '敏感字段已隐藏，计数按真实差异计算；显示相同不代表内容未变化。',
      });
    }

    const warningHtml = warnings
      .map(
        (warning) =>
          `<div class="version-warning">${icon(warning.icon, 15)}<span>${h(warning.text)}</span></div>`
      )
      .join('');
    const sensitiveHtml = sensitiveKeys.length
      ? `<div class="version-sensitive-list"><span class="version-sensitive-label">敏感字段：</span>${sensitiveKeys
          .map(
            (row) =>
              `<span class="version-sensitive-item">${h(row.key)}（${row.changed ? '已变更' : '未变更'}）</span>`
          )
          .join('')}</div>`
      : '';

    if (data.identical) {
      diffBody.innerHTML = `${warningHtml}<div class="diff-empty">两个版本内容一致</div>${sensitiveHtml}`;
      return;
    }

    const parts = [warningHtml, sensitiveHtml];
    if (!data.identical && fields.length && !lines.length) {
      const labels = fields
        .map((field) => field.label || FIELD_LABELS[field.key] || field.key)
        .join('、');
      parts.push(`<div class="version-diff-note">内容一致；配置变更：${h(labels)}</div>`);
    }
    if (fields.length) {
      parts.push(`
        <div class="version-field-list">
          <div class="version-section-title">配置变更（${fields.length}）</div>
          ${fields
            .map(
              (field) => `
              <div class="version-field-row${field.key === 'ai.pricing.expression' ? ' version-field-row-code' : ''}">
                <div class="version-field-name">${fieldNameHtml(field)}</div>
                <div class="version-field-cell">
                  <span class="version-field-label">旧值</span>
                  <div class="version-field-old">${formatFieldValue(field.oldValue, field.key)}</div>
                </div>
                <div class="version-field-cell">
                  <span class="version-field-label">新值</span>
                  <div class="version-field-new">${formatFieldValue(field.newValue, field.key)}</div>
                </div>
              </div>`
            )
            .join('')}
        </div>`);
    }

    if (lines.length) {
      const rows = lines.slice(0, RENDER_ROW_LIMIT);
      let limited = lines.length > RENDER_ROW_LIMIT;
      const html = rows.map(renderDiffRow).join('');
      const suffix = limited
        ? '<div class="diff-row gap"><span class="diff-no"></span><span class="diff-no"></span><span class="diff-sign"></span><span class="diff-text">… 差异过大，其余部分未展示 …</span></div>'
        : '';
      parts.push(`
        <div class="version-diff-section">
          <div class="version-section-title">内容差异</div>
          <div class="version-diff-scroll" tabindex="0" role="region" aria-label="版本差异内容，可使用方向键滚动">
            <div class="diff">${html}${suffix}</div>
          </div>
        </div>`);
    }

    if (!fields.length && !lines.length) {
      parts.push('<div class="diff-empty">没有可展示的差异</div>');
    }
    diffBody.innerHTML = parts.join('');
  }

  function resetList() {
    state.allVersions = null;
    state.allTotal = 0;
    state.items = [];
    state.total = 0;
    state.page = 1;
    state.hasMore = false;
    listEl.scrollTop = 0;
    modal.bodyEl.scrollTop = 0;
    loadPage(1);
  }

  function restoreFactsHtml(item) {
    return `
      <dl class="version-restore-facts">
        <dt>资源</dt><dd>${h(currentResource().name || '')}</dd>
        <dt>版本</dt><dd>#${item.versionNo}</dd>
        <dt>时间</dt><dd>${h(formatDateTime(item.createdAt))}</dd>
        <dt>来源</dt><dd>${h(sourceLabel(item.source))} · ${h(actorText(item.actor))}</dd>
        <dt>大小</dt><dd>${h(formatBytes(item.contentBytes))}</dd>
        <dt>摘要</dt><dd>${h(summaryText(item.summary))}</dd>
        ${item.restoredFromVersionNo ? `<dt>恢复来源</dt><dd>从 #${item.restoredFromVersionNo} 恢复</dd>` : ''}
      </dl>`;
  }

  function restoreWarnings(item) {
    const resource = currentResource();
    const warnings = [
      { icon: 'info', text: '当前内容会保留在版本历史中；恢复会生成一个新版本；公开链接不变，客户端无需修改。' },
      { icon: 'info', text: '名称、启停、访问密钥、来源链接与自动更新设置不会被恢复。' },
    ];
    if (dirty()) {
      warnings.push({ icon: 'alert', text: '当前编辑器有未保存的修改，恢复后会丢失；如需保留请先保存或复制。' });
    }
    if (resource.sourceAutoUpdate && resource.sourceUrl) {
      warnings.push({ icon: 'alert', text: '该资源开启了来源自动更新，恢复后可能在下一次自动同步被覆盖。' });
    }
    if (resource.kind === 'ai_model') {
      warnings.push({ icon: 'alert', text: 'API Key 不包含在版本中，恢复后继续使用当前密钥。' });
      const flags = item.aiFlags;
      if (flags && typeof flags === 'object') {
        if (flags.requiresAuth === true && resource.ai && resource.ai.hasKey === false) {
          warnings.push({ icon: 'alert', text: '当前没有 API Key，恢复后需重新填写才能调用。' });
        }
        if (flags.allowPrivate === true && resource.ai && resource.ai.allowPrivate === false) {
          warnings.push({ icon: 'alert', text: '该版本允许访问本机/局域网，恢复后会重新开启。' });
        }
      }
    }
    if (resource.kind === 'legado_book_source') {
      warnings.push({
        icon: 'alert',
        text: '书源 header 等敏感字段已加密保存；恢复会原样写回，但界面不会显示其内容。',
      });
    }
    return warnings;
  }

  function openRestore(item) {
    const warnings = restoreWarnings(item);
    let submitting = false;
    const confirm = mountModal({
      title: `恢复版本 #${item.versionNo}`,
      subtitle: currentResource().name || '',
      width: 520,
      trapFocus: true,
      closeOnBackdrop: false,
      bodyHtml: `
        <div class="version-restore">
          ${restoreFactsHtml(item)}
          <div class="version-warning-list">
            ${warnings
              .map(
                (warning) =>
                  `<div class="version-warning">${icon(warning.icon, 15)}<span>${h(warning.text)}</span></div>`
              )
              .join('')}
          </div>
          <div class="version-restore-error" role="alert" hidden></div>
        </div>`,
      footerHtml: `
        <button type="button" class="btn ghost" data-action="cancel" data-autofocus>取消</button>
        <button type="button" class="btn primary" data-action="restore">恢复此版本</button>`,
      beforeClose: () => !submitting,
      onClose: () => {
        if (restoreModal === confirm) restoreModal = null;
      },
    });
    restoreModal = confirm;
    const errorEl = confirm.bodyEl.querySelector('.version-restore-error');

    function showRestoreError(message) {
      errorEl.hidden = false;
      errorEl.textContent = message;
    }

    function clearRestoreError() {
      errorEl.hidden = true;
      errorEl.textContent = '';
    }

    // 初始 footer 与 renderFooter 重新渲染后的 footer 共用同一套绑定逻辑；
    // 每次 DOM 重建后只调用一次，避免同一按钮重复绑定点击事件。
    function bindFooter() {
      confirm.footerEl.querySelectorAll('button').forEach((button) => {
        const action = button.dataset.action;
        if (action === 'cancel' || action === 'close') {
          button.addEventListener('click', () => confirm.close());
        } else if (action === 'restore' || action === 'retry') {
          button.addEventListener('click', submitRestore);
        } else if (action === 'refresh-list') {
          button.addEventListener('click', () => {
            confirm.close();
            setView('list');
            resetList();
          });
        } else if (action === 'refresh-conflict') {
          button.addEventListener('click', refreshAfterConflict);
        }
      });
    }

    function renderFooter(mode) {
      const buttons = {
        idle: `
          <button type="button" class="btn ghost" data-action="cancel" data-autofocus>取消</button>
          <button type="button" class="btn primary" data-action="restore">恢复此版本</button>`,
        submitting: `
          <button type="button" class="btn ghost" disabled>取消</button>
          <button type="button" class="btn primary" disabled>恢复中…</button>`,
        refresh: `
          <button type="button" class="btn ghost" data-action="cancel">取消</button>
          <button type="button" class="btn secondary" data-action="refresh-conflict">刷新</button>`,
        refreshList: `
          <button type="button" class="btn ghost" data-action="cancel">取消</button>
          <button type="button" class="btn secondary" data-action="refresh-list">刷新列表</button>`,
        close: `<button type="button" class="btn ghost" data-action="close" data-autofocus>关闭</button>`,
        retry: `
          <button type="button" class="btn ghost" data-action="cancel">取消</button>
          <button type="button" class="btn secondary" data-action="retry">重试</button>`,
        cancel: `<button type="button" class="btn ghost" data-action="cancel" data-autofocus>取消</button>`,
      };
      confirm.footerEl.innerHTML = buttons[mode] || buttons.idle;
      bindFooter();
    }

    // footerHtml 只负责让 mountModal 创建 .modal-foot；首屏按钮必须在这里补绑定，
    // 否则“恢复此版本”在第一次交互时没有任何监听。
    bindFooter();

    async function refreshAfterConflict() {
      if (dirty()) {
        const ok = await confirmDialog({
          title: '刷新会丢弃未保存修改',
          message:
            '资源已在其他地方被修改。刷新会用服务器最新内容覆盖编辑器中的未保存修改，确定继续吗？',
          confirmText: '刷新并丢弃',
          danger: true,
        });
        if (!ok) return;
      }
      try {
        await state.reloadResource();
        submitting = false;
        confirm.close();
        setView('list');
        resetList();
        toast('已刷新，请重新确认恢复', 'info');
      } catch (err) {
        if (err.status === 401) {
          confirm.close();
          return handleExpired();
        }
        showRestoreError('刷新失败，请稍后重试');
        renderFooter('refresh');
      }
    }

    async function submitRestore() {
      if (submitting) return;
      const revision = currentRevision();
      if (revision === null) {
        showRestoreError('请求参数无效');
        renderFooter('cancel');
        return;
      }
      submitting = true;
      clearRestoreError();
      renderFooter('submitting');
      try {
        const result = await api.restoreResourceVersion(state.resourceId, item.id, {
          revision,
        });
        submitting = false;
        confirm.close();
        await handleRestoreSuccess(result, item);
      } catch (err) {
        submitting = false;
        if (err.status === 401) {
          confirm.close();
          return handleExpired();
        }
        const code = errorCode(err);
        if (code === 'version_not_found' || err.status === 404) {
          showRestoreError('该版本不存在或已被保留策略清理');
          renderFooter('refreshList');
          return;
        }
        if (code === 'no_change') {
          showRestoreError('该版本与当前内容一致，无需恢复');
          renderFooter('close');
          return;
        }
        if (code === 'revision_conflict') {
          showRestoreError('资源已在其他地方被修改，请刷新后重新操作');
          renderFooter('refresh');
          return;
        }
        if (err.status === 409) {
          showRestoreError('资源状态已变化，请刷新后重试');
          renderFooter('refresh');
          return;
        }
        if (code === 'payload_invalid' || err.status === 422) {
          invalidVersionIds.add(item.id);
          showRestoreError('版本内容校验失败，当前内容未改变');
          renderFooter('close');
          resetList();
          return;
        }
        if (code === 'restore_failed' || err.status === 500) {
          showRestoreError('恢复失败，当前内容未改变，请稍后重试');
          renderFooter('retry');
          return;
        }
        if (code === 'invalid_parameter' || err.status === 400) {
          showRestoreError(err.message || '请求参数无效');
          renderFooter('cancel');
          return;
        }
        showRestoreError(err.message || '恢复失败，当前内容未改变，请稍后重试');
        renderFooter('retry');
      }
    }
  }

  async function handleRestoreSuccess(result, item) {
    setView('list');
    let editorFailed = false;
    let listFailed = false;

    const reloadEditor = async () => {
      try {
        await state.reloadResource();
        if (!listFailed) clearTopError();
        return true;
      } catch (err) {
        if (err.status === 401) {
          handleExpired();
          return false;
        }
        editorFailed = true;
        showTopError('已恢复，但编辑器刷新失败', '重新加载', () => reloadEditor());
        return false;
      }
    };

    await reloadEditor();
    state.allVersions = null;
    state.allTotal = 0;
    state.items = [];
    state.total = 0;
    state.page = 1;
    listEl.scrollTop = 0;
    modal.bodyEl.scrollTop = 0;
    const ok = await loadPage(1);
    if (!ok) {
      listFailed = true;
      showTopError(REFRESH_ERROR, '重试', async () => {
        const loaded = await loadPage(1);
        if (loaded) {
          listFailed = false;
          if (!editorFailed) clearTopError();
        }
      });
    }
    const targetNo = item.versionNo;
    const newNo = result && result.version ? result.version.versionNo : '';
    toast(
      newNo ? `已恢复到版本 #${targetNo}，并生成新版本 #${newNo}` : '已恢复并生成新版本',
      'success',
      5200
    );
    if (result && Array.isArray(result.warnings) && result.warnings.length) {
      toast(result.warnings.join('；'), 'warn', 5200);
    }
  }

  /* 事件绑定 */
  body.querySelector('[data-refresh-list]').addEventListener('click', () => {
    clearTopError();
    loadPage(1);
  });
  // 底部“关闭”按钮由 mountModal 渲染在 .modal-foot，不在 .modal-body 内。
  modal.footerEl.querySelector('[data-close-modal]').addEventListener('click', () => modal.close());
  body.querySelector('[data-back-list]').addEventListener('click', () => {
    setView('list');
    setTimeout(() => {
      if (state.lastFocusedDiff) {
        const button = listEl.querySelector(`[data-diff="${state.lastFocusedDiff}"]`);
        if (button) button.focus({ preventScroll: true });
        else listEl.focus({ preventScroll: true });
      }
    }, 0);
  });
  fromSelect.addEventListener('change', scheduleDiff);
  toSelect.addEventListener('change', scheduleDiff);

  const controller = {
    focus: () => {
      if (modal.el.isConnected) modal.el.focus({ preventScroll: true });
    },
    refreshAfterSave: () => {
      if (state.destroyed) return;
      state.allVersions = null;
      state.allTotal = 0;
      if (state.view === 'list') {
        loadPage(1);
      } else {
        showSelectorNote('已保存，可选择新版本对比');
      }
    },
    close: () => modal.close(),
    // 路由切换会整体替换页面 DOM，旧弹窗不需要保留关闭动画；
    // 立即移除可避免旧列表在过渡期间被新页面选中/误点。
    closeImmediately: () => {
      const pendingRestore = restoreModal;
      const closing = modal.close();
      modal.overlay.remove();
      if (pendingRestore) pendingRestore.overlay.remove();
      return closing;
    },
  };
  openPanels.set(resourceId, controller);
  refreshHeader();
  loadPage(1);
  return controller;
}

/** 保存成功后由普通编辑器/AI 编辑器调用；没有打开版本弹窗时无副作用。 */
export function notifyResourceSaved(resourceId) {
  const panel = openPanels.get(Number(resourceId));
  if (panel) panel.refreshAfterSave();
}

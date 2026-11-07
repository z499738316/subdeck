import { api } from './api.js';
import {
  icon,
  escapeHtml,
  toast,
  mountModal,
  confirmDialog,
  formatBytes,
  formatDateTime,
  timeAgo,
} from './ui.js';
import { renderDiff } from './diff.js';

/*
 * W3-D1 整包配置版本历史。
 *
 * 版本快照只包含整包 config（订阅名称、规则引用、策略组与白名单设置），
 * 不含订阅 token 或聚合访问密钥；diff 文本由后端再次掩码后返回。
 */

function summaryChips(summary) {
  const changed = Array.isArray(summary?.changed) ? summary.changed : [];
  if (!changed.length) return '<span class="mini-badge">配置无变化</span>';
  return changed
    .slice(0, 5)
    .map((item) => `<span class="mini-badge">${escapeHtml(item)}</span>`)
    .join('');
}

function versionLabel(version) {
  return version ? `v${version.versionNo}` : '—';
}

export function openProfileVersionHistory({
  aggregate: initialAggregate,
  onRestore,
  onSessionExpired,
}) {
  let aggregate = initialAggregate || null;
  if (!aggregate) return null;
  const state = {
    items: [],
    total: 0,
    page: 1,
    pageSize: 50,
    hasMore: false,
    retention: null,
    note: '',
    loading: false,
    error: '',
    view: 'list',
    fromId: null,
    toId: null,
    diff: null,
    diffLoading: false,
    diffError: '',
    restoring: false,
    destroyed: false,
  };

  const modal = mountModal({
    title: '版本历史',
    subtitle: `${aggregate.name} · 整包配置`,
    width: 920,
    trapFocus: true,
    closeOnBackdrop: false,
    bodyHtml: `
      <div class="version-modal">
        <div class="version-list-view" data-list-view>
          <div class="version-toolbar">
            <div class="version-toolbar-info">
              <span class="version-resource-name">${escapeHtml(aggregate.name)}</span>
              <span class="version-retention" data-retention></span>
              <span class="version-total" data-total></span>
            </div>
            <button type="button" class="icon-btn" data-refresh aria-label="刷新版本历史" title="刷新版本历史">${icon('refresh', 16)}</button>
          </div>
          <div class="version-notice">${icon('info', 15)}<span>版本只保存整包配置快照，不含订阅 token 与访问密钥；恢复后会按当前成员重新生成。</span></div>
          <div class="version-top-error version-top-error" data-list-error hidden></div>
          <div class="version-state" data-list-state>正在读取版本…</div>
          <ul class="version-list" data-version-list hidden></ul>
          <div class="version-more" data-more hidden></div>
          <div class="version-footnote" data-footnote></div>
        </div>
        <div class="version-diff-view" data-diff-view hidden>
          <div class="version-diff-head">
            <button type="button" class="btn ghost small" data-back-list>${icon('chevronLeft', 15)}<span>返回版本列表</span></button>
            <span class="version-diff-title">版本差异</span>
          </div>
          <div class="version-selectors">
            <label class="version-selector"><span>旧版本</span><select data-from-select></select></label>
            <span class="version-selector-arrow">${icon('arrowRight', 16)}</span>
            <label class="version-selector"><span>新版本</span><select data-to-select></select></label>
          </div>
          <div class="version-diff-status" data-diff-status></div>
          <div class="version-diff-meta" data-diff-meta hidden></div>
          <div class="version-diff-body" data-diff-body></div>
        </div>
      </div>`,
    footerHtml: '<button type="button" class="btn ghost" data-close>关闭</button>',
    onClose: () => {
      state.destroyed = true;
    },
  });

  const body = modal.bodyEl;
  const listView = body.querySelector('[data-list-view]');
  const diffView = body.querySelector('[data-diff-view]');
  const listEl = body.querySelector('[data-version-list]');
  const stateEl = body.querySelector('[data-list-state]');
  const moreEl = body.querySelector('[data-more]');
  const footnoteEl = body.querySelector('[data-footnote]');
  const listErrorEl = body.querySelector('[data-list-error]');
  const retentionEl = body.querySelector('[data-retention]');
  const totalEl = body.querySelector('[data-total]');
  const diffStatusEl = body.querySelector('[data-diff-status]');
  const diffMetaEl = body.querySelector('[data-diff-meta]');
  const diffBodyEl = body.querySelector('[data-diff-body]');
  const fromSelect = body.querySelector('[data-from-select]');
  const toSelect = body.querySelector('[data-to-select]');

  const close = () => modal.close();

  const handleError = (err) => {
    if (err?.status === 401) {
      close();
      onSessionExpired?.();
      return true;
    }
    return false;
  };

  const paintList = () => {
    totalEl.textContent = state.total ? `共 ${state.total} 个版本` : '';
    if (state.retention) {
      retentionEl.textContent = `保留最近 ${state.retention.count} 个版本 / ${state.retention.days} 天`;
    }
    listErrorEl.hidden = !state.error;
    listErrorEl.innerHTML = state.error
      ? `${icon('alert', 15)}<span>${escapeHtml(state.error)}</span><button type="button" class="btn small ghost" data-retry>重试</button>`
      : '';
    if (state.loading && !state.items.length) {
      stateEl.hidden = false;
      stateEl.className = 'version-state';
      stateEl.textContent = '正在读取版本…';
      listEl.hidden = true;
      moreEl.hidden = true;
      footnoteEl.textContent = '';
      return;
    }
    if (!state.items.length) {
      stateEl.hidden = false;
      stateEl.className = 'version-state';
      stateEl.innerHTML = `<div class="empty"><div class="empty-icon">${icon('clock', 22)}</div><h3>还没有版本记录</h3><p>保存整包配置后会自动生成版本。</p></div>`;
      listEl.hidden = true;
      moreEl.hidden = true;
      footnoteEl.textContent = state.note || '';
      return;
    }
    stateEl.hidden = true;
    listEl.hidden = false;
    listEl.innerHTML = state.items
      .map((version) => {
        const badges = [
          version.isCurrent ? '<span class="mini-badge active-badge">当前</span>' : '',
          version.restoredFromVersionNo
            ? `<span class="mini-badge">恢复自 v${version.restoredFromVersionNo}</span>`
            : '',
        ].join('');
        return `<li class="version-row${version.isCurrent ? ' is-current' : ''}" data-version-id="${version.id}">
          <div class="version-main">
            <div class="version-title-row">
              <strong>v${version.versionNo}</strong>
              <span class="version-source">${escapeHtml(version.sourceLabel || '保存')}</span>
              ${badges}
            </div>
            <div class="version-meta-row">
              <span title="${escapeHtml(formatDateTime(version.createdAt))}">${escapeHtml(timeAgo(version.createdAt))}</span>
              <span>${escapeHtml(version.actor || '系统')}</span>
              <span>${formatBytes(version.contentBytes || 0)}</span>
            </div>
            <div class="version-summary">${summaryChips(version.summary)}</div>
          </div>
          <div class="version-actions">
            <button type="button" class="btn small ghost" data-diff-version="${version.id}">${icon('code', 14)}<span>差异</span></button>
            <button type="button" class="btn small ghost" data-restore-version="${version.id}" ${
              version.isCurrent ? 'disabled' : ''
            }>${icon('refresh', 14)}<span>恢复</span></button>
          </div>
        </li>`;
      })
      .join('');
    moreEl.hidden = !state.hasMore;
    moreEl.innerHTML = state.hasMore
      ? '<button type="button" class="btn ghost small" data-load-more>加载更多版本</button>'
      : '';
    footnoteEl.textContent = state.note || '';
  };

  const load = async ({ append = false } = {}) => {
    if (state.loading) return;
    state.loading = true;
    state.error = '';
    const page = append ? state.page + 1 : 1;
    if (!append) paintList();
    try {
      const result = await api.aggregateProfileVersions(aggregate.id, {
        page,
        pageSize: state.pageSize,
      });
      if (state.destroyed) return;
      state.items = append ? [...state.items, ...(result.items || [])] : result.items || [];
      state.page = result.page || page;
      state.total = Number(result.total) || 0;
      state.hasMore = Boolean(result.hasMore);
      state.retention = result.retention || null;
      state.note = result.note || '';
      paintList();
    } catch (err) {
      if (handleError(err)) return;
      state.error = err.message || '版本历史加载失败';
      paintList();
    } finally {
      state.loading = false;
    }
  };

  const paintDiffSelectors = () => {
    const options = state.items
      .map(
        (version) =>
          `<option value="${version.id}">v${version.versionNo} · ${escapeHtml(
            version.sourceLabel || '保存'
          )} · ${escapeHtml(formatDateTime(version.createdAt))}</option>`
      )
      .join('');
    fromSelect.innerHTML = options;
    toSelect.innerHTML = options;
    if (state.fromId) fromSelect.value = String(state.fromId);
    if (state.toId) toSelect.value = String(state.toId);
  };

  const loadDiff = async (fromId, toId) => {
    state.diffLoading = true;
    state.diffError = '';
    diffStatusEl.textContent = '正在比对版本…';
    diffMetaEl.hidden = true;
    diffBodyEl.innerHTML = '';
    try {
      const result = await api.aggregateProfileVersionDiff(aggregate.id, fromId, toId);
      if (state.destroyed) return;
      state.diff = result;
      if (!result.from) {
        diffStatusEl.textContent = '至少需要两个版本才能查看差异。';
        return;
      }
      const rendered = renderDiff(result.fromText || '', result.toText || '');
      diffStatusEl.textContent = result.identical
        ? '两个版本的配置一致。'
        : `配置差异：新增 ${rendered.adds} 行，删除 ${rendered.dels} 行。`;
      diffMetaEl.hidden = false;
      diffMetaEl.innerHTML = `<span>${escapeHtml(versionLabel(result.from))} ${escapeHtml(
        formatDateTime(result.from.createdAt)
      )}</span><span>${icon('arrowRight', 13)}</span><span>${escapeHtml(
        versionLabel(result.to)
      )} ${escapeHtml(formatDateTime(result.to.createdAt))}</span><span class="version-redaction">${icon(
        'lock',
        12
      )}已掩码</span>`;
      diffBodyEl.innerHTML = rendered.html;
    } catch (err) {
      if (handleError(err)) return;
      state.diffError = err.message || '版本差异加载失败';
      diffStatusEl.textContent = state.diffError;
    } finally {
      state.diffLoading = false;
    }
  };

  const openDiff = (versionId) => {
    const target = state.items.find((item) => item.id === Number(versionId));
    if (!target) return;
    const currentId = state.items.find((item) => item.isCurrent)?.id || state.items[0]?.id;
    let fromId = Number(versionId);
    let toId = currentId;
    if (fromId === toId) {
      const index = state.items.findIndex((item) => item.id === fromId);
      const previous = state.items[index + 1];
      if (previous) fromId = previous.id;
      else {
        const next = state.items[index - 1];
        if (next) toId = next.id;
      }
    }
    state.view = 'diff';
    state.fromId = fromId;
    state.toId = toId;
    listView.hidden = true;
    diffView.hidden = false;
    paintDiffSelectors();
    void loadDiff(fromId, toId);
  };

  const backToList = () => {
    state.view = 'list';
    diffView.hidden = true;
    listView.hidden = false;
    listEl.focus?.({ preventScroll: true });
  };

  const restore = async (versionId) => {
    if (state.restoring) return;
    const version = state.items.find((item) => item.id === Number(versionId));
    if (!version) return;
    const ok = await confirmDialog({
      title: `恢复 v${version.versionNo}`,
      message:
        '恢复旧版本会生成一个新版本；公开链接与访问密钥保持不变。旧版本引用的成员若已删除，恢复后需要重新选择。',
      confirmText: '恢复此版本',
      danger: true,
    });
    if (!ok) return;
    state.restoring = true;
    try {
      const result = await api.restoreAggregateProfileVersion(aggregate.id, version.id, {
        revision: aggregate.revision,
      });
      toast(`已恢复 v${version.versionNo}，生成新版本 v${result.version?.versionNo || ''}`, 'success');
      onRestore?.(result.aggregate, result);
      aggregate = result.aggregate || aggregate;
      await load();
      if (state.view === 'diff') backToList();
    } catch (err) {
      if (handleError(err)) return;
      toast(err.message || '恢复失败', 'error', 5200);
    } finally {
      state.restoring = false;
    }
  };

  body.addEventListener('click', (event) => {
    if (event.target.closest('[data-refresh]')) {
      void load();
      return;
    }
    if (event.target.closest('[data-retry]')) {
      void load();
      return;
    }
    if (event.target.closest('[data-load-more]')) {
      void load({ append: true });
      return;
    }
    if (event.target.closest('[data-back-list]')) {
      backToList();
      return;
    }
    const diffBtn = event.target.closest('[data-diff-version]');
    if (diffBtn) {
      openDiff(diffBtn.dataset.diffVersion);
      return;
    }
    const restoreBtn = event.target.closest('[data-restore-version]');
    if (restoreBtn && !restoreBtn.disabled) {
      void restore(restoreBtn.dataset.restoreVersion);
    }
  });

  fromSelect.addEventListener('change', () => {
    state.fromId = Number(fromSelect.value);
    if (state.fromId === state.toId) {
      const other = state.items.find((item) => item.id !== state.fromId);
      if (other) {
        state.toId = other.id;
        toSelect.value = String(other.id);
      }
    }
    void loadDiff(state.fromId, state.toId);
  });
  toSelect.addEventListener('change', () => {
    state.toId = Number(toSelect.value);
    if (state.fromId === state.toId) {
      const other = state.items.find((item) => item.id !== state.toId);
      if (other) {
        state.fromId = other.id;
        fromSelect.value = String(other.id);
      }
    }
    void loadDiff(state.fromId, state.toId);
  });

  modal.footerEl.querySelector('[data-close]').addEventListener('click', close);
  void load();
  return modal;
}

import { api } from './api.js';
import {
  confirmDialog,
  debounce,
  escapeHtml,
  formatBytes,
  formatDateTime,
  icon,
  mountModal,
  timeAgo,
  toast,
} from './ui.js';

/*
 * D3 书源体检看板（1.24.0）
 * 由 app.js 在「书源合集 → 书源体检」中挂载。列表筛选/分页全部走
 * 服务端；本模块只负责渲染、轮询进度、倒计时与一次性弹窗，卸载时
 * 清理全部定时器和监听。
 */

const STATUS_FILTERS = [
  ['all', '全部'],
  ['pass', '通过'],
  ['suspect', '疑似失效'],
  ['unknown', '未知'],
  ['unchecked', '未体检'],
];

const FILTER_STAT_KEYS = {
  pass: 'passed',
  suspect: 'suspect',
  unknown: 'unknown',
  unchecked: 'unchecked',
};

let active = null;

export function unmountBookSourceChecks() {
  if (!active) return;
  active.destroy();
  active = null;
}

export function applyBookSourceChecksSearch(keyword) {
  active?.setSearch(keyword || '');
}

export async function mountBookSourceChecks(root, context = {}) {
  unmountBookSourceChecks();
  const controller = createController(root, context);
  active = controller;
  await controller.load();
  return controller;
}

function fmtClock(seconds) {
  const value = Math.max(0, Math.ceil(Number(seconds) || 0));
  const mins = Math.floor(value / 60);
  const secs = value % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function elapsedText(ms) {
  const value = Math.max(0, Number(ms) || 0);
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(value < 10000 ? 1 : 0)} 秒`;
}

function stageText(stage) {
  return stage === 'l2' ? '搜索地址' : stage === 'l1' ? '站点' : '';
}

function probeLevelText(level) {
  return level === 'site_search' ? '站点+搜索' : '仅站点';
}

function countdownText(iso, prefix = '') {
  const until = Date.parse(iso);
  if (!Number.isFinite(until)) return '';
  const remain = until - Date.now();
  if (remain <= 0) return '';
  return `${prefix}${fmtClock(remain / 1000)} 后`;
}

function collectionNames(item, limit = 2) {
  const names = (item.collections || []).map((collection) => collection.name).filter(Boolean);
  if (!names.length) return '';
  const shown = names.slice(0, limit);
  return shown.join('、') + (names.length > limit ? ` 等 ${names.length} 个` : '');
}

function collectionsHtml(item, limit = 2) {
  const collections = item.collections || [];
  if (!collections.length) return '<span class="check-muted">—</span>';
  const shown = collections.slice(0, limit);
  const rest = collections.length - shown.length;
  return (
    shown
      .map(
        (collection) =>
          `<span class="mini-badge" title="${escapeHtml(collection.name)}">${escapeHtml(collection.name)}</span>`
      )
      .join('') +
    (rest > 0
      ? `<span class="mini-badge" title="${escapeHtml(collections.map((c) => c.name).join('、'))}">+${rest}</span>`
      : '')
  );
}

function statusPill(status, { disabled = false } = {}) {
  if (disabled) {
    return `<span class="status-pill">${icon('stop2', 13)}不参与</span>`;
  }
  if (status === 'pass') {
    return `<span class="status-pill on">${icon('check', 13)}通过</span>`;
  }
  if (status === 'suspect') {
    return `<span class="status-pill bad">${icon('alert', 13)}疑似失效</span>`;
  }
  if (status === 'unknown') {
    return `<span class="status-pill warn">${icon('info', 13)}未知</span>`;
  }
  return `<span class="status-pill">${icon('clock', 13)}未体检</span>`;
}

function detailStatusPill(detail) {
  if (detail.disabled) return statusPill('disabled', { disabled: true });
  if (!detail.checkedAt) return statusPill('unchecked');
  return statusPill(detail.status);
}

function createController(root, context) {
  let data = null;
  let loading = true;
  let error = '';
  let search = String(context.search || '');
  let statusFilter = 'all';
  let collectionId = 0;
  let page = 1;
  let destroyed = false;
  let requestSeq = 0;
  let listBusy = false;
  let activeRun = null;
  let pollTimer = null;
  let tickTimer = null;
  let detailModal = null;
  let detailHash = '';
  let detailData = null;
  let scopeModal = null;
  let historyModal = null;
  let dismissNote = '';
  let pollFailures = 0;

  const fail = (err) => {
    if (err?.status === 401) {
      context.onSessionExpired?.();
      return true;
    }
    return false;
  };

  const overviewParams = () => ({
    status: statusFilter,
    collectionId: collectionId || '',
    q: search.trim(),
    page,
    pageSize: 50,
  });

  const apiScopeParams = (mode, ids = []) => ({
    mode,
    resourceIds: mode === 'selected' ? ids.join(',') : '',
  });

  const currentRateLimit = () => data?.rateLimit || { limited: false };

  function progressHtml(run) {
    if (!run) return '';
    const started = Date.parse(run.startedAt) || Date.now();
    const elapsed = Math.max(0, Math.round((Date.now() - started) / 1000));
    const total = Number(run.total) || 0;
    const checked = Number(run.done ?? run.checked) || 0;
    const remaining = Math.max(0, total - checked);
    const percent = total ? Math.min(100, Math.round((checked / total) * 100)) : 0;
    return `
      <div class="bs-run-progress" id="bs-run-progress" data-bs-run-id="${escapeHtml(run.runId)}">
        <div class="bs-run-head">
          <span class="status-pill pending">${icon('refresh', 13)}体检中</span>
          <span>已完成 <strong>${checked}/${total}</strong></span>
          <span>已用 <strong data-bs-elapsed>${fmtClock(elapsed)}</strong></span>
          <span>请求 <strong>${Number(run.requestCount) || 0}</strong> 次</span>
          <span class="bs-run-spacer"></span>
          <button type="button" class="btn ghost small danger-text" data-bs-cancel-run ${run.finished ? 'disabled' : ''}>取消</button>
        </div>
        <div class="logs-meter check-flow-meter ok bs-run-meter" role="progressbar" aria-label="书源体检进度" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${checked}">
          <i style="width:${percent}%"></i>
        </div>
        <div class="bs-run-counts">
          通过 ${Number(run.passed) || 0} · 疑似 ${Number(run.suspect) || 0} · 未知 ${Number(run.unknown) || 0} · 剩余 ${remaining}
          ${remaining > 0 ? '<small class="check-muted">本次最多 200 条，剩余稍后可继续</small>' : ''}
        </div>
        <p class="check-muted bs-run-note">列表将在体检完成后刷新；可随时取消，不会删除或停用书源。</p>
        <p class="bs-run-status" data-bs-run-status role="status"></p>
      </div>`;
  }

  function autoPillHtml() {
    const enabled = Boolean(data?.summary?.autoEnabled);
    const hours = Number(data?.summary?.autoIntervalHours) || 24;
    return `<span class="status-pill ${enabled ? 'on' : ''}">${icon('clock', 13)}${enabled ? `自动体检 · 每 ${hours} 小时` : '自动体检已关闭'}</span>`;
  }

  function summaryCardHtml() {
    const summary = data.summary || {};
    const chip = (label, value, tone, title) =>
      `<span class="check-chip ${tone}" title="${escapeHtml(title)}"><strong>${Number(value) || 0}</strong><small>${label}</small></span>`;
    const lastChecked = summary.lastCheckedAt
      ? `上次体检 ${escapeHtml(timeAgo(summary.lastCheckedAt))}`
      : '尚未体检';
    const meta = [
      `可体检 ${Number(summary.probeableTotal) || 0} 条`,
      `${Number(summary.enabledCollections) || 0} 个启用合集`,
      lastChecked,
    ];
    if (summary.expired) meta.push(`${summary.expired} 条结果已过期`);
    if (summary.parseErrorCount) meta.push(`${summary.parseErrorCount} 个合集内容无法解析`);
    if (summary.disabledSources) meta.push(`${summary.disabledSources} 条已停用书源不参与`);
    const limited = currentRateLimit().limited;
    const runDisabled = Boolean(activeRun) || limited;
    const runLabel = activeRun
      ? `体检中 ${Number(activeRun.done) || 0}/${Number(activeRun.total) || 0}`
      : limited
        ? `${countdownText(currentRateLimit().nextAllowedAt)}可体检`
        : '体检';
    const runTitle = activeRun
      ? '已有体检批次在运行'
      : limited
        ? '手动体检每 5 分钟只能发起一次'
        : '';
    return `
      <section class="panel check-overview bs-overview">
        <div class="panel-head">
          <div class="panel-icon">${icon('book', 18)}</div>
          <div class="panel-heading">
            <h2>书源体检</h2>
            <p>只检查站点与搜索地址能否连通；通过不代表内容可用。</p>
          </div>
          ${autoPillHtml()}
        </div>
        <div class="check-overview-body">
          <div class="check-summary">
            ${chip('通过', summary.passed, 'ok', '网络可达；不代表搜索、目录、正文规则可用')}
            ${chip('疑似失效', summary.suspect, summary.suspect ? 'bad' : '', 'DNS/连接/TLS 失败、404/410/5xx 或明确挑战')}
            ${chip('未知', summary.unknown, summary.unknown ? 'warn' : '', '登录/验证码、429、来源不明等拿不准的情况')}
            ${chip('未体检', summary.unchecked, '', '尚未体检或结果已超过 30 天')}
          </div>
          <div class="check-overview-meta">${meta.map((item) => `<span>${escapeHtml(item)}</span>`).join('<span class="bs-meta-dot">·</span>')}</div>
          <div class="check-overview-actions">
            <button type="button" class="btn primary" data-bs-run ${runDisabled ? 'disabled' : ''} title="${escapeHtml(runTitle)}">
              ${icon('shield', 15)}<span data-bs-run-label>${escapeHtml(runLabel)}</span>
            </button>
            <button type="button" class="btn ghost" data-bs-create-aggregate>${icon('link', 15)}创建网络可达订阅</button>
            <button type="button" class="btn ghost" data-bs-settings>${icon('settings', 15)}体检设置</button>
          </div>
        </div>
        ${activeRun ? progressHtml(activeRun) : ''}
        <p class="check-disclaimer">
          通过只代表网络可达，不代表搜索/目录/正文规则可用；本功能不会自动删除或停用书源。
          <button type="button" class="link-btn" data-bs-edit-collection>去编辑合集</button>
          <button type="button" class="link-btn" data-bs-aggregates>打开聚合配置</button>
        </p>
      </section>`;
  }

  function runNote(run) {
    const total = Number(run.total) || 0;
    const checked = Number(run.checked) || 0;
    const skipped = (run.skippedResources || []).length;
    if (run.cancelled) return `已取消：完成 ${checked}/${total} 条；未开始条目不覆盖旧结果。`;
    if (run.timedOut) return `已到 5 分钟上限：完成 ${checked}/${total} 条；未开始条目不写入结果。`;
    if (run.interrupted) return `服务重启导致批次中断：完成 ${checked}/${total} 条；未开始条目不覆盖旧结果。`;
    if (Number(run.notStarted) > 0) {
      return `完成 ${checked}/${total} 条；${run.notStarted} 条未开始${skipped ? `；${skipped} 个合集内容无法解析，已跳过` : ''}。`;
    }
    return '';
  }

  function noticesHtml() {
    const summary = data.summary || {};
    const notes = [];
    const last = summary.lastFinishedRun;
    if (!activeRun && last) {
      const text = runNote(last);
      if (text && dismissNote !== last.runId) {
        notes.push(`
          <div class="grid-note warn-note" role="status">
            <span class="grid-note-icon">${icon('info', 17)}</span>
            <span class="grid-note-text"><strong>${escapeHtml(text)}</strong><small>未开始的条目不会写入结果，也不会覆盖上一次结论。</small></span>
            <button type="button" class="btn small ghost" data-bs-history>查看历史</button>
            <button type="button" class="icon-btn" data-bs-dismiss-note="${escapeHtml(last.runId)}" aria-label="关闭提示">${icon('x', 15)}</button>
          </div>`);
      }
    }
    const resolved = (Number(summary.passed) || 0) + (Number(summary.suspect) || 0);
    if (
      !activeRun &&
      summary.suspect > 0 &&
      resolved > 0 &&
      (Number(summary.passed) || 0) + (Number(summary.unknown) || 0) + (Number(summary.unchecked) || 0) === 0
    ) {
      notes.push(`
        <div class="grid-note error" role="status">
          <span class="grid-note-icon">${icon('alert', 17)}</span>
          <span class="grid-note-text"><strong>当前范围内所有已体检书源均为疑似失效</strong><small>系统不会自动删除或停用书源，请人工确认后再处理。</small></span>
          <button type="button" class="btn small ghost" data-bs-edit-collection>去编辑合集</button>
          <button type="button" class="btn small ghost" data-bs-aggregates>打开聚合配置</button>
        </div>`);
    }
    if (!activeRun && currentRateLimit().limited && dismissNote !== 'rate-limit') {
      notes.push(`
        <div class="grid-note" role="status">
          <span class="grid-note-icon">${icon('clock', 17)}</span>
          <span class="grid-note-text"><strong>手动体检限频中</strong><small data-bs-rate-note>每 5 分钟只能发起一次，${countdownText(currentRateLimit().nextAllowedAt)}后可再次发起。</small></span>
        </div>`);
    }
    if (!activeRun && !summary.lastCheckedAt && !summary.lastRun && summary.probeableTotal > 0) {
      notes.push(`
        <div class="grid-note" role="status">
          <span class="grid-note-icon">${icon('info', 17)}</span>
          <span class="grid-note-text"><strong>尚未体检。体检不会修改书源，可随时取消。</strong><small>默认只检查站点首页；有搜索地址时会额外探测一次。</small></span>
          <button type="button" class="btn small ghost" data-bs-run>开始体检</button>
        </div>`);
    }
    return notes.slice(0, 2).join('');
  }

  function filterCount(status) {
    const summary = data.summary || {};
    if (status === 'all') {
      return (Number(summary.sourceTotal) || 0) + (Number(summary.disabledSources) || 0);
    }
    return Number(summary[FILTER_STAT_KEYS[status]]) || 0;
  }

  function filtersHtml() {
    const summary = data.summary || {};
    const statusButtons = STATUS_FILTERS.map(
      ([key, label]) => `<button type="button" class="rule-subfilter-btn ${statusFilter === key ? 'active' : ''}" data-bs-status="${key}" aria-pressed="${statusFilter === key}">${label}<span>${filterCount(key)}</span></button>`
    ).join('');
    const collectionOptions = [
      `<option value="0" ${collectionId ? '' : 'selected'}>全部合集</option>`,
      ...(data.collections || []).map(
        (collection) =>
          `<option value="${collection.id}" ${collectionId === collection.id ? 'selected' : ''}>${escapeHtml(collection.name)}${collection.enabled ? '' : '（已停用）'}</option>`
      ),
    ].join('');
    const hasFilter = statusFilter !== 'all' || collectionId || search.trim();
    return `
      <div class="bs-filters">
        <div class="bs-status-filter" role="group" aria-label="按体检状态筛选">${statusButtons}</div>
        <label class="bs-collection-filter">
          <span>合集</span>
          <select data-bs-collection aria-label="按合集筛选">${collectionOptions}</select>
        </label>
        ${hasFilter ? `<button type="button" class="link-btn bs-clear-filter" data-bs-clear>清除筛选</button>` : ''}
        <span class="bs-filter-summary">共 ${Number(data.total) || 0} 条 · 本页 ${(data.items || []).length} 条</span>
      </div>`;
  }

  function recheckButtonHtml(item) {
    if (item.disabled) {
      return `<button type="button" class="btn ghost small bs-recheck" disabled>已停用</button>`;
    }
    if (activeRun) {
      return `<button type="button" class="btn ghost small bs-recheck" disabled title="体检进行中，完成后可复检">体检中</button>`;
    }
    if (item.singleLimited) {
      return `<button type="button" class="btn ghost small bs-recheck" disabled data-bs-single-until="${escapeHtml(item.singleCheckNextAllowedAt)}" title="同一地址 5 分钟内只能复检一次">${countdownText(item.singleCheckNextAllowedAt) || '限频中'}复检</button>`;
    }
    return `<button type="button" class="btn ghost small bs-recheck" data-bs-recheck="${escapeHtml(item.hash)}" title="立即复检该书源">${icon('refresh', 13)}复检</button>`;
  }

  function rowHtml(item) {
    const stale = item.expired
      ? `<span class="mini-badge warn-badge" title="超过 30 天；导出时按未知保留，不排除">结果已过期</span>`
      : '';
    const level =
      !item.disabled && item.checkedAt
        ? `<span class="mini-badge">${probeLevelText(item.probeLevel)}</span>`
        : '';
    const reason = item.disabled
      ? '—'
      : item.reasonLabel
        ? `${escapeHtml(item.reasonLabel)}${item.stage ? `<small class="bs-reason-stage">${escapeHtml(stageText(item.stage))}</small>` : ''}`
        : item.status === 'pass'
          ? '—'
          : '<span class="check-muted">—</span>';
    const reasonTitle = item.reasonCode
      ? `原因码：${item.reasonCode}${item.stage ? ` · 阶段：${stageText(item.stage)}` : ''}`
      : '';
    const time = item.checkedAt
      ? `<span title="${escapeHtml(formatDateTime(item.checkedAt))}">${escapeHtml(timeAgo(item.checkedAt))}</span> ${stale}`
      : '<span class="check-muted">—</span>';
    return `
      <tr class="bs-row ${item.disabled ? 'is-disabled' : ''}" data-bs-row="${escapeHtml(item.hash)}">
        <td data-label="书源">
          <button type="button" class="bs-name" data-bs-detail="${escapeHtml(item.hash)}" data-bs-name="${escapeHtml(item.name)}" data-bs-host="${escapeHtml(item.host || '')}">${escapeHtml(item.name)}</button>
          ${item.disabled ? '<span class="mini-badge">已停用</span>' : ''}
        </td>
        <td data-label="Host"><span class="bs-host" title="${escapeHtml(item.host || '')}">${escapeHtml(item.host || '—')}</span></td>
        <td data-label="合集"><div class="bs-collections">${collectionsHtml(item)}</div></td>
        <td data-label="状态"><div class="bs-status-cell">${statusPill(item.status, { disabled: item.disabled })}${level}</div></td>
        <td data-label="原因" title="${escapeHtml(reasonTitle)}">${reason}</td>
        <td data-label="最近体检">${time}</td>
        <td data-label="操作">${recheckButtonHtml(item)}</td>
      </tr>`;
  }

  function emptyListHtml() {
    const summary = data.summary || {};
    const hasAny = (Number(summary.sourceTotal) || 0) + (Number(summary.disabledSources) || 0) > 0;
    if (hasAny && (statusFilter !== 'all' || search.trim())) {
      return `<div class="empty check-empty-inline">
        <div class="empty-icon">${icon('search', 24)}</div>
        <h2>没有匹配的书源</h2>
        <p>换个关键词，或清除状态/合集筛选。</p>
        <div class="empty-actions"><button type="button" class="btn ghost" data-bs-clear>清除筛选</button></div>
      </div>`;
    }
    const firstCollection = (data.collections || [])[0];
    return `<div class="empty check-empty-inline">
      <div class="empty-icon">${icon('book', 24)}</div>
      <h2>合集里还没有书源</h2>
      <p>先导入或创建书源，再回来体检；本功能不会修改合集内容。</p>
      <div class="empty-actions">
        ${firstCollection ? `<button type="button" class="btn ghost" data-bs-edit-collection="${firstCollection.id}">去编辑合集</button>` : ''}
        <button type="button" class="btn primary" data-bs-create-book-source>${icon('plus', 15)}新建书源合集</button>
      </div>
    </div>`;
  }

  function pagerHtml() {
    if (!Number(data.total)) return '';
    const pageCount = Math.max(1, Number(data.pageCount) || 1);
    const current = Math.min(pageCount, Math.max(1, Number(data.page) || 1));
    return `
      <footer class="logs-pager bs-pager">
        <span>共 ${Number(data.total) || 0} 条 · 本页 ${(data.items || []).length} 条</span>
        <div class="logs-pager-actions">
          <button type="button" class="btn ghost small" data-bs-page="${current - 1}" ${current <= 1 ? 'disabled' : ''}>上一页</button>
          <span class="logs-page-info">第 ${current}/${pageCount} 页</span>
          <button type="button" class="btn ghost small" data-bs-page="${current + 1}" ${current >= pageCount ? 'disabled' : ''}>下一页</button>
        </div>
      </footer>`;
  }

  function listPanelHtml() {
    const items = data.items || [];
    return `
      <section class="panel bs-list-panel" id="bs-list-panel">
        <div class="panel-head">
          <div class="panel-icon">${icon('list', 18)}</div>
          <div class="panel-heading">
            <h2>书源列表</h2>
            <p>只显示 host 与判定结果；不会展示完整地址、搜索词或请求头。</p>
          </div>
          <button type="button" class="btn ghost small" data-bs-history>${icon('clock', 14)}体检历史</button>
        </div>
        <div class="panel-body bs-list-body" ${listBusy ? 'aria-busy="true"' : ''}>
          ${filtersHtml()}
          ${items.length ? `
            <div class="bs-table-wrap">
              <table class="bs-table" aria-label="书源体检列表">
                <thead><tr>
                  <th scope="col">书源</th><th scope="col">Host</th><th scope="col">合集</th><th scope="col">状态</th><th scope="col">原因</th><th scope="col">最近体检</th><th scope="col">操作</th>
                </tr></thead>
                <tbody>${items.map(rowHtml).join('')}</tbody>
              </table>
            </div>
            ${pagerHtml()}` : emptyListHtml()}
          ${listBusy ? '<p class="bs-list-busy check-muted">加载中…</p>' : ''}
        </div>
      </section>`;
  }

  function boardHtml() {
    if (!data) {
      if (loading) {
        return `<div class="check-board bs-board">
          <section class="panel check-overview"><div class="check-skeleton"></div></section>
          <div class="check-skeleton-row"></div><div class="check-skeleton-row"></div><div class="check-skeleton-row"></div>
        </div>`;
      }
      return `<div class="check-board bs-board"><div class="empty">
        <div class="empty-icon">${icon('alert', 26)}</div>
        <h2>无法读取书源体检</h2>
        <p>${escapeHtml(error || '请稍后重试')}</p>
        <div class="empty-actions"><button type="button" class="btn primary" data-bs-retry>${icon('refresh', 16)}重试</button></div>
      </div></div>`;
    }
    if (!(data.collections || []).length) {
      return `<div class="check-board bs-board"><div class="empty">
        <div class="empty-icon">${icon('book', 26)}</div>
        <h2>还没有书源合集</h2>
        <p>先新建或导入书源合集，才能进行网络可达性体检。</p>
        <div class="empty-actions">
          <button type="button" class="btn ghost" data-bs-create-book-source>${icon('plus', 16)}新建书源合集</button>
          <button type="button" class="btn primary" data-bs-list>${icon('book', 16)}查看书源合集</button>
        </div>
      </div></div>`;
    }
    return `<div class="check-board bs-board">
      ${summaryCardHtml()}
      ${error ? `<div class="grid-note error"><span class="grid-note-icon">${icon('alert', 17)}</span><span class="grid-note-text"><strong>刷新失败</strong><small>${escapeHtml(error)}</small></span><button type="button" class="btn small ghost" data-bs-retry>重试</button></div>` : ''}
      ${noticesHtml()}
      ${listPanelHtml()}
    </div>`;
  }

  function render() {
    if (destroyed || !root.isConnected) return;
    root.innerHTML = boardHtml();
    paintRunState();
  }

  function paintRunState() {
    const label = root.querySelector('[data-bs-run-label]');
    const button = root.querySelector('[data-bs-run]');
    if (!label || !button) return;
    if (activeRun) {
      label.textContent = `体检中 ${Number(activeRun.done) || 0}/${Number(activeRun.total) || 0}`;
      button.disabled = true;
      return;
    }
    const limit = currentRateLimit();
    if (limit.limited) {
      label.textContent = `${fmtClock(limit.retryAfterSeconds)} 后可体检`;
      button.disabled = true;
    } else {
      label.textContent = '体检';
      button.disabled = false;
    }
  }

  function patchProgress() {
    const box = root.querySelector('#bs-run-progress');
    if (!box) return;
    if (!activeRun) {
      render();
      return;
    }
    const holder = document.createElement('div');
    holder.innerHTML = progressHtml(activeRun);
    box.replaceWith(holder.firstElementChild);
  }

  async function load({ silent = false } = {}) {
    const seq = ++requestSeq;
    if (!silent || !data) {
      loading = true;
      if (!data) render();
    } else {
      listBusy = true;
      const summary = root.querySelector('.bs-filter-summary');
      if (summary) summary.textContent = '加载中…';
      const panel = root.querySelector('#bs-list-panel');
      if (panel) panel.setAttribute('aria-busy', 'true');
    }
    try {
      const next = await api.bookSourceChecks(overviewParams());
      if (destroyed || seq !== requestSeq) return;
      data = next;
      activeRun = next.activeRun || null;
      error = '';
      loading = false;
      listBusy = false;
      render();
      if (activeRun) schedulePoll();
    } catch (err) {
      if (fail(err)) return;
      if (destroyed || seq !== requestSeq) return;
      error = err.message || '无法读取书源体检';
      loading = false;
      listBusy = false;
      if (!data) render();
      else {
        render();
        toast(error, 'error', 5200);
      }
    }
  }

  function setSearch(keyword) {
    search = String(keyword || '');
    page = 1;
    debouncedReload();
  }

  const debouncedReload = debounce(() => load({ silent: true }), 300);

  function clearFilters() {
    statusFilter = 'all';
    collectionId = 0;
    search = '';
    page = 1;
    context.onClearSearch?.();
    load({ silent: true });
  }

  function scrollToList() {
    requestAnimationFrame(() => {
      root.querySelector('#bs-list-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  async function cancelRun(button) {
    if (!activeRun) return;
    const ok = await confirmDialog({
      title: '取消本次书源体检？',
      message:
        '已开始但未完成的条目会记为「未知 / 已取消」；尚未开始的条目不写入结果，也不覆盖上一次结论。取消不会返还 5 分钟批次限频。',
      confirmText: '取消体检',
      cancelText: '继续体检',
      danger: true,
    });
    if (!ok || !activeRun) return;
    if (button) {
      button.disabled = true;
      button.textContent = '正在取消…';
    }
    try {
      await api.cancelBookSourceCheckRun(activeRun.runId);
      const status = root.querySelector('[data-bs-run-status]');
      if (status) status.textContent = '已请求取消，正在停止…';
      schedulePoll();
    } catch (err) {
      if (fail(err)) return;
      toast(err.message || '取消失败', 'error');
      if (button?.isConnected) {
        button.disabled = false;
        button.textContent = '取消';
      }
    }
  }

  async function onRunFinished(run) {
    clearTimeout(pollTimer);
    pollFailures = 0;
    activeRun = null;
    if (run.cancelled) toast('体检已取消，未开始的条目未写入结果', 'warn', 4200);
    else if (run.timedOut) toast('已到 5 分钟上限，未开始的条目未写入结果', 'warn', 5200);
    else toast(`体检完成：通过 ${Number(run.passed) || 0}，疑似失效 ${Number(run.suspect) || 0}，未知 ${Number(run.unknown) || 0}`, run.suspect ? 'warn' : 'success', 4200);
    await load({ silent: true });
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (!activeRun || activeRun.finished || destroyed) return;
    pollTimer = setTimeout(async () => {
      if (destroyed || !activeRun) return;
      try {
        const { run } = await api.bookSourceCheckRun(activeRun.runId);
        if (destroyed) return;
        pollFailures = 0;
        activeRun = run;
        if (data) data.activeRun = run.finished ? null : run;
        if (run.finished) {
          await onRunFinished(run);
          return;
        }
        patchProgress();
        paintRunState();
        schedulePoll();
      } catch (err) {
        if (fail(err)) return;
        if (err.status === 404) {
          activeRun = null;
          toast('批次已中断或不存在', 'warn');
          load({ silent: true });
          return;
        }
        pollFailures += 1;
        const status = root.querySelector('[data-bs-run-status]');
        if (status && pollFailures >= 2) status.textContent = '进度更新失败，正在重试…';
        schedulePoll();
      }
    }, 1500);
  }

  async function recheck(hash, button) {
    if (!hash || button?.disabled) return;
    const original = button.innerHTML;
    button.disabled = true;
    button.textContent = '复检中…';
    try {
      const result = await api.recheckBookSource(hash);
      if (destroyed) return;
      toast(
        `复检完成：${result.statusLabel || result.check?.statusLabel || '未知'}`,
        result.check?.status === 'pass' ? 'success' : result.check?.status === 'suspect' ? 'warn' : 'info'
      );
      await load({ silent: true });
      if (detailHash === hash && detailModal) await loadDetail(hash);
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 409) toast('体检批次进行中，请稍后再试', 'warn');
      else if (err.status === 429) {
        const retry = Number(err.data?.error?.retryAfterSeconds) || 0;
        toast(`该地址限频中，${fmtClock(retry)} 后可再试`, 'warn');
        await load({ silent: true });
      } else if (err.status === 404) {
        toast('书源已不存在，列表已刷新', 'warn');
        await load({ silent: true });
      } else {
        toast(err.message || '复检失败', 'error');
        if (button.isConnected) {
          button.disabled = false;
          button.innerHTML = original;
        }
      }
    }
  }

  function detailHtml(detail) {
    const item = detail;
    const history = detail.history || [];
    const stale = item.expired
      ? '<span class="mini-badge warn-badge" title="超过 30 天；导出时按未知保留，不排除">结果已过期</span>'
      : '';
    const level = item.checkedAt && !item.disabled ? `<span class="mini-badge">${probeLevelText(item.probeLevel)}</span>` : '';
    const triggerLabel = item.trigger === 'single' ? '单条复检' : item.trigger === 'auto' ? '自动体检' : item.trigger ? '批次体检' : '';
    const reasonText = item.disabled
      ? '该书源已停用，不参与体检'
      : !item.checkedAt
        ? '尚未体检'
        : item.reasonLabel || (item.status === 'pass' ? '网络可达' : '未知');
    const l1 = Number(item.httpStatusL1) || 0;
    const l2 = Number(item.httpStatusL2) || 0;
    return `
      <div class="check-detail bs-detail">
        <div class="check-detail-head">
          ${detailStatusPill(item)}
          ${level}
          ${stale}
          ${triggerLabel ? `<span class="mini-badge">${triggerLabel}</span>` : ''}
        </div>
        <p class="check-detail-host">${escapeHtml(item.host || '—')}</p>
        ${item.l2Host && item.l2Host !== item.host ? `<p class="check-detail-host">搜索 host：${escapeHtml(item.l2Host)}</p>` : ''}
        ${
          item.disabled
            ? `<div class="grid-note"><span class="grid-note-icon">${icon('info', 16)}</span><span class="grid-note-text"><strong>该书源已停用，不参与体检</strong><small>启用后会重新出现在可体检范围中。</small></span></div>`
            : ''
        }
        <div class="check-detail-block">
          <div class="check-detail-row"><span>原因</span><strong>${escapeHtml(reasonText)}</strong></div>
          <small class="check-muted">${item.reasonCode ? `原因码：${escapeHtml(item.reasonCode)}` : '—'}${item.stage ? ` · 阶段：${escapeHtml(stageText(item.stage))}` : ''}</small>
        </div>
        <div class="check-detail-tiles">
          <div><span>最近体检</span><strong title="${escapeHtml(formatDateTime(item.checkedAt))}">${item.checkedAt ? escapeHtml(timeAgo(item.checkedAt)) : '—'}</strong></div>
          <div><span>耗时</span><strong>${item.checkedAt ? elapsedText(item.elapsedMs) : '—'}</strong></div>
          <div><span>读取</span><strong>${item.checkedAt ? `${formatBytes(item.bodyBytes)}${item.truncated ? '（已截断 2 MB）' : ''}` : '—'}</strong></div>
        </div>
        <div class="check-detail-tiles bs-detail-tiles">
          <div><span>站点 HTTP</span><strong>${l1 || '未执行'}</strong></div>
          <div><span>搜索 HTTP</span><strong>${l2 || '未执行'}</strong></div>
          <div><span>尝试 / 重定向</span><strong>L1×${Number(item.attemptsL1) || 0} · L2×${Number(item.attemptsL2) || 0} · ${Number(item.redirects) || 0} 次</strong></div>
        </div>
        <div class="check-detail-block">
          <div class="check-detail-row"><span>合集</span><strong>${collectionsHtml(item, 4) || '—'}</strong></div>
        </div>
        <p class="check-disclaimer">通过只代表网络可达，不代表搜索/目录/正文规则可用；不会自动删除或停用书源。</p>
        <h3 class="check-detail-subtitle">最近 10 次</h3>
        <div class="check-history bs-detail-history">
          ${
            history.length
              ? history
                  .map(
                    (row) => `<div class="check-history-row">
                      <span class="check-muted" title="${escapeHtml(formatDateTime(row.checkedAt))}">${escapeHtml(formatDateTime(row.checkedAt))}</span>
                      ${statusPill(row.status)}
                      <span>${escapeHtml(row.reasonLabel || (row.status === 'pass' ? '网络可达' : '未知'))}</span>
                      <span class="mini-badge">${probeLevelText(row.probeLevel)}</span>
                      <span class="check-muted">${Number(row.elapsedMs) ? elapsedText(row.elapsedMs) : '—'}</span>
                      ${row.trigger === 'single' ? '<span class="check-muted">单条</span>' : ''}
                    </div>`
                  )
                  .join('')
              : '<p class="check-muted">还没有更早的记录。</p>'
          }
        </div>
        <p class="check-detail-note">只发起受限网络请求，不执行书源 JS，不发送 Cookie、Authorization 或其他请求头。</p>
      </div>`;
  }

  function paintDetailAction(detail) {
    const button = detailModal?.footerEl?.querySelector('[data-bs-detail-recheck]');
    if (!button) return;
    if (detail?.disabled) {
      button.disabled = true;
      button.textContent = '已停用';
      button.removeAttribute('data-bs-single-until');
      return;
    }
    if (activeRun) {
      button.disabled = true;
      button.textContent = '体检中';
      button.title = '体检进行中，完成后可复检';
      button.removeAttribute('data-bs-single-until');
      return;
    }
    const limit = detail?.singleRateLimit || {};
    if (limit.limited) {
      button.disabled = true;
      button.dataset.bsSingleUntil = limit.nextAllowedAt || '';
      button.textContent = `${fmtClock(limit.retryAfterSeconds)} 后复检`;
      button.title = '同一地址 5 分钟内只能复检一次';
      return;
    }
    button.disabled = false;
    button.innerHTML = `${icon('refresh', 15)}复检`;
    button.title = '立即复检该书源';
    button.removeAttribute('data-bs-single-until');
  }

  async function loadDetail(hash) {
    if (!detailModal) return;
    try {
      const detail = await api.bookSourceCheck(hash);
      if (destroyed || detailHash !== hash || !detailModal) return;
      detailData = detail;
      detailModal.bodyEl.innerHTML = detailHtml(detail);
      paintDetailAction(detail);
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 404) {
        detailModal.close();
        toast('书源已不存在，列表已刷新', 'warn');
        load({ silent: true });
        return;
      }
      if (detailModal) {
        detailModal.bodyEl.innerHTML = `<div class="grid-note error"><span class="grid-note-icon">${icon('alert', 17)}</span><span class="grid-note-text"><strong>无法读取体检详情</strong><small>${escapeHtml(err.message || '请求失败')}</small></span><button type="button" class="btn small ghost" data-bs-detail-retry>重试</button></div>`;
        detailModal.bodyEl.querySelector('[data-bs-detail-retry]')?.addEventListener('click', () => loadDetail(hash));
      }
    }
  }

  function openDetail(hash, name, host) {
    if (!hash) return;
    detailHash = hash;
    detailData = null;
    const modal = mountModal({
      title: name || '书源体检详情',
      subtitle: host || '',
      drawer: true,
      width: 560,
      bodyHtml: `<div class="empty check-detail-loading"><div class="empty-icon">${icon('refresh', 24)}</div><h2>正在读取体检详情…</h2></div>`,
      footerHtml: `<button type="button" class="btn ghost" data-bs-detail-close>关闭</button><button type="button" class="btn primary" data-bs-detail-recheck disabled>${icon('refresh', 15)}复检</button>`,
      onClose: () => {
        if (detailModal === modal) {
          detailModal = null;
          detailHash = '';
          detailData = null;
        }
      },
    });
    detailModal = modal;
    modal.footerEl.querySelector('[data-bs-detail-close]').addEventListener('click', () => modal.close());
    modal.footerEl.querySelector('[data-bs-detail-recheck]').addEventListener('click', () => {
      if (detailHash) recheck(detailHash, modal.footerEl.querySelector('[data-bs-detail-recheck]'));
    });
    void loadDetail(hash);
  }

  function openHistory() {
    const modal = mountModal({
      title: '体检历史',
      subtitle: '最近 10 次批次；取消/超时/中断的批次也会保留。',
      width: 760,
      bodyHtml: `<div class="check-skeleton-row"></div><div class="check-skeleton-row"></div><div class="check-skeleton-row"></div>`,
      footerHtml: `<button type="button" class="btn ghost" data-bs-history-close>关闭</button>`,
      onClose: () => {
        if (historyModal === modal) historyModal = null;
      },
    });
    historyModal = modal;
    modal.footerEl.querySelector('[data-bs-history-close]').addEventListener('click', () => modal.close());
    const body = modal.bodyEl;
    const loadHistory = async () => {
      body.innerHTML = '<div class="check-skeleton-row"></div><div class="check-skeleton-row"></div><div class="check-skeleton-row"></div>';
      try {
        const result = await api.bookSourceCheckRuns(10);
        if (!modal.el.isConnected) return;
        const items = result.items || [];
        if (!items.length) {
          body.innerHTML = `<div class="empty check-empty-inline">
            <div class="empty-icon">${icon('clock', 24)}</div>
            <h2>还没有体检批次</h2>
            <p>完成一次体检后会显示在这里。</p>
            <div class="empty-actions"><button type="button" class="btn primary" data-bs-history-start>${icon('shield', 15)}开始体检</button></div>
          </div>`;
          body.querySelector('[data-bs-history-start]')?.addEventListener('click', () => {
            modal.close();
            openScope();
          });
          return;
        }
        body.innerHTML = `<div class="bs-history-list">${items.map(historyRowHtml).join('')}</div>`;
      } catch (err) {
        if (fail(err)) return;
        body.innerHTML = `<div class="grid-note error"><span class="grid-note-icon">${icon('alert', 17)}</span><span class="grid-note-text"><strong>无法读取体检历史</strong><small>${escapeHtml(err.message || '请求失败')}</small></span><button type="button" class="btn small ghost" data-bs-history-retry>重试</button></div>`;
        body.querySelector('[data-bs-history-retry]')?.addEventListener('click', loadHistory);
      }
    };
    void loadHistory();
  }

  function historyRowHtml(run) {
    const names = (run.scopeNames || []).filter(Boolean);
    const scope = run.scopeMode === 'all'
      ? '全部启用中的合集'
      : names.length
        ? names.slice(0, 2).join('、') + (names.length > 2 ? ` 等 ${names.length} 个` : '')
        : '指定合集';
    const resultText = `总数 ${Number(run.total) || 0} · 通过 ${Number(run.passed) || 0} · 疑似 ${Number(run.suspect) || 0} · 未知 ${Number(run.unknown) || 0} · 未开始 ${Number(run.notStarted) || 0}`;
    return `<div class="bs-history-row ${run.cancelled || run.timedOut || run.interrupted ? 'is-abnormal' : ''}">
      <div class="bs-history-head">
        <strong>${escapeHtml(formatDateTime(run.startedAt))}</strong>
        <span class="check-muted">${escapeHtml(timeAgo(run.startedAt))}</span>
        <span class="mini-badge">${run.trigger === 'auto' ? '自动' : '手动'}</span>
        <span class="status-pill ${run.cancelled || run.timedOut || run.interrupted ? 'warn' : run.notStarted > 0 ? 'warn' : 'on'}">${escapeHtml(run.statusLabel || '已完成')}</span>
      </div>
      <div class="bs-history-scope" title="${escapeHtml(names.join('、'))}">${escapeHtml(scope)}</div>
      <div class="bs-history-counts">${escapeHtml(resultText)}</div>
      <div class="bs-history-meta">
        <span>耗时 ${run.durationMs ? elapsedText(run.durationMs) : '—'}</span>
        <span>请求 ${Number(run.requestCount) || 0} 次</span>
        ${(run.skippedResources || []).length ? `<span>跳过 ${(run.skippedResources || []).length} 个合集</span>` : ''}
      </div>
    </div>`;
  }

  function openScope() {
    if (activeRun) {
      toast('已有体检批次在运行，请等待完成或先取消', 'warn');
      return;
    }
    let mode = collectionId ? 'selected' : 'all';
    const selected = new Set(collectionId ? [collectionId] : []);
    let estimate = null;
    let estimateError = '';
    let estimating = true;
    let starting = false;
    let catalog = new Map();
    let estimateSeq = 0;
    let closed = false;
    let debounceTimer = null;

    const modal = mountModal({
      title: '开始书源体检',
      subtitle: '只会发起受限网络请求，不执行书源 JS，不修改任何书源。',
      width: 640,
      bodyHtml: `
        <div class="kind-picker rule-type-kinds bs-scope-modes" role="radiogroup" aria-label="体检范围">
          <button type="button" class="kind-option ${mode === 'all' ? 'active' : ''}" data-bs-scope-mode="all" role="radio" aria-checked="${mode === 'all'}">
            <span class="kind-option-icon kind-book">${icon('layers', 19)}</span>
            <span class="kind-option-text"><strong>全部启用中的合集</strong><small>自动包含全部启用中的书源合集。</small></span>
            <span class="kind-check">${icon('check', 15)}</span>
          </button>
          <button type="button" class="kind-option ${mode === 'selected' ? 'active' : ''}" data-bs-scope-mode="selected" role="radio" aria-checked="${mode === 'selected'}">
            <span class="kind-option-icon kind-book">${icon('list', 19)}</span>
            <span class="kind-option-text"><strong>指定合集</strong><small>可手动包含已停用的合集。</small></span>
            <span class="kind-check">${icon('check', 15)}</span>
          </button>
        </div>
        <div class="bs-scope-collections" id="bs-scope-collections"></div>
        <div class="bs-scope-estimate" id="bs-scope-estimate"><span class="check-muted">正在统计…</span></div>
        <div class="advanced-box bs-scope-limits">
          <p><strong>固定限制</strong></p>
          <p>单次 200 条 / 800 请求；并发 4；同域 1 次/秒；单请求 10 秒；单书源 30 秒；批次最长 5 分钟；可取消。</p>
          <p>手动批次每 5 分钟只能发起一次；开始后立即计入限频。</p>
        </div>
        <p class="form-error" id="bs-scope-error" hidden></p>`,
      footerHtml: `<button type="button" class="btn ghost" data-bs-scope-cancel>取消</button><button type="button" class="btn primary" data-bs-scope-start>开始体检</button>`,
      onClose: () => {
        closed = true;
        clearTimeout(debounceTimer);
        if (scopeModal === modal) scopeModal = null;
      },
    });
    scopeModal = modal;
    const body = modal.bodyEl;
    const errorEl = body.querySelector('#bs-scope-error');
    const startBtn = modal.footerEl.querySelector('[data-bs-scope-start]');
    const collectionsEl = body.querySelector('#bs-scope-collections');
    const estimateEl = body.querySelector('#bs-scope-estimate');

    const showError = (message) => {
      errorEl.hidden = false;
      errorEl.textContent = message;
    };
    const clearError = () => {
      errorEl.hidden = true;
      errorEl.textContent = '';
    };

    const paintModes = () => {
      body.querySelectorAll('[data-bs-scope-mode]').forEach((button) => {
        const active = button.dataset.bsScopeMode === mode;
        button.classList.toggle('active', active);
        button.setAttribute('aria-checked', String(active));
      });
      collectionsEl.hidden = mode !== 'selected';
    };

    const categoryFor = (collection) => {
      const extra = catalog.get(collection.id);
      return {
        id: collection.id,
        name: collection.name,
        enabled: collection.enabled,
        sourceCount: extra?.sourceCount ?? 0,
        parseError: Boolean(extra?.parseError) || Boolean((data.summary.parseErrors || []).some((item) => item.id === collection.id)),
      };
    };

    const paintCollections = () => {
      if (mode !== 'selected') {
        collectionsEl.innerHTML = '';
        return;
      }
      collectionsEl.innerHTML = `
        <div class="bs-scope-list-head">
          <strong>指定合集</strong>
          <button type="button" class="link-btn" data-bs-scope-enabled>全选已启用</button>
        </div>
        <div class="pick-list bs-scope-list">
          ${(data.collections || [])
            .map((raw) => {
              const collection = categoryFor(raw);
              const checked = selected.has(collection.id);
              return `<label class="pick-row ${checked ? 'selected' : ''} ${collection.parseError ? 'is-disabled' : ''}">
                <input type="checkbox" data-bs-scope-collection="${collection.id}" ${checked ? 'checked' : ''} ${collection.parseError ? 'disabled' : ''}>
                <span class="bs-scope-main">
                  <strong>${escapeHtml(collection.name)}</strong>
                  <small>${collection.parseError ? '内容无法解析，已跳过' : `${collection.sourceCount} 个书源`}</small>
                </span>
                ${collection.enabled ? '' : '<span class="mini-badge">已停用</span>'}
              </label>`;
            })
            .join('')}
        </div>`;
    };

    const scopeIds = () => (mode === 'selected' ? [...selected] : []);

    const paintEstimate = () => {
      if (!estimate && estimateError) {
        estimateEl.innerHTML = `<span class="warn-text">${escapeHtml(estimateError)}</span> <button type="button" class="link-btn" data-bs-scope-retry>重试</button>`;
        startBtn.disabled = starting;
        return;
      }
      if (estimating && !estimate) {
        estimateEl.innerHTML = '<span class="check-muted">正在统计…</span>';
        return;
      }
      if (!estimate) return;
      const total = Number(estimate.total) || 0;
      const remaining = Number(estimate.remaining) || 0;
      const warnings = [];
      if (!total) warnings.push('所选合集没有可体检的书源，请调整范围。');
      if (remaining > 0) warnings.push(`本次将体检最久未检查的 200 条，剩余 ${remaining} 条；5 分钟后可再次发起。`);
      if (estimate.rateLimit?.limited) {
        warnings.push(`手动体检限频中，${countdownText(estimate.rateLimit.nextAllowedAt)}后可再次发起。`);
      }
      if (estimate.activeRun) warnings.push('已有体检批次在运行，请等待完成或先取消。');
      if (estimate.parseErrorCount) warnings.push(`${estimate.parseErrorCount} 个合集内容无法解析，已跳过。`);
      if (estimate.disabledSources) warnings.push(`${estimate.disabledSources} 条已停用书源不参与。`);
      estimateEl.innerHTML = `
        <div class="bs-estimate-main">预计 <strong>${total}</strong> 条唯一书源（去重后）</div>
        ${warnings.map((warning) => `<div class="agg-warning-box">${icon('info', 14)}<span>${escapeHtml(warning)}</span></div>`).join('')}`;
      startBtn.disabled = starting || total === 0 || Boolean(estimate.rateLimit?.limited) || Boolean(estimate.activeRun);
      startBtn.title = total === 0 ? '所选合集没有可体检的书源' : estimate.rateLimit?.limited ? '手动体检限频中' : estimate.activeRun ? '已有体检批次在运行' : '';
    };

    const refreshEstimate = async () => {
      clearTimeout(debounceTimer);
      if (mode === 'selected' && !selected.size) {
        estimate = { total: 0, remaining: 0, rateLimit: currentRateLimit(), activeRun };
        estimateError = '';
        estimating = false;
        paintEstimate();
        return;
      }
      estimating = true;
      estimateError = '';
      paintEstimate();
      const seq = ++estimateSeq;
      try {
        const result = await api.estimateBookSourceCheck(apiScopeParams(mode, scopeIds()));
        if (closed || seq !== estimateSeq) return;
        estimate = result;
        estimating = false;
        paintEstimate();
      } catch (err) {
        if (fail(err)) return;
        if (closed || seq !== estimateSeq) return;
        estimate = null;
        estimating = false;
        estimateError = '无法预估，仍可开始';
        paintEstimate();
        startBtn.disabled = starting;
      }
    };

    const scheduleEstimate = () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(refreshEstimate, 300);
    };

    body.querySelectorAll('[data-bs-scope-mode]').forEach((button) => {
      button.addEventListener('click', () => {
        const next = button.dataset.bsScopeMode;
        if (next === mode) return;
        mode = next;
        if (mode === 'selected' && collectionId) selected.add(collectionId);
        clearError();
        paintModes();
        paintCollections();
        refreshEstimate();
      });
    });

    collectionsEl.addEventListener('change', (event) => {
      const checkbox = event.target.closest('[data-bs-scope-collection]');
      if (!checkbox) return;
      const id = Number(checkbox.dataset.bsScopeCollection);
      if (checkbox.checked) selected.add(id);
      else selected.delete(id);
      checkbox.closest('.pick-row')?.classList.toggle('selected', checkbox.checked);
      scheduleEstimate();
    });
    collectionsEl.addEventListener('click', (event) => {
      if (event.target.closest('[data-bs-scope-enabled]')) {
        for (const raw of data.collections || []) {
          if (!raw.enabled) continue;
          const collection = categoryFor(raw);
          if (!collection.parseError) selected.add(collection.id);
        }
        paintCollections();
        refreshEstimate();
        return;
      }
      if (event.target.closest('[data-bs-scope-retry]')) refreshEstimate();
    });

    modal.footerEl.querySelector('[data-bs-scope-cancel]').addEventListener('click', () => modal.close());
    startBtn.addEventListener('click', async () => {
      if (starting || startBtn.disabled) return;
      clearError();
      starting = true;
      const label = startBtn.textContent;
      startBtn.textContent = '正在创建批次…';
      startBtn.disabled = true;
      try {
        const { run } = await api.startBookSourceCheckRun({
          mode,
          resourceIds: mode === 'selected' ? [...selected] : [],
        });
        if (destroyed) return;
        modal.close();
        toast('体检已开始', 'success');
        activeRun = run;
        if (data) data.activeRun = run;
        render();
        schedulePoll();
        scrollToList();
      } catch (err) {
        if (fail(err)) return;
        starting = false;
        startBtn.textContent = label;
        startBtn.disabled = false;
        if (err.status === 409) showError('已有体检批次在运行，请等待完成或先取消。');
        else if (err.status === 429) {
          const retry = Number(err.data?.error?.retryAfterSeconds) || 0;
          showError(`手动体检限频中，${fmtClock(retry)} 后可再次发起。`);
          await refreshEstimate();
        } else if (err.status === 400) showError(err.message || '所选范围没有可体检的书源。');
        else showError(err.message || '无法发起体检');
      }
    });

    paintModes();
    paintCollections();
    refreshEstimate();
    void api
      .estimateBookSourceCheck(
        apiScopeParams('selected', (data.collections || []).map((collection) => collection.id))
      )
      .then((result) => {
        if (closed) return;
        catalog = new Map((result.collections || []).map((collection) => [collection.id, collection]));
        paintCollections();
      })
      .catch(() => {});
  }

  function tick() {
    if (destroyed) return;
    if (activeRun) {
      const started = Date.parse(activeRun.startedAt) || Date.now();
      const elapsed = root.querySelector('[data-bs-elapsed]');
      if (elapsed) elapsed.textContent = fmtClock((Date.now() - started) / 1000);
    }
    root.querySelectorAll('[data-bs-single-until]').forEach((button) => {
      const until = button.dataset.bsSingleUntil;
      const remain = Date.parse(until) - Date.now();
      if (!Number.isFinite(remain) || remain <= 0) {
        button.disabled = false;
        button.innerHTML = `${icon('refresh', 13)}复检`;
        button.removeAttribute('data-bs-single-until');
      } else {
        button.textContent = `${fmtClock(remain / 1000)} 后复检`;
      }
    });
    const detailButton = detailModal?.footerEl?.querySelector('[data-bs-detail-recheck]');
    if (detailButton?.dataset.bsSingleUntil) {
      const remain = Date.parse(detailButton.dataset.bsSingleUntil) - Date.now();
      if (!Number.isFinite(remain) || remain <= 0) {
        detailButton.disabled = false;
        detailButton.innerHTML = `${icon('refresh', 15)}复检`;
        detailButton.removeAttribute('data-bs-single-until');
      } else if (!activeRun) {
        detailButton.textContent = `${fmtClock(remain / 1000)} 后复检`;
      }
    }
    const limit = currentRateLimit();
    if (!activeRun && limit.limited) {
      const label = root.querySelector('[data-bs-run-label]');
      const button = root.querySelector('[data-bs-run]');
      const remain = Date.parse(limit.nextAllowedAt) - Date.now();
      if (remain <= 0) {
        data.rateLimit = { limited: false };
        if (label) label.textContent = '体检';
        if (button) button.disabled = false;
      } else if (label) {
        label.textContent = `${fmtClock(remain / 1000)} 后可体检`;
      }
      const note = root.querySelector('[data-bs-rate-note]');
      if (note && remain > 0) {
        note.textContent = `每 5 分钟只能发起一次，${fmtClock(remain / 1000)} 后可再次发起。`;
      }
    }
  }

  function onVisibility() {
    if (destroyed) return;
    if (document.hidden) {
      clearTimeout(pollTimer);
      return;
    }
    if (activeRun && !activeRun.finished) {
      schedulePoll();
    }
  }

  /* ---------------------- 体检设置弹窗 ---------------------- */

  function openCheckSettings() {
    const enabled = Boolean(data?.summary?.autoEnabled);
    const current = Number(data?.summary?.autoIntervalHours) || 24;
    const interval = [24, 72, 168].includes(current) ? current : 24;
    let dirty = false;
    let saving = false;
    const modal = mountModal({
      title: '书源体检设置',
      subtitle: '只对启用中的书源合集做网络可达性探测，不执行书源 JS。',
      width: 520,
      trapFocus: true,
      bodyHtml: `
        <form id="bs-check-settings-form" novalidate>
          <label class="switch-row">
            <input type="checkbox" id="bs-check-auto" ${enabled ? 'checked' : ''}>
            <span>自动体检</span>
          </label>
          <label class="field">
            <span>体检间隔</span>
            <select id="bs-check-interval" ${enabled ? '' : 'disabled'}>
              ${[24, 72, 168]
                .map(
                  (hours) =>
                    `<option value="${hours}" ${interval === hours ? 'selected' : ''}>每 ${hours} 小时</option>`
                )
                .join('')}
            </select>
            <small>开启后服务启动至少 60 秒后开始；每轮最多 200 条，最久未检查优先。</small>
          </label>
          <p class="form-note error-text" id="bs-check-settings-note" role="alert"></p>
        </form>`,
      footerHtml: `
        <button type="button" class="btn ghost" data-cancel>取消</button>
        <button type="button" class="btn primary" data-save>${icon('save', 15)}保存设置</button>`,
      beforeClose: async () => {
        if (saving || !dirty) return true;
        return confirmDialog({
          title: '放弃未保存的修改？',
          message: '关闭后本次修改不会保存。',
          confirmText: '放弃修改',
          cancelText: '继续编辑',
          danger: true,
        });
      },
    });

    const form = modal.bodyEl.querySelector('#bs-check-settings-form');
    const autoInput = modal.bodyEl.querySelector('#bs-check-auto');
    const intervalInput = modal.bodyEl.querySelector('#bs-check-interval');
    const note = modal.bodyEl.querySelector('#bs-check-settings-note');
    const saveBtn = modal.footerEl.querySelector('[data-save]');
    const cancelBtn = modal.footerEl.querySelector('[data-cancel]');

    autoInput.addEventListener('change', () => {
      intervalInput.disabled = !autoInput.checked;
      dirty = true;
    });
    intervalInput.addEventListener('change', () => {
      dirty = true;
    });
    intervalInput.addEventListener('input', () => {
      dirty = true;
    });

    const submit = async () => {
      if (saving) return;
      note.textContent = '';
      const hours = Number(intervalInput.value);
      if (![24, 72, 168].includes(hours)) {
        note.textContent = '体检间隔只能是 24、72 或 168 小时';
        return;
      }
      saving = true;
      saveBtn.disabled = true;
      cancelBtn.disabled = true;
      saveBtn.textContent = '保存中…';
      try {
        const autoEnabled = autoInput.checked;
        await api.saveSettings({
          bookSourceCheckAutoEnabled: autoEnabled,
          bookSourceCheckIntervalHours: hours,
        });
        dirty = false;
        saving = false;
        if (data?.summary) {
          data.summary.autoEnabled = autoEnabled;
          data.summary.autoIntervalHours = hours;
        }
        render();
        toast('书源体检设置已保存', 'success');
        modal.close();
        void load({ silent: true });
      } catch (err) {
        saving = false;
        saveBtn.disabled = false;
        cancelBtn.disabled = false;
        saveBtn.innerHTML = `${icon('save', 15)}保存设置`;
        if (err?.status === 401) {
          modal.close();
          context.onSessionExpired?.();
          return;
        }
        note.textContent = err?.message || '保存失败，请稍后重试';
      }
    };

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void submit();
    });
    saveBtn.addEventListener('click', () => void submit());
    cancelBtn.addEventListener('click', () => modal.close());
  }

  function onRootClick(event) {
    const runBtn = event.target.closest('[data-bs-run]');
    if (runBtn && !runBtn.disabled) {
      event.preventDefault();
      openScope();
      return;
    }
    const createAgg = event.target.closest('[data-bs-create-aggregate]');
    if (createAgg) {
      event.preventDefault();
      context.onCreateAggregate?.({
        kind: 'book_source',
        healthFilter: 'reachable',
        name: '书源订阅 · 网络可达',
        mode: collectionId ? 'selected' : 'all',
        resourceIds: collectionId ? [collectionId] : [],
        openLinksOnSuccess: true,
      });
      return;
    }
    if (event.target.closest('[data-bs-settings]')) {
      event.preventDefault();
      openCheckSettings();
      return;
    }
    const editCollection = event.target.closest('[data-bs-edit-collection]');
    if (editCollection) {
      event.preventDefault();
      const id = Number(editCollection.dataset.bsEditCollection) || collectionId;
      if (id) context.onEditCollection?.(id);
      else context.onOpenBookSourceList?.();
      return;
    }
    if (event.target.closest('[data-bs-aggregates]')) {
      event.preventDefault();
      context.onOpenAggregates?.();
      return;
    }
    if (event.target.closest('[data-bs-list]')) {
      event.preventDefault();
      context.onOpenBookSourceList?.();
      return;
    }
    if (event.target.closest('[data-bs-create-book-source]')) {
      event.preventDefault();
      context.onCreateBookSource?.();
      return;
    }
    if (event.target.closest('[data-bs-history]')) {
      event.preventDefault();
      openHistory();
      return;
    }
    const dismiss = event.target.closest('[data-bs-dismiss-note]');
    if (dismiss) {
      dismissNote = dismiss.dataset.bsDismissNote || '';
      render();
      return;
    }
    const retry = event.target.closest('[data-bs-retry]');
    if (retry) {
      event.preventDefault();
      load();
      return;
    }
    const statusBtn = event.target.closest('[data-bs-status]');
    if (statusBtn) {
      event.preventDefault();
      statusFilter = statusBtn.dataset.bsStatus;
      page = 1;
      load({ silent: true });
      return;
    }
    if (event.target.closest('[data-bs-clear]')) {
      event.preventDefault();
      clearFilters();
      return;
    }
    const pageBtn = event.target.closest('[data-bs-page]');
    if (pageBtn && !pageBtn.disabled) {
      event.preventDefault();
      page = Number(pageBtn.dataset.bsPage) || 1;
      load({ silent: true });
      scrollToList();
      return;
    }
    const detailBtn = event.target.closest('[data-bs-detail]');
    if (detailBtn) {
      event.preventDefault();
      openDetail(detailBtn.dataset.bsDetail, detailBtn.dataset.bsName, detailBtn.dataset.bsHost);
      return;
    }
    const recheckBtn = event.target.closest('[data-bs-recheck]');
    if (recheckBtn) {
      event.preventDefault();
      recheck(recheckBtn.dataset.bsRecheck, recheckBtn);
      return;
    }
    const cancelBtn = event.target.closest('[data-bs-cancel-run]');
    if (cancelBtn) {
      event.preventDefault();
      cancelRun(cancelBtn);
      return;
    }
    const row = event.target.closest('[data-bs-row]');
    if (row && !event.target.closest('button')) {
      const item = (data.items || []).find((candidate) => candidate.hash === row.dataset.bsRow);
      if (item) openDetail(item.hash, item.name, item.host);
    }
  }

  function onRootChange(event) {
    const select = event.target.closest('[data-bs-collection]');
    if (!select) return;
    collectionId = Number(select.value) || 0;
    page = 1;
    load({ silent: true });
  }

  root.addEventListener('click', onRootClick);
  root.addEventListener('change', onRootChange);
  document.addEventListener('visibilitychange', onVisibility);
  tickTimer = setInterval(tick, 1000);

  const destroy = () => {
    destroyed = true;
    clearTimeout(pollTimer);
    clearInterval(tickTimer);
    debouncedReload.cancel?.();
    root.removeEventListener('click', onRootClick);
    root.removeEventListener('change', onRootChange);
    document.removeEventListener('visibilitychange', onVisibility);
    detailModal?.close();
    detailModal = null;
    scopeModal?.close();
    scopeModal = null;
    historyModal?.close();
    historyModal = null;
    detailHash = '';
    detailData = null;
  };

  return { load, destroy, setSearch, openDetail, openHistory, openScope };
}

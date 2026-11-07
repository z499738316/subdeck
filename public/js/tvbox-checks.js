/* TVBox / 直播源体检与 EPG / 台标模板（W2-D4）
 * 只展示 host、状态、原因码与耗时；不渲染完整目标 URL、模板 query 或响应体。
 */

import {
  escapeHtml,
  formatDateTime,
  icon,
  mountModal,
  timeAgo,
  toast,
} from './ui.js';
import { api } from './api.js';

const POLL_MS = 2000;
const HISTORY_LIMIT = 200;
const CHANNEL_PREVIEW_LIMIT = 20;
const STATUS_TONE = {
  pass: 'on',
  suspect: 'warn',
  unknown: 'pending',
  untested: 'pending',
};
const STATUS_LABEL = {
  pass: '通过',
  suspect: '疑似失效',
  unknown: '未知',
  untested: '未抽检',
};
const TARGET_FILTERS = [
  ['all', '全部'],
  ['pass', '通过'],
  ['suspect', '疑似失效'],
  ['unknown', '未知'],
];
const TRIGGER_LABEL = {
  manual: '手动',
  auto: '定时',
  batch: '批量',
};

let activePanel = null;

/** 模板 URL 只保留 protocol/host/path，query 一律掩码。 */
export function maskTemplateUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    const base = `${url.protocol}//${url.host}${url.pathname}`;
    return url.search ? `${base}?****` : base;
  } catch {
    return text.split('?')[0];
  }
}

export function tvboxElapsedText(ms) {
  const value = Math.max(0, Number(ms) || 0);
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(1)} s`;
  const minutes = Math.floor(value / 60_000);
  const seconds = Math.round((value % 60_000) / 1000);
  return `${minutes} 分 ${seconds} 秒`;
}

/** 汇总批次结果；只依赖服务端返回的 host/状态/原因，不读取 URL。 */
export function summarizeTvboxChecks(checks = []) {
  const result = { total: 0, pass: 0, suspect: 0, unknown: 0, reasons: [] };
  const reasons = new Map();
  for (const check of Array.isArray(checks) ? checks : []) {
    result.total += 1;
    if (Object.hasOwn(result, check.status) && check.status !== 'total') {
      result[check.status] += 1;
    }
    if (check.status === 'pass') continue;
    const code = check.reasonCode || 'unknown';
    const label = check.reasonLabel || code || '未知原因';
    const entry = reasons.get(code) || { code, label, count: 0 };
    entry.count += 1;
    reasons.set(code, entry);
  }
  result.reasons = [...reasons.values()].sort(
    (a, b) => b.count - a.count || String(a.label).localeCompare(String(b.label), 'zh-Hans-CN')
  );
  return result;
}

export function unmountTvboxCheckPanel() {
  if (!activePanel) return;
  activePanel.destroy();
  activePanel = null;
}

export function applyTvboxCheckSearch(keyword) {
  activePanel?.setSearch(keyword || '');
}

export async function mountTvboxCheckPanel(root, context = {}) {
  unmountTvboxCheckPanel();
  const controller = createPanel(root, context);
  activePanel = controller;
  await controller.load();
  return controller;
}

/* ------------------------------------------------------------------ */
/* 体检面板                                                            */
/* ------------------------------------------------------------------ */

function statusPill(status, label) {
  const tone = STATUS_TONE[status] || 'pending';
  return `<span class="status-pill ${tone}">${escapeHtml(label || STATUS_LABEL[status] || status || '未知')}</span>`;
}

function runStatusPill(run) {
  if (!run) return '<span class="status-pill pending">未体检</span>';
  if (!run.finished) return '<span class="status-pill pending">进行中</span>';
  if (run.cancelled) return '<span class="status-pill pending">已取消（部分完成）</span>';
  if (run.timedOut) return '<span class="status-pill warn">已超时（部分完成）</span>';
  if (run.interrupted) return '<span class="status-pill bad">已中断</span>';
  if (run.suspect > 0) return '<span class="status-pill warn">已完成</span>';
  return '<span class="status-pill on">已完成</span>';
}

function runScopeText(run) {
  if (!run) return '';
  if (run.scopeMode === 'selected') {
    const names = Array.isArray(run.scopeNames) ? run.scopeNames : [];
    if (!names.length) return '指定资源';
    return names.length > 3
      ? `${names.slice(0, 3).join('、')} 等 ${names.length} 个资源`
      : names.join('、');
  }
  return '全部启用的 TVBox 资源';
}

function runDurationText(run) {
  if (!run) return '—';
  if (run.finishedAt && run.startedAt) {
    return tvboxElapsedText(new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime());
  }
  if (run.durationMs) return tvboxElapsedText(run.durationMs);
  return '进行中';
}

function countsHtml(run) {
  return `
    <div class="check-summary tvc-summary">
      <span class="check-chip"><strong>${Number(run.total) || 0}</strong><small>目标</small></span>
      <span class="check-chip ok"><strong>${Number(run.passed) || 0}</strong><small>通过</small></span>
      <span class="check-chip warn"><strong>${Number(run.suspect) || 0}</strong><small>疑似失效</small></span>
      <span class="check-chip"><strong>${Number(run.unknown) || 0}</strong><small>未知</small></span>
      ${run.notStarted ? `<span class="check-chip"><strong>${run.notStarted}</strong><small>未开始</small></span>` : ''}
    </div>`;
}

function parseStatusText(check) {
  if (check?.parseStatus === 'ok') return '成功';
  return check?.reasonLabel || check?.parseStatus || '失败';
}

function createPanel(root, context) {
  let resources = Array.isArray(context.resources) ? context.resources.slice() : [];
  let search = String(context.search || '');
  let summary = null;
  let loading = true;
  let error = '';
  let destroyed = false;
  let pollTimer = null;
  let pollSeq = 0;
  let loadSeq = 0;
  let activeRun = null;
  let notifiedRunId = '';

  const fail = (err) => {
    if (err?.status === 401) {
      context.onSessionExpired?.();
      return true;
    }
    return false;
  };

  const enabledTvbox = () =>
    resources.filter(
      (resource) => resource.kind === 'tvbox_json' && resource.enabled !== false
    );

  const filteredTvbox = () => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return enabledTvbox();
    return enabledTvbox().filter((resource) =>
      String(resource.name || '').toLowerCase().includes(keyword)
    );
  };

  const openStartDialog = () => {
    openTvboxCheckStart({
      resources,
      search,
      summary,
      onSessionExpired: context.onSessionExpired,
      onStarted: (run) => {
        activeRun = run;
        if (summary) summary.activeRun = run;
        notifiedRunId = '';
        render();
        schedulePoll(0);
      },
    });
  };

  const openDetail = (runId, initialTab = 'overview') => {
    if (!runId) return;
    void openTvboxCheckDetail(runId, {
      initialTab,
      onSessionExpired: context.onSessionExpired,
      onEditResource: context.onEditResource,
    });
  };

  const cancelRun = async (button) => {
    if (!activeRun?.runId) return;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = '取消中…';
    try {
      await api.cancelTvboxCheckRun(activeRun.runId);
      toast('已取消，已完成的结果保留', 'info', 4200);
      await poll();
    } catch (err) {
      if (fail(err)) return;
      toast(err.message || '取消体检失败', 'error', 5200);
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.textContent = '取消体检';
    }
  };

  function panelHtml() {
    const lastRun = summary?.lastRun || null;
    const hasRun = Boolean(lastRun || activeRun);
    const headline = loading
      ? '正在读取体检状态…'
      : activeRun
        ? `正在体检 ${activeRun.done}/${activeRun.total} · 已用 ${tvboxElapsedText(
            Date.now() - new Date(activeRun.startedAt).getTime()
          )}`
        : summary
          ? summary.lastCheckedAt
            ? `上次 ${formatDateTime(summary.lastCheckedAt)} · ${summary.targets} 目标 · ${summary.suspect} 疑似失效 · ${summary.unknown} 未知`
            : '还没有 TVBox 体检记录'
          : '只做 HTTP 层探测，不代理视频流，不自动删除或停用任何源';
    return `
      <section class="panel tvc-panel" aria-labelledby="tvc-panel-title">
        <div class="panel-head">
          <div class="panel-icon">${icon('tv', 18)}</div>
          <div class="panel-heading">
            <h2 id="tvc-panel-title">TVBox 体检</h2>
            <p>${escapeHtml(headline)}</p>
          </div>
          <div class="panel-actions tvc-panel-actions">
            ${summary?.autoEnabled ? '' : '<span class="mini-badge">自动体检未开启</span>'}
            <button type="button" class="btn small primary" data-tvc-start ${loading ? 'disabled' : ''}>${icon('shield', 14)}立即体检</button>
            <button type="button" class="btn small" data-tvc-detail ${hasRun ? '' : 'disabled'}>查看详情</button>
            <button type="button" class="btn small ghost" data-tvc-history ${hasRun ? '' : 'disabled'}>历史</button>
          </div>
        </div>
        <div class="panel-body tvc-panel-body">${bodyHtml()}</div>
      </section>`;
  }

  function bodyHtml() {
    if (loading) return '<div class="check-skeleton tvc-skeleton" aria-hidden="true"></div>';
    if (error) {
      return `<div class="grid-note error" role="alert">
        <span class="grid-note-icon">${icon('alert', 16)}</span>
        <span class="grid-note-text"><strong>体检状态加载失败</strong><small>${escapeHtml(error)}</small></span>
        <button type="button" class="btn small ghost" data-tvc-retry>重试</button>
      </div>`;
    }
    if (activeRun) {
      const percent = activeRun.total
        ? Math.round((activeRun.done / activeRun.total) * 100)
        : 0;
      return `
        <div class="tvc-run" role="status" aria-live="polite">
          <div class="tvc-run-line">
            <strong>正在体检 ${activeRun.done}/${activeRun.total}</strong>
            <span class="tvc-muted">通过 ${activeRun.passed} · 疑似失效 ${activeRun.suspect} · 未知 ${activeRun.unknown}</span>
            <button type="button" class="btn small ghost" data-tvc-cancel>取消体检</button>
          </div>
          <div class="logs-meter check-flow-meter ok"><i style="width:${Math.min(100, percent)}%"></i></div>
          <p class="tvc-muted">每 2 秒刷新；页面隐藏时暂停轮询。关闭页面不会取消体检。</p>
        </div>`;
    }
    const lastRun = summary?.lastRun || null;
    if (!lastRun) {
      return `<div class="tvc-empty">
        <span class="tvc-empty-icon">${icon('shield', 22)}</span>
        <div>
          <strong>还没有 TVBox 体检记录</strong>
          <small>体检只读取配置和直播列表的 HTTP 状态，不下载视频、不修改资源。</small>
        </div>
        <button type="button" class="btn small primary" data-tvc-start>立即体检</button>
      </div>`;
    }
    const parseErrors = Array.isArray(summary?.parseErrors) ? summary.parseErrors : [];
    return `
      <div class="tvc-last-run">
        <div class="tvc-last-head">
          ${runStatusPill(lastRun)}
          <span class="tvc-muted">${escapeHtml(runScopeText(lastRun))} · ${escapeHtml(TRIGGER_LABEL[lastRun.trigger] || lastRun.trigger || '手动')} · 耗时 ${escapeHtml(runDurationText(lastRun))}</span>
        </div>
        ${countsHtml(lastRun)}
        <div class="tvc-panel-meta">
          <span>${lastRun.sampleChannels ? '已抽检直播频道' : '未抽检直播频道'}</span>
          <span>·</span>
          <span>${Number(summary?.resources) || 0} 个启用资源</span>
          <span>·</span>
          <span>${Number(summary?.templateResources) || 0} 个已设置模板</span>
        </div>
      </div>
      ${parseErrors.length
        ? `<p class="tvc-warn-line">${icon('alert', 13)} ${parseErrors
            .slice(0, 3)
            .map((item) => `${escapeHtml(item.name || '未命名资源')}：${escapeHtml(item.reason || '配置解析失败')}`)
            .join('；')}${parseErrors.length > 3 ? ` 等 ${parseErrors.length} 个` : ''}</p>`
        : ''}`;
  }

  function bind() {
    root.querySelectorAll('[data-tvc-start]').forEach((button) => {
      button.addEventListener('click', openStartDialog);
    });
    root.querySelectorAll('[data-tvc-retry]').forEach((button) => {
      button.addEventListener('click', () => void load());
    });
    root.querySelector('[data-tvc-detail]')?.addEventListener('click', () => {
      openDetail((activeRun || summary?.lastRun)?.runId);
    });
    root.querySelector('[data-tvc-history]')?.addEventListener('click', () => {
      openDetail((activeRun || summary?.lastRun)?.runId, 'history');
    });
    root.querySelector('[data-tvc-cancel]')?.addEventListener('click', (event) => {
      void cancelRun(event.currentTarget);
    });
  }

  function render() {
    if (destroyed) return;
    root.innerHTML = panelHtml();
    bind();
  }

  function clearPoll() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function schedulePoll(delay = POLL_MS) {
    if (destroyed || !activeRun || activeRun.finished) return;
    if (document.visibilityState === 'hidden') return;
    clearPoll();
    pollTimer = setTimeout(() => void poll(), Math.max(0, delay));
  }

  async function poll() {
    clearPoll();
    if (destroyed || !activeRun?.runId) return;
    if (document.visibilityState === 'hidden') return;
    const seq = ++pollSeq;
    let run = null;
    try {
      const data = await api.tvboxCheckRun(activeRun.runId);
      run = data.run;
    } catch (err) {
      if (destroyed || seq !== pollSeq) return;
      if (fail(err)) return;
      if (err?.status === 404) {
        activeRun = null;
        await load();
        return;
      }
      schedulePoll(POLL_MS);
      return;
    }
    if (destroyed || seq !== pollSeq) return;
    if (run.finished) {
      const finished = run;
      activeRun = null;
      if (notifiedRunId !== finished.runId) {
        notifiedRunId = finished.runId;
        if (finished.cancelled) toast('体检已取消，已完成的结果保留', 'info', 4200);
        else if (finished.timedOut) toast('体检已超时，已完成的结果保留', 'warn', 5200);
        else toast('TVBox 体检完成', 'success', 3600);
      }
      await load();
      return;
    }
    activeRun = run;
    if (summary) summary.activeRun = run;
    render();
    schedulePoll();
  }

  async function load() {
    const seq = ++loadSeq;
    loading = true;
    error = '';
    render();
    try {
      const data = await api.tvboxCheckSummary();
      if (destroyed || seq !== loadSeq) return;
      summary = data.summary || null;
      activeRun = summary?.activeRun || null;
    } catch (err) {
      if (destroyed || seq !== loadSeq) return;
      if (fail(err)) return;
      error = err.message || '无法读取 TVBox 体检状态';
    } finally {
      if (!destroyed && seq === loadSeq) {
        loading = false;
        render();
        schedulePoll(0);
      }
    }
  }

  const onVisibility = () => {
    if (document.visibilityState === 'visible' && activeRun) schedulePoll(0);
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    load,
    refresh: () => load(),
    setSearch(keyword) {
      search = String(keyword || '');
    },
    setResources(next) {
      resources = Array.isArray(next) ? next.slice() : [];
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearPoll();
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

/* ------------------------------------------------------------------ */
/* 开始体检弹窗                                                        */
/* ------------------------------------------------------------------ */

export function openTvboxCheckStart({
  resources = [],
  search = '',
  summary = null,
  onSessionExpired,
  onStarted,
} = {}) {
  const all = (Array.isArray(resources) ? resources : []).filter(
    (resource) => resource.kind === 'tvbox_json' && resource.enabled !== false
  );
  const keyword = String(search || '').trim().toLowerCase();
  const filtered = keyword
    ? all.filter((resource) => String(resource.name || '').toLowerCase().includes(keyword))
    : all;
  const allCount = resources?.length ? all.length : Number(summary?.resources) || 0;
  const filteredCount = resources?.length ? filtered.length : 0;
  let mode = allCount > 0 ? 'all' : 'selected';
  let starting = false;

  const modal = mountModal({
    title: '开始 TVBox 体检',
    subtitle: '只做 HTTP 层探测；不代理视频流，不自动删除或停用任何源。',
    width: 620,
    trapFocus: true,
    bodyHtml: `
      <div class="tvc-start-form">
        <fieldset class="tvc-fieldset">
          <legend>范围</legend>
          <label class="tvc-choice">
            <input type="radio" name="tvc-scope" value="all" ${mode === 'all' ? 'checked' : ''} ${allCount ? '' : 'disabled'}>
            <span><strong>全部启用的 TVBox 资源</strong><small>${allCount} 个资源，单次最多 50 个</small></span>
          </label>
          <label class="tvc-choice">
            <input type="radio" name="tvc-scope" value="selected" ${mode === 'selected' ? 'checked' : ''} ${filteredCount ? '' : 'disabled'}>
            <span><strong>仅当前筛选结果</strong><small>${filteredCount} 个启用资源${keyword ? `（搜索“${escapeHtml(search.trim())}”）` : ''}</small></span>
          </label>
        </fieldset>
        <label class="tvc-check-row">
          <input type="checkbox" data-tvc-sample>
          <span><strong>抽检直播频道</strong><small>每源最多 20、单次最多 100；仅请求 HTTP 首段，不下载视频。会增加耗时，结果仅供参考。</small></span>
        </label>
        <p class="form-error" data-tvc-start-error hidden></p>
        <p class="tvc-muted tvc-start-note">${allCount ? '' : '当前没有启用的 TVBox 资源，请先在资源列表中启用。'}</p>
      </div>`,
    footerHtml: `<button type="button" class="btn ghost" data-close>取消</button><button type="button" class="btn primary" data-start ${allCount || filteredCount ? '' : 'disabled'}>开始体检</button>`,
  });

  modal.bodyEl.querySelectorAll('input[name="tvc-scope"]').forEach((input) => {
    input.addEventListener('change', () => {
      if (input.checked) mode = input.value;
    });
  });

  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());
  const startButton = modal.footerEl.querySelector('[data-start]');
  startButton.addEventListener('click', async () => {
    if (starting) return;
    const errorEl = modal.bodyEl.querySelector('[data-tvc-start-error]');
    const resourceIds = mode === 'selected' ? filtered.map((resource) => resource.id) : [];
    if (mode === 'selected' && !resourceIds.length) {
      errorEl.textContent = '当前筛选结果没有启用的 TVBox 资源';
      errorEl.hidden = false;
      return;
    }
    starting = true;
    startButton.disabled = true;
    startButton.setAttribute('aria-busy', 'true');
    startButton.textContent = '开始中…';
    errorEl.hidden = true;
    try {
      const data = await api.startTvboxCheckRun({
        scope: { mode, resourceIds },
        sampleChannels: Boolean(modal.bodyEl.querySelector('[data-tvc-sample]')?.checked),
      });
      modal.close();
      toast('TVBox 体检已开始', 'success', 3200);
      onStarted?.(data.run);
    } catch (err) {
      if (err?.status === 401) {
        modal.close();
        onSessionExpired?.();
        return;
      }
      starting = false;
      startButton.disabled = false;
      startButton.removeAttribute('aria-busy');
      startButton.textContent = '开始体检';
      errorEl.textContent = err.message || '无法开始体检';
      errorEl.hidden = false;
    }
  });
  return modal;
}

/* ------------------------------------------------------------------ */
/* 体检详情弹窗                                                        */
/* ------------------------------------------------------------------ */

export function openTvboxCheckDetail(
  runId,
  { initialTab = 'overview', onSessionExpired, onEditResource } = {}
) {
  let currentRunId = String(runId || '');
  let detail = null;
  let loading = true;
  let error = '';
  let tab = initialTab;
  let history = null;
  let historyLoading = false;
  let historyError = '';
  let targetFilter = 'all';
  let targetSearch = '';
  let loadSeq = 0;
  let historySeq = 0;

  const modal = mountModal({
    title: 'TVBox 体检详情',
    subtitle: '只记录 host、状态、原因码与耗时；不展示完整 URL 或响应体。',
    width: 1080,
    trapFocus: true,
    bodyHtml: '<div class="tvc-detail" data-tvc-detail-root></div>',
    footerHtml: '<button type="button" class="btn ghost" data-close>关闭</button>',
  });
  const root = modal.bodyEl.querySelector('[data-tvc-detail-root]');
  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());

  const fail = (err) => {
    if (err?.status === 401) {
      modal.close();
      onSessionExpired?.();
      return true;
    }
    return false;
  };

  function detailLoadingHtml() {
    if (error) {
      return `<div class="grid-note error" role="alert">
        <span class="grid-note-icon">${icon('alert', 16)}</span>
        <span class="grid-note-text"><strong>体检详情加载失败</strong><small>${escapeHtml(error)}</small></span>
        <button type="button" class="btn small ghost" data-tvc-detail-retry>重试</button>
      </div>`;
    }
    if (loading || !detail) return '<div class="check-skeleton" aria-hidden="true"></div>';
    return '';
  }

  function tabsHtml() {
    const counts = detail
      ? {
          targets: detail.checks.length,
          live: detail.liveLists.length,
          templates: detail.templates.length,
        }
      : { targets: 0, live: 0, templates: 0 };
    const tabs = [
      ['overview', '概览'],
      ['targets', `目标 ${counts.targets}`],
      ['live', `直播解析 ${counts.live}`],
      ['templates', `模板 ${counts.templates}`],
      ['history', '历史'],
    ];
    return `<div class="tabs tvc-tabs" role="tablist" aria-label="体检详情">
      ${tabs
        .map(
          ([key, label]) => `<button type="button" class="tab ${tab === key ? 'active' : ''}" role="tab" aria-selected="${tab === key}" data-tvc-tab="${key}">${escapeHtml(label)}</button>`
        )
        .join('')}
    </div>`;
  }

  function overviewHtml() {
    const counts = summarizeTvboxChecks(detail.checks);
    const run = detail.run;
    const scopeText =
      run.scopeMode === 'selected'
        ? (run.scopeNames || []).length
          ? `${(run.scopeNames || []).map((name) => escapeHtml(name)).join('、')}（${(run.scopeNames || []).length} 个）`
          : '指定资源'
        : '全部启用的 TVBox 资源';
    const maxCount = counts.reasons.reduce((max, item) => Math.max(max, item.count), 0);
    return `
      <div class="tvc-overview">
        <div class="tvc-overview-top">
          ${runStatusPill(run)}
          <span class="tvc-muted">${escapeHtml(formatDateTime(run.startedAt))} 开始 · 耗时 ${escapeHtml(runDurationText(run))}</span>
        </div>
        ${countsHtml(run)}
        <dl class="tvc-facts">
          <div><dt>范围</dt><dd>${scopeText}</dd></div>
          <div><dt>触发</dt><dd>${escapeHtml(TRIGGER_LABEL[run.trigger] || run.trigger || '手动')}</dd></div>
          <div><dt>频道抽检</dt><dd>${run.sampleChannels ? '已开启' : '未开启'}</dd></div>
          <div><dt>请求数</dt><dd>${Number(run.requestCount) || 0}</dd></div>
          <div><dt>直播列表</dt><dd>${Number(run.liveLists) || 0}</dd></div>
          <div><dt>频道 / 坏行</dt><dd>${Number(run.channels) || 0} / ${Number(run.badLines) || 0}</dd></div>
        </dl>
        ${run.cancelled
          ? '<p class="tvc-status-note">本批次已取消，已完成的结果保留，可重新发起体检。</p>'
          : run.timedOut
            ? '<p class="tvc-status-note">本批次达到 5 分钟预算后停止，未开始的目标计入“未开始”。</p>'
            : run.interrupted
              ? '<p class="tvc-status-note">服务重启导致本批次中断，未完成的目标需要重新体检。</p>'
              : ''}
        <div class="tvc-reason-block">
          <h3>原因分布</h3>
          ${counts.reasons.length
            ? `<div class="tvc-reason-bars">${counts.reasons
                .map(
                  (item) => `<div class="tvc-reason-row">
                    <span class="tvc-reason-label" title="${escapeHtml(item.code)}">${escapeHtml(item.label)}</span>
                    <span class="tvc-reason-track"><i style="width:${maxCount ? Math.max(4, Math.round((item.count / maxCount) * 100)) : 0}%"></i></span>
                    <strong>${item.count}</strong>
                  </div>`
                )
                .join('')}</div>`
            : '<p class="tvc-muted">本批次没有被判定为疑似失效或未知的目标。</p>'}
        </div>
      </div>`;
  }

  function targetRowsHtml() {
    const counts = summarizeTvboxChecks(detail.checks);
    const filterCounts = {
      all: detail.checks.length,
      pass: counts.pass,
      suspect: counts.suspect,
      unknown: counts.unknown,
    };
    const keyword = targetSearch.trim().toLowerCase();
    const rows = detail.checks.filter((check) => {
      if (targetFilter !== 'all' && check.status !== targetFilter) return false;
      if (!keyword) return true;
      return [check.targetName, check.resourceName, check.host]
        .join(' ')
        .toLowerCase()
        .includes(keyword);
    });
    return {
      filters: `<div class="tvc-target-toolbar">
        <div class="tvc-filter-chips" role="group" aria-label="按状态筛选目标">
          ${TARGET_FILTERS.map(
            ([key, label]) => `<button type="button" class="tvc-filter-chip ${targetFilter === key ? 'active' : ''}" data-tvc-filter="${key}" aria-pressed="${targetFilter === key}">${label}<span>${filterCounts[key]}</span></button>`
          ).join('')}
        </div>
        <label class="tvc-search">${icon('search', 14)}<input type="search" data-tvc-target-search value="${escapeHtml(targetSearch)}" placeholder="搜索名称或 host" aria-label="搜索目标名称或 host"></label>
      </div>`,
      rows: rows.length
        ? rows
            .map(
              (check) => `<tr>
                <td data-label="类型">${escapeHtml(check.targetTypeLabel || check.targetType)}</td>
                <td data-label="名称"><span class="tvc-target-name">${escapeHtml(check.targetName || '未命名')}</span><small>${escapeHtml(check.resourceName || '')}</small></td>
                <td data-label="host"><code>${escapeHtml(check.host || '—')}</code></td>
                <td data-label="状态">${statusPill(check.status, check.statusLabel)}</td>
                <td data-label="原因">${escapeHtml(check.reasonLabel || '—')}<small>${escapeHtml(check.reasonCode || '')}</small></td>
                <td data-label="HTTP">${check.httpStatus || '—'}</td>
                <td data-label="耗时">${escapeHtml(tvboxElapsedText(check.elapsedMs))}</td>
                <td data-label="最近检查"><span title="${escapeHtml(formatDateTime(check.checkedAt))}">${escapeHtml(timeAgo(check.checkedAt))}</span></td>
              </tr>`
            )
            .join('')
        : `<tr><td colspan="8" class="tvc-table-empty">没有符合条件的目标</td></tr>`,
    };
  }

  function targetsHtml() {
    return `${targetRowsHtml().filters}
      <p class="tvc-muted">只显示 host，不展示完整目标 URL。复检请重新发起体检。</p>
      <div class="logs-table-wrap tvc-table-wrap">
        <table class="logs-table mobile-cards tvc-target-table">
          <thead><tr><th>类型</th><th>名称</th><th>host</th><th>状态</th><th>原因</th><th>HTTP</th><th>耗时</th><th>最近检查</th></tr></thead>
          <tbody data-tvc-target-rows>${targetRowsHtml().rows}</tbody>
        </table>
      </div>`;
  }

  function liveHtml() {
    if (!detail.liveLists.length) {
      return '<div class="tvc-empty"><div><strong>本批次没有直播列表目标</strong><small>只有 lives[].url 或 TXT/M3U 直播列表会产生解析统计。</small></div></div>';
    }
    return `<div class="tvc-live-list">${detail.liveLists
      .map((list) => {
        const channels = Array.isArray(list.channels) ? list.channels : [];
        return `<article class="tvc-live-card">
          <div class="tvc-live-head">
            ${statusPill(list.status, list.statusLabel)}
            <strong>${escapeHtml(list.targetName || '直播列表')}</strong>
            <span class="tvc-muted">${escapeHtml(list.resourceName || '')} · <code>${escapeHtml(list.host || '—')}</code></span>
          </div>
          <div class="tvc-live-stats">
            <span>频道 <strong>${Number(list.channelCount) || 0}</strong></span>
            <span>分组 <strong>${Number(list.groupCount) || 0}</strong></span>
            <span>坏行 <strong>${Number(list.badLineCount) || 0}</strong></span>
            <span>解析 <strong>${escapeHtml(parseStatusText(list))}</strong></span>
          </div>
          <details class="tvc-live-channels">
            <summary>展开频道明细（最多 100 条）</summary>
            ${channels.length
              ? `<div class="logs-table-wrap"><table class="logs-table mobile-cards tvc-channel-table">
                  <thead><tr><th>分组</th><th>频道</th><th>tvg-id</th><th>host</th><th>可达性</th></tr></thead>
                  <tbody>${channels
                    .map(
                      (channel) => `<tr>
                        <td data-label="分组">${escapeHtml(channel.group || '—')}</td>
                        <td data-label="频道">${escapeHtml(channel.name || '—')}</td>
                        <td data-label="tvg-id">${escapeHtml(channel.tvgId || '—')}</td>
                        <td data-label="host"><code>${escapeHtml(channel.host || '—')}</code></td>
                        <td data-label="可达性">${statusPill(channel.reachable, channel.reachableLabel)}</td>
                      </tr>`
                    )
                    .join('')}</tbody>
                </table></div>`
              : '<p class="tvc-muted">本批次未保存频道明细；频道数为 0 时请检查上游格式。</p>'}
          </details>
        </article>`;
      })
      .join('')}</div>`;
  }

  function previewRowsHtml(rows) {
    if (!rows.length) return '<p class="tvc-muted">当前资源没有可解析的直播频道。</p>';
    return `<div class="logs-table-wrap"><table class="logs-table mobile-cards tvc-preview-table">
      <thead><tr><th>频道</th><th>EPG 结果</th><th>台标结果</th></tr></thead>
      <tbody>${rows
        .map(
          (row) => `<tr>
            <td data-label="频道">${escapeHtml(row.name || '—')}<small>${escapeHtml(row.group || '')}</small></td>
            <td data-label="EPG">${row.epg ? `<code>${escapeHtml(row.epg)}</code>` : '—'}</td>
            <td data-label="台标">${row.logo ? `<code>${escapeHtml(row.logo)}</code>` : '—'}</td>
          </tr>`
        )
        .join('')}</tbody>
    </table></div>`;
  }

  function templatesHtml() {
    if (!detail.templates.length) {
      return '<div class="tvc-empty"><div><strong>本批次没有关联的 TVBox 资源</strong><small>目标解析失败时可能只留下批次记录。</small></div></div>';
    }
    return `<div class="tvc-template-list">${detail.templates
      .map(
        (item) => `<article class="tvc-template-card">
          <div class="tvc-template-head">
            <strong>${escapeHtml(item.resourceName || 'TVBox 资源')}</strong>
            ${item.multiRepo ? '<span class="mini-badge">多仓索引</span>' : ''}
          </div>
          ${item.multiRepo
            ? '<p class="tvc-warn-line">多仓索引只输出子 URL，模板不会修改子仓内容。</p>'
            : ''}
          <div class="tvc-template-fields">
            <div><span>EPG 模板</span><code>${item.epgTemplate ? escapeHtml(maskTemplateUrl(item.epgTemplate)) : '未设置'}</code></div>
            <div><span>台标模板</span><code>${item.logoTemplate ? escapeHtml(maskTemplateUrl(item.logoTemplate)) : '未设置'}</code></div>
          </div>
          <p class="tvc-muted">预览前 ${CHANNEL_PREVIEW_LIMIT} 条；只补全原值为空的 epg/logo，query 已掩码。</p>
          ${previewRowsHtml(Array.isArray(item.preview) ? item.preview : [])}
          ${onEditResource ? `<div class="tvc-template-actions"><button type="button" class="btn small" data-tvc-edit-template="${item.resourceId}">去编辑</button></div>` : ''}
        </article>`
      )
      .join('')}</div>`;
  }

  function historyHtml() {
    if (historyLoading) return '<div class="check-skeleton" aria-hidden="true"></div>';
    if (historyError) {
      return `<div class="grid-note error" role="alert">
        <span class="grid-note-icon">${icon('alert', 16)}</span>
        <span class="grid-note-text"><strong>历史记录加载失败</strong><small>${escapeHtml(historyError)}</small></span>
        <button type="button" class="btn small ghost" data-tvc-history-retry>重试</button>
      </div>`;
    }
    const items = Array.isArray(history) ? history : [];
    if (!items.length) return '<div class="tvc-empty"><div><strong>还没有体检批次</strong><small>从资源列表或 TVBox 聚合卡发起第一次体检。</small></div></div>';
    return `<p class="tvc-muted">保留最近 ${HISTORY_LIMIT} 次、90 天；只显示 host、计数与耗时。</p>
      <div class="logs-table-wrap tvc-table-wrap">
        <table class="logs-table mobile-cards tvc-history-table">
          <thead><tr><th>时间</th><th>范围</th><th>目标</th><th>通过</th><th>疑似</th><th>未知</th><th>耗时</th><th>触发</th><th>操作</th></tr></thead>
          <tbody>${items
            .map(
              (run) => `<tr class="${run.runId === currentRunId ? 'is-current' : ''}">
                <td data-label="时间"><span title="${escapeHtml(formatDateTime(run.startedAt))}">${escapeHtml(timeAgo(run.startedAt))}</span>${run.runId === currentRunId ? '<span class="mini-badge">当前</span>' : ''}</td>
                <td data-label="范围">${escapeHtml(runScopeText(run))}</td>
                <td data-label="目标">${Number(run.total) || 0}</td>
                <td data-label="通过">${Number(run.passed) || 0}</td>
                <td data-label="疑似">${Number(run.suspect) || 0}</td>
                <td data-label="未知">${Number(run.unknown) || 0}</td>
                <td data-label="耗时">${escapeHtml(runDurationText(run))}</td>
                <td data-label="触发">${escapeHtml(TRIGGER_LABEL[run.trigger] || run.trigger || '手动')}</td>
                <td data-label="操作"><button type="button" class="btn small ghost" data-tvc-open-run="${escapeHtml(run.runId)}">加载</button></td>
              </tr>`
            )
            .join('')}</tbody>
        </table>
      </div>`;
  }

  function tabBodyHtml() {
    if (loading || error || !detail) return detailLoadingHtml();
    if (tab === 'targets') return targetsHtml();
    if (tab === 'live') return liveHtml();
    if (tab === 'templates') return templatesHtml();
    if (tab === 'history') return historyHtml();
    return overviewHtml();
  }

  const paintTargetRows = () => {
    const tbody = root.querySelector('[data-tvc-target-rows]');
    if (tbody) tbody.innerHTML = targetRowsHtml().rows;
  };

  function render() {
    root.innerHTML = `
      ${tabsHtml()}
      <div class="tvc-detail-panel" role="tabpanel">${tabBodyHtml()}</div>`;
    root.querySelectorAll('[data-tvc-tab]').forEach((button) => {
      button.addEventListener('click', () => {
        tab = button.dataset.tvcTab || 'overview';
        render();
        if (tab === 'history' && !history && !historyLoading) void loadHistory();
      });
    });
    root.querySelector('[data-tvc-detail-retry]')?.addEventListener('click', () => {
      void loadDetail();
    });
    root.querySelectorAll('[data-tvc-filter]').forEach((button) => {
      button.addEventListener('click', () => {
        targetFilter = button.dataset.tvcFilter || 'all';
        render();
      });
    });
    const search = root.querySelector('[data-tvc-target-search]');
    search?.addEventListener('input', () => {
      targetSearch = search.value;
      paintTargetRows();
    });
    root.querySelectorAll('[data-tvc-edit-template]').forEach((button) => {
      button.addEventListener('click', () => {
        modal.close();
        onEditResource?.(Number(button.dataset.tvcEditTemplate));
      });
    });
    root.querySelectorAll('[data-tvc-open-run]').forEach((button) => {
      button.addEventListener('click', () => {
        currentRunId = button.dataset.tvcOpenRun || '';
        detail = null;
        error = '';
        tab = 'overview';
        targetFilter = 'all';
        targetSearch = '';
        void loadDetail();
      });
    });
    root.querySelector('[data-tvc-history-retry]')?.addEventListener('click', () => {
      void loadHistory();
    });
    if (tab === 'history' && !history && !historyLoading && !historyError) {
      void loadHistory();
    }
  }

  async function loadDetail() {
    const seq = ++loadSeq;
    loading = true;
    error = '';
    render();
    try {
      detail = await api.tvboxCheckDetail(currentRunId);
      if (seq !== loadSeq) return;
    } catch (err) {
      if (seq !== loadSeq) return;
      if (fail(err)) return;
      detail = null;
      error = err.message || '无法读取体检详情';
    } finally {
      if (seq === loadSeq) {
        loading = false;
        render();
      }
    }
  }

  async function loadHistory() {
    const seq = ++historySeq;
    historyLoading = true;
    historyError = '';
    render();
    try {
      const data = await api.tvboxCheckRuns(HISTORY_LIMIT);
      if (seq !== historySeq) return;
      history = Array.isArray(data.items) ? data.items : [];
    } catch (err) {
      if (seq !== historySeq) return;
      if (fail(err)) return;
      historyError = err.message || '无法读取体检历史';
    } finally {
      if (seq === historySeq) {
        historyLoading = false;
        render();
      }
    }
  }

  void loadDetail();
  return modal;
}

/* ------------------------------------------------------------------ */
/* 聚合卡入口：打开最近一次全量体检详情                                */
/* ------------------------------------------------------------------ */

export async function openTvboxCheckOverview({ onSessionExpired } = {}) {
  const modal = mountModal({
    title: 'TVBox 体检',
    subtitle: '范围：全部启用的 TVBox 资源；只做 HTTP 层探测。',
    width: 720,
    trapFocus: true,
    bodyHtml: `
      <div class="tvc-empty">
        <span class="tvc-empty-icon">${icon('refresh', 20)}</span>
        <div><strong>正在读取最近一次体检…</strong><small>不会发起新的体检。</small></div>
      </div>`,
    footerHtml: '<button type="button" class="btn ghost" data-close>关闭</button>',
  });
  let fetched = null;
  let loading = true;
  let error = '';
  const body = modal.bodyEl;
  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());

  const render = () => {
    if (loading) return;
    if (error) {
      body.innerHTML = `<div class="grid-note error" role="alert">
        <span class="grid-note-icon">${icon('alert', 16)}</span>
        <span class="grid-note-text"><strong>体检状态加载失败</strong><small>${escapeHtml(error)}</small></span>
        <button type="button" class="btn small ghost" data-tvc-overview-retry>重试</button>
      </div>`;
      body.querySelector('[data-tvc-overview-retry]')?.addEventListener('click', () => void load());
      return;
    }
    const summary = fetched || {};
    const lastRun = summary.lastRun || null;
    const activeRun = summary.activeRun || null;
    body.innerHTML = `<div class="tvc-overview-entry">
      <div class="tvc-panel-meta">
        <span>${Number(summary.resources) || 0} 个启用资源</span>
        <span>·</span>
        <span>${Number(summary.targets) || 0} 个目标</span>
        <span>·</span>
        <span>${Number(summary.templateResources) || 0} 个已设置模板</span>
      </div>
      ${summary.lastCheckedAt ? `<p class="tvc-muted">上次体检：${escapeHtml(formatDateTime(summary.lastCheckedAt))}</p>` : ''}
      <div class="tvc-empty">
        <div>
          <strong>${lastRun || activeRun ? '已找到体检记录' : '还没有 TVBox 体检记录'}</strong>
          <small>${lastRun || activeRun ? '点击下方按钮查看批次详情。' : '体检不会修改资源或删除任何内容。'}</small>
        </div>
        ${lastRun || activeRun ? `<button type="button" class="btn small primary" data-tvc-overview-detail>查看详情</button>` : '<button type="button" class="btn small primary" data-tvc-overview-start>立即体检</button>'}
      </div>
    </div>`;
    body.querySelector('[data-tvc-overview-detail]')?.addEventListener('click', () => {
      const run = activeRun || lastRun;
      modal.close();
      if (run?.runId) {
        void openTvboxCheckDetail(run.runId, { onSessionExpired });
      }
    });
    body.querySelector('[data-tvc-overview-start]')?.addEventListener('click', () => {
      modal.close();
      openTvboxCheckStart({
        summary,
        onSessionExpired,
        onStarted: (run) => {
          void openTvboxCheckDetail(run.runId, { onSessionExpired });
        },
      });
    });
  };

  const load = async () => {
    loading = true;
    error = '';
    body.innerHTML = '<div class="check-skeleton" aria-hidden="true"></div>';
    try {
      const data = await api.tvboxCheckSummary();
      fetched = data.summary || null;
      loading = false;
      render();
      const run = fetched?.activeRun || fetched?.lastRun;
      if (run?.runId) {
        modal.close();
        void openTvboxCheckDetail(run.runId, { onSessionExpired });
      }
    } catch (err) {
      if (err?.status === 401) {
        modal.close();
        onSessionExpired?.();
        return;
      }
      loading = false;
      error = err.message || '无法读取 TVBox 体检状态';
      render();
    }
  };

  await load();
  return modal;
}

/* ------------------------------------------------------------------ */
/* 模板编辑与预览                                                      */
/* ------------------------------------------------------------------ */

function isMultiRepoContent(content) {
  try {
    const parsed = JSON.parse(String(content || '{}'));
    return Boolean(
      parsed && !Array.isArray(parsed.lives) && Array.isArray(parsed.urls)
    );
  } catch {
    return false;
  }
}

export function openTvboxTemplateDialog(
  resource,
  { onSessionExpired, onSaved } = {}
) {
  if (!resource || resource.kind !== 'tvbox_json') return null;
  const templates = resource.tvbox || {};
  let saving = false;
  let previewing = false;
  const multiRepo = isMultiRepoContent(resource.content);

  const modal = mountModal({
    title: '体检与模板',
    subtitle: '模板只补全原值为空的 epg / logo；已有值不会覆盖，清空模板即恢复旧输出。',
    width: 720,
    trapFocus: true,
    bodyHtml: `
      <div class="tvc-template-form">
        <div class="tvc-auto-row">
          <span class="status-pill pending">自动体检未开启</span>
          <span class="tvc-muted">当前仅支持手动体检；模板保存后立即影响公开输出。</span>
        </div>
        ${multiRepo ? '<p class="tvc-warn-line">多仓索引只输出子 URL，模板不会修改子仓内容。</p>' : ''}
        <label class="field full">
          <span>EPG 模板</span>
          <input type="text" data-tvc-epg value="${escapeHtml(templates.epgTemplate || '')}" placeholder="https://epg.example/{name}.xml" spellcheck="false" autocomplete="off">
          <small>支持 <code>{name}</code> <code>{id}</code> <code>{group}</code> <code>{date}</code>；必须包含 <code>{name}</code> 或 <code>{id}</code>，最长 500 字符。</small>
          <span class="form-error" data-tvc-epg-error hidden></span>
        </label>
        <label class="field full">
          <span>台标模板</span>
          <input type="text" data-tvc-logo value="${escapeHtml(templates.logoTemplate || '')}" placeholder="https://logo.example/{name}.png" spellcheck="false" autocomplete="off">
          <small>只支持 http/https，不允许内网或本地地址；预览结果中的 query 会掩码。</small>
          <span class="form-error" data-tvc-logo-error hidden></span>
        </label>
        <div class="tvc-preview-box" data-tvc-preview>
          <p class="tvc-muted">点击“预览前 20 个频道”查看补全结果；不会下载视频。</p>
        </div>
        <p class="form-error" data-tvc-template-error hidden></p>
        <p class="tvc-muted">说明：只有 TVBox 单仓配置中的 lives[] 会应用模板；多仓索引不修改子仓内容。</p>
      </div>`,
    footerHtml: `<button type="button" class="btn ghost" data-close>取消</button><button type="button" class="btn" data-preview>预览前 20 个频道</button><button type="button" class="btn primary" data-save>保存</button>`,
  });

  const epgInput = modal.bodyEl.querySelector('[data-tvc-epg]');
  const logoInput = modal.bodyEl.querySelector('[data-tvc-logo]');
  const epgError = modal.bodyEl.querySelector('[data-tvc-epg-error]');
  const logoError = modal.bodyEl.querySelector('[data-tvc-logo-error]');
  const templateError = modal.bodyEl.querySelector('[data-tvc-template-error]');
  const previewBox = modal.bodyEl.querySelector('[data-tvc-preview]');
  const saveButton = modal.footerEl.querySelector('[data-save]');
  const previewButton = modal.footerEl.querySelector('[data-preview]');

  const clearErrors = () => {
    epgError.hidden = true;
    logoError.hidden = true;
    templateError.hidden = true;
  };

  const showError = (err) => {
    const message = err?.message || '操作失败';
    const field = err?.data?.error?.field || '';
    if (field === 'epgTemplate') {
      epgError.textContent = message;
      epgError.hidden = false;
    } else if (field === 'logoTemplate') {
      logoError.textContent = message;
      logoError.hidden = false;
    } else {
      templateError.textContent = message;
      templateError.hidden = false;
    }
  };

  const values = () => ({
    epgTemplate: epgInput.value.trim(),
    logoTemplate: logoInput.value.trim(),
  });

  const previewHtml = (result) => {
    const rows = Array.isArray(result.channels) ? result.channels : [];
    const sourceText =
      result.source === 'cache'
        ? '来自最近一次体检缓存'
        : result.source === 'fetched'
          ? '已实时解析直播列表'
          : '未解析到频道';
    const warnings = Array.isArray(result.warnings) ? result.warnings : [];
    return `
      <div class="tvc-preview-meta">
        <span class="mini-badge">${escapeHtml(sourceText)}</span>
        <span>共 ${Number(result.channelCount) || 0} 个频道${result.truncated ? '，最多显示前 20 条' : ''}</span>
      </div>
      ${result.multiRepo ? '<p class="tvc-warn-line">多仓索引只输出子 URL，模板不会修改子仓内容。</p>' : ''}
      ${warnings.length
        ? `<p class="tvc-warn-line">${warnings
            .slice(0, 3)
            .map((item) => `${escapeHtml(item.targetName || '直播列表')}：${escapeHtml(item.reasonLabel || item.reasonCode || '未完成')}`)
            .join('；')}</p>`
        : ''}
      ${rows.length
        ? `<div class="logs-table-wrap"><table class="logs-table mobile-cards tvc-preview-table">
            <thead><tr><th>频道</th><th>EPG 结果</th><th>台标结果</th></tr></thead>
            <tbody>${rows
              .map(
                (row) => `<tr>
                  <td data-label="频道">${escapeHtml(row.name || '—')}<small>${escapeHtml(row.group || '')}</small></td>
                  <td data-label="EPG">${row.epg ? `<code>${escapeHtml(row.epg)}</code>` : '—'}</td>
                  <td data-label="台标">${row.logo ? `<code>${escapeHtml(row.logo)}</code>` : '—'}</td>
                </tr>`
              )
              .join('')}</tbody>
          </table></div>`
        : '<p class="tvc-muted">当前资源没有可解析的直播频道。</p>'}`;
  };

  modal.footerEl.querySelector('[data-close]').addEventListener('click', () => modal.close());

  previewButton.addEventListener('click', async () => {
    if (previewing) return;
    previewing = true;
    clearErrors();
    previewButton.disabled = true;
    previewButton.setAttribute('aria-busy', 'true');
    previewButton.textContent = '预览中…';
    try {
      const result = await api.previewTvboxTemplates(resource.id, values());
      previewBox.innerHTML = previewHtml(result);
    } catch (err) {
      if (err?.status === 401) {
        modal.close();
        onSessionExpired?.();
        return;
      }
      showError(err);
    } finally {
      previewing = false;
      if (modal.footerEl.isConnected) {
        previewButton.disabled = false;
        previewButton.removeAttribute('aria-busy');
        previewButton.textContent = '预览前 20 个频道';
      }
    }
  });

  saveButton.addEventListener('click', async () => {
    if (saving) return;
    saving = true;
    clearErrors();
    saveButton.disabled = true;
    saveButton.setAttribute('aria-busy', 'true');
    saveButton.textContent = '保存中…';
    try {
      const data = await api.updateTvboxTemplates(resource.id, values());
      const updated = data.resource;
      if (updated) {
        resource.tvbox = updated.tvbox;
        resource.revision = updated.revision;
        onSaved?.(updated);
      }
      toast('TVBox 模板已保存', 'success', 3600);
      modal.close();
    } catch (err) {
      if (err?.status === 401) {
        modal.close();
        onSessionExpired?.();
        return;
      }
      showError(err);
    } finally {
      saving = false;
      if (modal.footerEl.isConnected) {
        saveButton.disabled = false;
        saveButton.removeAttribute('aria-busy');
        saveButton.textContent = '保存';
      }
    }
  });

  return modal;
}

import { api } from './api.js';
import { cardSkeletonRow } from './card-shell.js';
import { downloadResponse, errorMessageFor } from './error-state.js';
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
 * 1.27.0 书源合集与体检合并页
 *
 * 页面主视图只有「书源合集」卡片网格；体检明细全部收进一个 1080px 弹窗。
 * 本模块负责：汇总条、合集卡片、每卡摘要（30 秒缓存）、体检弹窗（列表/
 * 历史/设置同层视图）、行内展开、轮询与限频倒计时。
 *
 * 每卡摘要复用现有 overview 接口的 collectionId 参数，不新增 API，也不
 * 修改体检算法、数据表或公开链接。
 */

const STATUS_FILTERS = [
  ['all', '全部'],
  ['pass', '通过'],
  ['suspect', '疑似'],
  ['unknown', '未知'],
  ['unchecked', '未体检'],
];

const FILTER_STAT_KEYS = {
  pass: 'passed',
  suspect: 'suspect',
  unknown: 'unknown',
  unchecked: 'unchecked',
};

const CARD_SUMMARY_TTL = 30_000;
const CARD_SUMMARY_POOL = 3;
const MODAL_PAGE_SIZE = 50;

const summaryCache = new Map();

let active = null;

export function unmountBookSourceChecks() {
  if (!active) return;
  active.destroy();
  active = null;
}

/*
 * 冷启动骨架：全局资源尚未到达时先用同尺寸卡片占位，
 * 避免书源页在慢接口下空白；结构与真实页面一致（汇总条 + 卡片网格）。
 */
export function bookSourceSkeletonHtml() {
  return `<div class="bs-page">
    ${summaryLoadingHtml()}
    <div class="grid resource-grid collection-grid" id="collection-grid">${cardSkeletonRow(3)}</div>
  </div>`;
}

export function applyBookSourceChecksSearch(keyword) {
  active?.setSearch(keyword || '');
}

function summaryLoadingHtml() {
  return `
    <section class="panel bs-summary" id="bs-summary" aria-label="书源体检汇总">
      <div class="bs-summary-head">
        <div class="bs-summary-title"><span class="bs-summary-icon">${icon('book', 17)}</span><h2>体检汇总</h2></div>
        <span class="status-pill">${icon('clock', 13)}自动体检 —</span>
        <div class="bs-summary-actions">
          <button type="button" class="btn primary" disabled>${icon('shield', 14)}<span>全部体检</span></button>
          <button type="button" class="btn ghost" data-bs-open-all>${icon('list', 14)}<span>体检详情</span></button>
          <button type="button" class="btn ghost" data-bs-open-history>${icon('clock', 14)}<span>体检历史</span></button>
          <button type="button" class="btn ghost" data-bs-open-settings>${icon('settings', 14)}<span>体检设置</span></button>
        </div>
      </div>
      <div class="bs-summary-chips" aria-hidden="true">
        <span class="check-chip check-chip-skeleton"></span>
        <span class="check-chip check-chip-skeleton"></span>
        <span class="check-chip check-chip-skeleton"></span>
        <span class="check-chip check-chip-skeleton"></span>
      </div>
      <div class="bs-summary-meta">正在读取体检汇总…</div>
    </section>`;
}

export async function mountBookSourceChecks(root, context = {}) {
  unmountBookSourceChecks();
  const controller = createController(root, context);
  active = controller;
  await controller.load();
  if (context.initialView) controller.openInitialView(context.initialView);
  return controller;
}

/* ------------------------------ 小工具 ------------------------------ */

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

function chipHtml(label, value, tone, title, extra = '') {
  return `<span class="check-chip ${tone}" title="${escapeHtml(title)}"><strong>${Number(value) || 0}</strong><small>${label}${extra}</small></span>`;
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

async function runPool(tasks, limit) {
  let index = 0;
  const workers = Array.from(
    { length: Math.min(limit, tasks.length) },
    async () => {
      while (index < tasks.length) {
        const current = tasks[index++];
        await current();
      }
    }
  );
  await Promise.all(workers);
}

/* ------------------------------ 行卡片片段 ------------------------------ */

function cardSummaryParts(collection, summaryEntry) {
  const resourceSourceTotal = Number(collection.stats?.bookSources) || 0;
  if (!summaryEntry || summaryEntry.state === 'loading') {
    return {
      status: `<span class="status-pill pending">${icon('refresh', 13, 'bs-spin')}读取中</span>`,
      state: '',
      health: `<div class="collection-health-skeleton" aria-label="正在读取体检摘要"><span></span><span></span><span></span><span></span></div>`,
      checkLabel: '体检',
      checkDisabled: true,
      checkTitle: '正在读取体检摘要',
      classes: 'is-loading',
      last: '最近体检 —',
      stale: false,
      refreshing: false,
    };
  }
  if (summaryEntry.state === 'error') {
    return {
      status: `<span class="status-pill warn">${icon('alert', 13)}结果不可读</span>`,
      state: '体检摘要读取失败 · 重试',
      health: `<div class="collection-health-error"><span>—</span><button type="button" class="link-btn" data-bs-card-summary-retry="${collection.id}">重试</button></div>`,
      checkLabel: '体检',
      checkDisabled: false,
      checkTitle: '摘要读取失败，仍可手动发起体检',
      classes: 'is-unreadable',
      last: '最近体检 —',
      stale: false,
      refreshing: false,
    };
  }

  const summary = summaryEntry.data || {};
  const passed = Number(summary.passed) || 0;
  const suspect = Number(summary.suspect) || 0;
  const unknown = Number(summary.unknown) || 0;
  const unchecked = Number(summary.unchecked) || 0;
  const probeable = Number(summary.probeableTotal) || 0;
  const parseError = Number(summary.parseErrorCount) || 0;
  const sourceTotal = Number(summary.sourceTotal) || 0;
  const disabled = collection.enabled === false;
  const refreshing = summaryEntry.refreshing === true;
  const last = summary.lastCheckedAt
    ? `最近体检 ${timeAgo(summary.lastCheckedAt)}`
    : '最近体检 —';
  const lastTitle = summary.lastCheckedAt ? formatDateTime(summary.lastCheckedAt) : '尚未体检';
  let status = `<span class="status-pill">${icon('clock', 13)}未体检</span>`;
  let state = '';
  let classes = '';
  let checkDisabled = false;
  let checkTitle = '立即体检本合集';

  if (parseError > 0) {
    status = `<span class="status-pill bad">${icon('alert', 13)}内容无法解析</span>`;
    state = '已跳过体检';
    classes = 'is-parse-error';
    checkDisabled = true;
    checkTitle = '合集内容无法解析，已跳过体检';
  } else if (probeable === 0) {
    status = `<span class="status-pill">${icon('clock', 13)}未体检</span>`;
    state = '0 个书源 · 无可体检书源';
    classes = 'is-empty';
    checkDisabled = true;
    checkTitle = '合集没有可体检的书源';
  } else if (suspect > 0) {
    status = `<span class="status-pill bad">${icon('alert', 13)}有异常</span>`;
    const checked = passed + suspect + unknown;
    state =
      checked > 0 && suspect === checked
        ? '全部疑似'
        : `${suspect} 条疑似失效${refreshing ? ' · 更新中' : ''}`;
    classes = 'is-attention';
  } else if (passed > 0) {
    status = `<span class="status-pill on">${icon('check', 13)}正常</span>`;
    state = refreshing ? '更新中' : '';
  } else if (unknown > 0) {
    status = `<span class="status-pill warn">${icon('info', 13)}未知</span>`;
    state = `${unknown} 条结果未知${refreshing ? ' · 更新中' : ''}`;
  } else if (unchecked > 0 || sourceTotal > 0 || resourceSourceTotal > 0) {
    status = `<span class="status-pill">${icon('clock', 13)}未体检</span>`;
    state = '';
  }

  if (disabled && parseError === 0) {
    state = '已停用 · 不参与全部体检';
    classes += ' is-disabled';
  } else if (summary.expired > 0 && parseError === 0) {
    state = '结果已过期，数字为上次结果';
    classes += ' is-stale';
  }

  const health = `<div class="check-summary collection-health">
    ${chipHtml('通过', passed, 'ok', '网络可达；不代表搜索、目录、正文规则可用')}
    ${chipHtml('疑似', suspect, suspect ? 'bad' : '', 'DNS/连接/TLS 失败、404/410/5xx 或明确挑战')}
    ${chipHtml('未知', unknown, unknown ? 'warn' : '', '登录/验证码、429、来源不明等拿不准的情况')}
    ${chipHtml('未体检', unchecked, '', '尚未体检或结果已超过 30 天')}
  </div>`;

  return {
    status,
    state,
    health,
    checkLabel: '体检',
    checkDisabled,
    checkTitle,
    classes,
    last,
    lastTitle,
    stale: Number(summary.expired) > 0,
    refreshing,
  };
}

function cardCheckButtonHtml(collection, parts, activeRun, limited) {
  const running = Boolean(activeRun);
  const disabled = parts.checkDisabled || running || limited;
  let label = parts.checkLabel;
  let title = parts.checkTitle;
  let until = '';
  if (running) {
    label = '体检中';
    title = '已有体检批次在运行';
  } else if (limited && !parts.checkDisabled) {
    label = '限频中';
    title = '手动体检每 5 分钟只能发起一次';
    until = limited.nextAllowedAt || '';
  }
  return `<button type="button" class="btn ghost small collection-check-btn" data-bs-card-check="${collection.id}"
    ${disabled ? 'disabled' : ''} title="${escapeHtml(title)}" ${until ? `data-bs-card-until="${escapeHtml(until)}"` : ''}>
    ${icon('refresh', 13)}<span data-bs-card-run-label>${escapeHtml(label)}</span></button>`;
}

/* ------------------------------ 控制器 ------------------------------ */

function createController(root, context) {
  let data = null;
  let loading = true;
  let error = '';
  let resources = Array.isArray(context.resources) ? context.resources.slice() : [];
  let search = String(context.search || '');
  let destroyed = false;
  let requestSeq = 0;
  let summarySeq = 0;
  let cardSummaries = new Map();
  let activeRun = null;
  let runningScope = null;
  let pollTimer = null;
  let tickTimer = null;
  let pollFailures = 0;
  let modal = null;
  let scopeModal = null;
  let moreMenuOpen = false;
  let lastModalFocus = '';

  const fail = (err) => {
    if (err?.status === 401) {
      context.onSessionExpired?.();
      return true;
    }
    return false;
  };

  const currentRateLimit = () => data?.rateLimit || { limited: false };

  const filteredCollections = () => {
    const keyword = search.trim().toLowerCase();
    return resources.filter(
      (resource) =>
        resource.kind === 'legado_book_source' &&
        (!keyword || String(resource.name || '').toLowerCase().includes(keyword))
    );
  };

  const collectionById = (id) => resources.find((resource) => resource.id === Number(id));

  function summaryFor(collection) {
    const cached = summaryCache.get(collection.id);
    if (cached && Date.now() - cached.at < CARD_SUMMARY_TTL) {
      const entry = { state: 'ok', data: cached.data, error: '', refreshing: false };
      cardSummaries.set(collection.id, entry);
      return entry;
    }
    if (!cardSummaries.has(collection.id)) {
      cardSummaries.set(collection.id, { state: 'loading', data: null, error: '', refreshing: false });
    }
    return cardSummaries.get(collection.id);
  }

  function isCollectionRunning(collectionId) {
    if (!activeRun) return false;
    if (!runningScope) return true;
    if (runningScope.mode === 'all') return true;
    return runningScope.ids.includes(Number(collectionId));
  }

  function cardHtml(collection) {
    const entry = summaryFor(collection);
    const parts = cardSummaryParts(collection, entry);
    const running = isCollectionRunning(collection.id);
    const limited = currentRateLimit();
    const status = running
      ? `<span class="status-pill pending">${icon('refresh', 13, 'bs-spin')}体检中</span>`
      : parts.status;
    const stateLine = running ? '正在体检…' : parts.state;
    const staleMark = parts.stale
      ? '<span class="collection-stale" title="结果已过期，数字为上次结果">旧</span>'
      : '';
    const checkButton = cardCheckButtonHtml(
      collection,
      parts,
      running ? activeRun : null,
      limited
    );
    const publicPath = collection.publicPath || '';
    return `
      <article class="resource-card collection-card ${parts.classes} ${running ? 'is-checking' : ''}"
        data-resource-id="${collection.id}"
        data-collection-check-id="${collection.id}"
        role="link" tabindex="0"
        aria-label="编辑书源合集：${escapeHtml(collection.name)}">
        <div class="card-top">
          <span class="kind-chip kind-book">${icon('book', 13)}书源合集</span>
          <button type="button" class="icon-btn card-copy" data-copy-link="${collection.id}"
            title="复制公开链接" aria-label="复制书源合集「${escapeHtml(collection.name)}」的公开链接">${icon('link', 15)}</button>
        </div>
        <h3 class="card-title" title="${escapeHtml(collection.name)}">${escapeHtml(collection.name)}</h3>
        <div class="card-path" title="${escapeHtml(publicPath)}">${escapeHtml(publicPath || '公开路径未生成')}</div>
        <p class="card-desc">${escapeHtml(collection.description || '暂无描述')}</p>
        <div class="card-meta collection-meta">
          <span>${Number(collection.stats?.bookSources) || 0} 个书源</span>
          <span class="meta-dot">·</span>
          <span class="check-time" data-collection-last title="${escapeHtml(parts.lastTitle || '尚未体检')}">${escapeHtml(parts.last)}</span>
        </div>
        <div class="card-extension">
          <div class="collection-state-line">
            <span data-collection-status>${status}</span>
            <span class="collection-state-text" data-collection-state title="${escapeHtml(stateLine || '')}">${escapeHtml(stateLine || '')}</span>
          </div>
          <div class="collection-health-slot ${parts.refreshing ? 'is-refreshing' : ''}" data-collection-health>
            ${parts.health}
            ${staleMark}
          </div>
        </div>
        <div class="card-foot collection-foot">
          <span class="card-foot-left">
            <button type="button" class="status-btn ${collection.enabled === false ? 'off' : ''}"
              data-toggle-resource="${collection.id}"
              aria-pressed="${collection.enabled === false ? 'false' : 'true'}"
              title="${collection.enabled === false ? '点击启用' : '点击停用，停用后不参与全部体检'}">
              <i></i>${collection.enabled === false ? '已停用' : '已发布'}
            </button>
          </span>
          <div class="card-foot-right">
            <span class="card-ops collection-actions">
              ${checkButton}
              <button type="button" class="btn small" data-bs-open-check="${collection.id}">体检详情</button>
            </span>
            <span class="card-edit">编辑 ${icon('arrowRight', 13)}</span>
          </div>
        </div>
      </article>`;
  }

  function summaryErrorHtml() {
    return `
      <section class="panel bs-summary" id="bs-summary" aria-label="书源体检汇总">
        <div class="bs-summary-head">
          <div class="bs-summary-title"><span class="bs-summary-icon">${icon('book', 17)}</span><h2>体检汇总</h2></div>
          <span class="status-pill warn">${icon('alert', 13)}结果不可读</span>
          <div class="bs-summary-actions">
            <button type="button" class="btn primary" disabled>${icon('shield', 14)}<span>全部体检</span></button>
            <button type="button" class="btn ghost" data-bs-open-all>${icon('list', 14)}<span>体检详情</span></button>
            <button type="button" class="btn ghost" data-bs-open-history>${icon('clock', 14)}<span>体检历史</span></button>
            <button type="button" class="btn ghost" data-bs-open-settings>${icon('settings', 14)}<span>体检设置</span></button>
          </div>
        </div>
        <div class="bs-summary-chips">
          <span class="check-chip"><strong>—</strong><small>通过</small></span>
          <span class="check-chip"><strong>—</strong><small>疑似</small></span>
          <span class="check-chip"><strong>—</strong><small>未知</small></span>
          <span class="check-chip"><strong>—</strong><small>未体检</small></span>
        </div>
        <div class="bs-summary-meta">
          <span>体检汇总读取失败</span>
          <button type="button" class="link-btn" data-bs-retry>重试</button>
        </div>
      </section>`;
  }

  function summaryHtml() {
    if (!data && loading) return summaryLoadingHtml();
    if (!data && error) return summaryErrorHtml();
    const summary = data.summary || {};
    const autoEnabled = Boolean(summary.autoEnabled);
    const autoHours = Number(summary.autoIntervalHours) || 24;
    const limited = currentRateLimit();
    const runDisabled =
      Boolean(activeRun) ||
      limited.limited ||
      Number(summary.probeableTotal) === 0;
    const runLabel = activeRun
      ? `体检中 ${Number(activeRun.done) || 0}/${Number(activeRun.total) || 0}`
      : limited.limited
        ? `${countdownText(limited.nextAllowedAt)}可体检`
        : '全部体检';
    const runTitle = activeRun
      ? '已有体检批次在运行'
      : limited.limited
        ? '手动体检每 5 分钟只能发起一次'
        : Number(summary.probeableTotal) === 0
          ? '没有可体检的书源'
          : '打开范围选择后开始体检';
    const lastChecked = summary.lastCheckedAt
      ? `<span title="${escapeHtml(formatDateTime(summary.lastCheckedAt))}">上次体检 ${escapeHtml(timeAgo(summary.lastCheckedAt))}</span>`
      : '<span>尚未体检</span>';
    const meta = [
      `可体检 ${Number(summary.probeableTotal) || 0} 条`,
      `启用合集 ${Number(summary.enabledCollections) || 0} 个`,
      lastChecked,
    ];
    if (summary.expired) {
      meta.push(`<span title="超过 30 天的结果按未知保留，不排除">${Number(summary.expired)} 条结果已过期</span>`);
    }
    if (summary.parseErrorCount) {
      meta.push(`<span title="内容无法解析的合集不会发起体检">${Number(summary.parseErrorCount)} 个合集内容无法解析</span>`);
    }
    if (summary.disabledSources) {
      meta.push(`<span title="已停用书源不参与全部体检">${Number(summary.disabledSources)} 条书源已停用</span>`);
    }
    return `
      <section class="panel bs-summary" id="bs-summary" aria-label="书源体检汇总">
        <div class="bs-summary-head">
          <div class="bs-summary-title"><span class="bs-summary-icon">${icon('book', 17)}</span><h2>体检汇总</h2></div>
          <span class="status-pill ${autoEnabled ? 'on' : ''}">${icon('clock', 13)}${autoEnabled ? `自动体检 · 每 ${autoHours} 小时` : '自动体检已关闭'}</span>
          <div class="bs-summary-actions">
            <button type="button" class="btn primary" data-bs-run-all ${runDisabled ? 'disabled' : ''} title="${escapeHtml(runTitle)}">
              ${icon('shield', 14)}<span data-bs-run-all-label>${escapeHtml(runLabel)}</span>
            </button>
            <button type="button" class="btn ghost" data-bs-open-all>${icon('list', 14)}<span>体检详情</span></button>
            <button type="button" class="btn ghost" data-bs-open-history>${icon('clock', 14)}<span>体检历史</span></button>
            <button type="button" class="btn ghost" data-bs-open-settings>${icon('settings', 14)}<span>体检设置</span></button>
            <details class="more-menu" data-bs-more-menu>
              <summary class="btn ghost" aria-label="更多体检操作">${icon('more', 14)}<span>更多</span>${icon('chevronDown', 12)}</summary>
              <div class="more-menu-panel">
                <button type="button" class="more-menu-item" data-bs-create-aggregate>${icon('link', 14)}创建网络可达订阅</button>
                <button type="button" class="more-menu-item" data-bs-aggregates>${icon('shield', 14)}打开聚合配置</button>
              </div>
            </details>
          </div>
        </div>
        <div class="bs-summary-chips">
          ${chipHtml('通过', summary.passed, 'ok', '网络可达；不代表搜索、目录、正文规则可用')}
          ${chipHtml('疑似', summary.suspect, summary.suspect ? 'bad' : '', 'DNS/连接/TLS 失败、404/410/5xx 或明确挑战')}
          ${chipHtml('未知', summary.unknown, summary.unknown ? 'warn' : '', '登录/验证码、429、来源不明等拿不准的情况')}
          ${chipHtml('未体检', summary.unchecked, '', '尚未体检或结果已超过 30 天')}
        </div>
        <div class="bs-summary-meta">
          ${meta.map((item) => `<span>${item}</span>`).join('<span class="bs-meta-dot">·</span>')}
          ${error ? `<span class="bs-summary-refresh-error">刷新失败，显示上次结果 <button type="button" class="link-btn" data-bs-retry>重试</button></span>` : ''}
        </div>
        ${activeRun ? progressHtml(activeRun, 'page') : ''}
        <p class="check-disclaimer">通过只代表网络可达，不代表搜索/目录/正文可用；本功能不会自动删除或停用书源。</p>
      </section>`;
  }

  function progressHtml(run, where = 'page') {
    if (!run) return '';
    const started = Date.parse(run.startedAt) || Date.now();
    const elapsed = Math.max(0, Math.round((Date.now() - started) / 1000));
    const total = Number(run.total) || 0;
    const checked = Number(run.done ?? run.checked) || 0;
    const remaining = Math.max(0, total - checked);
    const percent = total ? Math.min(100, Math.round((checked / total) * 100)) : 0;
    return `
      <div class="bs-run-progress ${where === 'modal' ? 'bs-modal-run-progress' : ''}" id="${where === 'modal' ? 'bs-modal-run-progress' : 'bs-run-progress'}" data-bs-run-id="${escapeHtml(run.runId)}">
        <div class="bs-run-head">
          <span class="status-pill pending">${icon('refresh', 13, 'bs-spin')}体检中</span>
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
        </div>
        <p class="bs-run-status" data-bs-run-status role="status"></p>
      </div>`;
  }

  function emptyGridHtml() {
    if (!resources.length) {
      return `<div class="empty">
        <div class="empty-icon">${icon('book', 26)}</div>
        <h2>还没有书源合集</h2>
        <p>先新建或导入书源合集，才能进行网络可达性体检。</p>
        <div class="empty-actions">
          <button type="button" class="btn ghost" data-bs-ai-create>${icon('sparkles', 16)}AI 生成</button>
          <button type="button" class="btn primary" data-bs-create-book-source>${icon('plus', 16)}新建书源合集</button>
        </div>
      </div>`;
    }
    return `<div class="empty">
      <div class="empty-icon">${icon('search', 26)}</div>
      <h2>没有匹配的书源合集</h2>
      <p>页面搜索只筛选合集名称，单条书源请到体检详情的搜索框查找。</p>
      <div class="empty-actions"><button type="button" class="btn ghost" data-bs-clear-search>清除搜索</button></div>
    </div>`;
  }

  function gridHtml() {
    const collections = filteredCollections();
    if (!collections.length) return emptyGridHtml();
    return collections.map(cardHtml).join('');
  }

  function render() {
    if (destroyed || !root.isConnected) return;
    root.innerHTML = `<div class="bs-page">
      ${summaryHtml()}
      <div class="grid resource-grid collection-grid" id="collection-grid">${gridHtml()}</div>
    </div>`;
    paintRunButtons();
    paintCountdowns();
  }

  function patchCard(collectionId) {
    const collection = collectionById(collectionId);
    if (!collection) return;
    const card = root.querySelector(
      `[data-collection-check-id="${Number(collectionId)}"]`
    );
    if (!card) return;
    const entry = summaryFor(collection);
    const parts = cardSummaryParts(collection, entry);
    const running = isCollectionRunning(collection.id);
    const limited = currentRateLimit();
    card.className = `resource-card collection-card ${parts.classes} ${running ? 'is-checking' : ''}`;
    const statusEl = card.querySelector('[data-collection-status]');
    if (statusEl) {
      statusEl.innerHTML = running
        ? `<span class="status-pill pending">${icon('refresh', 13, 'bs-spin')}体检中</span>`
        : parts.status;
    }
    const stateLine = running ? '正在体检…' : parts.state;
    const stateEl = card.querySelector('[data-collection-state]');
    if (stateEl) {
      stateEl.textContent = stateLine || '';
      stateEl.title = stateLine || '';
    }
    const lastEl = card.querySelector('[data-collection-last]');
    if (lastEl) {
      lastEl.textContent = parts.last;
      lastEl.title = parts.lastTitle || '尚未体检';
    }
    const healthEl = card.querySelector('[data-collection-health]');
    if (healthEl) {
      healthEl.classList.toggle('is-refreshing', parts.refreshing);
      healthEl.innerHTML =
        parts.health +
        (parts.stale
          ? '<span class="collection-stale" title="结果已过期，数字为上次结果">旧</span>'
          : '');
    }
    const actions = card.querySelector('.collection-actions');
    if (actions) {
      // 体检进行中每 1.5s 轮询会反复调用 patchCard。操作按钮必须原地更新，
      // 不能整块 innerHTML 重建：正在聚焦的「体检详情」按钮一旦被替换成
      // 游离节点，浏览器会把焦点丢回 BODY，违反关闭弹窗后的焦点恢复要求。
      let checkButton = actions.querySelector('[data-bs-card-check]');
      if (!checkButton || checkButton.dataset.bsCardCheck !== String(collection.id)) {
        checkButton?.remove();
        actions.insertAdjacentHTML(
          'afterbegin',
          cardCheckButtonHtml(collection, parts, running ? activeRun : null, limited)
        );
      }
      let detailButton = actions.querySelector('[data-bs-open-check]');
      if (!detailButton || detailButton.dataset.bsOpenCheck !== String(collection.id)) {
        detailButton?.remove();
        detailButton = document.createElement('button');
        detailButton.type = 'button';
        detailButton.className = 'btn small';
        detailButton.dataset.bsOpenCheck = String(collection.id);
        detailButton.textContent = '体检详情';
        actions.append(detailButton);
      }
    }
    // 原地刷新「体检」按钮的文案/禁用/限频提示，保持节点稳定。
    paintRunButtons();
    paintCountdowns();
  }

  function patchAllCards() {
    for (const collection of filteredCollections()) patchCard(collection.id);
  }

  function paintSummaryRunButton() {
    const button = root.querySelector('[data-bs-run-all]');
    const label = root.querySelector('[data-bs-run-all-label]');
    if (!button || !label) return;
    if (activeRun) {
      label.textContent = `体检中 ${Number(activeRun.done) || 0}/${Number(activeRun.total) || 0}`;
      button.disabled = true;
      return;
    }
    const limit = currentRateLimit();
    if (limit.limited) {
      label.textContent = `${fmtClock(limit.retryAfterSeconds)} 后可体检`;
      button.disabled = true;
      return;
    }
    label.textContent = '全部体检';
    const total = Number(data?.summary?.probeableTotal) || 0;
    button.disabled = total === 0;
    button.title = total === 0 ? '没有可体检的书源' : '打开范围选择后开始体检';
  }

  function paintCardCheckButtons() {
    if (!data) return;
    const limit = currentRateLimit();
    for (const collection of filteredCollections()) {
      const button = root.querySelector(`[data-bs-card-check="${collection.id}"]`);
      if (!button) continue;
      const entry = summaryFor(collection);
      const parts = cardSummaryParts(collection, entry);
      const running = isCollectionRunning(collection.id);
      const disabled = parts.checkDisabled || Boolean(activeRun) || limit.limited;
      button.disabled = disabled;
      const label = button.querySelector('[data-bs-card-run-label]');
      if (label) {
        label.textContent = running
          ? '体检中'
          : limit.limited && !parts.checkDisabled
            ? '限频中'
            : parts.checkLabel;
      }
      if (limit.limited && !parts.checkDisabled && !activeRun) {
        button.dataset.bsCardUntil = limit.nextAllowedAt || '';
        button.title = '手动体检每 5 分钟只能发起一次';
      } else {
        delete button.dataset.bsCardUntil;
        button.title = running
          ? '已有体检批次在运行'
          : parts.checkTitle;
      }
    }
  }

  function paintRunButtons() {
    paintSummaryRunButton();
    paintCardCheckButtons();
  }

  function paintCountdowns() {
    const limit = currentRateLimit();
    if (!activeRun && limit.limited) {
      const remain = Date.parse(limit.nextAllowedAt) - Date.now();
      const suffix = Number.isFinite(remain) && remain > 0 ? `${fmtClock(remain / 1000)} 后可体检` : '';
      if (remain <= 0) {
        data.rateLimit = { limited: false };
        paintRunButtons();
        if (modal) paintModalCountdowns();
      } else {
        const label = root.querySelector('[data-bs-run-all-label]');
        if (label) label.textContent = suffix;
        root.querySelectorAll('[data-bs-card-until]').forEach((button) => {
          const labelEl = button.querySelector('[data-bs-card-run-label]');
          if (labelEl) labelEl.textContent = suffix;
        });
      }
    }
    for (const button of root.querySelectorAll('[data-bs-single-until]')) {
      const until = button.dataset.bsSingleUntil;
      const remain = Date.parse(until) - Date.now();
      if (!Number.isFinite(remain) || remain <= 0) {
        button.disabled = false;
        button.innerHTML = `${icon('refresh', 13)}复检`;
        button.removeAttribute('data-bs-single-until');
      } else {
        button.textContent = `${fmtClock(remain / 1000)} 后复检`;
      }
    }
    if (activeRun) {
      const started = Date.parse(activeRun.startedAt) || Date.now();
      root.querySelectorAll('[data-bs-elapsed]').forEach((el) => {
        el.textContent = fmtClock((Date.now() - started) / 1000);
      });
    }
    if (modal) paintModalCountdowns();
  }

  /* ---------------------- 卡片摘要异步加载 ---------------------- */

  async function loadCardSummaries({ force = false, ids = null } = {}) {
    if (destroyed) return;
    const collections = resources.filter(
      (resource) =>
        resource.kind === 'legado_book_source' &&
        (!ids || ids.includes(resource.id))
    );
    const token = ++summarySeq;
    const tasks = [];
    for (const collection of collections) {
      const cached = summaryCache.get(collection.id);
      const fresh = cached && Date.now() - cached.at < CARD_SUMMARY_TTL;
      const existing = cardSummaries.get(collection.id);
      if (!force && fresh && existing?.state === 'ok') continue;
      if (!force && existing?.state === 'loading' && existing.loadingFor === token) continue;
      cardSummaries.set(collection.id, {
        state: existing?.data ? 'ok' : 'loading',
        data: existing?.data || null,
        error: '',
        refreshing: Boolean(existing?.data),
        loadingFor: token,
      });
      patchCard(collection.id);
      tasks.push(async () => {
        try {
          const result = await api.bookSourceChecks({
            status: 'all',
            collectionId: collection.id,
            q: '',
            page: 1,
            pageSize: 1,
          });
          if (destroyed || token !== summarySeq) return;
          summaryCache.set(collection.id, { at: Date.now(), data: result.summary || {} });
          cardSummaries.set(collection.id, {
            state: 'ok',
            data: result.summary || {},
            error: '',
            refreshing: false,
          });
        } catch (err) {
          if (fail(err)) return;
          if (destroyed || token !== summarySeq) return;
          cardSummaries.set(collection.id, {
            state: 'error',
            data: null,
            error: err.message || '体检摘要读取失败',
            refreshing: false,
          });
        }
        patchCard(collection.id);
      });
    }
    await runPool(tasks, CARD_SUMMARY_POOL);
  }

  /* ---------------------- 页面数据 ---------------------- */

  async function load({ silent = false } = {}) {
    const seq = ++requestSeq;
    if (!silent || !data) {
      loading = true;
      if (!data) render();
    }
    try {
      const next = await api.bookSourceChecks({
        status: 'all',
        collectionId: '',
        q: '',
        page: 1,
        pageSize: 1,
      });
      if (destroyed || seq !== requestSeq) return;
      data = next;
      activeRun = next.activeRun || null;
      if (!activeRun) runningScope = null;
      error = '';
      loading = false;
      // 首次渲染时先按缓存/骨架生成卡片，再异步补每卡摘要。
      for (const collection of resources) {
        if (collection.kind !== 'legado_book_source') continue;
        const cached = summaryCache.get(collection.id);
        if (cached && Date.now() - cached.at < CARD_SUMMARY_TTL) {
          cardSummaries.set(collection.id, {
            state: 'ok',
            data: cached.data,
            error: '',
            refreshing: false,
          });
        } else if (!cardSummaries.has(collection.id)) {
          cardSummaries.set(collection.id, {
            state: 'loading',
            data: null,
            error: '',
            refreshing: false,
          });
        }
      }
      render();
      if (activeRun) schedulePoll();
      void loadCardSummaries();
    } catch (err) {
      if (fail(err)) return;
      if (destroyed || seq !== requestSeq) return;
      error = err.message || '无法读取书源体检';
      loading = false;
      render();
      if (data) toast(error, 'error', 5200);
      void loadCardSummaries();
    }
  }

  function setSearch(keyword) {
    const nextSearch = String(keyword || '');
    if (nextSearch === search) return;
    search = nextSearch;
    render();
  }

  function setResources(next) {
    const nextResources = Array.isArray(next) ? next.slice() : [];
    // 页面初始化末尾会再 paint 一次（如加载代理订阅元数据后）；资源未变化时
    // 不能重建 DOM，否则会打断刚建立的焦点/滚动位置。
    const unchanged =
      nextResources.length === resources.length &&
      nextResources.every((item, index) => item === resources[index]);
    resources = nextResources;
    if (!unchanged) {
      render();
      void loadCardSummaries();
    }
  }

  /* ---------------------- 发起体检 ---------------------- */

  async function startCollectionCheck(collection, button) {
    if (!collection || button?.disabled) return;
    if (activeRun) {
      toast('已有体检批次在运行，请等待完成或先取消', 'warn');
      return;
    }
    const original = button?.innerHTML || '';
    if (button) {
      button.disabled = true;
      const label = button.querySelector('[data-bs-card-run-label]');
      if (label) label.textContent = '正在创建…';
      else button.textContent = '正在创建…';
    }
    try {
      const { run } = await api.startBookSourceCheckRun({
        mode: 'selected',
        resourceIds: [collection.id],
      });
      if (destroyed) return;
      activeRun = run;
      runningScope = { mode: 'selected', ids: [collection.id] };
      toast('体检已开始', 'success');
      render();
      schedulePoll();
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 409) {
        toast('已有体检批次在运行，请等待完成或先取消', 'warn');
        await load({ silent: true });
      } else if (err.status === 429) {
        const retry = Number(err.data?.error?.retryAfterSeconds) || 0;
        toast(`手动体检限频中，${fmtClock(retry)} 后可再次发起`, 'warn');
        await load({ silent: true });
      } else if (err.status === 400) {
        toast(err.message || '该合集没有可体检的书源', 'warn');
      } else {
        toast(err.message || '无法发起体检', 'error');
        if (button?.isConnected) {
          button.disabled = false;
          button.innerHTML = original;
        }
      }
    }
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
      root.querySelectorAll('[data-bs-run-status]').forEach((status) => {
        status.textContent = '已请求取消，正在停止…';
      });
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
    runningScope = null;
    if (run.cancelled) toast('体检已取消，未开始的条目未写入结果', 'warn', 4200);
    else if (run.timedOut) toast('已到 5 分钟上限，未开始的条目未写入结果', 'warn', 5200);
    else {
      toast(
        `体检完成：通过 ${Number(run.passed) || 0}，疑似失效 ${Number(run.suspect) || 0}，未知 ${Number(run.unknown) || 0}`,
        run.suspect ? 'warn' : 'success',
        4200
      );
    }
    await load({ silent: true });
    await loadCardSummaries({ force: true });
    if (modal) {
      if (modal.view === 'list') await modalLoad({ silent: true });
      else if (modal.view === 'history') await loadModalHistory();
      else renderModal();
    }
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
        paintProgressBlocks();
        patchAllCards();
        paintRunButtons();
        if (modal?.view === 'list') paintModalProgress();
        schedulePoll();
      } catch (err) {
        if (fail(err)) return;
        if (err.status === 404) {
          activeRun = null;
          runningScope = null;
          toast('批次已中断或不存在', 'warn');
          load({ silent: true });
          return;
        }
        pollFailures += 1;
        root.querySelectorAll('[data-bs-run-status]').forEach((status) => {
          if (pollFailures >= 2) status.textContent = '进度更新失败，正在重试…';
        });
        schedulePoll();
      }
    }, 1500);
  }

  function paintProgressBlocks() {
    const page = root.querySelector('#bs-run-progress');
    if (page) {
      const holder = document.createElement('div');
      holder.innerHTML = progressHtml(activeRun, 'page');
      page.replaceWith(holder.firstElementChild);
    }
    const inModal = modal?.controller.bodyEl.querySelector('#bs-modal-run-progress');
    if (inModal) {
      const holder = document.createElement('div');
      holder.innerHTML = progressHtml(activeRun, 'modal');
      inModal.replaceWith(holder.firstElementChild);
    }
  }

  function paintModalProgress() {
    if (!modal || modal.view !== 'list') return;
    const holder = modal.controller.bodyEl.querySelector('[data-bs-modal-progress-slot]');
    if (!holder) return;
    holder.innerHTML = activeRun ? progressHtml(activeRun, 'modal') : '';
  }

  /* ---------------------- 范围选择弹窗 ---------------------- */

  function openScope() {
    if (activeRun) {
      toast('已有体检批次在运行，请等待完成或先取消', 'warn');
      return;
    }
    let mode = 'all';
    const selected = new Set();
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
        parseError:
          Boolean(extra?.parseError) ||
          Boolean((data?.summary?.parseErrors || []).some((item) => item.id === collection.id)),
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
          ${(data?.collections || [])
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
      if (estimate.rateLimit?.limited) warnings.push(`手动体检限频中，${countdownText(estimate.rateLimit.nextAllowedAt)}后可再次发起。`);
      if (estimate.activeRun) warnings.push('已有体检批次在运行，请等待完成或先取消。');
      if (estimate.parseErrorCount) warnings.push(`${estimate.parseErrorCount} 个合集内容无法解析，已跳过。`);
      if (estimate.disabledSources) warnings.push(`${estimate.disabledSources} 条已停用书源不参与。`);
      estimateEl.innerHTML = `
        <div class="bs-estimate-main">预计 <strong>${total}</strong> 条唯一书源（去重后）</div>
        ${warnings.map((warning) => `<div class="agg-warning-box">${icon('info', 14)}<span>${escapeHtml(warning)}</span></div>`).join('')}`;
      startBtn.disabled =
        starting ||
        total === 0 ||
        Boolean(estimate.rateLimit?.limited) ||
        Boolean(estimate.activeRun);
      startBtn.title =
        total === 0
          ? '所选合集没有可体检的书源'
          : estimate.rateLimit?.limited
            ? '手动体检限频中'
            : estimate.activeRun
              ? '已有体检批次在运行'
              : '';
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
        const result = await api.estimateBookSourceCheck({
          mode,
          resourceIds: mode === 'selected' ? [...selected].join(',') : '',
        });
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
        for (const raw of data?.collections || []) {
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
        runningScope = { mode, ids: mode === 'selected' ? [...selected] : [] };
        render();
        schedulePoll();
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
      .estimateBookSourceCheck({
        mode: 'selected',
        resourceIds: (data?.collections || []).map((collection) => collection.id).join(','),
      })
      .then((result) => {
        if (closed) return;
        catalog = new Map((result.collections || []).map((collection) => [collection.id, collection]));
        paintCollections();
      })
      .catch(() => {});
  }

  /* ---------------------- 体检弹窗 ---------------------- */

  function modalCollection() {
    return modal?.collectionId ? collectionById(modal.collectionId) : null;
  }

  function modalTitle() {
    if (modal?.scopeMode === 'collection') {
      return `体检详情 · ${modalCollection()?.name || '本合集'}`;
    }
    return '体检详情 · 全部合集';
  }

  function updateModalHeading() {
    if (!modal) return;
    const h = modal.controller.el.querySelector('.modal-heading h2');
    if (h) h.textContent = modalTitle();
    const p = modal.controller.el.querySelector('.modal-heading p');
    if (p) p.textContent = '只检查站点与搜索地址能否连通；通过不代表内容可用。';
  }

  // 弹窗关闭后触发按钮可能已被卡片重绘替换（例如体检进行中整页 render）；
  // 记录能定位同 ID 新按钮的选择器，供关闭时回退聚焦。
  function triggerFocusSelector(element) {
    if (!(element instanceof HTMLElement)) return '';
    if (element.dataset && element.dataset.bsOpenCheck !== undefined) {
      const value = String(element.dataset.bsOpenCheck).replace(/["\\]/g, '\\$&');
      return `[data-bs-open-check="${value}"]`;
    }
    if (element.hasAttribute('data-bs-open-all')) return '[data-bs-open-all]';
    if (element.hasAttribute('data-bs-open-history')) return '[data-bs-open-history]';
    if (element.hasAttribute('data-bs-open-settings')) return '[data-bs-open-settings]';
    return '';
  }

  function openCheckModal({
    collectionId = 0,
    view = 'list',
    fromNotification = false,
    trigger = null,
  } = {}) {
    if (modal) return;
    const returnFocusSelector = fromNotification
      ? ''
      : triggerFocusSelector(trigger || document.activeElement);
    const canUseCollection = Boolean(collectionId && collectionById(collectionId));
    const state = {
      view: view === 'history' || view === 'settings' ? view : 'list',
      scopeMode: canUseCollection ? 'collection' : 'all',
      collectionId: canUseCollection ? Number(collectionId) : 0,
      filter: 'all',
      search: '',
      page: 1,
      data: null,
      loading: true,
      error: '',
      seq: 0,
      expandedHash: '',
      detailCache: new Map(),
      detailErrors: new Map(),
      history: null,
      runError: '',
      exporting: false,
      exportError: '',
      settings: { dirty: false, saving: false, error: '' },
      fromNotification,
      searchDebounced: null,
    };
    const isCollection = state.scopeMode === 'collection';
    const controller = mountModal({
      title: isCollection ? `体检详情 · ${collectionById(collectionId)?.name || '本合集'}` : '体检详情 · 全部合集',
      subtitle: '只检查站点与搜索地址能否连通；通过不代表内容可用。',
      width: 1080,
      trapFocus: true,
      bodyHtml: `<div class="bs-check-modal" id="bs-check-modal"><div class="check-skeleton"></div></div>`,
      // mountModal 只有 footerHtml 非空时才创建 .modal-foot；后续列表/历史/设置
      // 都会原位重绘 footer，因此这里必须保留一个占位容器。
      footerHtml: '<div class="bs-modal-foot-links"></div>',
      beforeClose: async () => {
        if (!modal) return true;
        if (modal.view !== 'settings' || !modal.settings.dirty || modal.settings.saving) return true;
        return confirmDialog({
          title: '放弃未保存的体检设置？',
          message: '关闭后本次修改不会保存。',
          confirmText: '放弃修改',
          cancelText: '继续编辑',
          danger: true,
        });
      },
      onClose: () => {
        if (modal?.controller !== controller) return;
        modal.searchDebounced?.cancel?.();
        modal = null;
        if (fromNotification) {
          setTimeout(() => {
            root.querySelector('[data-bs-open-settings]')?.focus({ preventScroll: true });
          }, 200);
        } else if (returnFocusSelector) {
          // Esc、遮罩、关闭按钮等所有关闭路径共用 onClose。mountModal 在
          // 180ms 后只会恢复仍连接的原触发元素；若它已被重绘替换，这里按
          // data 属性找回同 ID 的新按钮。等 240ms 让内置恢复先执行，避免抢焦点。
          setTimeout(() => {
            if (destroyed || document.querySelector('.modal-overlay')) return;
            if (!document.body.contains(root)) return;
            const active = document.activeElement;
            if (active && active !== document.body && active !== document.documentElement) return;
            const target = root.querySelector(returnFocusSelector);
            if (target) target.focus({ preventScroll: true });
          }, 240);
        }
      },
    });
    state.controller = controller;
    state.searchDebounced = debounce(() => {
      if (!modal || modal.view !== 'list') return;
      modal.page = 1;
      modal.expandedHash = '';
      void modalLoad({ silent: true, keepSearchFocus: true });
    }, 300);
    modal = state;
    controller.footerEl.addEventListener('click', onModalFooterClick);
    controller.bodyEl.addEventListener('click', onModalBodyClick);
    controller.bodyEl.addEventListener('input', onModalInput);
    controller.bodyEl.addEventListener('change', onModalChange);
    controller.bodyEl.addEventListener('keydown', onModalKeydown);
    updateModalHeading();
    if (state.view === 'list') void modalLoad();
    else if (state.view === 'history') void loadModalHistory();
    else {
      renderModal();
      requestAnimationFrame(() => {
        modal?.controller.bodyEl
          .querySelector('#bs-modal-view-title')
          ?.focus?.({ preventScroll: true });
      });
    }
  }

  function modalOverviewHtml() {
    const summary = modal.data?.summary || {};
    const chips = [
      chipHtml('通过', summary.passed, 'ok', '网络可达'),
      chipHtml('疑似', summary.suspect, summary.suspect ? 'bad' : '', '疑似失效'),
      chipHtml('未知', summary.unknown, summary.unknown ? 'warn' : '', '结果未知'),
      chipHtml('未体检', summary.unchecked, '', '尚未体检'),
    ].join('');
    const last = summary.lastCheckedAt
      ? `<span title="${escapeHtml(formatDateTime(summary.lastCheckedAt))}">上次体检 ${escapeHtml(timeAgo(summary.lastCheckedAt))}</span>`
      : '<span>尚未体检</span>';
    return `<div class="bs-modal-overview">
      <div class="check-summary">${chips}</div>
      <div class="bs-summary-meta">
        <span>可体检 ${Number(summary.probeableTotal) || 0} 条</span>
        <span class="bs-meta-dot">·</span>
        ${last}
        ${summary.expired ? `<span class="bs-meta-dot">·</span><span>${Number(summary.expired)} 条结果已过期</span>` : ''}
      </div>
      <p class="check-disclaimer">通过只代表网络可达，不代表搜索/目录/正文可用；本功能不会自动删除或停用书源。</p>
    </div>`;
  }

  function modalFilterCount(status) {
    const summary = modal.data?.summary || {};
    if (status === 'all') {
      return (Number(summary.sourceTotal) || 0) + (Number(summary.disabledSources) || 0);
    }
    return Number(summary[FILTER_STAT_KEYS[status]]) || 0;
  }

  /* ---------------------- 导出当前筛选（D3） ---------------------- */

  function exportableRun() {
    const summary = modal?.data?.summary || {};
    // 优先最近一次“已完成”批次；lastRun 可能是进行中/中断批次。
    for (const run of [summary.lastFinishedRun, summary.lastRun]) {
      if (!run || !run.runId) continue;
      if (!run.finished) continue;
      if (run.interrupted || run.cancelled || run.timedOut) continue;
      if (Number(run.notStarted) > 0) continue;
      return run;
    }
    return null;
  }

  function modalExportState() {
    if (!modal?.data) return { run: null, disabled: true, reason: '' };
    const summary = modal.data.summary || {};
    const run = exportableRun();
    if (!run) {
      const hasRun = Boolean(summary.lastFinishedRun?.runId || summary.lastRun?.runId);
      return {
        run: null,
        disabled: true,
        reason: hasRun
          ? '最近一次体检批次未完成或已中断，暂时无法导出。'
          : '当前没有体检批次，先完成一次体检后再导出。',
      };
    }
    if ((Number(modal.data.total) || 0) <= 0) {
      return { run, disabled: true, reason: '当前筛选没有可导出的结果。' };
    }
    return { run, disabled: false, reason: '' };
  }

  function modalExportStatusInnerHtml(state = modalExportState()) {
    const error = modal.exportError
      ? `<p class="form-error bs-export-error" role="alert">${escapeHtml(modal.exportError)}
        <button type="button" class="btn small ghost" data-bs-export-retry>重试</button></p>`
      : '';
    const hint = state.reason
      ? `<p class="field-hint bs-export-hint">${escapeHtml(state.reason)}</p>`
      : '';
    return `${error}${hint}`;
  }

  function updateExportControls() {
    if (!modal || modal.view !== 'list') return;
    const body = modal.controller?.bodyEl;
    if (!body || !body.isConnected) return;
    const state = modalExportState();
    const busy = Boolean(modal.exporting);
    const button = body.querySelector('[data-bs-modal-export]');
    if (button) {
      button.disabled = busy || state.disabled;
      button.setAttribute('aria-busy', busy ? 'true' : 'false');
      button.innerHTML = `${icon('download', 15)}<span>${busy ? '导出中…' : '导出 CSV'}</span>`;
    }
    const statusHost = body.querySelector('[data-bs-export-status]');
    if (statusHost) statusHost.innerHTML = modalExportStatusInnerHtml(state);
  }

  async function startModalExport({ retry = false } = {}) {
    if (!modal || modal.exporting) return;
    const initial = modalExportState();
    if (initial.disabled || !initial.run) return;
    if (!retry) {
      const ok = await confirmDialog({
        title: '导出体检清单',
        // confirmDialog 只接受纯文本 message；换行在窄屏会自然折成两行。
        message:
          '仅网络层体检结果，不代表搜索/目录/正文规则可用；清理前请人工确认。\n' +
          '导出文件不含完整 URL、Cookie、Authorization 或 token。',
        confirmText: '导出 CSV',
        cancelText: '取消',
      });
      if (!ok || !modal || destroyed) return;
    }
    const current = modalExportState();
    if (current.disabled || !current.run) {
      updateExportControls();
      return;
    }
    const run = current.run;
    const collectionId =
      modal.scopeMode === 'collection'
        ? Number(modal.collectionId) || 0
        : Number(modal.collectionFilter) || 0;
    const params = new URLSearchParams({
      format: 'csv',
      status: modal.filter,
      collectionId: String(collectionId),
      q: modal.search.trim(),
    });
    // 与 api.js 的 /deck/api 前缀规则保持一致；兼容根路径部署。
    const apiBase = window.location.pathname.startsWith('/deck') ? '/deck/api' : '/api';
    const url = `${apiBase}/book-source-checks/runs/${encodeURIComponent(run.runId)}/export?${params.toString()}`;
    const fallbackRows = Number(modal.data?.total) || 0;
    modal.exporting = true;
    modal.exportError = '';
    updateExportControls();
    try {
      const response = await fetch(url, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'text/csv' },
      });
      if (response.status === 401) {
        if (modal) modal.exporting = false;
        fail({ status: 401 });
        return;
      }
      if (!response.ok) {
        throw Object.assign(new Error('导出失败'), { status: response.status });
      }
      const headerValue = response.headers.get('x-export-rows');
      const parsedRows = headerValue == null || headerValue === '' ? NaN : Number(headerValue);
      const rows = Number.isFinite(parsedRows) && parsedRows >= 0 ? parsedRows : fallbackRows;
      await downloadResponse(response, 'book-source-checks.csv');
      toast(`已导出 ${rows} 行（仅网络层结果）`, 'success');
    } catch (err) {
      const message = `导出失败：${errorMessageFor(err)}`;
      if (destroyed || !modal || modal.view !== 'list') {
        toast(message, 'error', 5200);
      } else {
        modal.exportError = message;
      }
    } finally {
      if (!destroyed && modal) {
        modal.exporting = false;
        updateExportControls();
      }
    }
  }

  function modalToolbarHtml() {
    const rangeButtons = `
      <div class="view-switch bs-range-switch" role="group" aria-label="体检范围">
        <button type="button" class="view-switch-btn ${modal.scopeMode === 'collection' ? 'active' : ''}"
          data-bs-modal-range="collection" aria-pressed="${modal.scopeMode === 'collection'}"
          ${modal.collectionId ? '' : 'disabled title="请从书源合集卡片的『体检详情』进入"'}>本合集</button>
        <button type="button" class="view-switch-btn ${modal.scopeMode === 'all' ? 'active' : ''}"
          data-bs-modal-range="all" aria-pressed="${modal.scopeMode === 'all'}">全部合集</button>
      </div>`;
    const statusButtons = STATUS_FILTERS.map(
      ([key, label]) =>
        `<button type="button" class="rule-subfilter-btn ${modal.filter === key ? 'active' : ''}" data-bs-status="${key}" aria-pressed="${modal.filter === key}">${label}<span>${modalFilterCount(key)}</span></button>`
    ).join('');
    const collectionOptions =
      modal.scopeMode === 'all'
        ? `<label class="bs-collection-filter"><span>合集</span><select data-bs-collection aria-label="按合集筛选">
            <option value="0" ${modal.collectionFilter ? '' : 'selected'}>全部合集</option>
            ${(modal.data?.collections || [])
              .map(
                (collection) =>
                  `<option value="${collection.id}" ${Number(modal.collectionFilter) === collection.id ? 'selected' : ''}>${escapeHtml(collection.name)}${collection.enabled ? '' : '（已停用）'}</option>`
              )
              .join('')}
          </select></label>`
        : '';
    const hasFilter =
      modal.filter !== 'all' || modal.search.trim() || Number(modal.collectionFilter);
    const exportState = modalExportState();
    const exportBusy = Boolean(modal.exporting);
    const exportDisabled = exportBusy || exportState.disabled;
    return `<div class="bs-modal-toolbar">
      ${rangeButtons}
      <div class="bs-status-filter" role="group" aria-label="按体检状态筛选">${statusButtons}</div>
      ${collectionOptions}
      <label class="search bs-modal-search">
        ${icon('search', 15)}
        <input type="search" data-bs-modal-search placeholder="搜索书源名或 host" value="${escapeHtml(modal.search)}" aria-label="搜索书源名或 host">
      </label>
      ${hasFilter ? `<button type="button" class="link-btn bs-clear-filter" data-bs-modal-clear>清除筛选</button>` : ''}
      <span class="bs-filter-summary">共 ${Number(modal.data?.total) || 0} 条 · 本页 ${(modal.data?.items || []).length} 条</span>
      <button type="button" class="btn ghost bs-export-btn" data-bs-modal-export data-testid="check-export"
        ${exportDisabled ? 'disabled' : ''} aria-busy="${exportBusy ? 'true' : 'false'}"
        title="导出当前筛选结果（最多 200 行）">${icon('download', 15)}<span>${exportBusy ? '导出中…' : '导出 CSV'}</span></button>
    </div>
    <div class="bs-export-status" data-bs-export-status>${modalExportStatusInnerHtml(exportState)}</div>`;
  }

  function modalRowHtml(item, colCount) {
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
        : '<span class="check-muted">—</span>';
    const reasonTitle = item.reasonCode
      ? `原因码：${item.reasonCode}${item.stage ? ` · 阶段：${stageText(item.stage)}` : ''}`
      : '';
    const time = item.checkedAt
      ? `<span title="${escapeHtml(formatDateTime(item.checkedAt))}">${escapeHtml(timeAgo(item.checkedAt))}</span> ${stale}`
      : '<span class="check-muted">—</span>';
    const expanded = modal.expandedHash === item.hash;
    const toggle = `<button type="button" class="bs-name bs-row-toggle" data-bs-row-toggle="${escapeHtml(item.hash)}"
      aria-expanded="${expanded}" aria-controls="bs-expand-${escapeHtml(item.hash)}">${escapeHtml(item.name)}</button>`;
    return `<tr class="bs-row ${item.disabled ? 'is-disabled' : ''} ${expanded ? 'is-expanded' : ''}" data-bs-row="${escapeHtml(item.hash)}">
      <td data-label="书源">${toggle}${item.disabled ? '<span class="mini-badge">已停用</span>' : ''}</td>
      <td data-label="Host"><span class="bs-host" title="${escapeHtml(item.host || '')}">${escapeHtml(item.host || '—')}</span></td>
      ${colCount > 6 ? `<td data-label="合集"><div class="bs-collections">${collectionsHtml(item)}</div></td>` : ''}
      <td data-label="状态"><div class="bs-status-cell">${statusPill(item.status, { disabled: item.disabled })}${level}</div></td>
      <td data-label="原因" title="${escapeHtml(reasonTitle)}">${reason}</td>
      <td data-label="最近体检">${time}</td>
      <td data-label="操作">${recheckButtonHtml(item)}</td>
    </tr>`;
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

  function modalPagerHtml() {
    if (!Number(modal.data?.total)) return '';
    const pageCount = Math.max(1, Number(modal.data.pageCount) || 1);
    const current = Math.min(pageCount, Math.max(1, Number(modal.data.page) || 1));
    return `<footer class="logs-pager bs-pager">
      <span>共 ${Number(modal.data.total) || 0} 条 · 本页 ${(modal.data.items || []).length} 条</span>
      <div class="logs-pager-actions">
        <button type="button" class="btn ghost small" data-bs-modal-page="${current - 1}" ${current <= 1 ? 'disabled' : ''}>上一页</button>
        <span class="logs-page-info">第 ${current}/${pageCount} 页</span>
        <button type="button" class="btn ghost small" data-bs-modal-page="${current + 1}" ${current >= pageCount ? 'disabled' : ''}>下一页</button>
      </div>
    </footer>`;
  }

  function modalEmptyHtml() {
    const summary = modal.data?.summary || {};
    const hasAny =
      (Number(summary.sourceTotal) || 0) + (Number(summary.disabledSources) || 0) > 0;
    if (hasAny && (modal.filter !== 'all' || modal.search.trim())) {
      return `<div class="empty check-empty-inline">
        <div class="empty-icon">${icon('search', 24)}</div>
        <h2>没有匹配的书源</h2>
        <p>换个关键词，或清除状态/合集筛选。</p>
        <div class="empty-actions"><button type="button" class="btn ghost" data-bs-modal-clear>清除筛选</button></div>
      </div>`;
    }
    if (modal.scopeMode === 'collection') {
      return `<div class="empty check-empty-inline">
        <div class="empty-icon">${icon('book', 24)}</div>
        <h2>这个合集还没有书源</h2>
        <p>先导入或创建书源，再回来体检；本功能不会修改合集内容。</p>
        <div class="empty-actions">
          <button type="button" class="btn ghost" data-bs-modal-edit>去编辑合集</button>
        </div>
      </div>`;
    }
    return `<div class="empty check-empty-inline">
      <div class="empty-icon">${icon('book', 24)}</div>
      <h2>还没有可体检的书源</h2>
      <p>先新建或导入书源合集，才能进行网络可达性体检。</p>
      <div class="empty-actions">
        <button type="button" class="btn primary" data-bs-modal-create>${icon('plus', 15)}新建书源合集</button>
      </div>
    </div>`;
  }

  function modalListHtml() {
    const items = modal.data?.items || [];
    const colCount = modal.scopeMode === 'all' ? 7 : 6;
    const loadingSkeleton = !modal.data && modal.loading;
    // 三态区分：首次失败且无旧数据（整块错误 + 重试）、有旧数据刷新失败
    // （保留旧数据 + 顶部提示）、成功但为空（空态/编辑入口）。重试期间回到骨架。
    const firstFailure = Boolean(modal.error) && !modal.data && !modal.loading;
    const errorNote =
      modal.error && !loadingSkeleton
        ? `<div class="grid-note error" role="status">
          <span class="grid-note-icon">${icon('alert', 17)}</span>
          <span class="grid-note-text"><strong>${modal.data ? '刷新失败，以下为上次结果' : '书源体检结果读取失败'}</strong><small>${escapeHtml(modal.error)}</small></span>
          <button type="button" class="btn small ghost" data-bs-modal-retry>重试</button>
        </div>`
        : '';
    if (firstFailure) {
      // 不能用空态兜底：空态会附带“去编辑合集”，与读取失败语义冲突。
      return `<div class="bs-modal-list" id="bs-modal-list">${errorNote}</div>`;
    }
    const table = items.length
      ? `<div class="bs-table-wrap">
          <table class="bs-table" aria-label="书源体检列表">
            <thead><tr>
              <th scope="col">书源</th><th scope="col">Host</th>
              ${colCount > 6 ? '<th scope="col">合集</th>' : ''}
              <th scope="col">状态</th><th scope="col">原因</th><th scope="col">最近体检</th><th scope="col">操作</th>
            </tr></thead>
            <tbody>${items.map((item) => modalRowHtml(item, colCount)).join('')}</tbody>
          </table>
        </div>
        ${modalPagerHtml()}`
      : loadingSkeleton
        ? `<div class="bs-modal-skeleton">${Array.from(
            { length: 6 },
            () => '<div class="check-skeleton-row"></div>'
          ).join('')}</div>`
        : modalEmptyHtml();
    return `<div class="bs-modal-list" id="bs-modal-list">
      <div class="bs-modal-view-head">
        <h3 class="bs-modal-view-title" id="bs-modal-list-title" tabindex="-1">书源列表</h3>
        <span class="check-muted">只显示 host 与判定结果，不展示完整地址、搜索词或请求头。</span>
      </div>
      ${modalOverviewHtml()}
      <div data-bs-modal-progress-slot>${activeRun ? progressHtml(activeRun, 'modal') : ''}</div>
      ${modal.runError ? `<p class="form-error">${escapeHtml(modal.runError)}</p>` : ''}
      ${errorNote}
      ${modalToolbarHtml()}
      <div class="bs-modal-list-body" ${modal.loading && modal.data ? 'aria-busy="true"' : ''}>
        ${table}
        ${modal.loading && modal.data ? '<p class="bs-list-busy check-muted">加载中…</p>' : ''}
      </div>
    </div>`;
  }

  function historyRowHtml(run) {
    const names = (run.scopeNames || []).filter(Boolean);
    const scope =
      run.scopeMode === 'all'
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

  function renderHistoryHtml() {
    const history = modal.history || { loading: true, items: null, error: '' };
    const scopeLabel =
      modal.scopeMode === 'collection'
        ? `范围：${escapeHtml(modalCollection()?.name || '本合集')}（全量批次 + 含该合集的批次）`
        : '范围：全部合集';
    let content = '';
    if (history.loading) {
      content = `<div class="bs-modal-skeleton">${Array.from(
        { length: 4 },
        () => '<div class="check-skeleton-row"></div>'
      ).join('')}</div>`;
    } else if (history.error) {
      content = `<div class="grid-note error" role="status">
        <span class="grid-note-icon">${icon('alert', 17)}</span>
        <span class="grid-note-text"><strong>无法读取体检历史</strong><small>${escapeHtml(history.error)}</small></span>
        <button type="button" class="btn small ghost" data-bs-modal-history-retry>重试</button>
      </div>`;
    } else if (!history.items?.length) {
      content = `<div class="empty check-empty-inline">
        <div class="empty-icon">${icon('clock', 24)}</div>
        <h2>还没有体检批次</h2>
        <p>完成一次体检后会显示在这里。</p>
      </div>`;
    } else {
      content = `<div class="bs-history-list">${history.items.map(historyRowHtml).join('')}</div>`;
    }
    return `<div class="bs-check-modal" id="bs-check-modal">
      <div class="bs-modal-view-head">
        <h3 class="bs-modal-view-title" id="bs-modal-view-title" tabindex="-1">体检历史</h3>
        <span class="check-muted">最近 10 个批次；取消/超时/中断的批次也会保留。</span>
      </div>
      <p class="bs-history-scope">${scopeLabel}</p>
      ${content}
    </div>`;
  }

  function renderSettingsHtml() {
    const summary = data?.summary || {};
    const enabled = Boolean(summary.autoEnabled);
    const current = Number(summary.autoIntervalHours) || 24;
    const interval = [24, 72, 168].includes(current) ? current : 24;
    return `<div class="bs-check-modal" id="bs-check-modal">
      <div class="bs-modal-view-head">
        <h3 class="bs-modal-view-title" id="bs-modal-view-title" tabindex="-1">体检设置</h3>
        <span class="check-muted">只对启用中的书源合集做网络可达性探测，不执行书源 JS。</span>
      </div>
      <form id="bs-check-settings-form" class="bs-modal-settings" novalidate>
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
          <small>对所有合集生效；开启后服务启动至少 60 秒后开始，每轮最多 200 条，最久未检查优先。</small>
        </label>
        <p class="form-note">说明：只检查网络可达性，不会自动删除或停用书源。</p>
        <p class="form-error" id="bs-check-settings-note" role="alert">${escapeHtml(modal.settings.error || '')}</p>
      </form>
    </div>`;
  }

  function renderModal() {
    if (!modal) return;
    const active = document.activeElement;
    let searchFocus = null;
    if (modal.controller.bodyEl.contains(active)) {
      if (active.matches?.('[data-bs-modal-search]')) {
        searchFocus = {
          start: active.selectionStart,
          end: active.selectionEnd,
        };
      }
    }
    updateModalHeading();
    if (modal.view === 'history') {
      modal.controller.bodyEl.innerHTML = renderHistoryHtml();
    } else if (modal.view === 'settings') {
      modal.controller.bodyEl.innerHTML = renderSettingsHtml();
    } else {
      modal.controller.bodyEl.innerHTML = modalListHtml();
    }
    renderModalFooter();
    if (searchFocus) {
      const input = modal.controller.bodyEl.querySelector('[data-bs-modal-search]');
      if (input) {
        input.focus({ preventScroll: true });
        try {
          input.setSelectionRange(searchFocus.start, searchFocus.end);
        } catch {
          /* 忽略类型不支持 */
        }
      }
    }
    paintModalCountdowns();
  }

  function modalRunLabel() {
    if (activeRun) {
      return `体检中 ${Number(activeRun.done) || 0}/${Number(activeRun.total) || 0}`;
    }
    const limit = currentRateLimit();
    if (limit.limited) return `${fmtClock(limit.retryAfterSeconds)} 后可体检`;
    return modal.scopeMode === 'collection' ? '体检本合集' : '体检全部启用合集';
  }

  function modalRunDisabled() {
    if (activeRun) return true;
    if (currentRateLimit().limited) return true;
    const summary = modal?.data?.summary || {};
    return Number(summary.probeableTotal) === 0 && modal?.data !== null;
  }

  function renderModalFooter() {
    if (!modal) return;
    if (modal.view === 'settings') {
      modal.controller.footerEl.innerHTML = `
        <div class="bs-modal-foot-links">
          <button type="button" class="btn ghost small" data-bs-modal-back>← 返回体检列表</button>
        </div>
        <button type="button" class="btn ghost" data-bs-modal-close>关闭</button>
        <button type="button" class="btn primary" data-bs-settings-save>${icon('save', 15)}保存设置</button>`;
      return;
    }
    if (modal.view === 'list') {
      modal.controller.footerEl.innerHTML = `
        <div class="bs-modal-foot-links">
          <button type="button" class="btn ghost small" data-bs-modal-history>${icon('clock', 14)}体检历史</button>
          <button type="button" class="btn ghost small" data-bs-modal-settings>${icon('settings', 14)}体检设置</button>
        </div>
        ${activeRun ? `<button type="button" class="btn ghost danger-text" data-bs-modal-cancel>取消</button>` : ''}
        <button type="button" class="btn ghost" data-bs-modal-close>关闭</button>
        <button type="button" class="btn primary" data-bs-modal-run ${modalRunDisabled() ? 'disabled' : ''}>
          ${icon('shield', 15)}<span data-bs-modal-run-label>${escapeHtml(modalRunLabel())}</span>
        </button>`;
    } else {
      modal.controller.footerEl.innerHTML = `
        <div class="bs-modal-foot-links">
          <button type="button" class="btn ghost small" data-bs-modal-back>← 返回体检列表</button>
        </div>
        <button type="button" class="btn ghost" data-bs-modal-close>关闭</button>`;
    }
  }

  function paintModalCountdowns() {
    if (!modal) return;
    const runButton = modal.controller.footerEl.querySelector('[data-bs-modal-run]');
    const runLabel = modal.controller.footerEl.querySelector('[data-bs-modal-run-label]');
    if (runButton && runLabel) {
      const limit = currentRateLimit();
      if (activeRun) {
        runLabel.textContent = `体检中 ${Number(activeRun.done) || 0}/${Number(activeRun.total) || 0}`;
        runButton.disabled = true;
      } else if (limit.limited) {
        const remain = Date.parse(limit.nextAllowedAt) - Date.now();
        if (remain <= 0) {
          data.rateLimit = { limited: false };
          runButton.disabled = Number(modal.data?.summary?.probeableTotal) === 0;
          runLabel.textContent =
            modal.scopeMode === 'collection' ? '体检本合集' : '体检全部启用合集';
        } else {
          runButton.disabled = true;
          runLabel.textContent = `${fmtClock(remain / 1000)} 后可体检`;
        }
      }
    }
    modal.controller.footerEl.querySelectorAll('[data-bs-single-until]').forEach((button) => {
      const remain = Date.parse(button.dataset.bsSingleUntil) - Date.now();
      if (!Number.isFinite(remain) || remain <= 0) {
        button.disabled = false;
        button.innerHTML = `${icon('refresh', 13)}复检`;
        button.removeAttribute('data-bs-single-until');
      } else {
        button.textContent = `${fmtClock(remain / 1000)} 后复检`;
      }
    });
    modal.controller.bodyEl.querySelectorAll('[data-bs-single-until]').forEach((button) => {
      const remain = Date.parse(button.dataset.bsSingleUntil) - Date.now();
      if (!Number.isFinite(remain) || remain <= 0) {
        button.disabled = false;
        button.innerHTML = `${icon('refresh', 13)}复检`;
        button.removeAttribute('data-bs-single-until');
      } else {
        button.textContent = `${fmtClock(remain / 1000)} 后复检`;
      }
    });
    if (activeRun) {
      const started = Date.parse(activeRun.startedAt) || Date.now();
      modal.controller.bodyEl.querySelectorAll('[data-bs-elapsed]').forEach((el) => {
        el.textContent = fmtClock((Date.now() - started) / 1000);
      });
    }
  }

  async function modalLoad({ silent = false, keepSearchFocus = false } = {}) {
    if (!modal || modal.view !== 'list') return;
    const seq = ++modal.seq;
    modal.loading = true;
    modal.runError = '';
    if (!modal.data || !silent) renderModal();
    try {
      const params = {
        status: modal.filter,
        collectionId:
          modal.scopeMode === 'collection'
            ? modal.collectionId
            : Number(modal.collectionFilter) || '',
        q: modal.search.trim(),
        page: modal.page,
        pageSize: MODAL_PAGE_SIZE,
      };
      const next = await api.bookSourceChecks(params);
      if (destroyed || !modal || seq !== modal.seq) return;
      const firstLoad = !modal.data;
      modal.data = next;
      modal.error = '';
      modal.loading = false;
      if (!activeRun && next.activeRun) activeRun = next.activeRun;
      modal.expandedHash = '';
      renderModal();
      if (firstLoad) {
        const target = modal.controller.bodyEl.querySelector(
          '.bs-range-switch .view-switch-btn.active:not(:disabled)'
        );
        if (target) target.focus({ preventScroll: true });
        else modal.controller.bodyEl.querySelector('#bs-modal-list-title')?.focus?.({ preventScroll: true });
      }
    } catch (err) {
      if (fail(err)) {
        modal?.controller.close();
        return;
      }
      if (destroyed || !modal || seq !== modal.seq) return;
      modal.error = err.message || '无法读取书源体检';
      modal.loading = false;
      renderModal();
    }
  }

  async function loadModalHistory() {
    if (!modal) return;
    modal.history = { loading: true, items: null, error: '' };
    renderModal();
    try {
      const result = await api.bookSourceCheckRuns(10);
      if (destroyed || !modal || modal.view !== 'history') return;
      let items = result.items || [];
      if (modal.scopeMode === 'collection') {
        const name = modalCollection()?.name || '';
        items = items.filter(
          (run) => run.scopeMode === 'all' || (run.scopeNames || []).includes(name)
        );
      }
      modal.history = { loading: false, items, error: '' };
    } catch (err) {
      if (fail(err)) return;
      if (destroyed || !modal || modal.view !== 'history') return;
      modal.history = { loading: false, items: null, error: err.message || '请求失败' };
    }
    renderModal();
    modal.controller.bodyEl.querySelector('#bs-modal-view-title')?.focus?.({ preventScroll: true });
  }

  async function setModalView(view) {
    if (!modal || modal.view === view) return;
    if (modal.view === 'settings' && modal.settings.dirty) {
      const ok = await confirmDialog({
        title: '放弃未保存的体检设置？',
        message: '离开设置后本次修改不会保存。',
        confirmText: '放弃修改',
        cancelText: '继续编辑',
        danger: true,
      });
      if (!ok || !modal) return;
      modal.settings.dirty = false;
    }
    modal.view = view;
    modal.expandedHash = '';
    modal.runError = '';
    if (view === 'history') {
      await loadModalHistory();
    } else if (view === 'settings') {
      renderModal();
      requestAnimationFrame(() => {
        modal?.controller.bodyEl.querySelector('#bs-modal-view-title')?.focus?.({ preventScroll: true });
      });
    } else {
      renderModal();
      await modalLoad({ silent: Boolean(modal.data) });
      modal?.controller.bodyEl.querySelector('#bs-modal-list-title')?.focus?.({ preventScroll: true });
    }
  }

  async function startModalRun() {
    if (!modal || modalRunDisabled()) return;
    modal.runError = '';
    const payload =
      modal.scopeMode === 'collection'
        ? { mode: 'selected', resourceIds: [modal.collectionId] }
        : { mode: 'all', resourceIds: [] };
    try {
      const { run } = await api.startBookSourceCheckRun(payload);
      if (destroyed || !modal) return;
      activeRun = run;
      runningScope =
        modal.scopeMode === 'collection'
          ? { mode: 'selected', ids: [modal.collectionId] }
          : { mode: 'all', ids: [] };
      toast('体检已开始', 'success');
      render();
      if (modal.view === 'list') {
        renderModal();
        modal.controller.bodyEl.querySelector('#bs-modal-list-title')?.focus?.({ preventScroll: true });
      }
      schedulePoll();
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 409) modal.runError = '已有体检批次在运行，请等待完成或先取消。';
      else if (err.status === 429) {
        const retry = Number(err.data?.error?.retryAfterSeconds) || 0;
        modal.runError = `手动体检限频中，${fmtClock(retry)} 后可再次发起。`;
      } else if (err.status === 400) modal.runError = err.message || '所选范围没有可体检的书源。';
      else modal.runError = err.message || '无法发起体检';
      renderModal();
    }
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
      const collectionIds =
        modal?.scopeMode === 'collection' && modal.collectionId
          ? [modal.collectionId]
          : resources.map((resource) => resource.id);
      await load({ silent: true });
      await loadCardSummaries({ force: true, ids: collectionIds });
      if (modal) await modalLoad({ silent: true });
    } catch (err) {
      if (fail(err)) return;
      if (err.status === 409) toast('体检批次进行中，请稍后再试', 'warn');
      else if (err.status === 429) {
        const retry = Number(err.data?.error?.retryAfterSeconds) || 0;
        toast(`该地址限频中，${fmtClock(retry)} 后可再试`, 'warn');
        if (modal) await modalLoad({ silent: true });
      } else if (err.status === 404) {
        toast('书源已不存在，列表已刷新', 'warn');
        if (modal) await modalLoad({ silent: true });
      } else {
        toast(err.message || '复检失败', 'error');
        if (button.isConnected) {
          button.disabled = false;
          button.innerHTML = original;
        }
      }
    }
  }

  /* ---------------------- 行内展开 ---------------------- */

  function expandedDetailHtml(item, detail) {
    const l1 = Number(item.httpStatusL1) || 0;
    const l2 = Number(item.httpStatusL2) || 0;
    const history = detail?.history || [];
    return `<div class="bs-expand-grid">
      <div class="bs-expand-block">
        <span>站点 HTTP</span><strong>${l1 || '未执行'}</strong>
        <span>搜索 HTTP</span><strong>${l2 || '未执行'}</strong>
      </div>
      <div class="bs-expand-block">
        <span>耗时</span><strong>${item.checkedAt ? elapsedText(item.elapsedMs) : '—'}</strong>
        <span>读取</span><strong>${item.checkedAt ? `${formatBytes(item.bodyBytes)}${item.truncated ? '（已截断 2 MB）' : ''}` : '—'}</strong>
      </div>
      <div class="bs-expand-block">
        <span>尝试 / 重定向</span><strong>L1×${Number(item.attemptsL1) || 0} · L2×${Number(item.attemptsL2) || 0} · ${Number(item.redirects) || 0} 次</strong>
        <span>原因码 / 阶段</span><strong>${item.reasonCode ? escapeHtml(item.reasonCode) : '—'}${item.stage ? ` · ${escapeHtml(stageText(item.stage))}` : ''}</strong>
      </div>
    </div>
    <div class="bs-expand-collections"><span>合集</span>${collectionsHtml(item, 4)}</div>
    <div class="bs-expand-history">
      <h4>最近 10 次</h4>
      ${history.length
        ? history
            .map(
              (row) => `<div class="check-history-row">
                <span class="check-muted" title="${escapeHtml(formatDateTime(row.checkedAt))}">${escapeHtml(formatDateTime(row.checkedAt))}</span>
                ${statusPill(row.status)}
                <span>${escapeHtml(row.reasonLabel || (row.status === 'pass' ? '网络可达' : '未知'))}</span>
                <span class="mini-badge">${probeLevelText(row.probeLevel)}</span>
                <span class="check-muted">${Number(row.elapsedMs) ? elapsedText(row.elapsedMs) : '—'}</span>
                <span class="check-muted">${row.httpStatusL1 ? `HTTP ${row.httpStatusL1}` : ''}${row.trigger === 'single' ? ' · 单条' : ''}</span>
              </div>`
            )
            .join('')
        : '<p class="check-muted">还没有更早的记录。</p>'}
    </div>
    <p class="check-detail-note">只发起受限网络请求，不执行书源 JS，不发送 Cookie、Authorization 或其他请求头。</p>`;
  }

  async function toggleRow(hash, sourceButton) {
    if (!modal) return;
    const existing = modal.controller.bodyEl.querySelector('.bs-expand-row');
    const previousToggle = modal.controller.bodyEl.querySelector(
      '.bs-row-toggle[aria-expanded="true"]'
    );
    if (existing) {
      const previousHash = existing.dataset.bsExpandHash;
      existing.remove();
      if (previousToggle) {
        previousToggle.setAttribute('aria-expanded', 'false');
      }
      if (previousHash === hash) {
        modal.expandedHash = '';
        return;
      }
    }
    modal.expandedHash = hash;
    const row = [...modal.controller.bodyEl.querySelectorAll('[data-bs-row]')].find(
      (candidate) => candidate.dataset.bsRow === hash
    );
    if (!row) return;
    sourceButton?.setAttribute('aria-expanded', 'true');
    row.querySelector('[data-bs-row-toggle]')?.setAttribute('aria-expanded', 'true');
    const colCount = modal.scopeMode === 'all' ? 7 : 6;
    const tr = document.createElement('tr');
    tr.className = 'bs-expand-row';
    tr.dataset.bsExpandHash = hash;
    tr.id = `bs-expand-${hash}`;
    tr.innerHTML = `<td colspan="${colCount}"><div class="bs-expand-content" data-bs-expand-content="${escapeHtml(hash)}"><div class="check-skeleton-row"></div></div></td>`;
    row.after(tr);
    const box = tr.querySelector('[data-bs-expand-content]');
    const renderDetail = (detail) => {
      if (!box.isConnected) return;
      const item =
        (modal?.data?.items || []).find((candidate) => candidate.hash === hash) || detail;
      box.innerHTML = expandedDetailHtml(item, detail);
    };
    if (modal.detailCache.has(hash)) {
      renderDetail(modal.detailCache.get(hash));
      return;
    }
    try {
      const detail = await api.bookSourceCheck(hash);
      if (destroyed || !modal) return;
      modal.detailCache.set(hash, detail);
      modal.detailErrors.delete(hash);
      renderDetail(detail);
    } catch (err) {
      if (fail(err)) return;
      if (!box.isConnected) return;
      modal?.detailErrors.set(hash, err.message || '详情读取失败');
      box.innerHTML = `<div class="grid-note error"><span class="grid-note-icon">${icon('alert', 16)}</span><span class="grid-note-text"><strong>无法读取体检详情</strong><small>${escapeHtml(err.message || '请求失败')}</small></span><button type="button" class="btn small ghost" data-bs-expand-retry="${escapeHtml(hash)}">重试</button></div>`;
    }
  }

  /* ---------------------- 弹窗事件 ---------------------- */

  function onModalFooterClick(event) {
    if (!modal) return;
    if (event.target.closest('[data-bs-modal-close]')) {
      modal.controller.close();
      return;
    }
    if (event.target.closest('[data-bs-modal-back]')) {
      void setModalView('list');
      return;
    }
    if (event.target.closest('[data-bs-modal-history]')) {
      void setModalView('history');
      return;
    }
    if (event.target.closest('[data-bs-modal-settings]')) {
      void setModalView('settings');
      return;
    }
    if (event.target.closest('[data-bs-modal-run]')) {
      void startModalRun();
      return;
    }
    if (event.target.closest('[data-bs-modal-cancel]')) {
      void cancelRun(event.target.closest('[data-bs-modal-cancel]'));
      return;
    }
    if (event.target.closest('[data-bs-settings-save]')) {
      void saveModalSettings(event.target.closest('[data-bs-settings-save]'));
      return;
    }
  }

  function onModalBodyClick(event) {
    if (!modal) return;
    if (event.target.closest('[data-bs-modal-export]')) {
      event.preventDefault();
      void startModalExport();
      return;
    }
    if (event.target.closest('[data-bs-export-retry]')) {
      event.preventDefault();
      void startModalExport({ retry: true });
      return;
    }
    const retry = event.target.closest('[data-bs-modal-retry]');
    if (retry) {
      void modalLoad();
      return;
    }
    if (event.target.closest('[data-bs-modal-history-retry]')) {
      void loadModalHistory();
      return;
    }
    const expandRetry = event.target.closest('[data-bs-expand-retry]');
    if (expandRetry) {
      const hash = expandRetry.dataset.bsExpandRetry;
      modal.detailCache.delete(hash);
      modal.controller.bodyEl.querySelector('.bs-expand-row')?.remove();
      modal.expandedHash = '';
      void toggleRow(hash, null);
      return;
    }
    const range = event.target.closest('[data-bs-modal-range]');
    if (range && !range.disabled) {
      const next = range.dataset.bsModalRange;
      if (next === modal.scopeMode) return;
      modal.scopeMode = next;
      modal.page = 1;
      modal.collectionFilter = 0;
      modal.expandedHash = '';
      renderModal();
      void modalLoad();
      return;
    }
    const status = event.target.closest('[data-bs-status]');
    if (status) {
      const key = status.dataset.bsStatus;
      if (key === modal.filter) return;
      modal.filter = key;
      modal.page = 1;
      modal.expandedHash = '';
      void modalLoad({ silent: true });
      return;
    }
    if (event.target.closest('[data-bs-modal-clear]')) {
      modal.filter = 'all';
      modal.search = '';
      modal.collectionFilter = 0;
      modal.page = 1;
      modal.expandedHash = '';
      void modalLoad({ silent: true });
      return;
    }
    const pageBtn = event.target.closest('[data-bs-modal-page]');
    if (pageBtn && !pageBtn.disabled) {
      modal.page = Number(pageBtn.dataset.bsModalPage) || 1;
      modal.expandedHash = '';
      void modalLoad({ silent: true }).then(() => {
        const list = modal?.controller.bodyEl.querySelector('#bs-modal-list');
        if (list) list.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      return;
    }
    const recheckBtn = event.target.closest('[data-bs-recheck]');
    if (recheckBtn) {
      event.preventDefault();
      void recheck(recheckBtn.dataset.bsRecheck, recheckBtn);
      return;
    }
    const toggle = event.target.closest('[data-bs-row-toggle]');
    if (toggle) {
      event.preventDefault();
      void toggleRow(toggle.dataset.bsRowToggle, toggle);
      return;
    }
    const row = event.target.closest('[data-bs-row]');
    if (row && !event.target.closest('button') && !event.target.closest('a')) {
      const rowToggle = row.querySelector('[data-bs-row-toggle]');
      void toggleRow(row.dataset.bsRow, rowToggle);
      return;
    }
    if (event.target.closest('[data-bs-modal-edit]')) {
      const id = modal.collectionId;
      modal.controller.close();
      if (id) context.onEditCollection?.(id);
      return;
    }
    if (event.target.closest('[data-bs-modal-create]')) {
      modal.controller.close();
      context.onCreateBookSource?.();
      return;
    }
    if (event.target.closest('[data-bs-create-aggregate]')) {
      modal.controller.close();
      context.onCreateAggregate?.({
        kind: 'book_source',
        healthFilter: 'reachable',
        name: '书源订阅 · 网络可达',
        mode: modal.scopeMode === 'collection' ? 'selected' : 'all',
        resourceIds: modal.scopeMode === 'collection' ? [modal.collectionId] : [],
        openLinksOnSuccess: true,
      });
      return;
    }
    if (event.target.closest('[data-bs-aggregates]')) {
      modal.controller.close();
      context.onOpenAggregates?.();
      return;
    }
  }

  function onModalInput(event) {
    if (!modal) return;
    if (event.target.matches('[data-bs-modal-search]')) {
      modal.search = event.target.value;
      modal.page = 1;
      modal.expandedHash = '';
      modal.searchDebounced?.();
      return;
    }
    if (event.target.closest('#bs-check-auto, #bs-check-interval')) {
      modal.settings.dirty = true;
    }
  }

  function onModalChange(event) {
    if (!modal) return;
    const select = event.target.closest('[data-bs-collection]');
    if (select) {
      modal.collectionFilter = Number(select.value) || 0;
      modal.page = 1;
      modal.expandedHash = '';
      void modalLoad({ silent: true });
      return;
    }
    if (event.target.id === 'bs-check-auto') {
      const interval = modal.controller.bodyEl.querySelector('#bs-check-interval');
      if (interval) interval.disabled = !event.target.checked;
      modal.settings.dirty = true;
      return;
    }
    if (event.target.id === 'bs-check-interval') {
      modal.settings.dirty = true;
    }
  }

  function onModalKeydown(event) {
    if (!modal) return;
    if (event.key === 'Enter' || event.key === ' ') {
      const target = event.target;
      if (target.closest('button') || target.closest('a') || target.matches('input, select, textarea')) return;
      const row = target.closest('[data-bs-row]');
      if (row) {
        event.preventDefault();
        const rowToggle = row.querySelector('[data-bs-row-toggle]');
        void toggleRow(row.dataset.bsRow, rowToggle);
      }
    }
  }

  async function saveModalSettings(button) {
    if (!modal || modal.settings.saving) return;
    const body = modal.controller.bodyEl;
    const autoInput = body.querySelector('#bs-check-auto');
    const intervalInput = body.querySelector('#bs-check-interval');
    const note = body.querySelector('#bs-check-settings-note');
    const hours = Number(intervalInput?.value);
    if (![24, 72, 168].includes(hours)) {
      if (note) note.textContent = '体检间隔只能是 24、72 或 168 小时';
      return;
    }
    modal.settings.error = '';
    modal.settings.saving = true;
    if (button) {
      button.disabled = true;
      button.textContent = '保存中…';
    }
    try {
      const autoEnabled = Boolean(autoInput?.checked);
      await api.saveSettings({
        bookSourceCheckAutoEnabled: autoEnabled,
        bookSourceCheckIntervalHours: hours,
      });
      if (data?.summary) {
        data.summary.autoEnabled = autoEnabled;
        data.summary.autoIntervalHours = hours;
      }
      if (modal) {
        modal.settings.dirty = false;
        modal.settings.saving = false;
        modal.settings.error = '';
        modal.view = 'list';
      }
      toast('体检设置已保存', 'success');
      render();
      await modalLoad({ silent: Boolean(modal?.data) });
      requestAnimationFrame(() => {
        modal?.controller.bodyEl
          .querySelector('#bs-modal-list-title')
          ?.focus?.({ preventScroll: true });
      });
    } catch (err) {
      if (modal) {
        modal.settings.saving = false;
        modal.settings.error = err?.message || '保存失败，请稍后重试';
      }
      if (err?.status === 401) {
        modal?.controller.close();
        context.onSessionExpired?.();
        return;
      }
      renderModal();
      const retry = modal?.controller.footerEl.querySelector('[data-bs-settings-save]');
      if (retry) {
        retry.disabled = false;
        retry.innerHTML = `${icon('save', 15)}保存设置`;
      }
    }
  }

  /* ---------------------- 页面事件 ---------------------- */

  function closeMoreMenu() {
    if (!moreMenuOpen) return;
    moreMenuOpen = false;
    root.querySelector('[data-bs-more-menu]')?.removeAttribute('open');
  }

  function onRootClick(event) {
    const details = event.target.closest('[data-bs-more-menu]');
    if (details && !event.target.closest('.more-menu-panel')) {
      moreMenuOpen = details.open;
      if (details.open) {
        requestAnimationFrame(() => {
          details.querySelector('.more-menu-item')?.focus({ preventScroll: true });
        });
      }
    }
    const run = event.target.closest('[data-bs-run-all]');
    if (run && !run.disabled) {
      event.preventDefault();
      openScope();
      return;
    }
    const openAll = event.target.closest('[data-bs-open-all]');
    if (openAll) {
      event.preventDefault();
      closeMoreMenu();
      openCheckModal({ collectionId: 0, view: 'list', trigger: openAll });
      return;
    }
    const openHistory = event.target.closest('[data-bs-open-history]');
    if (openHistory) {
      event.preventDefault();
      closeMoreMenu();
      openCheckModal({ collectionId: 0, view: 'history', trigger: openHistory });
      return;
    }
    const openSettings = event.target.closest('[data-bs-open-settings]');
    if (openSettings) {
      event.preventDefault();
      closeMoreMenu();
      openCheckModal({ collectionId: 0, view: 'settings', trigger: openSettings });
      return;
    }
    if (event.target.closest('[data-bs-create-aggregate]')) {
      event.preventDefault();
      closeMoreMenu();
      context.onCreateAggregate?.({
        kind: 'book_source',
        healthFilter: 'reachable',
        name: '书源订阅 · 网络可达',
        mode: 'all',
        resourceIds: [],
        openLinksOnSuccess: true,
      });
      return;
    }
    if (event.target.closest('[data-bs-aggregates]')) {
      event.preventDefault();
      closeMoreMenu();
      context.onOpenAggregates?.();
      return;
    }
    const openCheck = event.target.closest('[data-bs-open-check]');
    if (openCheck) {
      event.preventDefault();
      event.stopPropagation();
      openCheckModal({
        collectionId: Number(openCheck.dataset.bsOpenCheck),
        view: 'list',
        trigger: openCheck,
      });
      return;
    }
    const check = event.target.closest('[data-bs-card-check]');
    if (check) {
      event.preventDefault();
      event.stopPropagation();
      const collection = collectionById(check.dataset.bsCardCheck);
      void startCollectionCheck(collection, check);
      return;
    }
    const cardRetry = event.target.closest('[data-bs-card-summary-retry]');
    if (cardRetry) {
      event.preventDefault();
      event.stopPropagation();
      const id = Number(cardRetry.dataset.bsCardSummaryRetry);
      summaryCache.delete(id);
      void loadCardSummaries({ force: true, ids: [id] });
      return;
    }
    if (event.target.closest('[data-bs-retry]')) {
      event.preventDefault();
      void load();
      return;
    }
    if (event.target.closest('[data-bs-create-book-source]')) {
      event.preventDefault();
      context.onCreateBookSource?.();
      return;
    }
    if (event.target.closest('[data-bs-ai-create]')) {
      event.preventDefault();
      context.onAiCreate?.();
      return;
    }
    if (event.target.closest('[data-bs-clear-search]')) {
      event.preventDefault();
      context.onClearSearch?.();
      setSearch('');
      return;
    }
    const toggle = event.target.closest('[data-toggle-resource]');
    if (toggle) {
      event.preventDefault();
      event.stopPropagation();
      context.onToggleResource?.(Number(toggle.dataset.toggleResource), toggle);
      return;
    }
    const copy = event.target.closest('[data-copy-link]');
    if (copy) {
      event.preventDefault();
      event.stopPropagation();
      context.onCopyResource?.(Number(copy.dataset.copyLink));
      return;
    }
    const cancel = event.target.closest('[data-bs-cancel-run]');
    if (cancel) {
      event.preventDefault();
      void cancelRun(cancel);
      return;
    }
    const card = event.target.closest('[data-resource-id]');
    if (card && !event.target.closest('button') && !event.target.closest('a')) {
      context.onEditCollection?.(Number(card.dataset.resourceId));
    }
  }

  function onRootKeydown(event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.target.closest('button') || event.target.closest('a') || event.target.closest('input')) {
      return;
    }
    const card = event.target.closest('[data-resource-id]');
    if (!card) return;
    event.preventDefault();
    context.onEditCollection?.(Number(card.dataset.resourceId));
  }

  function onDocumentClick(event) {
    if (!moreMenuOpen) return;
    if (!event.target.closest('[data-bs-more-menu]')) closeMoreMenu();
  }

  function onDocumentKeydown(event) {
    if (event.key !== 'Escape' || !moreMenuOpen) return;
    const details = root.querySelector('[data-bs-more-menu]');
    closeMoreMenu();
    details?.querySelector('summary')?.focus({ preventScroll: true });
  }

  function onVisibility() {
    if (destroyed) return;
    if (document.hidden) {
      clearTimeout(pollTimer);
      return;
    }
    if (activeRun && !activeRun.finished) schedulePoll();
  }

  function tick() {
    if (destroyed) return;
    paintCountdowns();
  }

  /* ---------------------- 生命周期 ---------------------- */

  root.addEventListener('click', onRootClick);
  root.addEventListener('keydown', onRootKeydown);
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', onDocumentKeydown);
  document.addEventListener('visibilitychange', onVisibility);
  tickTimer = setInterval(tick, 1000);

  const destroy = () => {
    destroyed = true;
    clearTimeout(pollTimer);
    clearInterval(tickTimer);
    root.removeEventListener('click', onRootClick);
    root.removeEventListener('keydown', onRootKeydown);
    document.removeEventListener('click', onDocumentClick);
    document.removeEventListener('keydown', onDocumentKeydown);
    document.removeEventListener('visibilitychange', onVisibility);
    modal?.searchDebounced?.cancel?.();
    if (modal) {
      modal.settings.dirty = false;
      modal.controller.close();
    }
    modal = null;
    scopeModal?.close();
    scopeModal = null;
    moreMenuOpen = false;
  };

  function openInitialView(view) {
    if (view !== 'settings' && view !== 'history') return;
    openCheckModal({ collectionId: 0, view, fromNotification: view === 'settings' });
  }

  return {
    load,
    destroy,
    setSearch,
    setResources,
    openInitialView,
    openCheckModal,
  };
}

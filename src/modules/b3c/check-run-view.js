/*
 * CheckRunView 统一映射（01 §4.1/§4.6，06-02 裁决：列表剥离逐目标明细）。
 * 三类型共用同一形状；DB 行没有 cancelled_at/error 列，终态按可派生字段只读映射，
 * 不因 GET 写业务表。
 */
import { CHECK_RUN_TYPES, typeFromCheckRunId } from './ids.js';

export const CHECK_RUN_STATUSES = Object.freeze([
  'queued',
  'running',
  'finished',
  'failed',
  'cancelled',
]);

export const CHECK_RUN_ERRORS = Object.freeze({
  check_run_timeout: '体检批次超时',
  check_run_interrupted: '体检批次中断',
  internal_error: '体检批次失败',
});

export const SUBSCRIPTION_ITEM_STATUSES = Object.freeze([
  'pending',
  'running',
  'ok',
  'failed',
  'skipped',
  'incomplete',
]);

export function progressOf(total, checked) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const safeChecked = Math.min(safeTotal, Math.max(0, Number(checked) || 0));
  const percent = safeTotal > 0 ? Math.min(100, Math.floor((safeChecked / safeTotal) * 100)) : 0;
  return {
    total: safeTotal,
    checked: safeChecked,
    remaining: Math.max(0, safeTotal - safeChecked),
    percent,
  };
}

function errorOf(code) {
  return code ? { code, message: CHECK_RUN_ERRORS[code] } : null;
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function subscriptionRunView(state, { includeItems = true } = {}) {
  if (!state) return null;
  const items = includeItems ? state.summary.items : [];
  return {
    id: state.id,
    type: 'subscription',
    status: state.status,
    scope: state.scope,
    createdAt: state.createdAt,
    startedAt: state.startedAt || null,
    finishedAt: state.finishedAt || null,
    cancelledAt: state.cancelledAt || null,
    progress: progressOf(state.total, state.checked),
    partial: state.status === 'finished' && state.checked < state.total,
    summary: { ...state.summary, items },
    error: state.error || null,
  };
}

function dbRowTerminal(row, state) {
  if (state && !state.finished) return { status: 'running', error: null };
  if (!row?.finished_at && !state) {
    // 重启/异常后没有内存态的未完成行：只读派生为中断失败，不写库。
    return { status: 'failed', error: errorOf('check_run_interrupted') };
  }
  if (row?.cancelled) return { status: 'cancelled', error: null };
  if (row?.interrupted) return { status: 'failed', error: errorOf('check_run_interrupted') };
  if (row?.timed_out) return { status: 'failed', error: errorOf('check_run_timeout') };
  return { status: 'finished', error: null };
}

function baseDbView(row, state, type) {
  const terminal = dbRowTerminal(row, state);
  const total = Number(row?.total ?? state?.total ?? 0) || 0;
  const checked = Number(row?.checked ?? state?.checked ?? 0) || 0;
  const notStarted = Math.max(0, total - checked);
  const finishedAt = row?.finished_at || state?.finishedAt || null;
  return {
    id: row?.run_id || state?.id || '',
    type,
    status: terminal.status,
    createdAt: row?.created_at || row?.started_at || state?.createdAt || '',
    startedAt: row?.started_at || state?.startedAt || null,
    finishedAt,
    cancelledAt: terminal.status === 'cancelled' ? finishedAt : null,
    progress: progressOf(total, checked),
    partial: terminal.status === 'finished' && notStarted > 0,
    error: terminal.error,
    notStarted,
    row,
    state,
  };
}

function scopeOfRow(row, state, extra = {}) {
  if (!row && state?.scope) {
    return {
      mode: state.scope.mode === 'selected' ? 'selected' : 'all',
      resourceIds: Array.isArray(state.scope.resourceIds) ? state.scope.resourceIds : [],
      ...extra,
    };
  }
  return {
    mode: row?.scope_mode === 'selected' ? 'selected' : 'all',
    resourceIds: parseJsonArray(row?.scope_resource_ids).map(Number),
    ...extra,
  };
}

export function bookSourceRunView(row, state = null) {
  if (!row && !state) return null;
  const base = baseDbView(row, state, 'book-source');
  const notStarted = base.notStarted;
  const cancelled = Number(row?.cancelled ?? (state?.cancelled ? 1 : 0)) || 0;
  const timedOut = Number(row?.timed_out ?? (state?.timedOut ? 1 : 0)) || 0;
  const interrupted = Number(row?.interrupted ?? 0) || 0;
  return {
    id: base.id,
    type: base.type,
    status: base.status,
    scope: scopeOfRow(row, state),
    createdAt: base.createdAt,
    startedAt: base.startedAt,
    finishedAt: base.finishedAt,
    cancelledAt: base.cancelledAt,
    progress: base.progress,
    partial: base.partial,
    summary: {
      passed: Number(row?.passed ?? 0) || 0,
      suspect: Number(row?.suspect ?? 0) || 0,
      unknown: Number(row?.unknown ?? 0) || 0,
      notStarted,
      cancelled: cancelled ? notStarted : 0,
      timedOut: timedOut ? notStarted : 0,
      interrupted: interrupted ? notStarted : 0,
      requestCount: Number(row?.request_count ?? state?.requestCount ?? 0) || 0,
      durationMs: Number(row?.duration_ms ?? 0) || 0,
      skippedResources: parseJsonArray(row?.skipped_resources),
    },
    error: base.error,
  };
}

export function tvboxRunView(row, state = null) {
  if (!row && !state) return null;
  const base = baseDbView(row, state, 'tvbox');
  const notStarted = base.notStarted;
  const cancelled = Number(row?.cancelled ?? (state?.cancelled ? 1 : 0)) || 0;
  const timedOut = Number(row?.timed_out ?? (state?.timedOut ? 1 : 0)) || 0;
  const interrupted = Number(row?.interrupted ?? 0) || 0;
  return {
    id: base.id,
    type: base.type,
    status: base.status,
    scope: scopeOfRow(row, state, {
      sampleChannels: Boolean(row?.sample_channels ?? state?.sampleChannels),
    }),
    createdAt: base.createdAt,
    startedAt: base.startedAt,
    finishedAt: base.finishedAt,
    cancelledAt: base.cancelledAt,
    progress: base.progress,
    partial: base.partial,
    summary: {
      passed: Number(row?.passed ?? 0) || 0,
      suspect: Number(row?.suspect ?? 0) || 0,
      unknown: Number(row?.unknown ?? 0) || 0,
      notStarted,
      cancelled: cancelled ? notStarted : 0,
      timedOut: timedOut ? notStarted : 0,
      interrupted: interrupted ? notStarted : 0,
      requestCount: Number(row?.request_count ?? state?.requestCount ?? 0) || 0,
      durationMs: Number(row?.duration_ms ?? 0) || 0,
      sampleChannels: Boolean(row?.sample_channels ?? state?.sampleChannels),
      liveLists: Number(row?.live_lists ?? state?.liveLists ?? 0) || 0,
      channels: Number(row?.channels ?? state?.channels ?? 0) || 0,
      badLines: Number(row?.bad_lines ?? state?.badLines ?? 0) || 0,
      parseErrors: [],
    },
    error: base.error,
  };
}

/** 列表统一视图：剥离逐目标明细（subscription items / 书源与 TVBox 本就不含）。 */
export function runViewForList(type, row, state) {
  if (type === 'subscription') return subscriptionRunView(state, { includeItems: false });
  if (type === 'book-source') return bookSourceRunView(row, state, { includeItems: false });
  return tvboxRunView(row, state, { includeItems: false });
}

export function runView(type, row, state) {
  if (type === 'subscription') return subscriptionRunView(state);
  if (type === 'book-source') return bookSourceRunView(row, state);
  return tvboxRunView(row, state);
}

/** 排序键：startedAt 降序（queued 用 createdAt），同值 id 降序。 */
export function runSortKey(view) {
  return {
    at: Date.parse(view.startedAt || view.createdAt || '') || 0,
    id: String(view.id || ''),
  };
}

export function sortRunViews(list) {
  return [...list].sort((a, b) => {
    const left = runSortKey(a);
    const right = runSortKey(b);
    if (left.at !== right.at) return right.at - left.at;
    return right.id.localeCompare(left.id);
  });
}

export function isCheckRunType(value) {
  return CHECK_RUN_TYPES.includes(value);
}

export function inferType(id, dbLookup) {
  return typeFromCheckRunId(id) || dbLookup(id);
}

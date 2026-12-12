/*
 * CheckRunView 统一映射（01 §4.1/§4.6，06-02 裁决：列表剥离逐目标明细）。
 * 三类型共用同一形状；DB 行没有 cancelled_at/error 列，终态按可派生字段只读映射，
 * 不因 GET 写业务表。
 */
import { CHECK_RUN_TYPES, typeFromCheckRunId } from './ids.js';

export const CHECK_RUN_STATUSES: ReadonlyArray<string> = Object.freeze([
  'queued',
  'running',
  'finished',
  'failed',
  'cancelled',
]);

export const CHECK_RUN_ERRORS: Readonly<Record<string, string>> = Object.freeze({
  check_run_timeout: '体检批次超时',
  check_run_interrupted: '体检批次中断',
  internal_error: '体检批次失败',
});

export const SUBSCRIPTION_ITEM_STATUSES: ReadonlyArray<string> = Object.freeze([
  'pending',
  'running',
  'ok',
  'failed',
  'skipped',
  'incomplete',
]);

/** run/check DB 行的只读形状（5g 行接口与本批 tvbox 行接口按需满足）。 */
export type RunRowLike = {
  run_id?: string | null;
  scope_mode?: string | null;
  scope_resource_ids?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  created_at?: string | null;
  cancelled?: number | null;
  timed_out?: number | null;
  interrupted?: number | null;
  passed?: number | null;
  suspect?: number | null;
  unknown?: number | null;
  request_count?: number | null;
  duration_ms?: number | null;
  total?: number | null;
  checked?: number | null;
  skipped_resources?: string | null;
  sample_channels?: number | null;
  live_lists?: number | null;
  channels?: number | null;
  bad_lines?: number | null;
};

/** run/check 进程内 state 的基础形状（三域 state 均必有 id/status/createdAt/total/checked）。 */
export type RunStateBase = {
  id: string;
  status: string;
  createdAt: string;
  total: number;
  checked: number;
  scope?: { mode?: unknown; resourceIds?: unknown };
  startedAt?: string;
  finishedAt?: string;
  cancelledAt?: string;
  error?: { code: string; message: string } | null;
  finished?: boolean;
  cancelled?: boolean;
  timedOut?: boolean;
  requestCount?: number;
  sampleChannels?: boolean;
  liveLists?: number;
  channels?: number;
  badLines?: number;
};

/** 订阅作业 state：summary.items 必在（其它两域可无 summary）。 */
export type RunStateLike = RunStateBase & { summary: { items: unknown[] } };

export type RunScopeView = {
  mode: string;
  resourceIds: unknown[];
  [key: string]: unknown;
};

export type ProgressView = {
  total: number;
  checked: number;
  remaining: number;
  percent: number;
};

export type CheckRunView = {
  id: string;
  type: string;
  status: string;
  scope: unknown;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelledAt: string | null;
  progress: ProgressView;
  partial: boolean;
  summary: { [key: string]: unknown };
  error: { code: string; message: string } | null;
};

export function progressOf(total: unknown, checked: unknown): ProgressView {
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

function errorOf(code: string): { code: string; message: string } | null {
  return code ? { code, message: CHECK_RUN_ERRORS[code] } : null;
}

function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function intOr(value: unknown, fallback = 0): number {
  return Number(value ?? fallback) || 0;
}

function checkSummary(row: RunRowLike | null, state: RunStateBase | null, notStarted: number) {
  const cancelled = intOr(row?.cancelled ?? (state?.cancelled ? 1 : 0));
  const timedOut = intOr(row?.timed_out ?? (state?.timedOut ? 1 : 0));
  const interrupted = intOr(row?.interrupted);
  return {
    passed: intOr(row?.passed),
    suspect: intOr(row?.suspect),
    unknown: intOr(row?.unknown),
    notStarted,
    cancelled: cancelled ? notStarted : 0,
    timedOut: timedOut ? notStarted : 0,
    interrupted: interrupted ? notStarted : 0,
    requestCount: intOr(row?.request_count ?? state?.requestCount),
    durationMs: intOr(row?.duration_ms),
  };
}

export function subscriptionRunView(state: RunStateLike): CheckRunView;
export function subscriptionRunView(
  state: RunStateLike,
  options: { includeItems?: boolean },
): CheckRunView;
export function subscriptionRunView(
  state: RunStateLike | null,
  options?: { includeItems?: boolean },
): CheckRunView | null;
export function subscriptionRunView(
  state: RunStateLike | null,
  { includeItems = true }: { includeItems?: boolean } = {},
): CheckRunView | null {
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

function dbRowTerminal(
  row: RunRowLike | null,
  state: RunStateBase | null,
): { status: string; error: { code: string; message: string } | null } {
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

type BaseDbView = {
  id: string;
  type: string;
  status: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelledAt: string | null;
  progress: ProgressView;
  partial: boolean;
  error: { code: string; message: string } | null;
  notStarted: number;
};

function baseDbView(row: RunRowLike | null, state: RunStateBase | null, type: string): BaseDbView {
  const terminal = dbRowTerminal(row, state);
  const total = intOr(row?.total ?? state?.total);
  const checked = intOr(row?.checked ?? state?.checked);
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
  };
}

function scopeOfRow(
  row: RunRowLike | null,
  state: RunStateBase | null,
  extra: { [key: string]: unknown } = {},
): RunScopeView {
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

export function bookSourceRunView(row: RunRowLike, state?: RunStateBase | null): CheckRunView;
export function bookSourceRunView(
  row: RunRowLike,
  state: RunStateBase | null | undefined,
  options: { includeItems?: boolean },
): CheckRunView;
export function bookSourceRunView(
  row: RunRowLike | null,
  state?: RunStateBase | null,
): CheckRunView | null;
export function bookSourceRunView(
  row: RunRowLike | null,
  state?: RunStateBase | null,
  options?: { includeItems?: boolean },
): CheckRunView | null;
export function bookSourceRunView(
  row: RunRowLike | null,
  state: RunStateBase | null = null,
): CheckRunView | null {
  if (!row && !state) return null;
  const base = baseDbView(row, state, 'book-source');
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
      ...checkSummary(row, state, base.notStarted),
      skippedResources: parseJsonArray(row?.skipped_resources),
    },
    error: base.error,
  };
}

export function tvboxRunView(row: RunRowLike, state?: RunStateBase | null): CheckRunView;
export function tvboxRunView(
  row: RunRowLike,
  state: RunStateBase | null | undefined,
  options: { includeItems?: boolean },
): CheckRunView;
export function tvboxRunView(
  row: RunRowLike | null,
  state?: RunStateBase | null,
): CheckRunView | null;
export function tvboxRunView(
  row: RunRowLike | null,
  state?: RunStateBase | null,
  options?: { includeItems?: boolean },
): CheckRunView | null;
export function tvboxRunView(
  row: RunRowLike | null,
  state: RunStateBase | null = null,
): CheckRunView | null {
  if (!row && !state) return null;
  const base = baseDbView(row, state, 'tvbox');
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
      ...checkSummary(row, state, base.notStarted),
      sampleChannels: Boolean(row?.sample_channels ?? state?.sampleChannels),
      liveLists: intOr(row?.live_lists ?? state?.liveLists),
      channels: intOr(row?.channels ?? state?.channels),
      badLines: intOr(row?.bad_lines ?? state?.badLines),
      parseErrors: [],
    },
    error: base.error,
  };
}

/** 列表统一视图：剥离逐目标明细（subscription items / 书源与 TVBox 本就不含）。 */
export function runViewForList(
  type: string,
  row: RunRowLike | null,
  state: RunStateBase | RunStateLike | null,
): CheckRunView | null {
  if (type === 'subscription') {
    if (!state) return null;
    // base 直接读 state.summary.items；缺 summary 时同样抛 TypeError（订阅作业必有 summary）。
    if (!('summary' in state)) throw new TypeError('订阅作业 state 缺少 summary');
    return subscriptionRunView(state, { includeItems: false });
  }
  if (type === 'book-source') return bookSourceRunView(row, state);
  return tvboxRunView(row, state);
}

export function runView(
  type: string,
  row: RunRowLike | null,
  state: RunStateBase | RunStateLike | null,
): CheckRunView | null {
  if (type === 'subscription') {
    if (!state) return null;
    // base 直接读 state.summary.items；缺 summary 时同样抛 TypeError（订阅作业必有 summary）。
    if (!('summary' in state)) throw new TypeError('订阅作业 state 缺少 summary');
    return subscriptionRunView(state);
  }
  if (type === 'book-source') return bookSourceRunView(row, state);
  return tvboxRunView(row, state);
}

/** 排序键：startedAt 降序（queued 用 createdAt），同值 id 降序。 */
export function runSortKey(view: CheckRunView): { at: number; id: string } {
  return {
    at: Date.parse(view.startedAt || view.createdAt || '') || 0,
    id: String(view.id || ''),
  };
}

export function sortRunViews(list: CheckRunView[]): CheckRunView[] {
  return [...list].sort((a, b) => {
    const left = runSortKey(a);
    const right = runSortKey(b);
    if (left.at !== right.at) return right.at - left.at;
    return right.id.localeCompare(left.id);
  });
}

export function isCheckRunType(value: string): boolean {
  return CHECK_RUN_TYPES.includes(value);
}

export function inferType(id: unknown, dbLookup: (id: unknown) => string | null): string | null {
  return typeFromCheckRunId(id) || dbLookup(id);
}

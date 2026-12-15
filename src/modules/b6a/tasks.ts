/*
 * B6a 后台任务接线（3.0 注入版）：16 项任务与旧入口一一对应。
 * 只使用 3.0 db/services；不 import 旧 db/旧任务模块（R1）。
 * 定时器 unref；stop 幂等；异常只记录非敏感日志，不影响进程。
 */
import { moduleLogger, errText } from '../../infra/logger.js';
import {
  buildSourceSyncFailurePayload,
  clearSourceSyncEventState,
  createDispatchSeam,
} from './monitor-notify.js';
import { maybeNotifyResourceChanged } from './resource-changed.js';
import { startHostAlertScheduler } from './host-alerts.js';
import { startCertNoticeScheduler } from './cert-notices.js';
import {
  expireAggregateRows,
  runAggregateExpiredNotices,
  runAggregateExpiringNotices,
} from './expiry-notices.js';
import { startMonitorScheduler as startMonitorSchedulerImpl } from './tasks-monitor.js';
import {
  HOUR,
  MINUTE,
  cleanupVersionTable,
  clearTimer,
  daily,
  drainTasks,
  guarded,
  markInterrupted,
  runHostRetentionCycle,
  runLogRetention,
  runMonitorRetentionCycle,
  scheduleInitial,
  setTimer,
  startChecks,
  taskStopped,
  trackTask,
} from './tasks-support.js';
import type { DispatchFn } from './host-alert-dispatch.js';
import type { DispatchSeam } from './monitor-notify.js';
import type { ProbeDeps } from './tasks-monitor.js';
import type { ChangeSummary } from './resource-changed.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';

export {
  RETENTION_BATCH_SIZE,
  RETENTION_MAX_BATCHES_PER_TABLE,
  VERSION_RETENTION_BATCH_SIZE,
  VERSION_RETENTION_MAX_BATCHES,
} from './tasks-support.js';
export { runLogRetention, runHostRetentionCycle, runMonitorRetentionCycle };

const LOG = 'b6a-tasks';
export const BACKGROUND_TASK_NAMES = Object.freeze([
  'startResourceSync',
  'startVersionRetention',
  'startAggregateVersionRetention',
  'startSubscriptionChecks',
  'startBookSourceChecks',
  'startTvboxChecks',
  'startHostRetention',
  'startHostAlerts',
  'startMonitorScheduler',
  'startMonitorRetention',
  'startCertNotices',
  'startMcpBackgroundRefresh',
  'startAggregateExpirySweeper',
  'readHolidayRemoteConfig',
  'startHolidayRefreshScheduler',
  'startLogRetention',
  'startBackupAuto',
  'startAiSamplingRetention',
]);

interface CheckService {
  activeRun?: () => unknown;
  startRun?: (input: { scope: { mode: string } }) => Promise<unknown>;
}
interface SyncResult {
  conflict?: unknown;
  changed?: unknown;
  version?: { summary?: ChangeSummary | null } | null;
}
interface McpChecks {
  checkResource?: (id: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>;
  checkMember?: (
    aggregationId: unknown,
    memberId: unknown,
    options?: { signal?: AbortSignal },
  ) => Promise<unknown>;
}
interface BackgroundServices {
  b3b: {
    resources: {
      sync: (
        id: unknown,
        revision: unknown,
        options?: { signal?: AbortSignal },
      ) => Promise<SyncResult>;
    };
  };
  b3c?: { subscription?: CheckService; bookSource?: CheckService };
  b5b?: {
    admin?: { checks?: McpChecks };
    gateway?: { state?: { closeAll?: (reason: string) => unknown } };
  };
  b4?: { monitors?: { store?: { decryptMonitorTarget?: (row: unknown) => unknown } } };
  auditWriter?: { write?: (entry: Record<string, unknown>) => unknown };
  settingsService?: { readAggregateExpiryReminderDays?: () => unknown };
  holidayFetch?: {
    readHolidayRemoteConfig?: () => unknown;
    autoRefreshTick?: (now?: number, logger?: unknown, signal?: AbortSignal) => unknown;
  };
  holidaysService?: {
    readHolidayRemoteConfig?: () => unknown;
    autoRefreshTick?: (now?: number, logger?: unknown, signal?: AbortSignal) => unknown;
  };
  b5a?: { pruneAiUsageCounters?: () => unknown; sampling?: { runRetention: () => unknown } };
  backupAuto?: { recover: () => unknown; tick: (clock: unknown) => unknown };
  notificationDelivery?: DispatchSeam | null;
}
interface TaskContext {
  db: PlatformDatabase;
  services: BackgroundServices;
  env: { SUB_DECK_MCP_SCHEDULER?: string; SUB_DECK_HOLIDAY_SCHEDULER?: string };
  monitorProbeDeps: ProbeDeps | null;
  clock: () => number;
  dispatch: DispatchFn | null;
  log: { warn: (message: string, fields?: Record<string, unknown>) => void };
  timers: Map<string, NodeJS.Timeout>;
  stopped: Set<string>;
  abort: AbortController;
  signal: AbortSignal;
  pending: Set<Promise<void>>;
  trackPromise: (promise: Promise<unknown>) => void;
}
/** 资源自动同步到期行（SELECT 列见 resourceSyncDueRows）。 */
interface SyncRow extends SqlRow {
  id: number;
  revision: number;
  source_synced_at: string | null;
}
/** 来源同步失败通知行：复用 buildSourceSyncFailurePayload 的入参视图。 */
type SourceSyncRow = NonNullable<Parameters<typeof buildSourceSyncFailurePayload>[0]>;
type Err = { message?: unknown } | null | undefined;
interface CreateTasksOptions {
  db: PlatformDatabase;
  services: BackgroundServices;
  env?: { SUB_DECK_MCP_SCHEDULER?: string; SUB_DECK_HOLIDAY_SCHEDULER?: string };
  monitorProbeDeps?: ProbeDeps | null;
  clock?: () => number;
}
export function notifySourceSyncFailure(ctx: TaskContext, row: SourceSyncRow, err: Err): void {
  try {
    if (typeof ctx.dispatch !== 'function') return;
    ctx.dispatch(buildSourceSyncFailurePayload(row, err));
  } catch (notifyErr) {
    ctx.log.warn('失败通知派发异常', { id: Number(row.id), error: errText(notifyErr as Err) });
  }
}

export function clearSourceSyncFailureState(ctx: TaskContext, id: unknown): void {
  clearSourceSyncEventState(ctx.services?.notificationDelivery, id);
}

/**
 * 来源同步失败后的最小重试间隔：失败会写 source_checked_at + source_error，
 * 在退避窗口内不再进入到期集，避免每分钟重试打爆上游。
 */
export const SOURCE_SYNC_FAILURE_RETRY_MS = 5 * 60 * 1000;

/**
 * 资源自动同步的到期查询：到期条件与 LIMIT 必须同一条 SQL。
 * 若先取 20 行再在 JS 过滤，未到期的前 20 行会挡住后续所有到期资源。
 * 成功同步（无论内容是否变化）都会推进 source_synced_at；失败只推进 source_checked_at，
 * 并按 SOURCE_SYNC_FAILURE_RETRY_MS 退避后重试。
 */
export function resourceSyncDueRows(db: PlatformDatabase, now = Date.now(), limit = 20): SyncRow[] {
  const nowIso = new Date(now).toISOString();
  return db
    .prepare(
      `SELECT id, name, kind, source_url, revision, source_interval, source_synced_at
         FROM resources
        WHERE source_auto_update = 1 AND enabled = 1 AND merged_into IS NULL
          AND source_url <> ''
          AND (
            source_synced_at IS NULL OR source_synced_at = ''
            OR julianday(source_synced_at) IS NULL
            OR julianday(source_synced_at) + COALESCE(source_interval, 0) / 86400.0
               <= julianday(?)
          )
          AND (
            source_checked_at IS NULL OR source_checked_at = ''
            OR julianday(source_checked_at) IS NULL
            OR julianday(source_checked_at) + ? / 86400000.0 <= julianday(?)
          )
        ORDER BY id ASC LIMIT ?`,
    )
    .all(nowIso, SOURCE_SYNC_FAILURE_RETRY_MS, nowIso, limit) as SyncRow[];
}

/** 一轮资源自动同步（导出供测试注入；不依赖定时器/sleep）。 */
export async function runResourceSyncCycle(ctx: TaskContext): Promise<number> {
  const rows = resourceSyncDueRows(ctx.db, ctx.clock());
  for (const row of rows) {
    if (taskStopped(ctx, 'resource-sync')) break;
    // 基线必须在同步写入前读取：首次成功同步只建立基线，不发送变更摘要。
    const hasBaseline = Boolean(String(row.source_synced_at || '').trim());
    try {
      const result = ctx.signal
        ? await ctx.services.b3b.resources.sync(row.id, row.revision, { signal: ctx.signal })
        : await ctx.services.b3b.resources.sync(row.id, row.revision);
      if (taskStopped(ctx, 'resource-sync')) break;
      clearSourceSyncFailureState(ctx, row.id);
      if (hasBaseline && !result?.conflict) {
        maybeNotifyResourceChanged({
          db: ctx.db,
          dispatch: ctx.dispatch,
          row,
          result,
          nowMs: Number(ctx.clock()),
        });
      }
    } catch (err) {
      if (taskStopped(ctx, 'resource-sync')) break;
      ctx.log.warn('资源自动同步失败', { id: Number(row.id), error: errText(err as Err) });
      notifySourceSyncFailure(ctx, row, err as Err);
    }
  }
  return rows.length;
}

function startResourceSync(ctx: TaskContext): void {
  if (ctx.stopped.has('resource-sync')) return;
  let running = false;
  const tick = async () => {
    if (running || taskStopped(ctx, 'resource-sync')) return;
    running = true;
    try {
      await runResourceSyncCycle(ctx);
    } finally {
      running = false;
    }
  };
  scheduleInitial(ctx, 'resource-sync', () => void guarded(ctx, '资源自动同步', tick), 10_000);
  setTimer(
    ctx,
    'resource-sync',
    setInterval(() => void guarded(ctx, '资源自动同步', tick), MINUTE),
  );
}

function startVersionRetention(ctx: TaskContext): void {
  if (ctx.stopped.has('version-retention')) return;
  daily(ctx, 'version-retention', () =>
    cleanupVersionTable(ctx, 'resource_versions', 'resource_id'),
  );
}

function startAggregateVersionRetention(ctx: TaskContext): void {
  if (ctx.stopped.has('aggregate-version-retention')) return;
  daily(ctx, 'aggregate-version-retention', () =>
    cleanupVersionTable(ctx, 'aggregate_versions', 'aggregate_id'),
  );
}

function startSubscriptionChecks(ctx: TaskContext): void {
  startChecks(ctx, {
    key: '订阅',
    label: '订阅自动体检',
    stopKey: 'subscription-checks',
    autoKey: 'subscription_check_auto',
    autoFallback: true,
    intervalKey: 'subscription_check_interval_hours',
    intervalFallback: 12,
    service: ctx.services.b3c?.subscription,
  });
}

function startBookSourceChecks(ctx: TaskContext): void {
  if (ctx.stopped.has('book-source-checks')) return;
  markInterrupted(ctx, 'book_source_check_runs');
  startChecks(ctx, {
    key: '书源',
    label: '书源自动体检',
    stopKey: 'book-source-checks',
    autoKey: 'book_source_check_auto',
    autoFallback: false,
    intervalKey: 'book_source_check_interval_hours',
    intervalFallback: 24,
    service: ctx.services.b3c?.bookSource,
  });
}

function startTvboxChecks(ctx: TaskContext): void {
  if (ctx.stopped.has('tvbox-checks')) return;
  markInterrupted(ctx, 'tvbox_check_runs');
}

function startHostRetention(ctx: TaskContext): void {
  if (ctx.stopped.has('host-retention')) return;
  const run = () => runHostRetentionCycle(ctx);
  guarded(ctx, '主机采样清理', run);
  setTimer(
    ctx,
    'host-retention',
    setInterval(() => guarded(ctx, '主机采样清理', run), HOUR),
  );
}

function startMonitorRetention(ctx: TaskContext): void {
  if (ctx.stopped.has('monitor-retention')) return;
  const run = () => runMonitorRetentionCycle(ctx);
  guarded(ctx, '服务心跳清理', run);
  setTimer(
    ctx,
    'monitor-retention',
    setInterval(() => guarded(ctx, '服务心跳清理', run), HOUR),
  );
}

function startMcpBackgroundRefresh(ctx: TaskContext): void {
  if (ctx.stopped.has('mcp-patrol')) return;
  if (String(ctx.env.SUB_DECK_MCP_SCHEDULER || '') === '0') return;
  let running = false;
  const run = async () => {
    if (running || taskStopped(ctx, 'mcp-patrol')) return;
    running = true;
    try {
      const checks = ctx.services.b5b?.admin?.checks;
      if (!checks) return;
      for (const row of ctx.db.prepare('SELECT id FROM mcp_servers WHERE enabled = 1').all()) {
        if (taskStopped(ctx, 'mcp-patrol')) return;
        await checks.checkResource?.(row.id, { signal: ctx.signal }).catch((): null => null);
      }
      const members = ctx.db
        .prepare(
          `SELECT member.aggregation_id, member.id
             FROM mcp_aggregation_servers AS member
             JOIN mcp_aggregations AS aggregation ON aggregation.id = member.aggregation_id
            WHERE member.enabled = 1 AND aggregation.enabled = 1`,
        )
        .all();
      for (const member of members) {
        if (taskStopped(ctx, 'mcp-patrol')) return;
        await checks
          .checkMember?.(member.aggregation_id, member.id, { signal: ctx.signal })
          .catch((): null => null);
      }
    } finally {
      running = false;
    }
  };
  scheduleInitial(ctx, 'mcp-patrol', () => void guarded(ctx, 'MCP 后台巡检', run), 30_000);
  setTimer(
    ctx,
    'mcp-patrol',
    setInterval(() => void guarded(ctx, 'MCP 后台巡检', run), 5 * MINUTE),
  );
}

function reminderDaysOf(ctx: TaskContext): unknown {
  try {
    return ctx.services?.settingsService?.readAggregateExpiryReminderDays?.();
  } catch {
    return undefined;
  }
}

/** 一轮到期提醒 + 到期停用扫描；导出供单测直接注入 now/dispatch。 */
export function runAggregateExpiryCycle(
  ctx: TaskContext,
  now = Number(ctx.clock?.() ?? Date.now()),
): void {
  runAggregateExpiringNotices({
    db: ctx.db,
    dispatch: ctx.dispatch,
    nowMs: now,
    reminderDays: reminderDaysOf(ctx),
    log: ctx.log,
  });
  expireAggregateRows(ctx, 'aggregates', now);
  expireAggregateRows(ctx, 'mcp_aggregations', now);
  // 到期通知单 tick 最多 20 条（普通 + MCP 聚合共享额度），剩余留到下一轮（F-01）。
  runAggregateExpiredNotices({
    db: ctx.db,
    dispatch: ctx.dispatch,
    nowMs: now,
    log: ctx.log,
  });
}

function startAggregateExpirySweeper(ctx: TaskContext): void {
  if (ctx.stopped.has('aggregate-expiry')) return;
  let running = false;
  const run = () => {
    if (running || taskStopped(ctx, 'aggregate-expiry')) return;
    running = true;
    try {
      runAggregateExpiryCycle(ctx);
    } catch (err) {
      ctx.log?.warn?.('聚合到期扫描失败', { error: errText(err as Err) });
    } finally {
      running = false;
    }
  };
  guarded(ctx, '聚合到期扫描', run);
  setTimer(
    ctx,
    'aggregate-expiry',
    setInterval(() => guarded(ctx, '聚合到期扫描', run), 15_000),
  );
}

function readHolidayRemoteConfig(ctx: TaskContext): { enabled?: unknown } {
  try {
    const service =
      typeof ctx.services.holidayFetch?.readHolidayRemoteConfig === 'function'
        ? ctx.services.holidayFetch
        : ctx.services.holidaysService;
    return service?.readHolidayRemoteConfig?.() || { enabled: false };
  } catch {
    return { enabled: false };
  }
}

function startHolidayRefreshScheduler(ctx: TaskContext): void {
  if (ctx.stopped.has('holiday-refresh')) return;
  if (String(ctx.env.SUB_DECK_HOLIDAY_SCHEDULER || '') === '0') return;
  const run = () => {
    if (taskStopped(ctx, 'holiday-refresh')) return;
    const service =
      typeof ctx.services.holidayFetch?.autoRefreshTick === 'function'
        ? ctx.services.holidayFetch
        : ctx.services.holidaysService;
    return service?.autoRefreshTick?.(ctx.clock(), undefined, ctx.signal);
  };
  scheduleInitial(ctx, 'holiday-refresh', () => void guarded(ctx, '节假日刷新', run), 5000);
  setTimer(
    ctx,
    'holiday-refresh',
    setInterval(() => void guarded(ctx, '节假日刷新', run), MINUTE),
  );
}

function startLogRetention(ctx: TaskContext): void {
  if (ctx.stopped.has('log-retention')) return;
  const run = () => runLogRetention(ctx);
  guarded(ctx, '日志保留清理', run);
  setTimer(
    ctx,
    'log-retention',
    setInterval(() => guarded(ctx, '日志保留清理', run), 6 * HOUR),
  );
}

function startAiSamplingRetention(ctx: TaskContext): void {
  if (ctx.stopped.has('ai-sampling-retention')) return;
  const service = ctx.services?.b5a?.sampling;
  if (!service || typeof service.runRetention !== 'function') return;
  const run = () => service.runRetention();
  // 启动即清理一次；之后每小时（失败只 warn，不影响其他保留任务与请求路径）。
  guarded(ctx, 'AI 采样保留清理', run);
  setTimer(
    ctx,
    'ai-sampling-retention',
    setInterval(() => guarded(ctx, 'AI 采样保留清理', run), HOUR),
  );
}

function startBackupAuto(ctx: TaskContext): void {
  if (ctx.stopped.has('backup-auto')) return;
  const service = ctx.services?.backupAuto;
  if (!service) return;
  try {
    service.recover();
  } catch (err) {
    ctx.log.warn('备份启动恢复失败', { error: errText(err as Err) });
  }
  const run = () => service.tick(ctx.clock());
  scheduleInitial(ctx, 'backup-auto', () => void guarded(ctx, '备份调度', run), 5000);
  setTimer(
    ctx,
    'backup-auto',
    setInterval(() => guarded(ctx, '备份调度', run), MINUTE),
  );
}

const STOP_KEYS = [
  'resource-sync',
  'version-retention',
  'aggregate-version-retention',
  'subscription-checks',
  'book-source-checks',
  'tvbox-checks',
  'host-retention',
  'host-alerts',
  'monitor-scheduler',
  'monitor-retention',
  'cert-notices',
  'mcp-patrol',
  'aggregate-expiry',
  'holiday-refresh',
  'log-retention',
  'backup-auto',
  'ai-sampling-retention',
  'trust-proxy',
];

function stopTask(ctx: TaskContext, name: string): void {
  ctx.stopped.add(name);
  clearTimer(ctx, name);
}

function trackTimer(ctx: TaskContext, name: string, timer: NodeJS.Timeout): void {
  if (ctx.stopped.has(name)) {
    clearInterval(timer);
    clearTimeout(timer);
    return;
  }
  setTimer(ctx, name, timer);
}

function stopAllTasks(ctx: TaskContext): void {
  for (const name of STOP_KEYS) stopTask(ctx, name);
  for (const key of [...ctx.timers.keys()]) clearTimer(ctx, key);
  if (!ctx.abort.signal.aborted) ctx.abort.abort();
}

function createTaskContext({
  db,
  services,
  env = process.env,
  monitorProbeDeps = null,
  clock = Date.now,
}: CreateTasksOptions): TaskContext {
  const abort = new AbortController();
  const ctx: TaskContext = {
    db,
    services,
    env,
    monitorProbeDeps,
    clock: typeof clock === 'function' ? clock : Date.now,
    dispatch: createDispatchSeam(services?.notificationDelivery),
    log: moduleLogger(LOG),
    timers: new Map(),
    stopped: new Set(),
    abort,
    signal: abort.signal,
    pending: new Set(),
    trackPromise: (promise) => trackTask(ctx, promise),
  };
  return ctx;
}

export function createBackgroundTasks(options: CreateTasksOptions) {
  const ctx = createTaskContext(options);
  return {
    startResourceSync: () => startResourceSync(ctx),
    stopResourceSync: () => stopTask(ctx, 'resource-sync'),
    startVersionRetention: () => startVersionRetention(ctx),
    stopVersionRetention: () => stopTask(ctx, 'version-retention'),
    startAggregateVersionRetention: () => startAggregateVersionRetention(ctx),
    stopAggregateVersionRetention: () => stopTask(ctx, 'aggregate-version-retention'),
    startSubscriptionChecks: () => startSubscriptionChecks(ctx),
    stopSubscriptionChecks: () => stopTask(ctx, 'subscription-checks'),
    startBookSourceChecks: () => startBookSourceChecks(ctx),
    stopBookSourceChecks: () => stopTask(ctx, 'book-source-checks'),
    startTvboxChecks: () => startTvboxChecks(ctx),
    stopTvboxChecks: () => stopTask(ctx, 'tvbox-checks'),
    startHostRetention: () => startHostRetention(ctx),
    stopHostRetention: () => stopTask(ctx, 'host-retention'),
    startHostAlerts: () => startHostAlertScheduler(ctx),
    stopHostAlerts: () => stopTask(ctx, 'host-alerts'),
    startMonitorScheduler: () => startMonitorSchedulerImpl(ctx),
    stopMonitorScheduler: () => stopTask(ctx, 'monitor-scheduler'),
    startMonitorRetention: () => startMonitorRetention(ctx),
    stopMonitorRetention: () => stopTask(ctx, 'monitor-retention'),
    startCertNotices: () => startCertNoticeScheduler(ctx),
    stopCertNotices: () => stopTask(ctx, 'cert-notices'),
    startMcpBackgroundRefresh: () => startMcpBackgroundRefresh(ctx),
    stopMcpBackgroundRefresh: () => stopTask(ctx, 'mcp-patrol'),
    startAggregateExpirySweeper: () => startAggregateExpirySweeper(ctx),
    stopAggregateExpirySweeper: () => stopTask(ctx, 'aggregate-expiry'),
    readHolidayRemoteConfig: () => readHolidayRemoteConfig(ctx),
    startHolidayRefreshScheduler: () => startHolidayRefreshScheduler(ctx),
    stopHolidayRefreshScheduler: () => stopTask(ctx, 'holiday-refresh'),
    startLogRetention: () => startLogRetention(ctx),
    stopLogRetention: () => stopTask(ctx, 'log-retention'),
    startBackupAuto: () => startBackupAuto(ctx),
    stopBackupAuto: () => stopTask(ctx, 'backup-auto'),
    startAiSamplingRetention: () => startAiSamplingRetention(ctx),
    stopAiSamplingRetention: () => stopTask(ctx, 'ai-sampling-retention'),
    trackTimer: (name: string, timer: NodeJS.Timeout) => trackTimer(ctx, name, timer),
    stopAll: () => stopAllTasks(ctx),
    drain: (options?: { budgetMs?: number } | number) => drainTasks(ctx, options),
  };
}

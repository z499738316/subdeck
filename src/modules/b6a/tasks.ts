/*
 * B6a 后台任务接线（3.0 注入版）：后台任务统一注册于此（含订阅定期对账）。
 * 只使用 3.0 db/services；不 import 旧 db/旧任务模块（R1）。
 * 定时器 unref；stop 幂等；异常只记录非敏感日志，不影响进程。
 */
import { moduleLogger, errText } from '../../infra/logger.js';
import { classifySyncFailure as syncFailInfo } from '../b3b/resources/sync-reason.js';
import type { WorkbenchRetentionCounts } from '../ai-workbench/runtime/retention-rows.js';
import { stopAiTriggerSchedulerTask, triggerSchedulerTasksOf } from './tasks-trigger-scheduler.js';
import { clearTriggerBeat } from '../ai-workbench/triggers/event-publisher.js';
import { stopAllTasks, stopTask, trackTimer } from './tasks-runtime.js';
import {
  startAiSamplingRetention,
  startAiWorkbenchRetention,
} from './tasks-ai-workbench-retention.js';
import {
  buildSourceSyncFailurePayload,
  clearSourceSyncEventState,
  createDispatchSeam,
} from './monitor-notify.js';
import { maybeNotifyResourceChanged } from './resource-changed.js';
import { runMcpPatrolCycle } from './mcp-patrol.js';
import { startHostAlertScheduler } from './host-alerts.js';
import { startCertNoticeScheduler } from './cert-notices.js';
import {
  expireAggregateRows,
  runAggregateExpiredNotices,
  runAggregateExpiringNotices,
} from './expiry-notices.js';
import { startMonitorScheduler as startMonitorSchedulerImpl } from './tasks-monitor.js';
import { startStatusEventRetention as startStatusEventRetentionImpl } from './tasks-status-events.js';
import {
  HOUR,
  MINUTE,
  drainTasks,
  guarded,
  markInterrupted,
  runHostRetentionCycle,
  runLogRetention,
  runMonitorRetentionCycle,
  resourceSyncDueRows,
  scheduleInitial,
  setTimer,
  startAggregateVersionRetention as startAggregateVersionRetentionImpl,
  startChecks,
  startVersionRetention as startVersionRetentionImpl,
  taskStopped,
  trackTask,
} from './tasks-support.js';
import type { DispatchFn } from './host-alert-dispatch.js';
import type { DispatchSeam } from './monitor-notify.js';
import type { ProbeDeps } from './tasks-monitor.js';
import type { ChangeSummary } from './resource-changed.js';
import type { PlatformDatabase } from '../../types/db.js';

export {
  RETENTION_BATCH_SIZE,
  RETENTION_MAX_BATCHES_PER_TABLE,
  VERSION_RETENTION_BATCH_SIZE,
  VERSION_RETENTION_MAX_BATCHES,
} from './tasks-support.js';
export { runLogRetention, runHostRetentionCycle, runMonitorRetentionCycle };
export { runMcpPatrolCycle };
export { resourceSyncDueRows } from './tasks-support.js';
export { runAiWorkbenchRetentionCycle } from './tasks-ai-workbench-retention.js';

const LOG = 'b6a-tasks';
export const BACKGROUND_TASK_NAMES = Object.freeze([
  'startResourceSync',
  'startVersionRetention',
  'startAggregateVersionRetention',
  'startSubscriptionChecks',
  'startSubscriptionReconcile',
  'startBookSourceChecks',
  'startTvboxChecks',
  'startHostRetention',
  'startHostAlerts',
  'startMonitorScheduler',
  'startMonitorRetention',
  'startStatusEventRetention',
  'startCertNotices',
  'startMcpBackgroundRefresh',
  'startAggregateExpirySweeper',
  'readHolidayRemoteConfig',
  'startHolidayRefreshScheduler',
  'startLogRetention',
  'startBackupAuto',
  'startAiSamplingRetention',
  'startAiWorkbenchRetention',
  'startAiTriggerScheduler',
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
/** 后台任务可注入的服务面（tasks-ai-workbench-retention.ts 等子模块经 import type 复用）。 */
export interface BackgroundServices {
  b3b: {
    resources: {
      sync: (
        id: unknown,
        revision: unknown,
        options?: { signal?: AbortSignal },
      ) => Promise<SyncResult>;
    };
    subscriptions?: {
      reconcileAll?: () => Promise<{ reachable?: unknown; removed?: unknown; pending?: unknown }>;
    };
  };
  b3c?: { subscription?: CheckService; bookSource?: CheckService };
  b5b?: {
    admin?: { checks?: McpChecks };
    gateway?: {
      broadcastToolsChanged?: (endpointType: string, endpointId: number) => unknown;
      state?: {
        closeAll?: (reason: string) => unknown;
        closeForEndpoint?: (endpointType: string, endpointId: number, reason: string) => unknown;
      };
    };
  };
  b4?: { monitors?: { store?: { decryptMonitorTarget?: (row: unknown) => unknown } } };
  auditWriter?: { write?: (entry: Record<string, unknown>) => unknown };
  settingsService?: {
    readAggregateExpiryReminderDays?: () => unknown;
    readAiWorkbenchRetentionDays?: () => unknown;
  };
  holidayFetch?: {
    readHolidayRemoteConfig?: () => unknown;
    autoRefreshTick?: (now?: number, logger?: unknown, signal?: AbortSignal) => unknown;
  };
  holidaysService?: {
    readHolidayRemoteConfig?: () => unknown;
    autoRefreshTick?: (now?: number, logger?: unknown, signal?: AbortSignal) => unknown;
  };
  b5a?: { pruneAiUsageCounters?: () => unknown; sampling?: { runRetention: () => unknown } };
  aiWorkbench?: {
    /** 保留清理统一入口（批次 4 T21-04；实现在 ai-workbench 服务端口）。 */
    cleanRetention?: (input: {
      retentionDays: number;
      batchLimit: number;
    }) => WorkbenchRetentionCounts;
    /** m2 终审返工：启动收敛状态（触发器发起失败关闭闸门读取）。 */
    isConvergenceDirty?: () => boolean;
    /** 触发器多轮执行缝（返工四-1 / B-1）：服务端口 runTriggerDiagnostic。 */
    runTriggerDiagnostic?: (input: {
      runId: number;
      agentId: number;
      model: string;
      renderedPrompt: string;
      release: () => void;
    }) => Promise<{
      status: 'completed' | 'failed' | 'budget_exceeded' | 'aborted';
      summary: string;
      rounds: number;
      toolCalls: number;
    }>;
  };
  backupAuto?: { recover: () => unknown; tick: (clock: unknown) => unknown };
  notificationDelivery?: DispatchSeam | null;
}
/** 任务运行上下文（子模块经 import type 复用；运行时依赖只经 tasks-support 缝隙）。 */
export interface TaskContext {
  db: PlatformDatabase;
  services: BackgroundServices;
  env: {
    SUB_DECK_MCP_SCHEDULER?: string;
    SUB_DECK_HOLIDAY_SCHEDULER?: string;
    SUB_DECK_TRIGGER_SCHEDULER?: string;
  };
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
  const info = syncFailInfo(err);
  ctx.log.warn('资源自动同步失败', { id: Number(row.id), ...info, error: errText(err as Err) });
  try {
    if (typeof ctx.dispatch !== 'function') return;
    ctx.dispatch(buildSourceSyncFailurePayload(row, err));
  } catch (notifyErr) {
    ctx.log.warn('失败通知派发异常', { id: Number(row.id), error: errText(notifyErr as Err) });
  }
}
export function clearSourceSyncFailureState(ctx: TaskContext, id: unknown): void {
  clearSourceSyncEventState(ctx.services?.notificationDelivery, id);
  // AC-09-1（批次 3）：同步成功路径清除 source_sync_failed 窗口节拍——恢复后短期内
  // 再次失败不被 24h 窗口吞掉（漏报防护；失败发布不在此分支）。
  clearTriggerBeat('source_sync_failed', `resource:${Number(id)}`);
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

/** 订阅/待清理/幽灵对账固定周期（≤15 分钟，见 03-dev.md）。 */
export const SUBSCRIPTION_RECONCILE_INTERVAL_MS = 10 * 60 * 1000;

function startSubscriptionReconcile(ctx: TaskContext): void {
  if (ctx.stopped.has('subscription-reconcile')) return;
  let running = false;
  let failures = 0;
  const run = async () => {
    if (running || taskStopped(ctx, 'subscription-reconcile')) return;
    const service = ctx.services?.b3b?.subscriptions;
    if (!service || typeof service.reconcileAll !== 'function') return;
    running = true;
    try {
      const result = await service.reconcileAll();
      if (result && result.reachable === false) {
        failures += 1;
        // 引擎不可达退避：只记录首条与每 6 轮一次，不刷错误日志。
        if (failures === 1 || failures % 6 === 0) {
          ctx.log.warn('订阅定期对账跳过：引擎不可达', { rounds: failures });
        }
      } else {
        failures = 0;
      }
    } catch (err) {
      failures += 1;
      if (failures === 1 || failures % 6 === 0) {
        ctx.log.warn('订阅定期对账失败', { error: errText(err as Err), rounds: failures });
      }
    } finally {
      running = false;
    }
  };
  scheduleInitial(
    ctx,
    'subscription-reconcile',
    () => void guarded(ctx, '订阅定期对账', run),
    5_000,
  );
  setTimer(
    ctx,
    'subscription-reconcile',
    setInterval(() => void guarded(ctx, '订阅定期对账', run), SUBSCRIPTION_RECONCILE_INTERVAL_MS),
  );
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
      await runMcpPatrolCycle(ctx);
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

/** 订阅 / 资源 / 书源 / 主机 / 监控 / 证书 / MCP 任务段装配（守 tasks.ts 600 行上限）。 */
function subscriptionAndHostPort(ctx: TaskContext) {
  return {
    startResourceSync: () => startResourceSync(ctx),
    stopResourceSync: () => stopTask(ctx, 'resource-sync'),
    startVersionRetention: () => startVersionRetentionImpl(ctx),
    stopVersionRetention: () => stopTask(ctx, 'version-retention'),
    startAggregateVersionRetention: () => startAggregateVersionRetentionImpl(ctx),
    stopAggregateVersionRetention: () => stopTask(ctx, 'aggregate-version-retention'),
    startSubscriptionChecks: () => startSubscriptionChecks(ctx),
    stopSubscriptionChecks: () => stopTask(ctx, 'subscription-checks'),
    startSubscriptionReconcile: () => startSubscriptionReconcile(ctx),
    stopSubscriptionReconcile: () => stopTask(ctx, 'subscription-reconcile'),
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
    startStatusEventRetention: () => startStatusEventRetentionImpl(ctx),
    stopStatusEventRetention: () => stopTask(ctx, 'status-event-retention'),
    startCertNotices: () => startCertNoticeScheduler(ctx),
    stopCertNotices: () => stopTask(ctx, 'cert-notices'),
    startMcpBackgroundRefresh: () => startMcpBackgroundRefresh(ctx),
    stopMcpBackgroundRefresh: () => stopTask(ctx, 'mcp-patrol'),
  };
}

/** 聚合过期 / 假期 / 日志 / 备份 / AI 保留 / 触发器调度任务段装配（守 tasks.ts 600 行上限）。 */
function aiAndOpsPort(ctx: TaskContext) {
  return {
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
    startAiWorkbenchRetention: () => startAiWorkbenchRetention(ctx),
    stopAiWorkbenchRetention: () => stopTask(ctx, 'ai-workbench-retention'),
    // B-1 终审返工：装配工厂 triggerSchedulerTasksOf（审计写入器必注）。
    ...triggerSchedulerTasksOf({
      ...ctx,
      trackTimer: (name, timer) => trackTimer(ctx, name, timer),
    }),
    stopAiTriggerScheduler: () => stopAiTriggerSchedulerTask(),
  };
}

export function createBackgroundTasks(options: CreateTasksOptions) {
  const ctx = createTaskContext(options);
  return {
    ...subscriptionAndHostPort(ctx),
    ...aiAndOpsPort(ctx),
    trackTimer: (name: string, timer: NodeJS.Timeout) => trackTimer(ctx, name, timer),
    stopAll: () => stopAllTasks(ctx),
    drain: (options?: { budgetMs?: number } | number) => drainTasks(ctx, options),
  };
}

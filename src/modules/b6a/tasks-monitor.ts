/*
 * B6a 服务监控调度与探测（3.0 注入版）。
 *
 * 复用旧 monitor-services 的纯探测链（probe-http/probe-tcp/probe-ping/validation/
 * target-guard），不 import 旧 store/notify/scheduler/旧 db。
 * - 到期：enabled=1；status='unsupported' 按 CAPABILITY_TTL_MS 退避复检；
 *   按 last_checked_at + interval_seconds；每轮最多 10 行，按 last_checked_at 轮转，
 *   避免 id 较小的 unsupported/慢探测永久占用槽位。
 * - HTTP 尊重 method/expected_status/timeout_seconds/retries；TCP/Ping 用超时/重试。
 * - 一个周期 = 1 次初始 + retries 次立即重试，成功即停，只写一条心跳。
 * - 落库事务内复核 monitor 仍存在/启用且 target_version 未变；暂停/删除/改目标后丢弃。
 * - 心跳应用后异步入队 VM 指标并按状态变化走注入通知 seam。
 */
import { errText } from '../../infra/logger.js';
import {
  ensurePingCapability,
  getPingCapability,
  probePing,
} from '../monitor-services/probe-ping.js';
import { parseAssertionsJson } from '../monitor-services/assertions.js';
import { activeWindowFor } from '../monitor-services/maintenance.js';
import { probeHttp } from '../monitor-services/probe-http.js';
import { probeTcp } from '../monitor-services/probe-tcp.js';
import { enqueueServiceProbeMetrics } from '../vm-metrics/service.js';
import { createDispatchSeam, processStatusChange } from './monitor-notify.js';
import {
  hasPendingDown,
  loadActiveMaintenanceWindows,
  processMaintenanceChange,
  processMaintenanceEnding,
  reconcileMaintenanceEndings,
} from './maintenance-notify.js';
import { iso, setTimer } from './tasks-support.js';
import type { DispatchSeam, DispatchSeamInput, LogSink } from './monitor-notify.js';
import type { PlatformDatabase, SqlRow, SqlValue } from '../../types/db.js';

const MAX_ROWS_PER_CYCLE = 10;
const MAX_UNSUPPORTED_PER_CYCLE = 2;
const MAX_IN_FLIGHT_CYCLES = 10;
const CAPABILITY_TTL_MS = 60_000;
const TICK_MS = 5000;

/** catch 变量（unknown）的异常对象边界视图：只读取既有 message。 */
function errLike(err: unknown) {
  return err as { message?: unknown } | null | undefined;
}

const ROW_COLUMNS = `id, name, group_name, type, target_cipher, method, expected_status,
  interval_seconds, timeout_seconds, retries, notify_enabled, enabled, status,
  last_checked_at, target_version, assertions_json`;

interface PingCapability {
  checked?: unknown;
  checkedAt?: number | null;
  supported?: unknown;
}

export interface ProbeDeps {
  [key: string]: unknown;
  now?: () => unknown;
  capability?: unknown;
  getPingCapability?: () => unknown;
  ensurePingCapability?: (deps: ProbeDeps) => unknown;
}

/** service_monitors 调度行（SELECT 列见 ROW_COLUMNS / SELECT *；NOT NULL 列按 schema 收紧）。 */
interface MonitorRow extends SqlRow {
  id: number;
  name: string;
  group_name: string;
  type: string;
  target_cipher: string;
  method: string;
  expected_status: number;
  interval_seconds: number;
  timeout_seconds: number;
  retries: number;
  notify_enabled: number;
  enabled: number;
  status: string;
  last_checked_at: string | null;
  target_version: SqlValue;
  assertions_json: string | null;
  cert_expires_at: string | null;
}

interface ProbeResult {
  ok?: boolean;
  unsupported?: boolean;
  errorType?: string;
  responseMs?: number | null;
  attempts?: number;
  httpStatus?: number;
  certExpiresAt?: string | null;
  redirects?: number;
  failureReason?: string;
}

interface ProbeSpec {
  probe: (target: unknown, options: Record<string, unknown>) => Promise<ProbeResult>;
  target: unknown;
  options: Record<string, unknown>;
}

interface ProbeInput {
  monitorId?: unknown;
  targetVersion?: unknown;
  status: string;
  checkedAt: string;
  responseMs?: unknown;
  attempts?: unknown;
  errorType?: unknown;
  httpStatus?: unknown;
  certExpiresAt?: SqlValue;
  redirects?: unknown;
  failureReason?: unknown;
}

interface MonitorServicesSeam {
  b4?: {
    monitors?: {
      store?: { decryptMonitorTarget?: (row: MonitorRow) => unknown };
    };
  };
  notificationDelivery?: DispatchSeamInput;
}

interface MonitorCycleContext {
  db: PlatformDatabase;
  log?: LogSink | null;
  dispatch?: DispatchSeam | null;
  clock?: () => unknown;
  monitorProbeDeps?: ProbeDeps | null;
  stopped: Set<string>;
  timers: Map<string, NodeJS.Timeout>;
  services?: MonitorServicesSeam;
  signal?: AbortSignal;
  trackPromise?: (promise: Promise<unknown>) => void;
  inFlight?: Map<number, Promise<void>>;
}

interface MonitorCycle {
  ctx: MonitorCycleContext;
  db: PlatformDatabase;
  deps: ProbeDeps;
  capability: PingCapability | null;
  nowMs: number;
  dispatch: DispatchSeam | null;
}

function nowOf(ctx: { clock?: () => unknown }): number {
  try {
    const value = typeof ctx.clock === 'function' ? Number(ctx.clock()) : Date.now();
    return Number.isFinite(value) ? value : Date.now();
  } catch {
    return Date.now();
  }
}

function probeDepsOf(ctx: MonitorCycleContext): ProbeDeps {
  const deps = { ...(ctx.monitorProbeDeps || {}) };
  if (typeof deps.now !== 'function') deps.now = () => nowOf(ctx);
  return deps;
}

function dueRows(ctx: { db: PlatformDatabase }): MonitorRow[] {
  return ctx.db
    .prepare(
      `SELECT ${ROW_COLUMNS} FROM service_monitors WHERE enabled = 1
        ORDER BY CASE WHEN last_checked_at IS NULL OR last_checked_at = '' THEN 0 ELSE 1 END,
                 last_checked_at ASC, id ASC`,
    )
    .all() as MonitorRow[];
}

/** 到期判定沿用旧语义：unsupported 按能力复检退避；无 last_checked_at 视为到期。 */
function isDueBySchedule(row: MonitorRow, nowMs: number): boolean {
  const last = Date.parse(String(row.last_checked_at || ''));
  if (!Number.isFinite(last)) return true;
  if (String(row.status) === 'unsupported') return last + CAPABILITY_TTL_MS <= nowMs;
  return last + (Number(row.interval_seconds) || 60) * 1000 <= nowMs;
}

function capabilityOf(capability: unknown): PingCapability | null {
  return capability && typeof capability === 'object' ? (capability as PingCapability) : null;
}

/** Ping 能力未检测时先检测一次；超过 60 秒复检，恢复后 unsupported 行自然重试。 */
async function resolveCapability(deps: ProbeDeps): Promise<PingCapability | null> {
  // 显式 capability 注入优先（测试/自定义调度）；否则走 get/ensure 默认实现。
  const injected = capabilityOf(deps.capability);
  if (injected) return injected;
  const get =
    typeof deps.getPingCapability === 'function' ? deps.getPingCapability : getPingCapability;
  const ensure =
    typeof deps.ensurePingCapability === 'function'
      ? deps.ensurePingCapability
      : ensurePingCapability;
  let capability = capabilityOf(safeGet(get));
  const checkedAt = Number(capability?.checkedAt) || 0;
  if (!capability?.checked || Date.now() - checkedAt > CAPABILITY_TTL_MS) {
    try {
      await ensure(deps);
    } catch {
      /* 能力检测失败按未检测/不可用处理，不影响 HTTP/TCP */
    }
    capability = capabilityOf(safeGet(get)) || capability;
  }
  return capability;
}

function safeGet(get: () => unknown): unknown {
  try {
    return get();
  } catch {
    return null;
  }
}

function probeSpec(
  row: MonitorRow,
  target: unknown,
  deps: ProbeDeps,
  capability: PingCapability | null,
  signal: AbortSignal | null,
): ProbeSpec | null {
  const timeoutMs = Math.max(1, Number(row.timeout_seconds) || 10) * 1000;
  if (row.type === 'http') {
    return {
      probe: probeHttp,
      target,
      options: {
        method: String(row.method || 'GET').toUpperCase(),
        expectedStatus: Number(row.expected_status) || 200,
        timeoutMs,
        deps,
        assertions: parseAssertionsJson(row.assertions_json),
        signal,
      },
    };
  }
  if (row.type === 'tcp') {
    return { probe: probeTcp, target, options: { timeoutMs, deps, signal } };
  }
  if (row.type === 'ping') {
    return {
      probe: probePing,
      target,
      options: {
        timeoutMs,
        deps: { ...deps, capability: capability || undefined },
        signal,
      },
    };
  }
  return null;
}

/** 一个周期内 1 次初始 + retries 次立即重试；成功/unsupported 即停。 */
async function runWithRetries(
  probe: (target: unknown, options: Record<string, unknown>) => Promise<ProbeResult>,
  target: unknown,
  options: Record<string, unknown>,
  retries: unknown,
  signal: AbortSignal | null = null,
): Promise<ProbeResult> {
  const attemptsLimit = 1 + Math.max(0, Number(retries) || 0);
  let last: ProbeResult = { ok: false, errorType: 'unknown', responseMs: null };
  for (let attempt = 0; attempt < attemptsLimit; attempt += 1) {
    if (signal?.aborted) return { ...last, errorType: 'aborted', attempts: attempt };
    try {
      last = await probe(target, options);
    } catch {
      last = { ok: false, errorType: 'unknown', responseMs: null };
    }
    if (signal?.aborted) return { ...last, errorType: 'aborted', attempts: attempt + 1 };
    if (last?.unsupported || last?.ok) return { ...last, attempts: attempt + 1 };
  }
  return { ...last, attempts: attemptsLimit };
}

function inTransaction<T>(db: PlatformDatabase, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw err;
  }
}

function heartbeatInput(input: ProbeInput): SqlValue[] {
  return [
    Number(input.monitorId),
    input.status,
    input.checkedAt,
    input.responseMs === null || input.responseMs === undefined ? null : Number(input.responseMs),
    Number(input.attempts) || 1,
    String(input.errorType || ''),
    Number(input.httpStatus) || 0,
    input.certExpiresAt || null,
    Number(input.redirects) || 0,
  ];
}

type ApplyResult = { applied: false } | { applied: true; prevStatus: string; monitor: MonitorRow };

/**
 * 探测结果落库（纯函数式事务入口，供调度与测试直接调用）。
 * 返回 { applied:false } 或 { applied:true, prevStatus, monitor }。
 */
export function applyProbeResultTx(db: PlatformDatabase, input: ProbeInput): ApplyResult {
  return inTransaction(db, () => {
    const row = db
      .prepare('SELECT * FROM service_monitors WHERE id = ?')
      .get(Number(input.monitorId)) as MonitorRow | undefined;
    if (!row || !row.enabled || Number(row.target_version) !== Number(input.targetVersion)) {
      return { applied: false };
    }
    const prevStatus = String(row.status);
    db.prepare(
      `INSERT INTO service_heartbeats
        (monitor_id, status, checked_at, response_ms, attempts, error_type,
         http_status, cert_expires_at, redirects)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(...heartbeatInput({ ...input, monitorId: row.id }));
    db.prepare(
      `UPDATE service_monitors SET
         status = ?, last_checked_at = ?, last_response_ms = ?, last_error_type = ?,
         last_http_status = ?, cert_expires_at = COALESCE(?, cert_expires_at),
         last_failure_reason = ?,
         last_up_at = CASE WHEN ? = 'up' THEN ? ELSE last_up_at END,
         last_down_at = CASE WHEN ? = 'down' THEN ? ELSE last_down_at END,
         updated_at = ?
       WHERE id = ?`,
    ).run(
      input.status,
      input.checkedAt,
      input.responseMs === null || input.responseMs === undefined ? null : Number(input.responseMs),
      String(input.errorType || ''),
      Number(input.httpStatus) || 0,
      input.certExpiresAt || null,
      String(input.failureReason || ''),
      input.status,
      input.checkedAt,
      input.status,
      input.checkedAt,
      input.checkedAt,
      Number(row.id),
    );
    const monitor = db
      .prepare('SELECT * FROM service_monitors WHERE id = ?')
      .get(Number(row.id)) as MonitorRow;
    return {
      applied: true,
      prevStatus,
      monitor,
    };
  });
}

/** Ping 能力不可用：标记 unsupported，不写心跳、不通知；已是 unsupported 时跳过。 */
function markMonitorUnsupported(db: PlatformDatabase, row: MonitorRow, nowIso: string): boolean {
  try {
    const current = db
      .prepare('SELECT enabled, status FROM service_monitors WHERE id = ?')
      .get(Number(row.id));
    if (!current || !current.enabled) return false;
    // 即使已是 unsupported 也推进 last_checked_at：能力复检按 CAPABILITY_TTL_MS 退避，
    // 且让调度按 last_checked_at 轮转，而不是 id 小的行永久占槽。
    db.prepare(
      'UPDATE service_monitors SET status = ?, last_checked_at = ?, updated_at = ? WHERE id = ?',
    ).run('unsupported', nowIso, nowIso, Number(row.id));
    return true;
  } catch {
    return false;
  }
}

function logRowError(ctx: MonitorCycleContext, row: MonitorRow, err: unknown): void {
  try {
    ctx.log?.warn?.('服务探测失败', { id: Number(row.id), error: errText(errLike(err)) });
  } catch {
    /* 日志失败不影响调度 */
  }
}

async function notifyAfterProbe(
  cycle: MonitorCycle,
  applied: { monitor: MonitorRow; prevStatus: string },
  status: string,
  result: ProbeResult,
  nowMs: number,
) {
  const windows = loadActiveMaintenanceWindows(cycle.db, nowMs);
  const window = activeWindowFor(applied.monitor, windows, nowMs);
  if (window) {
    return processMaintenanceChange({
      db: cycle.db,
      monitor: applied.monitor,
      nextStatus: status,
      nowMs,
    });
  }
  // 维护结束（自然到期/提前结束/删除）且仍有待补发：只走维护结束分支（互斥），
  // 避免同一探测再走常规状态变化导致重复离线/误发恢复。
  if (hasPendingDown(cycle.db, applied.monitor.id)) {
    return processMaintenanceEnding({
      db: cycle.db,
      notify: cycle.dispatch,
      monitor: applied.monitor,
      nowMs,
    });
  }
  return processStatusChange({
    db: cycle.db,
    notify: cycle.dispatch,
    monitor: applied.monitor,
    prevStatus: applied.prevStatus,
    nextStatus: status,
    result,
    nowMs,
    log: cycle.ctx.log,
  });
}

function monitorStopped(ctx: MonitorCycleContext): boolean {
  return Boolean(ctx.signal?.aborted || ctx.stopped?.has?.('monitor-scheduler'));
}

async function runOne(cycle: MonitorCycle, row: MonitorRow): Promise<number> {
  if (monitorStopped(cycle.ctx)) return 0;
  const target = cycle.ctx.services?.b4?.monitors?.store?.decryptMonitorTarget?.(row);
  if (!target) return 0;
  const signal = cycle.ctx.signal || null;
  const spec = probeSpec(row, target, cycle.deps, cycle.capability, signal);
  if (!spec) return 0;
  const result = await runWithRetries(spec.probe, spec.target, spec.options, row.retries, signal);
  if (monitorStopped(cycle.ctx) || result.errorType === 'aborted') return 0;
  // 用探测完成时间，而不是轮次起点：慢探测/重试不会把心跳记到过去。
  const finishedMs = nowOf(cycle.ctx);
  const checkedAt = iso(finishedMs);
  if (result.unsupported) return markMonitorUnsupported(cycle.db, row, checkedAt) ? 1 : 0;
  const status = result.ok ? 'up' : 'down';
  const applied = applyProbeResultTx(cycle.db, {
    monitorId: row.id,
    targetVersion: row.target_version,
    status,
    checkedAt,
    responseMs: result.responseMs,
    attempts: result.attempts,
    errorType: result.errorType,
    httpStatus: result.httpStatus,
    certExpiresAt: result.certExpiresAt,
    redirects: result.redirects,
    failureReason: result.failureReason,
  });
  if (!applied.applied) return 0;
  enqueueServiceProbeMetrics(
    {
      id: applied.monitor.id,
      name: applied.monitor.name,
      group_name: applied.monitor.group_name,
      type: applied.monitor.type,
    },
    result,
    checkedAt,
  );
  notifyAfterProbe(cycle, applied, status, result, finishedMs);
  return 1;
}

function pingSkipped(row: MonitorRow, capability: PingCapability | null): boolean {
  return String(row.type) === 'ping' && !capability?.checked;
}

function pingUnsupported(row: MonitorRow, capability: PingCapability | null): boolean {
  return (
    String(row.type) === 'ping' && Boolean(capability?.checked) && capability?.supported !== true
  );
}

function dueRowsForCycle(
  ctx: MonitorCycleContext,
  capability: PingCapability | null,
  nowMs: number,
  inFlight: Map<number, Promise<void>>,
): { normal: MonitorRow[]; unsupported: MonitorRow[] } {
  const due = dueRows(ctx).filter(
    (row) => isDueBySchedule(row, nowMs) && !inFlight.has(Number(row.id)),
  );
  // 能力未检测的 Ping 行与 unsupported 行单独限流：前者本轮无法处理、后者只是
  // 能力复检，都不应挤占普通探测槽位；全局在途上限 10，超限项顺延后续 tick。
  const normal: MonitorRow[] = [];
  const unsupported: MonitorRow[] = [];
  for (const row of due) {
    if (pingSkipped(row, capability)) continue;
    if (pingUnsupported(row, capability)) unsupported.push(row);
    else normal.push(row);
  }
  const available = Math.max(0, MAX_IN_FLIGHT_CYCLES - inFlight.size);
  const limit = Math.min(MAX_ROWS_PER_CYCLE, available);
  return {
    normal: normal.slice(0, limit),
    unsupported: unsupported.slice(0, MAX_UNSUPPORTED_PER_CYCLE),
  };
}

function startRowJob(
  cycle: MonitorCycle,
  row: MonitorRow,
  inFlight: Map<number, Promise<void>>,
  onProcessed: (value: number) => void,
): Promise<void> {
  const key = Number(row.id);
  const tracked = runOne(cycle, row)
    .then((value) => {
      onProcessed(value);
    })
    .catch((err) => logRowError(cycle.ctx, row, err));
  inFlight.set(key, tracked);
  return tracked.finally(() => {
    if (inFlight.get(key) === tracked) inFlight.delete(key);
  });
}

const DEFAULT_IN_FLIGHT = new WeakMap<PlatformDatabase, Map<number, Promise<void>>>();

function inFlightOf(ctx: MonitorCycleContext): Map<number, Promise<void>> {
  if (ctx.inFlight instanceof Map) return ctx.inFlight;
  let map = DEFAULT_IN_FLIGHT.get(ctx.db);
  if (!map) {
    map = new Map<number, Promise<void>>();
    DEFAULT_IN_FLIGHT.set(ctx.db, map);
  }
  return map;
}

/** 执行一轮到期检查；返回本轮实际处理（写心跳或标记 unsupported）的行数。 */
export async function runMonitorCycle(ctx: MonitorCycleContext): Promise<number> {
  const nowMs = nowOf(ctx);
  const deps = probeDepsOf(ctx);
  const capability = await resolveCapability(deps);
  if (monitorStopped(ctx)) return 0;
  const inFlight = inFlightOf(ctx);
  const dispatch = createDispatchSeam(ctx.services?.notificationDelivery) || ctx.dispatch || null;
  const cycle: MonitorCycle = { ctx, db: ctx.db, deps, capability, nowMs, dispatch };
  // 维护窗口结束但监控未到期探测时，也能在本轮补发一次离线。
  try {
    reconcileMaintenanceEndings({ db: ctx.db, notify: dispatch, nowMs });
  } catch (err) {
    ctx.log?.warn?.('维护结束补发对账失败', { error: errText(errLike(err)) });
  }
  const { normal, unsupported } = dueRowsForCycle(ctx, capability, nowMs, inFlight);
  let processed = 0;
  for (const row of unsupported) {
    if (markMonitorUnsupported(ctx.db, row, iso(nowOf(ctx)))) processed += 1;
  }
  const jobs = normal.map((row) =>
    startRowJob(cycle, row, inFlight, (value) => {
      processed += value;
    }),
  );
  await Promise.all(jobs);
  return processed;
}

/** 启动约 5 秒 tick 的监控调度；每个 tick 独立推进，慢探测不阻塞其他监控（全局在途 ≤10）。 */
function startMonitorScheduler(ctx: MonitorCycleContext): void {
  if (ctx.stopped.has('monitor-scheduler')) return;
  const inFlight = new Map<number, Promise<void>>();
  const tick = async () => {
    if (monitorStopped(ctx)) return;
    try {
      await runMonitorCycle({ ...ctx, inFlight });
    } catch (err) {
      ctx.log?.warn?.('服务监控调度失败', { error: errText(errLike(err)) });
    }
  };
  const launch = () => {
    if (monitorStopped(ctx)) return;
    ctx.trackPromise?.(tick());
  };
  launch();
  setTimer(ctx, 'monitor-scheduler', setInterval(launch, TICK_MS));
}

export { startMonitorScheduler };

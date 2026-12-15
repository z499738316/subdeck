/*
 * B6a 主机告警闭环（4.5.0）：离线/恢复 + 资源阈值告警的统一判定入口。
 *
 * - 判定入口可直接传 nowMs / dispatch / state，定时器只做 30 秒包装；
 * - 离线/恢复状态机在 host-offline-alerts.js（持久化在 hosts 列）；
 * - 阈值：只在主机开启告警后统计（开启时刻之后的上报样本），CPU/内存/磁盘按
 *   使用率、负载按 1 分钟负载/CPU 核心数，连续满足配置时长（默认 5 分钟）才发；
 *   同一主机同一指标 60 分钟内最多一条；连续低于阈值即静默解除；缺 CPU 核心数
 *   跳过负载；主机离线后没有新鲜样本，自然不会基于旧样本告警；
 * - 冷却/投递尝试持久化在 host_alert_state，重启后冷却仍生效；连续计时在进程内，
 *   重启后重新开始（产品口径）；
 * - 全渠道失败按 30 分钟退避重试，不随 tick 重发；没有订阅渠道时不写尝试、
 *   不写失败记录；单 tick 派发数受上限约束；
 * - 正文只含名称、分组、指标、当前值、阈值、持续时间与本地时间。
 */
import { errText } from '../../infra/logger.js';
import { scheduleInitial, setTimer } from './tasks-support.js';
import { formatLocalTime } from './monitor-notify.js';
import { HOST_ALERT_MAX_DISPATCH_PER_TICK, dispatchWithCap } from './host-alert-dispatch.js';
import { alertGroupOf, alertNameOf } from './host-alert-format.js';
import { runOfflineTick } from './host-offline-alerts.js';
import type { DispatchFn } from './host-alert-dispatch.js';
import type { LogSink, NotifyPayload } from './monitor-notify.js';
import type { OfflineHostRow, OfflineTickContext } from './host-offline-alerts.js';
import type { PlatformDatabase, SqlRow } from '../../types/db.js';

export { HOST_OFFLINE_WINDOW_MS, HOST_OFFLINE_JITTER_MS } from './host-offline-alerts.js';

export const HOST_ALERT_RETRY_MS = 30 * 60 * 1000;
export const HOST_ALERT_COOLDOWN_MS = 60 * 60 * 1000;
export const HOST_ALERT_SAMPLE_WINDOW_MS = 5 * 60 * 1000;
// 相邻成功样本最大缺口：默认上报周期 60 秒的 1.5 倍；超过即视为不连续。
export const HOST_ALERT_MAX_SAMPLE_GAP_MS = 90 * 1000;
export const HOST_ALERT_MAX_HOSTS_PER_TICK = 20;

interface MetricDef {
  key: string;
  label: string;
  kind: string;
}

const METRICS: ReadonlyArray<MetricDef> = Object.freeze([
  { key: 'cpu', label: 'CPU 使用率', kind: 'pct' },
  { key: 'memory', label: '内存使用率', kind: 'pct' },
  { key: 'disk', label: '磁盘使用率', kind: 'pct' },
  { key: 'load', label: '每核负载（1 分钟）', kind: 'load' },
]);

/** catch 变量（unknown）的异常对象边界视图：只读取既有 name/message。 */
function errLike(err: unknown) {
  return err as { name?: unknown; message?: unknown } | null | undefined;
}

interface HostRow extends OfflineHostRow {
  alert_enabled: number;
  alert_enabled_at_ms: number;
  alert_duration_minutes: number;
  alert_cpu_pct: number;
  alert_memory_pct: number;
  alert_disk_pct: number;
  alert_load_per_core: number;
  last_sample_json: string;
}

interface SampleRow extends SqlRow {
  received_ms: number;
  cpu_pct: number | null;
  mem_total_bytes: number | null;
  mem_used_bytes: number | null;
  disk_total_bytes: number | null;
  disk_used_bytes: number | null;
  load1: number | null;
}

interface AlertStateRow extends SqlRow {
  last_attempt_at: string;
  last_alert_at: string;
}

interface RunState {
  sinceMs: number;
  lastAboveMs: number | null;
}

interface RunResult {
  above: boolean;
  startMs: number | null;
  lastMs: number | null;
  latestValue: number | null;
}

export interface HostAlertState {
  runs: Map<string, RunState>;
  cursor: number;
}

interface HostAlertContext extends OfflineTickContext {
  state: HostAlertState;
  coresOf: (host: HostRow) => number;
}

interface HostAlertSchedulerContext {
  db: PlatformDatabase;
  dispatch: DispatchFn | null;
  clock: () => unknown;
  log?: LogSink | null;
  stopped: Set<string>;
  timers: Map<string, NodeJS.Timeout>;
  signal?: AbortSignal;
}

function parseTime(value: unknown): number {
  const time = Date.parse(String(value || ''));
  return Number.isFinite(time) ? time : 0;
}

function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

function formatPct(value: number): string {
  return `${Math.round(value * 10) / 10}%`;
}

function formatLoad(value: number): string {
  return Number(value).toFixed(1);
}

function thresholdOf(host: HostRow, metricKey: string): number {
  return Number(
    metricKey === 'load'
      ? host.alert_load_per_core
      : metricKey === 'memory'
        ? host.alert_memory_pct
        : metricKey === 'disk'
          ? host.alert_disk_pct
          : host.alert_cpu_pct,
  );
}

/** 创建一份进程内连续计时状态；重启后重新开始（冷却在 DB）。 */
export function createHostAlertState(): HostAlertState {
  return { runs: new Map(), cursor: 0 };
}

function sampleValue(sample: SampleRow, metricKey: string, cores: number): number | null {
  if (metricKey === 'cpu') {
    return Number.isFinite(Number(sample.cpu_pct)) ? Number(sample.cpu_pct) : null;
  }
  if (metricKey === 'load') {
    const load = Number(sample.load1);
    return cores > 0 && Number.isFinite(load) ? load / cores : null;
  }
  const total = Number(metricKey === 'memory' ? sample.mem_total_bytes : sample.disk_total_bytes);
  const used = Number(metricKey === 'memory' ? sample.mem_used_bytes : sample.disk_used_bytes);
  if (!(total > 0) || !Number.isFinite(used)) return null;
  return (used / total) * 100;
}

/**
 * 从窗口样本推导当前连续超阈值区段：返回 { above, startMs, lastMs, latestValue }。
 * 低于阈值或样本缺口都会打断区段；样本值不可用（缺总量/核心数）同样打断。
 */
function computeRun(
  samples: SampleRow[],
  metricKey: string,
  cores: number,
  threshold: number,
): RunResult {
  let startMs = null;
  let above = false;
  let prevMs = null;
  let latestValue = null;
  for (const sample of samples) {
    const value = sampleValue(sample, metricKey, cores);
    if (value === null) {
      startMs = null;
      above = false;
      prevMs = null;
      continue;
    }
    latestValue = value;
    if (value < threshold) {
      startMs = null;
      above = false;
      prevMs = sample.received_ms;
      continue;
    }
    if (!above || prevMs === null || sample.received_ms - prevMs > HOST_ALERT_MAX_SAMPLE_GAP_MS) {
      startMs = sample.received_ms;
    }
    above = true;
    prevMs = sample.received_ms;
  }
  return { above, startMs, lastMs: prevMs, latestValue };
}

/** 结合跨 tick 状态求连续起点；缺口或重新超阈值后从新区段起算。 */
function mergeRun(previous: RunState | null | undefined, run: RunResult): RunState | null {
  if (!run.above || run.startMs === null) return null;
  if (
    previous &&
    Number.isFinite(previous.sinceMs) &&
    previous.lastAboveMs !== null &&
    run.startMs <= previous.lastAboveMs + HOST_ALERT_MAX_SAMPLE_GAP_MS
  ) {
    return { sinceMs: Math.min(previous.sinceMs, run.startMs), lastAboveMs: run.lastMs };
  }
  return { sinceMs: run.startMs, lastAboveMs: run.lastMs };
}

function readSamples(db: PlatformDatabase, hostId: unknown, sinceMs: number): SampleRow[] {
  return db
    .prepare(
      `SELECT received_ms, cpu_pct, mem_total_bytes, mem_used_bytes,
              disk_total_bytes, disk_used_bytes, load1
         FROM host_samples
        WHERE host_id = ? AND received_ms >= ?
        ORDER BY received_ms ASC, id ASC LIMIT 64`,
    )
    .all(Number(hostId), Math.floor(sinceMs)) as SampleRow[];
}

function readAlertState(
  db: PlatformDatabase,
  hostId: unknown,
  metric: unknown,
): AlertStateRow | null {
  try {
    return (
      (db
        .prepare('SELECT * FROM host_alert_state WHERE host_id = ? AND metric = ?')
        .get(Number(hostId), String(metric)) as AlertStateRow | undefined) || null
    );
  } catch {
    return null;
  }
}

function writeAlertState(
  db: PlatformDatabase,
  hostId: unknown,
  metric: unknown,
  fields: { attemptAt?: string; alertAt?: string },
): void {
  const current = readAlertState(db, hostId, metric);
  const attemptAt =
    fields.attemptAt === undefined ? current?.last_attempt_at || '' : fields.attemptAt;
  const alertAt = fields.alertAt === undefined ? current?.last_alert_at || '' : fields.alertAt;
  db.prepare(
    `INSERT INTO host_alert_state (host_id, metric, last_attempt_at, last_alert_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(host_id, metric) DO UPDATE SET
       last_attempt_at = excluded.last_attempt_at,
       last_alert_at = excluded.last_alert_at`,
  ).run(Number(hostId), String(metric), attemptAt, alertAt);
}

function payloadOf(
  host: HostRow,
  metric: MetricDef,
  value: number,
  nowMs: number,
  sinceMs: number,
): NotifyPayload {
  const name = alertNameOf(host.name, `主机 ${host.id}`);
  const threshold = thresholdOf(host, metric.key);
  const format = metric.kind === 'load' ? formatLoad : formatPct;
  const minutes = Math.max(1, Math.round((nowMs - sinceMs) / 60_000));
  return {
    eventType: 'host_threshold_alert',
    eventKey: `host:${Number(host.id)}:${metric.key}`,
    objectName: name,
    title: `主机资源告警：${name} · ${metric.label}`,
    message: [
      `主机：${name}`,
      `分组：${alertGroupOf(host.group_name)}`,
      `指标：${metric.label}`,
      `当前值：${format(value)}`,
      `阈值：${format(threshold)}`,
      `持续时间：${minutes} 分钟`,
      `时间：${formatLocalTime(nowMs)}`,
    ].join('\n'),
    minIntervalMinutes: 0,
  };
}

function maybeDispatchThreshold(
  ctx: HostAlertContext,
  host: HostRow,
  metric: MetricDef,
  value: number,
  nowMs: number,
  sinceMs: number,
): void {
  const state = readAlertState(ctx.db, host.id, metric.key);
  const lastAlert = parseTime(state?.last_alert_at);
  if (lastAlert && nowMs - lastAlert < HOST_ALERT_COOLDOWN_MS) return;
  const lastAttempt = parseTime(state?.last_attempt_at);
  if (lastAttempt && nowMs - lastAttempt < HOST_ALERT_RETRY_MS) return;
  const payload = payloadOf(host, metric, value, nowMs, sinceMs);
  payload.onSettled = (outcome) => {
    try {
      if (outcome?.delivered) {
        writeAlertState(ctx.db, host.id, metric.key, {
          attemptAt: isoOf(nowMs),
          alertAt: isoOf(nowMs),
        });
      }
    } catch (err) {
      ctx.log?.warn?.('主机阈值告警冷却写入失败', {
        id: Number(host.id),
        name: errLike(err)?.name,
      });
    }
  };
  if (!dispatchWithCap(ctx, payload)) return;
  try {
    writeAlertState(ctx.db, host.id, metric.key, { attemptAt: isoOf(nowMs) });
  } catch (err) {
    ctx.log?.warn?.('主机阈值告警状态写入失败', { id: Number(host.id), name: errLike(err)?.name });
  }
}

function thresholdTick(ctx: HostAlertContext, host: HostRow, nowMs: number): void {
  const cores = ctx.coresOf(host);
  const sinceMs = Math.max(
    nowMs - HOST_ALERT_SAMPLE_WINDOW_MS,
    Number(host.alert_enabled_at_ms) || 0,
  );
  const samples = readSamples(ctx.db, host.id, sinceMs);
  const durationMs = Math.max(1, Number(host.alert_duration_minutes) || 5) * 60_000;
  for (const metric of METRICS) {
    const key = `${Number(host.id)}:${metric.key}`;
    const threshold = thresholdOf(host, metric.key);
    if (!Number.isFinite(threshold)) {
      ctx.state.runs.delete(key);
      continue;
    }
    const run = computeRun(samples, metric.key, cores, threshold);
    const merged = mergeRun(ctx.state.runs.get(key), run);
    if (!merged) {
      ctx.state.runs.delete(key);
      continue;
    }
    ctx.state.runs.set(key, merged);
    if (nowMs - merged.sinceMs < durationMs) continue;
    // run.above（merged 非空的前提）必然至少有一个可用样本，latestValue 不会为 null。
    if (run.latestValue === null) continue;
    maybeDispatchThreshold(ctx, host, metric, run.latestValue, nowMs, merged.sinceMs);
  }
}

function coresOf(host: HostRow): number {
  try {
    const parsed = JSON.parse(String(host.last_sample_json || '{}'));
    const cores = Number(parsed?.cpuCores);
    return Number.isFinite(cores) && cores > 0 ? cores : 0;
  } catch {
    return 0;
  }
}

function pruneRunState(state: HostAlertState, keptIds: Set<number>): void {
  for (const key of state.runs.keys()) {
    const hostId = Number(String(key).split(':')[0]);
    if (!keptIds.has(hostId)) state.runs.delete(key);
  }
}

function rotatedHosts(hosts: HostRow[], state: HostAlertState): HostRow[] {
  if (hosts.length <= HOST_ALERT_MAX_HOSTS_PER_TICK) return hosts;
  const start = state.cursor % hosts.length;
  const slice = hosts.slice(start, start + HOST_ALERT_MAX_HOSTS_PER_TICK);
  const wrapped = hosts.slice(0, Math.max(0, HOST_ALERT_MAX_HOSTS_PER_TICK - slice.length));
  state.cursor = (start + HOST_ALERT_MAX_HOSTS_PER_TICK) % hosts.length;
  return [...slice, ...wrapped];
}

/**
 * 执行一轮主机告警判定；返回 { checked, dispatched }。可注入 nowMs/state/dispatch。
 */
export function runHostAlertCycle({
  db,
  dispatch,
  nowMs = Date.now(),
  state = createHostAlertState(),
  log = null,
}: {
  db?: PlatformDatabase;
  dispatch?: DispatchFn | null;
  nowMs?: number;
  state?: HostAlertState;
  log?: LogSink | null;
} = {}): { checked: number; dispatched: number } {
  if (!db || typeof dispatch !== 'function') return { checked: 0, dispatched: 0 };
  const hosts = db.prepare('SELECT * FROM hosts ORDER BY id ASC').all() as HostRow[];
  pruneRunState(state, new Set(hosts.map((row) => Number(row.id))));
  const ctx = { db, dispatch, state, log, dispatches: 0, coresOf };
  let checked = 0;
  for (const host of rotatedHosts(hosts, state)) {
    checked += 1;
    try {
      runOfflineTick(ctx, host, nowMs);
    } catch (err) {
      log?.warn?.('主机离线判定失败', { id: Number(host.id), error: errText(errLike(err)) });
    }
    if (Number(host.alert_enabled) !== 1) {
      for (const metric of METRICS) state.runs.delete(`${Number(host.id)}:${metric.key}`);
      continue;
    }
    try {
      thresholdTick(ctx, host, nowMs);
    } catch (err) {
      log?.warn?.('主机阈值判定失败', { id: Number(host.id), error: errText(errLike(err)) });
    }
  }
  return { checked, dispatched: ctx.dispatches };
}

/** 定时器包装：30 秒一轮，带 running 守卫；首次 20 秒后执行。 */
export function startHostAlertScheduler(ctx: HostAlertSchedulerContext): void {
  if (ctx.stopped.has('host-alerts')) return;
  const state = createHostAlertState();
  let running = false;
  const tick = () => {
    if (running || ctx.signal?.aborted || ctx.stopped.has('host-alerts')) return;
    running = true;
    try {
      runHostAlertCycle({
        db: ctx.db,
        dispatch: ctx.dispatch,
        nowMs: Number(ctx.clock()),
        state,
        log: ctx.log,
      });
    } catch (err) {
      ctx.log?.warn?.('主机告警判定失败', { error: errText(errLike(err)) });
    } finally {
      running = false;
    }
  };
  scheduleInitial(ctx, 'host-alerts', tick, 20_000);
  setTimer(ctx, 'host-alerts', setInterval(tick, 30_000));
}

// 供需要直接断言上限的调用方/测试使用。
export { HOST_ALERT_MAX_DISPATCH_PER_TICK };

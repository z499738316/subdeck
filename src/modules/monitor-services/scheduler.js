/*
 * 服务监控调度（R-04）：约 5 秒 tick，按 last_checked_at+interval 取到期监控；
 * 全局在途 ≤10、每项同一时刻最多 1 个周期；tick 不等待单个探测，异常全捕获；
 * 一个周期 = 1 次初始 + retries 次立即重试，只写一条心跳。
 * 落库前复核 monitor 仍存在/启用且 target_version 未变，暂停或删除后的在途结果丢弃。
 */
import { errText, moduleLogger } from '../../infra/logger.js';
import { enqueueServiceProbeMetrics } from '../vm-metrics/service.js';
import { processStatusNotification } from './notify.js';
import { probeHttp } from './probe-http.js';
import { getPingCapability, ensurePingCapability, probePing } from './probe-ping.js';
import { probeTcp } from './probe-tcp.js';
import * as store from './store.js';
import { HEARTBEAT_RETENTION_DAYS } from './store.js';

export const SCHEDULER_TICK_MS = 5000;
export const MAX_CONCURRENT_PROBES = 10;
const CAPABILITY_REFRESH_MS = 60_000;
const RETENTION_INTERVAL_MS = 3600_000;
const LOG_MODULE = 'monitor-scheduler';
const logger = moduleLogger(LOG_MODULE);

let tickTimer = null;
let capabilityTimer = null;
let retentionTimer = null;
const inFlight = new Set();
const poked = new Set();
let inFlightCount = 0;

export function pokeMonitor(id) {
  poked.add(Number(id));
}

function defaultDeps() {
  return {
    store,
    probes: { http: probeHttp, tcp: probeTcp, ping: probePing },
    ensurePingCapability,
    getPingCapability,
    notify: processStatusNotification,
    log: logger,
    now: () => Date.now(),
  };
}

function dueBySchedule(row, nowMs) {
  if (poked.has(Number(row.id))) return true;
  if (row.status === 'unsupported') return true;
  const last = Date.parse(String(row.last_checked_at || ''));
  if (!Number.isFinite(last)) return true;
  return last + Number(row.interval_seconds) * 1000 <= nowMs;
}

async function runProbeCycle(probe, row, target, deps) {
  const attemptsLimit = 1 + Number(row.retries || 0);
  const options = {
    method: row.method,
    expectedStatus: Number(row.expected_status),
    timeoutMs: Number(row.timeout_seconds) * 1000,
    deps,
  };
  let last = { ok: false, errorType: 'unknown', responseMs: null };
  for (let attempt = 0; attempt < attemptsLimit; attempt += 1) {
    try {
      last = await probe(target, options);
    } catch (err) {
      last = { ok: false, errorType: 'unknown', responseMs: null, error: err };
    }
    if (last?.unsupported) return { ...last, attempts: attempt + 1 };
    if (last?.ok) return { ...last, attempts: attempt + 1 };
  }
  return { ...last, attempts: attemptsLimit };
}

function logCycleError(err) {
  logger.warn('服务探测周期异常', { error: errText(err) });
}

async function runCycle(row, nowMs, deps) {
  try {
    const target = deps.store.decryptMonitorTarget(row);
    if (!target) return;
    const probe = deps.probes[row.type];
    if (typeof probe !== 'function') return;
    const result = await runProbeCycle(probe, row, target, deps);
    const checkedAt = new Date(nowMs).toISOString();
    if (result.unsupported) {
      deps.store.markMonitorUnsupported(row.id, checkedAt);
      return;
    }
    const status = result.ok ? 'up' : 'down';
    const applied = deps.store.applyProbeResult({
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
    });
    if (!applied.applied) return;
    // 心跳已应用：异步追加 VM 指标（同步入队、不抛错），再走通知。
    // 只传写入所需的标签字段，不把含 target_cipher 的完整监控行交给 vm-metrics。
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
    await deps.notify({
      monitor: applied.monitor,
      prevStatus: applied.prevStatus,
      nextStatus: status,
      result,
      nowMs,
      deps: deps.notifyDeps,
    });
  } catch (err) {
    logCycleError(err);
  }
}

function startCycle(row, nowMs, deps) {
  inFlight.add(Number(row.id));
  inFlightCount += 1;
  return runCycle(row, nowMs, deps).finally(() => {
    inFlight.delete(Number(row.id));
    inFlightCount = Math.max(0, inFlightCount - 1);
  });
}

/**
 * 执行一轮到期检查；不 await 单个探测，返回 tasks 供测试等待。
 * options: { now: number|function, deps }
 */
export async function runDueMonitors(options = {}) {
  const deps = { ...defaultDeps(), ...(options.deps || {}) };
  const nowValue = options.now === undefined ? deps.now() : options.now;
  const nowMs = typeof nowValue === 'function' ? nowValue() : Number(nowValue);
  let capability = deps.getPingCapability();
  if (!capability.checked) {
    void deps.ensurePingCapability().catch(() => {});
    capability = deps.getPingCapability();
  }
  const rows = deps.store.listEnabledMonitorRows();
  const tasks = [];
  for (const row of rows) {
    if (inFlight.has(Number(row.id))) continue;
    if (row.type === 'ping' && !capability.checked) continue;
    if (row.type === 'ping' && !capability.supported) {
      deps.store.markMonitorUnsupported(row.id, new Date(nowMs).toISOString());
      continue;
    }
    if (!dueBySchedule(row, nowMs)) continue;
    if (inFlightCount >= MAX_CONCURRENT_PROBES) break;
    poked.delete(Number(row.id));
    tasks.push(startCycle(row, nowMs, deps));
  }
  return { started: tasks.length, tasks };
}

async function refreshCapability(deps) {
  try {
    const before = deps.getPingCapability().supported;
    const after = await deps.ensurePingCapability();
    if (!before && after.supported) {
      for (const row of deps.store.listEnabledMonitorRows()) {
        if (row.type === 'ping') pokeMonitor(row.id);
      }
    }
  } catch (err) {
    logger.warn('Ping 能力检测失败', { error: errText(err) });
  }
}

function scheduleTick(deps) {
  const run = () => {
    runDueMonitors({ deps }).catch(logCycleError);
  };
  run();
  tickTimer = setInterval(run, SCHEDULER_TICK_MS);
  if (typeof tickTimer.unref === 'function') tickTimer.unref();
  capabilityTimer = setInterval(() => {
    void refreshCapability(deps);
  }, CAPABILITY_REFRESH_MS);
  if (typeof capabilityTimer.unref === 'function') capabilityTimer.unref();
  void refreshCapability(deps);
}

/** 启动调度器；重复调用幂等。 */
export function startMonitorScheduler(options = {}) {
  if (tickTimer) return;
  scheduleTick({ ...defaultDeps(), ...(options.deps || {}) });
}

export function stopMonitorScheduler() {
  if (tickTimer) clearInterval(tickTimer);
  if (capabilityTimer) clearInterval(capabilityTimer);
  tickTimer = null;
  capabilityTimer = null;
}

function runRetention(deps) {
  try {
    const cutoff = new Date(deps.now() - HEARTBEAT_RETENTION_DAYS * 86400_000).toISOString();
    const removed = deps.store.deleteOldHeartbeats(cutoff);
    if (removed > 0) logger.info('已清理过期服务心跳', { removed });
  } catch (err) {
    logger.warn('服务心跳清理失败', { error: errText(err) });
  }
}

/** 心跳保留 30 天，每小时清理一批；定时器 unref，清理失败只记非敏感日志。 */
export function startMonitorRetention(options = {}) {
  if (retentionTimer) return;
  const deps = { ...defaultDeps(), ...(options.deps || {}) };
  runRetention(deps);
  retentionTimer = setInterval(() => runRetention(deps), RETENTION_INTERVAL_MS);
  if (typeof retentionTimer.unref === 'function') retentionTimer.unref();
}

export function stopMonitorRetention() {
  if (retentionTimer) clearInterval(retentionTimer);
  retentionTimer = null;
}

/** 测试隔离：停止定时器并清空在途/待探测标记。 */
export function resetSchedulerForTest() {
  stopMonitorScheduler();
  stopMonitorRetention();
  inFlight.clear();
  poked.clear();
  inFlightCount = 0;
}

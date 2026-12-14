import { moduleLogger } from '../../infra/logger.js';
import { postPrometheusImport } from './client.js';
import { getVmConfig } from './config.js';
import type { VmConfigEnabled } from './config.js';

/*
 * 有界、单飞、非阻塞的 VM 写入队列。
 *
 * 入队只做长度检查与入数组，不 await、不抛错；SQLite 事务成功后才调用。
 * 同一时刻只有一个 flush 在途；成功继续下一批，失败丢弃该批并退避 5s。
 * 队列满丢弃新批次并计数；日志首次 + 每 60s 汇总一次，只含计数/类别。
 * 定时器 unref；关闭时最多尝试一次收尾 flush，不延长现有优雅关闭预算。
 */
const LOG_MODULE = 'vm-writer';
const logger = moduleLogger(LOG_MODULE);
const SUMMARY_INTERVAL_MS = 60_000;

type WriterState = {
  queue: string[];
  flushing: boolean;
  backoffUntil: number;
  timer: ReturnType<typeof setTimeout> | null;
  timerDueAt: number;
  droppedLines: number;
  failedLines: number;
  flushedLines: number;
  droppedBatches: number;
  failedBatches: number;
  lastSummaryAt: number;
  lastDropLogAt: number;
  lastFailureLogAt: number;
};

const state: WriterState = {
  queue: [],
  flushing: false,
  backoffUntil: 0,
  timer: null,
  timerDueAt: 0,
  droppedLines: 0,
  failedLines: 0,
  flushedLines: 0,
  droppedBatches: 0,
  failedBatches: 0,
  lastSummaryAt: 0,
  lastDropLogAt: 0,
  lastFailureLogAt: 0,
};

let fetchImpl: unknown = null;
let nowFn: () => number = () => Date.now();

export type VmWriterOverrides = { fetch?: unknown; now?: () => number };

export type VmWriterStats = {
  queued: number;
  flushing: boolean;
  droppedLines: number;
  failedLines: number;
  flushedLines: number;
  droppedBatches: number;
  failedBatches: number;
};

/** 测试注入：替换 fetch 与时钟；不改变生产默认。 */
export function configureVmWriterForTest(overrides: VmWriterOverrides = {}): void {
  if (overrides.fetch) fetchImpl = overrides.fetch;
  if (overrides.now) nowFn = overrides.now;
}

export function resetVmWriterForTest(): void {
  if (state.timer) clearTimeout(state.timer);
  state.queue = [];
  state.flushing = false;
  state.backoffUntil = 0;
  state.timer = null;
  state.timerDueAt = 0;
  state.droppedLines = 0;
  state.failedLines = 0;
  state.flushedLines = 0;
  state.droppedBatches = 0;
  state.failedBatches = 0;
  state.lastSummaryAt = 0;
  state.lastDropLogAt = 0;
  state.lastFailureLogAt = 0;
  fetchImpl = null;
  nowFn = () => Date.now();
}

export function vmWriterStats(): VmWriterStats {
  return {
    queued: state.queue.length,
    flushing: state.flushing,
    droppedLines: state.droppedLines,
    failedLines: state.failedLines,
    flushedLines: state.flushedLines,
    droppedBatches: state.droppedBatches,
    failedBatches: state.failedBatches,
  };
}

function summarize(force = false): void {
  const now = nowFn();
  if (!force && now - state.lastSummaryAt < SUMMARY_INTERVAL_MS) return;
  state.lastSummaryAt = now;
  logger.info('VM 指标写入汇总', {
    queued: state.queue.length,
    flushedLines: state.flushedLines,
    failedLines: state.failedLines,
    droppedLines: state.droppedLines,
    failedBatches: state.failedBatches,
    droppedBatches: state.droppedBatches,
  });
}

function logDrop(): void {
  const now = nowFn();
  if (state.lastDropLogAt && now - state.lastDropLogAt < SUMMARY_INTERVAL_MS) return;
  state.lastDropLogAt = now;
  logger.warn('VM 指标队列已满，丢弃批次', {
    queued: state.queue.length,
    droppedLines: state.droppedLines,
    droppedBatches: state.droppedBatches,
  });
}

function logFailure(category: string | undefined): void {
  const now = nowFn();
  if (state.lastFailureLogAt && now - state.lastFailureLogAt < SUMMARY_INTERVAL_MS) return;
  state.lastFailureLogAt = now;
  logger.warn('VM 指标写入失败', {
    category,
    failedLines: state.failedLines,
    failedBatches: state.failedBatches,
  });
}

function scheduleFlush(delayMs = 0): void {
  if (state.flushing) return;
  const untilBackoff = Math.max(0, state.backoffUntil - nowFn());
  const wait = Math.max(0, delayMs, untilBackoff);
  const dueAt = nowFn() + wait;
  if (state.timer) {
    // 已有更早的定时器时不重复；时钟推进使旧定时器已到期时立即改期。
    if (dueAt >= state.timerDueAt && state.timerDueAt > nowFn()) return;
    clearTimeout(state.timer);
    state.timer = null;
  }
  state.timerDueAt = dueAt;
  // 局部引用与 state.timer 是同一 timer；unref 仅在其存在时调用（与 base 同）。
  const timer = setTimeout(() => {
    state.timer = null;
    state.timerDueAt = 0;
    void flushOnce();
  }, wait);
  state.timer = timer;
  if (typeof timer.unref === 'function') timer.unref();
}

async function flushOnce(): Promise<void> {
  if (state.flushing) return;
  const config = getVmConfig();
  if (!config.enabled) {
    state.queue.length = 0;
    return;
  }
  // 边界：运行期前提——enabled 分支由 readVmConfig 填充队列/退避/超时参数。
  const active = config as VmConfigEnabled;
  if (state.queue.length === 0) return;
  if (nowFn() < state.backoffUntil) {
    scheduleFlush(state.backoffUntil - nowFn());
    return;
  }
  state.flushing = true;
  const batch = state.queue.splice(0, state.queue.length);
  try {
    const result = await postPrometheusImport(active, `${batch.join('\n')}\n`, {
      fetchImpl,
      timeoutMs: active.writeTimeoutMs,
    });
    if (result.ok) {
      state.flushedLines += batch.length;
    } else {
      // 失败批次直接丢弃：不并发重试、不无限重试，等待退避后的新批次。
      state.failedLines += batch.length;
      state.failedBatches += 1;
      state.backoffUntil = nowFn() + active.backoffMs;
      logFailure(result.category);
    }
  } catch {
    state.failedLines += batch.length;
    state.failedBatches += 1;
    state.backoffUntil = nowFn() + active.backoffMs;
    logFailure('unknown');
  } finally {
    state.flushing = false;
    summarize();
    if (state.queue.length > 0) scheduleFlush(0);
  }
}

/**
 * 入队一批 Prometheus 文本行；任何异常都吞掉，绝不向上报/探测路径抛错。
 * 返回 boolean 仅用于测试/日志，调用方不得依赖。
 */
export function enqueueVmSamples(lines: unknown): boolean {
  try {
    if (!Array.isArray(lines) || lines.length === 0) return false;
    const config = getVmConfig();
    if (!config.enabled) return false;
    // 边界：运行期前提——enabled 分支的 queueMax 必有值。
    const queueMax = (config as VmConfigEnabled).queueMax;
    if (state.queue.length + lines.length > queueMax) {
      state.droppedLines += lines.length;
      state.droppedBatches += 1;
      logDrop();
      return false;
    }
    for (const line of lines) {
      if (typeof line === 'string' && line) state.queue.push(line);
    }
    if (state.queue.length > 0) scheduleFlush(0);
    return true;
  } catch {
    return false;
  }
}

/** 关闭时最多尝试一次：不等待既有 flush、不延长进程退出预算。 */
export function flushVmWriter(): Promise<void> {
  try {
    state.backoffUntil = 0;
    return flushOnce();
  } catch {
    return Promise.resolve();
  }
}

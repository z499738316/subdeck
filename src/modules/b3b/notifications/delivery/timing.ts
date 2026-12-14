/*
 * 通知投递 timing 与异步休眠（S4-15 自 src/notifications.js 原样移出）。
 * timing 是投递域唯一单主状态：测试经根门面 re-export 的 set/reset 压缩
 * 重试间隔与超时，投递域内经 live binding 读取当前值。生产固定 1s / 4s。
 */
export interface NotificationTiming {
  timeoutMs: number;
  retryDelaysMs: number[];
}

export interface NotificationTimingInput {
  timeoutMs?: number;
  retryDelaysMs?: number[];
}

// 单元测试可以压缩重试间隔；生产固定 1s / 4s。
const DEFAULT_TIMEOUT_MS = 10 * 1000;
let timing: NotificationTiming = { timeoutMs: DEFAULT_TIMEOUT_MS, retryDelaysMs: [1000, 4000] };

export function setNotificationTimingForTest(next: NotificationTimingInput = {}): void {
  timing = {
    timeoutMs:
      typeof next.timeoutMs === 'number' && Number.isFinite(next.timeoutMs)
        ? next.timeoutMs
        : timing.timeoutMs,
    retryDelaysMs: Array.isArray(next.retryDelaysMs)
      ? next.retryDelaysMs.map((value) => Math.max(0, Number(value) || 0))
      : timing.retryDelaysMs,
  };
}

export function resetNotificationTimingForTest(): void {
  timing = { timeoutMs: DEFAULT_TIMEOUT_MS, retryDelaysMs: [1000, 4000] };
}

export { timing };

export { sleep } from '../../../../shared/async.js';

/*
 * 通知重试混沌沙箱（Phase 4 批 3，01 §4.2 R-2-c / §4.9-d / R-31）：
 * - 每场景新建队列：真实 `createDeliveryQueue` + 真实 `isRetryableFailure`；
 * - 重试间隔压缩为 [0, 0]（自备，不触碰通知全局计时）；log / onRecord / onRelease /
 *   errorText / sanitize 全为沙箱内存实现；deliver 为按调用序号脚本化的桩；
 * - 不写 notification_deliveries / 审计、不调用真实投递（Webhook/SMTP）、不读取渠道配置；
 * - 队列依赖入口形状校验：任一依赖缺失或非函数即 sandbox_unavailable。
 */
import {
  createDeliveryQueue,
  type QueueDeps,
  type QueueJobSpec,
  type QueueRecord,
  type QueueResult,
} from '../../b6a/notify-delivery-queue.js';
import { isRetryableFailure } from '../../notifications/delivery/errors.js';
import { CHAOS_MAX_DELIVERY_ATTEMPTS, ChaosGuardError } from './chaos-common.js';
import type { ChaosChannelType, ChaosNotificationScene } from './chaos-tool-names.js';
import type {
  ChaosNotificationOutcome,
  ChaosNotificationSandbox,
  ChaosNotificationSandboxInput,
  ChaosNotifyStep,
} from './chaos-types.js';

export const CHAOS_NOTIFY_CHANNEL_ID = -9401;
export const CHAOS_NOTIFY_CHANNEL_NAME = 'chaos-drill-channel';
export const CHAOS_NOTIFY_EVENT_TYPE = 'chaos_drill_event';
export const CHAOS_NOTIFY_CHANNEL_KEY = 'chaos-drill-channel-key';
export const CHAOS_NOTIFY_OBJECT_NAME = 'chaos-drill-object';
const FLUSH_TIMEOUT_MS = 2000;

const STEP_RESULTS: Readonly<Record<string, Omit<QueueResult, 'ok'>>> = Object.freeze({
  timeout: { kind: 'timeout', status: 0, message: 'chaos-drill timeout' },
  tls: { kind: 'tls', status: 0, message: 'chaos-drill tls' },
  auth: { kind: 'auth', status: 0, message: 'chaos-drill auth' },
  http4xx: { kind: 'http_4xx', status: 400, message: 'chaos-drill http' },
});

function defaultScript(scene: ChaosNotificationScene, channelType: ChaosChannelType): string[] {
  if (scene === 'retry_then_success') return ['timeout', 'timeout', 'ok'];
  if (scene === 'all_attempts_failed') return ['timeout', 'timeout', 'timeout'];
  if (scene === 'non_retryable_stop') return [channelType === 'email' ? 'auth' : 'http4xx'];
  return ['tls', 'tls', 'tls'];
}

function isStep(value: unknown): value is ChaosNotifyStep {
  return (
    value === 'ok' ||
    value === 'timeout' ||
    value === 'tls' ||
    value === 'http4xx' ||
    value === 'auth' ||
    value === 'hang'
  );
}

function deliverOutcome(step: ChaosNotifyStep): Promise<QueueResult> | QueueResult {
  if (step === 'hang') return new Promise<QueueResult>(() => undefined);
  if (step === 'ok') return { ok: true, kind: 'ok', status: 200 };
  const preset = STEP_RESULTS[step];
  if (!preset) return { ok: false, kind: 'connect', status: 0, message: 'chaos-drill connect' };
  return { ok: false, ...preset };
}

interface QueueState {
  calls: number;
  warns: number;
  records: QueueRecord[];
  guardExceeded: boolean;
}

function buildDeps(
  script: readonly string[],
  channelType: ChaosChannelType,
  state: QueueState,
): QueueDeps {
  return {
    log: {
      warn: () => {
        state.warns += 1;
      },
    },
    deliver: async () => {
      state.calls += 1;
      if (state.calls > CHAOS_MAX_DELIVERY_ATTEMPTS) {
        state.guardExceeded = true;
        throw new ChaosGuardError();
      }
      const raw = script[state.calls - 1] ?? (channelType === 'email' ? 'auth' : 'timeout');
      return await deliverOutcome(isStep(raw) ? raw : 'timeout');
    },
    isRetryable: isRetryableFailure,
    delayList: () => [0, 0],
    errorText: () => 'chaos-drill fixed error',
    sanitize: () => 'chaos-drill',
    onRecord: (record: QueueRecord) => {
      state.records.push(record);
    },
    onRelease: () => undefined,
  };
}

export function assertChaosNotificationDepsShape(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const deps = value as Record<string, unknown>;
  const log = deps.log as Record<string, unknown> | null | undefined;
  const fn = (item: unknown): boolean => typeof item === 'function';
  return (
    Boolean(log) &&
    typeof log === 'object' &&
    fn(log?.warn) &&
    fn(deps.deliver) &&
    fn(deps.isRetryable) &&
    fn(deps.delayList) &&
    fn(deps.errorText) &&
    fn(deps.sanitize) &&
    fn(deps.onRecord) &&
    fn(deps.onRelease)
  );
}

function jobSpec(channelType: ChaosChannelType): QueueJobSpec {
  return {
    channel: {
      id: CHAOS_NOTIFY_CHANNEL_ID,
      name: CHAOS_NOTIFY_CHANNEL_NAME,
      type: channelType,
    },
    body: { objectName: CHAOS_NOTIFY_OBJECT_NAME },
    eventType: CHAOS_NOTIFY_EVENT_TYPE,
    channelKey: CHAOS_NOTIFY_CHANNEL_KEY,
    claimed: false,
  };
}

function finishOutcome(state: QueueState): ChaosNotificationOutcome {
  if (state.guardExceeded) {
    return { kind: 'unknown-error', records: state.records.length, calls: state.calls };
  }
  const record = state.records[0];
  return {
    kind: 'finished',
    attempts: record ? Number(record.attempts) || 0 : 0,
    result: record ? record.result : 'skipped',
    records: state.records.length,
    calls: state.calls,
    warnCalls: state.warns,
  };
}

async function runQueue(
  script: readonly string[],
  channelType: ChaosChannelType,
  signal?: AbortSignal,
): Promise<ChaosNotificationOutcome> {
  const state: QueueState = { calls: 0, warns: 0, records: [], guardExceeded: false };
  const deps = buildDeps(script, channelType, state);
  if (!assertChaosNotificationDepsShape(deps)) return { kind: 'unavailable' };
  let queue: ReturnType<typeof createDeliveryQueue>;
  try {
    queue = createDeliveryQueue(deps);
  } catch {
    return { kind: 'unavailable' };
  }
  const onAbort = () => {
    void queue.close(0).catch(() => undefined);
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    queue.enqueue([jobSpec(channelType)], { type: CHAOS_NOTIFY_EVENT_TYPE, matched: 1 });
    await queue.flush(FLUSH_TIMEOUT_MS);
    await queue.close(0);
  } catch {
    return { kind: 'unknown-error', records: state.records.length, calls: state.calls };
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
  return finishOutcome(state);
}

export function createChaosNotificationSandbox(
  input: ChaosNotificationSandboxInput,
): ChaosNotificationSandbox {
  const script = input.script ?? defaultScript(input.scene, input.channelType);
  return {
    run: (signal?: AbortSignal) => runQueue(script, input.channelType, signal),
  };
}

export function isChaosNotificationSandbox(value: unknown): value is ChaosNotificationSandbox {
  if (!value || typeof value !== 'object') return false;
  const view = value as Partial<ChaosNotificationSandbox>;
  return typeof view.run === 'function';
}

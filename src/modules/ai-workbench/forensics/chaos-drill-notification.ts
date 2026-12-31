/*
 * 通知重试演练执行器（Phase 4 批 3，01 §4.9-d）：
 * 4 场景矩阵在每场景新建的沙箱队列上驱动真实 `createDeliveryQueue` + `isRetryableFailure`；
 * 通过判定核对尝试次数、终态结果、记录条数、投递桩调用次数与零警告日志；渠道停用照常演练
 * 并给改进项；不读取渠道配置、不真实投递、不写投递记录 / 审计。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { CHAOS_CHANNEL_KIND_MISMATCH, notificationSummaryDetail } from './chaos-copy.js';
import {
  buildChaosReport,
  pushChaosError,
  pushChaosImprovement,
  runChaosBudgeted,
  sealChaosReport,
} from './chaos-common.js';
import { isChaosNotificationSandbox } from './chaos-sandbox-notification.js';
import { resolveChannelTarget } from './chaos-targets.js';
import {
  CHAOS_NOTIFICATION_SCENES,
  type ChaosChannelType,
  type ChaosNotificationScene,
} from './chaos-tool-names.js';
import type {
  ChaosDrillPorts,
  ChaosNotificationOutcome,
  ChaosNotificationReport,
  ChaosNotificationSandbox,
  ChaosNotificationSandboxFactory,
} from './chaos-types.js';

type ChannelResolution = ReturnType<typeof resolveChannelTarget>;

interface SceneExpectation {
  attempts: number;
  result: 'sent' | 'failed';
}

const EXPECTED: Readonly<
  Record<Exclude<ChaosNotificationScene, 'type_difference'>, SceneExpectation>
> = Object.freeze({
  retry_then_success: { attempts: 3, result: 'sent' },
  all_attempts_failed: { attempts: 3, result: 'failed' },
  non_retryable_stop: { attempts: 1, result: 'failed' },
});

function createNotificationReport(id: number, startedAt: number): ChaosNotificationReport {
  return buildChaosReport(
    'drill_notification_retry',
    { type: 'channel', id, name: '' },
    startedAt,
    {
      channelType: 'webhook',
      enabled: false,
      scenarios: [],
    },
  ) as ChaosNotificationReport;
}

function safeSandbox(
  factory: ChaosNotificationSandboxFactory,
  scene: ChaosNotificationScene,
  channelType: ChaosChannelType,
  baseNowMs: number,
): ChaosNotificationSandbox | null {
  let created: unknown;
  try {
    created = factory({ scene, channelType, baseNowMs });
  } catch {
    return null;
  }
  return isChaosNotificationSandbox(created) ? created : null;
}

function finishedMatches(
  outcome: Extract<ChaosNotificationOutcome, { kind: 'finished' }>,
  expected: SceneExpectation,
): boolean {
  return (
    outcome.attempts === expected.attempts &&
    outcome.result === expected.result &&
    outcome.records === 1 &&
    outcome.calls === expected.attempts &&
    outcome.warnCalls === 0
  );
}

function pushNotifyScenario(
  report: ChaosNotificationReport,
  scene: ChaosNotificationScene,
  passed: boolean,
  attempts: number,
  result: 'sent' | 'failed' | 'skipped',
  errorCode: string | null,
): void {
  report.scenarios.push({ scene, passed, attempts, result });
  if (passed) return;
  if (errorCode === 'internal_error') pushChaosError(report, scene, 'internal_error', 0);
  else pushChaosError(report, scene, 'mechanism_failed', 0);
}

async function runSimpleScene(
  factory: ChaosNotificationSandboxFactory,
  scene: Exclude<ChaosNotificationScene, 'type_difference'>,
  report: ChaosNotificationReport,
  channelType: ChaosChannelType,
  baseNowMs: number,
  signal: AbortSignal,
): Promise<'ok' | 'unavailable'> {
  const sandbox = safeSandbox(factory, scene, channelType, baseNowMs);
  if (!sandbox) return 'unavailable';
  let outcome: ChaosNotificationOutcome;
  try {
    outcome = await sandbox.run(signal);
  } catch {
    outcome = { kind: 'unknown-error', records: 0, calls: 0 };
  }
  if (outcome.kind === 'unavailable') return 'unavailable';
  if (signal.aborted) return 'ok';
  if (outcome.kind === 'unknown-error') {
    pushNotifyScenario(report, scene, false, outcome.calls, 'failed', 'internal_error');
    return 'ok';
  }
  const passed = finishedMatches(outcome, EXPECTED[scene]);
  pushNotifyScenario(report, scene, passed, outcome.attempts, outcome.result, null);
  return 'ok';
}

async function runOneType(
  factory: ChaosNotificationSandboxFactory,
  scene: ChaosNotificationScene,
  channelType: ChaosChannelType,
  baseNowMs: number,
  signal: AbortSignal,
): Promise<ChaosNotificationOutcome | null> {
  const sandbox = safeSandbox(factory, scene, channelType, baseNowMs);
  if (!sandbox) return { kind: 'unavailable' };
  try {
    return await sandbox.run(signal);
  } catch {
    return { kind: 'unknown-error', records: 0, calls: 0 };
  }
}

function typeExpectation(channelType: ChaosChannelType): SceneExpectation {
  return { attempts: channelType === 'webhook' ? 3 : 1, result: 'failed' };
}

async function runTypeDifferenceScene(
  factory: ChaosNotificationSandboxFactory,
  report: ChaosNotificationReport,
  channelType: ChaosChannelType,
  baseNowMs: number,
  signal: AbortSignal,
): Promise<'ok' | 'unavailable'> {
  const webhook = await runOneType(factory, 'type_difference', 'webhook', baseNowMs, signal);
  if (signal.aborted) return 'ok';
  const email = await runOneType(factory, 'type_difference', 'email', baseNowMs, signal);
  if (signal.aborted) return 'ok';
  if (webhook?.kind === 'unavailable' || email?.kind === 'unavailable') return 'unavailable';
  if (!webhook || !email || webhook.kind !== 'finished' || email.kind !== 'finished') {
    pushNotifyScenario(report, 'type_difference', false, 0, 'failed', 'internal_error');
    return 'ok';
  }
  const webhookOk = finishedMatches(webhook, typeExpectation('webhook'));
  const emailOk = finishedMatches(email, typeExpectation('email'));
  const reported = channelType === 'email' ? email : webhook;
  pushNotifyScenario(
    report,
    'type_difference',
    webhookOk && emailOk,
    reported.attempts,
    reported.result,
    null,
  );
  return 'ok';
}

async function runNotificationScenes(input: {
  factory: ChaosNotificationSandboxFactory;
  report: ChaosNotificationReport;
  channelType: ChaosChannelType;
  baseNowMs: number;
  controller: AbortController;
}): Promise<void> {
  for (const scene of CHAOS_NOTIFICATION_SCENES) {
    const signal = input.controller.signal;
    if (signal.aborted) return;
    const status =
      scene === 'type_difference'
        ? await runTypeDifferenceScene(
            input.factory,
            input.report,
            input.channelType,
            input.baseNowMs,
            signal,
          )
        : await runSimpleScene(
            input.factory,
            scene,
            input.report,
            input.channelType,
            input.baseNowMs,
            signal,
          );
    if (signal.aborted) return;
    if (status === 'unavailable') {
      pushChaosError(input.report, 'sandbox', 'sandbox_unavailable', 0);
      return;
    }
  }
}

function handleChannelTargetError(
  report: ChaosNotificationReport,
  resolution: Exclude<ChannelResolution, { status: 'ok' }>,
): void {
  if (resolution.status === 'not_found') {
    pushChaosError(report, 'target', 'target_not_found', 0);
    return;
  }
  report.target.name = resolution.name;
  pushChaosError(report, 'target', 'target_kind_mismatch', 0, CHAOS_CHANNEL_KIND_MISMATCH);
}

export async function runNotificationDrill(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: () => number,
  ports: ChaosDrillPorts | null | undefined,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const startedAt = Number(now());
  const id = Number(args.channelId);
  const report = createNotificationReport(id, startedAt);
  let resolution: ChannelResolution;
  try {
    resolution = resolveChannelTarget(db, id);
  } catch {
    pushChaosError(report, 'target', 'internal_error', 0);
    sealChaosReport(
      'drill_notification_retry',
      report,
      notificationSummaryDetail(report.channelType, report.enabled),
      startedAt,
      now,
    );
    return report;
  }
  if (resolution.status !== 'ok') {
    handleChannelTargetError(report, resolution);
  } else {
    const evaluation = resolution.evaluation;
    report.target.name = evaluation.name;
    report.channelType = evaluation.type;
    report.enabled = evaluation.enabled;
    for (const code of evaluation.improvements) pushChaosImprovement(report, code);
    const factory = ports?.notificationSandbox;
    if (typeof factory !== 'function') {
      pushChaosError(report, 'sandbox', 'sandbox_unavailable', 0);
    } else {
      await runChaosBudgeted({
        report,
        ports,
        signal,
        work: (controller) =>
          runNotificationScenes({
            factory,
            report,
            channelType: evaluation.type,
            baseNowMs: startedAt,
            controller,
          }),
      });
    }
  }
  sealChaosReport(
    'drill_notification_retry',
    report,
    notificationSummaryDetail(report.channelType, report.enabled),
    startedAt,
    now,
  );
  return report;
}

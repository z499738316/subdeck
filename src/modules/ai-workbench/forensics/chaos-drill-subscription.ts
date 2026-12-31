/*
 * 订阅快照回退演练执行器（Phase 4 批 3，01 §4.9-d）：
 * 5 场景矩阵在合成沙箱上驱动真实 `buildSub` + 快照 cache；通过判定核对缓存状态、合成正文
 * 相等、失败字段与时间、引擎调用序号与重试参数、全停用预检；观测只进布尔与计数。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { ALL_MEMBERS_DISABLED_CODE } from '../../b3b/aggregates/config-build/collection-core.js';
import { aggregateContentErrorSummary } from '../../b6a/public/cache.js';
import { chaosKindMismatchMessage, subscriptionSummaryDetail } from './chaos-copy.js';
import {
  bindAbortCleanup,
  buildChaosReport,
  pushChaosError,
  pushChaosImprovement,
  runChaosBudgeted,
  sealChaosReport,
} from './chaos-common.js';
import {
  CHAOS_SUB_REFRESHED_CONTENT,
  CHAOS_SUB_SNAPSHOT_CONTENT,
  isChaosSubscriptionInstance,
} from './chaos-sandbox-subscription.js';
import { resolveSubscriptionTarget } from './chaos-targets.js';
import type {
  ChaosDrillPorts,
  ChaosSubBuildOutcome,
  ChaosSubRow,
  ChaosSubscriptionInstance,
  ChaosSubscriptionReport,
  ChaosSubscriptionSandboxFactory,
} from './chaos-types.js';
import type { ChaosSubscriptionScene } from './chaos-tool-names.js';

const SNAPSHOT_AGE_MS = 60_000;

function createSubscriptionReport(id: number, startedAt: number): ChaosSubscriptionReport {
  return buildChaosReport(
    'drill_subscription_fallback',
    { type: 'aggregate', id, name: '' },
    startedAt,
    {
      snapshotPresent: false,
      recentFailure: false,
      memberCount: 0,
      enabledMemberCount: 0,
      scenarios: [],
    },
  ) as ChaosSubscriptionReport;
}

function cacheStateOf(outcome: ChaosSubBuildOutcome): 'fresh' | 'stale' | 'error' {
  return outcome.kind === 'ok' ? outcome.cache : 'error';
}

function statusOf(outcome: ChaosSubBuildOutcome): number {
  return outcome.kind === 'error' && outcome.domain === 'http' ? outcome.status : 0;
}

function isUnknownError(outcome: ChaosSubBuildOutcome): boolean {
  return outcome.kind === 'error' && outcome.domain === 'unknown';
}

function recordSubScene(
  report: ChaosSubscriptionReport,
  scene: ChaosSubscriptionScene,
  passed: boolean,
  cacheState: 'fresh' | 'stale' | 'error',
  engineCalls: number,
  fallbackUsed: boolean,
  outcomes: readonly ChaosSubBuildOutcome[],
): void {
  report.scenarios.push({ scene, passed, cacheState, engineCalls, fallbackUsed });
  if (passed) return;
  const unknown = outcomes.some(isUnknownError);
  const httpStatus = outcomes.map(statusOf).find((value) => value > 0) ?? 0;
  pushChaosError(
    report,
    scene,
    unknown ? 'internal_error' : 'mechanism_failed',
    unknown ? 0 : httpStatus,
  );
}

function rowContentMatches(row: ChaosSubRow | null, content: string): boolean {
  return row !== null && row.content === content;
}

async function runStaleScene(
  shared: ChaosSubscriptionInstance,
  report: ChaosSubscriptionReport,
  baseNowMs: number,
): Promise<void> {
  const before = shared.preloadedRow();
  const outcome = await shared.build(baseNowMs);
  const row = shared.row();
  const nowIso = new Date(baseNowMs).toISOString();
  const passed =
    outcome.kind === 'ok' &&
    outcome.cache === 'stale' &&
    outcome.body === 'snapshot' &&
    shared.engineCalls() === 1 &&
    before !== null &&
    row !== null &&
    row.signature === before.signature &&
    rowContentMatches(row, CHAOS_SUB_SNAPSHOT_CONTENT) &&
    row.cachedAt === new Date(baseNowMs - SNAPSHOT_AGE_MS).toISOString() &&
    row.lastFailedAt === nowIso &&
    row.lastError === aggregateContentErrorSummary({ status: 504 });
  recordSubScene(
    report,
    'stale_fallback',
    passed,
    cacheStateOf(outcome),
    1,
    outcome.kind === 'ok' && outcome.cache === 'stale',
    [outcome],
  );
}

async function runCooldownScene(
  shared: ChaosSubscriptionInstance,
  report: ChaosSubscriptionReport,
  baseNowMs: number,
): Promise<void> {
  const callsBefore = shared.engineCalls();
  const outcome = await shared.build(baseNowMs);
  const delta = shared.engineCalls() - callsBefore;
  const passed =
    outcome.kind === 'ok' &&
    outcome.cache === 'stale' &&
    outcome.body === 'snapshot' &&
    delta === 0;
  recordSubScene(
    report,
    'cooldown_window',
    passed,
    cacheStateOf(outcome),
    delta,
    outcome.kind === 'ok' && outcome.cache === 'stale',
    [outcome],
  );
}

async function runRefreshScene(
  shared: ChaosSubscriptionInstance,
  report: ChaosSubscriptionReport,
  baseNowMs: number,
): Promise<void> {
  const firstAt = baseNowMs + 301_000;
  const callsBefore = shared.engineCalls();
  const first = await shared.build(firstAt);
  const afterFirst = shared.row();
  const firstOk =
    first.kind === 'ok' &&
    first.cache === 'fresh' &&
    first.body === 'refreshed' &&
    shared.engineCalls() - callsBefore === 1 &&
    rowContentMatches(afterFirst, CHAOS_SUB_REFRESHED_CONTENT) &&
    afterFirst?.cachedAt === new Date(firstAt).toISOString() &&
    afterFirst?.lastFailedAt === null &&
    afterFirst?.lastError === null;
  const secondAt = firstAt + 31_000;
  const second = await shared.build(secondAt);
  const afterSecond = shared.row();
  const secondOk =
    second.kind === 'ok' &&
    second.cache === 'stale' &&
    second.body === 'refreshed' &&
    shared.engineCalls() - callsBefore === 2 &&
    rowContentMatches(afterSecond, CHAOS_SUB_REFRESHED_CONTENT) &&
    afterSecond?.lastFailedAt === new Date(secondAt).toISOString() &&
    afterSecond?.lastError === aggregateContentErrorSummary({ status: 502 });
  recordSubScene(
    report,
    'refresh_then_fallback',
    firstOk && secondOk,
    cacheStateOf(second),
    2,
    second.kind === 'ok' && second.cache === 'stale',
    [first, second],
  );
}

async function runNoSnapshotScene(
  instance: ChaosSubscriptionInstance,
  report: ChaosSubscriptionReport,
  baseNowMs: number,
): Promise<void> {
  const outcome = await instance.build(baseNowMs);
  const queries = instance.engineQueries();
  const passed =
    outcome.kind === 'error' &&
    outcome.domain === 'http' &&
    outcome.status === 502 &&
    instance.engineCalls() === 2 &&
    queries.length === 2 &&
    queries[0]?.ignoreFailedRemoteSub === false &&
    queries[1]?.ignoreFailedRemoteSub === true &&
    instance.row() === null;
  recordSubScene(report, 'no_snapshot_error', passed, cacheStateOf(outcome), 2, false, [outcome]);
}

function sameRow(left: ChaosSubRow, right: ChaosSubRow): boolean {
  return (
    left.signature === right.signature &&
    left.content === right.content &&
    left.cachedAt === right.cachedAt &&
    left.lastFailedAt === right.lastFailedAt &&
    left.lastError === right.lastError
  );
}

async function runAllDisabledScene(
  instance: ChaosSubscriptionInstance,
  report: ChaosSubscriptionReport,
  baseNowMs: number,
): Promise<void> {
  const before = instance.preloadedRow();
  const callsBefore = instance.engineCalls();
  const outcome = await instance.build(baseNowMs);
  const after = instance.row();
  const delta = instance.engineCalls() - callsBefore;
  const passed =
    outcome.kind === 'error' &&
    outcome.domain === 'http' &&
    outcome.status === 503 &&
    outcome.code === ALL_MEMBERS_DISABLED_CODE &&
    delta === 0 &&
    before !== null &&
    after !== null &&
    sameRow(before, after);
  recordSubScene(report, 'all_members_disabled', passed, cacheStateOf(outcome), delta, false, [
    outcome,
  ]);
}

interface SubInstances {
  shared: ChaosSubscriptionInstance;
  noSnapshot: ChaosSubscriptionInstance;
  allDisabled: ChaosSubscriptionInstance;
}

function createInstances(
  factory: ChaosSubscriptionSandboxFactory,
  baseNowMs: number,
): SubInstances | null {
  const shared = factory({ baseNowMs, mode: 'shared' });
  if (!isChaosSubscriptionInstance(shared)) return null;
  const noSnapshot = factory({ baseNowMs, mode: 'no_snapshot' });
  if (!isChaosSubscriptionInstance(noSnapshot)) {
    shared.close();
    return null;
  }
  const allDisabled = factory({ baseNowMs, mode: 'all_disabled' });
  if (!isChaosSubscriptionInstance(allDisabled)) {
    shared.close();
    noSnapshot.close();
    return null;
  }
  return { shared, noSnapshot, allDisabled };
}

function closeInstances(instances: SubInstances): void {
  for (const instance of [instances.shared, instances.noSnapshot, instances.allDisabled]) {
    try {
      instance.close();
    } catch {
      /* 关闭失败不影响报告 */
    }
  }
}

async function runSubscriptionScenes(input: {
  factory: ChaosSubscriptionSandboxFactory;
  report: ChaosSubscriptionReport;
  baseNowMs: number;
  signal: AbortSignal;
}): Promise<void> {
  let instances: SubInstances | null;
  try {
    instances = createInstances(input.factory, input.baseNowMs);
  } catch {
    instances = null;
  }
  if (!instances) {
    pushChaosError(input.report, 'sandbox', 'sandbox_unavailable', 0);
    return;
  }
  const release = bindAbortCleanup(input.signal, () => closeInstances(instances));
  try {
    await runStaleScene(instances.shared, input.report, input.baseNowMs);
    await runCooldownScene(instances.shared, input.report, input.baseNowMs);
    await runRefreshScene(instances.shared, input.report, input.baseNowMs);
    await runNoSnapshotScene(instances.noSnapshot, input.report, input.baseNowMs);
    await runAllDisabledScene(instances.allDisabled, input.report, input.baseNowMs);
  } finally {
    release();
  }
}

function applySubEvaluation(
  report: ChaosSubscriptionReport,
  evaluation: Extract<ReturnType<typeof resolveSubscriptionTarget>, { status: 'ok' }>['evaluation'],
): void {
  report.target.name = evaluation.name;
  report.snapshotPresent = evaluation.snapshotPresent;
  report.recentFailure = evaluation.recentFailure;
  report.memberCount = evaluation.memberCount;
  report.enabledMemberCount = evaluation.enabledMemberCount;
  for (const code of evaluation.improvements) pushChaosImprovement(report, code);
}

function handleSubTargetError(
  report: ChaosSubscriptionReport,
  resolution: Exclude<ReturnType<typeof resolveSubscriptionTarget>, { status: 'ok' }>,
): void {
  if (resolution.status === 'not_found') {
    pushChaosError(report, 'target', 'target_not_found', 0);
    return;
  }
  report.target.name = resolution.name;
  if (resolution.status === 'kind_mismatch') {
    pushChaosError(
      report,
      'target',
      'target_kind_mismatch',
      0,
      chaosKindMismatchMessage('substore'),
    );
  } else if (resolution.status === 'disabled') {
    pushChaosError(report, 'target', 'target_disabled', 0);
  } else {
    pushChaosError(report, 'target', 'target_expired', 0);
  }
}

export async function runSubscriptionDrill(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: () => number,
  ports: ChaosDrillPorts | null | undefined,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const startedAt = Number(now());
  const id = Number(args.aggregateId);
  const report = createSubscriptionReport(id, startedAt);
  let resolution: ReturnType<typeof resolveSubscriptionTarget>;
  try {
    resolution = resolveSubscriptionTarget(db, id, startedAt);
  } catch {
    pushChaosError(report, 'target', 'internal_error', 0);
    sealChaosReport(
      'drill_subscription_fallback',
      report,
      subscriptionSummaryDetail(false, 0, 0),
      startedAt,
      now,
    );
    return report;
  }
  if (resolution.status !== 'ok') {
    handleSubTargetError(report, resolution);
  } else {
    applySubEvaluation(report, resolution.evaluation);
    const factory = ports?.subscriptionSandbox;
    if (typeof factory !== 'function') {
      pushChaosError(report, 'sandbox', 'sandbox_unavailable', 0);
    } else {
      await runChaosBudgeted({
        report,
        ports,
        signal,
        work: (controller) =>
          runSubscriptionScenes({
            factory,
            report,
            baseNowMs: startedAt,
            signal: controller.signal,
          }),
      });
    }
  }
  sealChaosReport(
    'drill_subscription_fallback',
    report,
    subscriptionSummaryDetail(
      report.snapshotPresent,
      report.memberCount,
      report.enabledMemberCount,
    ),
    startedAt,
    now,
  );
  return report;
}

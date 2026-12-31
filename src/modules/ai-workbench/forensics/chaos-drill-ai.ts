/*
 * AI 故障转移演练执行器（Phase 4 批 3，01 §4.9-d）：
 * 4 场景矩阵在合成主备聚合 + 隔离 runtime 上驱动真实 `buildChatCandidates` /
 * `requestWithFailover`；通过判定核对命中候选与凭据槽位、尝试次数、故障转移次数、
 * 凭据失败计数与隔离冷却标记；占位凭据与上游槽位观测绝不进入报告。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { aiSummaryDetail, chaosKindMismatchMessage } from './chaos-copy.js';
import {
  buildChaosReport,
  pushChaosError,
  pushChaosImprovement,
  runChaosBudgeted,
  sealChaosReport,
} from './chaos-common.js';
import { isChaosAiSandbox } from './chaos-sandbox-ai.js';
import { resolveAiTarget } from './chaos-targets.js';
import { CHAOS_AI_SCENES, type ChaosAiScene } from './chaos-tool-names.js';
import type {
  ChaosAiOutcome,
  ChaosAiReport,
  ChaosAiSandbox,
  ChaosAiSandboxFactory,
  ChaosDrillPorts,
} from './chaos-types.js';

type AiResolution = ReturnType<typeof resolveAiTarget>;
type AiEvaluation = Extract<AiResolution, { status: 'ok' }>['evaluation'];

interface ExpectedSuccess {
  kind: 'success';
  candidate: 'a' | 'b';
  credentialSlot: 'a1' | 'a2' | 'b1';
  attempts: number;
  failoverCount: number;
  credentialFailures: number;
  cooldowns: number;
}

interface ExpectedError {
  kind: 'domain-error';
  status: number | null;
  retryable: boolean;
  attempts: number;
  failoverCount: number;
  credentialFailures: number;
  cooldowns: number;
}

type Expected = ExpectedSuccess | ExpectedError;

const EXPECTED: Readonly<Record<ChaosAiScene, Expected>> = Object.freeze({
  upstream_failover: {
    kind: 'success',
    candidate: 'b',
    credentialSlot: 'b1',
    attempts: 3,
    failoverCount: 1,
    credentialFailures: 2,
    cooldowns: 1,
  },
  credential_failover: {
    kind: 'success',
    candidate: 'a',
    credentialSlot: 'a2',
    attempts: 2,
    failoverCount: 0,
    credentialFailures: 1,
    cooldowns: 0,
  },
  non_retryable_stop: {
    kind: 'domain-error',
    status: 400,
    retryable: false,
    attempts: 1,
    failoverCount: 0,
    credentialFailures: 0,
    cooldowns: 0,
  },
  all_candidates_failed: {
    kind: 'domain-error',
    status: null,
    retryable: true,
    attempts: 3,
    failoverCount: 1,
    credentialFailures: 3,
    cooldowns: 2,
  },
});

function createAiReport(id: number, startedAt: number): ChaosAiReport {
  return buildChaosReport('drill_ai_failover', { type: 'aggregate', id, name: '' }, startedAt, {
    placeholderMode: true,
    candidateCount: 0,
    usableCandidateCount: 0,
    backupCandidate: false,
    backupSlot: false,
    scenarios: [],
  }) as ChaosAiReport;
}

function countsMatch(outcome: ChaosAiOutcome, expected: Expected): boolean {
  if (outcome.kind === 'unavailable') return false;
  return (
    outcome.attempts === expected.attempts &&
    outcome.failoverCount === expected.failoverCount &&
    outcome.credentialFailures === expected.credentialFailures &&
    outcome.cooldowns === expected.cooldowns
  );
}

function successMatches(outcome: ChaosAiOutcome, expected: ExpectedSuccess): boolean {
  return (
    outcome.kind === 'success' &&
    outcome.candidate === expected.candidate &&
    outcome.credentialSlot === expected.credentialSlot &&
    countsMatch(outcome, expected)
  );
}

function errorMatches(outcome: ChaosAiOutcome, expected: ExpectedError): boolean {
  if (outcome.kind !== 'domain-error') return false;
  if (outcome.retryable !== expected.retryable) return false;
  if (expected.status !== null && outcome.status !== expected.status) return false;
  if (expected.status === null && ![502, 503, 504].includes(outcome.status)) return false;
  return countsMatch(outcome, expected);
}

function scenePassed(scene: ChaosAiScene, outcome: ChaosAiOutcome): boolean {
  const expected = EXPECTED[scene];
  return expected.kind === 'success'
    ? successMatches(outcome, expected)
    : errorMatches(outcome, expected);
}

function recordAiScene(report: ChaosAiReport, scene: ChaosAiScene, outcome: ChaosAiOutcome): void {
  if (outcome.kind === 'unavailable') return;
  const passed = scenePassed(scene, outcome);
  report.scenarios.push({
    scene,
    passed,
    attempts: outcome.attempts,
    failoverCount: outcome.failoverCount,
    slotFailures: outcome.credentialFailures,
    cooldowns: outcome.cooldowns,
  });
  if (passed) return;
  const unknown = outcome.kind === 'unknown-error';
  const httpStatus = outcome.kind === 'domain-error' ? outcome.status : 0;
  pushChaosError(
    report,
    scene,
    unknown ? 'internal_error' : 'mechanism_failed',
    unknown ? 0 : httpStatus,
  );
}

function safeSandbox(
  factory: ChaosAiSandboxFactory,
  scene: ChaosAiScene,
  baseNowMs: number,
): ChaosAiSandbox | null {
  let created: unknown;
  try {
    created = factory({ scene, baseNowMs });
  } catch {
    return null;
  }
  return isChaosAiSandbox(created) ? created : null;
}

async function runOneScene(
  factory: ChaosAiSandboxFactory,
  scene: ChaosAiScene,
  report: ChaosAiReport,
  baseNowMs: number,
  signal: AbortSignal,
): Promise<'ok' | 'unavailable'> {
  const sandbox = safeSandbox(factory, scene, baseNowMs);
  if (!sandbox) return 'unavailable';
  try {
    const outcome = await sandbox.run(signal);
    if (outcome.kind === 'unavailable') return 'unavailable';
    if (signal.aborted) return 'ok';
    recordAiScene(report, scene, outcome);
    return 'ok';
  } catch {
    recordAiScene(report, scene, {
      kind: 'unknown-error',
      attempts: 0,
      failoverCount: 0,
      credentialFailures: 0,
      cooldowns: 0,
    });
    return 'ok';
  } finally {
    sandbox.close();
  }
}

async function runAiScenes(input: {
  factory: ChaosAiSandboxFactory;
  report: ChaosAiReport;
  baseNowMs: number;
  controller: AbortController;
}): Promise<void> {
  for (const scene of CHAOS_AI_SCENES) {
    if (input.controller.signal.aborted) return;
    const status = await runOneScene(
      input.factory,
      scene,
      input.report,
      input.baseNowMs,
      input.controller.signal,
    );
    if (status === 'unavailable') {
      pushChaosError(input.report, 'sandbox', 'sandbox_unavailable', 0);
      return;
    }
  }
}

function applyAiEvaluation(report: ChaosAiReport, evaluation: AiEvaluation): void {
  report.target.name = evaluation.name;
  report.candidateCount = evaluation.candidateCount;
  report.usableCandidateCount = evaluation.usableCandidateCount;
  report.backupCandidate = evaluation.backupCandidate;
  report.backupSlot = evaluation.backupSlot;
  for (const code of evaluation.improvements) pushChaosImprovement(report, code);
}

function handleAiTargetError(
  report: ChaosAiReport,
  resolution: Exclude<AiResolution, { status: 'ok' }>,
): void {
  if (resolution.status === 'not_found') {
    pushChaosError(report, 'target', 'target_not_found', 0);
    return;
  }
  report.target.name = resolution.name;
  if (resolution.status === 'kind_mismatch') {
    pushChaosError(report, 'target', 'target_kind_mismatch', 0, chaosKindMismatchMessage('ai'));
  } else if (resolution.status === 'disabled') {
    pushChaosError(report, 'target', 'target_disabled', 0);
  } else {
    pushChaosError(report, 'target', 'target_expired', 0);
  }
}

export async function runAiDrill(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: () => number,
  ports: ChaosDrillPorts | null | undefined,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const startedAt = Number(now());
  const id = Number(args.aggregateId);
  const report = createAiReport(id, startedAt);
  let resolution: AiResolution;
  try {
    resolution = resolveAiTarget(db, id, startedAt);
  } catch {
    pushChaosError(report, 'target', 'internal_error', 0);
    sealChaosReport('drill_ai_failover', report, aiSummaryDetail(0, 0), startedAt, now);
    return report;
  }
  if (resolution.status !== 'ok') {
    handleAiTargetError(report, resolution);
  } else {
    applyAiEvaluation(report, resolution.evaluation);
    const factory = ports?.aiSandbox;
    if (typeof factory !== 'function') {
      pushChaosError(report, 'sandbox', 'sandbox_unavailable', 0);
    } else {
      await runChaosBudgeted({
        report,
        ports,
        signal,
        work: (controller) => runAiScenes({ factory, report, baseNowMs: startedAt, controller }),
      });
    }
  }
  sealChaosReport(
    'drill_ai_failover',
    report,
    aiSummaryDetail(report.usableCandidateCount, report.candidateCount),
    startedAt,
    now,
  );
  return report;
}

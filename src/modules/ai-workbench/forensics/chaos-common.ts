/*
 * 混沌自检报告通用构造、资源上限与超时收口（Phase 4 批 3）：
 * - 错误一律收口为封闭类别码 + 固定文案；不读异常 message / stack / detail；
 * - 资源上限：单次调用 ≤10 秒（生产常量）、单场景引擎 ≤4 / 上游尝试 ≤8 / 投递尝试 ≤4；
 * - 被 race 放弃的 Promise 一律挂 catch，避免 unhandledRejection。
 */
import {
  chaosErrorText,
  chaosNotesFor,
  chaosSummary,
  CHAOS_IMPROVEMENT_MESSAGES,
} from './chaos-copy.js';
import type {
  ChaosImprovement,
  ChaosDrillPorts,
  ChaosReportBase,
  ChaosTarget,
} from './chaos-types.js';
import type { ChaosToolName } from './chaos-tool-names.js';
import { isAbortError, throwIfAborted } from '../tools/support.js';

export const CHAOS_TOTAL_BUDGET_MS = 10_000;
export const CHAOS_MAX_ENGINE_CALLS = 4;
export const CHAOS_MAX_UPSTREAM_ATTEMPTS = 8;
export const CHAOS_MAX_DELIVERY_ATTEMPTS = 4;

/** 防御性步骤上限触发（按 internal_error 收口）。 */
export class ChaosGuardError extends Error {
  constructor() {
    super('演练步骤超过防御性上限');
    this.name = 'ChaosGuardError';
  }
}

export function chaosBudgetOf(ports: { budgetMs?: number | null } | null | undefined): number {
  const value = ports?.budgetMs;
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : CHAOS_TOTAL_BUDGET_MS;
}

export function errorNameOf(err: unknown): string {
  const view = err as { name?: unknown } | null | undefined;
  return typeof view?.name === 'string' && view.name ? view.name : 'Error';
}

export function buildChaosReport(
  toolName: ChaosToolName,
  target: ChaosTarget,
  now: number,
  extra: Record<string, unknown>,
): ChaosReportBase {
  return {
    ok: false,
    summary: '',
    target,
    checkedAt: new Date(now).toISOString(),
    latencyMs: 0,
    errors: [],
    improvements: [],
    notes: chaosNotesFor(toolName),
    ...extra,
  };
}

export function pushChaosError(
  report: ChaosReportBase,
  step: string,
  errorCode: string,
  httpStatus: number,
  message?: string,
): void {
  report.errors.push({
    step,
    errorCode,
    httpStatus: Number.isFinite(httpStatus) ? httpStatus : 0,
    message: message ?? chaosErrorText(errorCode),
  });
}

export function pushChaosImprovement(report: ChaosReportBase, improvementCode: string): void {
  const message = CHAOS_IMPROVEMENT_MESSAGES[improvementCode];
  if (!message) return;
  report.improvements.push({ improvementCode, message } satisfies ChaosImprovement);
}

export function sealChaosReport(
  toolName: ChaosToolName,
  report: ChaosReportBase,
  detail: string,
  startedAt: number,
  now: () => number,
): void {
  report.latencyMs = Math.max(0, Math.floor(Number(now()) - startedAt));
  report.ok = report.errors.length === 0;
  const first = report.errors[0];
  let errorMessage: string | null = null;
  if (first) ({ message: errorMessage } = first);
  report.summary = chaosSummary({
    toolName,
    targetName: report.target.name,
    ok: report.ok,
    scenarioTotal: Array.isArray(report.scenarios) ? report.scenarios.length : 0,
    scenarioPassed: countPassed(report.scenarios),
    improvementCount: report.improvements.length,
    latencyMs: report.latencyMs,
    errorMessage,
    facts: detail,
  });
}

function countPassed(scenarios: unknown): number {
  if (!Array.isArray(scenarios)) return 0;
  let count = 0;
  for (const item of scenarios) {
    const view = item as { passed?: unknown } | null | undefined;
    if (view?.passed === true) count += 1;
  }
  return count;
}

export type ChaosRaceResult<T> =
  { kind: 'done'; value: T } | { kind: 'error'; error: unknown } | { kind: 'timeout' };

/** 总预算竞速：超时即中止并返回 timeout；被放弃的 Promise 已挂 catch。 */
export function raceChaosBudget<T>(
  pending: Promise<T>,
  budgetMs: number,
  controller: AbortController,
): Promise<ChaosRaceResult<T>> {
  pending.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ChaosRaceResult<T>>((resolve) => {
    timer = setTimeout(
      () => {
        controller.abort();
        resolve({ kind: 'timeout' });
      },
      Math.max(1, Math.floor(budgetMs)),
    );
    if (timer && typeof timer === 'object' && 'unref' in timer) timer.unref();
  });
  const done = pending.then<ChaosRaceResult<T>, ChaosRaceResult<T>>(
    (value) => ({ kind: 'done', value }),
    (error) => ({ kind: 'error', error }),
  );
  return Promise.race([done, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** 中止信号触发一次性清理（幂等）；返回释放函数（移除监听并执行清理）。 */
export function bindAbortCleanup(signal: AbortSignal, cleanup: () => void): () => void {
  let done = false;
  const run = (): void => {
    if (done) return;
    done = true;
    cleanup();
  };
  if (signal.aborted) {
    run();
    return run;
  }
  signal.addEventListener('abort', run, { once: true });
  return () => {
    signal.removeEventListener('abort', run);
    run();
  };
}

export interface ChaosBudgetInput {
  report: ChaosReportBase;
  ports: ChaosDrillPorts | null | undefined;
  signal: AbortSignal;
  work: (controller: AbortController) => Promise<void>;
}

/** 在总预算内执行演练场景；超时 / 异常收口为固定类别码，外层中止抛 AbortError。 */
export async function runChaosBudgeted(input: ChaosBudgetInput): Promise<void> {
  throwIfAborted(input.signal);
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  input.signal.addEventListener('abort', onOuterAbort, { once: true });
  try {
    const pending = Promise.resolve().then(() => input.work(controller));
    const raced = await raceChaosBudget(pending, chaosBudgetOf(input.ports), controller);
    throwIfAborted(input.signal);
    if (raced.kind === 'timeout') {
      pushChaosError(input.report, 'drill', 'timeout', 0);
      return;
    }
    if (raced.kind === 'error') {
      if (isAbortError(raced.error)) throw raced.error;
      pushChaosError(input.report, 'drill', 'internal_error', 0);
    }
  } finally {
    input.signal.removeEventListener('abort', onOuterAbort);
  }
}

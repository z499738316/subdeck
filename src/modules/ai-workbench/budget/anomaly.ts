/*
 * detect_ai_spend_anomaly 只读入口（Phase 4 批 4，01 §4.9-e / §4.9-f）：
 * - 固定阈值常量（不可经入参 / 请求头 / query / 环境变量覆盖）；
 * - 探测 aggregate / model / workbench 三类 scope（key 维度不单独出条目）；
 * - 每对象只出比值最大的 1 条；全局上限 20；稳定排序；只读、不通知、不建提案、不写库。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import {
  BUDGET_ANOMALY_RULE_NAMES,
  BUDGET_ANOMALY_THRESHOLDS,
  BUDGET_ERROR_MESSAGES,
  BUDGET_NOTES,
  BUDGET_TIMEZONE,
} from './copy.js';
import {
  buildRulesState,
  collectObjects,
  errorRateRule,
  nameFor,
  pickBetter,
  readAggregateLogRates,
  readScopeRows,
  resolveNames,
  sortAnomalies,
  spikeCandidates,
  type AnomalyItem,
  type Candidate,
  type ScopeObject,
} from './anomaly-rules.js';
import { readBudgetLogRetentionDays } from './settings.js';
import { anomalyWindowOf, budgetDaysOf, isoOf, type AnomalyWindow } from './windows.js';

interface EvaluatedObjects {
  objects: ScopeObject[];
  anomalies: AnomalyItem[];
  noBaselineCount: number;
  countersDays: number;
  retentionDays: number;
  requestOk: boolean;
  tokenOk: boolean;
  costOk: boolean;
  errorReason: string;
  errorEvaluated: boolean;
}

function evaluateObjects(db: PlatformDatabase, window: AnomalyWindow): EvaluatedObjects {
  const rows = readScopeRows(db, window);
  const objects = collectObjects(rows, window);
  const names = resolveNames(db, objects);
  const retentionDays = readBudgetLogRetentionDays(db);
  const rates = retentionDays >= window.days + 1 ? readAggregateLogRates(db, window) : new Map();
  const error = errorRateRule(objects, rates, names.aggregate, window, retentionDays);
  const byObject = new Map<string, Candidate>();
  let requestOk = false;
  let tokenOk = false;
  let costOk = false;
  for (const obj of objects) {
    const objName = nameFor(obj, names);
    const spike = spikeCandidates(obj, objName, window);
    requestOk = requestOk || obj.baseline.requests > 0;
    tokenOk = tokenOk || obj.baseline.tokens > 0;
    costOk = costOk || obj.baseline.cost > 0;
    let best: Candidate | undefined;
    for (const candidate of spike.candidates) best = pickBetter(best, candidate);
    const errCandidate = obj.scope === 'aggregate' ? error.candidates.get(obj.scopeId) : undefined;
    if (errCandidate) best = pickBetter(best, errCandidate);
    if (best) byObject.set(`${obj.scope}:${obj.scopeId}`, best);
  }
  const anomalies = sortAnomalies([...byObject.values()]).slice(
    0,
    BUDGET_ANOMALY_THRESHOLDS.maxAnomalies,
  );
  const noBaselineCount = objects.filter(
    (obj) => obj.baseline.requests === 0 && obj.baseline.tokens === 0 && obj.baseline.cost === 0,
  ).length;
  return {
    objects,
    anomalies,
    noBaselineCount,
    countersDays: new Set(rows.map((row) => row.period_key)).size,
    retentionDays,
    requestOk,
    tokenOk,
    costOk,
    errorReason: error.reason,
    errorEvaluated: error.evaluated,
  };
}

function anomalySummary(
  anomalies: AnomalyItem[],
  noBaselineCount: number,
  latencyMs: number,
): string {
  const count = (code: string) => anomalies.filter((item) => item.anomalyCode === code).length;
  return `异常探测：发现 ${anomalies.length} 项异常（请求数突增 ${count('request_spike')}、用量突增 ${count('token_spike')}、估算费用突增 ${count('cost_spike')}、错误率突增 ${count('error_rate_spike')}），数据不足对象 ${noBaselineCount} 个，耗时 ${latencyMs} 毫秒`;
}

function anomalyItemView(item: AnomalyItem): Record<string, unknown> {
  return {
    anomalyCode: item.anomalyCode,
    window: item.window,
    scope: item.scope,
    scopeId: item.scopeId,
    scopeName: item.scopeName,
    metric: item.metric,
    observed: item.observed,
    baselineAvg: item.baselineAvg,
    ratio: item.ratio,
    message: item.message,
  };
}

function buildAnomalyOutput(
  window: AnomalyWindow,
  evaluated: EvaluatedObjects,
  now: number,
  startedAt: number,
): Record<string, unknown> {
  const latencyMs = Math.max(0, Math.floor(now - startedAt));
  const notes: string[] = [
    BUDGET_NOTES.costEstimate,
    BUDGET_NOTES.workbenchUnpriced,
    BUDGET_NOTES.anomalyReadonly,
    BUDGET_NOTES.anomalyFixedThreshold,
    BUDGET_NOTES.anomalyKeyDim,
    BUDGET_NOTES.anomalyBaselineAbsorb,
    BUDGET_NOTES.anomalyLowFreq,
  ];
  if (evaluated.noBaselineCount > 0) notes.push(BUDGET_NOTES.countersNoBaseline);
  const errorState = {
    evaluated: evaluated.errorEvaluated,
    reason: evaluated.errorReason,
    candidates: new Map(),
  };
  return {
    ok: true,
    summary: anomalySummary(evaluated.anomalies, evaluated.noBaselineCount, latencyMs),
    checkedAt: isoOf(now),
    latencyMs,
    errors: [],
    notes,
    window: {
      days: window.days,
      baselineStartAt: isoOf(window.baselineStartMs),
      baselineEndAt: isoOf(window.baselineEndMs),
      timezone: BUDGET_TIMEZONE,
    },
    coverage: {
      countersDays: evaluated.countersDays,
      logRetentionDays: evaluated.retentionDays,
      noBaselineCount: evaluated.noBaselineCount,
    },
    hasAnomaly: evaluated.anomalies.length > 0,
    anomalies: evaluated.anomalies.map(anomalyItemView),
    thresholds: { ...BUDGET_ANOMALY_THRESHOLDS },
    rules: buildRulesState(evaluated.requestOk, evaluated.tokenOk, evaluated.costOk, errorState),
  };
}

function anomalyErrorOutput(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
  startedAt: number,
): Record<string, unknown> {
  const latencyMs = Math.max(0, Math.floor(now - startedAt));
  const window = anomalyWindowOf(now, budgetDaysOf(args.days));
  return {
    ok: false,
    summary: `异常探测：查询未完成，耗时 ${latencyMs} 毫秒`,
    checkedAt: isoOf(now),
    latencyMs,
    errors: [
      {
        step: 'counters',
        errorCode: 'internal_error',
        httpStatus: 500,
        message: BUDGET_ERROR_MESSAGES.internal_error,
      },
    ],
    notes: [BUDGET_NOTES.anomalyReadonly, BUDGET_NOTES.anomalyFixedThreshold],
    window: {
      days: window.days,
      baselineStartAt: isoOf(window.baselineStartMs),
      baselineEndAt: isoOf(window.baselineEndMs),
      timezone: BUDGET_TIMEZONE,
    },
    coverage: {
      countersDays: 0,
      logRetentionDays: readBudgetLogRetentionDays(db),
      noBaselineCount: 0,
    },
    hasAnomaly: false,
    anomalies: [],
    thresholds: { ...BUDGET_ANOMALY_THRESHOLDS },
    rules: BUDGET_ANOMALY_RULE_NAMES.map((rule) => ({
      rule,
      evaluated: false,
      reason: 'no_baseline',
    })),
  };
}

export function computeSpendAnomaly(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
  startedAt: number,
): Record<string, unknown> {
  const window = anomalyWindowOf(now, budgetDaysOf(args.days));
  try {
    const evaluated = evaluateObjects(db, window);
    return buildAnomalyOutput(window, evaluated, now, startedAt);
  } catch {
    return anomalyErrorOutput(db, args, now, startedAt);
  }
}

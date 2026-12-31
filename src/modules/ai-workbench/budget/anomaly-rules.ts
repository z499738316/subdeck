/*
 * 异常探测规则与聚合读取（Phase 4 批 4，01 §4.9-e）：阈值只来自 copy.ts 冻结常量。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { AI_PROBE_EXCLUDED_CONDITION } from '../../../shared/access-log-stats.js';
import {
  BUDGET_ANOMALY_MESSAGES,
  BUDGET_ANOMALY_RULE_NAMES,
  BUDGET_ANOMALY_SCOPE_ORDER,
  BUDGET_ANOMALY_THRESHOLDS,
  round2,
  round6,
} from './copy.js';
import { agentNames, aggregateNames, fallbackNameOf, modelDisplayNames } from './names.js';
import { isoOf, type AnomalyWindow } from './windows.js';

export type ScopeType = 'aggregate' | 'model' | 'workbench';
export type AnomalyCode = 'request_spike' | 'token_spike' | 'cost_spike' | 'error_rate_spike';
export type AnomalyWindowName = 'yesterday' | 'today';

export interface ScopeDayRow {
  scope_type: string;
  scope_id: number;
  period_key: string;
  requests: number;
  tokens: number;
  cost: number;
}

export interface ScopeObject {
  scope: ScopeType;
  scopeId: number;
  baseline: { requests: number; tokens: number; cost: number };
  yesterday: { requests: number; tokens: number; cost: number };
  today: { requests: number; tokens: number; cost: number };
}

export interface AnomalyItem {
  anomalyCode: AnomalyCode;
  window: AnomalyWindowName;
  scope: ScopeType;
  scopeId: number;
  scopeName: string;
  metric: string;
  observed: number;
  baselineAvg: number;
  ratio: number;
  message: string;
}

export interface Candidate extends AnomalyItem {
  ruleOrder: number;
}

export interface RuleState {
  rule: string;
  evaluated: boolean;
  reason: string;
}

export interface SpikeSummary {
  baselinePositive: boolean;
  candidates: Candidate[];
}

export interface ErrorRateSummary {
  evaluated: boolean;
  reason: string;
  candidates: Map<number, Candidate>;
}

function n(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function emptyMetric(): { requests: number; tokens: number; cost: number } {
  return { requests: 0, tokens: 0, cost: 0 };
}

export function readScopeRows(db: PlatformDatabase, window: AnomalyWindow): ScopeDayRow[] {
  const rows = db
    .prepare(
      `SELECT scope_type, scope_id, period_key,
              SUM(requests) AS requests, SUM(tokens_in + tokens_out) AS tokens,
              SUM(cost) AS cost
         FROM ai_usage_counters
        WHERE period_type = 'day' AND scope_type IN ('aggregate', 'model', 'workbench')
          AND period_key >= ? AND period_key <= ?
        GROUP BY scope_type, scope_id, period_key
        ORDER BY scope_type ASC, scope_id ASC, period_key ASC`,
    )
    .all(window.baselineStartKey, window.todayKey) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    scope_type: String(row.scope_type),
    scope_id: n(row.scope_id),
    period_key: String(row.period_key ?? ''),
    requests: n(row.requests),
    tokens: n(row.tokens),
    cost: n(row.cost),
  }));
}

export function collectObjects(rows: ScopeDayRow[], window: AnomalyWindow): ScopeObject[] {
  const map = new Map<string, ScopeObject>();
  for (const row of rows) {
    if (!['aggregate', 'model', 'workbench'].includes(row.scope_type)) continue;
    const key = `${row.scope_type}:${row.scope_id}`;
    const item =
      map.get(key) ??
      ({
        scope: row.scope_type as ScopeType,
        scopeId: row.scope_id,
        baseline: emptyMetric(),
        yesterday: emptyMetric(),
        today: emptyMetric(),
      } satisfies ScopeObject);
    const bucket =
      row.period_key === window.todayKey
        ? item.today
        : row.period_key === window.yesterdayKey
          ? item.yesterday
          : row.period_key >= window.baselineStartKey && row.period_key <= window.baselineEndKey
            ? item.baseline
            : null;
    if (bucket) {
      bucket.requests += row.requests;
      bucket.tokens += row.tokens;
      bucket.cost += row.cost;
    }
    map.set(key, item);
  }
  return [...map.values()].sort(
    (a, b) =>
      (BUDGET_ANOMALY_SCOPE_ORDER[a.scope] ?? 9) - (BUDGET_ANOMALY_SCOPE_ORDER[b.scope] ?? 9) ||
      a.scopeId - b.scopeId,
  );
}

interface AggregateRate {
  baselineRequests: number;
  baselineErrors: number;
  yesterdayRequests: number;
  yesterdayErrors: number;
}

export function readAggregateLogRates(
  db: PlatformDatabase,
  window: AnomalyWindow,
): Map<number, AggregateRate> {
  const rows = db
    .prepare(
      `SELECT target_id,
              CASE WHEN created_at >= ? THEN 'yesterday' ELSE 'baseline' END AS bucket,
              COUNT(*) AS requests,
              COALESCE(SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END), 0) AS errors
         FROM access_logs
        WHERE kind = 'ai' AND created_at >= ? AND created_at < ?
          AND target_type = 'aggregate' AND target_id IS NOT NULL
          AND ${AI_PROBE_EXCLUDED_CONDITION}
        GROUP BY target_id, bucket`,
    )
    .all(
      isoOf(window.yesterdayStartMs),
      isoOf(window.baselineStartMs),
      isoOf(window.todayStartMs),
    ) as Array<Record<string, unknown>>;
  const out = new Map<number, AggregateRate>();
  for (const row of rows) {
    const id = n(row.target_id);
    const item = out.get(id) ?? {
      baselineRequests: 0,
      baselineErrors: 0,
      yesterdayRequests: 0,
      yesterdayErrors: 0,
    };
    if (row.bucket === 'yesterday') {
      item.yesterdayRequests += n(row.requests);
      item.yesterdayErrors += n(row.errors);
    } else {
      item.baselineRequests += n(row.requests);
      item.baselineErrors += n(row.errors);
    }
    out.set(id, item);
  }
  return out;
}

export const SPIKE_METRICS: ReadonlyArray<{
  code: AnomalyCode;
  metric: 'requests' | 'tokens' | 'cost';
  threshold: number;
}> = [
  { code: 'request_spike', metric: 'requests', threshold: BUDGET_ANOMALY_THRESHOLDS.minRequests },
  { code: 'token_spike', metric: 'tokens', threshold: BUDGET_ANOMALY_THRESHOLDS.minTokens },
  { code: 'cost_spike', metric: 'cost', threshold: BUDGET_ANOMALY_THRESHOLDS.minCost },
];

function roundMetric(metric: string, value: number): number {
  return metric === 'cost' ? round6(value) : round2(value);
}

export function spikeCandidates(
  obj: ScopeObject,
  objName: string,
  window: AnomalyWindow,
): SpikeSummary {
  let baselinePositive = false;
  const candidates: Candidate[] = [];
  for (const spec of SPIKE_METRICS) {
    const baselineSum = obj.baseline[spec.metric];
    if (baselineSum <= 0) continue;
    baselinePositive = true;
    const baselineAvg = baselineSum / window.days;
    for (const windowName of ['yesterday', 'today'] as const) {
      const observed = (windowName === 'yesterday' ? obj.yesterday : obj.today)[spec.metric];
      const rawRatio = baselineAvg > 0 ? observed / baselineAvg : 0;
      if (observed >= spec.threshold && rawRatio >= BUDGET_ANOMALY_THRESHOLDS.ratio) {
        candidates.push({
          anomalyCode: spec.code,
          window: windowName,
          scope: obj.scope,
          scopeId: obj.scopeId,
          scopeName: objName,
          metric: spec.metric,
          observed: roundMetric(spec.metric, observed),
          baselineAvg: roundMetric(spec.metric, baselineAvg),
          ratio: round2(rawRatio),
          message: BUDGET_ANOMALY_MESSAGES[spec.code] ?? '',
          ruleOrder: BUDGET_ANOMALY_RULE_NAMES.indexOf(spec.code),
        });
      }
    }
  }
  return { baselinePositive, candidates };
}

export function errorRateRule(
  objects: ScopeObject[],
  rates: Map<number, AggregateRate>,
  names: Map<number, string>,
  window: AnomalyWindow,
  retentionDays: number,
): ErrorRateSummary {
  if (retentionDays < window.days + 1) {
    return { evaluated: false, reason: 'retention', candidates: new Map() };
  }
  let anyData = false;
  const candidates = new Map<number, Candidate>();
  for (const obj of objects) {
    if (obj.scope !== 'aggregate') continue;
    const rate = rates.get(obj.scopeId);
    if (!rate) continue;
    if (rate.baselineRequests > 0 || rate.yesterdayRequests > 0) anyData = true;
    const baselineAvg =
      rate.baselineRequests > 0 ? (rate.baselineErrors / rate.baselineRequests) * 100 : 0;
    const observed =
      rate.yesterdayRequests > 0 ? (rate.yesterdayErrors / rate.yesterdayRequests) * 100 : 0;
    if (baselineAvg <= 0) continue;
    if (rate.yesterdayRequests < BUDGET_ANOMALY_THRESHOLDS.minRequestsForErrorRate) continue;
    if (observed < BUDGET_ANOMALY_THRESHOLDS.minErrorRate) continue;
    const rawRatio = observed / baselineAvg;
    if (rawRatio < BUDGET_ANOMALY_THRESHOLDS.errorRateRatio) continue;
    candidates.set(obj.scopeId, {
      anomalyCode: 'error_rate_spike',
      window: 'yesterday',
      scope: obj.scope,
      scopeId: obj.scopeId,
      scopeName: names.get(obj.scopeId) || fallbackNameOf(obj.scopeId),
      metric: 'errorRate',
      observed: round2(observed),
      baselineAvg: round2(baselineAvg),
      ratio: round2(rawRatio),
      message: BUDGET_ANOMALY_MESSAGES.error_rate_spike ?? '',
      ruleOrder: BUDGET_ANOMALY_RULE_NAMES.indexOf('error_rate_spike'),
    });
  }
  if (!anyData) return { evaluated: false, reason: 'no_baseline', candidates };
  return { evaluated: true, reason: 'ok', candidates };
}

export function pickBetter(current: Candidate | undefined, next: Candidate): Candidate {
  if (!current) return next;
  if (next.ratio !== current.ratio) return next.ratio > current.ratio ? next : current;
  const windowOrder = (value: AnomalyWindowName) => (value === 'yesterday' ? 0 : 1);
  if (windowOrder(next.window) !== windowOrder(current.window)) {
    return windowOrder(next.window) < windowOrder(current.window) ? next : current;
  }
  return next.ruleOrder < current.ruleOrder ? next : current;
}

export function sortAnomalies(items: AnomalyItem[]): AnomalyItem[] {
  return items.sort(
    (a, b) =>
      b.ratio - a.ratio ||
      (a.window === b.window ? 0 : a.window === 'yesterday' ? -1 : 1) ||
      (BUDGET_ANOMALY_SCOPE_ORDER[a.scope] ?? 9) - (BUDGET_ANOMALY_SCOPE_ORDER[b.scope] ?? 9) ||
      a.scopeId - b.scopeId,
  );
}

export function resolveNames(
  db: PlatformDatabase,
  objects: ScopeObject[],
): { aggregate: Map<number, string>; model: Map<number, string>; workbench: Map<number, string> } {
  const ids = (scope: ScopeType) =>
    objects.filter((obj) => obj.scope === scope).map((obj) => obj.scopeId);
  return {
    aggregate: aggregateNames(db, ids('aggregate')),
    model: modelDisplayNames(db, ids('model')),
    workbench: agentNames(db, ids('workbench')),
  };
}

export function nameFor(
  obj: ScopeObject,
  names: {
    aggregate: Map<number, string>;
    model: Map<number, string>;
    workbench: Map<number, string>;
  },
): string {
  return names[obj.scope].get(obj.scopeId) || fallbackNameOf(obj.scopeId);
}

export function buildRulesState(
  requestOk: boolean,
  tokenOk: boolean,
  costOk: boolean,
  error: ErrorRateSummary,
): RuleState[] {
  return [
    { rule: 'request_spike', evaluated: requestOk, reason: requestOk ? 'ok' : 'no_baseline' },
    { rule: 'token_spike', evaluated: tokenOk, reason: tokenOk ? 'ok' : 'no_baseline' },
    { rule: 'cost_spike', evaluated: costOk, reason: costOk ? 'ok' : 'no_baseline' },
    { rule: 'error_rate_spike', evaluated: error.evaluated, reason: error.reason },
  ];
}

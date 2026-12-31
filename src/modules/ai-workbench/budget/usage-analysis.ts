/*
 * analyze_ai_usage 只读计算（Phase 4 批 4，01 §4.9-d / §4.9-f）：
 * - 窗口 [T−days, T−1] 完整北京时间自然日（不含今日）；趋势只列有数据的天、不补零；
 * - 总览 = 网关 aggregate 维度 + workbench 维度（未过滤）；按聚合过滤时只统计该聚合，
 *   模型构成限定为其配置引用的资源（不重复叠加，详见 03）；
 * - 建议为固定码 + 固定文案（最多 8 条，按固定顺序，不自动提案）；
 * - 只读本地库显式列，零写入、零出站、不读密钥名称 / 掩码 / 编号与角色提示词。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import {
  BUDGET_COST_NOTE,
  BUDGET_ERROR_MESSAGES,
  BUDGET_NOTES,
  BUDGET_TIMEZONE,
  round6,
} from './copy.js';
import { readCallQuality, type CallQuality } from './quality.js';
import { aggregateResourceIds, parseConfigObject } from './routing.js';
import { readBudgetLogRetentionDays } from './settings.js';
import { readBudgetSnapshot, type BudgetSnapshot } from './snapshot.js';
import { buildRecommendations } from './usage-recommend.js';
import {
  countersDaysOf,
  emptySums,
  readByAggregate,
  readByModel,
  readByRole,
  readTrend,
  sumScope,
  type Sums,
} from './usage-read.js';
import { analyzeWindowOf, budgetDaysOf, isoOf, type AnalyzeWindow } from './windows.js';

function attachQualityNotes(notes: string[], quality: CallQuality): void {
  notes.push(BUDGET_NOTES.qualityLogs);
  if (quality.retentionPartial) notes.push(BUDGET_NOTES.retentionPartial);
  if (quality.qualitySource === 'none') notes.push(BUDGET_NOTES.qualityNone);
}

function analyzeSummary(
  days: number,
  overview: Sums,
  recCount: number,
  latencyMs: number,
  failed: string | null,
): string {
  if (failed === 'target') return `用量分析：目标不可用，耗时 ${latencyMs} 毫秒`;
  if (failed) return `用量分析：查询未完成，耗时 ${latencyMs} 毫秒`;
  return `用量分析：窗口 ${days} 天，请求 ${overview.requests} 次，估算费用 ${round6(overview.cost)}（非账单），建议 ${recCount} 条，耗时 ${latencyMs} 毫秒`;
}

function resolutionError(
  db: PlatformDatabase,
  window: AnalyzeWindow,
  now: number,
  startedAt: number,
  code: 'target_not_found' | 'target_kind_mismatch',
): Record<string, unknown> {
  const latencyMs = Math.max(0, Math.floor(now - startedAt));
  const retentionDays = readBudgetLogRetentionDays(db);
  const message = BUDGET_ERROR_MESSAGES[code];
  return {
    ok: false,
    summary: analyzeSummary(window.days, emptySums(), 0, latencyMs, 'target'),
    checkedAt: isoOf(now),
    latencyMs,
    errors: [{ step: 'window', errorCode: code, httpStatus: 200, message }],
    notes: [
      BUDGET_NOTES.costEstimate,
      BUDGET_NOTES.workbenchUnpriced,
      BUDGET_NOTES.filteredRoleEmpty,
    ],
    window: {
      days: window.days,
      startAt: isoOf(window.startMs),
      endAt: isoOf(window.endMs),
      timezone: BUDGET_TIMEZONE,
    },
    coverage: { countersDays: 0, logRetentionDays: retentionDays, notes: [] },
    overview: {
      requests: 0,
      billableRequests: 0,
      tokensIn: 0,
      tokensOut: 0,
      cost: 0,
      costUnknownRequests: 0,
      estimatedRequests: 0,
    },
    costNote: BUDGET_COST_NOTE,
    trend: [],
    byModel: [],
    byAggregate: [],
    byRole: [],
    quality: {
      qualitySource: 'none',
      successRate: null,
      errorRate: null,
      latencyAvgMs: null,
      latencyP95Ms: null,
      retryShare: null,
      estimatedShare: null,
      errorCategories: [],
    },
    recommendations: [],
  };
}

function emptyQuality(): CallQuality {
  return {
    qualitySource: 'none',
    successRate: null,
    errorRate: null,
    latencyAvgMs: null,
    latencyP95Ms: null,
    retryShare: null,
    estimatedShare: null,
    errorCategories: [],
    requests: 0,
    errors: 0,
    latencyTruncated: false,
    retentionPartial: false,
    logWindowStartMs: 0,
    logWindowEndMs: 0,
  };
}

interface AnalysisParts {
  overview: Sums;
  trend: ReturnType<typeof readTrend>;
  aggComp: ReturnType<typeof readByAggregate>;
  byModel: ReturnType<typeof readByModel>;
  byRole: ReturnType<typeof readByRole>;
  countersDays: number;
  quality: CallQuality;
  errors: Array<Record<string, unknown>>;
  snapshot: BudgetSnapshot | null;
}

function readQualitySafe(
  db: PlatformDatabase,
  window: AnalyzeWindow,
  now: number,
  errors: Array<Record<string, unknown>>,
): CallQuality {
  try {
    return readCallQuality(db, window.startMs, window.endMs, now);
  } catch {
    errors.push({
      step: 'logs',
      errorCode: 'internal_error',
      httpStatus: 500,
      message: BUDGET_ERROR_MESSAGES.internal_error,
    });
    return emptyQuality();
  }
}

function readSnapshotSafe(
  db: PlatformDatabase,
  now: number,
  errors: Array<Record<string, unknown>>,
): BudgetSnapshot | null {
  try {
    return readBudgetSnapshot(db, now);
  } catch {
    errors.push({
      step: 'budget',
      errorCode: 'internal_error',
      httpStatus: 500,
      message: BUDGET_ERROR_MESSAGES.internal_error,
    });
    return null;
  }
}

function computeParts(
  db: PlatformDatabase,
  window: AnalyzeWindow,
  aggregateId: number | undefined,
  resourceIds: number[] | null,
  now: number,
): AnalysisParts {
  const errors: Array<Record<string, unknown>> = [];
  const aggregateSums = sumScope(db, 'aggregate', window, aggregateId);
  const workbenchSums = aggregateId === undefined ? sumScope(db, 'workbench', window) : emptySums();
  const overview: Sums = {
    requests: aggregateSums.requests + workbenchSums.requests,
    billableRequests: aggregateSums.billableRequests + workbenchSums.billableRequests,
    tokensIn: aggregateSums.tokensIn + workbenchSums.tokensIn,
    tokensOut: aggregateSums.tokensOut + workbenchSums.tokensOut,
    cost: round6(aggregateSums.cost + workbenchSums.cost),
    costUnknown: aggregateSums.costUnknown + workbenchSums.costUnknown,
    estimatedRequests: aggregateSums.estimatedRequests + workbenchSums.estimatedRequests,
  };
  return {
    overview,
    trend: readTrend(db, window, aggregateId),
    aggComp: readByAggregate(db, window, aggregateId),
    byModel: readByModel(db, window, resourceIds),
    byRole: readByRole(db, window, aggregateId !== undefined),
    countersDays: countersDaysOf(db, window, aggregateId),
    quality: readQualitySafe(db, window, now, errors),
    errors,
    snapshot: readSnapshotSafe(db, now, errors),
  };
}

function buildNotes(
  aggregateId: number | undefined,
  parts: AnalysisParts,
  coverageNotes: string[],
): string[] {
  const notes: string[] = [
    BUDGET_NOTES.costEstimate,
    BUDGET_NOTES.workbenchUnpriced,
    BUDGET_NOTES.trendNoZero,
  ];
  attachQualityNotes(notes, parts.quality);
  notes.push(BUDGET_NOTES.recommendOnly);
  if (aggregateId !== undefined) notes.push(BUDGET_NOTES.filteredRoleEmpty);
  if (parts.overview.requests === 0 && parts.errors.length === 0)
    notes.push(BUDGET_NOTES.emptyWindow);
  if (parts.quality.retentionPartial) coverageNotes.push(BUDGET_NOTES.retentionPartial);
  if (parts.quality.qualitySource === 'none' && parts.errors.length === 0) {
    coverageNotes.push(BUDGET_NOTES.qualityNone);
  }
  return notes;
}

interface TargetResolution {
  error?: Record<string, unknown>;
  aggregateId?: number;
  resourceIds: number[] | null;
}

function resolveTarget(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  window: AnalyzeWindow,
  now: number,
  startedAt: number,
): TargetResolution {
  if (args.aggregateId === undefined) return { resourceIds: null };
  const aggregateId = Number(args.aggregateId);
  const row = db
    .prepare('SELECT id, kind, hidden, config FROM aggregates WHERE id = ?')
    .get(aggregateId) as { kind?: unknown; hidden?: unknown; config?: unknown } | undefined;
  if (!row || Number(row.hidden) === 1) {
    return {
      error: resolutionError(db, window, now, startedAt, 'target_not_found'),
      resourceIds: null,
    };
  }
  if (String(row.kind) !== 'ai') {
    return {
      error: resolutionError(db, window, now, startedAt, 'target_kind_mismatch'),
      resourceIds: null,
    };
  }
  return { aggregateId, resourceIds: aggregateResourceIds(parseConfigObject(row.config)) };
}

interface AnalysisEnvelopeInput {
  db: PlatformDatabase;
  days: number;
  window: AnalyzeWindow;
  now: number;
  startedAt: number;
  parts: AnalysisParts;
  recommendations: Array<{ recommendationCode: string; message: string }>;
  notes: string[];
  coverageNotes: string[];
}

function buildAnalysisOutput(input: AnalysisEnvelopeInput): Record<string, unknown> {
  const { db, days, window, now, startedAt, parts, recommendations, notes, coverageNotes } = input;
  const latencyMs = Math.max(0, Math.floor(now - startedAt));
  const failedKind = parts.errors.length === 0 ? null : 'internal';
  const o = parts.overview;
  const q = parts.quality;
  return {
    ok: parts.errors.length === 0,
    summary: analyzeSummary(days, o, recommendations.length, latencyMs, failedKind),
    checkedAt: isoOf(now),
    latencyMs,
    errors: parts.errors,
    notes,
    window: {
      days,
      startAt: isoOf(window.startMs),
      endAt: isoOf(window.endMs),
      timezone: BUDGET_TIMEZONE,
    },
    coverage: {
      countersDays: parts.countersDays,
      logRetentionDays: readBudgetLogRetentionDays(db),
      notes: coverageNotes,
    },
    overview: {
      requests: o.requests,
      billableRequests: o.billableRequests,
      tokensIn: o.tokensIn,
      tokensOut: o.tokensOut,
      cost: o.cost,
      costUnknownRequests: o.costUnknown,
      estimatedRequests: o.estimatedRequests,
    },
    costNote: BUDGET_COST_NOTE,
    trend: parts.trend,
    byModel: parts.byModel,
    byAggregate: parts.aggComp.items,
    byRole: parts.byRole,
    quality: {
      qualitySource: q.qualitySource,
      successRate: q.successRate,
      errorRate: q.errorRate,
      latencyAvgMs: q.latencyAvgMs,
      latencyP95Ms: q.latencyP95Ms,
      retryShare: q.retryShare,
      estimatedShare: q.estimatedShare,
      errorCategories: q.errorCategories,
    },
    recommendations,
  };
}

export function computeUsageAnalysis(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
  startedAt: number,
): Record<string, unknown> {
  const days = budgetDaysOf(args.days);
  const window = analyzeWindowOf(now, days);
  const target = resolveTarget(db, args, window, now, startedAt);
  if (target.error) return target.error;
  const parts = computeParts(db, window, target.aggregateId, target.resourceIds, now);
  const recommendations = buildRecommendations({
    filtered: target.aggregateId !== undefined,
    ...(target.aggregateId !== undefined ? { aggregateId: target.aggregateId } : {}),
    overview: parts.overview,
    byModel: parts.byModel,
    byAggregate: parts.aggComp.items,
    aggregateCosts: parts.aggComp.costs,
    byRole: parts.byRole,
    quality: parts.quality,
    snapshot: parts.snapshot,
  });
  const coverageNotes: string[] = [];
  const notes = buildNotes(target.aggregateId, parts, coverageNotes);
  return buildAnalysisOutput({
    db,
    days,
    window,
    now,
    startedAt,
    parts,
    recommendations,
    notes,
    coverageNotes,
  });
}

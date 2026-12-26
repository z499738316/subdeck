/* AI 用量报表（参数化 3.0 db；GET 只读，不做 13 个月懒清理）。 */
import {
  budgetHasConfig,
  budgetIsActive,
  budgetPeriodRange,
  evaluateBudgetUsage,
  normalizeAiBudget,
  parseAiBudget,
} from '../../../shared/ai/budget-config.js';
import { logMaskFromHint } from '../../../shared/ai/attribution.js';
import { computeBudgetPrediction } from '../../../shared/ai/budget-forecast.js';
import {
  aiBillingScopeForRow,
  aiEffectivePricingForRow,
  aiModelRows,
} from '../../../shared/ai/models.js';
import { aiDefaultBillingUnit } from '../../../shared/ai/protocol/index.js';
import { AI_USAGE_SCOPES, isAiUsageScope } from '../../../shared/ai/usage-scopes.js';
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination } from '../../b3b/service.js';
import { aiView } from '../../b3b/service.js';
import { readAiBudgetEnforcement } from '../settings.js';
import { listResourceRowsByKind } from '../repository.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';
import type { B3cResourceRow } from '../repository.js';

/** 用量报表查询参数（GET 只读，宽度输入由 readPagination/白名单兜底）。 */
export type UsageQuery = {
  scope?: unknown;
  period?: unknown;
  page?: unknown;
  pageSize?: unknown;
};

type BudgetValue = ReturnType<typeof normalizeAiBudget>['value'];
/**
 * 报表行 union（契约 AiUsageItem 三族形状）：
 * - 预算族（aggregate/model/key）：全字段；
 * - 工作台族（workbench，批次 4）：只含角色名与数值（inputTokens/outputTokens/requests），
 *   cost=null 语义「未定价」（沿用全局三键配置，无定价行，01 §4.3）；
 *   不带密钥与聚合字段——键不存在而非空串（T20-03）；无预算与限额字段。
 */
type ReportItem = {
  scope: string;
  scopeId: number;
  name: string;
  period: string;
  periodKey: string;
  resetAt: string;
  inputTokens?: number;
  outputTokens?: number;
  cost?: number | null;
  enabled?: boolean;
  active?: boolean;
  hardAction?: string;
  softPercent?: number;
  limits?: { tokens: number | null; cost: number | null };
  tokenBudgetApplicable?: boolean;
  tokensIn?: number;
  tokensOut?: number;
  tokens?: number;
  requests?: number;
  billableRequests?: number;
  characters?: number;
  audioSeconds?: number;
  images?: number;
  videoSeconds?: number;
  estimatedRequests?: number;
  costUnknown?: number;
  percent?: number | null;
  status?: string;
  lastAlertAt?: string;
  prediction?: ReturnType<typeof computeBudgetPrediction>;
  aggregateId?: number;
  aggregateName?: string;
  keyId?: number;
  keyName?: string;
  keyMask?: string;
  keyEnabled?: boolean;
};

type ReportMeta = {
  scope: string;
  period: string;
  periodKey: string;
  resetAt: string;
  enforcement: boolean;
  /** 当前周期工作台 token 合计（输入+输出），与 scope 无关（全部范围口径）。 */
  workbenchTokens: number;
};

export type UsageReportPage = {
  items: ReportItem[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
  meta: ReportMeta;
};

export interface AiUsageReportFn {
  (query?: UsageQuery): UsageReportPage;
  all(query?: UsageQuery): ReportItem[];
}

/** ai_usage_counters 行（SELECT *，列由 schema 保证存在；数值列继续 Number() 归一）。 */
interface AiUsageCounterRow extends SqlRow {
  tokens_in: number | null;
  tokens_out: number | null;
  requests: number | null;
  billable_requests: number | null;
  cost: number | null;
  cost_unknown: number | null;
  characters: number | null;
  audio_seconds: number | null;
  images: number | null;
  video_seconds: number | null;
  estimated_requests: number | null;
  soft_alert_at: string | null;
  hard_alert_at: string | null;
  updated_at: string | null;
}

/** aggregates（kind='ai'）行。 */
interface AiAggregateRow extends SqlRow {
  id: number;
  name: string;
  config: string | null;
}

interface KeyReportMeta {
  aggregateId: number;
  aggregateName: string;
  keyId: number;
  keyName: string;
  keyMask: string;
  keyEnabled: boolean;
}

interface ConfiguredItem {
  scopeType: string;
  scopeId: number;
  name: string;
  budget: BudgetValue;
  tokenBudget: boolean;
  keyMeta?: KeyReportMeta;
}

interface AiKeyRow extends SqlRow {
  id: number;
  aggregate_id: number;
  name: string;
  enabled: number;
  budget_json: string | null;
  key_hint: string | null;
  aggregate_name: string | null;
}

interface TokenBudgetResource {
  ai?: { modelType?: string; models?: unknown; model?: unknown } | null;
}

function finiteNonNegative(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function usageFromRow(row: AiUsageCounterRow | null | undefined) {
  const tokensIn = finiteNonNegative(row?.tokens_in);
  const tokensOut = finiteNonNegative(row?.tokens_out);
  return {
    tokensIn,
    tokensOut,
    tokens: tokensIn + tokensOut,
    requests: finiteNonNegative(row?.requests),
    billableRequests: finiteNonNegative(row?.billable_requests),
    cost: finiteNonNegative(row?.cost),
    costUnknown: finiteNonNegative(row?.cost_unknown),
    characters: finiteNonNegative(row?.characters),
    audioSeconds: finiteNonNegative(row?.audio_seconds),
    images: finiteNonNegative(row?.images),
    videoSeconds: finiteNonNegative(row?.video_seconds),
    estimatedRequests: finiteNonNegative(row?.estimated_requests),
    softAlertAt: row?.soft_alert_at || '',
    hardAlertAt: row?.hard_alert_at || '',
    updatedAt: row?.updated_at || '',
  };
}

function counterRow(
  db: PlatformDatabase,
  scopeType: string,
  scopeId: number,
  periodType: string,
  periodKey: string,
): AiUsageCounterRow | undefined {
  return db
    .prepare(
      `SELECT * FROM ai_usage_counters
       WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?`,
    )
    .get(String(scopeType), Number(scopeId), String(periodType), String(periodKey)) as
    AiUsageCounterRow | undefined;
}

/** 与旧 tokenBudgetAppliesToModel 同语义；resource 为 aiView 投影。 */
function tokenBudgetAppliesToModel(
  resource: TokenBudgetResource,
  model = '',
  row: ReturnType<typeof aiModelRows>[number] | null = null,
): boolean {
  const ai = resource?.ai || {};
  const name = String(model ?? '').trim();
  const target =
    row ||
    (name
      ? aiModelRows(ai).find((item) => item.mappings.includes(name) || item.model === name)
      : null) ||
    null;
  const modelType = target ? target.effectiveType : ai.modelType || 'chat';
  if (modelType === 'chat') return true;
  const pricing = target ? aiEffectivePricingForRow(ai, target) : null;
  if (pricing?.configured) {
    if (pricing.mode === 'per_request' || pricing.mode === 'expression') return false;
    if (pricing.mode === 'per_unit') {
      return aiBillingScopeForRow(ai, target).unit === 'tokens';
    }
  }
  return aiDefaultBillingUnit(modelType) === 'tokens';
}

function configuredAggregates(db: PlatformDatabase): ConfiguredItem[] {
  const rows = db
    .prepare("SELECT id, name, config FROM aggregates WHERE kind = 'ai' ORDER BY id ASC")
    .all() as AiAggregateRow[];
  const list: ConfiguredItem[] = [];
  for (const row of rows) {
    let config;
    try {
      config = JSON.parse(row.config || '{}') || {};
    } catch {
      config = {};
    }
    const budget = normalizeAiBudget(config.budget || {}, { strict: false }).value;
    if (budgetHasConfig(budget)) {
      list.push({
        scopeType: 'aggregate',
        scopeId: Number(row.id),
        name: row.name,
        budget,
        tokenBudget: true,
      });
    }
  }
  return list;
}

/** aiView 结果在 filter 后必有预算配置（budgetHasConfig 对 null/undefined 为 false）。 */
type ConfiguredModelEntry = {
  row: B3cResourceRow;
  view: NonNullable<ReturnType<typeof aiView>> & { budget: BudgetValue };
};

function hasConfiguredBudget(entry: {
  row: B3cResourceRow;
  view: ReturnType<typeof aiView>;
}): entry is ConfiguredModelEntry {
  return Boolean(entry.view && budgetHasConfig(entry.view.budget));
}

function configuredModels(db: PlatformDatabase): ConfiguredItem[] {
  return listResourceRowsByKind(db, 'ai_model')
    .map((row) => ({ row, view: aiView(row, { hasKey: false }) }))
    .filter(hasConfiguredBudget)
    .map(({ row, view }) => ({
      scopeType: 'model',
      scopeId: Number(row.id),
      name: row.name,
      budget: view.budget,
      tokenBudget: tokenBudgetAppliesToModel({ ai: view }, '', null),
    }));
}

function configuredKeys(db: PlatformDatabase): ConfiguredItem[] {
  const rows = db
    .prepare(
      `SELECT k.id, k.aggregate_id, k.name, k.enabled, k.budget_json, k.key_hint,
              a.name AS aggregate_name
         FROM aggregate_access_keys k
         JOIN aggregates a ON a.id = k.aggregate_id AND a.kind = 'ai'
        WHERE k.budget_json IS NOT NULL AND k.budget_json <> ''
        ORDER BY k.id`,
    )
    .all() as unknown as AiKeyRow[];
  const list: ConfiguredItem[] = [];
  for (const row of rows) {
    const budget = parseAiBudget(row.budget_json);
    if (!budgetHasConfig(budget)) continue;
    const keyId = Number(row.id);
    const keyName = String(row.name || '');
    list.push({
      scopeType: 'key',
      scopeId: keyId,
      name: keyName,
      budget,
      tokenBudget: true,
      keyMeta: {
        aggregateId: Number(row.aggregate_id),
        aggregateName: String(row.aggregate_name || ''),
        keyId,
        keyName,
        keyMask: logMaskFromHint(row.key_hint),
        keyEnabled: Boolean(row.enabled),
      },
    });
  }
  return list;
}

function reportLimits(
  item: ConfiguredItem,
  periodType: string,
): { tokens: number | null; cost: number | null } {
  if (periodType === 'month') {
    return {
      tokens: item.tokenBudget ? item.budget.monthlyTokens : null,
      cost: item.budget.monthlyCost,
    };
  }
  return { tokens: item.tokenBudget ? item.budget.dailyTokens : null, cost: item.budget.dailyCost };
}

function reportItem(
  db: PlatformDatabase,
  item: ConfiguredItem,
  periodType: string,
  now: number,
  enforcement: boolean,
): ReportItem {
  const range = budgetPeriodRange(periodType, now);
  const usage = usageFromRow(counterRow(db, item.scopeType, item.scopeId, periodType, range.key));
  const evaluated = evaluateBudgetUsage(
    item.budget,
    { ...usage, periodType },
    { enforcement, tokenBudget: item.tokenBudget },
  );
  const lastAlertAt = [usage.softAlertAt, usage.hardAlertAt].filter(Boolean).sort().pop() || '';
  const prediction = computeBudgetPrediction({
    budget: item.budget,
    usage: { tokens: usage.tokens, cost: usage.cost },
    periodType,
    tokenBudget: item.tokenBudget,
    range,
    now,
  });
  return {
    scope: item.scopeType,
    scopeId: item.scopeId,
    name: item.name,
    period: periodType,
    periodKey: range.key,
    resetAt: new Date(range.resetAtMs).toISOString(),
    enabled: Boolean(item.budget.enabled),
    active: budgetIsActive(item.budget),
    hardAction: item.budget.hardAction,
    softPercent: item.budget.softPercent,
    limits: reportLimits(item, periodType),
    tokenBudgetApplicable: Boolean(item.tokenBudget),
    tokensIn: usage.tokensIn,
    tokensOut: usage.tokensOut,
    tokens: usage.tokens,
    requests: usage.requests,
    billableRequests: usage.billableRequests,
    characters: usage.characters,
    audioSeconds: usage.audioSeconds,
    images: usage.images,
    videoSeconds: usage.videoSeconds,
    estimatedRequests: usage.estimatedRequests,
    cost: usage.cost,
    costUnknown: usage.costUnknown,
    percent: evaluated.percent,
    status: evaluated.status,
    lastAlertAt,
    prediction,
    ...(item.keyMeta || {}),
  };
}

/** 工作台聚合行：ai_usage_counters（scope_type='workbench'）LEFT JOIN 角色名。 */
interface WorkbenchReportRow extends AiUsageCounterRow {
  scope_id: number;
  agent_name: string | null;
}

/** workbench 行投影入参：计数行 + 当期周期键（resetAt 与预算族同一口径）。 */
interface WorkbenchRowInput {
  rows: WorkbenchReportRow[];
  periodType: string;
  resetAtMs: number;
}

/**
 * 工作台范围聚合行（批次 4，01 §4.3）：只列本周期有计数器的角色；
 * 角色已删除时名称回退为 `#<角色编号>`；行内只有角色名与数值，
 * cost 恒为 null（未定价），不带密钥/聚合/预算字段。
 */
function workbenchRows({ rows, periodType, resetAtMs }: WorkbenchRowInput): ReportItem[] {
  return rows.map((row) => {
    const usage = usageFromRow(row);
    return {
      scope: 'workbench',
      scopeId: Number(row.scope_id),
      name: String(row.agent_name || `#${Number(row.scope_id)}`),
      period: periodType,
      periodKey: String(row.period_key),
      resetAt: new Date(resetAtMs).toISOString(),
      inputTokens: usage.tokensIn,
      outputTokens: usage.tokensOut,
      requests: usage.requests,
      cost: null,
    };
  });
}

/** 当前周期工作台 token 合计（输入+输出）：meta.workbenchTokens（全部范围口径）。 */
function workbenchTokensOf(db: PlatformDatabase, periodType: string, rangeKey: string): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(tokens_in + tokens_out), 0) AS total
         FROM ai_usage_counters
        WHERE scope_type = 'workbench' AND period_type = ? AND period_key = ?`,
    )
    .get(String(periodType), String(rangeKey)) as { total?: unknown };
  return finiteNonNegative(row?.total);
}

/**
 * 全量报表（导出用）：不分页，保持与分页响应同一排序与口径。
 * scope fail-closed：未知值一律 422（T20-01，删除旧三元回落——未知值静默按
 * aggregate 出数曾让导出与页面口径脱节）。
 */
function buildReport(
  db: PlatformDatabase,
  query: UsageQuery,
  now: number,
): { items: ReportItem[]; meta: ReportMeta } {
  if (query.scope !== undefined && !isAiUsageScope(query.scope)) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'query.scope', message: `scope 仅支持 ${AI_USAGE_SCOPES.join('、')}` }],
    });
  }
  const scopeType = query.scope === undefined ? 'aggregate' : String(query.scope);
  const periodType = query.period === 'month' ? 'month' : 'day';
  const enforcement = readAiBudgetEnforcement(db);
  const range = budgetPeriodRange(periodType, now);
  let items: ReportItem[];
  if (scopeType === 'workbench') {
    const rows = db
      .prepare(
        `SELECT c.*, a.name AS agent_name
           FROM ai_usage_counters c
           LEFT JOIN ai_workbench_agents a ON a.id = c.scope_id
          WHERE c.scope_type = 'workbench' AND c.period_type = ? AND c.period_key = ?`,
      )
      .all(String(periodType), String(range.key)) as WorkbenchReportRow[];
    items = workbenchRows({ rows, periodType, resetAtMs: range.resetAtMs });
  } else {
    const list =
      scopeType === 'model'
        ? configuredModels(db)
        : scopeType === 'key'
          ? configuredKeys(db)
          : configuredAggregates(db);
    items = list.map((item) => reportItem(db, item, periodType, now, enforcement));
  }
  items.sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1) || a.name.localeCompare(b.name));
  return {
    items,
    meta: {
      scope: scopeType,
      period: periodType,
      periodKey: range.key,
      resetAt: new Date(range.resetAtMs).toISOString(),
      enforcement,
      workbenchTokens: workbenchTokensOf(db, periodType, range.key),
    },
  };
}

export function createAiUsageService({
  db,
  clock = Date.now,
}: { db?: PlatformDatabase; clock?: () => number } = {}): AiUsageReportFn {
  if (!db) throw new Error('AI 用量服务需要 db');
  const database = db;
  function usageReport(query: UsageQuery = {}): UsageReportPage {
    const now = clock();
    const report = buildReport(database, query, now);
    const { page, pageSize, offset } = readPagination(query);
    return {
      items: report.items.slice(offset, offset + pageSize),
      pagination: paginationOf({ page, pageSize, total: report.items.length }),
      meta: report.meta,
    };
  }
  interface usageReport {
    all: (query?: UsageQuery) => ReportItem[];
  }
  usageReport.all = function usageReportAll(query: UsageQuery = {}) {
    return buildReport(database, query, clock()).items;
  };
  return usageReport;
}

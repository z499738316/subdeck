/*
 * AI 用量计数工厂（B5a）：注入 DB 与预算模块；旧 HTTP 门面用旧 DB 绑定。
 */
import {
  budgetHasConfig,
  budgetIsActive,
  budgetPeriodRange,
  budgetRetentionCutoff,
  normalizeAiBudget,
  parseAiBudget,
} from '../../../shared/ai/budget-config.js';
import { cleanAttributionText } from '../../../shared/ai/attribution.js';
import {
  finiteNonNegative,
  tokenBudgetAppliesToAggregate,
  tokenBudgetAppliesToModel,
  usageFromRow,
} from './budget-core.js';
import { estimateRequestCost, unitUsageOf } from './estimate.js';
import { aiModelRows } from '../../../shared/ai/models.js';
import type { AiModelRow } from '../../../types/ai.js';
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';

type UnitUsage = ReturnType<typeof unitUsageOf>;
type CostEstimate = ReturnType<typeof estimateRequestCost>;
type UsageTotals = ReturnType<typeof usageFromRow>;

/** 预算配置读取视图（资源行 JSON）；使用前仍由 budgetIsActive/budgetAlertLevel 判定。 */
interface CounterBudgetConfig {
  enabled?: boolean;
  dailyTokens?: number | null;
  monthlyTokens?: number | null;
  dailyCost?: number | null;
  monthlyCost?: number | null;
  softPercent?: number;
  hardAction?: string;
}

/** 非对话单位用量输入（来自网关 detail JSON；逐项由 finiteNonNegative 归一）。 */
interface RecordUsageUnits {
  tokens?: unknown;
  characters?: unknown;
  audio_seconds?: unknown;
  audioSeconds?: unknown;
  images?: unknown;
  video_seconds?: unknown;
  videoSeconds?: unknown;
  requests?: unknown;
}

/** 记录用量的 usage 入参：字段来自不可信 detail，计费逻辑负责归一。 */
interface RecordUsageInput {
  units?: RecordUsageUnits | null;
  inputTokens?: unknown;
  outputTokens?: unknown;
  cacheReadTokens?: unknown;
  cacheWriteTokens?: unknown;
  estimated?: unknown;
  costUnknown?: unknown;
}

interface RecordUsageAggregate {
  id?: unknown;
  name?: unknown;
  config?: { budget?: unknown } | null;
}

interface CounterResourceAi {
  budget?: CounterBudgetConfig | null;
  modelType?: string;
  models?: unknown;
  model?: unknown;
}

interface RecordUsageResource {
  id?: unknown;
  name?: unknown;
  ai?: CounterResourceAi | null;
}

/** 计数作用域：aggregate/model 两类，预算与 token 口径随作用域。 */
interface UsageScope {
  scopeType: string;
  scopeId: unknown;
  name: unknown;
  budget: CounterBudgetConfig | null | undefined;
  tokenBudget: boolean;
}

interface CounterPayloadArgs {
  scopeType: unknown;
  scopeId: unknown;
  periodType: unknown;
  periodKey: unknown;
  tokensIn: unknown;
  tokensOut: unknown;
  requests: unknown;
  billableRequests: unknown;
  cost: unknown;
  costUnknown: unknown;
  characters: unknown;
  audioSeconds: unknown;
  images: unknown;
  videoSeconds: unknown;
  estimatedRequests: unknown;
  nowIso: unknown;
}

/** 预算模块 seam（结构同 budget-factory 返回；不新增运行期依赖）。 */
interface DispatchAlertArgs {
  scopeType: string;
  scopeId: unknown;
  name: unknown;
  budget: CounterBudgetConfig | null | undefined;
  periodType: string;
  row: unknown;
  usage: UsageTotals;
  current: number;
  enforcement: boolean;
  tokenBudget: boolean;
}

interface CounterBudgetModule {
  counterRow: (
    scopeType: string,
    scopeId: unknown,
    periodType: string,
    periodKey: string,
  ) => unknown;
  readAiBudgetEnforcement: () => boolean;
  maybeDispatchAlert: (args: DispatchAlertArgs) => unknown;
}

interface RecordScopePeriodArgs {
  scope: UsageScope;
  periodType: string;
  current: number;
  createdAt: string;
  tokensIn: number;
  tokensOut: number;
  units: UnitUsage;
  costInfo: CostEstimate;
  estimatedRequests: number;
  enforcement: boolean;
}

interface RecordAiUsageInput {
  aggregate?: RecordUsageAggregate | null;
  resource?: RecordUsageResource | null;
  usage?: RecordUsageInput;
  protocol?: unknown;
  path?: unknown;
  model?: unknown;
  row?: AiModelRow | null;
  accessKeyId?: unknown;
  now?: number;
}

/** 密钥计数行读取视图（只读非敏感字段）。 */
interface KeyCounterRow extends SqlRow {
  id: number;
  aggregate_id: number;
  name: string | null;
  budget_json: string | null;
}

interface UsageCountersContext {
  db: PlatformDatabase;
  budget: CounterBudgetModule;
  now: () => number;
  loadHolidayCalendar: (() => unknown) | null;
  upsert: (args: CounterPayloadArgs) => unknown;
}

interface UsageCountersDeps {
  db?: PlatformDatabase;
  budget?: CounterBudgetModule;
  now?: () => number;
  loadHolidayCalendar?: (() => unknown) | null;
}

function counterPayload(args: CounterPayloadArgs): Array<string | number> {
  return [
    String(args.scopeType),
    Number(args.scopeId),
    String(args.periodType),
    String(args.periodKey),
    finiteNonNegative(args.tokensIn),
    finiteNonNegative(args.tokensOut),
    finiteNonNegative(args.requests),
    finiteNonNegative(args.billableRequests),
    finiteNonNegative(args.cost),
    finiteNonNegative(args.costUnknown),
    finiteNonNegative(args.characters),
    finiteNonNegative(args.audioSeconds),
    finiteNonNegative(args.images),
    finiteNonNegative(args.videoSeconds),
    finiteNonNegative(args.estimatedRequests),
    String(args.nowIso),
  ];
}

function createCounterUpsert(db: PlatformDatabase) {
  const statement = db.prepare(
    `INSERT INTO ai_usage_counters
       (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
        requests, billable_requests, cost, cost_unknown, characters, audio_seconds,
        images, video_seconds, estimated_requests, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(scope_type, scope_id, period_type, period_key) DO UPDATE SET
       tokens_in = tokens_in + excluded.tokens_in,
       tokens_out = tokens_out + excluded.tokens_out,
       requests = requests + excluded.requests,
       billable_requests = billable_requests + excluded.billable_requests,
       cost = cost + excluded.cost,
       cost_unknown = cost_unknown + excluded.cost_unknown,
       characters = characters + excluded.characters,
       audio_seconds = audio_seconds + excluded.audio_seconds,
       images = images + excluded.images,
       video_seconds = video_seconds + excluded.video_seconds,
       estimated_requests = estimated_requests + excluded.estimated_requests,
       updated_at = excluded.updated_at`,
  );
  return (args: CounterPayloadArgs) => statement.run(...counterPayload(args));
}

interface ScopesInput {
  aggregate: RecordUsageAggregate | null | undefined;
  resource: RecordUsageResource | null | undefined;
  model: string;
  row: AiModelRow | null;
  accessKeyId: unknown;
}

function keyUsageScope(
  db: PlatformDatabase,
  aggregate: RecordUsageAggregate | null | undefined,
  accessKeyId: unknown,
): UsageScope | null {
  const id = Number(accessKeyId);
  if (!Number.isSafeInteger(id) || id <= 0 || !aggregate?.id) return null;
  let row: KeyCounterRow | undefined;
  try {
    row = db
      .prepare('SELECT id, aggregate_id, name, budget_json FROM aggregate_access_keys WHERE id = ?')
      .get(id) as KeyCounterRow | undefined;
  } catch {
    return null;
  }
  if (!row || Number(row.aggregate_id) !== Number(aggregate.id)) return null;
  const budget = parseAiBudget(row.budget_json);
  return {
    scopeType: 'key',
    scopeId: Number(row.id),
    name: `${String(aggregate.name ?? '')} · ${cleanAttributionText(row.name, 40)}`,
    budget: budgetHasConfig(budget) ? budget : null,
    tokenBudget: true,
  };
}

function usageScopes(
  ctx: UsageCountersContext,
  { aggregate, resource, model, row, accessKeyId }: ScopesInput,
): UsageScope[] {
  const scopes: UsageScope[] = [];
  if (aggregate?.id) {
    scopes.push({
      scopeType: 'aggregate',
      scopeId: aggregate.id,
      name: aggregate.name,
      budget: normalizeAiBudget(aggregate.config?.budget || {}, { strict: false }).value,
      tokenBudget: tokenBudgetAppliesToAggregate(aggregate),
    });
  }
  if (resource?.id) {
    scopes.push({
      scopeType: 'model',
      scopeId: resource.id,
      name: resource.name,
      // 旧资源级 budget 只保留不执行：model scope 不再用它触发预算告警/拦截。
      budget: null,
      tokenBudget: tokenBudgetAppliesToModel(resource, model, row),
    });
  }
  const keyScope = keyUsageScope(ctx.db, aggregate, accessKeyId);
  if (keyScope) scopes.push(keyScope);
  return scopes;
}

function recordScopePeriod(ctx: UsageCountersContext, args: RecordScopePeriodArgs): void {
  const { scope, periodType, current, createdAt, tokensIn, tokensOut, units, costInfo } = args;
  const range = budgetPeriodRange(periodType, current);
  ctx.upsert({
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    periodType,
    periodKey: range.key,
    tokensIn,
    tokensOut,
    requests: 1,
    billableRequests: costInfo.billable ? 1 : 0,
    cost: finiteNonNegative(costInfo.cost),
    costUnknown: costInfo.costUnknown ? 1 : 0,
    characters: units.characters,
    audioSeconds: units.audio_seconds,
    images: units.images,
    videoSeconds: units.video_seconds,
    estimatedRequests: args.estimatedRequests,
    nowIso: createdAt,
  });
  if (!budgetIsActive(scope.budget)) return;
  const row = ctx.budget.counterRow(scope.scopeType, scope.scopeId, periodType, range.key);
  ctx.budget.maybeDispatchAlert({
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    name: scope.name,
    budget: scope.budget,
    periodType,
    row,
    usage: usageFromRow(row),
    current,
    enforcement: args.enforcement,
    tokenBudget: scope.tokenBudget,
  });
}

function resolveUsageRow(
  resource: RecordUsageResource | null | undefined,
  requested: string,
  explicitRow: AiModelRow | null,
): AiModelRow | null {
  if (explicitRow) return explicitRow;
  if (!requested) return null;
  return (
    aiModelRows(resource?.ai).find(
      (item) => item.mappings.includes(requested) || item.model === requested,
    ) || null
  );
}

function createUsageRecorder(ctx: UsageCountersContext) {
  return function recordAiUsage({
    aggregate,
    resource,
    usage = {},
    protocol,
    path,
    model = '',
    row: explicitRow = null,
    accessKeyId = null,
    now: current = ctx.now(),
  }: RecordAiUsageInput = {}) {
    const createdAt = new Date(current).toISOString();
    const requested = String(model || '').trim();
    const row = resolveUsageRow(resource, requested, explicitRow);
    const costInfo = estimateRequestCost({
      resource,
      usage,
      row,
      createdAt,
      protocol,
      path,
      holidayCalendar:
        typeof ctx.loadHolidayCalendar === 'function' ? ctx.loadHolidayCalendar() : null,
    });
    const scopes = usageScopes(ctx, {
      aggregate,
      resource,
      model: requested,
      row,
      accessKeyId,
    });
    const enforcement = ctx.budget.readAiBudgetEnforcement();
    const base = {
      current,
      createdAt,
      tokensIn: finiteNonNegative(usage.inputTokens),
      tokensOut: finiteNonNegative(usage.outputTokens),
      units: unitUsageOf(usage),
      costInfo,
      estimatedRequests: usage.estimated ? 1 : 0,
      enforcement,
    };
    for (const scope of scopes) {
      for (const periodType of ['day', 'month']) {
        recordScopePeriod(ctx, { ...base, scope, periodType });
      }
    }
    return { ...costInfo, createdAt };
  };
}

function pruneUsageCounters(ctx: UsageCountersContext, current: number = ctx.now()): number {
  let removed: number = 0;
  for (const periodType of ['day', 'month']) {
    const cutoff = budgetRetentionCutoff(periodType, current);
    const result = ctx.db
      .prepare('DELETE FROM ai_usage_counters WHERE period_type = ? AND period_key < ?')
      .run(periodType, cutoff);
    removed += Number(result.changes) || 0;
  }
  return removed;
}

export function createUsageCounters({
  db,
  budget,
  now = Date.now,
  loadHolidayCalendar = null,
}: UsageCountersDeps = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('计数模块需要数据库连接');
  if (!budget) throw new Error('计数模块需要预算模块');
  const ctx = { db, budget, now, loadHolidayCalendar, upsert: createCounterUpsert(db) };
  return {
    recordAiUsage: createUsageRecorder(ctx),
    pruneAiUsageCounters: (current?: number) => pruneUsageCounters(ctx, current),
  };
}

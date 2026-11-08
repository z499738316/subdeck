import {
  db,
  getSetting,
  listResourcesByKind,
} from './db.js';
import { dispatchEvent } from './notifications.js';
import { HttpError } from './errors.js';
import {
  budgetAlertLevel,
  budgetHasConfig,
  budgetIsActive,
  budgetPeriodLabel,
  budgetPeriodRange,
  budgetRetryAfterSeconds,
  budgetRetentionCutoff,
  evaluateBudgetUsage,
  formatBeijingTime,
  formatBudgetNumber,
  formatBudgetPercent,
  normalizeAiBudget,
  parseAiBudget,
} from './ai-budget-config.js';
import {
  MAX_BILLING_COST,
  billableInputTokens,
  evaluateRequestExpression,
  parseExpression,
  perRequestModeCost,
  perUnitModeCost,
  usageModeCost,
} from './ai-pricing.js';
import { AI_BILLING_UNIT_INFO, aiDefaultBillingUnit } from './ai-protocol.js';

/** 计数与报表只接受有限非负数；NaN/Infinity/负数一律归零。 */
function finiteNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

/*
 * D8 预算计数、检查与告警（1.30.0）。
 *
 * 关键约束：
 * - 只做估算/软限制：请求前检查 + 响应后计数，允许并发少量超出；
 * - 全局开关 ai_budget_enforcement 关闭后不返回 429、不发告警，但计数继续；
 * - 未配置预算时不做任何查询、不改变响应头，行为与 1.29.1 一致；
 * - 告警正文只含作用域名、周期、已用/上限、百分比与时间，不含 key、
 *   提示词或上游响应；告警与计数失败绝不影响网关响应。
 */

export const AI_BUDGET_SCOPE_LABELS = {
  aggregate: '聚合',
  model: '模型',
};

export function readAiBudgetEnforcement() {
  return getSetting('ai_budget_enforcement', '1') !== '0';
}

function scopeLabel(scopeType) {
  return AI_BUDGET_SCOPE_LABELS[scopeType] || '作用域';
}

function safeName(value, max = 80) {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '未命名';
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

function counterRow(scopeType, scopeId, periodType, periodKey) {
  return db
    .prepare(
      `SELECT * FROM ai_usage_counters
       WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?`
    )
    .get(String(scopeType), Number(scopeId), String(periodType), String(periodKey));
}

function usageFromRow(row) {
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

const TOKEN_SCENE_TYPES = new Set(['chat', 'embedding', 'rerank', 'moderation']);
const NON_CHAT_SCENES = new Set(['embedding', 'rerank', 'speech', 'image', 'video', 'moderation']);

/**
 * token 预算只对 token 计费语义生效：
 * - chat 始终保留旧行为；
 * - 非对话按模型类型的默认单位判断（embedding/rerank/moderation 为 tokens）；
 * - 配置了 per_unit 时以实际单位为准；per_request / expression 不参与 token 拦截。
 */
export function tokenBudgetAppliesToModel(resource) {
  const ai = resource?.ai || {};
  const modelType = ai.modelType || 'chat';
  if (modelType === 'chat') return true;
  const pricing = ai.pricing;
  if (pricing?.configured) {
    if (pricing.mode === 'per_request' || pricing.mode === 'expression') return false;
    if (pricing.mode === 'per_unit') {
      return (pricing.unit || aiDefaultBillingUnit(modelType)) === 'tokens';
    }
  }
  return aiDefaultBillingUnit(modelType) === 'tokens';
}

/** 聚合按场景判断：只有对话/向量/重排/审核场景沿用 token 预算。 */
export function tokenBudgetAppliesToAggregate(aggregate) {
  const scene = aggregate?.config?.scene || 'chat';
  if (scene === 'chat') return true;
  if (!NON_CHAT_SCENES.has(scene)) return true;
  if (scene === 'speech' || scene === 'image' || scene === 'video') return false;
  return TOKEN_SCENE_TYPES.has(scene);
}

export function getBudgetUsage(scopeType, scopeId, periodType, now = Date.now()) {
  const range = budgetPeriodRange(periodType, now);
  return {
    ...usageFromRow(counterRow(scopeType, scopeId, periodType, range.key)),
    periodType,
    periodKey: range.key,
    resetAtMs: range.resetAtMs,
    resetAt: new Date(range.resetAtMs).toISOString(),
  };
}

/**
 * 检查一个作用域当前是否触发硬限额。返回 null 或阻断描述。
 * 只在 budget.enabled 且至少一个上限非空、且全局执行开启时生效。
 */
export function checkBudgetScope({
  scopeType,
  scopeId,
  name,
  budget,
  now = Date.now(),
  enforcement = null,
  tokenBudget = true,
} = {}) {
  if (!budgetIsActive(budget)) return null;
  const enabled = enforcement === null ? readAiBudgetEnforcement() : Boolean(enforcement);
  if (!enabled) return null;
  let worstBlock = null;
  for (const periodType of ['day', 'month']) {
    const range = budgetPeriodRange(periodType, now);
    const row = counterRow(scopeType, scopeId, periodType, range.key);
    const usage = usageFromRow(row);
    const evaluated = evaluateBudgetUsage(
      budget,
      { ...usage, periodType },
      { enforcement: enabled, tokenBudget }
    );
    if (!evaluated.active || !evaluated.exhausted) continue;
    if (budget.hardAction === 'warn') {
      // warn：只告警不拒绝；告警在计数后统一处理，这里保证达到时也有一次。
      maybeDispatchAlert({
        scopeType,
        scopeId,
        name,
        budget,
        periodType,
        row,
        usage,
        now,
        enforcement: enabled,
        tokenBudget,
      });
      continue;
    }
    const metric = evaluated.worst || {
      metric: 'tokens',
      used: usage.tokens,
      limit: null,
      percent: 100,
    };
    const candidate = {
      scopeType,
      scopeId,
      name: safeName(name),
      periodType,
      periodKey: range.key,
      metric: metric.metric,
      used: metric.used,
      limit: metric.limit,
      percent: metric.percent ?? 100,
      resetAtMs: range.resetAtMs,
      resetAt: new Date(range.resetAtMs).toISOString(),
      retryAfter: budgetRetryAfterSeconds(range.resetAtMs, now),
    };
    if (!worstBlock || (candidate.percent ?? 0) > (worstBlock.percent ?? 0)) {
      worstBlock = candidate;
    }
    maybeDispatchAlert({
      scopeType,
      scopeId,
      name,
      budget,
      periodType,
      row,
      usage,
      now,
      enforcement: enabled,
      tokenBudget,
    });
  }
  return worstBlock;
}

export function budgetBlockMessage(block) {
  if (!block) return 'AI 预算已达上限';
  const metricLabel = block.metric === 'cost' ? '费用' : 'token';
  const used = block.metric === 'cost'
    ? `¥${formatBudgetNumber(block.used)}`
    : formatBudgetNumber(block.used);
  const limit = block.metric === 'cost'
    ? `¥${formatBudgetNumber(block.limit)}`
    : formatBudgetNumber(block.limit);
  return `AI ${scopeLabel(block.scopeType)}预算已达上限：${block.name} ${budgetPeriodLabel(
    block.periodType
  )} ${metricLabel} ${used}/${limit}，将于 ${formatBeijingTime(
    block.resetAtMs
  )}（北京时间）重置`;
}

/**
 * 构造入站协议无关的 429。server.js 会按 Anthropic/OpenAI 入站结构输出，
 * 并带上 Retry-After（≤86400）与 resetAt；消息只含作用域名/周期/用量。
 */
export function budgetHttpError(block) {
  return new HttpError(429, budgetBlockMessage(block), {
    code: 'ai_budget_exceeded',
    budget: {
      scope: block.scopeType,
      scopeId: block.scopeId,
      period: block.periodType,
      metric: block.metric,
      used: block.used,
      limit: block.limit,
      resetAt: block.resetAt,
    },
    headers: {
      'Retry-After': String(block.retryAfter),
      'X-Budget-Reset-At': block.resetAt,
    },
    error: {
      code: 'ai_budget_exceeded',
      resetAt: block.resetAt,
      retryAfter: block.retryAfter,
    },
  });
}

/**
 * 归一非对话单位用量。网关传 snake_case（detail 原样），
 * 其他调用方可能传 camelCase；tokens 允许缺省。
 */
function unitUsageOf(usage = {}) {
  const source =
    usage.units && typeof usage.units === 'object' && !Array.isArray(usage.units)
      ? usage.units
      : {};
  return {
    tokens: finiteNonNegative(source.tokens),
    characters: finiteNonNegative(source.characters),
    audio_seconds: finiteNonNegative(
      source.audio_seconds === undefined ? source.audioSeconds : source.audio_seconds
    ),
    images: finiteNonNegative(source.images),
    video_seconds: finiteNonNegative(
      source.video_seconds === undefined ? source.videoSeconds : source.video_seconds
    ),
    requests: finiteNonNegative(source.requests),
  };
}

function unitQuantityOf(unit, units, billableInput, output) {
  if (unit === 'requests') return units.requests > 0 ? units.requests : 1;
  if (unit === 'tokens') {
    return units.tokens > 0 ? units.tokens : billableInput + output;
  }
  return units[unit] || 0;
}

/**
 * 估算单次请求费用。返回 { cost, billable, costUnknown }：
 * - 未配置计费 => cost=null、billable=false、costUnknown=true；
 * - 表达式求值失败 / 缺少必要用量 => cost=null、billable=true、costUnknown=true；
 * - 其他模式 => 数字费用。
 */
export function estimateRequestCost({ resource, usage = {}, createdAt, protocol, path } = {}) {
  const pricing = resource?.ai?.pricing;
  if (!pricing || !pricing.configured) {
    return { cost: null, billable: false, costUnknown: true };
  }
  const input = Math.max(0, Number(usage.inputTokens) || 0);
  const output = Math.max(0, Number(usage.outputTokens) || 0);
  const cacheRead = Math.max(0, Number(usage.cacheReadTokens) || 0);
  const cacheWrite = Math.max(0, Number(usage.cacheWriteTokens) || 0);
  const billableInput = billableInputTokens({ input, cacheRead, protocol, path });
  const units = unitUsageOf(usage);
  const estimated = Boolean(usage.estimated);
  const forcedUnknown = Boolean(usage.costUnknown);
  try {
    if (pricing.mode === 'per_request') {
      return {
        cost: perRequestModeCost(pricing, 1),
        billable: true,
        costUnknown: false,
      };
    }
    if (pricing.mode === 'per_unit') {
      const unit = pricing.unit || aiDefaultBillingUnit(resource?.ai?.modelType || 'chat');
      if (!Object.hasOwn(AI_BILLING_UNIT_INFO, unit)) {
        return { cost: null, billable: true, costUnknown: true };
      }
      const quantity = unitQuantityOf(unit, units, billableInput, output);
      // requests 是兜底单位，即使上游没有返回用量也至少按 1 次可算。
      if (unit !== 'requests' && !(quantity > 0)) {
        return { cost: null, billable: true, costUnknown: true };
      }
      const cost = perUnitModeCost(pricing, quantity);
      if (cost == null) {
        // 非 finite/超上限的用量或费用：按未知处理，绝不能写坏预算。
        return {
          cost: null,
          billable: true,
          costUnknown: true,
          estimated,
          unit,
          unitsQuantity: quantity,
        };
      }
      return {
        cost,
        billable: true,
        costUnknown: false,
        estimated,
        unit,
        unitsQuantity: quantity,
      };
    }
    if (pricing.mode === 'expression') {
      if (!pricing.expression) {
        return { cost: null, billable: true, costUnknown: true };
      }
      if (forcedUnknown) {
        return { cost: null, billable: true, costUnknown: true };
      }
      const ast = parseExpression(pricing.expression);
      const result = evaluateRequestExpression(
        ast,
        {
          input,
          output,
          cacheRead,
          cacheWrite,
          protocol,
          path,
          units: {
            ...units,
            audioSeconds: units.audio_seconds,
            videoSeconds: units.video_seconds,
          },
          requests: units.requests,
        },
        createdAt
      );
      if (!result.ok) {
        return { cost: null, billable: true, costUnknown: true };
      }
      const cost = Number(result.cost);
      if (!Number.isFinite(cost) || cost < 0 || cost > MAX_BILLING_COST) {
        return { cost: null, billable: true, costUnknown: true };
      }
      return {
        cost: Math.round(cost * 1_000_000) / 1_000_000,
        billable: true,
        costUnknown: false,
        estimated,
      };
    }
    // 按量模式：缺少 token 用量时不能把费用当成 0。
    if (forcedUnknown && billableInput + output + cacheRead + cacheWrite === 0) {
      return { cost: null, billable: true, costUnknown: true };
    }
    return {
      cost: usageModeCost(pricing, {
        billableInputTokens: billableInput,
        outputTokens: output,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        billableRequests: 1,
      }),
      billable: true,
      costUnknown: false,
      estimated,
    };
  } catch {
    return { cost: null, billable: true, costUnknown: true };
  }
}

function upsertCounter({
  scopeType,
  scopeId,
  periodType,
  periodKey,
  tokensIn,
  tokensOut,
  requests,
  billableRequests,
  cost,
  costUnknown,
  characters,
  audioSeconds,
  images,
  videoSeconds,
  estimatedRequests,
  nowIso,
}) {
  db.prepare(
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
       updated_at = excluded.updated_at`
  ).run(
    String(scopeType),
    Number(scopeId),
    String(periodType),
    String(periodKey),
    finiteNonNegative(tokensIn),
    finiteNonNegative(tokensOut),
    finiteNonNegative(requests),
    finiteNonNegative(billableRequests),
    finiteNonNegative(cost),
    finiteNonNegative(costUnknown),
    finiteNonNegative(characters),
    finiteNonNegative(audioSeconds),
    finiteNonNegative(images),
    finiteNonNegative(videoSeconds),
    finiteNonNegative(estimatedRequests),
    String(nowIso)
  );
}

function dispatchBudgetAlert({
  scopeType,
  scopeId,
  name,
  budget,
  periodType,
  level,
  metric,
  used,
  limit,
  percent,
  now,
}) {
  const label = scopeLabel(scopeType);
  const periodText = budgetPeriodLabel(periodType);
  const metricLabel = metric === 'cost' ? '费用' : 'token';
  const usedText = metric === 'cost' ? `¥${formatBudgetNumber(used)}` : formatBudgetNumber(used);
  const limitText = metric === 'cost' ? `¥${formatBudgetNumber(limit)}` : formatBudgetNumber(limit);
  const percentText = formatBudgetPercent(percent);
  const isHard = level === 'hard';
  const actionText =
    isHard && budget.hardAction === 'reject'
      ? '已达到硬限额，相关请求已被拒绝。'
      : isHard
        ? '已达到硬限额，当前为仅告警模式，请求继续。'
        : '已达到软阈值，请求继续。';
  const title = `AI 预算告警：${safeName(name, 40)}`;
  const message = `${label} ${safeName(name)} ${periodText}${metricLabel}已使用 ${usedText}/${limitText}${
    percentText ? `（${percentText}）` : ''
  }。${actionText}时间：${formatBeijingTime(now)}（北京时间）。`;
  try {
    dispatchEvent({
      eventType: 'ai_budget_alert',
      eventKey: `ai-budget:${scopeType}:${scopeId}:${periodType}:${
        budgetPeriodRange(periodType, now).key
      }:${level}`,
      objectName: `${safeName(name)}（${label}）`,
      title,
      message,
      minIntervalMinutes: 0,
    });
  } catch {
    /* 通知失败不能影响请求或计数 */
  }
}

/**
 * 计数后按最新用量判断是否达到软阈值/硬限额；每类每周期最多一次。
 * 通过条件 UPDATE 抢占告警标记，多请求并发时只有一个会发送。
 */
function maybeDispatchAlert({
  scopeType,
  scopeId,
  name,
  budget,
  periodType,
  row,
  usage,
  now,
  enforcement,
  tokenBudget = true,
}) {
  if (!enforcement) return;
  const alert = budgetAlertLevel(
    budget,
    { ...usage, periodType },
    { enforcement, tokenBudget }
  );
  if (!alert) return;
  const range = budgetPeriodRange(periodType, now);
  const column = alert.level === 'hard' ? 'hard_alert_at' : 'soft_alert_at';
  const nowIso = new Date(now).toISOString();
  let changed = 0;
  try {
    // 零额度/首次请求可能在计数行创建前就命中硬限额；先补零行，
    // 否则 UPDATE 无行可改，告警标记永远写不进去。
    if (!row) {
      db.prepare(
        `INSERT OR IGNORE INTO ai_usage_counters
           (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
            requests, billable_requests, cost, cost_unknown, updated_at)
         VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, ?)`
      ).run(
        String(scopeType),
        Number(scopeId),
        String(periodType),
        range.key,
        nowIso
      );
    }
    changed = db
      .prepare(
        `UPDATE ai_usage_counters SET ${column} = ?
         WHERE scope_type = ? AND scope_id = ? AND period_type = ? AND period_key = ?
           AND ${column} IS NULL`
      )
      .run(nowIso, String(scopeType), Number(scopeId), String(periodType), range.key).changes;
  } catch {
    return;
  }
  if (!changed) return;
  dispatchBudgetAlert({
    scopeType,
    scopeId,
    name,
    budget,
    periodType,
    level: alert.level,
    metric: alert.metric,
    used: alert.used,
    limit: alert.limit,
    percent: alert.percent,
    now,
  });
}

/**
 * 响应完成后计数聚合与模型两个作用域、日与月两个周期。
 * 返回计数结果供测试/日志使用；内部异常由调用方吸收，不影响响应。
 */
export function recordAiUsage({
  aggregate,
  resource,
  usage = {},
  protocol,
  path,
  now = Date.now(),
} = {}) {
  const createdAt = new Date(now).toISOString();
  const costInfo = estimateRequestCost({
    resource,
    usage,
    createdAt,
    protocol,
    path,
  });
  const tokensIn = finiteNonNegative(usage.inputTokens);
  const tokensOut = finiteNonNegative(usage.outputTokens);
  const units = unitUsageOf(usage);
  const scopes = [];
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
      budget: resource.ai?.budget || null,
      tokenBudget: tokenBudgetAppliesToModel(resource),
    });
  }
  const enforcement = readAiBudgetEnforcement();
  for (const scope of scopes) {
    for (const periodType of ['day', 'month']) {
      const range = budgetPeriodRange(periodType, now);
      upsertCounter({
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
        estimatedRequests: usage.estimated ? 1 : 0,
        nowIso: createdAt,
      });
      if (budgetIsActive(scope.budget)) {
        const row = counterRow(scope.scopeType, scope.scopeId, periodType, range.key);
        maybeDispatchAlert({
          scopeType: scope.scopeType,
          scopeId: scope.scopeId,
          name: scope.name,
          budget: scope.budget,
          periodType,
          row,
          usage: usageFromRow(row),
          now,
          enforcement,
          tokenBudget: scope.tokenBudget,
        });
      }
    }
  }
  return { ...costInfo, createdAt };
}

/** 删除 13 个月前（含）的计数行；幂等，可在查询/启动时懒调用。 */
export function pruneAiUsageCounters(now = Date.now()) {
  let removed = 0;
  for (const periodType of ['day', 'month']) {
    const cutoff = budgetRetentionCutoff(periodType, now);
    const result = db
      .prepare('DELETE FROM ai_usage_counters WHERE period_type = ? AND period_key < ?')
      .run(periodType, cutoff);
    removed += Number(result.changes) || 0;
  }
  return removed;
}

function configuredAggregateBudgets() {
  const rows = db
    .prepare("SELECT id, name, config FROM aggregates WHERE kind = 'ai' ORDER BY id ASC")
    .all();
  const list = [];
  for (const row of rows) {
    let config = {};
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
        tokenBudget: tokenBudgetAppliesToAggregate({ config }),
      });
    }
  }
  return list;
}

function configuredModelBudgets() {
  return listResourcesByKind('ai_model')
    .filter((resource) => budgetHasConfig(resource.ai?.budget))
    .map((resource) => ({
      scopeType: 'model',
      scopeId: resource.id,
      name: resource.name,
      budget: resource.ai.budget,
      tokenBudget: tokenBudgetAppliesToModel(resource),
    }));
}

/**
 * 统计页用量接口数据。只列出已配置预算的作用域；未配置时 items 为空，
 * 前端显示「未配置预算」空态，不伪造 0 上限。
 */
export function getAiUsageReport({ scope = 'aggregate', period = 'day', now = Date.now() } = {}) {
  const periodType = period === 'month' ? 'month' : 'day';
  const scopeType = scope === 'model' ? 'model' : 'aggregate';
  const enforcement = readAiBudgetEnforcement();
  const list = scopeType === 'model' ? configuredModelBudgets() : configuredAggregateBudgets();
  const items = list.map((item) => {
    const range = budgetPeriodRange(periodType, now);
    const row = counterRow(item.scopeType, item.scopeId, periodType, range.key);
    const usage = usageFromRow(row);
    const evaluated = evaluateBudgetUsage(
      item.budget,
      { ...usage, periodType },
      { enforcement, tokenBudget: item.tokenBudget }
    );
    const limit =
      periodType === 'month'
        ? {
            tokens: item.tokenBudget ? item.budget.monthlyTokens : null,
            cost: item.budget.monthlyCost,
          }
        : {
            tokens: item.tokenBudget ? item.budget.dailyTokens : null,
            cost: item.budget.dailyCost,
          };
    const lastAlertAt = [usage.softAlertAt, usage.hardAlertAt].filter(Boolean).sort().pop() || '';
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
      limits: limit,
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
    };
  });
  items.sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1) || a.name.localeCompare(b.name));
  return {
    scope: scopeType,
    period: periodType,
    periodKey: budgetPeriodRange(periodType, now).key,
    resetAt: new Date(budgetPeriodRange(periodType, now).resetAtMs).toISOString(),
    enforcement,
    items,
  };
}

/** 供测试使用：解析存储文本，避免测试重复实现 JSON 解析。 */
export function readBudgetText(text) {
  return parseAiBudget(text);
}

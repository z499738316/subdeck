/*
 * AI 渠道费用回算（S4-1 自 src/logs.js 移出）。
 *
 * channelCostFields 是渠道级 cost* 字段的唯一出口；usage / per_request / per_unit /
 * expression 四种模式互斥。表达式模式逐请求求值，行数与时间预算由
 * EXPRESSION_*_ENV 控制（上限不变）。拆分只把原函数按职责切开，口径与返回字段不变。
 */
import { db } from '../../../db.js';
import {
  usageModeCost,
  perRequestModeCost,
  perUnitModeCost,
  parseExpression,
  evaluateRequestExpression,
} from '../../../shared/ai/pricing/index.js';
import {
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
} from '../../../shared/ai/protocol/index.js';
import { AI_BILLABLE_REQUEST_CONDITION } from './sql.js';

function parseDetailJson(detail) {
  if (!detail) return {};
  try {
    const parsed = JSON.parse(detail);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function detailCacheTokens(detail) {
  const cache = detail?.cache && typeof detail.cache === 'object' ? detail.cache : {};
  return {
    read: Math.max(0, Number(cache.read_tokens) || 0),
    write: Math.max(0, Number(cache.creation_tokens) || 0),
  };
}

export function envPositiveIntAny(names, fallback, max = 10_000_000) {
  for (const name of names) {
    const value = Number(process.env[name]);
    if (Number.isFinite(value) && value > 0) return Math.min(Math.floor(value), max);
  }
  return fallback;
}

export const EXPRESSION_MAX_ROWS_ENV = [
  'AI_EXPRESSION_MAX_REQUESTS',
  'AI_STATS_EXPRESSION_MAX_ROWS',
  'AI_BILLING_EXPRESSION_MAX_REQUESTS',
];
export const EXPRESSION_TIME_BUDGET_ENV = [
  'AI_EXPRESSION_TIME_BUDGET_MS',
  'AI_STATS_EXPRESSION_TIME_BUDGET_MS',
  'AI_BILLING_EXPRESSION_TIME_BUDGET_MS',
];

function emptyCostFields(status, estimatedCost) {
  return {
    costStatus: status,
    estimatedCost,
    costEvaluatedRequests: 0,
    expressionErrorRequests: 0,
    costPartial: status === 'partial' || status === 'error',
  };
}

/* 表达式渠道的计费请求：按 created_at 倒序取最近 maxRows 条。 */
function queryExpressionRows({ pricing, group, since, maxRows }) {
  return db
    .prepare(
      `SELECT created_at, input_tokens, output_tokens, path, detail
         FROM access_logs
        WHERE created_at >= ? AND kind = 'ai' AND model = ?
          AND ${AI_BILLABLE_REQUEST_CONDITION}
          AND json_valid(detail)
          AND json_type(detail, '$.cost') IS NULL
          AND COALESCE(json_extract(detail, '$.cost_unbilled'), 0) <> 1
          AND (
                (json_valid(detail)
                 AND CAST(json_extract(detail, '$.resource_id') AS INTEGER) = ?)
             OR (json_valid(detail)
                 AND json_extract(detail, '$.resource_slug') = ?)
          )
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
    )
    .all(since, group.model || '', Number(group.resourceId), pricing.slug || '', maxRows);
}

/* 逐条求值并计数；每条求值前检查时间预算，到限即停。 */
function evaluateExpressionRows({ rows, ast, pricing, calendar, deadline }) {
  const tally = {
    sum: 0,
    success: 0,
    errors: 0,
    unknown: 0,
    processed: 0,
    budgetHit: false,
    missingYears: new Set(),
  };
  for (const row of rows) {
    if (Date.now() > deadline) {
      tally.budgetHit = true;
      break;
    }
    tally.processed += 1;
    const detail = parseDetailJson(row.detail);
    const cache = detailCacheTokens(detail);
    if (detail.cost_unknown === true) {
      // 完全无法取得用量：不能按 0 参与表达式，只标记未知。
      tally.unknown += 1;
      continue;
    }
    const result = evaluateRequestExpression(
      ast,
      {
        input: Number(row.input_tokens) || 0,
        output: Number(row.output_tokens) || 0,
        cacheRead: cache.read,
        cacheWrite: cache.write,
        protocol: typeof detail.protocol === 'string' ? detail.protocol : '',
        path: row.path || '',
        units: detail.units && typeof detail.units === 'object' ? detail.units : {},
        billingUnit: pricing.unit || '',
      },
      row.created_at,
      calendar,
    );
    if (result.ok) {
      tally.success += 1;
      tally.sum += result.cost;
      if (result.missingYear) tally.missingYears.add(result.missingYear);
    } else {
      tally.errors += 1;
      if (result.missingYear) tally.missingYears.add(result.missingYear);
    }
  }
  return tally;
}

/* 由求值计数推出渠道 costStatus / estimatedCost / statusReason。 */
function expressionCostResult(tally, total, rowCount) {
  const { sum, success, errors, unknown, processed, budgetHit, missingYears } = tally;
  const truncated = processed < total || rowCount < total || budgetHit;
  let costStatus = 'configured';
  let estimatedCost = sum;
  if (success === 0 && (errors > 0 || unknown > 0)) {
    costStatus = 'error';
    estimatedCost = null;
  } else if (errors > 0 || unknown > 0 || truncated) {
    costStatus = 'partial';
  }
  return {
    costStatus,
    estimatedCost,
    costEvaluatedRequests: processed,
    costTotalRequests: total,
    expressionErrorRequests: errors,
    costUnknownRequests: unknown,
    costPartial: costStatus === 'partial' || costStatus === 'error',
    missingYears: [...missingYears],
    statusReason:
      costStatus === 'error'
        ? unknown > 0
          ? '存在费用未知的请求，未计入总计'
          : '全部请求求值失败，未计入总计'
        : costStatus === 'partial'
          ? unknown > 0
            ? '部分请求费用未知或估算，实际费用可能更高'
            : '部分估算，实际费用可能更高'
          : '',
  };
}

/*
 * 表达式渠道逐请求求值。只处理 1.27 定义的计费请求，按 created_at 倒序取
 * 最近 N 条；行数或时间预算到限后保留已求值部分，标 partial，不阻断统计。
 * 失败请求不计费（不回退按量），全部失败时 estimatedCost=null。
 */
function expressionChannelCost({ pricing, group, since, calendar, deadline, maxRows }) {
  const total = Math.max(0, Number(group.billableRequests) || 0);
  if (!total) {
    return {
      ...emptyCostFields('configured', 0),
      costTotalRequests: 0,
      statusReason: '',
    };
  }
  let ast;
  try {
    if (!String(pricing.expression || '').trim()) throw new Error('表达式为空');
    ast = parseExpression(pricing.expression);
  } catch {
    return {
      ...emptyCostFields('error', null),
      costEvaluatedRequests: 0,
      costTotalRequests: total,
      expressionErrorRequests: total,
      statusReason: '表达式为空/无效，请检查',
    };
  }

  const rows = queryExpressionRows({ pricing, group, since, maxRows });
  const tally = evaluateExpressionRows({ rows, ast, pricing, calendar, deadline });
  return expressionCostResult(tally, total, rows.length);
}

/* 按单位计费：数量取所选单位的累计用量；用量未知或价格不可信时不计入总计。 */
function perUnitCostFields(pricing, group) {
  const total = Math.max(0, Number(group.unitRequests) || 0);
  const unit = aiBillingUnitCompatible(pricing.modelType, pricing.unit)
    ? pricing.unit
    : aiDefaultBillingUnit(pricing.modelType);
  const unknown = Math.max(0, Number(group.costUnknownRequests) || 0);
  let quantity;
  if (unit === 'requests') quantity = total;
  else if (unit === 'tokens') quantity = Math.max(0, Number(group.unitTokens) || 0);
  else quantity = Math.max(0, Number(group.units?.[unit]) || 0);
  if (unit !== 'requests' && !(quantity > 0) && (total > 0 || unknown > 0)) {
    return {
      costStatus: 'error',
      estimatedCost: null,
      costEvaluatedRequests: 0,
      costTotalRequests: total,
      expressionErrorRequests: 0,
      costUnknownRequests: unknown,
      costPartial: true,
      statusReason: '用量未知，费用未计入总计',
    };
  }
  const cost = perUnitModeCost(pricing, quantity);
  if (cost == null) {
    return {
      costStatus: 'error',
      estimatedCost: null,
      costEvaluatedRequests: 0,
      costTotalRequests: total,
      expressionErrorRequests: 0,
      costUnknownRequests: Math.max(unknown, total),
      costPartial: true,
      statusReason: '计费用量或价格不可信，费用未计入总计',
    };
  }
  return {
    costStatus: unknown > 0 ? 'partial' : 'configured',
    estimatedCost: cost,
    costEvaluatedRequests: Math.max(0, total - unknown),
    costTotalRequests: total,
    expressionErrorRequests: 0,
    costUnknownRequests: unknown,
    costPartial: unknown > 0,
    statusReason: unknown > 0 ? '部分请求费用未知，实际费用可能更高' : '',
  };
}

export function channelCostFields({ pricing, group, since, calendar, deadline, maxRows }) {
  const pricingConfigured = Boolean(pricing?.configured);
  if (!pricingConfigured) {
    return {
      ...emptyCostFields('unconfigured', null),
      costTotalRequests: Math.max(0, Number(group.billableRequests) || 0),
    };
  }
  if (pricing.mode === 'per_request') {
    return {
      costStatus: 'configured',
      estimatedCost: perRequestModeCost(pricing, group.billableRequests),
      costEvaluatedRequests: Math.max(0, Number(group.billableRequests) || 0),
      costTotalRequests: Math.max(0, Number(group.billableRequests) || 0),
      expressionErrorRequests: 0,
      costPartial: false,
    };
  }
  if (pricing.mode === 'per_unit') {
    return perUnitCostFields(pricing, group);
  }
  if (pricing.mode === 'expression') {
    return expressionChannelCost({
      pricing,
      group,
      since,
      calendar,
      deadline,
      maxRows,
    });
  }
  return {
    costStatus: 'configured',
    estimatedCost: usageModeCost(pricing, {
      billableInputTokens: group.billableInputTokens,
      outputTokens: group.outputTokens,
      cacheReadTokens: group.cacheReadTokens,
      cacheWriteTokens: group.cacheWriteTokens,
      billableRequests: group.billableRequests,
    }),
    costEvaluatedRequests: Math.max(0, Number(group.billableRequests) || 0),
    costTotalRequests: Math.max(0, Number(group.billableRequests) || 0),
    expressionErrorRequests: 0,
    costPartial: false,
  };
}

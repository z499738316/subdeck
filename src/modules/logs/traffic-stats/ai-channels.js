/*
 * AI 渠道归属、分组与费用汇总（S4-1 自 src/logs.js 移出，口径不变）。
 *
 * 输入是 ai-queries.js 的原始分组行与当前 ai_model 资源；输出 channels /
 * accessChannels 所需的渠道行与总费用状态。资源的 slug、表达式、单价只在
 * pricingById 内部使用，不出现在返回值中。
 */
import { aiDefaultBillingUnitSize } from '../../../shared/ai/protocol/index.js';
import {
  aiEffectivePricingForRow,
  aiModelRows,
  parseAiModelsColumn,
} from '../../../shared/ai/models.js';
import { loadHolidayCalendar } from '../../holidays/service.js';
import {
  EXPRESSION_MAX_ROWS_ENV,
  EXPRESSION_TIME_BUDGET_ENV,
  channelCostFields,
  envPositiveIntAny,
} from './cost.js';

/* 费用按当前资源价格回算；找不到当前资源的分组无法定价。 */
function pricingFromRow(row) {
  const modelType = String(row.ai_model_type || 'chat');
  const models = parseAiModelsColumn(row.ai_models) || [];
  return {
    slug: String(row.slug || ''),
    configured: Boolean(row.ai_pricing_configured),
    mode:
      row.ai_billing_mode === 'per_request' ||
      row.ai_billing_mode === 'per_unit' ||
      row.ai_billing_mode === 'expression'
        ? row.ai_billing_mode
        : 'usage',
    expression: typeof row.ai_billing_expression === 'string' ? row.ai_billing_expression : '',
    input: Number(row.ai_price_input) || 0,
    output: Number(row.ai_price_output) || 0,
    cacheWrite: Number(row.ai_price_cache_write) || 0,
    cacheRead: Number(row.ai_price_cache_read) || 0,
    request: Number(row.ai_price_request) || 0,
    multiplier: Number(row.ai_multiplier) || 0,
    modelType,
    models,
    modelMirror: String(row.ai_model || ''),
    unit: String(row.ai_billing_unit || ''),
    unitSize:
      Number.isSafeInteger(Number(row.ai_billing_unit_size)) && Number(row.ai_billing_unit_size) > 0
        ? Number(row.ai_billing_unit_size)
        : aiDefaultBillingUnitSize(modelType, String(row.ai_billing_unit || '')),
    unitPrice: Number(row.ai_billing_unit_price) || 0,
  };
}

/**
 * 按分组的对外名（映射）解析命中行的有效定价（2026-11-26 契约）：
 * 行 configured=true 整份使用行内价格/单位；否则未计费；单位按行类型默认。
 * 找不到条目时沿用资源级旧口径回算（仅历史日志/迁移前数据）。
 */
function pricingForGroupModel(pricing, model) {
  if (!pricing) return pricing;
  const ai = {
    modelType: pricing.modelType,
    models: pricing.models,
    model: pricing.modelMirror,
    pricing,
  };
  const name = String(model ?? '').trim();
  const row = name
    ? aiModelRows(ai).find((item) => item.mappings.includes(name) || item.model === name) || null
    : null;
  const effective = row
    ? aiEffectivePricingForRow(ai, row)
    : { ...pricing, configured: Boolean(pricing.configured) };
  return {
    ...pricing,
    modelType: row ? row.effectiveType : pricing.modelType,
    configured: effective.configured,
    mode: effective.mode,
    expression: effective.expression,
    input: effective.input,
    output: effective.output,
    cacheWrite: effective.cacheWrite,
    cacheRead: effective.cacheRead,
    request: effective.request,
    multiplier: effective.multiplier,
    unit: effective.unit,
    unitSize: effective.unitSize,
    unitPrice: effective.unitPrice,
  };
}

export function buildResourceMaps(aiResources) {
  const resourceById = new Map(
    aiResources.map((row) => [Number(row.id), String(row.name || '').trim()]),
  );
  const resourceBySlug = new Map(
    aiResources.map((row) => [
      String(row.slug || ''),
      { id: Number(row.id), name: String(row.name || '').trim() },
    ]),
  );
  const pricingById = new Map(aiResources.map((row) => [Number(row.id), pricingFromRow(row)]));
  return { resourceById, resourceBySlug, pricingById };
}

/*
 * 把原始归属键归一到「当前资源 ID」：
 * - resource_id / resource_slug 指向同一资源时合并为 id:<id>，避免同一渠道
 *   因不同版本写入 ID 或 slug 而被拆成两行；
 * - 资源已删除时回退历史名称，仍无法归属才归入「未记录渠道」。
 */
function resolveChannel({ resourceById, resourceBySlug }, key, histName, histModelName) {
  if (key.startsWith('id:')) {
    const id = Number(key.slice(3));
    const current = resourceById.get(id);
    if (current) return { key: `id:${id}`, name: current, resourceId: id };
  } else if (key.startsWith('slug:')) {
    const current = resourceBySlug.get(key.slice(5));
    if (current) {
      return { key: `id:${current.id}`, name: current.name, resourceId: current.id };
    }
  }
  const historical = histName || histModelName;
  if (historical) return { key: `hist:${historical}`, name: historical, resourceId: null };
  return { key: '', name: '未记录渠道', resourceId: null };
}

function emptyChannelGroup(resolved, model) {
  return {
    channelKey: resolved.key,
    channel: resolved.name,
    resourceId: resolved.resourceId,
    model,
    requests: 0,
    inputTokens: 0,
    billableInputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    errors: 0,
    streamRequests: 0,
    billableRequests: 0,
    latencySamples: 0,
    latencyTotal: 0,
    units: { characters: 0, audio_seconds: 0, images: 0, video_seconds: 0 },
    unitTokens: 0,
    unitRequests: 0,
    estimatedRequests: 0,
    costUnknownRequests: 0,
  };
}

function addChannelRow(group, row) {
  group.requests += Number(row.requests) || 0;
  group.inputTokens += Number(row.input_tokens) || 0;
  group.billableInputTokens += Number(row.billable_input_tokens) || 0;
  group.outputTokens += Number(row.output_tokens) || 0;
  group.cacheWriteTokens += Number(row.cache_write_tokens) || 0;
  group.cacheReadTokens += Number(row.cache_read_tokens) || 0;
  group.errors += Number(row.errors) || 0;
  group.streamRequests += Number(row.stream_requests) || 0;
  group.billableRequests += Number(row.billable_requests) || 0;
  group.units.characters += Number(row.unit_characters) || 0;
  group.units.audio_seconds += Number(row.unit_audio_seconds) || 0;
  group.units.images += Number(row.unit_images) || 0;
  group.units.video_seconds += Number(row.unit_video_seconds) || 0;
  group.unitTokens += Number(row.unit_tokens) || 0;
  group.unitRequests += Number(row.unit_requests) || 0;
  group.estimatedRequests += Number(row.unit_estimated_requests) || 0;
  group.costUnknownRequests += Number(row.unit_cost_unknown_requests) || 0;
  const samples = Number(row.latency_samples) || 0;
  group.latencySamples += samples;
  group.latencyTotal += (Number(row.avg_first_byte_ms) || 0) * samples;
}

export function groupAiChannels(aiChannels, maps) {
  const channelGroups = new Map();
  for (const row of aiChannels) {
    const resolved = resolveChannel(
      maps,
      row.channel_key || '',
      String(row.hist_name || '').trim(),
      String(row.hist_model_name || '').trim(),
    );
    const groupKey = `${resolved.key}|${row.model || ''}`;
    let group = channelGroups.get(groupKey);
    if (!group) {
      group = emptyChannelGroup(resolved, row.model || '');
      channelGroups.set(groupKey, group);
    }
    addChannelRow(group, row);
  }
  return channelGroups;
}

function channelRow(group, pricing, cost) {
  return {
    channelKey: group.channelKey,
    channel: group.channel,
    model: group.model,
    modelType: pricing?.modelType || '',
    requests: group.requests,
    billableRequests: group.billableRequests,
    units: {
      characters: group.units.characters,
      audioSeconds: group.units.audio_seconds,
      images: group.units.images,
      videoSeconds: group.units.video_seconds,
      requests: group.unitRequests,
      estimatedRequests: group.estimatedRequests,
      costUnknownRequests: group.costUnknownRequests,
    },
    estimatedRequests: group.estimatedRequests,
    costUnknownRequests: group.costUnknownRequests,
    inputTokens: group.inputTokens,
    billableInputTokens: group.billableInputTokens,
    outputTokens: group.outputTokens,
    cacheReadTokens: group.cacheReadTokens,
    cacheWriteTokens: group.cacheWriteTokens,
    errors: group.errors,
    avgFirstByteMs: group.latencySamples
      ? Math.round(group.latencyTotal / group.latencySamples)
      : 0,
    streamRequests: group.streamRequests,
    pricingConfigured: Boolean(pricing?.configured),
    billingConfigured: Boolean(pricing?.configured),
    billingMode: pricing ? pricing.mode : '',
    ...cost,
    costMessage: cost.statusReason || '',
  };
}

/*
 * 三种模式互斥，统一在这里产出渠道级 cost* 字段：
 * - usage：计费输入修正 OpenAI 缓存重复计费，token 费 + 请求附加费再乘倍率；
 * - per_request：计费请求数 × 每次价，不乘倍率；
 * - expression：逐条计费请求求值后求和，不叠加其他费用或倍率。
 */
export function buildAiChannelRows(channelGroups, pricingById, since) {
  const expressionMaxRows = envPositiveIntAny(EXPRESSION_MAX_ROWS_ENV, 50_000);
  const expressionBudgetMs = envPositiveIntAny(EXPRESSION_TIME_BUDGET_ENV, 1_500, 600_000);
  const expressionDeadline = Date.now() + expressionBudgetMs;
  let expressionCalendar = null;
  return [...channelGroups.values()]
    .map((group) => {
      const basePricing = group.resourceId == null ? null : pricingById.get(group.resourceId);
      const pricing = basePricing ? pricingForGroupModel(basePricing, group.model) : null;
      if (pricing?.configured && pricing.mode === 'expression' && !expressionCalendar) {
        expressionCalendar = loadHolidayCalendar();
      }
      const cost = channelCostFields({
        pricing,
        group,
        since,
        calendar: expressionCalendar,
        deadline: expressionDeadline,
        maxRows: expressionMaxRows,
      });
      return channelRow(group, pricing, cost);
    })
    .sort(
      (a, b) =>
        b.requests - a.requests ||
        a.channel.localeCompare(b.channel, 'zh-CN') ||
        a.model.localeCompare(b.model, 'zh-CN'),
    );
}

/*
 * AI 消耗明细只返回可归属分组；未归属请求不进入 channels，避免
 * 「未记录渠道」噪音。访问日志筛选需要独立的未过滤来源，见 accessChannels。
 */
export function summarizeAiCost(allAiChannelRows) {
  const aiChannelRows = allAiChannelRows.filter((row) => row.channelKey !== '');
  const unattributedRequests = allAiChannelRows
    .filter((row) => row.channelKey === '')
    .reduce((sum, row) => sum + row.requests, 0);
  const pricedRows = aiChannelRows.filter((row) => row.pricingConfigured);
  const numericCostRows = pricedRows.filter(
    (row) => row.estimatedCost !== null && Number.isFinite(Number(row.estimatedCost)),
  );
  const aiEstimatedCost = numericCostRows.length
    ? numericCostRows.reduce((sum, row) => sum + Number(row.estimatedCost), 0)
    : null;
  const aiCostPartial = pricedRows.some((row) => row.costPartial);
  const aiHasCostError = pricedRows.some((row) => row.costStatus === 'error');
  let aiCostStatus = 'unconfigured';
  if (pricedRows.length) {
    if (!numericCostRows.length && aiHasCostError) aiCostStatus = 'error';
    else if (aiCostPartial) aiCostStatus = 'partial';
    else aiCostStatus = 'configured';
  }
  const holidayDataMissingYears = [
    ...new Set(
      pricedRows
        .filter((row) => row.billingMode === 'expression')
        .flatMap((row) => row.missingYears || []),
    ),
  ].sort((a, b) => a - b);
  return {
    aiChannelRows,
    unattributedRequests,
    aiCostStatus,
    aiEstimatedCost,
    aiCostPartial,
    holidayDataMissingYears,
  };
}

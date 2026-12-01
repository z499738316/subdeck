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
    /* AI-3 费用定格：同一扫描产出的定格/旧记录/未计费计数。 */
    snapshotCost: 0,
    snapshotKnownRequests: 0,
    snapshotInvalidRequests: 0,
    snapshotUnknownRequests: 0,
    legacyEvalRequests: 0,
    legacyEvalBillableRequests: 0,
    legacyChargeBillableRequests: 0,
    legacyUnknownKeyRequests: 0,
    legacyBillableInputTokens: 0,
    legacyOutputTokens: 0,
    legacyCacheReadTokens: 0,
    legacyCacheWriteTokens: 0,
    legacyUnits: { characters: 0, audio_seconds: 0, images: 0, video_seconds: 0 },
    legacyUnitTokens: 0,
    legacyUnitRequests: 0,
    legacyUnitCostUnknown: 0,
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
  group.snapshotCost += Number(row.snapshot_cost) || 0;
  group.snapshotKnownRequests += Number(row.snapshot_known_requests) || 0;
  group.snapshotInvalidRequests += Number(row.snapshot_invalid_requests) || 0;
  group.snapshotUnknownRequests += Number(row.snapshot_unknown_requests) || 0;
  group.legacyUnknownKeyRequests += Number(row.legacy_unknown_key_requests) || 0;
  group.legacyChargeBillableRequests +=
    (Number(row.legacy_eval_billable_requests) || 0) -
    (Number(row.legacy_unknown_key_requests) || 0);
  group.legacyEvalRequests += Number(row.legacy_eval_requests) || 0;
  group.legacyEvalBillableRequests += Number(row.legacy_eval_billable_requests) || 0;
  group.legacyBillableInputTokens += Number(row.legacy_billable_input_tokens) || 0;
  group.legacyOutputTokens += Number(row.legacy_output_tokens) || 0;
  group.legacyCacheReadTokens += Number(row.legacy_cache_read_tokens) || 0;
  group.legacyCacheWriteTokens += Number(row.legacy_cache_write_tokens) || 0;
  group.legacyUnits.characters += Number(row.legacy_unit_characters) || 0;
  group.legacyUnits.audio_seconds += Number(row.legacy_unit_audio_seconds) || 0;
  group.legacyUnits.images += Number(row.legacy_unit_images) || 0;
  group.legacyUnits.video_seconds += Number(row.legacy_unit_video_seconds) || 0;
  group.legacyUnitTokens += Number(row.legacy_unit_tokens) || 0;
  group.legacyUnitRequests += Number(row.legacy_unit_requests) || 0;
  group.legacyUnitCostUnknown += Number(row.legacy_unit_cost_unknown_requests) || 0;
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
    legacyCostRequests: cost.legacyCostRequests,
  };
}

/*
 * 旧记录回算的分组视图：只把旧记录（三个状态键都没有）的聚合交给改动前的算法。
 * 按单位/表达式渠道把「只带 cost_unknown 的旧非对话行」也留在回算集合里，
 * 由原算法按其既有未知口径处理（AC4-1 全旧数据逐项不变）；按量/按次渠道
 * 把这类行当作定格未知（B），不参与回算金额。
 */
function legacyGroupFor(group, pricing) {
  const evalMode =
    !pricing?.configured || pricing.mode === 'per_unit' || pricing.mode === 'expression';
  const num = (value, fallback) => Number(value ?? fallback) || 0;
  return {
    ...group,
    billableRequests: evalMode
      ? num(group.legacyEvalBillableRequests, group.billableRequests)
      : num(group.legacyChargeBillableRequests, group.billableRequests),
    billableInputTokens: num(group.legacyBillableInputTokens, group.billableInputTokens),
    outputTokens: num(group.legacyOutputTokens, group.outputTokens),
    cacheReadTokens: num(group.legacyCacheReadTokens, group.cacheReadTokens),
    cacheWriteTokens: num(group.legacyCacheWriteTokens, group.cacheWriteTokens),
    unitRequests: num(group.legacyUnitRequests, group.unitRequests),
    unitTokens: num(group.legacyUnitTokens, group.unitTokens),
    units: {
      characters: num(group.legacyUnits?.characters, group.units?.characters),
      audio_seconds: num(group.legacyUnits?.audio_seconds, group.units?.audio_seconds),
      images: num(group.legacyUnits?.images, group.units?.images),
      video_seconds: num(group.legacyUnits?.video_seconds, group.units?.video_seconds),
    },
    costUnknownRequests: num(group.legacyUnitCostUnknown, group.costUnknownRequests),
  };
}

function legacyCostRequestsOf({ legacy, group, pricing, treatUnknownAsLegacy }) {
  if (!pricing?.configured) return 0;
  if (legacy.estimatedCost === null || !Number.isFinite(Number(legacy.estimatedCost))) return 0;
  if (pricing.mode === 'expression') {
    return Math.max(
      0,
      (Number(legacy.costEvaluatedRequests) || 0) -
        (Number(legacy.expressionErrorRequests) || 0) -
        (Number(legacy.costUnknownRequests) || 0),
    );
  }
  const count = treatUnknownAsLegacy
    ? Number(group.legacyEvalBillableRequests ?? group.billableRequests) || 0
    : Number(group.legacyChargeBillableRequests ?? group.billableRequests) || 0;
  return Math.max(0, count);
}

/*
 * 每个费用字段 = 定格部分 + 旧记录部分；旧记录部分只看旧记录。
 * 全旧数据下 legacy 就是改动前的返回值，这里只追加 legacyCostRequests，
 * 原有键值与顺序不变（AC4-1）。
 */
function mergeChannelCost({ legacy, group, pricing }) {
  const mode = pricing?.mode || '';
  const treatUnknownAsLegacy = mode === 'per_unit' || mode === 'expression';
  const known = Number(group.snapshotKnownRequests) || 0;
  const invalidCost = Number(group.snapshotInvalidRequests) || 0;
  const unknownKey = treatUnknownAsLegacy ? 0 : Number(group.snapshotUnknownRequests) || 0;
  const snapshotUnknown = invalidCost + unknownKey;
  const snapshotCost = Number(group.snapshotCost) || 0;
  const legacyAmount = legacy.estimatedCost;
  const legacyHasAmount = legacyAmount !== null && Number.isFinite(Number(legacyAmount));
  // 直接调用 buildAiChannelRows 的旧测试/调用方可能没有新字段：按「有旧记录金额」兜底。
  const legacyEvalRequests = Number(group.legacyEvalRequests ?? (legacyHasAmount ? 1 : 0)) || 0;
  const legacyChargeBillable =
    Number(group.legacyChargeBillableRequests ?? group.billableRequests) || 0;
  const onlyUnknownRows =
    unknownKey > 0 &&
    known === 0 &&
    legacyChargeBillable === 0 &&
    legacyEvalRequests === unknownKey;
  const legacyProvidesAmount = legacyHasAmount && legacyEvalRequests > 0 && !onlyUnknownRows;
  const hasNumeric = known > 0 || legacyProvidesAmount;
  const hasRows = known > 0 || invalidCost > 0 || unknownKey > 0 || legacyEvalRequests > 0;

  let status;
  if (!hasRows) status = legacy.costStatus;
  else if (hasNumeric) {
    status =
      snapshotUnknown > 0 || legacy.costStatus === 'partial' || legacy.costStatus === 'error'
        ? 'partial'
        : 'configured';
  } else {
    status = snapshotUnknown > 0 || legacy.costStatus === 'error' ? 'error' : 'unconfigured';
  }
  let message = legacy.statusReason || '';
  if (!message) {
    if (status === 'error') message = '存在费用未知的请求，未计入总计';
    else if (status === 'partial') message = '部分请求费用未知，实际费用可能更高';
  }

  const merged = { ...legacy };
  merged.costStatus = status;
  merged.estimatedCost = hasNumeric
    ? (legacyProvidesAmount ? Number(legacyAmount) : 0) + snapshotCost
    : null;
  merged.costEvaluatedRequests = (Number(legacy.costEvaluatedRequests) || 0) + known;
  merged.costTotalRequests = (Number(legacy.costTotalRequests) || 0) + known + snapshotUnknown;
  if ('costUnknownRequests' in legacy || snapshotUnknown > 0) {
    merged.costUnknownRequests = (Number(legacy.costUnknownRequests) || 0) + snapshotUnknown;
  }
  merged.costPartial = status === 'partial' || status === 'error';
  if (message) merged.statusReason = message;
  else if ('statusReason' in legacy) merged.statusReason = '';
  merged.legacyCostRequests = legacyCostRequestsOf({
    legacy,
    group,
    pricing,
    treatUnknownAsLegacy,
  });
  return merged;
}

/*
 * 三种模式互斥，统一在这里产出渠道级 cost* 字段：
 * - usage：计费输入修正 OpenAI 缓存重复计费，token 费 + 请求附加费再乘倍率；
 * - per_request：计费请求数 × 每次价，不乘倍率；
 * - expression：逐条计费请求求值后求和，不叠加其他费用或倍率。
 * 费用 = 定格之和 + 旧记录回算；旧记录回算复用上面的单模式算法。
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
      const legacy = channelCostFields({
        pricing,
        group: legacyGroupFor(group, pricing),
        since,
        calendar: expressionCalendar,
        deadline: expressionDeadline,
        maxRows: expressionMaxRows,
      });
      return channelRow(group, pricing, mergeChannelCost({ legacy, group, pricing }));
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
 * 总计参与行 = 有定格已知金额、有定格未知、或当前已配置计费的渠道行；
 * 只有未计费行的渠道行不参与（01 §4.5）。
 */
export function summarizeAiCost(allAiChannelRows) {
  const aiChannelRows = allAiChannelRows.filter((row) => row.channelKey !== '');
  const unattributedRequests = allAiChannelRows
    .filter((row) => row.channelKey === '')
    .reduce((sum, row) => sum + row.requests, 0);
  const participatingRows = aiChannelRows.filter(
    (row) => row.pricingConfigured || row.costEvaluatedRequests > 0 || row.costUnknownRequests > 0,
  );
  const numericCostRows = participatingRows.filter(
    (row) => row.estimatedCost !== null && Number.isFinite(Number(row.estimatedCost)),
  );
  const aiEstimatedCost = numericCostRows.length
    ? numericCostRows.reduce((sum, row) => sum + Number(row.estimatedCost), 0)
    : null;
  const aiCostPartial = participatingRows.some((row) => row.costPartial);
  const aiHasCostError = participatingRows.some((row) => row.costStatus === 'error');
  let aiCostStatus = 'unconfigured';
  if (participatingRows.length) {
    if (!numericCostRows.length && aiHasCostError) aiCostStatus = 'error';
    else if (aiCostPartial) aiCostStatus = 'partial';
    else aiCostStatus = 'configured';
  }
  const aiLegacyCostRequests = aiChannelRows.reduce(
    (sum, row) => sum + (Number(row.legacyCostRequests) || 0),
    0,
  );
  const holidayDataMissingYears = [
    ...new Set(
      participatingRows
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
    aiLegacyCostRequests,
    holidayDataMissingYears,
  };
}

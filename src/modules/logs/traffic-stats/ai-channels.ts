/*
 * AI 渠道归属、分组与费用汇总（S4-1 自 src/logs.js 移出）。
 *
 * 输入是 ai-queries.js 的原始分组行与当前 ai_model 资源；输出 channels /
 * accessChannels 所需的渠道行与总费用状态。资源的 slug、表达式、单价只在
 * pricingById 内部用于当前配置状态，不再参与费用回算。
 *
 * AI-3（2026-12-01 需求变更）：统计只读访问日志里定格的费用。
 * 计费行按 01 §4.4 归四类：合法定格金额（known）、定格未知（invalid +
 * unknown_key + no_key）、未计费（视同不存在）。无键行不回算。
 */
import type { AiModelEntry } from '../../../types/ai.js';
import { aiDefaultBillingUnitSize } from '../../../shared/ai/protocol/index.js';
import {
  aiEffectivePricingForRow,
  aiModelRows,
  parseAiModelsColumn,
} from '../../../shared/ai/models.js';

const UNKNOWN_MESSAGE = '存在费用未知的请求，未计入总计';
const PARTIAL_MESSAGE = '部分请求费用未知，实际费用可能更高';

/* resources 行的 SQL 列形状：文本/枚举列按列类型标注，数值字段经 Number 归一。 */
interface AiResourceRow {
  id?: unknown;
  slug?: unknown;
  name?: unknown;
  ai_model?: unknown;
  ai_models?: unknown;
  ai_model_type?: unknown;
  ai_pricing_configured?: unknown;
  ai_billing_mode?: string | null;
  ai_billing_expression?: unknown;
  ai_price_input?: unknown;
  ai_price_output?: unknown;
  ai_price_cache_write?: unknown;
  ai_price_cache_read?: unknown;
  ai_price_request?: unknown;
  ai_multiplier?: unknown;
  ai_billing_unit?: unknown;
  ai_billing_unit_size?: unknown;
  ai_billing_unit_price?: unknown;
}

interface PricingView {
  slug: string;
  configured: boolean;
  mode: string;
  expression: string;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  request: number;
  multiplier: number;
  modelType: string;
  models: AiModelEntry[];
  modelMirror: string;
  unit: string;
  unitSize: number;
  unitPrice: number;
}

interface ResourceBySlugEntry {
  id: number;
  name: string;
}

interface ResourceMaps {
  resourceById: Map<number, string>;
  resourceBySlug: Map<string, ResourceBySlugEntry>;
  pricingById: Map<number, PricingView>;
}

interface ResolvedChannel {
  key: string;
  name: string;
  resourceId: number | null;
}

interface UnitTotals {
  characters: number;
  audio_seconds: number;
  images: number;
  video_seconds: number;
}

interface ChannelGroup {
  channelKey: string;
  channel: string;
  resourceId: number | null;
  model: string;
  requests: number;
  inputTokens: number;
  billableInputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  errors: number;
  streamRequests: number;
  billableRequests: number;
  latencySamples: number;
  latencyTotal: number;
  units: UnitTotals;
  unitTokens: number;
  unitRequests: number;
  estimatedRequests: number;
  costUnknownRequests: number;
  snapshotCost: number;
  snapshotKnownRequests: number;
  snapshotInvalidRequests: number;
  snapshotUnknownRequests: number;
  snapshotNoKeyRequests: number;
}

/* ai-queries 渠道分组行的 SQL 列形状（分组键与历史名称由 SQL 产出）。 */
interface AiChannelRow {
  channel_key?: string | null;
  hist_name?: string | null;
  hist_model_name?: string | null;
  model?: string | null;
  requests?: unknown;
  input_tokens?: unknown;
  billable_input_tokens?: unknown;
  output_tokens?: unknown;
  cache_write_tokens?: unknown;
  cache_read_tokens?: unknown;
  errors?: unknown;
  stream_requests?: unknown;
  billable_requests?: unknown;
  unit_characters?: unknown;
  unit_audio_seconds?: unknown;
  unit_images?: unknown;
  unit_video_seconds?: unknown;
  unit_tokens?: unknown;
  unit_requests?: unknown;
  unit_estimated_requests?: unknown;
  unit_cost_unknown_requests?: unknown;
  snapshot_cost?: unknown;
  snapshot_known_requests?: unknown;
  snapshot_invalid_requests?: unknown;
  snapshot_unknown_requests?: unknown;
  snapshot_no_key_requests?: unknown;
  latency_samples?: unknown;
  avg_first_byte_ms?: unknown;
}

interface ChannelCostFields {
  costStatus: string;
  estimatedCost: number | null;
  costEvaluatedRequests: number;
  costTotalRequests: number;
  expressionErrorRequests: number;
  costPartial: boolean;
  costUnknownRequests: number;
  costMessage: string;
}

/* 费用按当前资源配置展示状态；找不到当前资源的分组无法判断是否已配置。 */
function pricingFromRow(row: AiResourceRow): PricingView {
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
 */
function pricingForGroupModel(pricing: PricingView | null, model: unknown): PricingView | null {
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

export function buildResourceMaps(aiResources: ReadonlyArray<AiResourceRow>): ResourceMaps {
  const resourceById = new Map(
    aiResources.map((row): [number, string] => [Number(row.id), String(row.name || '').trim()]),
  );
  const resourceBySlug = new Map(
    aiResources.map((row): [string, ResourceBySlugEntry] => [
      String(row.slug || ''),
      { id: Number(row.id), name: String(row.name || '').trim() },
    ]),
  );
  const pricingById = new Map(
    aiResources.map((row): [number, PricingView] => [Number(row.id), pricingFromRow(row)]),
  );
  return { resourceById, resourceBySlug, pricingById };
}

/*
 * 把原始归属键归一到「当前资源 ID」：
 * - resource_id / resource_slug 指向同一资源时合并为 id:<id>，避免同一渠道
 *   因不同版本写入 ID 或 slug 而被拆成两行；
 * - 资源已删除时回退历史名称，仍无法归属才归入「未记录渠道」。
 */
function resolveChannel(
  { resourceById, resourceBySlug }: ResourceMaps,
  key: string,
  histName: string,
  histModelName: string,
): ResolvedChannel {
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

function emptyChannelGroup(resolved: ResolvedChannel, model: string): ChannelGroup {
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
    /* AI-3 费用定格：同一扫描产出的定格金额与未知分类计数。 */
    snapshotCost: 0,
    snapshotKnownRequests: 0,
    snapshotInvalidRequests: 0,
    snapshotUnknownRequests: 0,
    snapshotNoKeyRequests: 0,
  };
}

function addChannelRow(group: ChannelGroup, row: AiChannelRow): void {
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
  group.snapshotNoKeyRequests += Number(row.snapshot_no_key_requests) || 0;
  const samples = Number(row.latency_samples) || 0;
  group.latencySamples += samples;
  group.latencyTotal += (Number(row.avg_first_byte_ms) || 0) * samples;
}

export function groupAiChannels(
  aiChannels: ReadonlyArray<AiChannelRow>,
  maps: ResourceMaps,
): Map<string, ChannelGroup> {
  const channelGroups = new Map<string, ChannelGroup>();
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

/*
 * 渠道费用字段的唯一出口（01 §4.4 判定表）：
 * - known = A 行数，unknown = B（非法 cost / cost_unknown）+ D（无键）行数；
 * - 未计费行视同不存在，不进入任何费用计数；
 * - 没有合法定格金额的回算路径。
 */
function channelCostFields(group: ChannelGroup, pricing: PricingView | null): ChannelCostFields {
  const known = Number(group.snapshotKnownRequests) || 0;
  const unknown =
    (Number(group.snapshotInvalidRequests) || 0) +
    (Number(group.snapshotUnknownRequests) || 0) +
    (Number(group.snapshotNoKeyRequests) || 0);
  const total = known + unknown;
  const configured = Boolean(pricing?.configured);
  let costStatus: string;
  let estimatedCost: number | null;
  let costMessage = '';
  if (known > 0) {
    estimatedCost = Number(group.snapshotCost) || 0;
    if (unknown > 0) {
      costStatus = 'partial';
      costMessage = PARTIAL_MESSAGE;
    } else {
      costStatus = 'configured';
    }
  } else if (unknown > 0) {
    costStatus = 'error';
    estimatedCost = null;
    costMessage = UNKNOWN_MESSAGE;
  } else {
    costStatus = configured ? 'configured' : 'unconfigured';
    estimatedCost = configured ? 0 : null;
  }
  return {
    costStatus,
    estimatedCost,
    costEvaluatedRequests: known,
    costTotalRequests: total,
    expressionErrorRequests: 0,
    costPartial: costStatus === 'partial' || costStatus === 'error',
    costUnknownRequests: unknown,
    costMessage,
  };
}

function channelRow(group: ChannelGroup, pricing: PricingView | null) {
  const costFields = channelCostFields(group, pricing);
  const { costUnknownRequests, ...restCostFields } = costFields;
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
    costUnknownRequests,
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
    ...restCostFields,
  };
}

type ChannelRow = ReturnType<typeof channelRow>;

/*
 * 每个渠道行只读 SQL 聚合出的定格计数；当前 pricing 只用于展示
 * pricingConfigured / billingMode / modelType，不参与费用计算。
 */
export function buildAiChannelRows(
  channelGroups: Map<string, ChannelGroup>,
  pricingById: Map<number, PricingView>,
): ChannelRow[] {
  return [...channelGroups.values()]
    .map((group) => {
      const basePricing = group.resourceId == null ? null : pricingById.get(group.resourceId);
      const pricing = basePricing ? pricingForGroupModel(basePricing, group.model) : null;
      return channelRow(group, pricing);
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
 * 总计参与行 = 当前已配置计费、有定格已知金额、或有定格未知的渠道行；
 * 只有未计费行的渠道行不参与（01 §4.5）。
 */
export function summarizeAiCost(allAiChannelRows: ReadonlyArray<ChannelRow>) {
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
  return {
    aiChannelRows,
    unattributedRequests,
    aiCostStatus,
    aiEstimatedCost,
    aiCostPartial,
  };
}

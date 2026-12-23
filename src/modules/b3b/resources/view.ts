/*
 * B3b resources 视图白名单（01 §6.1）：只输出登记字段。
 * 列表去掉 content；任何视图都不含 apiKey/keyCipher/accessToken/mergedInto。
 */
import { computeStats } from './content.js';
import {
  aiBillingUnitCompatible,
  aiDefaultBillingUnit,
  aiDefaultBillingUnitSize,
  aiEndpointInfo,
  defaultAiEndpoints,
  inferAiModelType,
  normalizeAiAuthMode,
  normalizeAiBillingUnit,
  normalizeAiEndpointType,
  normalizeAiModelType,
} from '../../../shared/ai/protocol/index.js';
import {
  aiEndpointUnion,
  aiModelCount,
  normalizeAiModelEntry,
  parseAiModelsColumn,
} from '../../../shared/ai/models.js';
import { sanitizeTtsTypeConfigForRead } from './ai-config/tts-config.js';
import { isPlainObject } from '../../../shared/object.js';
import type { AiModelEndpoint, AiModelEntry } from '../../../types/ai.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { ResourceRow } from './repository.js';
import type { ResourceStats } from './content.js';

export interface PricingView {
  mode: string;
  expression: string;
  modeUnknown?: boolean;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  request: number;
  multiplier: number;
  configured: boolean;
  unit?: string;
  unitSize?: number;
  unitPrice?: number;
  [key: string]: unknown;
}

export interface AiView {
  protocol: string;
  endpoints: AiModelEndpoint[];
  baseUrl: string;
  model: string;
  models: AiModelEntry[];
  modelType: string;
  typeConfig: Record<string, unknown>;
  limits: Record<string, unknown>;
  auth: string;
  thinkingPolicy: string;
  hasKey: boolean;
  pricing: PricingView;
  [key: string]: unknown;
}

export interface TvboxView {
  epgTemplate: string;
  logoTemplate: string;
}

export interface ResourceView {
  id: number;
  slug?: string;
  name?: string;
  kind?: string;
  ruleType?: string;
  behavior?: string | null;
  format?: string | null;
  interval?: number;
  description?: string;
  sourceUrl?: string;
  sourceAutoUpdate?: boolean;
  sourceInterval?: number;
  sourceSyncedAt?: string;
  sourceCheckedAt?: string;
  sourceError?: string;
  ai?: AiView | null;
  tvbox?: TvboxView | null;
  enabled?: boolean;
  revision?: number;
  createdAt?: string | null;
  updatedAt?: string | null;
  content?: string;
  stats?: ResourceStats;
  [key: string]: unknown;
}

export interface ViewOptions {
  includeContent?: boolean;
  hasKey?: boolean;
}

function parseJson(value: string | null | undefined) {
  if (value === null || value === undefined) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * 库内类型 → 展示类型（B4 读侧映射）：迁移残留的 `mihomo_rules` 与 `rules` 同桶。
 * 统计分桶、校验归一与列表筛选共用此映射，保证「统计与列表同口径」；
 * 映射方向只允许「库内旧值 → 标准值」，对外 kind 查询参数白名单不变。
 */
export function displayKindOf(kind: string): string {
  return kind === 'mihomo_rules' ? 'rules' : kind;
}

function parseEndpoints(value: string | null | undefined, protocol: unknown): AiModelEndpoint[] {
  const list = parseJson(value);
  if (!Array.isArray(list) || !list.length) return defaultAiEndpoints(protocol);
  const seen = new Set();
  return list
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const type = normalizeAiEndpointType(item.type);
      if (type.error) return null;
      const path = String(item.path ?? '').trim();
      if (!path) return null;
      const info = aiEndpointInfo(type.value ?? '');
      let name = String(item.name ?? '').trim() || info?.short || type.value;
      if (seen.has(name)) {
        let suffix = 2;
        while (seen.has(`${name}-${suffix}`)) suffix += 1;
        name = `${name}-${suffix}`;
      }
      seen.add(name);
      return { name, type: type.value, path, method: String(item.method || 'POST').toUpperCase() };
    })
    .filter((item): item is AiModelEndpoint => item !== null);
}

function parseObject(value: string | null | undefined): Record<string, unknown> {
  const parsed = parseJson(value);
  return isPlainObject(parsed) ? parsed : {};
}

function modelsView(row: ResourceRow): AiModelEntry[] {
  const parsed = parseAiModelsColumn(row.ai_models);
  if (parsed) return parsed;
  const model = String(row.ai_model || '').trim();
  return model ? [normalizeAiModelEntry({ model })] : [];
}

function normalizeBillingMode(value: unknown): string {
  return value === 'per_request' || value === 'per_unit' || value === 'expression'
    ? value
    : 'usage';
}

/** 与 2.x 管理端读取形状保持一致（chat 9 键；按单位/非对话带单位字段）。 */
function pricingView(row: ResourceRow, modelType: string): PricingView {
  const mode = normalizeBillingMode(row.ai_billing_mode);
  const defaultUnit = aiDefaultBillingUnit(modelType);
  const storedUnit = String(row.ai_billing_unit || '').trim();
  const unit = aiBillingUnitCompatible(modelType, storedUnit) ? storedUnit : defaultUnit;
  const size = Number(row.ai_billing_unit_size);
  const pricing: PricingView = {
    mode,
    expression: typeof row.ai_billing_expression === 'string' ? row.ai_billing_expression : '',
    ...(row.ai_billing_mode !== undefined &&
    row.ai_billing_mode !== null &&
    !['usage', 'per_request', 'per_unit', 'expression'].includes(row.ai_billing_mode)
      ? { modeUnknown: true }
      : {}),
    input: Number(row.ai_price_input) || 0,
    output: Number(row.ai_price_output) || 0,
    cacheWrite: Number(row.ai_price_cache_write) || 0,
    cacheRead: Number(row.ai_price_cache_read) || 0,
    request: Number(row.ai_price_request) || 0,
    multiplier:
      row.ai_multiplier === undefined || row.ai_multiplier === null
        ? 1
        : Number(row.ai_multiplier) || 0,
    configured: Boolean(row.ai_pricing_configured),
  };
  if (modelType !== 'chat' || mode === 'per_unit') {
    pricing.unit = normalizeAiBillingUnit(unit, defaultUnit);
    pricing.unitSize =
      Number.isSafeInteger(size) && size > 0 ? size : aiDefaultBillingUnitSize(modelType, unit);
    pricing.unitPrice = Number(row.ai_billing_unit_price) || 0;
  }
  return pricing;
}

export function aiView(row: ResourceRow, { hasKey = false }: ViewOptions = {}): AiView | null {
  if (row.kind !== 'ai_model') return null;
  const protocol = row.ai_protocol || 'anthropic';
  const endpoints = parseEndpoints(row.ai_endpoints, protocol);
  const storedType = String(row.ai_model_type || '').trim();
  const modelType = storedType
    ? normalizeAiModelType(storedType)
    : inferAiModelType({ endpoints, model: row.ai_model || '' });
  const models = modelsView(row);
  const storedTypeConfig = parseObject(row.ai_type_config);
  const isTts = modelType === 'tts' || models.some((entry) => (entry.type || modelType) === 'tts');
  return {
    protocol,
    endpoints,
    baseUrl: row.ai_base_url || '',
    model: row.ai_model || '',
    models,
    modelType,
    typeConfig: isTts ? sanitizeTtsTypeConfigForRead(storedTypeConfig) : storedTypeConfig,
    limits: parseObject(row.ai_limits),
    auth: normalizeAiAuthMode(row.ai_auth),
    thinkingPolicy: row.ai_thinking_policy || 'auto',
    hasKey: Boolean(hasKey),
    pricing: pricingView(row, modelType),
  };
}

function tvboxView(row: ResourceRow): TvboxView | null {
  if (row.kind !== 'tvbox_json') return null;
  return {
    epgTemplate: row.tvbox_epg_template || '',
    logoTemplate: row.tvbox_logo_template || '',
  };
}

function statsFor(view: {
  kind?: string;
  ruleType?: unknown;
  format?: unknown;
  content?: string | null;
  ai?: AiView | null;
}): ResourceStats {
  return computeStats({
    kind: view.kind,
    ruleType: view.ruleType,
    format: view.format,
    content: view.content,
    ai: view.ai,
  });
}

/** 数据行 → ResourceView（详情含 content；列表用 includeContent:false）。 */
export function resourceView(row: ResourceRow, options?: ViewOptions): ResourceView;
export function resourceView(row: ResourceRow | null, options?: ViewOptions): ResourceView | null;
export function resourceView(
  row: ResourceRow | null,
  { includeContent = true, hasKey = false }: ViewOptions = {},
): ResourceView | null {
  if (!row) return null;
  const ai = aiView(row, { hasKey });
  const view: ResourceView = {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    kind: displayKindOf(String(row.kind || '')),
    ruleType: row.kind === 'rules' ? row.rule_type || 'proxy' : '',
    behavior: row.behavior,
    format: row.format,
    interval: Number(row.interval),
    description: row.description || '',
    sourceUrl: row.source_url || '',
    sourceAutoUpdate: row.source_auto_update === undefined ? true : Boolean(row.source_auto_update),
    sourceInterval: Number(row.source_interval) || 21600,
    sourceSyncedAt: row.source_synced_at || '',
    sourceCheckedAt: row.source_checked_at || '',
    sourceError: row.source_error || '',
    ai,
    tvbox: tvboxView(row),
    enabled: Boolean(row.enabled),
    revision: Number(row.revision),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeContent) view.content = String(row.content ?? '');
  view.stats = statsFor({ ...view, content: row.content ?? '' });
  return view;
}

export function resourceSummary(
  row: ResourceRow,
  { hasKey = false }: ViewOptions = {},
): ResourceView | null {
  return resourceView(row, { includeContent: false, hasKey });
}

export function resourceListStatsRows(db: PlatformDatabase): ResourceRow[] {
  return db
    .prepare(
      `SELECT id, kind, rule_type, enabled, source_url, ai_protocol, ai_endpoints, ai_models, ai_model_type, ai_model
       FROM resources WHERE merged_into IS NULL`,
    )
    .all() as unknown as ResourceRow[];
}

const AI_MODEL_TYPES = [
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
] as const;

function rowAiTypes(row: ResourceRow): string[] {
  const entries = parseAiModelsColumn(row.ai_models) || [];
  const fallbackModel = String(row.ai_model || '').trim();
  const list = entries.length ? entries : fallbackModel ? [{ model: fallbackModel, type: '' }] : [];
  const resourceType = normalizeAiModelType(row.ai_model_type);
  return [
    ...new Set(
      list.map((entry) => normalizeAiModelType((entry as { type?: unknown }).type || resourceType)),
    ),
  ];
}

const RESOURCE_KINDS = [
  'rules',
  'tvbox_json',
  'legado_book_source',
  'opml',
  'raw',
  'ai_model',
] as const;
const RESOURCE_RULE_TYPES = ['proxy', 'replace', 'toc'] as const;

interface ResourceGroupStats {
  total: number;
  enabled: number;
  disabled: number;
  thirdParty: number;
}

function emptyGroupStats(): ResourceGroupStats {
  return { total: 0, enabled: 0, disabled: 0, thirdParty: 0 };
}

function groupStatsOf(keys: readonly string[]): Record<string, ResourceGroupStats> {
  return Object.fromEntries(keys.map((key) => [key, emptyGroupStats()]));
}

function addGroupStats(
  group: ResourceGroupStats | undefined,
  enabled: boolean,
  thirdParty: boolean,
): void {
  if (!group) return;
  group.total += 1;
  if (enabled) group.enabled += 1;
  else group.disabled += 1;
  if (thirdParty) group.thirdParty += 1;
}

/**
 * 资源列表全量统计（meta.stats，不受分页/搜索影响）。
 * 分桶用 displayKindOf 映射后的类型（B4）：残留 mihomo_rules 归入 rules，
 * 与列表 `?kind=rules` 的筛选同口径；kinds/byKind 只保留标准键，
 * 未知类型不动态新增键（T13）。
 */
export function resourceListStats(db: PlatformDatabase) {
  const rows = resourceListStatsRows(db);
  const stats = {
    total: rows.length,
    enabled: 0,
    disabled: 0,
    thirdParty: 0,
    kinds: Object.fromEntries(RESOURCE_KINDS.map((kind) => [kind, 0])) as Record<string, number>,
    ruleTypes: Object.fromEntries(RESOURCE_RULE_TYPES.map((type) => [type, 0])) as Record<
      string,
      number
    >,
    byKind: groupStatsOf(RESOURCE_KINDS),
    byRuleType: groupStatsOf(RESOURCE_RULE_TYPES),
    aiTypes: Object.fromEntries(AI_MODEL_TYPES.map((type) => [type, 0])) as Record<string, number>,
    aiEnabled: { all: 0, on: 0, off: 0 },
    aiModels: 0,
    aiEndpoints: 0,
  };
  for (const row of rows) {
    const enabled = Boolean(row.enabled);
    const thirdParty = Boolean(row.source_url);
    if (enabled) stats.enabled += 1;
    else stats.disabled += 1;
    if (thirdParty) stats.thirdParty += 1;
    const kind = displayKindOf(String(row.kind || ''));
    if (kind in stats.kinds) stats.kinds[kind] += 1;
    addGroupStats(stats.byKind[kind], enabled, thirdParty);
    if (kind === 'rules') {
      const ruleType = row.rule_type || 'proxy';
      if (ruleType in stats.ruleTypes) stats.ruleTypes[ruleType] += 1;
      addGroupStats(stats.byRuleType[ruleType], enabled, thirdParty);
    }
    if (kind === 'ai_model') {
      stats.aiEnabled.all += 1;
      stats.aiEnabled[enabled ? 'on' : 'off'] += 1;
      const ai = aiView(row);
      if (ai) {
        stats.aiModels += aiModelCount(ai);
        stats.aiEndpoints += aiEndpointUnion(ai).length;
      }
      for (const type of rowAiTypes(row)) {
        if (type in stats.aiTypes) stats.aiTypes[type] += 1;
      }
    }
  }
  return stats;
}

/** AI 类型筛选：集群内存在该有效类型模型即命中。 */
export function rowMatchesAiType(row: ResourceRow, model: string): boolean {
  if (!model) return true;
  return rowAiTypes(row).includes(model);
}

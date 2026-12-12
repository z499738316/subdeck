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
import { normalizeAiModelEntry, parseAiModelsColumn } from '../../../shared/ai/models.js';
import { parseAiBudget } from '../../../shared/ai/budget-config.js';
import { isPlainObject } from '../../../shared/object.js';
import type { AiBudgetValue, AiModelEndpoint, AiModelEntry } from '../../../types/ai.js';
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
  capabilities: string[];
  typeConfig: Record<string, unknown>;
  limits: Record<string, unknown>;
  auth: string;
  thinkingPolicy: string;
  hasKey: boolean;
  budget: AiBudgetValue | null;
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

function parseCapabilities(value: string | null | undefined): string[] {
  const list = parseJson(value);
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((item) => typeof item === 'string').map((item) => item.trim()))];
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
  return {
    protocol,
    endpoints,
    baseUrl: row.ai_base_url || '',
    model: row.ai_model || '',
    models: modelsView(row),
    modelType,
    capabilities: parseCapabilities(row.ai_capabilities),
    typeConfig: parseObject(row.ai_type_config),
    limits: parseObject(row.ai_limits),
    auth: normalizeAiAuthMode(row.ai_auth),
    thinkingPolicy: row.ai_thinking_policy || 'auto',
    hasKey: Boolean(hasKey),
    budget: parseAiBudget(row.ai_budget || ''),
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
    kind: row.kind === 'mihomo_rules' ? 'rules' : row.kind,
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

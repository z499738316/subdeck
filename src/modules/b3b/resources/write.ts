/* B3b resources 写路径：显式 baseline 列 + revision 条件 UPDATE（CAS）。 */
import { normalizeAiAuthMode, normalizeAiModelType } from '../../../shared/ai/protocol/index.js';
import { aiModelMirror, normalizeAiModelEntry } from '../../../shared/ai/models.js';
import { normalizeBillingMode } from '../../../shared/ai/pricing/cost.js';
import { isPlainObject } from '../../../shared/object.js';
import { clampText } from '../../../shared/string.js';
import type { AiModelEntry } from '../../../types/ai.js';
import type { PlatformDatabase } from '../../../types/db.js';

/** 归一化后的资源写入值（DB 列值；JSON 列在此转换为文本）。 */
export interface ResourceWriteAi {
  protocol?: string | null;
  endpoints?: unknown[] | null;
  baseUrl?: string | null;
  model?: string | null;
  models?: unknown[] | null;
  modelType?: string | null;
  typeConfig?: Record<string, unknown> | null;
  limits?: Record<string, unknown> | null;
  auth?: string | null;
  thinkingPolicy?: string | null;
  pricing?: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface ResourceWriteValue {
  slug?: string;
  name?: string;
  kind?: string;
  ruleType?: string;
  behavior?: string | null;
  format?: string | null;
  interval?: number | null;
  description?: string | null;
  content?: string | null;
  sourceUrl?: string | null;
  sourceAutoUpdate?: boolean | number | null;
  sourceInterval?: number | null;
  enabled?: boolean | number | null;
  tvboxEpgTemplate?: string | null;
  tvboxLogoTemplate?: string | null;
  ai?: ResourceWriteAi | null;
  [key: string]: unknown;
}

export interface WriteClock {
  now: string;
}

const BASE_COLUMNS =
  'slug, name, kind, rule_type, behavior, format, interval, description, content, ' +
  'source_url, source_auto_update, source_interval, enabled, revision, created_at, updated_at';
const TVBOX_COLUMNS = 'tvbox_epg_template, tvbox_logo_template';
const AI_COLUMNS =
  'ai_protocol, ai_endpoints, ai_base_url, ai_model, ai_models, ai_model_type, ' +
  'ai_capabilities, ai_type_config, ai_limits, ai_auth, ai_thinking_policy, ' +
  'ai_price_input, ai_price_output, ai_price_cache_write, ai_price_cache_read, ai_price_request, ' +
  'ai_multiplier, ai_pricing_configured, ai_billing_mode, ai_billing_expression, ' +
  'ai_billing_unit, ai_billing_unit_size, ai_billing_unit_price, ai_budget';

function list(value: unknown) {
  return JSON.stringify(Array.isArray(value) ? value : []);
}

function object(value: unknown) {
  return JSON.stringify(isPlainObject(value) ? value : {});
}

function aiModelValues(kind: string | undefined, ai: ResourceWriteAi, models: AiModelEntry[]) {
  const model = kind === 'ai_model' && models.length ? aiModelMirror({ models }) : ai.model || '';
  return [
    ai.protocol || '',
    list(ai.endpoints),
    ai.baseUrl || '',
    model,
    kind === 'ai_model' ? JSON.stringify(models) : '[]',
    kind === 'ai_model' ? normalizeAiModelType(ai.modelType) : '',
    '[]',
    kind === 'ai_model' ? object(ai.typeConfig) : '{}',
    kind === 'ai_model' ? object(ai.limits) : '{}',
    kind === 'ai_model' ? normalizeAiAuthMode(ai.auth) : ai.auth || '',
    ai.thinkingPolicy || 'auto',
  ];
}

function aiPricingValues(kind: string | undefined, ai: ResourceWriteAi) {
  const pricing = isPlainObject(ai.pricing) ? ai.pricing : {};
  return [
    Number(pricing.input) || 0,
    Number(pricing.output) || 0,
    Number(pricing.cacheWrite) || 0,
    Number(pricing.cacheRead) || 0,
    Number(pricing.request) || 0,
    pricing.multiplier === undefined ? 1 : Number(pricing.multiplier) || 0,
    pricing.configured ? 1 : 0,
    normalizeBillingMode(pricing.mode),
    typeof pricing.expression === 'string' ? pricing.expression : '',
    String(pricing.unit || ''),
    Number(pricing.unitSize) || 0,
    Number(pricing.unitPrice) || 0,
    '',
  ];
}

function aiValues(kind: string | undefined, ai: ResourceWriteAi = {}) {
  const models = Array.isArray(ai.models)
    ? ai.models.map((item) => normalizeAiModelEntry(item))
    : [];
  return [...aiModelValues(kind, ai, models), ...aiPricingValues(kind, ai)];
}

function baseValues(value: ResourceWriteValue) {
  return [
    value.slug ?? null,
    value.name ?? null,
    value.kind ?? null,
    value.ruleType || '',
    value.behavior ?? null,
    value.format ?? null,
    value.interval ?? null,
    value.description ?? null,
    value.content ?? null,
    value.sourceUrl || '',
    value.sourceAutoUpdate === false ? 0 : 1,
    Number(value.sourceInterval) || 21600,
    value.enabled ? 1 : 0,
  ];
}

function tvboxValues(value: ResourceWriteValue) {
  return [String(value.tvboxEpgTemplate || ''), String(value.tvboxLogoTemplate || '')];
}

export function insertResourceRow(
  db: PlatformDatabase,
  value: ResourceWriteValue,
  { now }: WriteClock,
): number {
  const base = BASE_COLUMNS.replace('revision, ', '');
  const columns = `${base}, ${TVBOX_COLUMNS}, ${AI_COLUMNS}`;
  const marks = columns
    .split(', ')
    .map(() => '?')
    .join(', ');
  const sql = `INSERT INTO resources (${columns}) VALUES (${marks})`;
  const result = db
    .prepare(sql)
    .run(
      ...baseValues(value),
      now,
      now,
      ...tvboxValues(value),
      ...aiValues(value.kind, value.ai || {}),
    );
  return Number(result.lastInsertRowid);
}

export function updateResourceRow(
  db: PlatformDatabase,
  id: unknown,
  value: ResourceWriteValue,
  expectedRevision: unknown,
  { now }: WriteClock,
): boolean {
  // 资源级 ai_budget / ai_capabilities 已废弃：保存固定写空值/空数组，启动整理清空旧列，
  // 读取路径不再回读/返回（模型行预算与聚合预算不受影响）。
  const aiColumns = AI_COLUMNS.split(', ');
  const aiValuesForUpdate = aiValues(value.kind, value.ai || {});
  const assignments = [
    'slug = ?',
    'name = ?',
    'kind = ?',
    'rule_type = ?',
    'behavior = ?',
    'format = ?',
    'interval = ?',
    'description = ?',
    'content = ?',
    'source_url = ?',
    'source_auto_update = ?',
    'source_interval = ?',
    'enabled = ?',
    ...aiColumns.map((col) => `${col} = ?`),
    'revision = revision + 1',
    'updated_at = ?',
  ];
  const result = db
    .prepare(`UPDATE resources SET ${assignments.join(', ')} WHERE id = ? AND revision = ?`)
    .run(...baseValues(value), ...aiValuesForUpdate, now, Number(id), Number(expectedRevision));
  return Number(result.changes) > 0;
}

export function deleteResourceRow(
  db: PlatformDatabase,
  id: unknown,
  expectedRevision: unknown,
): boolean {
  const result = db
    .prepare('DELETE FROM resources WHERE id = ? AND revision = ?')
    .run(Number(id), Number(expectedRevision));
  return Number(result.changes) > 0;
}

/** 来源同步：只改 content 与同步时间；条件 revision 失败返回 false。 */
export function applySyncRow(
  db: PlatformDatabase,
  id: unknown,
  expectedRevision: unknown,
  content: unknown,
  nowIso: string,
): boolean {
  const result = db
    .prepare(
      `UPDATE resources SET content = ?, source_synced_at = ?, source_checked_at = ?,
         source_error = '', revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`,
    )
    .run(String(content), nowIso, nowIso, nowIso, Number(id), Number(expectedRevision));
  return Number(result.changes) > 0;
}

/**
 * 来源同步成功但内容未变：只推进同步/检查时间并清空错误。
 * 不 bump revision、不改 content、不写 updated_at，避免无意义冲突与版本历史。
 */
export function markSyncChecked(
  db: PlatformDatabase,
  id: unknown,
  expectedRevision: unknown,
  nowIso: string,
): boolean {
  const result = db
    .prepare(
      `UPDATE resources SET source_synced_at = ?, source_checked_at = ?, source_error = ''
       WHERE id = ? AND revision = ?`,
    )
    .run(nowIso, nowIso, Number(id), Number(expectedRevision));
  return Number(result.changes) > 0;
}

/** 来源同步失败：记录检查时间与脱敏错误摘要，供界面展示与自动同步退避。 */
export function markSyncFailed(
  db: PlatformDatabase,
  id: unknown,
  expectedRevision: unknown,
  nowIso: string,
  error: unknown,
): boolean {
  const result = db
    .prepare(
      `UPDATE resources SET source_checked_at = ?, source_error = ?
       WHERE id = ? AND revision = ?`,
    )
    .run(nowIso, clampText(error, 200), Number(id), Number(expectedRevision));
  return Number(result.changes) > 0;
}

/* B3b 资源校验清单（R5）：复用各类型归一化/分析器，输出 error/warning、稳定排序与摘要分页。 */
import { paginationOf, readPagination } from '../service.js';
import { normalizeInput } from './normalize.js';
import { checkSourceUrl } from './normalize/checks.js';
import { listAllResourceRowsForFilter } from './repository.js';
import { aiView, displayKindOf } from './view.js';
import { normalizeOpmlContent } from '../../../shared/opml.js';
import { sanitizeValidationMessage } from './validation-message.js';
import type { NormalizeExistingLike } from './normalize/fields.js';
import type { ResourceRow } from './repository.js';
import type { ResourcesContext } from './service.js';

interface ValidationIssue {
  level: 'error' | 'warning';
  message: string;
}

export interface ValidationQuery {
  page?: unknown;
  pageSize?: unknown;
  q?: unknown;
  [key: string]: unknown;
}

interface ColumnJson {
  text: string;
  present: boolean;
  ok: boolean;
  value: unknown;
}

interface AiColumns {
  models: ColumnJson;
  endpoints: ColumnJson;
  typeConfig: ColumnJson;
  limits: ColumnJson;
}

const CONTENT_MAX_BYTES = 4 * 1024 * 1024;
const ISSUE_LIMIT = 50;
const RULE_TYPES = new Set(['proxy', 'replace', 'toc']);

const NORMALIZATION_WARNINGS = [
  /^已将 YAML 规则集转换为逐行格式（\d+ 条规则）$/,
  /^有 \d+ 条规则内容重复，已保留第一次出现的规则$/,
  /^有 \d+ 条停用的空规则已跳过$/,
  /^有 \d+ 个书源的 bookSourceUrl 重复，已保留第一次出现的书源$/,
  /^已将 \d+ 个相对资源路径按来源地址转换为绝对地址$/,
  /^TVBox 多仓包含 \d+ 个单资源，聚合输出时会展开为 urls$/,
  /^已按 xmlUrl 去重 \d+ 条，保留首次出现的条目$/,
];

function issue(level: 'error' | 'warning', message: string): ValidationIssue {
  return { level, message };
}

function isNormalizationWarning(message: string): boolean {
  return NORMALIZATION_WARNINGS.some((pattern) => pattern.test(message));
}

function normalizedKind(row: ResourceRow): string {
  // B4：与视图/统计/列表筛选共用同一映射，不再各自实现。
  return displayKindOf(String(row.kind || ''));
}

function normalizedRuleType(row: ResourceRow): string {
  const raw = String(row.rule_type || 'proxy');
  return RULE_TYPES.has(raw) ? raw : 'proxy';
}

function existingLikeOf(row: ResourceRow): NormalizeExistingLike {
  return {
    name: row.name,
    kind: normalizedKind(row),
    ruleType: normalizedKind(row) === 'rules' ? normalizedRuleType(row) : '',
    behavior: row.behavior,
    format: row.format,
    interval: row.interval,
    description: row.description,
    content: row.content,
    sourceUrl: row.source_url,
    sourceAutoUpdate: Boolean(row.source_auto_update),
    sourceInterval: row.source_interval,
    enabled: Boolean(row.enabled),
    slug: row.slug,
    ai: null,
  };
}

function collectNormalizedIssues(row: ResourceRow, ctx: ResourcesContext): ValidationIssue[] {
  const existing = existingLikeOf(row);
  let result;
  try {
    result = normalizeInput(existing, existing, ctx.normalizeDeps);
  } catch {
    return [issue('error', '内容格式无法解析')];
  }
  const errors = result.errors.map((message) => issue('error', message));
  const warnings = result.warnings
    .filter((message) => !isNormalizationWarning(message))
    .map((message) => issue('warning', message));
  return [...errors, ...warnings];
}

function isLegalEmptyOpml(content: string): boolean {
  if (!content.trim()) return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const feeds = (parsed as { feeds?: unknown }).feeds;
  return Array.isArray(feeds) && feeds.length === 0;
}

function collectOpmlIssues(row: ResourceRow, content: string): ValidationIssue[] {
  if (isLegalEmptyOpml(content)) return [];
  let result;
  try {
    result = normalizeOpmlContent(content, { fallbackTitle: String(row.name || '') });
  } catch {
    return [issue('error', '内容格式无法解析')];
  }
  return [
    ...result.errors.map((message) => issue('error', message)),
    ...result.warnings
      .filter((message) => !isNormalizationWarning(message))
      .map((message) => issue('warning', message)),
  ];
}

function readJsonColumn(value: unknown): ColumnJson {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return { text: '', present: false, ok: true, value: undefined };
  try {
    return { text, present: true, ok: true, value: JSON.parse(text) };
  } catch {
    return { text, present: true, ok: false, value: undefined };
  }
}

function readAiColumns(row: ResourceRow): AiColumns {
  return {
    models: readJsonColumn(row.ai_models),
    endpoints: readJsonColumn(row.ai_endpoints),
    typeConfig: readJsonColumn(row.ai_type_config),
    limits: readJsonColumn(row.ai_limits),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isZeroModelCluster(modelsCol: ColumnJson, model: string): boolean {
  if (model) return false;
  if (!modelsCol.present) return true;
  return modelsCol.ok && Array.isArray(modelsCol.value) && modelsCol.value.length === 0;
}

function zeroModelIssues(cols: AiColumns): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (cols.endpoints.present && (!cols.endpoints.ok || !Array.isArray(cols.endpoints.value))) {
    issues.push(issue('error', '端点配置必须是数组'));
  }
  if (cols.limits.present && (!cols.limits.ok || !isPlainRecord(cols.limits.value))) {
    issues.push(issue('error', '通用限制必须是 JSON 对象'));
  }
  return issues;
}

function buildAiPricingInput(row: ResourceRow, modelType: string) {
  const out: Record<string, unknown> = {};
  const mode = typeof row.ai_billing_mode === 'string' ? row.ai_billing_mode.trim() : '';
  if (mode) out.mode = row.ai_billing_mode;
  if (row.ai_billing_expression !== undefined && row.ai_billing_expression !== null) {
    out.expression = row.ai_billing_expression;
  }
  if (row.ai_pricing_configured !== undefined && row.ai_pricing_configured !== null) {
    out.configured = Boolean(row.ai_pricing_configured);
  }
  const numbers: Array<[string, unknown]> = [
    ['input', row.ai_price_input],
    ['output', row.ai_price_output],
    ['cacheWrite', row.ai_price_cache_write],
    ['cacheRead', row.ai_price_cache_read],
    ['request', row.ai_price_request],
    ['multiplier', row.ai_multiplier],
  ];
  for (const [key, value] of numbers) {
    if (value !== undefined && value !== null) out[key] = value;
  }
  if (modelType !== 'chat' || mode === 'per_unit') {
    if (row.ai_billing_unit !== undefined && row.ai_billing_unit !== null) {
      out.unit = row.ai_billing_unit;
    }
    if (row.ai_billing_unit_size !== undefined && row.ai_billing_unit_size !== null) {
      out.unitSize = row.ai_billing_unit_size;
    }
    if (row.ai_billing_unit_price !== undefined && row.ai_billing_unit_price !== null) {
      out.unitPrice = row.ai_billing_unit_price;
    }
  }
  return out;
}

function aiModelTypeOf(row: ResourceRow, modelType: string) {
  const raw = typeof row.ai_model_type === 'string' ? row.ai_model_type.trim() : '';
  return raw || modelType || 'chat';
}

function buildAiExisting(
  row: ResourceRow,
  view: ReturnType<typeof aiView>,
  modelType: string,
  cols: AiColumns,
  modelsArr: unknown[] | undefined,
) {
  return {
    protocol: view?.protocol || String(row.ai_protocol || 'anthropic'),
    modelType,
    endpoints:
      cols.endpoints.ok && Array.isArray(cols.endpoints.value)
        ? cols.endpoints.value
        : view?.endpoints || [],
    baseUrl: String(row.ai_base_url ?? ''),
    model: typeof row.ai_model === 'string' ? row.ai_model.trim() : '',
    models: modelsArr || [],
    typeConfig:
      cols.typeConfig.ok && isPlainRecord(cols.typeConfig.value)
        ? cols.typeConfig.value
        : view?.typeConfig || {},
    limits:
      cols.limits.ok && isPlainRecord(cols.limits.value) ? cols.limits.value : view?.limits || {},
    auth: view?.auth || 'auto',
    thinkingPolicy: view?.thinkingPolicy || 'auto',
    hasKey: true,
    pricing: view?.pricing || {},
  };
}

function buildAiInput(
  row: ResourceRow,
  view: ReturnType<typeof aiView>,
  modelType: string,
  cols: AiColumns,
  modelsArr: unknown[] | undefined,
  malformedModels: boolean,
) {
  const input: Record<string, unknown> = {
    protocol: view?.protocol || 'anthropic',
    modelType,
    baseUrl: String(row.ai_base_url ?? ''),
    model: typeof row.ai_model === 'string' ? row.ai_model.trim() : '',
    auth: view?.auth || 'auto',
    thinkingPolicy:
      typeof row.ai_thinking_policy === 'string' && row.ai_thinking_policy.trim()
        ? row.ai_thinking_policy
        : 'auto',
    pricing: buildAiPricingInput(row, view?.modelType || modelType),
  };
  if (cols.endpoints.ok && Array.isArray(cols.endpoints.value)) {
    input.endpoints = cols.endpoints.value;
  }
  if (cols.limits.present) {
    input.limits =
      cols.limits.ok && isPlainRecord(cols.limits.value) ? cols.limits.value : cols.limits.text;
  }
  if (cols.typeConfig.present) {
    input.typeConfig = cols.typeConfig.ok ? cols.typeConfig.value : cols.typeConfig.text;
  }
  if (malformedModels) input.models = cols.models.text;
  else if (modelsArr) input.models = modelsArr;
  return input;
}

function collectAiIssues(row: ResourceRow, ctx: ResourcesContext): ValidationIssue[] {
  const cols = readAiColumns(row);
  const model = typeof row.ai_model === 'string' ? row.ai_model.trim() : '';
  if (isZeroModelCluster(cols.models, model)) return zeroModelIssues(cols);
  const view = aiView(row, { hasKey: true });
  const fallbackType = view?.modelType || 'chat';
  const modelType = aiModelTypeOf(row, fallbackType);
  const malformedModels =
    cols.models.present && (!cols.models.ok || !Array.isArray(cols.models.value));
  const modelsArr =
    !malformedModels &&
    cols.models.present &&
    cols.models.ok &&
    Array.isArray(cols.models.value) &&
    cols.models.value.length
      ? cols.models.value
      : undefined;
  const existing = buildAiExisting(row, view, modelType, cols, modelsArr);
  const input = buildAiInput(row, view, modelType, cols, modelsArr, malformedModels);
  const issues: ValidationIssue[] = [];
  if (cols.endpoints.present && (!cols.endpoints.ok || !Array.isArray(cols.endpoints.value))) {
    issues.push(issue('error', '端点配置必须是数组'));
  }
  try {
    const result = ctx.normalizeDeps.normalizeAiModelConfig(input, existing, {
      requireKey: false,
    });
    issues.push(...result.errors.map((message) => issue('error', message)));
    issues.push(...result.warnings.map((message) => issue('warning', message)));
  } catch {
    issues.push(issue('error', 'AI 配置校验失败'));
  }
  return issues;
}

function genericIssues(row: ResourceRow, content: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const kind = normalizedKind(row);
  if (kind !== 'ai_model' && kind !== 'opml' && !content.trim()) {
    issues.push(issue('error', '内容为空'));
  }
  if (Buffer.byteLength(content, 'utf8') > CONTENT_MAX_BYTES) {
    issues.push(issue('error', '内容不能超过 4 MB'));
  }
  const sourceUrl = String(row.source_url || '').trim();
  if (sourceUrl) {
    const errors: string[] = [];
    checkSourceUrl(sourceUrl, errors);
    for (const message of errors) issues.push(issue('error', message));
  }
  return issues;
}

function contentIssues(
  row: ResourceRow,
  content: string,
  ctx: ResourcesContext,
): ValidationIssue[] {
  if (Buffer.byteLength(content, 'utf8') > CONTENT_MAX_BYTES) return [];
  const kind = normalizedKind(row);
  if (kind === 'ai_model') return collectAiIssues(row, ctx);
  if (kind === 'raw') return [];
  if (kind === 'opml') return collectOpmlIssues(row, content);
  if (!content.trim()) return [];
  if (kind === 'rules' || kind === 'tvbox_json' || kind === 'legado_book_source') {
    return collectNormalizedIssues(row, ctx);
  }
  return [];
}

function finalizeIssues(raw: ValidationIssue[]): ValidationIssue[] {
  const seen = new Set<string>();
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  for (const item of raw) {
    const message = sanitizeValidationMessage(item.message);
    if (!message) continue;
    const key = `${item.level}\u0000${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (item.level === 'error') errors.push(issue('error', message));
    else warnings.push(issue('warning', message));
  }
  const cappedErrors = errors.slice(0, ISSUE_LIMIT);
  const cappedWarnings = warnings.slice(0, Math.max(0, ISSUE_LIMIT - cappedErrors.length));
  return [...cappedErrors, ...cappedWarnings];
}

function issuesOf(row: ResourceRow, ctx: ResourcesContext): ValidationIssue[] {
  const content = String(row.content ?? '');
  const raw = [...genericIssues(row, content), ...contentIssues(row, content, ctx)];
  return finalizeIssues(raw);
}

function validationItems(rows: ResourceRow[], ctx: ResourcesContext) {
  const items = [];
  for (const row of rows) {
    const issues = issuesOf(row, ctx);
    if (!issues.length) continue;
    const errors = issues.filter((item) => item.level === 'error').length;
    const kind = normalizedKind(row);
    items.push({
      id: Number(row.id),
      name: row.name,
      slug: row.slug,
      kind,
      ruleType: kind === 'rules' ? normalizedRuleType(row) : '',
      enabled: Boolean(row.enabled),
      errors,
      warnings: issues.length - errors,
      issues,
    });
  }
  items.sort((a, b) => b.errors - a.errors || b.warnings - a.warnings || a.id - b.id);
  return items;
}

/**
 * 资源校验的能力侧变体（批次 5，T26-01）：管线与 validation() 同源，
 * 但固定排除 AI 模型行（裁决 5：能力出参不含 AI 模型行）且不接受关键词参数
 * （q 对隐藏列做模糊匹配构成推断通道）；摘要按过滤后的行集合重算，避免口径矛盾。
 * 既有 validation() 行为零改动。
 */
export function validateResourcesForTool(
  ctx: ResourcesContext,
  query: { page?: unknown; pageSize?: unknown } = {},
) {
  const { page, pageSize } = readPagination(query);
  const rows = listAllResourceRowsForFilter(ctx.db, {}).filter(
    (row) => normalizedKind(row) !== 'ai_model',
  );
  const withIssues = validationItems(rows, ctx);
  let errors = 0;
  let warnings = 0;
  for (const item of withIssues) {
    errors += item.errors;
    warnings += item.warnings;
  }
  const summary = {
    resources: rows.length,
    clean: rows.length - withIssues.length,
    withIssues: withIssues.length,
    errors,
    warnings,
  };
  return {
    items: withIssues.slice((page - 1) * pageSize, page * pageSize),
    pagination: paginationOf({ page, pageSize, total: withIssues.length }),
    summary,
  };
}

export function validation(ctx: ResourcesContext, query: ValidationQuery = {}) {
  const { page, pageSize } = readPagination(query);
  const q = String(query.q || '')
    .trim()
    .slice(0, 100);
  const rows = listAllResourceRowsForFilter(ctx.db, { q });
  const withIssues = validationItems(rows, ctx);
  let errors = 0;
  let warnings = 0;
  for (const item of withIssues) {
    errors += item.errors;
    warnings += item.warnings;
  }
  const summary = {
    resources: rows.length,
    clean: rows.length - withIssues.length,
    withIssues: withIssues.length,
    errors,
    warnings,
  };
  return {
    items: withIssues.slice((page - 1) * pageSize, page * pageSize),
    pagination: paginationOf({ page, pageSize, total: withIssues.length }),
    summary,
  };
}

/* B3b resources 导入/同步/规则格式预览（复用纯解析；外呼可注入 fetch）。 */
import { HttpError } from '../../../infra/errors.js';
import { outboundFetch } from '../../../infra/outbound-http.js';
import { syncFailureReasonText, type SyncFailureReason } from './sync-reason.js';
import {
  RULE_FORMAT_ADGUARD,
  RULE_FORMAT_INFO,
  RULE_FORMAT_MIHOMO_YAML,
  RULE_FORMAT_QX,
  RULE_FORMAT_SING_BOX,
  convertRuleSources,
  normalizeRuleFormat,
  normalizeStrategy,
  parseRuleSource,
} from '../../rule-formats/service.js';
import { normalizeClassicalRuleLine } from '../../proxy/rules-normalize.js';
import { BEHAVIORS, FORMATS, KINDS } from './constants.js';
import {
  SOURCE_SYNC_DEFAULT_INTERVAL,
  normalizeInterval,
  normalizeSourceInterval,
} from './intervals.js';
import { analyzeProxyRules } from '../../proxy/service.js';
import { validateTvboxConfig } from '../../tvbox/core/index.js';
import { parseBookSourceDocument } from '../../legado/core/index.js';
import { parseLegadoRuleDocument } from '../../legado/rules/index.js';
import { normalizeAiModelConfig } from './ai-config/model-config.js';
import { buildNormalizeDeps, normalizeInput } from './normalize.js';
import { fetchRawImportSource, importResourceFromUrl, looksLikeHtml } from './import.js';
import {
  findAggregateRowForPreview,
  findResourceRow,
  listRuleRowsByIds,
  parseJsonColumn,
} from './repository.js';
import { applySyncRow, markSyncChecked, markSyncFailed } from './write.js';
import { aiView } from './view.js';
import { enabledKeyCount } from './ai.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { AggregatePreviewRow, ResourceRow, RuleRow } from './repository.js';
import type { ImportedResource } from './import.js';
import type { NormalizeDeps } from './normalize.js';
import type { NormalizeExistingLike } from './normalize/fields.js';
import type { FetchLike } from './service.js';

export interface ImportPreviewInput {
  url?: unknown;
  kind?: unknown;
  ruleType?: unknown;
}

export interface PreviewDeps {
  fetchImpl?: FetchLike | null;
}

export interface RuleFormatPreview {
  format: string;
  contentType: string;
  content: unknown;
  stats: unknown;
  skipped: unknown[];
  lastModified: unknown;
}

export interface SyncDeps {
  fetchImpl?: FetchLike | null;
  clock?: () => number;
  signal?: AbortSignal;
  normalizeDeps?: NormalizeDeps;
}

export interface PreviewQuery {
  format?: unknown;
  resourceId?: unknown;
  aggregateId?: unknown;
  strategy?: unknown;
  [key: string]: unknown;
}

export const IMPORT_KINDS = ['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw'];
// 01 §6.1：资源/导入最终内容上限 4 MiB（UTF-8）。拉取阶段只多读 1 字节，
// 用于把“源内容超限”判为 422，而不是让 fetch 层先抛 502。
export const CONTENT_MAX_BYTES = 4 * 1024 * 1024;
export const FETCH_MAX_BYTES = CONTENT_MAX_BYTES + 1;

function importError(message: string, status = 422) {
  return new HttpError(status, message, { code: 'validation_failed' });
}

function contentTooLarge() {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    reason: 'content_too_large',
    fieldErrors: [{ path: 'body.url', message: '内容不能超过 4 MB' }],
  });
}

function contentBytes(value: unknown) {
  return Buffer.byteLength(String(value ?? ''), 'utf8');
}

/** 转换（TVBox Base64/pretty、规则 YAML、书源 JSON）后的最终内容复检。 */
function assertConvertedContentLimit(result: ImportedResource): ImportedResource {
  if (contentBytes(result?.content) > CONTENT_MAX_BYTES) throw contentTooLarge();
  return result;
}

function mapFetchError(err: { message?: unknown; status?: unknown } | null | undefined) {
  if (!(err instanceof HttpError)) return err;
  if (err.status === 504) return err;
  // fetch 层按 maxBytes=4 MiB+1 读取；content-length 已超限时会在读取前抛 502，
  // 统一收敛为 01 要求的 422（导入内容超限）。
  if (err.status === 502 && /源内容超过/.test(String(err.message))) return contentTooLarge();
  if (err.status === 502 && /超时/.test(String(err.message))) {
    return new HttpError(504, '上游服务超时', { code: 'timeout' });
  }
  return err;
}

export function auditImportDetail(result: ImportedResource) {
  let host;
  try {
    host = new URL(result.finalUrl).hostname.toLowerCase();
  } catch {
    host = '';
  }
  return { host, kind: result.kind, bytes: Number(result.bytes) || 0 };
}

export async function importPreview(
  { url, kind, ruleType }: ImportPreviewInput,
  { fetchImpl = outboundFetch }: PreviewDeps = {},
) {
  const sourceUrl = String(url ?? '').trim();
  if (!sourceUrl) throw importError('请填写第三方链接');
  const resourceKind = String(kind ?? '');
  if (!IMPORT_KINDS.includes(resourceKind)) {
    throw importError('导入只支持规则/TVBox/书源/OPML/通用文件');
  }
  if (resourceKind === 'rules' && ruleType !== undefined && ruleType !== 'proxy') {
    const accepted = ['proxy', 'replace', 'toc'];
    if (!accepted.includes(String(ruleType))) throw importError('未知的规则子类型');
  }
  let result;
  try {
    result = await importResourceFromUrl({
      url: sourceUrl,
      kind: resourceKind,
      ruleType,
      fetchImpl,
      maxBytes: FETCH_MAX_BYTES,
    });
  } catch (err) {
    throw mapFetchError(err as { message?: unknown; status?: unknown } | null | undefined);
  }
  if (Number(result.bytes) > CONTENT_MAX_BYTES) throw contentTooLarge();
  return assertConvertedContentLimit(result);
}

function syncFailureText(err: unknown) {
  return syncFailureReasonText(err);
}

const UNSUPPORTED_SYNC_KINDS = new Set(['ai_model']);

function syncExistingOf(row: ResourceRow): NormalizeExistingLike {
  return {
    name: row.name,
    kind: row.kind,
    ruleType: row.rule_type || '',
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

export function defaultNormalizeDeps(db: PlatformDatabase): NormalizeDeps {
  return buildNormalizeDeps({
    db,
    normalizeAiModelConfig,
    constants: {
      KINDS,
      BEHAVIORS,
      FORMATS,
      normalizeInterval,
      normalizeSourceInterval,
      SOURCE_SYNC_DEFAULT_INTERVAL,
    },
  });
}

/**
 * 同步内容校验失败（422）：reason 为固定枚举（进 HttpError.extra，供日志/通知/source_error
 * 分类；details 白名单不透出，422 响应形状不变）。
 */
function syncContentInvalid(reason: SyncFailureReason = 'content_invalid') {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    reason,
    fieldErrors: [{ path: 'body.content', message: '来源内容格式不合法或超过限制' }],
  });
}

function unsupportedSyncKind() {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    reason: 'unsupported_kind',
    fieldErrors: [{ path: 'body.sourceUrl', message: '该资源类型不支持来源同步' }],
  });
}

function assertSyncKindValid(row: ResourceRow, content: string): void {
  if (row.kind === 'legado_book_source') {
    let parsed;
    try {
      parsed = parseBookSourceDocument(content, '来源书源');
    } catch {
      throw syncContentInvalid('content_invalid');
    }
    if (parsed.errors.length) throw syncContentInvalid('content_invalid');
    if (!parsed.items.length) throw syncContentInvalid('no_rules');
    return;
  }
  if (row.kind === 'rules') {
    const ruleType = row.rule_type || 'proxy';
    if (ruleType !== 'proxy') {
      let parsed;
      try {
        parsed = parseLegadoRuleDocument(content, ruleType);
      } catch {
        throw syncContentInvalid('content_invalid');
      }
      if (parsed.errors.length) throw syncContentInvalid('content_invalid');
      if (!parsed.items.length) throw syncContentInvalid('no_rules');
      return;
    }
    const analysis = analyzeProxyRules(content, {
      behavior: row.behavior || 'classical',
      format: row.format || 'text',
    });
    if (analysis.errors.length) throw syncContentInvalid('content_invalid');
    // 4.23.0 起的判定保持不变：可用规则行必须多于未知类型行（不放宽）。
    if (analysis.stats.rules <= analysis.stats.unknownTypes) {
      throw syncContentInvalid(analysis.stats.rules > 0 ? 'unknown_content' : 'no_rules');
    }
    return;
  }
  if (row.kind === 'tvbox_json') {
    try {
      const parsed = JSON.parse(content) as unknown;
      validateTvboxConfig(parsed, '来源 TVBox 配置', { allowMultiRepo: true });
    } catch {
      throw syncContentInvalid('content_invalid');
    }
  }
}

/** 失败状态写入不得掩盖原始错误：DB 写失败时只保留调用方拿到的错误。 */
function noteSyncFailure(
  db: PlatformDatabase,
  row: ResourceRow,
  expectedRevision: unknown,
  clock: () => number,
  err: unknown,
) {
  try {
    markSyncFailed(
      db,
      row.id,
      expectedRevision,
      new Date(clock()).toISOString(),
      syncFailureText(err as { message?: unknown; status?: unknown } | null | undefined),
    );
  } catch {
    /* 忽略 */
  }
}

function normalizeSyncedContent(
  db: PlatformDatabase,
  row: ResourceRow,
  result: { text?: unknown; bytes?: unknown },
  normalizeDeps: SyncDeps['normalizeDeps'],
): { content: string; warnings: string[] } {
  if (Number(result.bytes) > CONTENT_MAX_BYTES) throw syncContentInvalid('content_too_large');
  const rawText = String(result.text ?? '');
  if (!rawText.trim() || looksLikeHtml(rawText)) throw syncContentInvalid('content_invalid');
  if (Buffer.byteLength(rawText, 'utf8') > CONTENT_MAX_BYTES) {
    throw syncContentInvalid('content_too_large');
  }
  const deps = normalizeDeps || defaultNormalizeDeps(db);
  const normalized = normalizeInput({ content: rawText }, syncExistingOf(row), deps);
  if (normalized.errors.length) throw syncContentInvalid('content_invalid');
  const content = normalized.value.content ?? '';
  assertSyncKindValid(row, content);
  return { content, warnings: normalized.warnings };
}

export async function syncResource(
  db: PlatformDatabase,
  row: ResourceRow,
  expectedRevision: unknown,
  { fetchImpl = outboundFetch, clock = Date.now, signal, normalizeDeps }: SyncDeps = {},
) {
  const sourceUrl = String(row.source_url || '').trim();
  if (!sourceUrl) {
    throw new HttpError(409, '该资源没有配置来源链接', { code: 'resource_no_source' });
  }
  if (UNSUPPORTED_SYNC_KINDS.has(row.kind)) {
    throw unsupportedSyncKind();
  }
  if (signal?.aborted) return { changed: false, warnings: [] };
  let result;
  try {
    result = await fetchRawImportSource({
      url: sourceUrl,
      kind: row.kind,
      ruleType: row.kind === 'rules' ? row.rule_type : '',
      fetchImpl,
      maxBytes: FETCH_MAX_BYTES,
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (signal?.aborted) return { changed: false, warnings: [] };
    const mapped = mapFetchError(err as { message?: unknown; status?: unknown } | null | undefined);
    noteSyncFailure(db, row, expectedRevision, clock, mapped);
    throw mapped;
  }
  if (signal?.aborted) return { changed: false, warnings: [] };
  let normalizedContent: string;
  let normalizedWarnings: string[];
  try {
    const normalized = normalizeSyncedContent(db, row, result, normalizeDeps);
    normalizedContent = normalized.content;
    normalizedWarnings = normalized.warnings;
  } catch (err) {
    if (signal?.aborted) return { changed: false, warnings: [] };
    noteSyncFailure(db, row, expectedRevision, clock, err);
    throw err;
  }
  if (signal?.aborted) return { changed: false, warnings: [] };
  const changed = normalizedContent !== String(row.content ?? '');
  const nowIso = new Date(clock()).toISOString();
  if (changed) {
    if (!applySyncRow(db, row.id, expectedRevision, normalizedContent, nowIso)) {
      return { changed: true, conflict: true };
    }
  } else if (!markSyncChecked(db, row.id, expectedRevision, nowIso)) {
    // 内容未变也要推进同步时间；CAS 失败说明编辑期间被并发修改，按冲突处理。
    return { changed: false, conflict: true };
  }
  const warnings = [...new Set(normalizedWarnings)];
  return { changed, warnings };
}

function requireFormat(value: unknown): keyof typeof RULE_FORMAT_INFO {
  const format = normalizeRuleFormat(value);
  if (!format) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'query.format', message: '不支持的规则输出格式' }],
    });
  }
  return format as keyof typeof RULE_FORMAT_INFO;
}

function isConvertedFormat(format: keyof typeof RULE_FORMAT_INFO): boolean {
  return (
    format === RULE_FORMAT_SING_BOX || format === RULE_FORMAT_ADGUARD || format === RULE_FORMAT_QX
  );
}

function depsFor(record: unknown, format: keyof typeof RULE_FORMAT_INFO, strategy: unknown) {
  return { format, strategy, newFormat: isConvertedFormat(format) };
}

/** 预览 mihomo 文本/YAML：classical 简写行先规范化，注释与空行保持原样。 */
function normalizePreviewRuleText(content: unknown, behavior: unknown): string {
  const text = String(content ?? '').replace(/\r\n?/g, '\n');
  const effective = String(behavior ?? 'classical') || 'classical';
  if (effective !== 'classical') return text;
  return text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || /^(?:#|\/\/|;)/.test(trimmed)) return line;
      return normalizeClassicalRuleLine(trimmed);
    })
    .join('\n');
}

function resourcePreview(
  db: PlatformDatabase,
  resourceId: unknown,
  format: keyof typeof RULE_FORMAT_INFO,
  strategy: unknown,
): RuleFormatPreview {
  const row = findResourceRow(db, resourceId);
  if (!row) throw new HttpError(404, '资源不存在', { code: 'not_found' });
  if (row.kind !== 'rules' || (row.rule_type || 'proxy') !== 'proxy') {
    throw importError('该资源不是代理规则');
  }
  const { newFormat } = depsFor(row, format, strategy);
  if (!newFormat) {
    const parsed = parseRuleSource(row.content, { behavior: row.behavior ?? undefined });
    const normalized = normalizePreviewRuleText(row.content, row.behavior);
    const body =
      format === RULE_FORMAT_MIHOMO_YAML ? toYamlPayload(normalized) : normalizeText(normalized);
    return {
      format,
      contentType: RULE_FORMAT_INFO[format].contentType,
      content: body,
      stats: {
        format,
        converted: parsed.rules.length,
        skipped: parsed.skippedTotal,
        total: parsed.rules.length + parsed.skippedTotal,
      },
      skipped: parsed.skipped,
      lastModified: row.updated_at,
    };
  }
  const converted = convertRuleSources([{ content: row.content, behavior: row.behavior }], {
    format,
    strategy,
  });
  return {
    format,
    contentType: converted.contentType,
    content: converted.body,
    stats: converted.stats,
    skipped: converted.skipped,
    lastModified: row.updated_at,
  };
}

function normalizeText(content: unknown) {
  const text = String(content ?? '').replace(/\r\n?/g, '\n');
  if (!text) return '';
  return text.endsWith('\n') ? text : `${text}\n`;
}

function toYamlPayload(content: unknown) {
  const rules = String(content || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) => line && !line.startsWith('#') && !line.startsWith('//') && !line.startsWith(';'),
    );
  return `payload:\n${rules.map((line) => `  - ${JSON.stringify(line)}`).join('\n')}${rules.length ? '\n' : ''}`;
}

type AggregateSourceRow = RuleRow & { behavior?: string | null };

function collectAggregateSources(
  db: PlatformDatabase,
  aggregate: AggregatePreviewRow,
): AggregateSourceRow[] {
  const ids = parseJsonColumn(aggregate.rule_ids, []);
  const rows = listRuleRowsByIds(db, ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const ordered: AggregateSourceRow[] = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    const row = byId.get(Number(id));
    if (row && row.kind === 'rules' && (row.rule_type || 'proxy') === 'proxy') {
      ordered.push(row);
    }
  }
  return ordered;
}

function aggregatePreview(
  db: PlatformDatabase,
  aggregateId: unknown,
  format: keyof typeof RULE_FORMAT_INFO,
  strategy: unknown,
): RuleFormatPreview {
  const aggregate = findAggregateRowForPreview(db, aggregateId);
  if (!aggregate) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
  const config = parseJsonColumn(aggregate.config, {});
  if (aggregate.kind !== 'rules' || (config.ruleType || 'proxy') !== 'proxy') {
    throw importError('该聚合不是代理规则聚合');
  }
  const rows = collectAggregateSources(db, aggregate);
  const sources = rows.map((row) => ({
    content: row.content,
    behavior: row.behavior || 'classical',
    label: row.name,
  }));
  const lastModified = rows.reduce(
    (latest, row) => (String(row.updated_at) > latest ? String(row.updated_at) : latest),
    String(aggregate.updated_at || ''),
  );
  const { newFormat } = depsFor(aggregate, format, strategy);
  if (!newFormat) {
    const combined = normalizeText(
      rows.map((row) => normalizePreviewRuleText(row.content, row.behavior)).join('\n'),
    );
    let total = 0;
    for (const row of rows) {
      const parsed = parseRuleSource(row.content, { behavior: row.behavior ?? undefined });
      total += parsed.rules.length + parsed.skippedTotal;
    }
    return {
      format,
      contentType: RULE_FORMAT_INFO[format].contentType,
      content: format === RULE_FORMAT_MIHOMO_YAML ? toYamlPayload(combined) : combined,
      stats: { format, converted: total, skipped: 0, total },
      skipped: [],
      lastModified,
    };
  }
  const converted = convertRuleSources(sources, { format, strategy });
  return {
    format,
    contentType: converted.contentType,
    content: converted.body,
    stats: converted.stats,
    skipped: converted.skipped,
    lastModified,
  };
}

export function previewRuleFormat(db: PlatformDatabase, query: PreviewQuery = {}) {
  const format = requireFormat(query.format);
  const resourceId = String(query.resourceId ?? '').trim();
  const aggregateId = String(query.aggregateId ?? '').trim();
  if (Boolean(resourceId) === Boolean(aggregateId)) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [
        {
          path: 'query.resourceId',
          message: 'resourceId 与 aggregateId 必须且只能提供一个',
        },
      ],
    });
  }
  const strategy = normalizeStrategy(query.strategy);
  if (resourceId) {
    if (!/^\d+$/.test(resourceId)) throw importError('资源 ID 不合法');
    return resourcePreview(db, Number(resourceId), format, strategy);
  }
  if (!/^\d+$/.test(aggregateId)) throw importError('聚合 ID 不合法');
  return aggregatePreview(db, Number(aggregateId), format, strategy);
}

export function resourceAiForTest(db: PlatformDatabase, row: ResourceRow) {
  return aiView(row, { hasKey: enabledKeyCount(db, row.id) > 0 });
}

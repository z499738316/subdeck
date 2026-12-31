/* B3b resources 管理操作（顶层函数，ctx 注入）：CRUD/版本/导入/AI/TVBox。 */
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination } from '../service.js';
import { normalizeInput, validationError } from './normalize.js';
import { migrateLegacyTtsTypeConfig } from './ai-config/tts-config.js';
import {
  assertKind,
  assertSlugAvailable,
  allocateResourceSlugV3,
  countResourceRows,
  findResourceRow,
  listAllResourceRowsForFilter,
  listFiltersOf,
  listResourceRows,
} from './repository.js';
import { deleteResourceRow, insertResourceRow, updateResourceRow } from './write.js';
import { resourceListStats, resourceSummary, resourceView, rowMatchesAiType } from './view.js';
import {
  assertAiResource,
  createKey,
  deleteKey,
  enabledKeyCount,
  listKeys,
  orderKeys,
  revealKey,
  updateKey,
} from './ai.js';
import {
  applyResourceKeyPlan,
  prepareResourceKeyChange,
  reencryptKeyCipher,
} from './key-change.js';
import { normalizeTemplates, previewTemplates, updateTvboxTemplates } from './tvbox.js';
import {
  auditImportDetail,
  importPreview,
  previewRuleFormat,
  syncResource,
} from './import-preview.js';
import { queryAvailability } from './availability.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { ResourcesContext } from './service.js';
import type { VersionRestoreOptions } from './versions.js';
import type { NormalizeResult } from './normalize.js';
import type { KeyChangePlan } from './key-change.js';
import type { ResourceRow } from './repository.js';
import type { ResourceWriteAi, ResourceWriteValue } from './write.js';
import type { ResourceView } from './view.js';
import type { AvailabilityOptions } from './availability.js';
import type { AiKeyInput, AiKeyTestInput, AiUpstreamKeyRow } from './ai.js';
import type { ImportPreviewInput, PreviewQuery } from './import-preview.js';
import type { TvboxTemplatesInput } from './tvbox.js';

export interface ResourceListInput {
  page?: unknown;
  pageSize?: unknown;
  kind?: unknown;
  q?: unknown;
  ruleType?: unknown;
  enabled?: unknown;
  model?: unknown;
  [key: string]: unknown;
}

export interface ResourceCreateInput {
  kind?: unknown;
  origin?: unknown;
  [key: string]: unknown;
}

export interface PaginationQuery {
  page?: unknown;
  pageSize?: unknown;
  [key: string]: unknown;
}

export function notFound(message = '资源不存在') {
  return new HttpError(404, message, { code: 'not_found' });
}

function validationFailure(result: NormalizeResult) {
  return validationError(result.errors, result.errorDetails);
}

export function viewOf(
  db: PlatformDatabase,
  row: ResourceRow | null | undefined,
): ResourceView | null {
  return row
    ? resourceView(row, { includeContent: true, hasKey: enabledKeyCount(db, row.id) > 0 })
    : null;
}

export function list(ctx: ResourcesContext, query: ResourceListInput = {}) {
  const { page, pageSize, offset } = readPagination(query);
  const flat = listFiltersOf(query);
  const filters = { kind: flat.kind, ruleType: flat.ruleType, enabled: flat.enabled, q: flat.q };
  let rows: ResourceRow[];
  let total: number;
  if (flat.model) {
    const all = listAllResourceRowsForFilter(ctx.db, filters).filter((row) =>
      rowMatchesAiType(row, flat.model),
    );
    total = all.length;
    rows = all.slice(offset, offset + pageSize);
  } else {
    rows = listResourceRows(ctx.db, { ...filters, limit: pageSize, offset });
    total = countResourceRows(ctx.db, filters);
  }
  return {
    items: rows.map((row) => resourceSummary(row, { hasKey: enabledKeyCount(ctx.db, row.id) > 0 })),
    pagination: paginationOf({ page, pageSize, total }),
    meta: { stats: resourceListStats(ctx.db) },
  };
}

export function get(ctx: ResourcesContext, id: unknown) {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound();
  return { view: viewOf(ctx.db, row), row };
}

function keyChangeInput(value: ResourceWriteValue): ResourceWriteAi | null | undefined {
  if (value.ai?.clearKey && value.ai.auth !== 'none') {
    throw validationError(['clearKey 需要同时将 AI 鉴权设为 none']);
  }
  return value.ai;
}

function rollbackQuietly(db: PlatformDatabase) {
  try {
    db.exec('ROLLBACK');
  } catch {
    /* 事务未开始或已回滚 */
  }
}

function keyChangeSummary(plan: KeyChangePlan | null | undefined) {
  return { cleared: Number(plan?.cleared) || 0, added: Boolean(plan?.added) };
}

export function create(ctx: ResourcesContext, input: ResourceCreateInput = {}) {
  assertKind(input.kind);
  const result = normalizeInput(input, null, ctx.normalizeDeps);
  if (result.errors.length) throw validationFailure(result);
  const value = result.value;
  assertSlugAvailable(ctx.db, value.slug);
  const aiInput = keyChangeInput(value);
  // 密钥查重/上限/加密全部在写行之前完成；失败不留下无密钥资源。
  const keyPlan = prepareResourceKeyChange(ctx.db, ctx.crypto, null, aiInput, result.warnings);
  let id;
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    id = insertResourceRow(ctx.db, value, { now: new Date(ctx.clock()).toISOString() });
    applyResourceKeyPlan(ctx.db, id, keyPlan);
    ctx.db.exec('COMMIT');
  } catch (err) {
    rollbackQuietly(ctx.db);
    throw err;
  }
  const keyChange = keyChangeSummary(keyPlan);
  const resource = viewOf(ctx.db, findResourceRow(ctx.db, id));
  if (!resource) throw notFound();
  const version = ctx.versions.recordSafe(resource, {
    source: input.origin === 'ai' ? 'ai' : 'manual',
    actor: 'admin',
  });
  if (version.warning) result.warnings.push(version.warning);
  return {
    resource,
    warnings: result.warnings,
    audit: { version: version.version?.versionNo || null, ...keyChange },
  };
}

function conflictRow(ctx: ResourcesContext, id: unknown) {
  return {
    conflict: true,
    currentRevision: Number(findResourceRow(ctx.db, id)?.revision || 0),
  };
}

export function update(
  ctx: ResourcesContext,
  id: unknown,
  input: ResourceCreateInput = {},
  expectedRevision: unknown,
) {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound();
  if (input.kind !== undefined && input.kind !== row.kind) {
    throw validationError(['资源类型创建后不可变更']);
  }
  const existing = viewOf(ctx.db, row);
  const result = normalizeInput(input, existing, ctx.normalizeDeps);
  if (result.errors.length) throw validationFailure(result);
  const value = result.value;
  value.kind = row.kind;
  assertSlugAvailable(ctx.db, value.slug, { resourceId: row.id });
  const aiInput = keyChangeInput(value);
  // 密钥校验/加密在行更新之前；行与密钥同事务，409/500 时资源行保持原值。
  const keyPlan = prepareResourceKeyChange(ctx.db, ctx.crypto, row.id, aiInput, result.warnings);
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    const ok = updateResourceRow(ctx.db, row.id, value, expectedRevision, {
      now: new Date(ctx.clock()).toISOString(),
    });
    if (!ok) {
      rollbackQuietly(ctx.db);
      return conflictRow(ctx, id);
    }
    applyResourceKeyPlan(ctx.db, row.id, keyPlan);
    ctx.db.exec('COMMIT');
  } catch (err) {
    rollbackQuietly(ctx.db);
    throw err;
  }
  const keyChange = keyChangeSummary(keyPlan);
  const resource = viewOf(ctx.db, findResourceRow(ctx.db, row.id));
  if (!resource) throw notFound();
  const version = ctx.versions.recordSafe(resource, {
    source: input.origin === 'ai' ? 'ai' : 'manual',
    actor: 'admin',
    previousResource: existing,
  });
  if (version.warning) result.warnings.push(version.warning);
  return {
    resource,
    warnings: result.warnings,
    audit: { version: version.version?.versionNo || null, ...keyChange },
  };
}

export function remove(ctx: ResourcesContext, id: unknown, expectedRevision: unknown) {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound();
  if (!deleteResourceRow(ctx.db, row.id, expectedRevision)) return conflictRow(ctx, id);
  return {
    deleted: true,
    name: row.name,
    kind: row.kind,
    contentBytes: Buffer.byteLength(String(row.content || ''), 'utf8'),
  };
}

function copyKeys(ctx: ResourcesContext, sourceId: unknown, targetId: number) {
  const keys = ctx.db
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort ASC, id ASC')
    .all(Number(sourceId)) as AiUpstreamKeyRow[];
  const insertKey = ctx.db.prepare(
    `INSERT INTO ai_upstream_keys
      (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const now = new Date(ctx.clock()).toISOString();
  for (const key of keys) {
    insertKey.run(
      targetId,
      key.name,
      reencryptKeyCipher(ctx.crypto, key.key_cipher),
      key.key_prefix,
      key.enabled,
      key.weight,
      key.sort,
      now,
    );
  }
}

const DUPLICATE_SUFFIX = ' 副本';
const DUPLICATE_NAME_MAX = 80;
const DUPLICATE_FALLBACK_NAME = '未命名资源';
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g; // eslint-disable-line no-control-regex -- 复制名称剥离控制字符

function duplicateName(sourceName: unknown): string {
  const cleaned =
    String(sourceName ?? '')
      .replace(CONTROL_CHARS, '')
      .trim() || DUPLICATE_FALLBACK_NAME;
  const base = cleaned.slice(0, DUPLICATE_NAME_MAX - DUPLICATE_SUFFIX.length).trimEnd();
  return `${base || DUPLICATE_FALLBACK_NAME}${DUPLICATE_SUFFIX}`;
}

export function duplicate(ctx: ResourcesContext, id: unknown) {
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    const row = findResourceRow(ctx.db, id);
    if (!row) throw notFound();
    const existing = viewOf(ctx.db, row);
    if (!existing) throw notFound();
    const slug = allocateResourceSlugV3(ctx.db, { kind: row.kind, ruleType: row.rule_type || '' });
    // 副本是新资源：基础列直接取自源行（保留 rule_type 等原值）；废弃列
    // merged_into/access_token/ai_key 不复制，AI 配置经视图归一后写回。
    const copy: ResourceWriteValue = {
      slug,
      name: duplicateName(row.name),
      kind: row.kind,
      ruleType: row.rule_type || '',
      behavior: row.behavior,
      format: row.format,
      interval: row.interval,
      description: row.description ?? '',
      content: row.content ?? '',
      sourceUrl: row.source_url ?? '',
      sourceAutoUpdate: Boolean(row.source_auto_update),
      sourceInterval: row.source_interval,
      enabled: Boolean(row.enabled),
      tvboxEpgTemplate: row.tvbox_epg_template ?? '',
      tvboxLogoTemplate: row.tvbox_logo_template ?? '',
      ai: existing.ai ?? null,
    };
    const newId = insertResourceRow(ctx.db, copy, { now: new Date(ctx.clock()).toISOString() });
    copyKeys(ctx, row.id, newId);
    ctx.db.exec('COMMIT');
    const resource = viewOf(ctx.db, findResourceRow(ctx.db, newId));
    if (!resource) throw notFound();
    const version = ctx.versions.recordSafe(resource, { source: 'manual', actor: 'admin' });
    return { resource, sourceId: Number(row.id), version: version.version?.versionNo || null };
  } catch (err) {
    rollbackQuietly(ctx.db);
    throw err;
  }
}

export function availability(ctx: ResourcesContext, id: unknown, query: AvailabilityOptions = {}) {
  const row = findResourceRow(ctx.db, id);
  if (!row || row.kind !== 'ai_model') throw notFound('AI 模型不存在');
  return queryAvailability(ctx.db, row, { ...query, now: ctx.clock() });
}

export async function sync(
  ctx: ResourcesContext,
  id: unknown,
  expectedRevision: unknown,
  options: { signal?: AbortSignal } = {},
) {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound();
  if (!String(row.source_url || '').trim()) {
    throw new HttpError(409, '该资源没有配置来源链接', { code: 'resource_no_source' });
  }
  const result = await syncResource(ctx.db, row, expectedRevision, {
    fetchImpl: ctx.fetchImpl,
    clock: ctx.clock,
    normalizeDeps: ctx.normalizeDeps,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (options.signal?.aborted) return { changed: false, warnings: [] };
  if (result.conflict) return conflictRow(ctx, id);
  let version = null;
  let resource = null;
  if (result.changed) {
    resource = viewOf(ctx.db, findResourceRow(ctx.db, id));
    if (!resource) throw notFound();
    version = ctx.versions.recordSafe(resource, {
      source: 'sync',
      actor: 'system',
      previousResource: viewOf(ctx.db, row),
    });
  }
  return { changed: result.changed, warnings: result.warnings || [], resource, version };
}

export async function importOnce(ctx: ResourcesContext, body: ImportPreviewInput = {}) {
  const preview = await importPreview(body, { fetchImpl: ctx.fetchImpl });
  return { preview, audit: auditImportDetail(preview) };
}

export function ruleFormat(ctx: ResourcesContext, query: PreviewQuery) {
  return previewRuleFormat(ctx.db, query);
}

export function versionsList(ctx: ResourcesContext, id: unknown, query: PaginationQuery) {
  return ctx.versions.list(id, readPagination(query));
}

export function versionsDiff(ctx: ResourcesContext, id: unknown, from: unknown, to: unknown) {
  return ctx.versions.diff(id, from, to);
}

export function versionsRestore(
  ctx: ResourcesContext,
  id: unknown,
  versionId: unknown,
  revision: unknown,
  options?: VersionRestoreOptions,
) {
  return ctx.versions.restore(id, versionId, { revision, actor: 'admin', ...(options ?? {}) });
}

export function aiResource(ctx: ResourcesContext, id: unknown): ResourceRow {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound('AI 模型不存在');
  return assertAiResource(row);
}

export function reveal(ctx: ResourcesContext, id: unknown) {
  return revealKey(ctx.db, ctx.crypto, aiResource(ctx, id));
}

export function keys(ctx: ResourcesContext, id: unknown) {
  return listKeys(ctx.db, aiResource(ctx, id), ctx.clock());
}

export function keyCreate(ctx: ResourcesContext, id: unknown, input: AiKeyInput) {
  return createKey(ctx.db, ctx.crypto, aiResource(ctx, id), input, ctx.clock());
}

export function keyUpdate(ctx: ResourcesContext, id: unknown, keyId: unknown, input: AiKeyInput) {
  return updateKey(ctx.db, ctx.crypto, aiResource(ctx, id), keyId, input, ctx.clock());
}

export function keyDelete(ctx: ResourcesContext, id: unknown, keyId: unknown) {
  return deleteKey(ctx.db, aiResource(ctx, id), keyId);
}

export function keyOrder(ctx: ResourcesContext, id: unknown, ids: unknown) {
  return orderKeys(ctx.db, aiResource(ctx, id), ids, ctx.clock());
}

export function keyTest(ctx: ResourcesContext, id: unknown, keyId: unknown, input: AiKeyTestInput) {
  return ctx.keyTests.test(ctx.db, ctx.crypto, aiResource(ctx, id), keyId, input, ctx.clock());
}

function requireTvbox(ctx: ResourcesContext, id: unknown): ResourceRow {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound();
  if (row.kind !== 'tvbox_json') {
    throw new HttpError(400, '只有 TVBox 资源支持 EPG / 台标模板', { code: 'validation_failed' });
  }
  return row;
}

export function tvboxUpdate(
  ctx: ResourcesContext,
  id: unknown,
  body: TvboxTemplatesInput,
  expectedRevision: unknown,
) {
  const row = requireTvbox(ctx, id);
  const templates = normalizeTemplates(body);
  if (!updateTvboxTemplates(ctx.db, row, templates, expectedRevision, ctx.clock)) {
    return conflictRow(ctx, id);
  }
  return { resource: viewOf(ctx.db, findResourceRow(ctx.db, id)), templates };
}

export function tvboxPreview(ctx: ResourcesContext, id: unknown, body: TvboxTemplatesInput) {
  const row = requireTvbox(ctx, id);
  const templates = normalizeTemplates(body);
  return previewTemplates(ctx.db, row, templates, { fetchImpl: ctx.fetchImpl, clock: ctx.clock });
}

/* ------------------------------------------------------------------ */
/* 遗留数据一次性启动整理（幂等；失败整步回滚，不半写）                */
/* ------------------------------------------------------------------ */

interface LegacyTtsRow {
  id: number;
  enabled: number;
  ai_model_type: string | null;
  ai_models: string | null;
  ai_endpoints: string | null;
  ai_type_config: string | null;
}

function parseJsonSafe(value: unknown, fallback: unknown): unknown {
  try {
    const parsed = JSON.parse(String(value ?? ''));
    return parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function legacyTtsShape(row: LegacyTtsRow): {
  isTts: boolean;
  legacyEndpoint: boolean;
} {
  const modelType = String(row.ai_model_type || '')
    .trim()
    .toLowerCase();
  const models = parseJsonSafe(row.ai_models || '[]', []);
  const modelRows = Array.isArray(models) ? models : [];
  const isTts =
    modelType === 'tts' ||
    modelRows.some((item) => {
      const record = isPlainRecord(item) ? item : {};
      const type = String(record.type || modelType || '')
        .trim()
        .toLowerCase();
      return type === 'tts';
    }) ||
    (modelType === '' &&
      Array.isArray(parseJsonSafe(row.ai_endpoints || '[]', [])) &&
      (parseJsonSafe(row.ai_endpoints || '[]', []) as unknown[]).some((item) => {
        const record = isPlainRecord(item) ? item : {};
        const type = String(record.type || '')
          .trim()
          .toLowerCase();
        return type === 'audio-speech' || type === 'volc-tts';
      }));
  const endpoints = parseJsonSafe(row.ai_endpoints || '[]', []);
  const legacyEndpoint = Array.isArray(endpoints)
    ? endpoints.some((item) => {
        const record = isPlainRecord(item) ? item : {};
        return (
          String(record.type || '')
            .trim()
            .toLowerCase() === 'volc-tts'
        );
      })
    : false;
  return { isTts, legacyEndpoint };
}

/**
 * TTS 遗留配置整理：
 * - 合法 provider + protocol=sse 自动改 http-chunked，typeConfig 收敛为白名单；
 * - 合法 provider 的废弃键（含旧单厂商 speaker）只清理并保持启用；
 *   缺/非法 provider、无法解析配置或旧 volc-tts 端点置 enabled=0 保留数据；
 * - 非 TTS 资源不触碰；单事务失败回滚；重复执行无变化。
 */
export function cleanupLegacyTtsResources(db: PlatformDatabase): {
  updated: number;
  disabled: number;
} {
  const rows = db
    .prepare(
      `SELECT id, enabled, ai_model_type, ai_models, ai_endpoints, ai_type_config
         FROM resources WHERE kind = 'ai_model' ORDER BY id ASC`,
    )
    .all() as unknown as LegacyTtsRow[];
  const updates: Array<{ id: number; config: string; enabled: number }> = [];
  let disabled = 0;
  for (const row of rows) {
    const shape = legacyTtsShape(row);
    if (!shape.isTts) continue;
    const rawConfig = row.ai_type_config;
    const parsed = parseJsonSafe(rawConfig || '{}', null);
    const meta = migrateLegacyTtsTypeConfig(isPlainRecord(parsed) ? parsed : {});
    // 合法 provider 的废弃键仅清理；旧 volc-tts 端点/缺或非法 provider 才需重配并停用。
    const needsReconfig = !meta.validProvider || shape.legacyEndpoint;
    const nextConfig = JSON.stringify(meta.config);
    const configChanged = String(rawConfig ?? '') !== nextConfig;
    const nextEnabled = needsReconfig ? 0 : Number(row.enabled) ? 1 : 0;
    const enabledChanged = nextEnabled !== Number(row.enabled);
    if (needsReconfig && enabledChanged) disabled += 1;
    if (!configChanged && !enabledChanged) continue;
    updates.push({ id: Number(row.id), config: nextConfig, enabled: nextEnabled });
  }
  if (!updates.length) return { updated: 0, disabled: 0 };
  db.exec('BEGIN IMMEDIATE');
  try {
    const update = db.prepare(
      'UPDATE resources SET ai_type_config = ?, enabled = ?, updated_at = ? WHERE id = ?',
    );
    const now = new Date().toISOString();
    for (const item of updates) update.run(item.config, item.enabled, now, item.id);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  }
  return { updated: updates.length, disabled };
}

/** 资源级旧 AI 字段清理：ai_budget 置空、ai_capabilities 置 []（单事务、幂等）。 */
export function cleanupLegacyAiFields(db: PlatformDatabase): { updated: number } {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM resources WHERE ai_budget <> '' OR ai_capabilities <> '[]'")
    .get() as { n?: number } | undefined;
  const count = Number(row?.n || 0);
  if (!count) return { updated: 0 };
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = db
      .prepare(
        "UPDATE resources SET ai_capabilities = '[]', ai_budget = '' WHERE ai_budget <> '' OR ai_capabilities <> '[]'",
      )
      .run();
    db.exec('COMMIT');
    return { updated: Number(result.changes || 0) };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 已回滚 */
    }
    throw err;
  }
}

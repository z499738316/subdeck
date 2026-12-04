/* B3b resources 管理操作（顶层函数，ctx 注入）：CRUD/版本/导入/AI/TVBox。 */
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination } from '../service.js';
import { normalizeInput, validationError } from './normalize.js';
import {
  assertSlugAvailable,
  allocateResourceSlugV3,
  countResourceRows,
  findResourceRow,
  listResourceRows,
} from './repository.js';
import { deleteResourceRow, insertResourceRow, updateResourceRow } from './write.js';
import { resourceSummary, resourceView } from './view.js';
import {
  assertAiResource,
  budgetView,
  createKey,
  deleteKey,
  enabledKeyCount,
  listKeys,
  orderKeys,
  revealKey,
  updateKey,
} from './ai.js';
import { applyResourceKeyPlan, prepareResourceKeyChange } from './key-change.js';
import { normalizeTemplates, previewTemplates, updateTvboxTemplates } from './tvbox.js';
import {
  auditImportDetail,
  importPreview,
  previewRuleFormat,
  syncResource,
} from './import-preview.js';
import { queryAvailability } from './availability.js';

const KINDS_SET = new Set(['rules', 'tvbox_json', 'legado_book_source', 'opml', 'raw', 'ai_model']);

export function notFound(message = '资源不存在') {
  return new HttpError(404, message, { code: 'not_found' });
}

function assertKind(value) {
  if (!KINDS_SET.has(value)) {
    throw new HttpError(422, '请求参数校验未通过', {
      code: 'validation_failed',
      fieldErrors: [{ path: 'body.kind', message: '未知的资源类型' }],
    });
  }
}

function validationFailure(result) {
  return validationError(result.errors, result.errorDetails);
}

export function viewOf(db, row) {
  return row
    ? resourceView(row, { includeContent: true, hasKey: enabledKeyCount(db, row.id) > 0 })
    : null;
}

export function list(ctx, query = {}) {
  const { page, pageSize, offset } = readPagination(query);
  const kind = String(query.kind || '').trim();
  if (kind) assertKind(kind);
  const q = String(query.q || '')
    .trim()
    .slice(0, 100);
  const rows = listResourceRows(ctx.db, { kind, q, limit: pageSize, offset });
  const total = countResourceRows(ctx.db, { kind, q });
  return {
    items: rows.map((row) => resourceSummary(row, { hasKey: enabledKeyCount(ctx.db, row.id) > 0 })),
    pagination: paginationOf({ page, pageSize, total }),
  };
}

export function get(ctx, id) {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound();
  return { view: viewOf(ctx.db, row), row };
}

function keyChangeInput(value) {
  if (value.ai?.clearKey && value.ai.auth !== 'none') {
    throw validationError(['clearKey 需要同时将 AI 鉴权设为 none']);
  }
  return value.ai;
}

function rollbackQuietly(db) {
  try {
    db.exec('ROLLBACK');
  } catch {
    /* 事务未开始或已回滚 */
  }
}

function keyChangeSummary(plan) {
  return { cleared: Number(plan?.cleared) || 0, added: Boolean(plan?.added) };
}

export function create(ctx, input = {}) {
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

function conflictRow(ctx, id) {
  return {
    conflict: true,
    currentRevision: Number(findResourceRow(ctx.db, id)?.revision || 0),
  };
}

export function update(ctx, id, input = {}, expectedRevision) {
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

export function remove(ctx, id, expectedRevision) {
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

function copyKeys(ctx, sourceId, targetId) {
  const keys = ctx.db
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort ASC, id ASC')
    .all(Number(sourceId));
  const insertKey = ctx.db.prepare(
    `INSERT INTO ai_upstream_keys
      (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const now = new Date(ctx.clock()).toISOString();
  keys.forEach((key, index) =>
    insertKey.run(
      targetId,
      key.name,
      key.key_cipher,
      key.key_prefix,
      key.enabled,
      key.weight,
      index,
      now,
    ),
  );
}

export function duplicate(ctx, id) {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound();
  const existing = viewOf(ctx.db, row);
  const slug = allocateResourceSlugV3(ctx.db, { kind: row.kind, ruleType: row.rule_type || '' });
  const copy = { ...existing, slug, name: `${existing.name} 副本`, revision: 1 };
  const newId = insertResourceRow(ctx.db, copy, { now: new Date(ctx.clock()).toISOString() });
  copyKeys(ctx, row.id, newId);
  const resource = viewOf(ctx.db, findResourceRow(ctx.db, newId));
  const version = ctx.versions.recordSafe(resource, { source: 'manual', actor: 'admin' });
  return { resource, sourceId: Number(row.id), version: version.version?.versionNo || null };
}

export function availability(ctx, id, query = {}) {
  const row = findResourceRow(ctx.db, id);
  if (!row || row.kind !== 'ai_model') throw notFound('AI 模型不存在');
  return queryAvailability(ctx.db, row, { ...query, now: ctx.clock() });
}

export async function sync(ctx, id, expectedRevision) {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound();
  if (!String(row.source_url || '').trim()) {
    throw new HttpError(409, '该资源没有配置来源链接', { code: 'resource_no_source' });
  }
  const result = await syncResource(ctx.db, row, expectedRevision, {
    fetchImpl: ctx.fetchImpl,
    clock: ctx.clock,
  });
  if (result.conflict) return conflictRow(ctx, id);
  let version = null;
  let resource = null;
  if (result.changed) {
    resource = viewOf(ctx.db, findResourceRow(ctx.db, id));
    version = ctx.versions.recordSafe(resource, {
      source: 'sync',
      actor: 'system',
      previousResource: viewOf(ctx.db, row),
    });
  }
  return { changed: result.changed, warnings: result.warnings || [], resource, version };
}

export async function importOnce(ctx, body = {}) {
  const preview = await importPreview(body, { fetchImpl: ctx.fetchImpl });
  return { preview, audit: auditImportDetail(preview) };
}

export function ruleFormat(ctx, query) {
  return previewRuleFormat(ctx.db, query);
}

export function versionsList(ctx, id, query) {
  return ctx.versions.list(id, readPagination(query));
}

export function versionsDiff(ctx, id, from, to) {
  return ctx.versions.diff(id, from, to);
}

export function versionsRestore(ctx, id, versionId, revision) {
  return ctx.versions.restore(id, versionId, { revision, actor: 'admin' });
}

export function aiResource(ctx, id) {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound('AI 模型不存在');
  return assertAiResource(row);
}

export function reveal(ctx, id) {
  return revealKey(ctx.db, ctx.crypto, aiResource(ctx, id));
}

export function budget(ctx, id) {
  return budgetView(ctx.db, aiResource(ctx, id), ctx.clock());
}

export function keys(ctx, id) {
  return listKeys(ctx.db, aiResource(ctx, id), ctx.clock());
}

export function keyCreate(ctx, id, input) {
  return createKey(ctx.db, ctx.crypto, aiResource(ctx, id), input, ctx.clock());
}

export function keyUpdate(ctx, id, keyId, input) {
  return updateKey(ctx.db, ctx.crypto, aiResource(ctx, id), keyId, input, ctx.clock());
}

export function keyDelete(ctx, id, keyId) {
  return deleteKey(ctx.db, aiResource(ctx, id), keyId);
}

export function keyOrder(ctx, id, ids) {
  return orderKeys(ctx.db, aiResource(ctx, id), ids, ctx.clock());
}

export function keyTest(ctx, id, keyId, input) {
  return ctx.keyTests.test(ctx.db, ctx.crypto, aiResource(ctx, id), keyId, input, ctx.clock());
}

function requireTvbox(ctx, id) {
  const row = findResourceRow(ctx.db, id);
  if (!row) throw notFound();
  if (row.kind !== 'tvbox_json') {
    throw new HttpError(400, '只有 TVBox 资源支持 EPG / 台标模板', { code: 'validation_failed' });
  }
  return row;
}

export function tvboxUpdate(ctx, id, body, expectedRevision) {
  const row = requireTvbox(ctx, id);
  const templates = normalizeTemplates(body);
  if (!updateTvboxTemplates(ctx.db, row, templates, expectedRevision, ctx.clock)) {
    return conflictRow(ctx, id);
  }
  return { resource: viewOf(ctx.db, findResourceRow(ctx.db, id)), templates };
}

export function tvboxPreview(ctx, id, body) {
  const row = requireTvbox(ctx, id);
  const templates = normalizeTemplates(body);
  return previewTemplates(ctx.db, row, templates, { fetchImpl: ctx.fetchImpl, clock: ctx.clock });
}

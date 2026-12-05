/*
 * B5a AI 助手工具数据适配：把 3.0 baseline 与注入的订阅/测试 seam 暴露给
 * ai-tools 的 ctx.data。不 import 旧 db/settings/substore/网关单例。
 */
import { HttpError } from '../../../infra/errors.js';
import {
  allocateSlug,
  isReservedSlug,
  isValidSlug,
  resourceSlugPrefix,
} from '../../../shared/slug.js';
import { testAiUpstream as testAiUpstreamCore } from '../../ai-gateway/core.js';
import { findResourceRow, resourceView } from '../../b3b/service.js';

const SLUG_ERROR = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';

function parseConfig(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function createSettingsAccess(db, getSetting) {
  return typeof getSetting === 'function'
    ? getSetting
    : (key, fallback = null) => {
        const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
        return row ? row.value : fallback;
      };
}

function createResourceAccess(db) {
  function hasEnabledKey(resourceId) {
    return Boolean(
      db
        .prepare('SELECT 1 FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1 LIMIT 1')
        .get(Number(resourceId)),
    );
  }
  function rowToResource(row) {
    if (!row) return null;
    return resourceView(row, { includeContent: true, hasKey: hasEnabledKey(row.id) });
  }
  function findResourceById(id) {
    const numeric = Number(id);
    if (!Number.isSafeInteger(numeric) || numeric <= 0) return null;
    return rowToResource(findResourceRow(db, numeric));
  }
  function findResourceBySlug(slug) {
    const row = db.prepare('SELECT * FROM resources WHERE slug = ?').get(String(slug || ''));
    return rowToResource(row);
  }
  function listResources({ kind = '', limit = 30 } = {}) {
    const where = ['merged_into IS NULL'];
    const params = [];
    if (kind) {
      where.push('kind = ?');
      params.push(String(kind));
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = Number(
      db.prepare(`SELECT COUNT(*) AS n FROM resources ${whereSql}`).get(...params)?.n,
    );
    const rows = db
      .prepare(`SELECT * FROM resources ${whereSql} ORDER BY updated_at DESC, id DESC LIMIT ?`)
      .all(...params, Number(limit) || 30);
    return { total, resources: rows.map((row) => rowToResource(row)) };
  }
  function listTvboxResources(limit = 30) {
    return db
      .prepare(
        `SELECT id, name, slug, enabled, revision, content, updated_at
         FROM resources WHERE kind = 'tvbox_json'
         ORDER BY updated_at DESC, id DESC LIMIT ?`,
      )
      .all(Number(limit) || 30);
  }
  return {
    rowToResource,
    findResourceById,
    findResourceBySlug,
    listResources,
    listTvboxResources,
  };
}

function createSlugAccess(db) {
  function resourceSlugTaken(slug) {
    const text = String(slug || '');
    if (!text) return false;
    if (db.prepare('SELECT 1 FROM resources WHERE slug = ? LIMIT 1').get(text)) return true;
    return Boolean(db.prepare('SELECT 1 FROM aggregates WHERE slug = ? LIMIT 1').get(text));
  }
  function assertSubmittedResourceSlug(value) {
    const submitted = String(value ?? '').trim();
    if (!submitted) return '';
    if (!isValidSlug(submitted) || isReservedSlug(submitted)) {
      throw new HttpError(400, SLUG_ERROR, { errors: [SLUG_ERROR] });
    }
    if (resourceSlugTaken(submitted)) {
      throw new HttpError(409, '该公开链接已被使用', { errors: ['公开链接已被使用'] });
    }
    return submitted;
  }
  function allocateResourceSlug({ kind, ruleType }) {
    return allocateSlug({
      prefix: resourceSlugPrefix(kind, ruleType),
      exists: (candidate) => resourceSlugTaken(candidate),
    });
  }
  return { resourceSlugTaken, assertSubmittedResourceSlug, allocateResourceSlug };
}

function createAggregateAccess(db) {
  function mapper(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      name: row.name,
      slug: row.slug,
      kind: row.kind,
      enabled: Boolean(row.enabled),
      hidden: Boolean(row.hidden),
      revision: Number(row.revision) || 0,
      updatedAt: row.updated_at || '',
      config: parseConfig(row.config),
    };
  }
  return {
    findAggregateById: (id) =>
      mapper(db.prepare('SELECT * FROM aggregates WHERE id = ?').get(Number(id))),
    findAggregateBySlug: (slug) =>
      mapper(db.prepare('SELECT * FROM aggregates WHERE slug = ?').get(String(slug || ''))),
    listAggregates: () =>
      db
        .prepare('SELECT * FROM aggregates ORDER BY updated_at DESC, id DESC')
        .all()
        .map((row) => mapper(row)),
  };
}

function createSubscriptionAccess(subscriptions) {
  return async () => {
    if (!subscriptions || typeof subscriptions.overview !== 'function') return null;
    const overview = await subscriptions.overview();
    return overview.configured ? overview.subscriptions : null;
  };
}

function createUpstreamTestAccess(runtime) {
  return ({ resource, ai, signal }) =>
    testAiUpstreamCore({
      resource,
      ai,
      fetchImpl: runtime.fetchImpl,
      resolveKey: (id) => runtime.firstEnabledKey(id),
      signal,
      now: runtime.now,
    });
}

export function createB5aToolData({ db, runtime, getSetting = null, subscriptions = null } = {}) {
  if (!db || typeof db.prepare !== 'function') throw new Error('工具数据适配需要 db');
  if (!runtime || typeof runtime.lookupResource !== 'function') {
    throw new Error('工具数据适配需要网关 runtime');
  }
  return {
    db,
    ...createResourceAccess(db),
    ...createSlugAccess(db),
    ...createAggregateAccess(db),
    getSetting: createSettingsAccess(db, getSetting),
    listSubscriptions: createSubscriptionAccess(subscriptions),
    testAiUpstream: createUpstreamTestAccess(runtime),
    flushAccessLogs: () => {},
  };
}

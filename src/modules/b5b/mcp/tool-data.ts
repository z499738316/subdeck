/*
 * 内置 MCP 工具数据适配（批次 5 自旧助手对话侧迁入 MCP 一侧并更名）：
 * 把 3.0 baseline 与注入的订阅/测试 seam 暴露给 ai-tools 的 ctx.data。
 * 成员与依赖逐项等价迁移（含直读设置表的 getSetting，用途不扩大）；
 * 不 import 设置模块、订阅引擎或网关单例。组合根直接构建，无静默回退（T25-01）。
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
import type { PlatformDatabase, SqlRow } from '../../../types/db.js';

const SLUG_ERROR = '公开链接只能包含小写字母、数字和短横线，且不超过 56 个字符';

/** settings 读取 seam：缺行返回 fallback（原值语义不变）。 */
export type SettingReader = (key: string, fallback?: unknown) => unknown;

/** 订阅 overview seam（由组合根注入；只读，不写库）。 */
export type SubscriptionsSource = {
  overview?: () => SubscriptionsOverview | Promise<SubscriptionsOverview>;
} | null;

export interface SubscriptionsOverview {
  configured?: unknown;
  subscriptions?: unknown;
}

/** 工具数据需要的网关 runtime 面（注入 seam）。 */
export interface ToolDataRuntime {
  lookupResource: (id: unknown) => unknown;
  fetchImpl?: unknown;
  /** 方法语法保持参数双变：注入实现的 resourceOrId 更窄（KeyResourceRef|number）仍可赋值。 */
  firstEnabledKey(resourceOrId: unknown): unknown;
  now?: () => number;
}

/** resources 行别名：复用 b3b 门面 findResourceRow 的返回行类型（不新增重复结构）。 */
type McpResourceRow = NonNullable<ReturnType<typeof findResourceRow>>;

/** aggregates 行（SQL 行 → 本地行接口，只在查询边界断言）。 */
interface AggregateRow extends SqlRow {
  id: number;
  name: string;
  slug: string;
  kind: string;
  enabled: number;
  hidden: number;
  revision: number | null;
  updated_at: string | null;
  config: string;
}

interface ToolDataOptions {
  db?: PlatformDatabase;
  runtime?: ToolDataRuntime;
  getSetting?: SettingReader | null;
  subscriptions?: SubscriptionsSource;
}

function parseConfig(value: string) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function createSettingsAccess(
  db: PlatformDatabase,
  getSetting: SettingReader | null,
): SettingReader {
  return typeof getSetting === 'function'
    ? getSetting
    : (key: string, fallback: unknown = null) => {
        const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
        return row ? row.value : fallback;
      };
}

function createResourceAccess(db: PlatformDatabase) {
  function hasEnabledKey(resourceId: unknown) {
    return Boolean(
      db
        .prepare('SELECT 1 FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1 LIMIT 1')
        .get(Number(resourceId)),
    );
  }
  function rowToResource(row: McpResourceRow | null | undefined) {
    if (!row) return null;
    return resourceView(row, { includeContent: true, hasKey: hasEnabledKey(row.id) });
  }
  function findResourceById(id: unknown) {
    const numeric = Number(id);
    if (!Number.isSafeInteger(numeric) || numeric <= 0) return null;
    return rowToResource(findResourceRow(db, numeric));
  }
  function findResourceBySlug(slug: unknown) {
    const row = db.prepare('SELECT * FROM resources WHERE slug = ?').get(String(slug || '')) as
      McpResourceRow | undefined;
    return rowToResource(row);
  }
  function listResources({ kind = '', limit = 30 }: { kind?: string; limit?: unknown } = {}) {
    const where = ['merged_into IS NULL'];
    const params: string[] = [];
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
      .all(...params, Number(limit) || 30) as McpResourceRow[];
    return { total, resources: rows.map((row) => rowToResource(row)) };
  }
  function listTvboxResources(limit: unknown = 30) {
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

function createSlugAccess(db: PlatformDatabase) {
  function resourceSlugTaken(slug: unknown) {
    const text = String(slug || '');
    if (!text) return false;
    if (db.prepare('SELECT 1 FROM resources WHERE slug = ? LIMIT 1').get(text)) return true;
    return Boolean(db.prepare('SELECT 1 FROM aggregates WHERE slug = ? LIMIT 1').get(text));
  }
  function assertSubmittedResourceSlug(value: unknown) {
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
  function allocateResourceSlug({ kind, ruleType }: { kind: string; ruleType?: string }) {
    return allocateSlug({
      prefix: resourceSlugPrefix(kind, ruleType),
      exists: (candidate) => resourceSlugTaken(candidate),
    });
  }
  return { resourceSlugTaken, assertSubmittedResourceSlug, allocateResourceSlug };
}

function createAggregateAccess(db: PlatformDatabase) {
  function mapper(row: AggregateRow | null | undefined) {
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
    findAggregateById: (id: unknown) =>
      mapper(
        db.prepare('SELECT * FROM aggregates WHERE id = ?').get(Number(id)) as
          AggregateRow | undefined,
      ),
    findAggregateBySlug: (slug: unknown) =>
      mapper(
        db.prepare('SELECT * FROM aggregates WHERE slug = ?').get(String(slug || '')) as
          AggregateRow | undefined,
      ),
    listAggregates: () =>
      (
        db
          .prepare('SELECT * FROM aggregates ORDER BY updated_at DESC, id DESC')
          .all() as AggregateRow[]
      ).map((row) => mapper(row)),
  };
}

function createSubscriptionAccess(subscriptions: SubscriptionsSource) {
  return async () => {
    if (!subscriptions || typeof subscriptions.overview !== 'function') return null;
    const overview = await subscriptions.overview();
    return overview.configured ? overview.subscriptions : null;
  };
}

type UpstreamTestRequest = {
  resource?: unknown;
  ai?: unknown;
  signal?: unknown;
  deadlineAt?: unknown;
  endpointTimeoutMs?: unknown;
  now?: unknown;
};

function createUpstreamTestAccess(runtime: ToolDataRuntime) {
  return (request: UpstreamTestRequest) => {
    const { resource, ai, signal, deadlineAt, endpointTimeoutMs, now } = request || {};
    const deadline = Number(deadlineAt);
    const endpointTimeout = Number(endpointTimeoutMs);
    return testAiUpstreamCore({
      resource,
      ai,
      fetchImpl: runtime.fetchImpl,
      resolveKey: (id: unknown) => runtime.firstEnabledKey(id),
      signal,
      now: typeof now === 'function' ? (now as () => number) : runtime.now,
      ...(Number.isFinite(deadline) && deadline > 0 ? { deadlineAt: deadline } : {}),
      ...(Number.isFinite(endpointTimeout) && endpointTimeout > 0
        ? { endpointTimeoutMs: endpointTimeout }
        : {}),
    } as Parameters<typeof testAiUpstreamCore>[0]);
  };
}

export function createMcpToolData({
  db,
  runtime,
  getSetting = null,
  subscriptions = null,
}: ToolDataOptions = {}) {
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

/*
 * 访问日志的查询过滤构造（S4-11 自 src/logs.js 原样移出）。
 *
 * where 只由固定字面量子句拼接，用户输入一律走 ? 参数绑定；LIKE 依赖
 * likePattern 对 \ % _ 的转义并与 ESCAPE '\\' 子句成对出现——注入面口径
 * 由本文件唯一决定，不得在改动时"顺手简化"（插值进 SQL、丢 ESCAPE、改
 * 白名单/截断/钳制都会同时改变过滤口径与资源耗尽上限）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { HttpError } from '../../../infra/errors.js';
import { ATTRIBUTION_ERROR_CATEGORIES } from '../../../shared/ai/attribution.js';
import { normalizeRange } from '../traffic-stats/window.js';

export const ACCESS_LOG_RANGES = ['24h', '7d', '30d', '90d', '180d', '365d'];
export const ACCESS_KINDS = [
  'subscription',
  'rules',
  'replacerule',
  'tocrule',
  'tvbox',
  'booksource',
  'raw',
  'ai',
  'family',
];

/** 时间范围对应的天数（24h 记为 1 天，仅用于与保留期天数比较）。 */
export const ACCESS_RANGE_DAYS: Readonly<Record<string, number>> = {
  '24h': 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '180d': 180,
  '365d': 365,
};

const DAY_MS = 24 * 60 * 60 * 1000;

const RANGE_MS: Record<string, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
  '90d': 90 * DAY_MS,
  '180d': 180 * DAY_MS,
  '365d': 365 * DAY_MS,
};

type SqlParam = string | number;

/* HTTP query 原样进入本文件：字段一律 unknown，类型由下方运行期守卫判定。 */
interface ResourceChannelFilterInput {
  resourceId?: unknown;
  resourceSlug?: unknown;
  channel?: unknown;
  db: PlatformDatabase;
}

interface StatusKeywordFilterInput {
  status?: unknown;
  q?: unknown;
}

interface AccessFilterInput {
  range?: unknown;
  kind?: unknown;
  status?: unknown;
  q?: unknown;
  model?: unknown;
  stream?: unknown;
  resourceId?: unknown;
  resourceSlug?: unknown;
  channel?: unknown;
  accessKeyId?: unknown;
  retried?: unknown;
  failover?: unknown;
  errorCategory?: unknown;
  db: PlatformDatabase;
  now: number;
}

interface AccessFilters {
  where: string;
  params: SqlParam[];
  range: string;
}

export function sinceFor(range: string, now: number): string | null {
  const ms = RANGE_MS[range];
  return ms ? new Date(now - ms).toISOString() : null;
}

/** 已知范围的保留期天数；未知范围返回 null（schema 已拦截，运行期仍做守卫）。 */
export function rangeDays(range: unknown): number | null {
  const value = String(range || '');
  return Object.hasOwn(ACCESS_RANGE_DAYS, value) ? ACCESS_RANGE_DAYS[value] : null;
}

export function likePattern(q: unknown): string {
  return `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;
}

/*
 * 渠道过滤（1.26.0）：与 AI 消耗分组的归属优先级一致。
 * resource_id / resource_slug / 历史名称三者只取一个生效；历史名称只在
 * 没有稳定 ID/slug 的行上匹配，避免把已绑定资源的记录重复算到历史渠道。
 */
function applyResourceChannelFilters(
  clauses: string[],
  params: SqlParam[],
  { resourceId, resourceSlug, channel, db }: ResourceChannelFilterInput,
): void {
  const wantedId = Number(resourceId);
  const slug = String(resourceSlug || '')
    .trim()
    .slice(0, 200);
  if (Number.isInteger(wantedId) && wantedId > 0) {
    const resource = db
      .prepare(`SELECT slug FROM resources WHERE id = ? AND kind = 'ai_model'`)
      .get(wantedId);
    if (resource?.slug) {
      // 同一渠道的历史行可能只写了 slug：按 ID 筛选时一并命中。
      clauses.push(
        `(json_valid(detail) AND (
           json_extract(detail, '$.resource_id') = ?
           OR (json_extract(detail, '$.resource_id') IS NULL
               AND json_extract(detail, '$.resource_slug') = ?)
         ))`,
      );
      params.push(wantedId, String(resource.slug));
    } else {
      clauses.push(`(json_valid(detail) AND json_extract(detail, '$.resource_id') = ?)`);
      params.push(wantedId);
    }
    return;
  }
  if (slug) {
    clauses.push(
      `(json_valid(detail) AND json_extract(detail, '$.resource_id') IS NULL
        AND json_extract(detail, '$.resource_slug') = ?)`,
    );
    params.push(slug);
    return;
  }
  applyChannelNameFilters(
    clauses,
    params,
    String(channel || '')
      .trim()
      .slice(0, 200),
  );
}

function applyChannelNameFilters(clauses: string[], params: SqlParam[], channelName: string): void {
  if (channelName === '__none__') {
    // 与消耗统计同一归属口径：只有无法解析到当前资源、且没有历史名称的行
    // 才算「未记录渠道」；已删除资源但保留历史名称的行仍归历史渠道。
    clauses.push(
      `NOT (json_valid(detail) AND (
         EXISTS (
           SELECT 1 FROM resources r
            WHERE r.kind = 'ai_model'
              AND r.id = json_extract(detail, '$.resource_id')
         )
         OR (json_extract(detail, '$.resource_id') IS NULL AND EXISTS (
           SELECT 1 FROM resources r
            WHERE r.kind = 'ai_model'
              AND r.slug = json_extract(detail, '$.resource_slug')
         ))
         OR COALESCE(json_extract(detail, '$.upstream_resource'), '') <> ''
         OR COALESCE(json_extract(detail, '$.modelName'), '') <> ''
       ))`,
    );
  } else if (channelName) {
    clauses.push(
      `(json_valid(detail)
        AND NOT EXISTS (
          SELECT 1 FROM resources r
           WHERE r.kind = 'ai_model'
             AND r.id = json_extract(detail, '$.resource_id')
        )
        AND NOT (
          json_extract(detail, '$.resource_id') IS NULL AND EXISTS (
            SELECT 1 FROM resources r
             WHERE r.kind = 'ai_model'
               AND r.slug = json_extract(detail, '$.resource_slug')
          )
        )
        AND (json_extract(detail, '$.upstream_resource') = ?
             OR (COALESCE(json_extract(detail, '$.upstream_resource'), '') = ''
                 AND json_extract(detail, '$.modelName') = ?)))`,
    );
    params.push(channelName, channelName);
  }
}

function applyStatusAndKeyword(
  clauses: string[],
  params: SqlParam[],
  { status, q }: StatusKeywordFilterInput,
): void {
  if (status === 'error') clauses.push('status >= 400');
  else if (status === 'success') clauses.push('status < 400');
  const keyword = String(q || '')
    .trim()
    .slice(0, 100);
  if (!keyword) return;
  // detail 也参与搜索：AI 网关的请求 ID / 上游请求 ID 只存在 detail JSON 里，
  // 客户端报错后可以直接把 request-id 粘进搜索框反查对应日志行。
  clauses.push(
    `(target_name LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\'
      OR path LIKE ? ESCAPE '\\' OR variant LIKE ? ESCAPE '\\'
      OR detail LIKE ? ESCAPE '\\')`,
  );
  const pattern = likePattern(keyword);
  params.push(pattern, pattern, pattern, pattern, pattern);
}

function invalidQueryField(path: string, message: string): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path, message }],
  });
}

/** 仅接受 true/false（HTTP 已由 query semantics 转换；直接调用方同样严格校验）。 */
function readBooleanFlag(value: unknown, field: string): boolean | null {
  if (value === undefined || value === null || value === '') return null;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw invalidQueryField(`query.${field}`, '只接受 true 或 false');
}

function attributionFlagClause(key: 'rt' | 'fo', wanted: boolean): string {
  if (wanted) {
    return `(CASE WHEN json_valid(detail)
              THEN CAST(json_extract(detail, '$.attribution.${key}') AS INTEGER) END) > 0`;
  }
  return `((CASE WHEN json_valid(detail)
               THEN json_extract(detail, '$.attribution.v') END) = 1
           AND COALESCE(CAST(CASE WHEN json_valid(detail)
               THEN json_extract(detail, '$.attribution.${key}') END AS INTEGER), 0) = 0)`;
}

function applyAttributionFilters(
  clauses: string[],
  params: SqlParam[],
  {
    retried,
    failover,
    errorCategory,
  }: Pick<AccessFilterInput, 'retried' | 'failover' | 'errorCategory'>,
): void {
  if (errorCategory !== undefined && errorCategory !== null) {
    const value = String(errorCategory);
    if (!(ATTRIBUTION_ERROR_CATEGORIES as readonly string[]).includes(value)) {
      throw invalidQueryField('query.errorCategory', 'errorCategory 不是支持的枚举值');
    }
    clauses.push(
      `(CASE WHEN json_valid(detail) THEN json_extract(detail, '$.attribution.ec') END) = ?`,
    );
    params.push(value);
  }
  const retriedFlag = readBooleanFlag(retried, 'retried');
  if (retriedFlag !== null) clauses.push(attributionFlagClause('rt', retriedFlag));
  const failoverFlag = readBooleanFlag(failover, 'failover');
  if (failoverFlag !== null) clauses.push(attributionFlagClause('fo', failoverFlag));
}

export function accessFilters({
  range,
  kind,
  status,
  q,
  model,
  stream,
  resourceId,
  resourceSlug,
  channel,
  accessKeyId,
  retried,
  failover,
  errorCategory,
  db,
  now,
}: AccessFilterInput): AccessFilters {
  const clauses: string[] = [];
  const params: SqlParam[] = [];
  const normalizedRange = normalizeRange(range, ACCESS_LOG_RANGES, '7d');
  const since = sinceFor(normalizedRange, now);
  if (since) {
    clauses.push('created_at >= ?');
    params.push(since);
  }
  // includes 白名单是运行期守卫：unknown 只有在命中后才按字符串使用。
  const normalizedKind = ACCESS_KINDS.includes(kind as string) ? (kind as string) : '';
  if (normalizedKind) {
    clauses.push('kind = ?');
    params.push(normalizedKind);
  }
  // 模型过滤：精确匹配，只对 kind=ai 的日志有实际意义（其余类型 model=''）。
  const normalizedModel = String(model || '')
    .trim()
    .slice(0, 120);
  if (normalizedModel) {
    clauses.push('model = ?');
    params.push(normalizedModel);
  }
  // 「只看流式」开关：仅接受真值形态，其余（''、'0'、非法值）不加条件。
  if (stream === true || stream === 1 || stream === '1') {
    clauses.push('is_stream = 1');
  }
  applyResourceChannelFilters(clauses, params, { resourceId, resourceSlug, channel, db });
  const wantedKey = Number(accessKeyId);
  if (Number.isInteger(wantedKey) && wantedKey > 0) {
    clauses.push(`(json_valid(detail) AND json_extract(detail, '$.access_key_id') = ?)`);
    params.push(wantedKey);
  }
  applyStatusAndKeyword(clauses, params, { status, q });
  applyAttributionFilters(clauses, params, { retried, failover, errorCategory });
  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    range: normalizedRange,
  };
}

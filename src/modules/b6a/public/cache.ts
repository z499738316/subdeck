/*
 * B6a 公开 `/sub` 内容快照：签名/成员预检/冷却/成功覆盖/失败记录。
 * 逻辑与旧 modules/aggregates/core/content-cache.js 同口径，SQL 直接走 3.0 连接；
 * 只使用公开所需字段，不读旧 db/旧 crypto。
 */
import { normalizeSubscriptionNames } from '../../b3b/subscription-id.js';
import { sha1 } from './util.js';
import type { PublicAggregate, PublicAggregateConfig } from './access.js';

export const SUBSCRIPTION_CONTENT_CACHE_GENERATOR = 'subscription-content-v1';
export const FULL_CONFIG_CACHE_GENERATOR = 'full-config-v1';
export const SUBSCRIPTION_CONTENT_CACHE_COOLDOWN_MS = 300 * 1000;
/** 成功内容短 TTL：吸收客户端突发拉取，避免每个请求都打订阅引擎。 */
export const SUBSCRIPTION_CONTENT_FRESH_MS = 30 * 1000;
const ERROR_MAX = 1000;

/** `subscription_content_cache` 行形状：字段宽松（列由 schema 保证），读取处仍走既有守卫。 */
export interface ContentCacheRow {
  signature?: unknown;
  content?: string;
  cached_at?: string;
  last_failed_at?: string | null;
  last_error?: string | null;
}

interface CacheStatement {
  get(...args: unknown[]): ContentCacheRow | undefined;
  run(...args: unknown[]): { changes?: unknown };
}

export interface CacheDb {
  prepare(sql: string): CacheStatement;
}

export interface FormatLike {
  id?: unknown;
  target?: unknown;
  label?: string;
  contentType?: string;
}

export interface FormatOptions {
  includeUnsupportedProxy?: unknown;
  prettyYaml?: unknown;
  noFlow?: unknown;
}

export interface CacheSaveInput {
  aggregateId: unknown;
  formatId: unknown;
  signature: unknown;
  content: unknown;
  cachedAt: unknown;
}

export interface CacheTouchInput {
  aggregateId: unknown;
  formatId: unknown;
  cachedAt: unknown;
  signature?: unknown;
  expectedCachedAt?: unknown;
  expectedLastFailedAt?: unknown;
}

export interface CacheFailureInput {
  aggregateId: unknown;
  formatId: unknown;
  signature: unknown;
  failedAt: unknown;
  error: ErrorLike | null | undefined;
}

/** 快照检查结果：matched 为假时 row 必为 null 且 fresh/cooldownActive 恒为 false。 */
export type ContentCacheInspection = {
  aggregateId: number;
  membership: ReturnType<typeof aggregateContentMembership>;
  signature: string;
} & (
  | { matched: false; row: null; fresh: false; cooldownActive: false }
  | { matched: true; row: ContentCacheRow; fresh: boolean; cooldownActive: boolean }
);

/** 错误对象只读取 status；message 不入摘要、不入日志。 */
export interface ErrorLike {
  status?: unknown;
  message?: unknown;
}

function enabledMembers(
  config: PublicAggregateConfig | null | undefined,
  isSubscriptionEnabled: (name: string) => boolean,
) {
  return allMemberNames(config).filter((name) => isSubscriptionEnabled(name));
}

export function allMemberNames(config: PublicAggregateConfig | null | undefined) {
  return normalizeSubscriptionNames(config?.subscriptions);
}

export function aggregateContentMembership(
  aggregate: PublicAggregate,
  isSubscriptionEnabled: (name: string) => boolean,
) {
  const all = allMemberNames(aggregate.config);
  const enabled = enabledMembers(aggregate.config, isSubscriptionEnabled);
  return {
    all,
    enabled,
    allDisabled: all.length > 0 && enabled.length === 0,
    hasCollection: Boolean(String(aggregate.collection || '').trim()),
  };
}

function contentCacheSignature(
  aggregate: PublicAggregate | null | undefined,
  format: FormatLike | null | undefined,
  options: FormatOptions | null | undefined,
  members: string[],
) {
  return sha1(
    JSON.stringify({
      generator: SUBSCRIPTION_CONTENT_CACHE_GENERATOR,
      aggregate: {
        id: Number(aggregate?.id) || 0,
        slug: String(aggregate?.slug || ''),
        revision: Number(aggregate?.revision) || 0,
        accessToken: String(aggregate?.accessToken || ''),
        accessKeyId: Number(aggregate?.accessKeyId) || 0,
      },
      format: String(format?.id || ''),
      options: {
        includeUnsupportedProxy: Boolean(options?.includeUnsupportedProxy),
        prettyYaml: Boolean(options?.prettyYaml),
        noFlow: Boolean(options?.noFlow),
      },
      members: members.map((name) => String(name)),
    }),
  );
}

/** 完整配置缓存键：`full:<client>` 与纯节点 `format_id` 物理隔离。 */
export function fullConfigFormatId(client: string) {
  return `full:${client}`;
}

export interface FullConfigTemplateSignature {
  url: string;
  contentHash: string;
}

/** 完整配置缓存签名：独立 generator + 既有聚合/格式/选项/成员维度 + 模板 URL/内容哈希。 */
export function fullConfigCacheSignature(
  aggregate: PublicAggregate | null | undefined,
  client: string,
  options: FormatOptions | null | undefined,
  members: string[],
  template: FullConfigTemplateSignature,
) {
  return sha1(
    JSON.stringify({
      generator: FULL_CONFIG_CACHE_GENERATOR,
      aggregate: {
        id: Number(aggregate?.id) || 0,
        slug: String(aggregate?.slug || ''),
        revision: Number(aggregate?.revision) || 0,
        accessToken: String(aggregate?.accessToken || ''),
        accessKeyId: Number(aggregate?.accessKeyId) || 0,
      },
      format: fullConfigFormatId(client),
      options: {
        includeUnsupportedProxy: Boolean(options?.includeUnsupportedProxy),
        prettyYaml: Boolean(options?.prettyYaml),
        noFlow: Boolean(options?.noFlow),
      },
      members: members.map((name) => String(name)),
      template: {
        url: String(template?.url || ''),
        contentHash: String(template?.contentHash || ''),
      },
    }),
  );
}

/** 完整配置缓存检查：只读 `full:<client>` 行；签名含模板 URL 与内容哈希。 */
export function inspectFullConfigCache(
  db: CacheDb,
  aggregate: PublicAggregate,
  client: string,
  options: FormatOptions | null | undefined,
  isSubscriptionEnabled: (name: string) => boolean,
  template: FullConfigTemplateSignature,
  now: number = Date.now(),
): ContentCacheInspection {
  const membership = aggregateContentMembership(aggregate, isSubscriptionEnabled);
  const signature = fullConfigCacheSignature(
    aggregate,
    client,
    options,
    membership.enabled,
    template,
  );
  const formatId = fullConfigFormatId(client);
  const row = readRow(db, aggregate.id, formatId);
  const matched = Boolean(row && String(row.content || '') !== '' && row.signature === signature);
  if (!matched || !row) {
    return {
      aggregateId: Number(aggregate?.id) || 0,
      membership,
      signature,
      row: null,
      matched: false,
      fresh: false,
      cooldownActive: false,
    };
  }
  return {
    aggregateId: Number(aggregate?.id) || 0,
    membership,
    signature,
    row,
    matched: true,
    fresh: isFresh(row.cached_at, now),
    cooldownActive: isCooldownActive(row.last_failed_at, now),
  };
}

function isCooldownActive(lastFailedAt: unknown, now: unknown) {
  const failed = Date.parse(String(lastFailedAt || ''));
  if (!Number.isFinite(failed)) return false;
  const elapsed = Number(now) - failed;
  return elapsed >= 0 && elapsed < SUBSCRIPTION_CONTENT_CACHE_COOLDOWN_MS;
}

function isFresh(cachedAt: unknown, now: unknown) {
  const cached = Date.parse(String(cachedAt || ''));
  if (!Number.isFinite(cached)) return false;
  const elapsed = Number(now) - cached;
  return elapsed >= 0 && elapsed < SUBSCRIPTION_CONTENT_FRESH_MS;
}

function readRow(db: CacheDb, aggregateId: unknown, formatId: unknown): ContentCacheRow | null {
  try {
    return (
      db
        .prepare(
          'SELECT * FROM subscription_content_cache WHERE aggregate_id = ? AND format_id = ?',
        )
        .get(Number(aggregateId), String(formatId)) || null
    );
  } catch {
    return null;
  }
}

export function inspectAggregateContentCache(
  db: CacheDb,
  aggregate: PublicAggregate,
  format: FormatLike | null | undefined,
  options: FormatOptions | null | undefined,
  isSubscriptionEnabled: (name: string) => boolean,
  now: number = Date.now(),
): ContentCacheInspection {
  const membership = aggregateContentMembership(aggregate, isSubscriptionEnabled);
  const signature = contentCacheSignature(aggregate, format, options, membership.enabled);
  const row = readRow(db, aggregate.id, format?.id);
  const matched = Boolean(row && String(row.content || '') !== '' && row.signature === signature);
  if (!matched || !row) {
    return {
      aggregateId: Number(aggregate?.id) || 0,
      membership,
      signature,
      row: null,
      matched: false,
      fresh: false,
      cooldownActive: false,
    };
  }
  return {
    aggregateId: Number(aggregate?.id) || 0,
    membership,
    signature,
    row,
    matched: true,
    fresh: isFresh(row.cached_at, now),
    cooldownActive: isCooldownActive(row.last_failed_at, now),
  };
}

export function saveAggregateContentCache(
  db: CacheDb,
  { aggregateId, formatId, signature, content, cachedAt }: CacheSaveInput,
) {
  try {
    db.prepare(
      `INSERT INTO subscription_content_cache
         (aggregate_id, format_id, signature, content, cached_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(aggregate_id, format_id) DO UPDATE SET
         signature = excluded.signature,
         content = excluded.content,
         cached_at = excluded.cached_at,
         last_failed_at = NULL,
         last_error = NULL`,
    ).run(Number(aggregateId), String(formatId), String(signature), String(content), cachedAt);
    return true;
  } catch {
    return false;
  }
}

/**
 * 内容未变化时只续期 cached_at，避免每个公开请求全量重写 content。
 * 返回 false 让调用方回退到全量保存（例如行已被并发删除）。
 */
export function touchAggregateContentCache(
  db: CacheDb,
  {
    aggregateId,
    formatId,
    cachedAt,
    signature,
    expectedCachedAt,
    expectedLastFailedAt,
  }: CacheTouchInput,
) {
  try {
    const guarded =
      signature !== undefined ||
      expectedCachedAt !== undefined ||
      expectedLastFailedAt !== undefined;
    if (!guarded) {
      const info = db
        .prepare(
          `UPDATE subscription_content_cache
              SET cached_at = ?, last_failed_at = NULL, last_error = NULL
            WHERE aggregate_id = ? AND format_id = ?`,
        )
        .run(cachedAt, Number(aggregateId), String(formatId));
      return Number(info.changes) > 0;
    }
    const info = db
      .prepare(
        `UPDATE subscription_content_cache
            SET cached_at = ?, last_failed_at = NULL, last_error = NULL
          WHERE aggregate_id = ? AND format_id = ?
            AND signature = ? AND cached_at = ? AND last_failed_at IS ?`,
      )
      .run(
        cachedAt,
        Number(aggregateId),
        String(formatId),
        String(signature ?? ''),
        String(expectedCachedAt ?? ''),
        expectedLastFailedAt ?? null,
      );
    return Number(info.changes) > 0;
  } catch {
    return false;
  }
}

export function aggregateContentErrorSummary(err: ErrorLike | null | undefined) {
  const status = Number(err?.status) || 0;
  let summary = '内容生成失败';
  if (status === 504) summary = '订阅引擎请求超时';
  else if (status === 503) summary = '订阅引擎尚未启动';
  else if (status === 404) summary = '订阅引擎返回 404';
  else if ([400, 409, 413, 422].includes(status)) summary = `订阅引擎返回 ${status}`;
  else if (status === 502) summary = '订阅引擎返回异常';
  // eslint-disable-next-line no-control-regex -- 剥离 C0/DEL 防日志注入
  return summary.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, ERROR_MAX);
}

export function markAggregateContentCacheFailure(
  db: CacheDb,
  { aggregateId, formatId, signature, failedAt, error }: CacheFailureInput,
) {
  const summary = aggregateContentErrorSummary(error);
  try {
    db.prepare(
      `UPDATE subscription_content_cache
          SET last_failed_at = ?, last_error = ?
        WHERE aggregate_id = ? AND format_id = ? AND signature = ?`,
    ).run(failedAt, summary, Number(aggregateId), String(formatId), String(signature));
  } catch {
    /* 失败记录不改变公开响应 */
  }
  return summary;
}

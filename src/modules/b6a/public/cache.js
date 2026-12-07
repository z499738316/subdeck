/*
 * B6a 公开 `/sub` 内容快照：签名/成员预检/冷却/成功覆盖/失败记录。
 * 逻辑与旧 modules/aggregates/core/content-cache.js 同口径，SQL 直接走 3.0 连接；
 * 只使用公开所需字段，不读旧 db/旧 crypto。
 */
import { sha1 } from './util.js';

export const SUBSCRIPTION_CONTENT_CACHE_GENERATOR = 'subscription-content-v1';
export const SUBSCRIPTION_CONTENT_CACHE_COOLDOWN_MS = 300 * 1000;
/** 成功内容短 TTL：吸收客户端突发拉取，避免每个请求都打订阅引擎。 */
export const SUBSCRIPTION_CONTENT_FRESH_MS = 30 * 1000;
const ERROR_MAX = 1000;

function enabledMembers(config, isSubscriptionEnabled) {
  const raw = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
  const names = [];
  for (const item of raw) {
    const name = String(item && typeof item === 'object' ? item.name : (item ?? '')).trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names.filter((name) => isSubscriptionEnabled(name));
}

export function allMemberNames(config) {
  const raw = Array.isArray(config?.subscriptions) ? config.subscriptions : [];
  const names = [];
  for (const item of raw) {
    const name = String(item && typeof item === 'object' ? item.name : (item ?? '')).trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export function aggregateContentMembership(aggregate, isSubscriptionEnabled) {
  const all = allMemberNames(aggregate.config);
  const enabled = enabledMembers(aggregate.config, isSubscriptionEnabled);
  return {
    all,
    enabled,
    allDisabled: all.length > 0 && enabled.length === 0,
    hasCollection: Boolean(String(aggregate.collection || '').trim()),
  };
}

function contentCacheSignature(aggregate, format, options, members) {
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

function isCooldownActive(lastFailedAt, now) {
  const failed = Date.parse(String(lastFailedAt || ''));
  if (!Number.isFinite(failed)) return false;
  const elapsed = Number(now) - failed;
  return elapsed >= 0 && elapsed < SUBSCRIPTION_CONTENT_CACHE_COOLDOWN_MS;
}

function isFresh(cachedAt, now) {
  const cached = Date.parse(String(cachedAt || ''));
  if (!Number.isFinite(cached)) return false;
  const elapsed = Number(now) - cached;
  return elapsed >= 0 && elapsed < SUBSCRIPTION_CONTENT_FRESH_MS;
}

function readRow(db, aggregateId, formatId) {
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
  db,
  aggregate,
  format,
  options,
  isSubscriptionEnabled,
  now = Date.now(),
) {
  const membership = aggregateContentMembership(aggregate, isSubscriptionEnabled);
  const signature = contentCacheSignature(aggregate, format, options, membership.enabled);
  const row = readRow(db, aggregate.id, format?.id);
  const matched = Boolean(row && String(row.content || '') !== '' && row.signature === signature);
  return {
    aggregateId: Number(aggregate?.id) || 0,
    membership,
    signature,
    row,
    matched,
    fresh: matched && isFresh(row.cached_at, now),
    cooldownActive: matched && isCooldownActive(row.last_failed_at, now),
  };
}

export function saveAggregateContentCache(
  db,
  { aggregateId, formatId, signature, content, cachedAt },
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
export function touchAggregateContentCache(db, { aggregateId, formatId, cachedAt }) {
  try {
    const info = db
      .prepare(
        `UPDATE subscription_content_cache SET cached_at = ?
          WHERE aggregate_id = ? AND format_id = ?`,
      )
      .run(cachedAt, Number(aggregateId), String(formatId));
    return Number(info.changes) > 0;
  } catch {
    return false;
  }
}

export function aggregateContentErrorSummary(err) {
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
  db,
  { aggregateId, formatId, signature, failedAt, error },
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

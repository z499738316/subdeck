/*
 * 代理订阅内容快照（2.7.0）：签名、成员预检、冷却判定、成功覆盖与失败记录。
 *
 * 签名只使用 Sub-Deck 本地已有信息（SQLite 聚合行、配置、订阅启停状态），
 * 故障路径不查询引擎；公开 /sub 是 Sub-Store 透传，不注入公开域名，所以签名
 * 不含 publicBaseUrl。成员启停不增聚合 revision、隐藏链接同步令牌也不增
 * revision，二者必须单独进入签名。
 *
 * 行级 SQL 在 src/db/subscription-content-cache.js；本文件不出现 .prepare。
 */
import {
  deleteSubscriptionContentCacheRows,
  isSubscriptionEnabled,
  listSubscriptionContentCacheInfo,
  markSubscriptionContentCacheFailure,
  readSubscriptionContentCacheRow,
  writeSubscriptionContentCacheRow,
} from '../../../db.js';
import { sha1 } from '../../../infra/crypto.js';
import { moduleLogger } from '../../../infra/logger.js';
import { ALL_MEMBERS_DISABLED_CODE } from './shared-deps.js';
import { aggregateSubscriptionNames } from './rows.js';

const LOG_MODULE = 'aggregates';

/** 生成逻辑变化时递增，使旧快照整体失效。 */
export const SUBSCRIPTION_CONTENT_CACHE_GENERATOR = 'subscription-content-v1';
/** 失败冷却固定窗口：窗口内直接 stale，不触达上游、不滑动续期。 */
export const SUBSCRIPTION_CONTENT_CACHE_COOLDOWN_MS = 300 * 1000;
export const SUBSCRIPTION_CONTENT_CACHE_ERROR_MAX = 1000;

function enabledMembers(aggregate) {
  return aggregateSubscriptionNames(aggregate).filter((name) => isSubscriptionEnabled(name));
}

/** 全停用/未选成员的本地预检：只用 SQLite，不请求引擎。 */
export function aggregateContentMembership(aggregate) {
  const all = aggregateSubscriptionNames(aggregate);
  const enabled = enabledMembers(aggregate);
  return {
    all,
    enabled,
    allDisabled: all.length > 0 && enabled.length === 0,
    hasCollection: Boolean(String(aggregate?.collection || '').trim()),
  };
}

export function isAllMembersDisabledError(err) {
  return err?.status === 503 && err?.extra?.code === ALL_MEMBERS_DISABLED_CODE;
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

function readRowSafely(aggregateId, formatId) {
  try {
    return readSubscriptionContentCacheRow(aggregateId, formatId);
  } catch (err) {
    moduleLogger(LOG_MODULE).warn('读取订阅内容快照失败，按无快照处理', {
      errorName: String(err?.name || 'Error'),
    });
    return null;
  }
}

/**
 * 一次公开请求的快照视图：成员预检、签名、行、匹配与冷却状态。
 * 读库异常按「无快照」继续生成，不影响公开响应。
 */
export function inspectAggregateContentCache(aggregate, format, options, now = Date.now()) {
  const membership = aggregateContentMembership(aggregate);
  const signature = contentCacheSignature(aggregate, format, options, membership.enabled);
  const row = readRowSafely(aggregate.id, format?.id);
  const matched = Boolean(row && String(row.content || '') !== '' && row.signature === signature);
  return {
    aggregateId: Number(aggregate?.id) || 0,
    membership,
    signature,
    row,
    matched,
    cooldownActive: matched && isCooldownActive(row.last_failed_at, now),
  };
}

/** 成功覆盖内容/签名/cached_at 并清空失败字段；写失败不改变成功响应。 */
export function saveAggregateContentCache({ aggregateId, formatId, signature, content, cachedAt }) {
  try {
    writeSubscriptionContentCacheRow({ aggregateId, formatId, signature, content, cachedAt });
    return true;
  } catch (err) {
    moduleLogger(LOG_MODULE).warn('写入订阅内容快照失败，本次仍返回实时内容', {
      errorName: String(err?.name || 'Error'),
    });
    return false;
  }
}

/**
 * 生成阶段失败：只有行存在且签名匹配时更新 last_failed_at/last_error。
 * 返回脱敏后的错误摘要（只含类别与状态码，绝不含 err.message）。
 */
export function markAggregateContentCacheFailure({
  aggregateId,
  formatId,
  signature,
  failedAt,
  error,
}) {
  const summary = aggregateContentErrorSummary(error);
  try {
    markSubscriptionContentCacheFailure({
      aggregateId,
      formatId,
      signature,
      failedAt,
      error: summary,
    });
  } catch (err) {
    moduleLogger(LOG_MODULE).warn('记录订阅内容快照失败状态失败', {
      errorName: String(err?.name || 'Error'),
    });
  }
  return summary;
}

/** 失败类别摘要：固定映射，不复制 err.message（可能夹带上游 URL/凭据）。 */
export function aggregateContentErrorSummary(err) {
  const status = Number(err?.status) || 0;
  let summary = '内容生成失败';
  if (status === 504) summary = '订阅引擎请求超时';
  else if (status === 503) summary = '订阅引擎尚未启动';
  else if (status === 404) summary = '订阅引擎返回 404';
  else if ([400, 409, 413, 422].includes(status)) summary = `订阅引擎返回 ${status}`;
  else if (status === 502) summary = '订阅引擎返回异常';
  return summary
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // eslint-disable-line no-control-regex -- 有意剥离 C0/DEL 控制字符，避免写入 last_error
    .slice(0, SUBSCRIPTION_CONTENT_CACHE_ERROR_MAX);
}

export function getAggregateContentCacheInfo(aggregateId) {
  try {
    return listSubscriptionContentCacheInfo(aggregateId).map((row) => ({
      formatId: String(row.format_id),
      bytes: Number(row.bytes) || 0,
      cachedAt: row.cached_at,
      lastFailedAt: row.last_failed_at || null,
      lastError: row.last_error || '',
    }));
  } catch (err) {
    moduleLogger(LOG_MODULE).warn('读取订阅内容快照元数据失败', {
      errorName: String(err?.name || 'Error'),
    });
    return [];
  }
}

export function clearAggregateContentCache(aggregateId) {
  return deleteSubscriptionContentCacheRows(aggregateId);
}

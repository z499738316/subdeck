import { findAggregateBySlug, findAggregateBySlugAndKind } from '../../aggregates.js';
import { safeEqual } from '../../infra/crypto.js';
import { isAggregateExpired } from '../../shared/aggregate-expiry.js';

/*
 * 公开内容鉴权（订阅/规则/TVBox/书源/profile/status/资源共用）。
 *
 * token 取值顺序与迁移前完全一致：query.token → x-access-token → x-token；
 * 不做 trim。对象没有 accessToken 时保持匿名可访问；有 token 时任何不匹配都
 * 由调用方统一返回 404，不区分原因。
 */
export function publicToken(req, query) {
  return query.get('token') || req.headers['x-access-token'] || req.headers['x-token'] || '';
}

export function getPublicAggregate(req, slug, query, kind = null) {
  const aggregate = kind ? findAggregateBySlugAndKind(slug, kind) : findAggregateBySlug(slug);
  if (!aggregate || !aggregate.enabled || isAggregateExpired(aggregate.expiresAt)) return null;
  if (aggregate.accessToken) {
    if (!safeEqual(aggregate.accessToken, String(publicToken(req, query)))) return null;
  }
  return aggregate;
}

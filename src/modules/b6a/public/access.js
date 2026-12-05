/*
 * B6a 公开订阅访问判定：slug/kind/启用/到期/token；404 与访问上下文共用。
 */
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import { setAccessContext } from '../../../shared/access-context.js';
import { normalizeRuleType } from '../../legado/rules/index.js';
import { safeEqual, publicToken, sendPublicText } from './util.js';

export function findAggregate(aggregates, slug, kind) {
  const aggregate = aggregates.findInternalBySlug(slug);
  if (!aggregate) return null;
  if (kind && aggregate.kind !== kind) return null;
  return aggregate;
}

export function getPublicAggregate(ctx, request, slug, query, kind) {
  const aggregate = findAggregate(ctx.aggregates, slug, kind);
  if (!aggregate || !aggregate.enabled || isAggregateExpired(aggregate.expiresAt)) return null;
  if (aggregate.accessToken) {
    const token = publicToken(request.raw.url, request.headers);
    if (!safeEqual(aggregate.accessToken, String(token))) return null;
  }
  return aggregate;
}

export function mark(ctx, reply, patch) {
  setAccessContext(reply.raw, patch);
}

export function notFound(reply) {
  sendPublicText(reply, 404, 'Not Found');
}

export function rulesAggregateFor(ctx, slug, expectedRuleType) {
  const aggregate = findAggregate(ctx.aggregates, slug, 'rules');
  if (!aggregate || normalizeRuleType(aggregate.config?.ruleType) !== expectedRuleType) return null;
  return aggregate;
}

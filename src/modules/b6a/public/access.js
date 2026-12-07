/*
 * B6a 公开订阅访问判定：slug/kind/启用/到期/多密钥；404 与访问上下文共用。
 *
 * 多密钥：鉴权由 b3b accessKeyAuth 统一完成（迁移标记、旧列回退、全部停用、
 * 跨聚合隔离）；命中密钥只用于本次请求的派生链接与缓存签名，并写
 * detail.access_key_id/access_key_name 与密钥统计，不写明文/掩码/密文。
 */
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import { setAccessContext } from '../../../shared/access-context.js';
import { normalizeRuleType } from '../../legado/rules/index.js';
import { publicPrimaryCredential } from '../../b3b/aggregates/access-keys/auth.js';
import { cleanKeyName } from '../../b3b/aggregates/access-keys/model.js';
import { safeEqual, sendPublicText } from './util.js';

export function findAggregate(aggregates, slug, kind) {
  const aggregate = aggregates.findInternalBySlug(slug);
  if (!aggregate) return null;
  if (kind && aggregate.kind !== kind) return null;
  return aggregate;
}

function markAccessKey(ctx, reply, key) {
  if (!key) return;
  ctx.aggregates.accessKeys.recordUsage(key.id);
  mark(ctx, reply, {
    detail: { access_key_id: Number(key.id), access_key_name: cleanKeyName(key.name) || undefined },
  });
}

/**
 * 返回本次请求可用的聚合：命中密钥时用浅拷贝把 accessToken 替换为本次凭据，
 * 供 TVBox/profile 派生链接与内容缓存做按密钥隔离；未命中或匿名时保持原值。
 */
export function getPublicAggregate(ctx, request, reply, slug, query, kind) {
  const aggregate = findAggregate(ctx.aggregates, slug, kind);
  if (!aggregate || !aggregate.enabled || isAggregateExpired(aggregate.expiresAt)) return null;
  if (!ctx.aggregates.accessKeyAuth) {
    // 兼容测试桩/最小装配：无密钥服务时退回单 token 语义。
    if (aggregate.accessToken) {
      const token = publicPrimaryCredential(request.raw.url, request.headers);
      if (!safeEqual(aggregate.accessToken, String(token))) return null;
    }
    return aggregate;
  }
  const credential = publicPrimaryCredential(request.raw.url, request.headers);
  const result = ctx.aggregates.accessKeyAuth.resolve({
    aggregate,
    credentials: credential ? [credential] : [],
  });
  if (!result.allowed) return null;
  if (!result.key) return aggregate;
  markAccessKey(ctx, reply, result.key);
  return {
    ...aggregate,
    accessToken: String(result.key.value || ''),
    accessKeyId: Number(result.key.id),
    accessKeyName: cleanKeyName(result.key.name),
  };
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

export { safeEqual };

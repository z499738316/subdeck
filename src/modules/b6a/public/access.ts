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
import type { PublicReply, PublicRequest } from './util.js';

export interface PublicAggregateConfig {
  [key: string]: unknown;
  behavior?: string;
  format?: string;
  mode?: string;
  ruleType?: unknown;
  subscriptions?: unknown;
  resourceIds?: unknown;
  customResourceIds?: unknown;
  rules?: unknown;
}

export interface PublicAggregate {
  [key: string]: unknown;
  id: number;
  slug?: string;
  name?: string;
  kind?: string;
  collection?: string;
  config?: PublicAggregateConfig | null;
  ruleIds?: number[];
  enabled?: unknown;
  expiresAt?: string | null;
  revision?: number;
  updatedAt: string;
  accessToken?: string | null;
  accessKeyId?: number;
  accessKeyName?: string;
}

export interface PublicResource {
  [key: string]: unknown;
  id: number;
  name?: string;
  kind?: string;
  ruleType?: string;
  behavior?: string;
  format?: unknown;
  content?: string;
  sourceUrl?: string;
  enabled?: boolean;
  updatedAt: string;
}

/** 命中的访问密钥：只读取 id/name/value，value 只进本次请求的派生链接与缓存签名。 */
export interface AccessKeyLike {
  id?: unknown;
  name?: unknown;
  value?: unknown;
}

/** 鉴权结论由 b3b 既有实现判定，本模块只读取 allowed/key，不在此收窄。 */
export interface AccessKeyAuthLike {
  resolve: (input: { aggregate: PublicAggregate; credentials: string[] }) => {
    allowed: unknown;
    anonymous?: unknown;
    key?: AccessKeyLike | null;
  };
}

export interface PublicGateway {
  ensureAggregateCollection: (...args: unknown[]) => Promise<unknown>;
  aggregateCollectionName: (id: unknown) => string;
}

export interface PublicProfileContentOptions {
  baseUrl: unknown;
  maskTokens: boolean;
  createLinks: boolean;
}

export interface PublicProfileContentResult {
  content: string;
}

export interface PublicProfileRequest {
  aggregate: PublicAggregate;
  buildProfile(
    aggregate: PublicAggregate,
    options: { baseUrl?: unknown; maskTokens?: boolean },
  ): PublicProfileContentResult;
}

export interface PublicAggregates {
  findInternalBySlug: (slug: unknown) => PublicAggregate | null;
  findInternalById: (id: unknown) => PublicAggregate | null;
  findPublicResource: (id: unknown) => PublicResource | null;
  listPublicResourcesByKind: (kind: unknown) => PublicResource[];
  createProfileRequest?: (slug: unknown) => PublicProfileRequest | null;
  preparePublicProfileLinks: (config: unknown) => unknown;
  buildPublicProfileContent: (
    aggregate: PublicAggregate,
    options: PublicProfileContentOptions,
  ) => PublicProfileContentResult;
  isSubscriptionEnabled: (name: unknown) => boolean;
  publicGateway: PublicGateway;
  accessKeys: { recordUsage: (keyId: unknown) => void };
  accessKeyAuth?: AccessKeyAuthLike | null;
  nodeStats?: { schedule?: (payload: unknown) => unknown } | null;
}

export function findAggregate(aggregates: PublicAggregates, slug: unknown, kind: unknown) {
  const aggregate = aggregates.findInternalBySlug(slug);
  if (!aggregate) return null;
  if (kind && aggregate.kind !== kind) return null;
  return aggregate;
}

function markAccessKey(
  ctx: { aggregates: PublicAggregates },
  reply: PublicReply,
  key: AccessKeyLike | null | undefined,
) {
  if (!key) return;
  ctx.aggregates.accessKeys.recordUsage(key.id);
  mark(ctx, reply, {
    detail: { access_key_id: Number(key.id), access_key_name: cleanKeyName(key.name) || undefined },
  });
}

interface ResolvePublicAggregateInput {
  ctx: { aggregates: PublicAggregates };
  request: PublicRequest;
  reply: PublicReply;
  slug: unknown;
  kind: unknown;
  allowExpired?: boolean;
  preloaded?: PublicAggregate | null;
}

/**
 * 返回本次请求可用的聚合：命中密钥时用浅拷贝把 accessToken 替换为本次凭据，
 * 供 TVBox/profile 派生链接与内容缓存做按密钥隔离；未命中或匿名时保持原值。
 */
function resolvePublicAggregate({
  ctx,
  request,
  reply,
  slug,
  kind,
  allowExpired = false,
  preloaded = null,
}: ResolvePublicAggregateInput) {
  const aggregate =
    preloaded && (!kind || preloaded.kind === kind)
      ? preloaded
      : findAggregate(ctx.aggregates, slug, kind);
  if (!aggregate || !aggregate.enabled) return null;
  if (!allowExpired && isAggregateExpired(aggregate.expiresAt)) return null;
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

export function getPublicAggregate(
  ctx: { aggregates: PublicAggregates },
  request: PublicRequest,
  reply: PublicReply,
  slug: unknown,
  query: unknown,
  kind: unknown,
  preloaded?: PublicAggregate | null,
) {
  return resolvePublicAggregate({ ctx, request, reply, slug, kind, preloaded });
}

/** 订阅聚合到期后仍需通过鉴权并返回占位内容；其余聚合维持到期不可访问。 */
export function getPublicAggregateAllowExpired(
  ctx: { aggregates: PublicAggregates },
  request: PublicRequest,
  reply: PublicReply,
  slug: unknown,
  query: unknown,
  kind: unknown,
) {
  return resolvePublicAggregate({ ctx, request, reply, slug, kind, allowExpired: true });
}

export function mark(ctx: unknown, reply: PublicReply, patch: Record<string, unknown>) {
  setAccessContext(reply.raw, patch);
}

export function notFound(reply: PublicReply) {
  sendPublicText(reply, 404, 'Not Found');
}

export function rulesAggregateFor(
  ctx: { aggregates: PublicAggregates },
  slug: unknown,
  expectedRuleType: unknown,
) {
  const aggregate = findAggregate(ctx.aggregates, slug, 'rules');
  if (!aggregate || normalizeRuleType(aggregate.config?.ruleType) !== expectedRuleType) return null;
  return aggregate;
}

export { safeEqual };

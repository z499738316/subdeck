/*
 * 公开 `/sub/<slug>?full=1&target=<client>` 处理器：
 * 复用既有鉴权/启用/到期占位语义与优先级；仅精确单个 `full=1` 启用。
 * 固定错误：400 Unsupported Full Config Target / 404 Not Found / 404 Full Config Not Configured /
 * 503 All Subscriptions Disabled / 502 Format Unavailable / 502 Full Config Unavailable；
 * 成功响应头 X-SubDeck-Mode: full-config、X-SubDeck-Format、X-SubDeck-Full: 1、X-SubDeck-Cache。
 */
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import { readAccessContext } from '../../../shared/access-context.js';
import { HttpError } from '../../../infra/errors.js';
import { ALL_MEMBERS_DISABLED_CODE } from '../../b3b/aggregates/config-build/collection-core.js';
import {
  fullConfigTemplatesFromConfig,
  isFullConfigClient,
} from '../../b3b/aggregates/full-config.js';
import { resolveAggregateFormat } from '../../b3b/aggregates/links.js';
import { getPublicAggregateAllowExpired, mark, notFound } from './access.js';
import type { PublicAggregate } from './access.js';
import { aggregateContentMembership } from './cache.js';
import { FullConfigUnavailableError } from './full-config-template.js';
import { sendExpiredSubscription, sendPublicContent, sendPublicText, truthyFlag } from './util.js';
import type { PublicPluginContext } from './plugin.js';
import type { PublicContent } from './content.js';
import type { PublicReply, PublicRequest } from './util.js';
import type { FullConfigClient } from '../../b3b/aggregates/full-config.js';

/** 仅精确单个 `full=1` 启用完整配置；其它值/重复参数/缺失全部走既有纯节点路径。 */
export function isFullConfigQuery(query: URLSearchParams): boolean {
  const values = query.getAll('full');
  return values.length === 1 && values[0] === '1';
}

function fullTargetFormat(query: URLSearchParams) {
  const target = query.get('target');
  const format = resolveAggregateFormat(target === null ? '' : target);
  if (!format || !isFullConfigClient(format.id)) return null;
  return format;
}

function markFullCache(ctx: PublicPluginContext, reply: PublicReply, cache: 'fresh' | 'stale') {
  const current = readAccessContext(reply.raw).detail;
  const detail =
    current && typeof current === 'object' && !Array.isArray(current)
      ? { ...(current as Record<string, unknown>), cache }
      : { cache };
  mark(ctx, reply, { detail });
}

function sendFullFailure(reply: PublicReply, err: unknown): boolean {
  if (err instanceof FullConfigUnavailableError) {
    sendPublicText(reply, 502, 'Full Config Unavailable');
    return true;
  }
  if (!(err instanceof HttpError)) return false;
  const code = String((err as { extra?: { code?: unknown } }).extra?.code || '');
  if (err.status === 503 && code === ALL_MEMBERS_DISABLED_CODE) {
    sendPublicText(reply, 503, 'All Subscriptions Disabled');
    return true;
  }
  if (err.status === 502 && code === 'format_unavailable') {
    sendPublicText(reply, 502, 'Format Unavailable');
    return true;
  }
  return false;
}

function sendFullConfigSuccess(
  ctx: PublicPluginContext,
  request: PublicRequest,
  reply: PublicReply,
  client: string,
  result: Awaited<ReturnType<PublicContent['buildFullConfig']>>,
) {
  markFullCache(ctx, reply, result.cache);
  const headers: Record<string, string> = {
    'X-SubDeck-Mode': 'full-config',
    'X-SubDeck-Format': client,
    'X-SubDeck-Full': '1',
    'X-SubDeck-Cache': result.cache,
  };
  if (result.cache === 'stale') {
    headers['X-SubDeck-Cache-Age'] = String(result.cacheAgeSeconds || 0);
  }
  if (result.lastModified) headers['Last-Modified'] = new Date(result.lastModified).toUTCString();
  sendPublicContent(request, reply, result.body, result.contentType, headers);
}

function sendMembershipBlock(
  ctx: PublicPluginContext,
  reply: PublicReply,
  aggregate: Parameters<typeof aggregateContentMembership>[0],
): boolean {
  const membership = aggregateContentMembership(aggregate, ctx.aggregates.isSubscriptionEnabled);
  if (membership.allDisabled) {
    sendPublicText(reply, 503, 'All Subscriptions Disabled');
    return true;
  }
  if (!membership.enabled.length && !membership.hasCollection) {
    sendPublicText(reply, 502, 'Format Unavailable');
    return true;
  }
  return false;
}

function markAggregateIdentity(
  ctx: PublicPluginContext,
  reply: PublicReply,
  aggregate: PublicAggregate,
  extra: Record<string, unknown>,
) {
  mark(ctx, reply, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
    ...extra,
  });
}

export async function handleSubFull(
  ctx: PublicPluginContext,
  request: PublicRequest,
  reply: PublicReply,
  slug: string,
  query: URLSearchParams,
) {
  mark(ctx, reply, { kind: 'subscription', targetType: 'aggregate', slug, variant: 'full-config' });
  const aggregate = getPublicAggregateAllowExpired(ctx, request, reply, slug, query, 'substore');
  if (!aggregate) {
    notFound(reply);
    return;
  }
  const format = fullTargetFormat(query);
  if (!format) {
    markAggregateIdentity(ctx, reply, aggregate, {});
    sendPublicText(reply, 400, 'Unsupported Full Config Target');
    return;
  }
  const client = format.id as FullConfigClient;
  markAggregateIdentity(ctx, reply, aggregate, { variant: `full:${client}` });
  if (isAggregateExpired(aggregate.expiresAt)) {
    sendExpiredSubscription(request, reply, format);
    return;
  }
  if (sendMembershipBlock(ctx, reply, aggregate)) return;
  const templateUrl = fullConfigTemplatesFromConfig(aggregate.config)[client];
  if (!templateUrl) {
    sendPublicText(reply, 404, 'Full Config Not Configured');
    return;
  }
  const options = {
    includeUnsupportedProxy: truthyFlag(query.get('includeUnsupportedProxy')),
    prettyYaml: truthyFlag(query.get('prettyYaml')),
    noFlow: truthyFlag(query.get('noFlow')),
  };
  try {
    const result = await ctx.content.buildFullConfig({ aggregate, client, templateUrl, options });
    sendFullConfigSuccess(ctx, request, reply, client, result);
  } catch (err) {
    if (!sendFullFailure(reply, err)) throw err;
  }
}

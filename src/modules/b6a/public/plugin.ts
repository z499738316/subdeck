/*
 * B6a 公开订阅输出插件（10 条成功路径）。
 * - 只在根路径注册（不经 surface）；
 * - 路由族 wildcard 只用于承接请求，实际匹配沿用旧正则（raw URL pathname）；
 * - 4.1 起公开聚合只保留无后缀路径；旧后缀（.yaml/.yml/.json/.xml/.txt/.list）
 *   在 slug 查询之前按路径级守卫统一 404，不依赖 slug 语法或数据库状态；
 *   格式/子资源端点例外（.sing-box.json/.adguard.txt/source/<key>.json）先判例外；
 * - 仅 GET/HEAD；其他方法落静态 404；响应头/状态/体与旧实现逐字节对齐；
 * - config.external：跳过 request-guards 的 query/body 预检（非法 query 交给
 *   旧协议 handler 输出 404/400 文本），错误出口兜底也保持纯文本。
 * - 框架级解析失败（非法百分号/超长参数）由 external-framework 的 public 分支
 *   输出纯文本 404，与旧入口一致。
 */
import cors from '@fastify/cors';
import etag from '@fastify/etag';
import crypto from 'node:crypto';
import { HttpError } from '../../../infra/errors.js';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import { aggregateProviderKey } from '../../../shared/aggregate-provider-key.js';
import { RULE_TYPE_PROXY, normalizeRuleType } from '../../legado/rules/index.js';
import { resolveAggregateFormat } from '../../b3b/aggregates/links.js';
import { ALL_MEMBERS_DISABLED_CODE } from '../../b3b/aggregates/config-build/collection-core.js';
import { renderPublicContent } from '../../b3b/resources/content.js';
import {
  findAggregate,
  getPublicAggregate,
  getPublicAggregateAllowExpired,
  mark,
  notFound,
  rulesAggregateFor,
} from './access.js';
import { handleSource } from './source.js';
import * as rulesHook from '../../plugins/public-hook.js';
import { RULE_FORMAT_ADGUARD, RULE_FORMAT_SING_BOX } from '../../rule-formats/service.js';
import {
  buildExpiredSubscription,
  rawPathname,
  rawQuery,
  sendPublicContent,
  sendPublicText,
} from './util.js';
import type { PublicAggregates, PublicAggregate } from './access.js';
import type { PublicContent } from './content.js';
import type { PublicReply, PublicRequest } from './util.js';

const SAFE_SEGMENT = '[A-Za-z0-9._-]+';
// 例外/无点段：不允许用 `.`/`..`/`%2E` 夹带旧后缀或其他段。
const PLAIN_SEGMENT = '[A-Za-z0-9_-]+';
const PUBLIC_FAMILIES = [
  '/sub/*',
  '/profile/*',
  '/rules/*',
  '/tvbox/*',
  '/booksource/*',
  '/opml/*',
  '/raw/*',
];

/** 公开聚合按 IP 限流：客户端定时拉取远低于该频率，洪水请求直接 429。 */
export const PUBLIC_RATE_LIMIT = Object.freeze({ max: 120, windowMs: 60_000, key: 'ip' });

// 保留的格式/子资源端点（不是旧兼容）：先于后缀守卫放行。
const RULE_FORMAT_EXCEPTION = new RegExp(
  `^/rules/proxy/${PLAIN_SEGMENT}\\.(?:sing-box\\.json|adguard\\.txt)$`,
);
const TVBOX_SOURCE_EXCEPTION = new RegExp(
  `^/tvbox/${PLAIN_SEGMENT}/source/${PLAIN_SEGMENT}\\.json$`,
);
// 4.0 兼容旧后缀：路径级拒绝，大小写不敏感；编码变体不会匹配路由正则，同样 404。
const LEGACY_SUFFIX_PATTERN = /\.(?:ya?ml|list|json|xml|txt)$/i;

/** Fastify 应用的最小 seam：只声明公开插件用到的注册方法。 */
interface PublicApp {
  register: (
    plugin: (...args: never[]) => unknown,
    options?: Record<string, unknown>,
  ) => Promise<unknown>;
  addHook: (
    name: string,
    handler: (request: PublicRequest, reply: PublicReply, payload: unknown) => unknown,
  ) => void;
  route: (options: {
    method: string;
    url: string;
    config: Record<string, unknown>;
    handler: (request: PublicRequest, reply: PublicReply) => unknown;
  }) => void;
}

/** composition 注入的 services seam：只读取 b3b.aggregates 与 b6a.publicContent。 */
export interface PublicServices {
  b3b?: { aggregates?: PublicAggregates } | null;
  b6a?: { publicContent?: PublicContent } | null;
  plugins?: rulesHook.PublicRulesTransformPort | null;
}

export interface PublicSubscriptionOptions {
  services?: PublicServices | null;
  publicBase?: ((raw: unknown) => string) | null;
}

/** 公开路由共享上下文（与 source.handleSource 的 ctx 结构一致）。 */
export interface PublicPluginContext {
  aggregates: PublicAggregates;
  content: PublicContent;
  publicBase?: ((raw: unknown) => string) | null;
  plugins?: rulesHook.PublicRulesTransformPort | null;
}

interface ProfileRuleEntry {
  type?: string;
  id?: unknown;
}

interface RulesMeta {
  kind: string;
  variant: string;
}

interface RulesAggregateInput {
  slug: string;
  meta: RulesMeta;
  query: URLSearchParams;
  expectedRuleType: unknown;
}

function isRetainedFormatPath(pathname: string) {
  return RULE_FORMAT_EXCEPTION.test(pathname) || TVBOX_SOURCE_EXCEPTION.test(pathname);
}

/**
 * 旧后缀守卫：在 slug 查询之前判定；带后缀的对象即使存在也不得命中。
 * 例外端点必须精确匹配（不允许把任意 .json/.txt 放宽为例外）。
 */
function isLegacySuffixPath(pathname: string) {
  if (isRetainedFormatPath(pathname)) return false;
  return LEGACY_SUFFIX_PATTERN.test(pathname);
}

export async function registerPublicSubscriptions(
  app: PublicApp,
  { services, publicBase }: PublicSubscriptionOptions = {},
) {
  const aggregates = services?.b3b?.aggregates;
  if (!aggregates) return;
  const content = services.b6a?.publicContent;
  if (!content) return;
  const ctx: PublicPluginContext = { aggregates, content, publicBase };
  ctx.plugins = services?.plugins ?? null;
  await app.register(async (instance: PublicApp) => {
    await instance.register(etag, {
      hashFn: (payload: string | Uint8Array) =>
        crypto.createHash('sha1').update(payload).digest('hex'),
    });
    // 404/4xx 不发布 ETag（旧后缀守卫与失败响应不得带内容指纹）。
    instance.addHook('onSend', async (request, reply, payload) => {
      if (reply.statusCode >= 400) reply.removeHeader('etag');
      return payload;
    });
    await instance.register(cors, { origin: '*', preflight: false });
    for (const family of PUBLIC_FAMILIES) {
      for (const method of ['GET', 'HEAD']) {
        instance.route({
          method,
          url: family,
          config: { auth: false, accessLog: true, external: true, rateLimit: PUBLIC_RATE_LIMIT },
          handler: (request, reply) => handlePublic(ctx, request, reply),
        });
      }
    }
  });
}

async function handlePublic(ctx: PublicPluginContext, request: PublicRequest, reply: PublicReply) {
  const pathname = rawPathname(request.raw.url);
  const query = rawQuery(request.raw.url);
  if (isLegacySuffixPath(pathname)) {
    sendPublicText(reply, 404, 'Not Found');
    return;
  }
  if (await handleProfileAndSub(ctx, request, reply, pathname, query)) return;
  if (await handleRules(ctx, request, reply, pathname, query)) return;
  if (await handleSource(ctx, request, reply, pathname, query)) return;
  notFound(reply);
}

async function handleProfileAndSub(
  ctx: PublicPluginContext,
  request: PublicRequest,
  reply: PublicReply,
  pathname: string,
  query: URLSearchParams,
) {
  let match: RegExpMatchArray | null;
  const profileSlug = PLAIN_SEGMENT;
  match = pathname.match(new RegExp(`^/profile/(${profileSlug})/rule/([A-Za-z0-9_-]+)$`));
  if (match) {
    mark(ctx, reply, {
      kind: 'rules',
      targetType: 'aggregate',
      slug: match[1],
      variant: 'rule-provider',
    });
    await handleProfileRuleProvider(ctx, request, reply, match[1], match[2], query);
    return true;
  }
  match = pathname.match(new RegExp(`^/profile/(${profileSlug})$`));
  if (match) {
    await handleProfile(ctx, request, reply, match[1], query);
    return true;
  }
  if ((match = pathname.match(new RegExp(`^/sub/(${SAFE_SEGMENT})$`)))) {
    await handleSub(ctx, request, reply, match[1], query);
    return true;
  }
  return false;
}

async function handleProfile(
  ctx: PublicPluginContext,
  request: PublicRequest,
  reply: PublicReply,
  slug: string,
  query: URLSearchParams,
) {
  mark(ctx, reply, { kind: 'subscription', targetType: 'aggregate', slug, variant: 'profile' });
  const profileRequest = ctx.aggregates.createProfileRequest?.(slug) || null;
  const aggregate = profileRequest
    ? profileRequest.aggregate
    : findAggregate(ctx.aggregates, slug, 'profile');
  if (
    !aggregate ||
    aggregate.kind !== 'profile' ||
    !aggregate.enabled ||
    isAggregateExpired(aggregate.expiresAt)
  ) {
    notFound(reply);
    return;
  }
  const allowed = getPublicAggregate(ctx, request, reply, slug, query, 'profile', aggregate);
  if (!allowed) {
    notFound(reply);
    return;
  }
  mark(ctx, reply, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
  });
  try {
    const baseUrl = ctx.publicBase ? ctx.publicBase(request.raw) : '';
    const result = ctx.content.buildProfile(allowed, baseUrl, profileRequest);
    sendPublicContent(request, reply, result.body, result.contentType);
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      sendPublicText(reply, 409, 'No Usable Members');
      return;
    }
    throw err;
  }
}

function profileEntry(aggregate: PublicAggregate, key: string): ProfileRuleEntry | undefined {
  const entries = Array.isArray(aggregate.config?.rules) ? aggregate.config.rules : [];
  return entries.find(
    (entry) =>
      entry &&
      (entry.type === 'resource' || entry.type === 'aggregate') &&
      aggregateProviderKey(aggregate.id, entry.type, entry.id) === key,
  );
}

function ruleProviderContent(ctx: PublicPluginContext, entry: ProfileRuleEntry | null | undefined) {
  if (entry?.type === 'aggregate') {
    const aggregate = ctx.aggregates.findInternalById(Number(entry.id));
    if (
      !aggregate ||
      aggregate.kind !== 'rules' ||
      normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY ||
      !aggregate.enabled ||
      isAggregateExpired(aggregate.expiresAt)
    ) {
      return null;
    }
    const built = ctx.content.buildRules(aggregate);
    return {
      body: built.body,
      contentType: built.contentType,
      updatedAt: aggregate.updatedAt,
      name: aggregate.name,
    };
  }
  const resource = ctx.aggregates.findPublicResource(Number(entry?.id));
  if (
    !resource ||
    resource.kind !== 'rules' ||
    normalizeRuleType(resource.ruleType) !== RULE_TYPE_PROXY ||
    !resource.enabled
  ) {
    return null;
  }
  const rendered = renderPublicContent(resource);
  return {
    body: rendered.body,
    contentType: rendered.contentType,
    updatedAt: resource.updatedAt,
    name: resource.name,
  };
}

async function handleProfileRuleProvider(
  ctx: PublicPluginContext,
  request: PublicRequest,
  reply: PublicReply,
  slug: string,
  key: string,
  query: URLSearchParams,
) {
  const profileRequest = ctx.aggregates.createProfileRequest?.(slug) || null;
  const aggregate = profileRequest
    ? profileRequest.aggregate
    : findAggregate(ctx.aggregates, slug, 'profile');
  if (!aggregate || !aggregate.enabled || isAggregateExpired(aggregate.expiresAt)) {
    notFound(reply);
    return;
  }
  if (!getPublicAggregate(ctx, request, reply, slug, query, 'profile', aggregate)) {
    notFound(reply);
    return;
  }
  const content = ruleProviderContent(ctx, profileEntry(aggregate, key));
  if (!content) {
    notFound(reply);
    return;
  }
  mark(ctx, reply, {
    kind: 'rules',
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
    variant: 'rule-provider',
  });
  try {
    sendPublicContent(request, reply, content.body, content.contentType, {
      'X-SubDeck-Mode': 'profile-rule-provider',
      'Last-Modified': new Date(content.updatedAt || aggregate.updatedAt).toUTCString(),
    });
  } catch {
    sendPublicText(reply, 502, 'Rule Provider Unavailable');
  }
}

function sendExpiredSubscription(
  request: PublicRequest,
  reply: PublicReply,
  format: { id: string; contentType: string },
) {
  sendPublicContent(request, reply, buildExpiredSubscription(format.id), format.contentType, {
    'X-SubDeck-Format': String(format.id),
    'X-SubDeck-Mode': 'expired',
    'X-SubDeck-Expired': '1',
  });
}

// 参数类型化后保持单行签名以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
function sendSubFailure(reply: PublicReply, err: unknown): boolean {
  if (!(err instanceof HttpError)) return false;
  const code = String((err as { extra?: { code?: unknown } }).extra?.code || '');
  if (err.status === 503 && code === ALL_MEMBERS_DISABLED_CODE) {
    sendPublicText(reply, 503, 'All Subscriptions Disabled');
  } else if (err.status === 400) {
    sendPublicText(reply, 400, 'Unsupported Format');
  } else {
    sendPublicText(reply, 502, 'Format Unavailable');
  }
  return true;
}

function subResponseHeaders(
  format: { id: string },
  result: { cache?: string; cacheAgeSeconds?: number },
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-SubDeck-Format': String(format.id),
    'X-SubDeck-Mode': 'passthrough',
    'X-SubDeck-Cache': result.cache || 'fresh',
  };
  if (result.cache === 'stale')
    headers['X-SubDeck-Cache-Age'] = String(result.cacheAgeSeconds || 0);
  return headers;
}

async function handleSub(
  ctx: PublicPluginContext,
  request: PublicRequest,
  reply: PublicReply,
  slug: string,
  query: URLSearchParams,
) {
  const target = query.get('target');
  mark(ctx, reply, {
    kind: 'subscription',
    targetType: 'aggregate',
    slug,
    variant: String(target || 'mihomo').slice(0, 80),
  });
  const aggregate = getPublicAggregateAllowExpired(ctx, request, reply, slug, query, 'substore');
  if (!aggregate) {
    notFound(reply);
    return;
  }
  const format = resolveAggregateFormat(target);
  if (!format) {
    mark(ctx, reply, {
      targetType: 'aggregate',
      targetId: aggregate.id,
      targetName: aggregate.name,
      slug: aggregate.slug,
    });
    sendPublicText(reply, 400, 'Unsupported Format');
    return;
  }
  mark(ctx, reply, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
    variant: format.id,
  });
  if (isAggregateExpired(aggregate.expiresAt)) {
    sendExpiredSubscription(request, reply, format);
    return;
  }
  const options = {
    includeUnsupportedProxy: truthyFlag(query.get('includeUnsupportedProxy')),
    prettyYaml: truthyFlag(query.get('prettyYaml')),
    noFlow: truthyFlag(query.get('noFlow')),
  };
  try {
    const result = await ctx.content.buildSub(aggregate, format, options);
    if (result.cache === 'stale') mark(ctx, reply, { detail: { cache: 'stale' } });
    sendPublicContent(
      request,
      reply,
      result.body,
      result.contentType,
      subResponseHeaders(format, result),
    );
  } catch (err) {
    if (!sendSubFailure(reply, err)) throw err;
  }
}

async function handleRules(
  ctx: PublicPluginContext,
  request: PublicRequest,
  reply: PublicReply,
  pathname: string,
  query: URLSearchParams,
) {
  let match: RegExpMatchArray | null;
  if (
    (match = pathname.match(
      new RegExp(`^/rules/proxy/(${PLAIN_SEGMENT})\\.(sing-box\\.json|adguard\\.txt)$`),
    ))
  ) {
    const format = match[2] === 'sing-box.json' ? RULE_FORMAT_SING_BOX : RULE_FORMAT_ADGUARD;
    return handleRulesProxyFormat(ctx, request, reply, match[1], format, query);
  }
  match = pathname.match(new RegExp(`^/rules/proxy/(${SAFE_SEGMENT})$`));
  if (match) {
    return handleRulesAggregate(ctx, request, reply, {
      slug: match[1],
      meta: { kind: 'rules', variant: 'list' },
      query,
      expectedRuleType: RULE_TYPE_PROXY,
    });
  }
  match = pathname.match(new RegExp(`^/rules/replacerule/(${SAFE_SEGMENT})$`));
  if (match) {
    return handleRulesAggregate(ctx, request, reply, {
      slug: match[1],
      meta: { kind: 'replacerule', variant: 'json' },
      query,
      expectedRuleType: 'replace',
    });
  }
  match = pathname.match(new RegExp(`^/rules/tocrule/(${SAFE_SEGMENT})$`));
  if (match) {
    return handleRulesAggregate(ctx, request, reply, {
      slug: match[1],
      meta: { kind: 'tocrule', variant: 'json' },
      query,
      expectedRuleType: 'toc',
    });
  }
  return false;
}

async function handleRulesAggregate(
  ctx: PublicPluginContext,
  request: PublicRequest,
  reply: PublicReply,
  { slug, meta, query, expectedRuleType }: RulesAggregateInput,
) {
  mark(ctx, reply, { kind: meta.kind, targetType: 'aggregate', slug, variant: meta.variant });
  const aggregate = rulesAggregateFor(ctx, slug, expectedRuleType);
  if (!aggregate) {
    notFound(reply);
    return true;
  }
  mark(ctx, reply, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
  });
  const allowed = getPublicAggregate(ctx, request, reply, slug, query, 'rules');
  if (!allowed) {
    notFound(reply);
    return true;
  }
  try {
    const result = ctx.content.buildRules(allowed);
    const ruleType = normalizeRuleType(allowed.config?.ruleType);
    const headers: Record<string, string> = {
      'X-SubDeck-Mode':
        ruleType === RULE_TYPE_PROXY ? 'rules-aggregate' : `${ruleType}-rules-aggregate`,
      'X-SubDeck-Rule-Type': ruleType,
      'X-SubDeck-Rules': String(result.stats.rules),
      'X-SubDeck-Skipped': String(result.stats.skipped),
    };
    if (result.lastModified) headers['Last-Modified'] = new Date(result.lastModified).toUTCString();
    const body = await rulesHook.transformAggregate(ctx.plugins, allowed.id, ruleType, result);
    rulesHook.applyCountHeaders(headers, result.body, body);
    sendPublicContent(request, reply, body, result.contentType, headers);
  } catch {
    sendPublicText(reply, 502, 'Rules Aggregate Unavailable');
  }
  return true;
}

async function handleRulesProxyFormat(
  ctx: PublicPluginContext,
  request: PublicRequest,
  reply: PublicReply,
  slug: string,
  format: string,
  query: URLSearchParams,
) {
  mark(ctx, reply, { kind: 'rules', targetType: 'aggregate', slug, variant: format });
  const aggregate = rulesAggregateFor(ctx, slug, RULE_TYPE_PROXY);
  if (!aggregate) {
    notFound(reply);
    return true;
  }
  mark(ctx, reply, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
  });
  const allowed = getPublicAggregate(ctx, request, reply, slug, query, 'rules');
  if (!allowed) {
    notFound(reply);
    return true;
  }
  try {
    const result = ctx.content.buildRuleFormat(allowed, format, query.get('strategy'));
    const headers: Record<string, string> = {
      'X-SubDeck-Mode': 'rules-aggregate',
      'X-SubDeck-Format': format,
      'X-SubDeck-Converted': String(result.stats.converted),
      'X-SubDeck-Skipped': String(result.stats.skipped),
    };
    if (result.lastModified) headers['Last-Modified'] = new Date(result.lastModified).toUTCString();
    const body = await rulesHook.transformFormat(ctx.plugins, allowed.id, format, result);
    rulesHook.applyCountHeaders(headers, result.body, body);
    sendPublicContent(request, reply, body, result.contentType, headers);
  } catch {
    sendPublicText(reply, 502, 'Rules Aggregate Unavailable');
  }
  return true;
}

function truthyFlag(value: unknown) {
  return ['true', '1', 'yes'].includes(
    String(value ?? '')
      .trim()
      .toLowerCase(),
  );
}

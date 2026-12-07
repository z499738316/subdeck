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
import { renderPublicContent } from '../../b3b/resources/content.js';
import { findAggregate, getPublicAggregate, mark, notFound, rulesAggregateFor } from './access.js';
import { handleSource } from './source.js';
import { RULE_FORMAT_ADGUARD, RULE_FORMAT_SING_BOX } from '../../rule-formats/service.js';
import { rawPathname, rawQuery, sendPublicContent, sendPublicText } from './util.js';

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

function isRetainedFormatPath(pathname) {
  return RULE_FORMAT_EXCEPTION.test(pathname) || TVBOX_SOURCE_EXCEPTION.test(pathname);
}

/**
 * 旧后缀守卫：在 slug 查询之前判定；带后缀的对象即使存在也不得命中。
 * 例外端点必须精确匹配（不允许把任意 .json/.txt 放宽为例外）。
 */
function isLegacySuffixPath(pathname) {
  if (isRetainedFormatPath(pathname)) return false;
  return LEGACY_SUFFIX_PATTERN.test(pathname);
}

export async function registerPublicSubscriptions(app, { services, publicBase } = {}) {
  const aggregates = services?.b3b?.aggregates;
  if (!aggregates) return;
  const content = services.b6a?.publicContent;
  if (!content) return;
  const ctx = { aggregates, content, publicBase };
  await app.register(async (instance) => {
    await instance.register(etag, {
      hashFn: (payload) => crypto.createHash('sha1').update(payload).digest('hex'),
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

async function handlePublic(ctx, request, reply) {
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

async function handleProfileAndSub(ctx, request, reply, pathname, query) {
  let match;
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

async function handleProfile(ctx, request, reply, slug, query) {
  mark(ctx, reply, { kind: 'subscription', targetType: 'aggregate', slug, variant: 'profile' });
  const aggregate = findAggregate(ctx.aggregates, slug, 'profile');
  if (
    !aggregate ||
    !aggregate.enabled ||
    isAggregateExpired(aggregate.expiresAt) ||
    !aggregate.accessToken
  ) {
    notFound(reply);
    return;
  }
  if (!getPublicAggregate(ctx, request, slug, query, 'profile')) {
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
    const result = ctx.content.buildProfile(aggregate, baseUrl);
    sendPublicContent(request, reply, result.body, result.contentType);
  } catch (err) {
    if (err instanceof HttpError && err.status === 409) {
      sendPublicText(reply, 409, 'No Usable Members');
      return;
    }
    throw err;
  }
}

function profileEntry(aggregate, key) {
  const entries = Array.isArray(aggregate.config?.rules) ? aggregate.config.rules : [];
  return entries.find(
    (entry) =>
      entry &&
      (entry.type === 'resource' || entry.type === 'aggregate') &&
      aggregateProviderKey(aggregate.id, entry.type, entry.id) === key,
  );
}

function ruleProviderContent(ctx, entry) {
  if (entry?.type === 'aggregate') {
    const aggregate = ctx.aggregates.findInternalById(Number(entry.id));
    if (
      !aggregate ||
      aggregate.kind !== 'rules' ||
      normalizeRuleType(aggregate.config?.ruleType) !== RULE_TYPE_PROXY ||
      !aggregate.enabled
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

async function handleProfileRuleProvider(ctx, request, reply, slug, key, query) {
  const aggregate = findAggregate(ctx.aggregates, slug, 'profile');
  if (!aggregate || !aggregate.enabled || !aggregate.accessToken) {
    notFound(reply);
    return;
  }
  if (!getPublicAggregate(ctx, request, slug, query, 'profile')) {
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

async function handleSub(ctx, request, reply, slug, query) {
  const target = query.get('target');
  mark(ctx, reply, {
    kind: 'subscription',
    targetType: 'aggregate',
    slug,
    variant: String(target || 'mihomo').slice(0, 80),
  });
  const aggregate = getPublicAggregate(ctx, request, slug, query, 'substore');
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
  const options = {
    includeUnsupportedProxy: truthyFlag(query.get('includeUnsupportedProxy')),
    prettyYaml: truthyFlag(query.get('prettyYaml')),
    noFlow: truthyFlag(query.get('noFlow')),
  };
  try {
    const result = await ctx.content.buildSub(aggregate, format, options);
    if (result.cache === 'stale') mark(ctx, reply, { detail: { cache: 'stale' } });
    const headers = {
      'X-SubDeck-Format': String(format.id),
      'X-SubDeck-Mode': 'passthrough',
      'X-SubDeck-Cache': result.cache || 'fresh',
    };
    if (result.cache === 'stale')
      headers['X-SubDeck-Cache-Age'] = String(result.cacheAgeSeconds || 0);
    sendPublicContent(request, reply, result.body, result.contentType, headers);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    if (err.status === 503) sendPublicText(reply, 503, 'All Subscriptions Disabled');
    else if (err.status === 400) sendPublicText(reply, 400, 'Unsupported Format');
    else sendPublicText(reply, 502, 'Format Unavailable');
  }
}

async function handleRules(ctx, request, reply, pathname, query) {
  let match;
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

async function handleRulesAggregate(ctx, request, reply, { slug, meta, query, expectedRuleType }) {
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
  const allowed = getPublicAggregate(ctx, request, slug, query, 'rules');
  if (!allowed) {
    notFound(reply);
    return true;
  }
  try {
    const result = ctx.content.buildRules(allowed);
    const ruleType = normalizeRuleType(allowed.config?.ruleType);
    const headers = {
      'X-SubDeck-Mode':
        ruleType === RULE_TYPE_PROXY ? 'rules-aggregate' : `${ruleType}-rules-aggregate`,
      'X-SubDeck-Rule-Type': ruleType,
      'X-SubDeck-Rules': String(result.stats.rules),
      'X-SubDeck-Skipped': String(result.stats.skipped),
    };
    if (result.lastModified) headers['Last-Modified'] = new Date(result.lastModified).toUTCString();
    sendPublicContent(request, reply, result.body, result.contentType, headers);
  } catch {
    sendPublicText(reply, 502, 'Rules Aggregate Unavailable');
  }
  return true;
}

async function handleRulesProxyFormat(ctx, request, reply, slug, format, query) {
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
  const allowed = getPublicAggregate(ctx, request, slug, query, 'rules');
  if (!allowed) {
    notFound(reply);
    return true;
  }
  try {
    const result = ctx.content.buildRuleFormat(allowed, format, query.get('strategy'));
    const headers = {
      'X-SubDeck-Mode': 'rules-aggregate',
      'X-SubDeck-Format': format,
      'X-SubDeck-Converted': String(result.stats.converted),
      'X-SubDeck-Skipped': String(result.stats.skipped),
    };
    if (result.lastModified) headers['Last-Modified'] = new Date(result.lastModified).toUTCString();
    sendPublicContent(request, reply, result.body, result.contentType, headers);
  } catch {
    sendPublicText(reply, 502, 'Rules Aggregate Unavailable');
  }
  return true;
}

function truthyFlag(value) {
  return ['true', '1', 'yes'].includes(
    String(value ?? '')
      .trim()
      .toLowerCase(),
  );
}

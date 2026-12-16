/*
 * B6a 公开订阅 tvbox/booksource/opml/raw 输出处理器。
 */
import { aggregateProviderKey } from '../../../shared/aggregate-provider-key.js';
import { renderPublicContent } from '../../b3b/resources/content.js';
import { findAggregate, getPublicAggregate, mark, notFound } from './access.js';
import { sendPublicContent, sendPublicText } from './util.js';
import type { PublicAggregates } from './access.js';
import type { PublicContent } from './content.js';
import type { PublicReply, PublicRequest } from './util.js';

const SAFE_SEGMENT = '[A-Za-z0-9._-]+';
const PLAIN_SEGMENT = '[A-Za-z0-9_-]+';

export interface PublicSourceContext {
  aggregates: PublicAggregates;
  content: PublicContent;
  publicBase?: ((raw: unknown) => string) | null;
}

interface FileSourceMatch {
  format: string;
  slug: string;
}

function matchFileSource(pathname: string): FileSourceMatch | null {
  const opml = pathname.match(new RegExp(`^/opml/(${SAFE_SEGMENT})$`));
  const raw = opml ? null : pathname.match(new RegExp(`^/raw/(${SAFE_SEGMENT})$`));
  if (!opml && !raw) return null;
  const match = opml || raw;
  if (!match) return null;
  return { format: opml ? 'opml' : 'raw', slug: match[1] };
}

/** 合法时间戳转 HTTP 日期（秒级精度）；空/无效返回空串，避免输出 Invalid Date。 */
function httpDate(value: unknown): string {
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toUTCString() : '';
}

// 参数类型化后保持单行签名以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
export async function handleSource(ctx: PublicSourceContext, request: PublicRequest, reply: PublicReply, pathname: string, query: URLSearchParams) {
  let match: RegExpMatchArray | null;
  // 子资源端点例外：保留 `.json` 形态；slug/key 不带点，防止夹带旧后缀或跨段。
  match = pathname.match(
    new RegExp(`^/tvbox/(${PLAIN_SEGMENT})/source/(${PLAIN_SEGMENT})\\.json$`),
  );
  if (!match) {
    match = pathname.match(new RegExp(`^/tvbox/(${SAFE_SEGMENT})/source/(${PLAIN_SEGMENT})$`));
  }
  if (match) {
    mark(ctx, reply, {
      kind: 'tvbox',
      targetType: 'aggregate',
      slug: match[1],
      variant: 'tvbox-source',
    });
    await handleTvboxSource(ctx, request, reply, match[1], match[2], query);
    return true;
  }
  match = pathname.match(new RegExp(`^/tvbox/(${SAFE_SEGMENT})$`));
  if (match) {
    const single = String(query.get('format') || '').toLowerCase() === 'single';
    mark(ctx, reply, {
      kind: 'tvbox',
      targetType: 'aggregate',
      slug: match[1],
      variant: single ? 'tvbox-single' : 'tvbox-multi',
    });
    await handleTvbox(ctx, request, reply, match[1], query);
    return true;
  }
  match = pathname.match(new RegExp(`^/booksource/(${SAFE_SEGMENT})$`));
  if (match) {
    mark(ctx, reply, {
      kind: 'booksource',
      targetType: 'aggregate',
      slug: match[1],
      variant: 'json',
    });
    await handleBookSource(ctx, request, reply, match[1], query);
    return true;
  }
  const fileSource = matchFileSource(pathname);
  if (fileSource) {
    mark(ctx, reply, {
      kind: 'file',
      targetType: 'aggregate',
      slug: fileSource.slug,
      variant: fileSource.format,
    });
    await handleFile(ctx, request, reply, fileSource.slug, fileSource.format, query);
    return true;
  }
  return false;
}

async function handleTvboxSource(
  ctx: PublicSourceContext,
  request: PublicRequest,
  reply: PublicReply,
  slug: string,
  key: string,
  query: URLSearchParams,
) {
  const aggregate = findAggregate(ctx.aggregates, slug, 'tvbox');
  if (!aggregate || !aggregate.enabled) {
    notFound(reply);
    return;
  }
  if (!getPublicAggregate(ctx, request, reply, slug, query, 'tvbox')) {
    notFound(reply);
    return;
  }
  const ids = Array.isArray(aggregate.config?.customResourceIds)
    ? aggregate.config.customResourceIds
    : [];
  const resourceId = ids.find((id) => aggregateProviderKey(aggregate.id, 'resource', id) === key);
  if (!resourceId) {
    notFound(reply);
    return;
  }
  const resource = ctx.aggregates.findPublicResource(Number(resourceId));
  if (!resource || resource.kind !== 'tvbox_json' || !resource.enabled) {
    notFound(reply);
    return;
  }
  mark(ctx, reply, {
    kind: 'tvbox',
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
    variant: 'tvbox-source',
  });
  try {
    const rendered = renderPublicContent(resource);
    sendPublicContent(request, reply, rendered.body, rendered.contentType, {
      'X-SubDeck-Mode': 'tvbox-aggregate-source',
      'Last-Modified': new Date(resource.updatedAt).toUTCString(),
    });
  } catch {
    sendPublicText(reply, 502, 'TVBox Source Unavailable');
  }
}

// 参数类型化后保持单行签名以维持函数 ≤60 行；格式指令不改变运行期与类型语义。
// prettier-ignore
function tvboxSingleHeaders(merged: {
  cachedAt?: string;
  updatedAt?: string;
  cache?: string;
  stats?: { sites?: number; lives?: number } | null;
  stale?: boolean;
  partial?: boolean;
  sourceErrors?: unknown[];
}): Record<string, string> {
  const headers: Record<string, string> = {
    'X-SubDeck-Mode': 'tvbox-single',
    'X-SubDeck-Cache': merged.cache || 'fresh',
    'X-SubDeck-Sites': String(merged.stats?.sites ?? 0),
    'X-SubDeck-Lives': String(merged.stats?.lives ?? 0),
  };
  if (merged.cachedAt || merged.updatedAt)
    headers['Last-Modified'] = new Date(merged.cachedAt || merged.updatedAt || '').toUTCString();
  if (merged.stale) headers.Warning = '110 - "Response is Stale"';
  if (merged.partial || (merged.sourceErrors && merged.sourceErrors.length)) {
    headers['X-SubDeck-Partial'] = '1';
  }
  return headers;
}

function tvboxMultiHeaders(result: {
  cachedAt?: string;
  updatedAt?: string;
  cache?: string;
  body: string;
  stats?: { urls?: unknown } | null;
  stale?: boolean;
  partial?: boolean;
  sourceErrors?: unknown[];
}): Record<string, string> {
  const headers: Record<string, string> = {
    'X-SubDeck-Mode': 'tvbox-multi-repo',
    'X-SubDeck-Cache': result.cache || 'fresh',
  };
  if (result.cachedAt || result.updatedAt)
    headers['Last-Modified'] = new Date(result.cachedAt || result.updatedAt || '').toUTCString();
  if (result.stats?.urls !== undefined) headers['X-SubDeck-Urls'] = String(result.stats.urls);
  else {
    try {
      const urls = JSON.parse(result.body)?.urls;
      if (Array.isArray(urls)) headers['X-SubDeck-Urls'] = String(urls.length);
    } catch {
      /* 缓存内容损坏时交给正常响应 */
    }
  }
  if (result.stale) headers.Warning = '110 - "Response is Stale"';
  if (result.partial || (result.sourceErrors && result.sourceErrors.length)) {
    headers['X-SubDeck-Partial'] = '1';
  }
  return headers;
}

async function handleTvbox(
  ctx: PublicSourceContext,
  request: PublicRequest,
  reply: PublicReply,
  slug: string,
  query: URLSearchParams,
) {
  const aggregate = findAggregate(ctx.aggregates, slug, 'tvbox');
  if (!aggregate) {
    notFound(reply);
    return;
  }
  mark(ctx, reply, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
  });
  const allowed = getPublicAggregate(ctx, request, reply, slug, query, 'tvbox');
  if (!allowed) {
    notFound(reply);
    return;
  }
  const baseUrl = ctx.publicBase ? ctx.publicBase(request.raw) : '';
  try {
    if (String(query.get('format') || '').toLowerCase() === 'single') {
      const merged = await ctx.content.tvboxBuilder.buildMergedBody(allowed);
      const mergedForHeader = { ...merged, updatedAt: allowed.updatedAt };
      sendPublicContent(
        request,
        reply,
        merged.body,
        'application/json; charset=utf-8',
        tvboxSingleHeaders(mergedForHeader),
      );
      return;
    }
    const result = await ctx.content.tvboxBuilder.buildAggregateBody(allowed, {
      publicBaseUrl: baseUrl,
    });
    const resultForHeader = { ...result, updatedAt: allowed.updatedAt };
    sendPublicContent(
      request,
      reply,
      result.body,
      'application/json; charset=utf-8',
      tvboxMultiHeaders(resultForHeader),
    );
  } catch {
    sendPublicText(reply, 502, 'TVBox Aggregate Unavailable');
  }
}

async function handleBookSource(
  ctx: PublicSourceContext,
  request: PublicRequest,
  reply: PublicReply,
  slug: string,
  query: URLSearchParams,
) {
  const aggregate = findAggregate(ctx.aggregates, slug, 'book_source');
  if (!aggregate) {
    notFound(reply);
    return;
  }
  mark(ctx, reply, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
  });
  const allowed = getPublicAggregate(ctx, request, reply, slug, query, 'book_source');
  if (!allowed) {
    notFound(reply);
    return;
  }
  try {
    const result = ctx.content.buildBookSource(allowed);
    const headers: Record<string, string> = {
      'X-SubDeck-Mode': 'book-source-aggregate',
      'X-SubDeck-Book-Sources': String(result.stats.bookSources),
      'X-SubDeck-Skipped': String(result.stats.skipped),
    };
    if (result.lastModified) headers['Last-Modified'] = new Date(result.lastModified).toUTCString();
    sendPublicContent(request, reply, result.body, result.contentType, headers);
  } catch {
    sendPublicText(reply, 502, 'Book Source Aggregate Unavailable');
  }
}

async function handleFile(
  ctx: PublicSourceContext,
  request: PublicRequest,
  reply: PublicReply,
  slug: string,
  format: string,
  query: URLSearchParams,
) {
  const aggregate = findAggregate(ctx.aggregates, slug, 'file');
  if (!aggregate || aggregate.config?.format !== format) {
    notFound(reply);
    return;
  }
  mark(ctx, reply, {
    targetType: 'aggregate',
    targetId: aggregate.id,
    targetName: aggregate.name,
    slug: aggregate.slug,
  });
  const allowed = getPublicAggregate(ctx, request, reply, slug, query, 'file');
  if (!allowed) {
    notFound(reply);
    return;
  }
  try {
    const built = ctx.content.buildFile(allowed);
    const headers: Record<string, string> = {
      'X-SubDeck-Mode': 'file-aggregate',
      'X-SubDeck-Format': format,
    };
    const lastModified = httpDate(built.lastModified) || httpDate(allowed.updatedAt);
    if (lastModified) headers['Last-Modified'] = lastModified;
    if (built.partial) headers['X-SubDeck-Partial'] = '1';
    sendPublicContent(request, reply, built.body, built.contentType, headers);
  } catch {
    sendPublicText(reply, 502, 'File Aggregate Unavailable');
  }
}

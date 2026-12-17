/*
 * 文件聚合（kind=file）内容生成：OPML 合并去重 / raw 顺序拼接。
 *
 * 只读取聚合 config.resourceIds 指向的资源，逐项校验 kind 与 enabled；
 * 停用/缺失/不可用成员跳过并标记 partial，全部不可用返回 502 语义错误。
 * OPML 一律“解析规范化 JSON → 合并 feeds → 重新渲染”，不拼接原始 XML；
 * raw 为纯文本，单资源逐字一致，多资源按顺序拼接并补足单个换行。
 */
import { HttpError } from '../../../../infra/errors.js';
import {
  OPML_CONTENT_TYPE,
  OPML_KIND,
  parseOpmlContent,
  renderOpmlXml,
} from '../../../../shared/opml.js';

export const FILE_AGGREGATE_MAX_BYTES = 4 * 1024 * 1024;
export const FILE_AGGREGATE_MAX_FEEDS = 5000;

interface FileAggregateInput {
  name?: unknown;
  config?: { format?: string; resourceIds?: unknown } | null;
}

interface FileResource {
  id?: unknown;
  kind?: unknown;
  enabled?: unknown;
  content?: unknown;
  updatedAt?: unknown;
}

interface FileAggregateDeps {
  findResourceById(id: number): FileResource | null;
}

interface SkippedMember {
  id?: unknown;
  reason: string;
}

interface OpmlFeed {
  title: string;
  xmlUrl: string;
  htmlUrl: string;
  category: string;
}

export interface FileAggregateResult {
  content: string;
  contentType: string;
  stats: Record<string, unknown>;
  partial: boolean;
  skipped: SkippedMember[];
  lastModified: string;
}

const FILE_KIND_BY_FORMAT: Record<string, string> = { opml: OPML_KIND, raw: 'raw' };
const RAW_CONTENT_TYPE = 'text/plain; charset=utf-8';

function unavailable(): HttpError {
  return new HttpError(502, '文件聚合没有可用内容', { code: 'file_aggregate_unavailable' });
}

function gatherMembers(aggregate: FileAggregateInput, deps: FileAggregateDeps) {
  const format = aggregate?.config?.format;
  const expectedKind = format === undefined ? undefined : FILE_KIND_BY_FORMAT[format];
  if (!expectedKind) throw unavailable();
  const ids = Array.isArray(aggregate?.config?.resourceIds) ? aggregate.config.resourceIds : [];
  const members: FileResource[] = [];
  const skipped: SkippedMember[] = [];
  for (const rawId of ids) {
    const id = Number(rawId);
    const resource = Number.isInteger(id) && id > 0 ? deps.findResourceById(id) : null;
    if (!resource) {
      skipped.push({ id: Number.isInteger(id) ? id : 0, reason: 'missing' });
      continue;
    }
    if (resource.kind !== expectedKind) {
      skipped.push({ id: resource.id, reason: 'kind-mismatch' });
      continue;
    }
    if (!resource.enabled) {
      skipped.push({ id: resource.id, reason: 'disabled' });
      continue;
    }
    members.push(resource);
  }
  return { format, expectedKind, ids, members, skipped };
}

function latestUpdatedAt(resources: FileResource[]): string {
  let latest = Number.NaN;
  for (const resource of resources) {
    if (typeof resource.updatedAt !== 'string') continue;
    const parsed = Date.parse(resource.updatedAt);
    if (!Number.isFinite(parsed)) continue;
    if (!Number.isFinite(latest) || parsed > latest) latest = parsed;
  }
  return Number.isFinite(latest) ? new Date(latest).toISOString() : '';
}

function opacityFeed(feed: Record<string, unknown> | null | undefined): OpmlFeed | null {
  if (!feed || typeof feed !== 'object' || Array.isArray(feed)) return null;
  const title = String(feed.title ?? '').trim();
  const xmlUrl = String(feed.xmlUrl ?? '').trim();
  if (!title || !xmlUrl) return null;
  return {
    title,
    xmlUrl,
    htmlUrl: String(feed.htmlUrl ?? '').trim(),
    category: String(feed.category ?? '').trim(),
  };
}

function mergeOpmlFeeds(members: FileResource[], skipped: SkippedMember[]) {
  const feeds: OpmlFeed[] = [];
  const participating: FileResource[] = [];
  const seen = new Set<string>();
  let parsedMembers = 0;
  for (const resource of members) {
    const parsed = parseOpmlContent(resource.content);
    if (!parsed) {
      skipped.push({ id: resource.id, reason: 'invalid-opml' });
      continue;
    }
    parsedMembers += 1;
    participating.push(resource);
    for (const raw of Array.isArray(parsed.feeds) ? parsed.feeds : []) {
      const feed = opacityFeed(raw);
      if (!feed || seen.has(feed.xmlUrl)) continue;
      seen.add(feed.xmlUrl);
      feeds.push(feed);
      if (feeds.length > FILE_AGGREGATE_MAX_FEEDS) {
        throw new HttpError(502, '文件聚合内容超过上限', { code: 'file_aggregate_too_large' });
      }
    }
  }
  return { feeds, parsedMembers, participating };
}

function buildOpmlContent(
  aggregate: FileAggregateInput,
  members: FileResource[],
  skipped: SkippedMember[],
) {
  const { feeds, parsedMembers, participating } = mergeOpmlFeeds(members, skipped);
  if (!parsedMembers) throw unavailable();
  const normalized = JSON.stringify(
    { version: 1, title: String(aggregate?.name || ''), feeds },
    null,
    2,
  );
  const content = renderOpmlXml(normalized, { fallbackTitle: aggregate?.name || '' });
  if (Buffer.byteLength(content, 'utf8') > FILE_AGGREGATE_MAX_BYTES) {
    throw new HttpError(502, '文件聚合内容超过上限', { code: 'file_aggregate_too_large' });
  }
  return {
    content,
    contentType: OPML_CONTENT_TYPE,
    lastModified: latestUpdatedAt(participating),
    stats: {
      format: 'opml',
      resources: members.length,
      enabledResources: members.length,
      feeds: feeds.length,
    },
  };
}

function joinRawSegments(segments: string[]): string {
  let body = '';
  for (const segment of segments) {
    if (body && !body.endsWith('\n')) body += '\n';
    body += segment;
    if (Buffer.byteLength(body, 'utf8') > FILE_AGGREGATE_MAX_BYTES) {
      throw new HttpError(502, '文件聚合内容超过上限', { code: 'file_aggregate_too_large' });
    }
  }
  return body;
}

function buildRawContent(aggregate: FileAggregateInput, members: FileResource[]) {
  const body = joinRawSegments(members.map((resource) => String(resource.content ?? '')));
  return {
    content: body,
    contentType: RAW_CONTENT_TYPE,
    lastModified: latestUpdatedAt(members),
    stats: {
      format: 'raw',
      resources: members.length,
      enabledResources: members.length,
      bytes: Buffer.byteLength(body, 'utf8'),
    },
  };
}

/**
 * 生成文件聚合公开内容。返回 `{ content, contentType, stats, partial, skipped }`；
 * 全部成员不可用时抛 502（调用方输出通用文案），部分跳过时 partial=true。
 */
export function buildFileAggregateContentWithDeps(
  aggregate: FileAggregateInput,
  deps: FileAggregateDeps,
): FileAggregateResult {
  const { format, ids, members, skipped } = gatherMembers(aggregate, deps);
  if (!members.length) throw unavailable();
  const built =
    format === 'opml'
      ? buildOpmlContent(aggregate, members, skipped)
      : buildRawContent(aggregate, members);
  return {
    ...built,
    stats: { ...built.stats, resources: ids.length },
    partial: skipped.length > 0,
    skipped,
  };
}

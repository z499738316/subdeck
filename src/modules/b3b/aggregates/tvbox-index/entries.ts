/*
 * buildTvboxIndex 的单次调用状态与多仓条目（S4-7 从 src/tvbox-aggregates.js 搬移）。
 * 原函数内的闭包变量与计数器改为每次调用新建的 ctx；本目录没有模块级可变状态，
 * 不访问任何上游地址。
 */

import { aggregateProviderKey } from '../../../../shared/aggregate-provider-key.js';

export interface IndexAggregateLike {
  id?: unknown;
  slug?: unknown;
  accessToken?: string | null;
}

export interface IndexResourceLike {
  id?: unknown;
  name?: string;
  kind?: unknown;
  enabled?: unknown;
  content?: string | null;
  sourceUrl?: string | null;
}

export interface IndexEntry {
  name: string;
  url: string;
  kind?: string;
  resourceId?: unknown;
  resourceName?: string;
  multiRepo?: boolean;
}

export interface IndexSource {
  name: string | undefined;
  kind: string;
  enabled: boolean;
  multiRepo: boolean;
  urls: number;
  bytes: number;
}

export interface SourceError {
  name: string | undefined;
  message: string;
}

export interface IndexCounts {
  selectedResources: number;
  enabledResources: number;
  singleResources: number;
  multiRepoResources: number;
  multiRepoChildren: number;
}

export interface TvboxIndexSource {
  name?: string;
  url?: unknown;
  enabled?: unknown;
}

export interface NormalizedTvboxValue {
  customResourceIds: unknown[];
  sources: TvboxIndexSource[];
  custom?: unknown;
  [key: string]: unknown;
}

export interface NormalizedTvboxValueSpec {
  value: NormalizedTvboxValue;
  warnings: string[];
  errors: string[];
}

export type NormalizedTvboxSpec =
  { value: null; warnings: string[]; errors: string[] } | NormalizedTvboxValueSpec;

export interface IndexContext {
  value: NormalizedTvboxValue;
  warnings: string[];
  sourceErrors: SourceError[];
  entries: IndexEntry[];
  sources: IndexSource[];
  seenUrls: Set<string>;
  counts: IndexCounts;
  resolveResource?: ((id: unknown) => IndexResourceLike | null | undefined) | null;
  publicBaseUrl: unknown;
  aggregate?: IndexAggregateLike | null;
}

interface EntryMeta {
  kind?: string;
  resourceId?: unknown;
  resourceName?: string;
  multiRepo?: boolean;
}

/**
 * 聚合内单配置子地址：只使用 TVBox 聚合自身 slug/token，key 不暴露资源
 * slug/id。预览态（未保存）用 slug 作为 scope。
 */
export function aggregateResourceUrl(
  aggregate: IndexAggregateLike,
  resource: { id?: unknown },
  publicBaseUrl: unknown,
): string {
  const base = String(publicBaseUrl || '').replace(/\/+$/, '');
  const scope = Number(aggregate?.id) > 0 ? Number(aggregate.id) : String(aggregate?.slug || '');
  const key = aggregateProviderKey(scope, 'resource', resource.id);
  const path = `/tvbox/${encodeURIComponent(String(aggregate?.slug || ''))}/source/${key}.json`;
  const url = base ? `${base}${path}` : path;
  if (!aggregate?.accessToken) return url;
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(aggregate.accessToken)}`;
}

function normalizeEntryUrl(rawUrl: unknown, name: string): string {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(`「${name}」的地址不合法`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`「${name}」只支持 http/https 地址`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`「${name}」的地址不能包含账号密码`);
  }
  parsed.hash = '';
  return parsed.href;
}

export function createIndexContext(
  normalized: NormalizedTvboxValueSpec,
  resolveResource: ((id: unknown) => IndexResourceLike | null | undefined) | null | undefined,
  publicBaseUrl: unknown,
  aggregate: IndexAggregateLike | null | undefined,
): IndexContext {
  const value = normalized.value;
  const warnings = [...normalized.warnings];
  const sourceErrors: SourceError[] = [];
  const entries: IndexEntry[] = [];
  const sources: IndexSource[] = [];
  const seenUrls = new Set<string>();
  const counts: IndexCounts = {
    selectedResources: 0,
    enabledResources: 0,
    singleResources: 0,
    multiRepoResources: 0,
    multiRepoChildren: 0,
  };
  return {
    value,
    warnings,
    sourceErrors,
    entries,
    sources,
    seenUrls,
    counts,
    resolveResource,
    publicBaseUrl,
    aggregate,
  };
}

export function addEntry(
  ctx: IndexContext,
  name: unknown,
  rawUrl: unknown,
  meta: EntryMeta = {},
): boolean {
  const safeName =
    String(name || '')
      .trim()
      .slice(0, 80) || 'TVBox 源';
  let url: string;
  try {
    url = normalizeEntryUrl(rawUrl, safeName);
  } catch (err) {
    const error = err as { message: string };
    ctx.sourceErrors.push({ name: safeName, message: error.message });
    return false;
  }
  if (ctx.seenUrls.has(url)) {
    ctx.warnings.push(`「${safeName}」与前面的地址重复，已跳过：${url}`);
    return false;
  }
  ctx.seenUrls.add(url);
  ctx.entries.push({ name: safeName, url, ...meta });
  return true;
}

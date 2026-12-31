/*
 * 完整配置生成编排（公开面）：
 * 成员预检（全停用 503 / 无可用 502）→ 模板获取（失败 502、不读缓存）→
 * 缓存签名检查（format_id=full:<client>，签名含模板 URL 与内容哈希）→
 * 新鲜命中直接返回 → 冷却期内返回匹配快照 stale → 引擎生成 → 合并 → 写快照。
 * stale 仅在「模板获取成功且哈希匹配 + 引擎失败」时返回；模板解析/合并失败不覆盖成功缓存、
 * 不 mark 冷却，也不回退纯节点。错误固定文案，日志只记 slug/client/固定类别。
 */
import { HttpError } from '../../../infra/errors.js';
import { ALL_MEMBERS_DISABLED_CODE } from '../../b3b/aggregates/config-build/collection-core.js';
import {
  aggregateContentMembership,
  fullConfigFormatId,
  inspectFullConfigCache,
  markAggregateContentCacheFailure,
  saveAggregateContentCache,
} from './cache.js';
import { mergeFullConfig } from './full-config-merge.js';
import { FullConfigUnavailableError, fetchFullConfigTemplate } from './full-config-template.js';
import { parseFullConfigTemplateUrl } from '../../b3b/aggregates/full-config.js';
import { resolveAggregateFormat } from '../../b3b/aggregates/links.js';
import type { FullConfigClient } from '../../b3b/aggregates/full-config.js';
import type { PublicAggregate, PublicAggregates } from './access.js';
import type {
  CacheDb,
  ContentCacheInspection,
  ContentCacheRow,
  ErrorLike,
  FormatLike,
  FormatOptions,
} from './cache.js';
import type { FullConfigTemplateResult } from './full-config-template.js';

export interface FullConfigLog {
  warn(message: string, fields?: Record<string, unknown>): void;
}

export interface FullConfigRuntimeDeps {
  db: CacheDb;
  aggregates: PublicAggregates;
  buildFile: (aggregate: PublicAggregate) => { content: string; lastModified?: string };
  fetchEngine: (
    aggregate: PublicAggregate,
    format: FormatLike,
    options: FormatOptions,
  ) => Promise<string>;
  fetchImpl?: Parameters<typeof fetchFullConfigTemplate>[0]['fetchImpl'];
  resolveTarget?: (url: string) => Promise<URL>;
  now?: () => number;
  log: FullConfigLog;
  templateLimits?: { timeoutMs?: number; maxBytes?: number };
}

export interface BuildFullConfigInput {
  aggregate: PublicAggregate;
  client: FullConfigClient;
  templateUrl: string;
  options: FormatOptions;
  now?: number;
}

export interface FullConfigContentResult {
  body: string;
  contentType: string;
  cache: 'fresh' | 'stale';
  cacheAgeSeconds?: number;
  lastModified: string;
}

function logCategory(
  deps: FullConfigRuntimeDeps,
  message: string,
  aggregate: PublicAggregate,
  client: FullConfigClient,
  category: string,
): void {
  deps.log.warn(message, {
    slug: String(aggregate.slug || ''),
    client,
    category,
  });
}

function latestIso(...values: unknown[]): string {
  let latest = 0;
  for (const value of values) {
    const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
    if (Number.isFinite(parsed) && parsed > latest) latest = parsed;
  }
  return latest ? new Date(latest).toISOString() : '';
}

function staleFullConfig(
  row: ContentCacheRow,
  format: FormatLike,
  now: number,
  lastModified: string,
): FullConfigContentResult {
  const cachedAt = Date.parse(String(row.cached_at || ''));
  const age = Number.isFinite(cachedAt) ? Math.max(0, Math.floor((now - cachedAt) / 1000)) : 0;
  return {
    body: String(row.content ?? ''),
    contentType: String(format.contentType || 'text/plain; charset=utf-8'),
    cache: 'stale',
    cacheAgeSeconds: age,
    lastModified,
  };
}

function assertMembership(deps: FullConfigRuntimeDeps, aggregate: PublicAggregate): void {
  const membership = aggregateContentMembership(aggregate, deps.aggregates.isSubscriptionEnabled);
  if (membership.allDisabled) {
    throw new HttpError(503, 'All Subscriptions Disabled', { code: ALL_MEMBERS_DISABLED_CODE });
  }
  if (!membership.enabled.length && !membership.hasCollection) {
    throw new HttpError(502, 'Format Unavailable', { code: 'format_unavailable' });
  }
}

async function obtainTemplate(
  deps: FullConfigRuntimeDeps,
  aggregate: PublicAggregate,
  client: FullConfigClient,
  templateUrl: string,
  now: number,
): Promise<FullConfigTemplateResult> {
  const parsed = parseFullConfigTemplateUrl(templateUrl);
  if (!parsed.ok) throw new FullConfigUnavailableError();
  try {
    return await fetchFullConfigTemplate(
      {
        aggregates: deps.aggregates,
        buildFile: deps.buildFile,
        fetchImpl: deps.fetchImpl,
        resolveTarget: deps.resolveTarget,
        now: () => now,
        timeoutMs: deps.templateLimits?.timeoutMs,
        maxBytes: deps.templateLimits?.maxBytes,
      },
      parsed.value,
    );
  } catch {
    logCategory(deps, '完整配置模板获取失败', aggregate, client, 'template_fetch');
    throw new FullConfigUnavailableError();
  }
}

async function buildFromEngine(
  deps: FullConfigRuntimeDeps,
  input: BuildFullConfigInput,
  format: FormatLike,
  template: FullConfigTemplateResult,
  cache: ContentCacheInspection,
  lastModified: string,
  now: number,
): Promise<FullConfigContentResult> {
  const { aggregate, client, options } = input;
  const formatId = fullConfigFormatId(client);
  let engineOutput: string;
  try {
    engineOutput = await deps.fetchEngine(aggregate, format, options);
  } catch (err) {
    if (cache.matched) {
      markAggregateContentCacheFailure(deps.db, {
        aggregateId: cache.aggregateId,
        formatId,
        signature: cache.signature,
        failedAt: new Date(now).toISOString(),
        error: err as ErrorLike,
      });
      logCategory(deps, '完整配置生成失败，已回退快照', aggregate, client, 'engine');
      return staleFullConfig(cache.row, format, now, lastModified);
    }
    logCategory(deps, '完整配置生成失败', aggregate, client, 'engine');
    throw new FullConfigUnavailableError();
  }
  let body: string;
  try {
    body = mergeFullConfig(client, template.content, engineOutput);
  } catch {
    // 模板解析/合并失败：不覆盖成功缓存、不 mark 冷却、不返回 stale/纯节点。
    logCategory(deps, '完整配置模板解析失败', aggregate, client, 'template_merge');
    throw new FullConfigUnavailableError();
  }
  saveAggregateContentCache(deps.db, {
    aggregateId: cache.aggregateId,
    formatId,
    signature: cache.signature,
    content: body,
    cachedAt: new Date(now).toISOString(),
  });
  return {
    body,
    contentType: format.contentType || 'text/plain; charset=utf-8',
    cache: 'fresh',
    lastModified,
  };
}

/** 完整配置主流程：返回合并后的正文与缓存状态；失败抛 FullConfigUnavailableError/HttpError。 */
export async function buildFullConfigContent(
  deps: FullConfigRuntimeDeps,
  input: BuildFullConfigInput,
): Promise<FullConfigContentResult> {
  const now = input.now ?? deps.now?.() ?? Date.now();
  const { aggregate, client, options } = input;
  const templateUrl = String(input.templateUrl || '').trim();
  assertMembership(deps, aggregate);
  const format = resolveAggregateFormat(client);
  if (!format || format.id !== client) throw new FullConfigUnavailableError();
  const template = await obtainTemplate(deps, aggregate, client, templateUrl, now);
  const cache = inspectFullConfigCache(
    deps.db,
    aggregate,
    client,
    options,
    deps.aggregates.isSubscriptionEnabled,
    { url: templateUrl, contentHash: template.contentHash },
    now,
  );
  const lastModified = latestIso(aggregate.updatedAt, template.lastModified);
  if (cache.matched && cache.fresh) {
    return {
      body: String(cache.row.content ?? ''),
      contentType: format.contentType,
      cache: 'fresh',
      lastModified,
    };
  }
  if (cache.matched && cache.cooldownActive) {
    return staleFullConfig(cache.row, format, now, lastModified);
  }
  return buildFromEngine(deps, input, format, template, cache, lastModified, now);
}

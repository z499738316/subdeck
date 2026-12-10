/*
 * buildTvboxIndex 的本机 TVBox 源处理（S4-7 从 src/tvbox-aggregates.js 搬移）：
 * 多仓型展开 urls，单配置型使用 Sub-Deck 自己的公开地址；同步执行，只读本地资源。
 */
import {
  isTvboxMultiRepo,
  normalizeTvboxMultiRepoUrls,
  parseTvboxJson,
  validateTvboxConfig,
} from '../../../tvbox/core/index.js';
import { addEntry, aggregateResourceUrl } from './entries.js';
import type { IndexContext, IndexResourceLike } from './entries.js';

/** 读取一个本机资源；不可用或已停用时记录错误/警告并返回 undefined。 */
function resolveIndexResource(ctx: IndexContext, id: unknown): IndexResourceLike | undefined {
  const { resolveResource, sourceErrors } = ctx;
  if (typeof resolveResource !== 'function') {
    sourceErrors.push({ name: `TVBox 源 #${id}`, message: '当前环境无法读取本地资源' });
    return undefined;
  }

  let resource: IndexResourceLike | null | undefined;
  try {
    resource = resolveResource(id);
  } catch (err) {
    sourceErrors.push({
      name: `TVBox 源 #${id}`,
      message: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
  if (!resource) {
    sourceErrors.push({ name: `TVBox 源 #${id}`, message: '资源不存在' });
    return undefined;
  }
  if (resource.kind !== 'tvbox_json') {
    sourceErrors.push({ name: resource.name, message: '引用的资源不是 TVBox 源' });
    return undefined;
  }
  if (!resource.enabled) {
    ctx.warnings.push(`「${resource.name}」已停用，已跳过`);
    ctx.sources.push({
      name: resource.name,
      kind: 'resource',
      enabled: false,
      multiRepo: false,
      urls: 0,
      bytes: Buffer.byteLength(resource.content || '', 'utf8'),
    });
    return undefined;
  }
  return resource;
}

function addMultiRepoResource(
  ctx: IndexContext,
  resource: IndexResourceLike,
  parsed: { urls?: unknown },
  bytes: number,
): void {
  ctx.counts.multiRepoResources += 1;
  const childWarnings: string[] = [];
  const children = normalizeTvboxMultiRepoUrls(parsed.urls, {
    baseUrl: resource.sourceUrl || '',
    label: `TVBox 源「${resource.name}」`,
    warnings: childWarnings,
  });
  ctx.warnings.push(...childWarnings);

  let added = 0;
  for (const child of children) {
    if (
      addEntry(ctx, child.name, child.url, {
        kind: 'resource',
        resourceId: resource.id,
        resourceName: resource.name,
        multiRepo: true,
      })
    ) {
      added += 1;
    }
  }
  ctx.counts.multiRepoChildren += added;
  if (!added) {
    ctx.sourceErrors.push({
      name: resource.name,
      message: '多仓中没有可用的单资源地址',
    });
  }
  ctx.sources.push({
    name: resource.name,
    kind: 'resource',
    enabled: true,
    multiRepo: true,
    urls: added,
    bytes,
  });
}

function addSingleResource(
  ctx: IndexContext,
  resource: IndexResourceLike,
  parsed: Record<string, unknown>,
  bytes: number,
): void {
  try {
    validateTvboxConfig(parsed, `TVBox 源「${resource.name}」`);
  } catch (err) {
    ctx.sourceErrors.push({
      name: resource.name,
      message: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  ctx.counts.singleResources += 1;
  if (!ctx.aggregate?.slug) {
    ctx.sourceErrors.push({
      name: resource.name,
      message: '无法生成聚合内地址，请先保存聚合',
    });
    return;
  }
  const url = aggregateResourceUrl(ctx.aggregate, resource, ctx.publicBaseUrl);
  if (!/^https?:\/\//i.test(url)) {
    ctx.sourceErrors.push({
      name: resource.name,
      message: '无法生成公开地址，请先配置公开访问地址',
    });
    return;
  }
  addEntry(ctx, resource.name, url, {
    kind: 'resource',
    resourceId: resource.id,
    resourceName: resource.name,
    multiRepo: false,
  });
  ctx.sources.push({
    name: resource.name,
    kind: 'resource',
    enabled: true,
    multiRepo: false,
    urls: 1,
    bytes,
  });
}

/** 处理 customResourceIds 中的一个本机 TVBox 源。 */
export function addIndexResource(ctx: IndexContext, id: unknown): void {
  ctx.counts.selectedResources += 1;
  const resource = resolveIndexResource(ctx, id);
  if (!resource) return;

  ctx.counts.enabledResources += 1;
  let parsed: Record<string, unknown>;
  try {
    parsed = parseTvboxJson(resource.content, `TVBox 源「${resource.name}」`);
  } catch (err) {
    ctx.sourceErrors.push({
      name: resource.name,
      message: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  const bytes = Buffer.byteLength(resource.content || '', 'utf8');
  if (isTvboxMultiRepo(parsed)) {
    addMultiRepoResource(ctx, resource, parsed, bytes);
    return;
  }
  addSingleResource(ctx, resource, parsed, bytes);
}

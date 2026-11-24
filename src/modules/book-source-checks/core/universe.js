import { listResourcesByKind } from '../../../db.js';
import { LEGADO_BOOK_SOURCE_KIND, parseBookSourceDocument } from '../../../legado.js';
import { clampText, hashOf } from './helpers.js';

/*
 * 书源全集构建（S6-6b-2 自 src/book-source-checks.js 移出；base 73 行按原求值顺序
 * 分段 ≤60）。URL 与原始 header 只用于本次运行内的探测，不写入数据库；跨合集按
 * source_hash 去重，停用条目让位给启用条目。
 */

function parseResourceSources(resource) {
  try {
    const parsed = parseBookSourceDocument(resource.content, `书源「${resource.name}」`);
    if (parsed.errors.length) {
      return { error: true, sources: [] };
    }
    return { error: false, sources: parsed.items };
  } catch {
    return { error: true, sources: [] };
  }
}

function selectUniverseResources(allResources, resourceIds, includeDisabledResources) {
  const selected = [];
  for (const resource of allResources) {
    const selectedById =
      Array.isArray(resourceIds) && resourceIds.length
        ? resourceIds.includes(resource.id)
        : !Array.isArray(resourceIds) || resourceIds === null
          ? true
          : false;
    if (Array.isArray(resourceIds) && resourceIds.length) {
      if (!selectedById) continue;
    } else if (!includeDisabledResources && !resource.enabled) {
      continue;
    }
    selected.push(resource);
  }
  return selected;
}

function collectUniverseSources(byHash, resource, sources) {
  for (const item of sources) {
    const url = String(item.bookSourceUrl ?? '').trim();
    if (!url) continue;
    const hash = hashOf(url);
    const entry = byHash.get(hash);
    const collection = { id: resource.id, name: resource.name, enabled: Boolean(resource.enabled) };
    if (entry) {
      if (!entry.collections.some((candidate) => candidate.id === collection.id)) {
        entry.collections.push(collection);
      }
      if (item.enabled !== false && entry.disabled) {
        entry.item = item;
        entry.disabled = false;
        entry.name = clampText(item.bookSourceName, 200) || entry.name;
        entry.group = clampText(item.bookSourceGroup, 200) || entry.group;
      }
      continue;
    }
    byHash.set(hash, {
      hash,
      url,
      item,
      name: clampText(item.bookSourceName, 200) || clampText(url, 200),
      group: clampText(item.bookSourceGroup, 200),
      disabled: item.enabled === false,
      collections: [collection],
    });
  }
}

/**
 * 解析所有书源合集，得到跨合集去重后的书源清单。
 * URL 与原始 header 只用于本次运行内的探测，不写入数据库。
 */
export function buildBookSourceUniverse({
  resourceIds = null,
  includeDisabledResources = false,
} = {}) {
  const allResources = listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  const selected = selectUniverseResources(allResources, resourceIds, includeDisabledResources);
  const byHash = new Map();
  const collections = [];
  let parseErrors = 0;

  for (const resource of selected) {
    const parsed = parseResourceSources(resource);
    collections.push({
      id: resource.id,
      name: resource.name,
      enabled: Boolean(resource.enabled),
      parseError: parsed.error,
      sourceCount: parsed.sources.length,
    });
    if (parsed.error) {
      parseErrors += 1;
      continue;
    }
    collectUniverseSources(byHash, resource, parsed.sources);
  }

  return {
    sources: [...byHash.values()],
    resources: selected,
    collections,
    parseErrorCount: parseErrors,
    disabledResourceCount: selected.filter((resource) => !resource.enabled).length,
  };
}

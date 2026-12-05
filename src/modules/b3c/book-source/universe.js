/* 书源全集构建（注入 db + legado 解析；URL/header 只用于本次探测，不落库）。 */
import { LEGADO_BOOK_SOURCE_KIND, parseBookSourceDocument } from '../../legado/core/index.js';
import { safeHost } from '../../../shared/net-guard.js';
import { listResourceRowsByKind, toResourceView } from '../repository.js';
import { sha1Hex } from '../hash.js';
import { clampText } from './constants.js';

const UNNAMED_SOURCE = '未命名书源';

export function hashOf(url) {
  return sha1Hex(String(url ?? '').trim());
}

/**
 * 书源显示名：只取 bookSourceName；缺失时回退为小写 host（已剥协议/userinfo/端口/路径/查询串），
 * 仍不可解析则用固定占位。绝不把完整 URL（含查询 token）当名称落库/出接口/进 CSV/审计。
 */
export function safeSourceName(item, url) {
  return clampText(item?.bookSourceName, 200) || safeHost(url) || UNNAMED_SOURCE;
}

function parseResourceSources(resource) {
  try {
    const parsed = parseBookSourceDocument(resource.content, `书源「${resource.name}」`);
    if (parsed.errors.length) return { error: true, sources: [] };
    return { error: false, sources: parsed.items };
  } catch {
    return { error: true, sources: [] };
  }
}

function selectUniverseResources(allResources, resourceIds, includeDisabledResources) {
  const selected = [];
  const hasIds = Array.isArray(resourceIds) && resourceIds.length > 0;
  for (const resource of allResources) {
    if (hasIds) {
      if (!resourceIds.includes(resource.id)) continue;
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
      name: safeSourceName(item, url),
      group: clampText(item.bookSourceGroup, 200),
      disabled: item.enabled === false,
      collections: [collection],
    });
  }
}

export function buildBookSourceUniverse(
  db,
  { resourceIds = null, includeDisabledResources = false } = {},
) {
  const allResources = listResourceRowsByKind(db, LEGADO_BOOK_SOURCE_KIND).map((row) =>
    toResourceView(row),
  );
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

/* TVBox 体检范围与目标全集（注入 db；只选启用资源，按上限截断并显式记录）。 */
import { listResourcesByKind } from '../repository.js';
import { extractTvboxTargets } from './targets.js';
import { TVBOX_CHECK_MAX_RESOURCES, TVBOX_CHECK_MAX_TARGETS, clampText } from './constants.js';
import type { B3cResourceView } from '../repository.js';
import type { TvboxTarget } from './targets.js';
import type { PlatformDatabase } from '../../../types/db.js';

export interface TvboxScopeInput {
  mode?: unknown;
  resourceIds?: unknown;
  sampleChannels?: unknown;
}

export interface TvboxScope {
  mode: string;
  resourceIds: number[];
  sampleChannels: boolean;
}

export interface TvboxScopedTarget extends TvboxTarget {
  resourceId: number;
  resourceName: string;
}

export interface TvboxParseError {
  id: unknown;
  name: unknown;
  reason: string;
}

export interface TvboxUniverse {
  scope: TvboxScope;
  resources: B3cResourceView[];
  targets: TvboxScopedTarget[];
  totalResources: number;
  truncatedResources: number;
  truncatedTargets: number;
  multiRepoResources: number;
  parseErrors: TvboxParseError[];
}

export function normalizeScope(scope: TvboxScopeInput = {}): TvboxScope {
  const mode = scope.mode === 'selected' ? 'selected' : 'all';
  const resourceIds = Array.isArray(scope.resourceIds)
    ? [...new Set(scope.resourceIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  return {
    mode,
    resourceIds,
    sampleChannels: Boolean(scope.sampleChannels),
  };
}

export function buildTvboxUniverse(
  db: PlatformDatabase,
  { scope = {} }: { scope?: TvboxScopeInput } = {},
): TvboxUniverse {
  const normalized = normalizeScope(scope);
  const all = listResourcesByKind(db, 'tvbox_json').filter((resource) => resource.enabled);
  const wanted = new Set(normalized.resourceIds);
  const matched =
    normalized.mode === 'selected'
      ? all.filter((resource) => wanted.has(Number(resource.id)))
      : all;
  const selected = matched.slice(0, TVBOX_CHECK_MAX_RESOURCES);
  const targets: TvboxScopedTarget[] = [];
  const parseErrors: TvboxParseError[] = [];
  let multiRepoResources = 0;
  for (const resource of selected) {
    const extracted = extractTvboxTargets(resource, { clampText });
    if (extracted.multiRepo) multiRepoResources += 1;
    if (extracted.parseError) {
      parseErrors.push({ id: resource.id, name: resource.name, reason: extracted.parseError });
      continue;
    }
    for (const target of extracted.targets) {
      targets.push({ ...target, resourceId: resource.id, resourceName: resource.name });
    }
  }
  const capped = targets.slice(0, TVBOX_CHECK_MAX_TARGETS);
  const seen = new Set();
  const deduped = [];
  for (const target of capped) {
    const key = `${target.resourceId}:${target.hash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(target);
  }
  return {
    scope: normalized,
    resources: selected,
    targets: deduped,
    totalResources: matched.length,
    truncatedResources: Math.max(0, matched.length - selected.length),
    truncatedTargets: Math.max(0, targets.length - capped.length),
    multiRepoResources,
    parseErrors,
  };
}

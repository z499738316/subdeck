/* S4-22 C2：scope 归一与全集构造（自 src/tvbox-checks.js 随迁，语义零改动）。 */
import { listResourcesByKind } from '../../../db.js';
import { extractTvboxTargets } from './targets.js';

export function normalizeScopeInput(scope = {}) {
  const mode = scope.mode === 'selected' ? 'selected' : 'all';
  const resourceIds = Array.isArray(scope.resourceIds)
    ? [...new Set(scope.resourceIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  return { mode, resourceIds };
}

export function buildTvboxUniverse(deps, { scope = {} } = {}) {
  const normalized = normalizeScopeInput(scope);
  const all = listResourcesByKind('tvbox_json').filter((resource) => resource.enabled);
  const wanted = new Set(normalized.resourceIds);
  const matched =
    normalized.mode === 'selected'
      ? all.filter((resource) => wanted.has(Number(resource.id)))
      : all;
  const selected = matched.slice(0, deps.TVBOX_CHECK_MAX_RESOURCES);
  const targets = [];
  const parseErrors = [];
  let multiRepoResources = 0;
  for (const resource of selected) {
    const extracted = extractTvboxTargets(resource, deps);
    if (extracted.multiRepo) multiRepoResources += 1;
    if (extracted.parseError) {
      parseErrors.push({ id: resource.id, name: resource.name, reason: extracted.parseError });
      continue;
    }
    for (const target of extracted.targets) {
      targets.push({ ...target, resourceId: resource.id, resourceName: resource.name });
    }
  }
  const cappedTargets = targets.slice(0, deps.TVBOX_CHECK_MAX_TARGETS);
  const seen = new Set();
  const deduped = [];
  for (const target of cappedTargets) {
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
    truncatedTargets: Math.max(0, targets.length - cappedTargets.length),
    multiRepoResources,
    parseErrors,
  };
}

/*
 * 书源体检看板概览域（S6-1 自 src/book-source-checks.js 原样移出）。
 *
 * 只 import 下层 db/legado/settings；跨域能力（全集、DB 行映射、run 状态与限频、
 * timing 活引用等）由根门面经工厂 deps 注入，本目录不 import 根/兄弟私有目录。
 *
 * itemFromEntry 按原求值顺序分段（D3）：先判 disabled（停用分支不调用
 * analyzeBookSourceTarget），未体检分支只分析一次，已体检分支先 rowToCheck 一次；
 * 三个返回对象键序与 base 完全一致。
 */
import { db, listResourcesByKind } from '../../../db.js';
import { LEGADO_BOOK_SOURCE_KIND } from '../../../legado.js';
import { readBookSourceCheckSettings } from '../../../settings.js';

function buildDisabledItem(deps, entry) {
  return {
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    host: deps.safeHost(entry.url),
    collections: entry.collections,
    disabled: true,
    status: 'disabled',
    statusLabel: '不参与',
    reasonCode: '',
    reasonLabel: '',
    stage: '',
    probeLevel: 'site',
    httpStatusL1: 0,
    httpStatusL2: 0,
    attemptsL1: 0,
    attemptsL2: 0,
    redirects: 0,
    elapsedMs: 0,
    bodyBytes: 0,
    truncated: false,
    checkedAt: '',
    trigger: '',
    expired: false,
    probeable: false,
    singleLimited: false,
    singleCheckNextAllowedAt: '',
  };
}

function buildUncheckedItem(deps, entry, target, singleLimit) {
  return {
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    host: deps.safeHost(entry.url),
    collections: entry.collections,
    disabled: false,
    status: 'unchecked',
    statusLabel: '未体检',
    reasonCode: '',
    reasonLabel: '',
    stage: '',
    probeLevel: target.probeLevel,
    httpStatusL1: 0,
    httpStatusL2: 0,
    attemptsL1: 0,
    attemptsL2: 0,
    redirects: 0,
    elapsedMs: 0,
    bodyBytes: 0,
    truncated: false,
    checkedAt: '',
    trigger: '',
    expired: false,
    probeable: target.probeable,
    singleLimited: singleLimit.limited,
    singleCheckNextAllowedAt: singleLimit.limited ? singleLimit.nextAllowedAt : '',
  };
}

function buildCheckedItem(deps, entry, health, target, singleLimit) {
  const check = deps.rowToCheck(health.row);
  return {
    ...check,
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    host: health.row.host || deps.safeHost(entry.url),
    collections: entry.collections,
    disabled: false,
    statusLabel: deps.statusLabel(check.status),
    reasonLabel: deps.reasonLabel(check.reasonCode),
    expired: health.expired,
    probeable: target.probeable,
    singleLimited: singleLimit.limited,
    singleCheckNextAllowedAt: singleLimit.limited ? singleLimit.nextAllowedAt : '',
  };
}

function itemFromEntryWithDeps(deps, entry, health, singleLimit) {
  if (entry.disabled) return buildDisabledItem(deps, entry);
  const target = deps.analyzeBookSourceTarget(entry.item);
  if (!health) return buildUncheckedItem(deps, entry, target, singleLimit);
  return buildCheckedItem(deps, entry, health, target, singleLimit);
}

function buildScopeView(deps, { collectionId = 0, now = Date.now() } = {}) {
  const resources = listResourcesByKind(LEGADO_BOOK_SOURCE_KIND);
  const allCollections = [];
  for (const resource of resources) {
    allCollections.push({
      id: resource.id,
      name: resource.name,
      enabled: Boolean(resource.enabled),
    });
  }
  const selectedIds = collectionId ? [Number(collectionId)] : [];
  const universe = deps.buildBookSourceUniverse({
    resourceIds: selectedIds.length ? selectedIds : null,
    includeDisabledResources: selectedIds.length > 0,
  });
  const latest = deps.latestMap();
  const singles = new Map();
  for (const row of deps.latestSingleRows()) {
    singles.set(row.source_hash, deps.rowIsExpired(row) ? null : row);
  }
  const items = universe.sources.map((entry) => {
    const row = latest.get(entry.hash);
    const health = row ? { row, expired: deps.rowIsExpired(row, now) } : null;
    const single = singles.get(entry.hash);
    const singleLimit = single
      ? deps.singleLimitState(entry.hash, now)
      : { limited: false, nextAllowedAt: '' };
    return itemFromEntryWithDeps(deps, entry, health, singleLimit);
  });
  return { universe, items, allCollections };
}

function computeSummary(items, universe) {
  const activeItems = items.filter((item) => !item.disabled);
  const counts = { pass: 0, suspect: 0, unknown: 0, unchecked: 0 };
  let expired = 0;
  let lastCheckedAt = '';
  for (const item of activeItems) {
    if (item.status === 'unchecked') counts.unchecked += 1;
    else counts[item.status] = (counts[item.status] || 0) + 1;
    if (item.checkedAt) {
      if (!lastCheckedAt || Date.parse(item.checkedAt) > Date.parse(lastCheckedAt)) {
        lastCheckedAt = item.checkedAt;
      }
    }
    if (item.expired) expired += 1;
  }
  const collections = universe.collections;
  return {
    collections: collections.length,
    enabledCollections: collections.filter((collection) => collection.enabled).length,
    sourceTotal: activeItems.length,
    probeableTotal: activeItems.filter((item) => item.probeable).length,
    disabledSources: items.length - activeItems.length,
    passed: counts.pass,
    suspect: counts.suspect,
    unknown: counts.unknown,
    unchecked: counts.unchecked,
    expired,
    lastCheckedAt,
    parseErrorCount: universe.parseErrorCount,
    parseErrors: collections
      .filter((collection) => collection.parseError)
      .map((collection) => ({
        id: collection.id,
        name: collection.name,
        reason: 'resource_parse_error',
      })),
  };
}

function filterItems(items, { status = 'all', q = '' } = {}) {
  const keyword = String(q || '')
    .trim()
    .toLowerCase();
  const wanted = ['pass', 'suspect', 'unknown', 'unchecked'].includes(status) ? status : 'all';
  return items.filter((item) => {
    if (item.disabled) {
      if (wanted !== 'all') return false;
    } else if (wanted !== 'all' && item.status !== wanted) {
      return false;
    }
    if (keyword) {
      const haystack = [
        item.name,
        item.host,
        ...(item.collections || []).map((collection) => collection.name),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });
}

function sortItems(items) {
  return [...items].sort((a, b) => {
    const aAt = Date.parse(a.checkedAt || '') || 0;
    const bAt = Date.parse(b.checkedAt || '') || 0;
    if (aAt !== bAt) return aAt - bAt;
    return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
  });
}

function getBookSourceCheckOverviewWithDeps(deps, options) {
  const {
    status = 'all',
    collectionId = 0,
    q = '',
    page = 1,
    pageSize = 50,
    now = Date.now(),
  } = options;
  const view = buildScopeView(deps, { collectionId, now });
  const summary = computeSummary(view.items, view.universe);
  const filtered = sortItems(filterItems(view.items, { status, q }));
  const size = Math.min(50, Math.max(1, Number(pageSize) || 50));
  const pageCount = Math.max(1, Math.ceil(filtered.length / size));
  const current = Math.min(pageCount, Math.max(1, Number(page) || 1));
  const start = (current - 1) * size;
  const settings = readBookSourceCheckSettings();
  const active = deps.getActiveRunState();
  const lastRun = db
    .prepare('SELECT * FROM book_source_check_runs ORDER BY started_at DESC LIMIT 1')
    .get();
  const lastFinishedRun = db
    .prepare(
      'SELECT * FROM book_source_check_runs WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1',
    )
    .get();
  const timing = deps.getTiming();
  return {
    summary: {
      ...summary,
      scope: { mode: collectionId ? 'collection' : 'all', collectionId: Number(collectionId) || 0 },
      autoEnabled: settings.bookSourceCheckAutoEnabled,
      autoIntervalHours: settings.bookSourceCheckIntervalHours,
      lastRun: lastRun ? deps.publicRun(lastRun) : null,
      lastFinishedRun: lastFinishedRun ? deps.publicRun(lastFinishedRun) : null,
    },
    items: filtered.slice(start, start + size),
    page: current,
    pageSize: size,
    total: filtered.length,
    pageCount,
    collections: view.allCollections,
    activeRun: active && !active.finished ? deps.publicRun(null, active) : null,
    rateLimit: deps.runLimitState(now),
    limits: {
      maxSources: deps.BOOK_SOURCE_CHECK_MAX_SOURCES,
      maxRequests: deps.BOOK_SOURCE_CHECK_MAX_REQUESTS,
      concurrency: 4,
      hostIntervalMs: timing.hostIntervalMs,
      requestTimeoutMs: timing.requestTimeoutMs,
      sourceBudgetMs: timing.sourceBudgetMs,
      runBudgetMs: timing.runBudgetMs,
    },
  };
}

export function createBookSourceOverviewDomain(deps) {
  const getBookSourceCheckOverview = (options = {}) =>
    getBookSourceCheckOverviewWithDeps(deps, options);
  const itemFromEntry = (entry, health, singleLimit) =>
    itemFromEntryWithDeps(deps, entry, health, singleLimit);
  return { getBookSourceCheckOverview, itemFromEntry };
}

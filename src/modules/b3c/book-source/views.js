/* 书源体检只读视图（01 §5.3）：概览/详情/聚合预览。 */
import { HttpError } from '../../../infra/errors.js';
import { paginationOf, readPagination } from '../../b3b/service.js';
import { mergeBookSources } from '../../legado/core/index.js';
import { bookSourceRunView } from '../check-run-view.js';
import { readBookSourceCheckSettings } from '../settings.js';
import { safeHost } from '../../../shared/net-guard.js';
import { BOOK_SOURCE_CHECK_MAX_REQUESTS, reasonLabel, statusLabel } from './constants.js';
import { analyzeBookSourceTarget } from './challenge.js';
import { buildBookSourceUniverse } from './universe.js';
import { listResourceRowsByKind } from '../repository.js';
import { LEGADO_BOOK_SOURCE_KIND } from '../../legado/core/index.js';
import {
  latestMap,
  latestSingleRows,
  rowIsExpired,
  rowToCheck,
  singleLimitState,
  summarizeBookSourceHealthForUrls,
} from './rows.js';

function disabledItem(entry) {
  return {
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    host: safeHost(entry.url),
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

function uncheckedItem(entry, target, singleLimit) {
  return {
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    host: safeHost(entry.url),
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

function checkedItem(entry, health, target, singleLimit) {
  const check = rowToCheck(health.row);
  return {
    ...check,
    hash: entry.hash,
    name: entry.name,
    group: entry.group,
    host: health.row.host || safeHost(entry.url),
    collections: entry.collections,
    disabled: false,
    statusLabel: statusLabel(check.status),
    reasonLabel: reasonLabel(check.reasonCode),
    expired: health.expired,
    probeable: target.probeable,
    singleLimited: singleLimit.limited,
    singleCheckNextAllowedAt: singleLimit.limited ? singleLimit.nextAllowedAt : '',
  };
}

export function itemFromEntry(entry, health, singleLimit) {
  if (entry.disabled) return disabledItem(entry);
  const target = analyzeBookSourceTarget(entry.item);
  if (!health) return uncheckedItem(entry, target, singleLimit);
  return checkedItem(entry, health, target, singleLimit);
}

function summaryOf(items, universe) {
  const active = items.filter((item) => !item.disabled);
  const counts = { pass: 0, suspect: 0, unknown: 0, unchecked: 0 };
  let expired = 0;
  let lastCheckedAt = '';
  for (const item of active) {
    if (item.status === 'unchecked') counts.unchecked += 1;
    else counts[item.status] = (counts[item.status] || 0) + 1;
    if (
      item.checkedAt &&
      (!lastCheckedAt || Date.parse(item.checkedAt) > Date.parse(lastCheckedAt))
    ) {
      lastCheckedAt = item.checkedAt;
    }
    if (item.expired) expired += 1;
  }
  return {
    collections: universe.collections.length,
    enabledCollections: universe.collections.filter((collection) => collection.enabled).length,
    sourceTotal: active.length,
    probeableTotal: active.filter((item) => item.probeable).length,
    disabledSources: items.length - active.length,
    passed: counts.pass,
    suspect: counts.suspect,
    unknown: counts.unknown,
    unchecked: counts.unchecked,
    expired,
    lastCheckedAt,
    parseErrorCount: universe.parseErrorCount,
    parseErrors: universe.collections
      .filter((collection) => collection.parseError)
      .map((collection) => ({
        id: collection.id,
        name: collection.name,
        reason: 'resource_parse_error',
      })),
  };
}

function filterItems(items, query) {
  const status = ['pass', 'suspect', 'unknown', 'unchecked'].includes(query.status)
    ? query.status
    : 'all';
  const keyword = String(query.q || '')
    .trim()
    .toLowerCase()
    .slice(0, 100);
  return items.filter((item) => {
    if (item.disabled) {
      if (status !== 'all') return false;
    } else if (status !== 'all' && item.status !== status) return false;
    if (!keyword) return true;
    return [item.name, item.host, ...(item.collections || []).map((collection) => collection.name)]
      .join(' ')
      .toLowerCase()
      .includes(keyword);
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

function viewItems(db, universe, now, timing) {
  const latest = latestMap(db);
  const singles = new Map();
  for (const row of latestSingleRows(db)) {
    singles.set(row.source_hash, rowIsExpired(row, now) ? null : row);
  }
  return universe.sources.map((entry) => {
    const row = latest.get(entry.hash);
    const health = row ? { row, expired: rowIsExpired(row, now) } : null;
    const single = singles.get(entry.hash);
    const singleLimit = single
      ? singleLimitState(db, timing, entry.hash, now)
      : { limited: false, nextAllowedAt: '' };
    return itemFromEntry(entry, health, singleLimit);
  });
}

function allCollections(db) {
  return listResourceRowsByKind(db, LEGADO_BOOK_SOURCE_KIND).map((row) => ({
    id: Number(row.id),
    name: row.name,
    enabled: Boolean(row.enabled),
  }));
}

function runViewFromRow(runs, row) {
  if (!row) return null;
  return bookSourceRunView(row, runs.activeRuns.get(row.run_id) || null);
}

function lastRunRow(db, finishedOnly = false) {
  const sql = finishedOnly
    ? `SELECT * FROM book_source_check_runs WHERE finished_at IS NOT NULL
       ORDER BY started_at DESC LIMIT 1`
    : 'SELECT * FROM book_source_check_runs ORDER BY started_at DESC LIMIT 1';
  return db.prepare(sql).get() || null;
}

function overviewFor(deps, query = {}) {
  const now = deps.clock();
  const collectionId = Number(query.collectionId) || 0;
  const universe = buildBookSourceUniverse(deps.db, {
    resourceIds: collectionId ? [collectionId] : null,
    includeDisabledResources: collectionId > 0,
  });
  const items = viewItems(deps.db, universe, now, deps.timing);
  const summary = summaryOf(items, universe);
  const filtered = sortItems(filterItems(items, query));
  const { page, pageSize, offset } = readPagination(query);
  const size = Math.min(200, pageSize);
  const settings = readBookSourceCheckSettings(deps.db);
  const active = deps.runs.active();
  return {
    data: filtered.slice(offset, offset + size),
    pagination: paginationOf({ page, pageSize: size, total: filtered.length }),
    meta: {
      summary: {
        ...summary,
        scope: { mode: collectionId ? 'collection' : 'all', collectionId },
        autoEnabled: settings.bookSourceCheckAutoEnabled,
        autoIntervalHours: settings.bookSourceCheckIntervalHours,
        lastRun: runViewFromRow(deps.runs, lastRunRow(deps.db)),
        lastFinishedRun: runViewFromRow(deps.runs, lastRunRow(deps.db, true)),
      },
      collections: allCollections(deps.db),
      activeRun: active ? bookSourceRunView(null, active) : null,
      rateLimit: deps.runs.estimate({ mode: 'all' }).rateLimit,
      limits: {
        maxSources: deps.maxSources,
        maxRequests: BOOK_SOURCE_CHECK_MAX_REQUESTS,
        concurrency: 4,
        hostIntervalMs: deps.timing.hostIntervalMs,
        requestTimeoutMs: deps.timing.requestTimeoutMs,
        sourceBudgetMs: deps.timing.sourceBudgetMs,
        runBudgetMs: deps.timing.runBudgetMs,
      },
    },
  };
}

function detailRows(db, hash) {
  return db
    .prepare('SELECT * FROM book_source_checks WHERE source_hash = ? ORDER BY id DESC LIMIT 10')
    .all(String(hash));
}

function historyOf(rows) {
  return rows.map((row) => {
    const check = rowToCheck(row);
    return {
      id: check.id,
      status: check.status,
      statusLabel: statusLabel(check.status),
      reasonCode: check.reasonCode,
      reasonLabel: reasonLabel(check.reasonCode),
      probeLevel: check.probeLevel,
      elapsedMs: check.elapsedMs,
      checkedAt: check.checkedAt,
      trigger: check.trigger,
      httpStatusL1: check.httpStatusL1,
      httpStatusL2: check.httpStatusL2,
    };
  });
}

function detailFor(deps, hash, now = deps.clock()) {
  if (!/^[a-f0-9]{40}$/.test(String(hash))) {
    throw new HttpError(404, '书源不存在', { code: 'not_found' });
  }
  const universe = buildBookSourceUniverse(deps.db, {
    resourceIds: null,
    includeDisabledResources: true,
  });
  const entry = universe.sources.find((candidate) => candidate.hash === String(hash));
  if (!entry) throw new HttpError(404, '书源不存在', { code: 'not_found' });
  const rows = detailRows(deps.db, hash);
  const single = rows.find((row) => row.trigger === 'single') || null;
  const singleLimit = single
    ? singleLimitState(deps.db, deps.timing, entry.hash, now)
    : { limited: false, retryAfterSeconds: 0, nextAllowedAt: '' };
  const latest = rows[0] || null;
  const item = itemFromEntry(
    entry,
    latest ? { row: latest, expired: rowIsExpired(latest, now) } : null,
    singleLimit,
  );
  return { item, history: historyOf(rows), singleRateLimit: singleLimit };
}

function mergedItems(db, mode, resourceIds) {
  let resources;
  if (mode === 'selected') {
    resources = [];
    const seen = new Set();
    for (const raw of Array.isArray(resourceIds) ? resourceIds : []) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      const row = db.prepare('SELECT * FROM resources WHERE id = ?').get(id);
      if (row && row.kind === 'legado_book_source') resources.push(row);
    }
  } else {
    resources = db
      .prepare("SELECT * FROM resources WHERE kind = 'legado_book_source' AND merged_into IS NULL")
      .all();
  }
  try {
    return JSON.parse(mergeBookSources(resources, { label: '书源订阅' }).content);
  } catch {
    return [];
  }
}

function emptyPreview(filter, warnings = []) {
  return {
    healthFilter: filter,
    stats: {
      merged: 0,
      excluded: 0,
      retained: 0,
      unknown: 0,
      unchecked: 0,
      expired: 0,
      resources: 0,
    },
    warnings,
  };
}

function aggregatePreviewFor(deps, { mode = 'all', resourceIds = [], healthFilter = 'all' } = {}) {
  const filter = healthFilter === 'reachable' ? 'reachable' : 'all';
  try {
    if (mode === 'selected' && !resourceIds.length) {
      return emptyPreview(filter, ['所选合集没有可体检的书源。']);
    }
    const universe = buildBookSourceUniverse(deps.db, {
      resourceIds: mode === 'selected' ? resourceIds : null,
      includeDisabledResources: false,
    });
    const items = mergedItems(deps.db, mode, resourceIds);
    const result = summarizeBookSourceHealthForUrls(deps.db, items);
    const warnings = [];
    if (items.length - result.unchecked === 0) {
      warnings.push('尚无体检结果，链接会包含全部书源；建议先体检。');
    }
    if (filter === 'reachable' && result.retained === 0 && items.length > 0) {
      warnings.push('过滤后 0 条；保存后公开链接返回 502（不会返回空数组）。');
    }
    if (universe.parseErrorCount) {
      warnings.push(`${universe.parseErrorCount} 个合集内容无法解析，已跳过。`);
    }
    return {
      healthFilter: filter,
      stats: { ...result, resources: universe.collections.length },
      warnings,
    };
  } catch {
    return emptyPreview(filter, ['无法预估聚合内容，仍可保存。']);
  }
}

export function createBookSourceViews(deps) {
  return {
    overview: (query) => overviewFor(deps, query),
    detail: (hash) => detailFor(deps, hash),
    aggregatePreview: (input) => aggregatePreviewFor(deps, input),
  };
}

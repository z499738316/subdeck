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
  runLimitState,
  singleLimitStateOfRow,
  summarizeBookSourceHealthForUrls,
} from './rows.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { BookSourceTiming } from './constants.js';
import type { BookSourceTarget } from './challenge.js';
import type { BookSourceCheckRow, BookSourceCheckRunRow } from './rows.js';
import type { BookSourceCollection, BookSourceEntry, BookSourceUniverse } from './universe.js';
import type { BookSourceRunState } from './run.js';

export interface BookSourceOverviewQuery {
  status?: string;
  q?: unknown;
  collectionId?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

export interface BookSourceAggregatePreviewInput {
  mode?: string;
  resourceIds?: number[];
  healthFilter?: string;
}

export interface BookSourceViewItem {
  hash: string;
  name: string;
  group: string;
  host: string;
  collections: BookSourceCollection[];
  disabled: boolean;
  status: string;
  statusLabel: string;
  reasonCode: string;
  reasonLabel: string;
  stage: string;
  probeLevel: string;
  httpStatusL1: number;
  httpStatusL2: number;
  attemptsL1: number;
  attemptsL2: number;
  redirects: number;
  elapsedMs: number;
  bodyBytes: number;
  truncated: boolean;
  checkedAt: string;
  trigger: string;
  expired: boolean;
  probeable: boolean;
  singleLimited: boolean;
  singleCheckNextAllowedAt: string;
  id?: number;
  runId?: string;
  l2Host?: string;
}

export interface BookSourceViews {
  overview(query?: BookSourceOverviewQuery): unknown;
  detail(hash: unknown): unknown;
  aggregatePreview(input?: BookSourceAggregatePreviewInput): unknown;
}

interface BookSourceViewsDeps {
  db: PlatformDatabase;
  runs: {
    active(): BookSourceRunState | null;
    activeRuns: Map<string, BookSourceRunState>;
  };
  clock(): number;
  timing: BookSourceTiming;
  maxSources: number;
}

interface SingleLimitState {
  limited: boolean;
  retryAfterSeconds: number;
  nextAllowedAt: string;
}

function disabledItem(entry: BookSourceEntry): BookSourceViewItem {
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

function uncheckedItem(
  entry: BookSourceEntry,
  target: BookSourceTarget,
  singleLimit: SingleLimitState,
): BookSourceViewItem {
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

function checkedItem(
  entry: BookSourceEntry,
  health: { row: BookSourceCheckRow; expired: boolean },
  target: BookSourceTarget,
  singleLimit: SingleLimitState,
): BookSourceViewItem {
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

export function itemFromEntry(
  entry: BookSourceEntry,
  health: { row: BookSourceCheckRow; expired: boolean } | null,
  singleLimit: SingleLimitState,
): BookSourceViewItem {
  if (entry.disabled) return disabledItem(entry);
  const target = analyzeBookSourceTarget(entry.item);
  if (!health) return uncheckedItem(entry, target, singleLimit);
  return checkedItem(entry, health, target, singleLimit);
}

function summaryOf(
  items: BookSourceViewItem[],
  universe: BookSourceUniverse,
): { [key: string]: unknown } {
  const active = items.filter((item) => !item.disabled);
  const counts: Record<string, number> = { pass: 0, suspect: 0, unknown: 0, unchecked: 0 };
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

function filterItems(
  items: BookSourceViewItem[],
  query: { status?: string; q?: unknown },
): BookSourceViewItem[] {
  const status =
    typeof query.status === 'string' &&
    ['pass', 'suspect', 'unknown', 'unchecked'].includes(query.status)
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

function sortItems(items: BookSourceViewItem[]): BookSourceViewItem[] {
  return [...items].sort((a, b) => {
    const aAt = Date.parse(a.checkedAt || '') || 0;
    const bAt = Date.parse(b.checkedAt || '') || 0;
    if (aAt !== bAt) return aAt - bAt;
    return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN');
  });
}

function viewItems(
  db: PlatformDatabase,
  universe: BookSourceUniverse,
  now: number,
  timing: BookSourceTiming,
): BookSourceViewItem[] {
  const latest = latestMap(db);
  const singles = new Map();
  for (const row of latestSingleRows(db)) singles.set(row.source_hash, row);
  return universe.sources.map((entry) => {
    const row = latest.get(entry.hash);
    const health = row ? { row, expired: rowIsExpired(row, now) } : null;
    const singleLimit = singleLimitStateOfRow(singles.get(entry.hash), timing, now);
    return itemFromEntry(entry, health, singleLimit);
  });
}

function allCollections(
  db: PlatformDatabase,
): Array<{ id: number; name: string; enabled: boolean }> {
  return listResourceRowsByKind(db, LEGADO_BOOK_SOURCE_KIND).map(
    (row: { id?: unknown; name: string; enabled?: unknown }) => ({
      id: Number(row.id),
      name: row.name,
      enabled: Boolean(row.enabled),
    }),
  );
}

function runViewFromRow(
  runs: BookSourceViewsDeps['runs'],
  row: BookSourceCheckRunRow | null,
): unknown {
  if (!row) return null;
  return bookSourceRunView(row, runs.activeRuns.get(row.run_id) || null);
}

function lastRunRow(db: PlatformDatabase, finishedOnly = false): BookSourceCheckRunRow | null {
  const sql = finishedOnly
    ? `SELECT * FROM book_source_check_runs WHERE finished_at IS NOT NULL
       ORDER BY started_at DESC LIMIT 1`
    : 'SELECT * FROM book_source_check_runs ORDER BY started_at DESC LIMIT 1';
  return (db.prepare(sql).get() || null) as BookSourceCheckRunRow | null;
}

function overviewFor(deps: BookSourceViewsDeps, query: BookSourceOverviewQuery = {}): unknown {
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
      rateLimit: runLimitState(deps.db, deps.timing, deps.clock()),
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

function detailRows(db: PlatformDatabase, hash: unknown): BookSourceCheckRow[] {
  return db
    .prepare('SELECT * FROM book_source_checks WHERE source_hash = ? ORDER BY id DESC LIMIT 10')
    .all(String(hash)) as BookSourceCheckRow[];
}

function historyOf(rows: BookSourceCheckRow[]): unknown[] {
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

function detailFor(deps: BookSourceViewsDeps, hash: unknown, now = deps.clock()): unknown {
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
  const singleLimit = singleLimitStateOfRow(single, deps.timing, now);
  const latest = rows[0] || null;
  const item = itemFromEntry(
    entry,
    latest ? { row: latest, expired: rowIsExpired(latest, now) } : null,
    singleLimit,
  );
  return { item, history: historyOf(rows), singleRateLimit: singleLimit };
}

function mergedItems(db: PlatformDatabase, mode: string, resourceIds: unknown): unknown[] {
  let resources: unknown[];
  if (mode === 'selected') {
    resources = [];
    const seen = new Set();
    for (const raw of Array.isArray(resourceIds) ? resourceIds : []) {
      const id = Number(raw);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      const row = db.prepare('SELECT * FROM resources WHERE id = ?').get(id) as
        { kind?: string } | undefined;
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

function emptyPreview(filter: string, warnings: string[] = []): unknown {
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

function aggregatePreviewFor(
  deps: BookSourceViewsDeps,
  { mode = 'all', resourceIds = [], healthFilter = 'all' }: BookSourceAggregatePreviewInput = {},
): unknown {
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
    // 预览与公开输出共用同一健康过滤纯函数（P0-4），并复用注入时钟保证过期口径一致。
    const result = summarizeBookSourceHealthForUrls(deps.db, items, deps.clock());
    const warnings: string[] = [];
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

export function createBookSourceViews(deps: BookSourceViewsDeps): BookSourceViews {
  return {
    overview: (query) => overviewFor(deps, query),
    detail: (hash) => detailFor(deps, hash),
    aggregatePreview: (input) => aggregatePreviewFor(deps, input),
  };
}

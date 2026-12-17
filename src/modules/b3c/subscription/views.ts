/* 订阅体检只读视图（01 §5.2）：概览/详情，引擎不可用按历史回退。 */
import { HttpError } from '../../../infra/errors.js';
import {
  paginationOf,
  readPagination,
  resolveSubscriptionName,
  subscriptionIdForName,
} from '../../b3b/service.js';
import { getSetting } from '../repository.js';
import { pendingCleanupNames } from '../../b3b/subscriptions/repository.js';
import { SUBSCRIPTION_ID_PATTERN } from '../../b3b/service.js';
import { subscriptionRunView } from '../check-run-view.js';
import { buildSubscriptionItem } from './item.js';
import {
  latestAnyCheckAt,
  latestOkRowsByName,
  latestRow,
  latestRowsByName,
  latestOkRow,
  recentCheckRows,
} from './rows.js';
import { ERROR_KIND_LABELS, STATUS_LABELS, signatureOf } from './helpers.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { SubscriptionLike } from './directory.js';
import type { SubscriptionCheckRow, SubscriptionCheckView } from './rows.js';
import type { SubscriptionRunState } from './run.js';
import type { SubscriptionSettings } from './item.js';

const HINT = '正常只代表可拉取，不代表节点可用。';
const AUTO_LAST_KEY = 'subscription_check_auto_last_at';

export interface SubscriptionOverviewQuery {
  status?: string;
  q?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

export interface SubscriptionViewSettings extends SubscriptionSettings {
  autoEnabled: boolean;
  intervalHours: number;
}

export interface SubscriptionViews {
  overview(query?: SubscriptionOverviewQuery): unknown;
  detail(id: unknown): unknown;
}

interface SubscriptionRowDeps {
  rowToCheck(row: SubscriptionCheckRow | null): SubscriptionCheckView | null;
  recentOkRows(name: string, limit?: number): Array<{ ttfb_ms?: unknown }>;
}

interface SubscriptionViewsDeps {
  db: PlatformDatabase;
  directory: { list(): Promise<SubscriptionLike[]> };
  runs: { active(): SubscriptionRunState | null };
  readSettings(): SubscriptionViewSettings;
  rowDeps: SubscriptionRowDeps;
  clock(): number;
}

type SubscriptionItem = ReturnType<typeof buildSubscriptionItem>;

interface ViewContextBase {
  settings: SubscriptionViewSettings;
  now: number;
  okMap: Map<string, SubscriptionCheckRow>;
  lastSuccessMap: Map<string, string>;
  rowToCheck: SubscriptionRowDeps['rowToCheck'];
  recentOkRows: SubscriptionRowDeps['recentOkRows'];
  latestMap: Map<string, SubscriptionCheckRow>;
}

interface ViewBuildContext extends ViewContextBase {
  runningNames: Set<string>;
}

function buildFromRows(
  db: PlatformDatabase,
  now: number,
  deps: ViewBuildContext,
): SubscriptionItem[] {
  const pending = pendingCleanupNames(db);
  return latestRowsByName(db)
    .filter((latest) => !pending.has(latest.subscription_name))
    .map((latest) =>
      buildSubscriptionItem({
        subscription: {
          name: latest.subscription_name,
          displayName: latest.display_name,
          source: 'remote',
          url: '',
          ua: '',
          noFlow: Boolean(latest.no_flow),
          enabled: true,
        },
        latest,
        lastOk: deps.okMap.get(latest.subscription_name) || null,
        settings: deps.settings,
        engineReady: false,
        now,
        running: deps.runningNames.has(latest.subscription_name),
        lastSuccessAt: deps.lastSuccessMap.get(latest.subscription_name) || '',
        subscriptionId: subscriptionIdForName(latest.subscription_name),
        rowToCheck: deps.rowToCheck,
        recentOkRows: deps.recentOkRows,
      }),
    );
}

function buildFromEngine(
  db: PlatformDatabase,
  subscriptions: SubscriptionLike[],
  now: number,
  deps: ViewBuildContext,
): SubscriptionItem[] {
  return subscriptions.map((subscription) => {
    const latest = deps.latestMap.get(subscription.name) || null;
    const lastOk = deps.okMap.get(subscription.name) || null;
    return buildSubscriptionItem({
      subscription,
      latest,
      lastOk,
      settings: deps.settings,
      engineReady: true,
      now,
      running: deps.runningNames.has(subscription.name),
      lastSuccessAt: deps.lastSuccessMap.get(subscription.name) || '',
      subscriptionId: subscriptionIdForName(subscription.name),
      rowToCheck: deps.rowToCheck,
      recentOkRows: deps.recentOkRows,
    });
  });
}

function overviewSummary(items: SubscriptionItem[]): {
  total: number;
  enabled: number;
  ok: number;
  failed: number;
  unknown: number;
  local: number;
  attention: number;
  flowWarn: number;
  expireWarn: number;
  never: number;
  configChanged: number;
  running: number;
} {
  const summary = {
    total: items.length,
    enabled: 0,
    ok: 0,
    failed: 0,
    unknown: 0,
    local: 0,
    attention: 0,
    flowWarn: 0,
    expireWarn: 0,
    never: 0,
    configChanged: 0,
    running: 0,
  };
  for (const item of items) {
    if (item.enabled) summary.enabled += 1;
    if (item.status === 'local') summary.local += 1;
    else if (item.status === 'ok') summary.ok += 1;
    else if (item.status === 'failed') summary.failed += 1;
    else summary.unknown += 1;
    if (item.attention.any) summary.attention += 1;
    if (item.attention.flowHit) summary.flowWarn += 1;
    if (item.attention.expireHit) summary.expireWarn += 1;
    if (item.checkState === 'never') summary.never += 1;
    if (item.checkState === 'config_changed') summary.configChanged += 1;
    if (item.running) summary.running += 1;
  }
  return summary;
}

function autoState(
  db: PlatformDatabase,
  settings: SubscriptionViewSettings,
  now: number,
): {
  enabled: boolean;
  intervalHours: number;
  lastRunAt: string;
  nextRunAt: string;
  dueInSeconds: number | null;
} {
  const stored = String(getSetting(db, AUTO_LAST_KEY, '') || '');
  const row = db
    .prepare(
      `SELECT checked_at FROM subscription_checks
        WHERE trigger = 'auto' ORDER BY id DESC LIMIT 1`,
    )
    .get() as { checked_at: string } | undefined;
  const last = Math.max(Date.parse(stored) || 0, Date.parse(row?.checked_at || '') || 0);
  const intervalMs = settings.intervalHours * 3600_000;
  return {
    enabled: settings.autoEnabled,
    intervalHours: settings.intervalHours,
    lastRunAt: last ? new Date(last).toISOString() : '',
    nextRunAt: settings.autoEnabled && last ? new Date(last + intervalMs).toISOString() : '',
    dueInSeconds: settings.autoEnabled
      ? last
        ? Math.max(0, Math.ceil((last + intervalMs - now) / 1000))
        : 60
      : null,
  };
}

function filterAndPage(
  items: SubscriptionItem[],
  query: SubscriptionOverviewQuery,
): { items: SubscriptionItem[]; pagination: unknown } {
  const status =
    typeof query.status === 'string' &&
    ['all', 'ok', 'failed', 'unknown', 'local'].includes(query.status)
      ? query.status
      : 'all';
  const keyword = String(query.q || '')
    .trim()
    .toLowerCase()
    .slice(0, 100);
  const filtered = items.filter((item) => {
    if (status !== 'all' && item.status !== status) return false;
    if (!keyword) return true;
    return [item.name, item.displayName, item.remark, item.host]
      .join(' ')
      .toLowerCase()
      .includes(keyword);
  });
  const sorted = [...filtered].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  const { page, pageSize, offset } = readPagination(query);
  return {
    items: sorted.slice(offset, offset + pageSize),
    pagination: paginationOf({ page, pageSize, total: sorted.length }),
  };
}

function baseDeps(
  db: PlatformDatabase,
  rowDeps: SubscriptionRowDeps,
  settings: SubscriptionViewSettings,
  now: number,
): ViewContextBase {
  const okMap = latestOkRowsByName(db);
  return {
    settings,
    latestMap: new Map(latestRowsByName(db).map((row) => [row.subscription_name, row])),
    okMap,
    lastSuccessMap: new Map([...okMap].map(([name, row]) => [name, row.checked_at])),
    now,
    rowToCheck: rowDeps.rowToCheck,
    recentOkRows: rowDeps.recentOkRows,
  };
}

function runningNamesOf(active: SubscriptionRunState | null): Set<string> {
  return new Set(
    (active?.summary?.items || [])
      .filter((item) => item.status === 'running')
      .map((item) => item.name),
  );
}

async function overviewFor(
  deps: SubscriptionViewsDeps,
  query: SubscriptionOverviewQuery = {},
): Promise<unknown> {
  const now = deps.clock();
  const settings = deps.readSettings();
  let subscriptions: SubscriptionLike[] = [];
  let engineReady = true;
  try {
    subscriptions = await deps.directory.list();
  } catch {
    engineReady = false;
  }
  const active = deps.runs.active();
  const base = baseDeps(deps.db, deps.rowDeps, settings, now);
  const context = { ...base, runningNames: runningNamesOf(active) };
  const items = engineReady
    ? buildFromEngine(deps.db, subscriptions, now, context)
    : buildFromRows(deps.db, now, context);
  const { items: pageItems, pagination } = filterAndPage(items, query);
  return {
    data: pageItems,
    pagination,
    meta: {
      engineReady,
      summary: overviewSummary(items),
      lastCheckedAt: latestAnyCheckAt(deps.db),
      settings: {
        autoEnabled: settings.autoEnabled,
        intervalHours: settings.intervalHours,
        flowThreshold: settings.flowThreshold,
        expireDays: settings.expireDays,
      },
      auto: autoState(deps.db, settings, now),
      activeRun: active ? subscriptionRunView(active) : null,
      generatedAt: new Date(now).toISOString(),
    },
  };
}

function resolveEngineTarget(
  deps: SubscriptionViewsDeps,
  id: string,
  subscriptions: SubscriptionLike[],
): { name: string | null; subscription: SubscriptionLike | null } {
  const name = resolveSubscriptionName(
    id,
    subscriptions.map((item) => item.name),
  );
  return { name, subscription: subscriptions.find((item) => item.name === name) || null };
}

function resolveFallbackTarget(
  deps: SubscriptionViewsDeps,
  id: string,
): { name: string | null; subscription: SubscriptionLike | null } {
  const pending = pendingCleanupNames(deps.db);
  const names = latestRowsByName(deps.db)
    .map((row) => row.subscription_name)
    .filter((item) => !pending.has(item));
  const name = resolveSubscriptionName(id, names);
  if (!name) return { name: null, subscription: null };
  return {
    name,
    subscription: {
      name,
      displayName: '',
      source: 'remote',
      url: '',
      ua: '',
      noFlow: false,
      enabled: true,
    },
  };
}

async function resolveDetailTarget(
  deps: SubscriptionViewsDeps,
  rawId: unknown,
): Promise<{
  name: string | null;
  subscription: SubscriptionLike | null;
  engineReady: boolean;
  now: number;
  settings: SubscriptionViewSettings;
}> {
  const id = String(rawId ?? '');
  if (!SUBSCRIPTION_ID_PATTERN.test(id)) {
    throw new HttpError(404, '订阅不存在', { code: 'not_found' });
  }
  let engineReady = true;
  let subscriptions: SubscriptionLike[] = [];
  try {
    subscriptions = await deps.directory.list();
  } catch {
    engineReady = false;
  }
  const target = engineReady
    ? resolveEngineTarget(deps, id, subscriptions)
    : resolveFallbackTarget(deps, id);
  return { ...target, engineReady, now: deps.clock(), settings: deps.readSettings() };
}

function detailItem(
  deps: SubscriptionViewsDeps,
  target: {
    name: string | null;
    subscription: SubscriptionLike | null;
    engineReady: boolean;
    now: number;
    settings: SubscriptionViewSettings;
  },
): {
  item: SubscriptionItem;
  latest: SubscriptionCheckRow | null;
  lastOk: SubscriptionCheckRow | null;
} {
  const latest = latestRow(deps.db, target.name);
  if (!target.subscription && !latest) {
    throw new HttpError(404, '订阅不存在', { code: 'not_found' });
  }
  if (!target.name) throw new HttpError(404, '订阅不存在', { code: 'not_found' });
  const lastOk = latestOkRow(deps.db, target.name);
  const active = deps.runs.active();
  const running = Boolean(
    active?.summary.items.some(
      (candidate) => candidate.name === target.name && candidate.status === 'running',
    ),
  );
  const item = buildSubscriptionItem({
    subscription: target.subscription || {
      name: target.name,
      displayName: latest?.display_name || target.name,
      source: 'remote',
      url: '',
      ua: '',
      noFlow: Boolean(latest?.no_flow),
      enabled: true,
    },
    latest,
    lastOk,
    settings: target.settings,
    engineReady: target.engineReady,
    now: target.now,
    running,
    lastSuccessAt: lastOk?.checked_at || '',
    subscriptionId: subscriptionIdForName(target.name),
    rowToCheck: deps.rowDeps.rowToCheck,
    recentOkRows: deps.rowDeps.recentOkRows,
  });
  return { item, latest, lastOk };
}

function detailHistory(
  deps: SubscriptionViewsDeps,
  target: {
    name: string | null;
    subscription: SubscriptionLike | null;
    engineReady: boolean;
  },
): unknown[] {
  const currentSignature = target.subscription?.url ? signatureOf(target.subscription) : '';
  return recentCheckRows(deps.db, target.name).map((row) => ({
    ...deps.rowDeps.rowToCheck(row),
    configChanged: Boolean(
      target.engineReady && currentSignature && row.config_signature !== currentSignature,
    ),
  }));
}

async function detailFor(deps: SubscriptionViewsDeps, rawId: unknown): Promise<unknown> {
  const target = await resolveDetailTarget(deps, rawId);
  const { item } = detailItem(deps, target);
  return {
    engineReady: target.engineReady,
    item,
    history: detailHistory(deps, target),
    settings: {
      flowThreshold: target.settings.flowThreshold,
      expireDays: target.settings.expireDays,
      autoEnabled: target.settings.autoEnabled,
      intervalHours: target.settings.intervalHours,
    },
    hint: HINT,
  };
}

export function createSubscriptionViews(deps: SubscriptionViewsDeps): SubscriptionViews {
  return {
    overview: (query) => overviewFor(deps, query),
    detail: (id) => detailFor(deps, id),
  };
}

export { STATUS_LABELS, ERROR_KIND_LABELS };

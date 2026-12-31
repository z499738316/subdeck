/*
 * 订阅快照回退混沌沙箱（Phase 4 批 3，01 §4.2 R-2 / §4.9-d / Q3）：
 * - 进程内 `:memory:` SQLite（仅建快照表，关闭外键约束）自建并在 finally 关闭；
 *   不注入外部 db、不指向文件路径、不碰生产连接；
 * - 聚合 / 成员 / 快照内容 / 集合名全部为服务端合成常量；真实目标只贡献计数与布尔；
 * - 驱动真实 `createPublicContent(...).buildSub` 与 `b6a/public/cache.ts`（签名由真实
 *   `inspectAggregateContentCache` 推导，不复制算法）；引擎以按调用序号脚本化的桩替代；
 * - 可选日志端口传 no-op，演练不产生应用日志 warn / error。
 */
import { Database } from 'node:sqlite';
import { HttpError } from '../../../infra/errors.js';
import { createPublicContent } from '../../b6a/public/content.js';
import {
  inspectAggregateContentCache,
  saveAggregateContentCache,
  type CacheDb,
  type FormatLike,
} from '../../b6a/public/cache.js';
import type { PublicAggregate, PublicAggregates } from '../../b6a/public/access.js';
import { CHAOS_MAX_ENGINE_CALLS, ChaosGuardError, errorNameOf } from './chaos-common.js';
import type {
  ChaosSubBuildOutcome,
  ChaosSubEngineOutcome,
  ChaosSubRow,
  ChaosSubscriptionInstance,
  ChaosSubscriptionScript,
  ChaosSubscriptionSandboxInput,
} from './chaos-types.js';

export const CHAOS_SUB_AGGREGATE_ID = -9101;
export const CHAOS_SUB_MEMBER_NAMES: readonly string[] = Object.freeze([
  'chaos-drill-member-a',
  'chaos-drill-member-b',
]);
export const CHAOS_SUB_COLLECTION_NAME = 'chaos-drill-collection';
export const CHAOS_SUB_SNAPSHOT_CONTENT = 'proxies:\n  - name: chaos-drill-old\n';
export const CHAOS_SUB_REFRESHED_CONTENT = 'proxies:\n  - name: chaos-drill-new\n';
const FORMAT_ID = 'yaml';
const FORMAT: FormatLike = {
  id: FORMAT_ID,
  label: 'Chaos Drill',
  contentType: 'text/yaml; charset=utf-8',
};
const OPTIONS = Object.freeze({});
const SNAPSHOT_AGE_MS = 60_000;
const RAW_TABLE_SQL = `CREATE TABLE subscription_content_cache (
  aggregate_id   INTEGER NOT NULL,
  format_id      TEXT NOT NULL,
  signature      TEXT NOT NULL,
  content        TEXT NOT NULL,
  cached_at      TEXT NOT NULL,
  last_error     TEXT,
  last_failed_at TEXT,
  PRIMARY KEY (aggregate_id, format_id)
)`;
const DEFAULT_SCRIPT: ChaosSubscriptionScript = Object.freeze({
  shared: Object.freeze(['timeout504', 'refreshed', 'error502'] as const),
  noSnapshot: Object.freeze(['error502', 'error502'] as const),
  allDisabled: Object.freeze([] as const),
});

function syntheticAggregate(): PublicAggregate {
  return {
    id: CHAOS_SUB_AGGREGATE_ID,
    name: 'chaos-drill-aggregate',
    kind: 'substore',
    enabled: true,
    revision: 1,
    collection: CHAOS_SUB_COLLECTION_NAME,
    config: { subscriptions: [...CHAOS_SUB_MEMBER_NAMES] },
    updatedAt: '1970-01-01T00:00:00.000Z',
  };
}

function errorCodeOf(err: unknown): string {
  const extra = (err as { extra?: { code?: unknown } } | null | undefined)?.extra;
  return typeof extra?.code === 'string' ? extra.code : '';
}

interface RowRaw {
  signature: string;
  content: string;
  cached_at: string;
  last_failed_at: string | null;
  last_error: string | null;
}

function mapRow(row: RowRaw | undefined): ChaosSubRow | null {
  if (!row) return null;
  return {
    signature: String(row.signature ?? ''),
    content: String(row.content ?? ''),
    cachedAt: String(row.cached_at ?? ''),
    lastFailedAt: row.last_failed_at == null ? null : String(row.last_failed_at),
    lastError: row.last_error == null ? null : String(row.last_error),
  };
}

interface DbHandle {
  connection: Database;
  readRow(): ChaosSubRow | null;
  close(): void;
}

function openMemoryDb(): DbHandle | null {
  let connection: Database | null = null;
  try {
    connection = new Database(':memory:', { enableForeignKeyConstraints: false });
    connection.exec(RAW_TABLE_SQL);
  } catch {
    try {
      connection?.close();
    } catch {
      /* 关闭失败不覆盖原始原因 */
    }
    return null;
  }
  const handle: DbHandle = {
    connection,
    readRow: () => {
      const open = handle.connection as Database | null;
      if (!open) return null;
      const row = open
        .prepare(
          'SELECT signature, content, cached_at, last_failed_at, last_error FROM subscription_content_cache WHERE aggregate_id = ? AND format_id = ?',
        )
        .get(CHAOS_SUB_AGGREGATE_ID, FORMAT_ID) as RowRaw | undefined;
      return mapRow(row);
    },
    close: () => {
      const open = handle.connection as Database | null;
      handle.connection = null as unknown as Database;
      try {
        open?.close();
      } catch {
        /* 关闭失败不冒泡 */
      }
    },
  };
  return handle;
}

interface EngineStub {
  request: (pathname: string) => Promise<unknown>;
  calls: () => number;
  queries: () => readonly { ignoreFailedRemoteSub: boolean }[];
}

function createEngineStub(scriptList: readonly ChaosSubEngineOutcome[]): EngineStub {
  let calls = 0;
  const queries: Array<{ ignoreFailedRemoteSub: boolean }> = [];
  const request = async (pathname: string): Promise<unknown> => {
    calls += 1;
    if (calls > CHAOS_MAX_ENGINE_CALLS) throw new ChaosGuardError();
    queries.push({ ignoreFailedRemoteSub: pathname.includes('ignoreFailedRemoteSub=true') });
    const outcome = scriptList[calls - 1] ?? 'refreshed';
    if (outcome === 'hang') return await new Promise<never>(() => undefined);
    if (outcome === 'throw') throw new Error('chaos-drill engine stub failure');
    if (outcome === 'timeout504') {
      throw new HttpError(504, '订阅引擎请求超时', { code: 'upstream_error' });
    }
    if (outcome === 'error502') {
      throw new HttpError(502, '订阅引擎返回异常', { code: 'upstream_error' });
    }
    return CHAOS_SUB_REFRESHED_CONTENT;
  };
  return { request, calls: () => calls, queries: () => queries };
}

function buildAggregates(aggregate: PublicAggregate, allDisabled: boolean): PublicAggregates {
  const enabledMembers = new Set(allDisabled ? [] : CHAOS_SUB_MEMBER_NAMES);
  return {
    findInternalBySlug: () => null,
    findInternalById: (id: unknown) => (Number(id) === CHAOS_SUB_AGGREGATE_ID ? aggregate : null),
    findPublicResource: () => null,
    listPublicResourcesByKind: () => [],
    preparePublicProfileLinks: () => null,
    buildPublicProfileContent: () => ({ content: '' }),
    isSubscriptionEnabled: (name: unknown) => enabledMembers.has(String(name)),
    publicGateway: {
      ensureAggregateCollection: async () => true,
      aggregateCollectionName: () => CHAOS_SUB_COLLECTION_NAME,
    },
    accessKeys: { recordUsage: () => undefined },
  };
}

function preloadSnapshot(
  handle: DbHandle,
  aggregate: PublicAggregate,
  aggregates: PublicAggregates,
  baseNowMs: number,
): ChaosSubRow | null {
  const inspected = inspectAggregateContentCache(
    handle.connection as unknown as CacheDb,
    aggregate,
    FORMAT,
    OPTIONS,
    aggregates.isSubscriptionEnabled,
    baseNowMs,
  );
  saveAggregateContentCache(handle.connection as unknown as CacheDb, {
    aggregateId: CHAOS_SUB_AGGREGATE_ID,
    formatId: FORMAT_ID,
    signature: inspected.signature,
    content: CHAOS_SUB_SNAPSHOT_CONTENT,
    cachedAt: new Date(baseNowMs - SNAPSHOT_AGE_MS).toISOString(),
  });
  return handle.readRow();
}

async function runBuild(
  content: ReturnType<typeof createPublicContent>,
  aggregate: PublicAggregate,
  nowMs: number,
): Promise<ChaosSubBuildOutcome> {
  try {
    const result = await content.buildSub(aggregate, FORMAT, OPTIONS, nowMs);
    const cache = result.cache === 'fresh' ? 'fresh' : result.cache === 'stale' ? 'stale' : 'error';
    const body =
      result.body === CHAOS_SUB_SNAPSHOT_CONTENT
        ? 'snapshot'
        : result.body === CHAOS_SUB_REFRESHED_CONTENT
          ? 'refreshed'
          : 'other';
    return { kind: 'ok', cache, body };
  } catch (err) {
    if (err instanceof HttpError) {
      return {
        kind: 'error',
        domain: 'http',
        status: Number(err.status) || 0,
        code: errorCodeOf(err),
      };
    }
    return { kind: 'error', domain: 'unknown', name: errorNameOf(err) };
  }
}

function buildInstance(
  handle: DbHandle,
  aggregate: PublicAggregate,
  content: ReturnType<typeof createPublicContent>,
  engine: EngineStub,
  preloaded: ChaosSubRow | null,
): ChaosSubscriptionInstance {
  return {
    build: (nowMs: number) => runBuild(content, aggregate, nowMs),
    engineCalls: engine.calls,
    engineQueries: engine.queries,
    row: handle.readRow,
    preloadedRow: () => preloaded,
    close: handle.close,
  };
}

export function createChaosSubscriptionSandbox(
  input: ChaosSubscriptionSandboxInput,
): ChaosSubscriptionInstance | null {
  const handle = openMemoryDb();
  if (!handle) return null;
  const aggregate = syntheticAggregate();
  const script: ChaosSubscriptionScript = {
    shared: input.script?.shared ?? DEFAULT_SCRIPT.shared,
    noSnapshot: input.script?.noSnapshot ?? DEFAULT_SCRIPT.noSnapshot,
    allDisabled: input.script?.allDisabled ?? DEFAULT_SCRIPT.allDisabled,
  };
  const scriptList =
    input.mode === 'shared'
      ? script.shared
      : input.mode === 'no_snapshot'
        ? script.noSnapshot
        : script.allDisabled;
  const engine = createEngineStub(scriptList);
  const aggregates = buildAggregates(aggregate, input.mode === 'all_disabled');
  const content = createPublicContent({
    db: handle.connection as unknown as CacheDb,
    aggregates,
    tvboxBuilder: null as never,
    publicSubstore: { request: engine.request },
    log: { warn: () => undefined },
  });
  let preloaded: ChaosSubRow | null = null;
  try {
    if (input.mode !== 'no_snapshot') {
      preloaded = preloadSnapshot(handle, aggregate, aggregates, input.baseNowMs);
    }
  } catch {
    handle.close();
    return null;
  }
  return buildInstance(handle, aggregate, content, engine, preloaded);
}

export function isChaosSubscriptionInstance(value: unknown): value is ChaosSubscriptionInstance {
  if (!value || typeof value !== 'object') return false;
  const view = value as Partial<ChaosSubscriptionInstance>;
  return (
    typeof view.build === 'function' &&
    typeof view.engineCalls === 'function' &&
    typeof view.engineQueries === 'function' &&
    typeof view.row === 'function' &&
    typeof view.preloadedRow === 'function' &&
    typeof view.close === 'function'
  );
}

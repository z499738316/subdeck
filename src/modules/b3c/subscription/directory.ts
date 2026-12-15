/*
 * 订阅目录读取：Sub-Store 列表 + 3.0 subscription_states 启停。
 * 只读；返回 name/displayName/remark/source/url/ua/noFlow/enabled，绝不透传其它字段。
 */
import { HttpError } from '../../../infra/errors.js';
import { readSubscriptionStates } from '../repository.js';
import { subscriptionIdForName } from '../../b3b/service.js';
import { reconcilePendingCleanup } from '../../b3b/subscriptions/engine.js';
import {
  localSubscriptionNames,
  pendingCleanupNames,
  readPendingCleanup,
  writePendingCleanup,
} from '../../b3b/subscriptions/repository.js';
import type { PlatformDatabase } from '../../../types/db.js';
import type { SubscriptionEngine } from '../../b3b/subscriptions/engine.js';
import type { PendingCleanupState } from '../../b3b/subscriptions/repository.js';

export interface SubscriptionDirectoryItem {
  subscriptionId: string;
  name: string;
  displayName: string;
  remark: string;
  source: string;
  url: string;
  ua: string;
  noFlow: boolean;
  mergeSources: string;
  enabled: boolean;
}

/** 订阅 item 的宽松读取形状（引擎列表/数据库历史/视图入参共用；名称/地址等由目录保证）。 */
export interface SubscriptionLike {
  subscriptionId?: string;
  name: string;
  displayName: string;
  remark?: string;
  source?: string;
  url: string;
  ua: string;
  noFlow: boolean;
  /** 合并来源优先级（localFirst/remoteFirst），空表示不合并。 */
  mergeSources?: string;
  enabled?: boolean;
  host?: string;
}

/** Sub-Store 列表项宽松形状（只读取白名单字段）。 */
interface SubstoreItemLike {
  name?: unknown;
  url?: unknown;
  displayName?: unknown;
  'display-name'?: unknown;
  remark?: unknown;
  source?: unknown;
  ua?: unknown;
  noFlow?: unknown;
  mergeSources?: string;
}

export interface SubstoreClientLike {
  configured?: unknown;
  listSubscriptions?: () => Promise<unknown>;
  requestJson?: (path: string, options?: { method?: string }, label?: string) => Promise<unknown>;
}

type PendingRepo = {
  pendingCleanup(): PendingCleanupState;
  localSubscriptionNames(): Set<string>;
  aggregateRowExists(id: number): boolean;
  savePendingCleanup(state: PendingCleanupState): void;
  deleteCheckData(name: string): void;
};

function pendingRepoOf(db: PlatformDatabase, clock: () => number): PendingRepo {
  return {
    pendingCleanup: () => readPendingCleanup(db),
    localSubscriptionNames: () => localSubscriptionNames(db),
    aggregateRowExists: (id: number) =>
      Boolean(db.prepare('SELECT 1 AS found FROM aggregates WHERE id = ?').get(Number(id))),
    savePendingCleanup: (state: PendingCleanupState) =>
      writePendingCleanup(db, state, new Date(Number(clock())).toISOString()),
    deleteCheckData: (name: string) => {
      db.prepare('DELETE FROM subscription_checks WHERE subscription_name = ?').run(String(name));
    },
  };
}

function directoryEngineOf(client: SubstoreClientLike): SubscriptionEngine | null {
  const listSubscriptions = client.listSubscriptions?.bind(client);
  const requestJson = client.requestJson?.bind(client);
  if (!listSubscriptions || !requestJson) return null;
  const engine = {
    configured: Boolean(client.configured),
    listRaw: async () => (await listSubscriptions()) as Array<Record<string, unknown>>,
    remove: async (name: string) => {
      await requestJson(`/api/sub/${encodeURIComponent(name)}`, { method: 'DELETE' }, '订阅');
    },
    deleteCollection: async (name: string) => {
      try {
        await requestJson(
          `/api/collection/${encodeURIComponent(name)}`,
          { method: 'DELETE' },
          '组合订阅',
        );
      } catch (err) {
        const status = (err as { status?: unknown } | null)?.status;
        if (status === 404) return;
        throw err;
      }
    },
  };
  return engine as unknown as SubscriptionEngine;
}

function text(value: unknown): string {
  return String(value ?? '').trim();
}

function mapSubscription(
  raw: SubstoreItemLike,
  states: Map<string, unknown>,
): SubscriptionDirectoryItem {
  const name = text(raw?.name);
  const url = text(raw?.url);
  // 本地模式可保留历史 URL 以便切回合并/远程：优先使用显式 source，旧数据再按 URL 推断。
  const source =
    raw?.source === 'local'
      ? 'local'
      : raw?.source === 'remote'
        ? 'remote'
        : url
          ? 'remote'
          : 'local';
  return {
    subscriptionId: subscriptionIdForName(name),
    name,
    displayName: text(raw?.displayName || raw?.['display-name']),
    remark: text(raw?.remark),
    source,
    url,
    ua: text(raw?.ua),
    noFlow: Boolean(raw?.noFlow),
    mergeSources:
      typeof raw?.mergeSources === 'string' &&
      ['localFirst', 'remoteFirst'].includes(raw.mergeSources)
        ? raw.mergeSources
        : '',
    enabled: states.get(name) !== false,
  };
}

export function createSubscriptionDirectory({
  db,
  substore,
  reconcilePending,
  clock = Date.now,
}: {
  db?: PlatformDatabase;
  substore?: SubstoreClientLike | null;
  reconcilePending?: (() => Promise<unknown> | unknown) | null;
  clock?: () => number;
} = {}): {
  list(): Promise<SubscriptionDirectoryItem[]>;
} {
  if (!db) throw new Error('订阅目录需要 db');
  const database = db;
  async function reconcile(): Promise<void> {
    try {
      if (typeof reconcilePending === 'function') {
        await reconcilePending();
        return;
      }
      if (!substore || !substore.configured) return;
      const pending = readPendingCleanup(database);
      if (!pending.names.length && !pending.hiddenIds.length) return;
      const engine = directoryEngineOf(substore);
      if (!engine) return;
      await reconcilePendingCleanup(pendingRepoOf(database, clock), engine);
    } catch {
      /* 对账失败不阻断目录读取；待删名称仍由下方过滤 */
    }
  }
  async function list(): Promise<SubscriptionDirectoryItem[]> {
    if (!substore || typeof substore.listSubscriptions !== 'function' || !substore.configured) {
      throw new HttpError(503, '订阅引擎未就绪', { code: 'unavailable' });
    }
    await reconcile();
    let data: unknown;
    try {
      data = await substore.listSubscriptions();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, '订阅引擎未就绪', { code: 'unavailable' });
    }
    if (!Array.isArray(data)) {
      throw new HttpError(502, '订阅引擎返回格式异常', { code: 'upstream_error' });
    }
    const states = readSubscriptionStates(database);
    const pending = pendingCleanupNames(database);
    return data
      .map((item) => mapSubscription(item, states))
      .filter((item) => item.name && !pending.has(item.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }
  return { list };
}

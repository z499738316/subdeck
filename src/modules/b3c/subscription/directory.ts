/*
 * 订阅目录读取：Sub-Store 列表 + 3.0 subscription_states 启停。
 * 只读；返回 name/displayName/remark/source/url/ua/noFlow/enabled，绝不透传其它字段。
 */
import { HttpError } from '../../../infra/errors.js';
import { readSubscriptionStates } from '../repository.js';
import { subscriptionIdForName } from '../../b3b/service.js';
import type { PlatformDatabase } from '../../../types/db.js';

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
}: { db?: PlatformDatabase; substore?: SubstoreClientLike | null } = {}): {
  list(): Promise<SubscriptionDirectoryItem[]>;
} {
  if (!db) throw new Error('订阅目录需要 db');
  const database = db;
  async function list(): Promise<SubscriptionDirectoryItem[]> {
    if (!substore || typeof substore.listSubscriptions !== 'function' || !substore.configured) {
      throw new HttpError(503, '订阅引擎未就绪', { code: 'unavailable' });
    }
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
    return data
      .map((item) => mapSubscription(item, states))
      .filter((item) => item.name)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }
  return { list };
}

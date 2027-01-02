/*
 * 3.0-B3b 服务装配（组合根专用）：把 initDb 连接、平台密钥、Sub-Store 客户端、
 * 通知投递 seam 与 fetch seam 注入四域管理服务。业务规则都在
 * modules/b3b/<domain>/ 里；本文件只做接线，不生成 key、不读旧 db。
 */
import path from 'node:path';
import { createB3bCrypto } from '../modules/b3b/crypto.js';
import { createSubstoreClient } from '../modules/b3b/substore-client.js';
import { createResourcesServices } from '../modules/b3b/resources/service.js';
import { createAggregatesServices } from '../modules/b3b/aggregates/service.js';
import { createSubscriptionsServices } from '../modules/b3b/subscriptions/service.js';
import { createNotificationsServices } from '../modules/b3b/notifications/service.js';
import { outboundFetch } from '../infra/outbound-http.js';
import type { PlatformDatabase } from '../types/db.js';

type B3bCryptoPort = ReturnType<typeof createB3bCrypto>;
type SubstoreClientPort = ReturnType<typeof createSubstoreClient>;
type ResourcesFetchImpl = typeof outboundFetch;

function resolveKeyPath(keyPath: string, dataDir: string): string {
  if (keyPath) return keyPath;
  return dataDir ? path.join(dataDir, 'secret.key') : '';
}

type DeliveryPort = NonNullable<
  NonNullable<Parameters<typeof createNotificationsServices>[0]>['delivery']
>;
type DeliverySeam = (
  channel: Parameters<DeliveryPort>[0],
  payload: Parameters<DeliveryPort>[1],
) => ReturnType<DeliveryPort>;
type DeliveryObject = {
  deliverOnce: (channel: unknown, payload: unknown) => ReturnType<DeliveryPort>;
};

function buildNotificationDelivery(notificationDelivery: unknown): DeliverySeam | null {
  // 边界：注入 seam 以 unknown 进入，函数形态直接按既有投递签名使用。
  if (typeof notificationDelivery === 'function') return notificationDelivery as DeliverySeam;
  if (
    notificationDelivery &&
    typeof (notificationDelivery as DeliveryObject).deliverOnce === 'function'
  ) {
    return (channel, payload) =>
      (notificationDelivery as DeliveryObject).deliverOnce(channel, payload);
  }
  return null;
}

interface CreateB3bOptions {
  db?: PlatformDatabase;
  dataDir?: string;
  keyPath?: string;
  substoreBaseUrl?: string;
  substoreClient?: SubstoreClientPort | null;
  fetchImpl?: ResourcesFetchImpl;
  notificationDelivery?: unknown;
  clock?: () => number;
  crypto?: B3bCryptoPort | null;
  quotaState?: NonNullable<Parameters<typeof createAggregatesServices>[0]>['quotaState'];
}

/**
 * runtime nodeStats 额外提供 invalidateMembers（聚合门面的 Pick 类型未暴露）；
 * 运行期 createNodeStatsService 恒有该方法，非法注入时保持 base 的静默不做（不可达）。
 */
function invalidateNodeStatsMembers(nodeStats: unknown, aggregateIds: unknown) {
  const api = nodeStats as { invalidateMembers?: unknown } | null | undefined;
  const invalidate = api?.invalidateMembers;
  if (typeof invalidate !== 'function') return;
  invalidate.call(api, aggregateIds);
}

/** 边界：资源域 fetch seam 以 (input, init?: unknown) 声明，运行期同一函数。 */
function createResourceServices(
  db: PlatformDatabase,
  cryptoAdapter: B3bCryptoPort,
  fetchImpl: ResourcesFetchImpl,
  clock: () => number,
) {
  return createResourcesServices({
    db,
    crypto: cryptoAdapter,
    fetchImpl: fetchImpl as NonNullable<Parameters<typeof createResourcesServices>[0]>['fetchImpl'],
    clock,
  });
}

function createB3bAggregateStack(input: {
  db: NonNullable<CreateB3bOptions['db']>;
  crypto: ReturnType<typeof createB3bCrypto>;
  substore: ReturnType<typeof createSubstoreClient>;
  fetchImpl: typeof outboundFetch;
  clock: () => number;
  quotaState: CreateB3bOptions['quotaState'];
  delivery: ReturnType<typeof buildNotificationDelivery>;
}) {
  let subscriptionsRef: { reconcileAll?: () => Promise<unknown> } | null = null;
  const aggregates = createAggregatesServices({
    db: input.db,
    crypto: input.crypto,
    substore: input.substore,
    fetchImpl: input.fetchImpl,
    clock: input.clock,
    quotaState: input.quotaState,
    notificationDelivery: input.delivery,
    reconcileSubscriptions: () =>
      subscriptionsRef?.reconcileAll ? subscriptionsRef.reconcileAll() : Promise.resolve(),
  } as Parameters<typeof createAggregatesServices>[0]);
  const subscriptions = createSubscriptionsServices({
    db: input.db,
    crypto: input.crypto,
    substore: input.substore,
    clock: input.clock,
    onMembersRemoved: (aggregateIds) =>
      invalidateNodeStatsMembers(aggregates.nodeStats, aggregateIds),
  });
  subscriptionsRef = subscriptions;
  return { aggregates, subscriptions };
}

export function createB3bServices({
  db,
  dataDir = '',
  keyPath = '',
  substoreBaseUrl = '',
  substoreClient = null,
  fetchImpl = outboundFetch,
  notificationDelivery = null,
  clock = Date.now,
  crypto = null,
  quotaState = null,
}: CreateB3bOptions = {}) {
  if (!db) throw new Error('createB3bServices 需要 db');
  // crypto 可注入（测试证明全链路不读旧 crypto/secret.key）；缺省只读 keyPath。
  const cryptoAdapter = crypto || createB3bCrypto(resolveKeyPath(keyPath, dataDir));
  const substore =
    substoreClient ||
    createSubstoreClient({ baseUrl: substoreBaseUrl, fetchImpl, timeoutMs: 20_000 });
  const delivery = buildNotificationDelivery(notificationDelivery);
  const resources = createResourceServices(db, cryptoAdapter, fetchImpl, clock);
  const { aggregates, subscriptions } = createB3bAggregateStack({
    db,
    crypto: cryptoAdapter,
    substore,
    fetchImpl,
    clock,
    quotaState,
    delivery,
  });
  const notifications = createNotificationsServices({ db, crypto: cryptoAdapter, delivery, clock });
  return {
    resources,
    aggregates,
    subscriptions,
    notifications,
    crypto: cryptoAdapter,
    dispose() {
      resources.dispose?.();
      aggregates.dispose?.();
      subscriptions.dispose?.();
      notifications.dispose?.();
    },
  };
}

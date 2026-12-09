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

function resolveKeyPath(keyPath, dataDir) {
  if (keyPath) return keyPath;
  return dataDir ? path.join(dataDir, 'secret.key') : '';
}

function buildNotificationDelivery(notificationDelivery) {
  if (typeof notificationDelivery === 'function') return notificationDelivery;
  if (notificationDelivery && typeof notificationDelivery.deliverOnce === 'function') {
    return (channel, payload) => notificationDelivery.deliverOnce(channel, payload);
  }
  return null;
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
} = {}) {
  if (!db) throw new Error('createB3bServices 需要 db');
  // crypto 可注入（测试证明全链路不读旧 crypto/secret.key）；缺省只读 keyPath。
  const cryptoAdapter = crypto || createB3bCrypto(resolveKeyPath(keyPath, dataDir));
  const substore =
    substoreClient ||
    createSubstoreClient({ baseUrl: substoreBaseUrl, fetchImpl, timeoutMs: 20_000 });
  const delivery = buildNotificationDelivery(notificationDelivery);
  const resources = createResourcesServices({ db, crypto: cryptoAdapter, fetchImpl, clock });
  const aggregates = createAggregatesServices({
    db,
    crypto: cryptoAdapter,
    substore,
    fetchImpl,
    clock,
    quotaState,
    notificationDelivery,
  });
  const subscriptions = createSubscriptionsServices({
    db,
    crypto: cryptoAdapter,
    substore,
    clock,
    onMembersRemoved: (aggregateIds) => aggregates.nodeStats.invalidateMembers(aggregateIds),
  });
  const notifications = createNotificationsServices({
    db,
    crypto: cryptoAdapter,
    delivery,
    clock,
  });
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

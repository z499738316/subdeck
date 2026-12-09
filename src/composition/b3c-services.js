/*
 * 3.0-B3c 服务装配：把 3.0 baseline 连接、平台 crypto、Sub-Store 客户端、fetch/DNS
 * seam 与时钟注入体检/AI 管理域；不 import 旧 db/crypto/paths/体检门面。
 */
import path from 'node:path';
import { createB3bCrypto } from '../modules/b3b/crypto.js';
import { createSubstoreClient } from '../modules/b3b/substore-client.js';
import { createDispatchSeam } from '../modules/b6a/monitor-notify.js';
import { createSafeUrl } from '../modules/b3c/safe-url.js';
import { createSubscriptionServices } from '../modules/b3c/subscription/service.js';
import { createBookSourceServices } from '../modules/b3c/book-source/service.js';
import { createTvboxServices } from '../modules/b3c/tvbox/service.js';
import { createAiAdminServices } from '../modules/b3c/ai/service.js';
import { createCheckRunService } from '../modules/b3c/check-runs/service.js';
import { outboundFetch } from '../infra/outbound-http.js';

function resolveKeyPath(keyPath, dataDir) {
  if (keyPath) return keyPath;
  return dataDir ? path.join(dataDir, 'secret.key') : '';
}

function createAiDomain({ db, cryptoAdapter, fetchImpl, clock, timing }) {
  return createAiAdminServices({
    db,
    crypto: cryptoAdapter,
    fetchImpl,
    clock,
    testDeadlineMs: timing?.aiTestDeadlineMs,
    testEndpointTimeoutMs: timing?.aiTestEndpointTimeoutMs,
  });
}

function createCheckDomains({ db, substore, fetchImpl, assertSafeUrl, dispatch, clock, timing }) {
  const subscription = createSubscriptionServices({
    db,
    substore,
    fetchImpl,
    assertSafeUrl,
    dispatch,
    clock,
    probeTimeoutMs: timing?.subscriptionProbeTimeoutMs,
    runBudgetMs: timing?.subscriptionRunBudgetMs,
    runTtlMs: timing?.subscriptionRunTtlMs,
  });
  const bookSource = createBookSourceServices({
    db,
    fetchImpl,
    assertSafeUrl,
    dispatch,
    clock,
    timing: timing?.bookSource || null,
  });
  const tvbox = createTvboxServices({
    db,
    fetchImpl,
    assertSafeUrl,
    dispatch,
    clock,
    timing: timing?.tvbox || null,
  });
  return { subscription, bookSource, tvbox };
}

export function createB3cServices({
  db,
  dataDir = '',
  keyPath = '',
  substoreBaseUrl = '',
  substoreClient = null,
  fetchImpl = outboundFetch,
  notificationDelivery = null,
  crypto = null,
  clock = Date.now,
  dnsLookup = undefined,
  timing = null,
} = {}) {
  if (!db) throw new Error('createB3cServices 需要 db');
  const cryptoAdapter = crypto || createB3bCrypto(resolveKeyPath(keyPath, dataDir));
  const substore =
    substoreClient ||
    createSubstoreClient({ baseUrl: substoreBaseUrl, fetchImpl, timeoutMs: 20_000 });
  const assertSafeUrl = createSafeUrl({ lookup: dnsLookup });
  // 通知 seam 归一为 dispatch(payload)；未注入时 no-op，不影响体检/同步结果。
  const dispatch = createDispatchSeam(notificationDelivery);
  const { subscription, bookSource, tvbox } = createCheckDomains({
    db,
    substore,
    fetchImpl,
    assertSafeUrl,
    dispatch,
    clock,
    timing,
  });
  const ai = createAiDomain({ db, cryptoAdapter, fetchImpl, clock, timing });
  const checkRuns = createCheckRunService({ subscription, bookSource, tvbox });
  return {
    subscription,
    bookSource,
    tvbox,
    ai,
    checkRuns,
    assertSafeUrl,
    dispose() {
      /* 无后台定时器；worker 随批次结束自行退出。 */
    },
  };
}

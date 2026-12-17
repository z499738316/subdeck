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
import type { PlatformDatabase } from '../types/db.js';

type B3cCryptoPort = ReturnType<typeof createB3bCrypto>;
type SubstoreClientPort = ReturnType<typeof createSubstoreClient>;
type CheckFetchImpl = typeof outboundFetch;
type AssertSafeUrlPort = ReturnType<typeof createSafeUrl>;
type DispatchInputPort = Parameters<typeof createDispatchSeam>[0];
type DispatchSeamPort = ReturnType<typeof createDispatchSeam>;
type LookupPort = NonNullable<Parameters<typeof createSafeUrl>[0]>['lookup'];

interface B3cTiming {
  aiTestDeadlineMs?: number;
  aiTestEndpointTimeoutMs?: number;
  subscriptionProbeTimeoutMs?: number;
  subscriptionRunBudgetMs?: number;
  subscriptionRunTtlMs?: number;
  bookSource?: NonNullable<Parameters<typeof createBookSourceServices>[0]>['timing'];
  tvbox?: NonNullable<Parameters<typeof createTvboxServices>[0]>['timing'];
}

function resolveKeyPath(keyPath: string, dataDir: string): string {
  if (keyPath) return keyPath;
  return dataDir ? path.join(dataDir, 'secret.key') : '';
}

interface CreateAiDomainOptions {
  db: PlatformDatabase;
  cryptoAdapter: B3cCryptoPort;
  fetchImpl: CheckFetchImpl;
  clock: () => number;
  timing: B3cTiming | null;
}

function createAiDomain({ db, cryptoAdapter, fetchImpl, clock, timing }: CreateAiDomainOptions) {
  return createAiAdminServices({
    db,
    crypto: cryptoAdapter,
    fetchImpl,
    clock,
    testDeadlineMs: timing?.aiTestDeadlineMs,
    testEndpointTimeoutMs: timing?.aiTestEndpointTimeoutMs,
  });
}

interface CreateCheckDomainsOptions {
  db: PlatformDatabase;
  substore: SubstoreClientPort;
  fetchImpl: CheckFetchImpl;
  assertSafeUrl: AssertSafeUrlPort;
  dispatch: DispatchSeamPort;
  clock: () => number;
  timing: B3cTiming | null;
  reconcilePending: (() => Promise<unknown>) | null;
}

function createCheckDomains({
  db,
  substore,
  fetchImpl,
  assertSafeUrl,
  dispatch,
  clock,
  timing,
  reconcilePending,
}: CreateCheckDomainsOptions) {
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
    reconcilePending,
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

interface DisposableDomain {
  dispose?: (value?: { budgetMs?: number } | number) => unknown;
}

async function disposeDomains(
  domains: DisposableDomain[],
  options?: { budgetMs?: number } | number,
): Promise<void> {
  const normalized = typeof options === 'number' ? { budgetMs: options } : options;
  await Promise.all(
    domains.map(async (domain) => {
      try {
        await domain?.dispose?.(normalized);
      } catch {
        /* 单个体检域停止失败不阻断关闭链 */
      }
    }),
  );
}

interface CreateB3cOptions {
  db?: PlatformDatabase;
  dataDir?: string;
  keyPath?: string;
  substoreBaseUrl?: string;
  substoreClient?: SubstoreClientPort | null;
  fetchImpl?: CheckFetchImpl;
  notificationDelivery?: DispatchInputPort;
  crypto?: B3cCryptoPort | null;
  clock?: () => number;
  dnsLookup?: LookupPort;
  timing?: B3cTiming | null;
  reconcilePending?: (() => Promise<unknown>) | null;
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
  reconcilePending = null,
}: CreateB3cOptions = {}) {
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
    reconcilePending,
  });
  const ai = createAiDomain({ db, cryptoAdapter, fetchImpl, clock, timing });
  const checkRuns = createCheckRunService({
    subscription,
    bookSource,
    tvbox,
  } as object as Parameters<typeof createCheckRunService>[0]);
  const disposeAll = (options?: { budgetMs?: number } | number) =>
    disposeDomains([subscription, bookSource, tvbox], options);
  return {
    subscription,
    bookSource,
    tvbox,
    ai,
    checkRuns,
    assertSafeUrl,
    dispose: disposeAll,
    stopActiveRuns: disposeAll,
  };
}

/* AI 管理域服务：usage + models test/fetch（3.0 db/crypto/fetch seam）。 */
import { createAiUsageService } from './usage.js';
import { createAiUsageKeyService } from './usage-keys.js';
import { createAiModelServices } from './models.js';
import type { AiDecryptor, AiFetchModelsInput, AiModelTestInput } from './models.js';
import type { UsageQuery } from './usage.js';
import type { KeyUsageQuery } from './usage-keys.js';
import type { PlatformDatabase } from '../../../types/db.js';

export interface AiAdminServiceOptions {
  db?: PlatformDatabase;
  crypto?: AiDecryptor;
  fetchImpl?: unknown;
  clock?: () => number;
  testDeadlineMs?: unknown;
  testEndpointTimeoutMs?: unknown;
}

export function createAiAdminServices({
  db,
  crypto,
  fetchImpl,
  clock = Date.now,
  testDeadlineMs,
  testEndpointTimeoutMs,
}: AiAdminServiceOptions = {}) {
  const usage = createAiUsageService({ db, clock });
  const usageKeys = createAiUsageKeyService({ db, clock });
  const models = createAiModelServices({
    db,
    crypto,
    fetchImpl,
    clock,
    testDeadlineMs,
    testEndpointTimeoutMs,
  });
  return {
    usageReport: (query: UsageQuery) => usage(query),
    usageReportAll: (query: UsageQuery) => usage.all(query),
    usageKeys: (query: KeyUsageQuery) => usageKeys.report(query),
    usageKeysAll: (query: KeyUsageQuery) => usageKeys.all(query),
    testModel: (input?: AiModelTestInput) => models.test(input),
    fetchModels: (input?: AiFetchModelsInput) => models.fetchModels(input),
  };
}

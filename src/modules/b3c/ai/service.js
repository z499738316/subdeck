/* AI 管理域服务：usage + models test/fetch（3.0 db/crypto/fetch seam）。 */
import { createAiUsageService } from './usage.js';
import { createAiModelServices } from './models.js';

export function createAiAdminServices({
  db,
  crypto,
  fetchImpl,
  clock = Date.now,
  testDeadlineMs,
  testEndpointTimeoutMs,
} = {}) {
  const usage = createAiUsageService({ db, clock });
  const models = createAiModelServices({
    db,
    crypto,
    fetchImpl,
    clock,
    testDeadlineMs,
    testEndpointTimeoutMs,
  });
  return {
    usageReport: (query) => usage(query),
    usageReportAll: (query) => usage.all(query),
    testModel: (input) => models.test(input),
    fetchModels: (input) => models.fetchModels(input),
  };
}

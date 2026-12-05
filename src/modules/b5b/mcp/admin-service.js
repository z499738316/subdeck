/*
 * B5b MCP 管理服务聚合入口：组合 repo/token/builtin/tools/cache/export/check/test-call，
 * 只做接线与少量跨域查询；所有数据/加解密/外呼/时间都来自注入端口。
 */
import { createAggregationService } from './aggregation-service.js';
import { createBuiltinConfigService } from './builtin-config.js';
import { createBuiltinService } from './profiles.js';
import { createCheckService } from './check-service.js';
import { createExportService } from './export-service.js';
import { createMcpRepository } from './repository.js';
import { createResourceService } from './resource-service.js';
import { createTestCallService } from './test-call-service.js';
import { createTokenScopeValidator } from './token-scope.js';
import { createTokenService } from './token-service.js';
import { createToolCacheService } from './cache.js';
import { createToolsService } from './tools-service.js';

export function createAdminService({
  db,
  crypto,
  upstream,
  clock = Date.now,
  dataDir = '',
  getSetting = null,
  notify = () => {},
  toolRegistry = [],
} = {}) {
  if (!db || !crypto || !upstream) {
    throw new Error('createAdminService 需要 db/crypto/upstream');
  }
  const repo = createMcpRepository(db);
  const setting = (key, fallback = null) => {
    if (typeof getSetting === 'function') return getSetting(key, fallback);
    const row = repo.listSettingsValue(key);
    return row ? row.value : fallback;
  };
  const cache = createToolCacheService({ repo, crypto, upstream, clock });
  const builtin = createBuiltinService({ db, getSetting: setting, clock, toolRegistry });
  const builtinConfig = createBuiltinConfigService({ repo, builtin, clock });
  const tokens = createTokenService({ db, clock, crypto });
  const tokenScope = createTokenScopeValidator({ repo, cache });
  const resources = createResourceService({ repo, crypto, cache, dataDir, clock });
  const aggregations = createAggregationService({ repo, crypto, cache, dataDir, clock });
  const tools = createToolsService({ repo, cache, crypto, clock });
  const exporter = createExportService({ repo, crypto, clock });
  const checks = createCheckService({ repo, crypto, cache, upstream, clock, notify });
  const testCall = createTestCallService({ repo, cache, crypto, upstream, clock });

  builtin.ensureProfiles();

  return {
    repo,
    crypto,
    upstream,
    cache,
    builtin,
    builtinConfig,
    tokens,
    tokenScope,
    resources,
    aggregations,
    tools,
    exporter,
    checks,
    testCall,
    setting,
  };
}

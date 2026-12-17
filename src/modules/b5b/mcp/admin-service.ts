/*
 * B5b MCP 管理服务聚合入口：组合 repo/token/builtin/tools/cache/export/check/test-call，
 * 只做接线与少量跨域查询；所有数据/加解密/外呼/时间都来自注入端口。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { createAggregationService } from './aggregation-service.js';
import { createBuiltinConfigService } from './builtin-config.js';
import { createBuiltinService } from './profiles.js';
import { createCheckService } from './check-service.js';
import type { McpUpstreamPort } from './config.js';
import type { McpCryptoService } from './crypto.js';
import { createExportService } from './export-service.js';
import { createMcpRepository } from './repository.js';
import { createResourceService } from './resource-service.js';
import { createTestCallService } from './test-call-service.js';
import { createTokenScopeValidator } from './token-scope.js';
import { createTokenService } from './token-service.js';
import { createToolCacheService } from './cache.js';
import { createToolsService } from './tools-service.js';
import { createMcpAggregationVersionService } from './aggregation-versions.js';

/** 管理服务工厂入参（组合根注入）。 */
export interface AdminServiceOptions {
  db?: PlatformDatabase;
  crypto?: McpCryptoService;
  upstream?: McpUpstreamPort;
  clock?: () => number;
  dataDir?: string;
  getSetting?: ((key: string, fallback?: unknown) => unknown) | null;
  notify?: (event: {
    eventType: string;
    eventKey: string;
    name: string;
    [key: string]: unknown;
  }) => void;
  clearEventState?: (eventType: string, eventKey: string) => void;
  toolRegistry?: unknown;
}

export function createAdminService({
  db,
  crypto,
  upstream,
  clock = Date.now,
  dataDir = '',
  getSetting = null,
  notify = () => {},
  clearEventState = undefined,
  toolRegistry = [],
}: AdminServiceOptions = {}) {
  if (!db || !crypto || !upstream) {
    throw new Error('createAdminService 需要 db/crypto/upstream');
  }
  const repo = createMcpRepository(db);
  const setting = (key: string, fallback: unknown = null) => {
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
  const versions = createMcpAggregationVersionService({ repo, clock });
  const exporter = createExportService({ repo, crypto, clock });
  const checks = createCheckService({
    repo,
    crypto,
    cache,
    upstream,
    clock,
    notify,
    clearEventState,
  });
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
    versions,
    exporter,
    checks,
    testCall,
    setting,
  };
}

/** 管理服务类型（由工厂推断；gateway/路由以 `.js` 说明符消费）。 */
export type AdminService = ReturnType<typeof createAdminService>;

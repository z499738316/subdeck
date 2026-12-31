/*
 * 配置回滚写提案域门面（Phase 4 批 1）：
 * restore_resource_version / restore_aggregate_version 两件非路由写工具，
 * kind=config、risk=write、elevated=1、标题动词「回滚」；
 * 资源域见 domain-config-rollback-resource.ts，聚合域见 domain-config-rollback-aggregate.ts。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { cleanDiffText } from '../forensics/config-diff-projection.js';
import type { WriteDomainPort } from './executors.js';
import type { ProposalDomainDeps } from './domain-types.js';
import { ROLLBACK_DIFF_KEY } from './domain-config-shared.js';
import { rollbackResourceDomain } from './domain-config-rollback-resource.js';
import { rollbackAggregateDomain } from './domain-config-rollback-aggregate.js';

export function createConfigRollbackDomains(
  deps: ProposalDomainDeps,
  db: PlatformDatabase,
  now: () => number,
): Record<string, WriteDomainPort> {
  if (!deps.configHistory) return {};
  return {
    restore_resource_version: rollbackResourceDomain(db, deps.configHistory, now),
    restore_aggregate_version: rollbackAggregateDomain(db, deps.configHistory, now),
  };
}

export { ROLLBACK_DIFF_KEY };
export { cleanDiffText };

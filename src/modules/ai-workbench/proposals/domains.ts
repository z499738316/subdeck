/*
 * 首批写能力 → 域端口映射入口（Phase 1 批次 3，T13-01 同源原则）。
 * 各域能力拆分见 domain-resources / domain-subscriptions / domain-monitors；
 * 监控目标预演不做 DNS / 网络探测（助理裁决 4）；订阅类只读本地登记、不调引擎（裁决 6）。
 */
import {
  aggregateGuardOf,
  toggleAggregateDomain,
  deleteAggregateDomain,
  budgetAggregateDomain,
} from './domain-aggregates.js';
import { maintenanceDomain, statusEventDomain } from './domain-b4.js';
import { resourceDomain } from './domain-resources.js';
import { subscriptionDomain } from './domain-subscriptions.js';
import { monitorDomain } from './domain-b4.js';
import type { WriteDomainPort } from './executors.js';
import type { ProposalDomainDeps } from './domain-types.js';

export type { ProposalDomainDeps } from './domain-types.js';

/** 全部首批写能力域端口（组合根装配；工具名即键）。 */
export function createProposalDomains(deps: ProposalDomainDeps): Record<string, WriteDomainPort> {
  const guard = aggregateGuardOf(deps.db);
  const domains: Record<string, WriteDomainPort> = {
    create_resource: resourceDomain(
      deps.db,
      'create',
      deps.resourcesNormalizeDeps,
      deps.resourcesWrite,
    ),
    update_resource: resourceDomain(
      deps.db,
      'update',
      deps.resourcesNormalizeDeps,
      deps.resourcesWrite,
    ),
    delete_resource: resourceDomain(
      deps.db,
      'delete',
      deps.resourcesNormalizeDeps,
      deps.resourcesWrite,
    ),
    toggle_aggregate: toggleAggregateDomain(deps, guard),
    delete_aggregate: deleteAggregateDomain(deps, guard),
    update_aggregate_budget: budgetAggregateDomain(deps, guard),
    update_subscription: subscriptionDomain(deps.db, deps, 'update'),
    toggle_subscription: subscriptionDomain(deps.db, deps, 'toggle'),
    delete_subscription: subscriptionDomain(deps.db, deps, 'delete'),
    create_monitor: monitorDomain(deps, 'create'),
    update_monitor: monitorDomain(deps, 'update'),
    toggle_monitor: monitorDomain(deps, 'toggle'),
    create_maintenance_window: maintenanceDomain(deps),
    create_status_event: statusEventDomain(deps),
  };
  return domains;
}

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
import { triggerDomain } from '../triggers/domain.js';
import { outputDomain } from '../outputs/domain.js';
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
    // 触发器四件（Phase 2 批 1）：非路由来源，提案执行链进程内调用服务层（不经 HTTP）；
    // warn 由提案执行链依赖传入（原始异常落服务日志，对外固定文案——复验小观察修复）。
    create_trigger: triggerDomain(deps.db, 'create', deps.warn),
    update_trigger: triggerDomain(deps.db, 'update', deps.warn),
    delete_trigger: triggerDomain(deps.db, 'delete', deps.warn),
    toggle_trigger: triggerDomain(deps.db, 'toggle', deps.warn),
    // 值班总结预设（批次 3，N3）：标记 / 模板 / 名称全为服务端常量（T-D-01），走同一提案链。
    create_digest_trigger: triggerDomain(deps.db, 'create-digest', deps.warn),
    // 产出四件：非路由来源，提案执行链进程内调用服务层（不经 HTTP）；启用后由执行引擎
    // 按总开关生成、投递与提供读数（动作本身仍只生成提案）。
    create_output: outputDomain(deps.db, 'create', deps.warn),
    update_output: outputDomain(deps.db, 'update', deps.warn),
    delete_output: outputDomain(deps.db, 'delete', deps.warn),
    toggle_output: outputDomain(deps.db, 'toggle', deps.warn),
  };
  return domains;
}

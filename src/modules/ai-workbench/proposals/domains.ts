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
import { createConfigRollbackDomains } from './domain-config-rollback.js';
import { keyLimitsDomain, toggleKeyDomain } from './domain-budget-keys.js';
import { routingDomain } from './domain-budget-routing.js';
import { roleBudgetDomain } from './domain-budget-role.js';
import { tvboxMergeDomain, tvboxRemoveDomain } from './domain-tvbox.js';
import { adoptDraftDomain } from './domain-adopt.js';
import type { WriteDomainPort } from './executors.js';
import type { ProposalDomainDeps } from './domain-types.js';

export type { ProposalDomainDeps } from './domain-types.js';

/** 全部首批写能力域端口（组合根装配；工具名即键）。 */
export function createProposalDomains(deps: ProposalDomainDeps): Record<string, WriteDomainPort> {
  const guard = aggregateGuardOf(deps.db);
  const now = deps.now ?? (() => Date.now());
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
    // 预算管家四件（Phase 4 批 4）：非路由写提案，复用既有访问密钥 / 聚合 / 角色数据面。
    update_aggregate_key_limits: keyLimitsDomain(deps, deps.db),
    toggle_aggregate_key: toggleKeyDomain(deps, deps.db),
    update_aggregate_routing: routingDomain(deps, deps.db, now),
    update_role_budget: roleBudgetDomain(deps, deps.db, now),
  };
  return {
    ...domains,
    ...batch6Domains(deps),
    ...createConfigRollbackDomains(deps, deps.db, () => Date.now()),
  };
}

/** Phase 4 批 6：TVBox 站点合并 / 批量删除（非路由写提案）与采用草稿为正文。 */
function batch6Domains(deps: ProposalDomainDeps): Record<string, WriteDomainPort> {
  return {
    merge_tvbox_sites: tvboxMergeDomain(deps.db, deps.resourcesNormalizeDeps, deps.resourcesWrite),
    remove_tvbox_sites: tvboxRemoveDomain(
      deps.db,
      deps.resourcesNormalizeDeps,
      deps.resourcesWrite,
    ),
    adopt_output_draft: adoptDraftDomain(deps.db),
  };
}

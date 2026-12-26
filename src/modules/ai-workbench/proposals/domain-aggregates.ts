/*
 * 聚合三能力（Phase 1 批次 3）：启停 / 删除 / 预算更新。
 * hidden=0 断言在 dryRun 与 checkTarget 两处生效（T12-03）；CAS 传入 target_revision（T13-04）；
 * 快照不含访问令牌 / 访问密钥 / 专属链接（T14-02）。
 */
import { HttpError } from '../../../infra/errors.js';
import { aggregateRowOf } from './domain-rows.js';
import type { DryRunResult } from './executors.js';
import type { ProposalDomainDeps } from './domain-types.js';
import type { WriteDomainPort } from './executors.js';

/** 聚合操作守卫（T12-03）：目标存在且 hidden=0；返回行供 dryRun / checkTarget 复用。 */
export interface AggregateGuard {
  (id: string): { row: Record<string, unknown> };
}

export function aggregateGuardOf(db: ProposalDomainDeps['db']): AggregateGuard {
  return (id: string) => {
    const row = aggregateRowOf(db, id);
    if (!row) throw new HttpError(404, '聚合不存在', { code: 'not_found' });
    if (Number(row.hidden) === 1) {
      throw new HttpError(422, '隐藏聚合不可由提案操作', { code: 'validation_failed' });
    }
    return { row };
  };
}

function enabledDelta(row: Record<string, unknown>, enabled: boolean): DryRunResult {
  return {
    ok: true,
    summary: enabled ? '启用该聚合（公开链接恢复）' : '停用该聚合（公开链接立即失效）',
    targetRevision: Number(row.revision ?? 0) || null,
    diff: { before: { enabled: Number(row.enabled) === 1 }, after: { enabled } },
    targetName: String(row.name ?? ''),
  };
}

export function toggleAggregateDomain(
  deps: ProposalDomainDeps,
  guard: AggregateGuard,
): WriteDomainPort {
  void deps;
  return {
    kind: 'toggle',
    targetType: 'aggregate',
    dryRun(args) {
      const { row } = guard(String(args.id ?? ''));
      return enabledDelta(row, args.enabled === true);
    },
    checkTarget: (targetId, expectedRevision) => guardCheck(guard, targetId, expectedRevision),
    async execute(args, targetId) {
      const result = deps.aggregates.setEnabled(
        targetId,
        args.enabled === true,
        args.expectedRevision,
      ) as {
        conflict?: boolean;
      };
      return {
        ok: !result?.conflict,
        conflict: result?.conflict === true,
        auditAction: args.enabled === true ? 'aggregate.enable' : 'aggregate.disable',
        auditTargetName: '聚合',
        auditDetail: { enabled: args.enabled === true },
      };
    },
    domainAudit(_toolName, outcome) {
      if (!outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: 'aggregate',
        targetId: null,
        targetName: outcome.auditTargetName ?? '聚合',
        detail: outcome.auditDetail ?? {},
      };
    },
  };
}

function guardCheck(
  guard: AggregateGuard,
  targetId: string | null,
  expectedRevision: number | null,
): { ok: boolean; code?: string } {
  try {
    guard(String(targetId ?? ''));
    return checkAggregateTargetRaw(guard, targetId, expectedRevision);
  } catch {
    return { ok: false, code: 'target_missing' };
  }
}

function checkAggregateTargetRaw(
  guard: AggregateGuard,
  targetId: string | null,
  expectedRevision: number | null,
): { ok: boolean; code?: string } {
  const { row } = guard(String(targetId ?? ''));
  if (expectedRevision !== null && Number(row.revision) !== Number(expectedRevision)) {
    return { ok: false, code: 'target_changed' };
  }
  return { ok: true };
}

export function deleteAggregateDomain(
  deps: ProposalDomainDeps,
  guard: AggregateGuard,
): WriteDomainPort {
  return {
    kind: 'delete',
    targetType: 'aggregate',
    dryRun(args) {
      const { row } = guard(String(args.id ?? ''));
      return {
        ok: true,
        summary: '删除该聚合及其版本历史（不可恢复）',
        targetRevision: Number(row.revision ?? 0) || null,
        diff: { willDelete: { name: row.name, kind: row.kind } },
        targetName: String(row.name ?? ''),
      };
    },
    checkTarget: (targetId, expectedRevision) => guardCheck(guard, targetId, expectedRevision),
    async execute(args, targetId) {
      const result = deps.aggregates.remove(targetId, args.expectedRevision) as {
        conflictRevision?: number;
      };
      return {
        ok: result?.conflictRevision === undefined,
        conflict: result?.conflictRevision !== undefined,
      };
    },
    async snapshot(targetId) {
      const row = guard(targetId).row;
      return {
        projection: {
          id: row.id,
          name: row.name,
          kind: row.kind,
          enabled: row.enabled,
          revision: row.revision,
        },
      };
    },
    domainAudit() {
      return {
        action: 'aggregate.delete',
        targetType: 'aggregate',
        targetId: null,
        targetName: '聚合',
        detail: {},
      };
    },
  };
}

export function budgetAggregateDomain(
  deps: ProposalDomainDeps,
  guard: AggregateGuard,
): WriteDomainPort {
  return {
    kind: 'config',
    targetType: 'aggregate',
    dryRun(args) {
      const { row } = guard(String(args.id ?? ''));
      const normalized = normalizeBudget((args.body ?? {}) as Record<string, unknown>);
      if (normalized.errors.length)
        return { ok: false, errors: normalized.errors.slice(0, 10).map(String) };
      return {
        ok: true,
        summary: '更新 AI 聚合的预算配置（改变网关预算拦截）',
        targetRevision: Number(row.revision ?? 0) || null,
        diff: { budget: normalized.value },
        targetName: String(row.name ?? ''),
      };
    },
    checkTarget: (targetId, expectedRevision) => guardCheck(guard, targetId, expectedRevision),
    async execute(args, targetId) {
      const result = deps.aggregates.aiBudgetUpdate(
        targetId,
        (args.body ?? {}) as Record<string, unknown>,
        args.expectedRevision,
      ) as {
        conflict?: boolean;
      };
      return { ok: !result?.conflict, conflict: result?.conflict === true };
    },
    domainAudit() {
      return {
        action: 'aggregate.ai_budget_update',
        targetType: 'aggregate',
        targetId: null,
        targetName: '聚合',
        detail: {},
      };
    },
  };
}

import { normalizeAiBudget } from '../../../shared/ai/budget-config.js';

function normalizeBudget(input: Record<string, unknown>) {
  return normalizeAiBudget(input.budget);
}

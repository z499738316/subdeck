/*
 * 订阅三能力（Phase 1 批次 3）：更新 / 启停 / 删除。
 * 只读本地登记表（裁决 6：不调引擎、不对账）；指纹只有 name / enabled（T12-06）；
 * 更新字段集合收窄到无害子集（T12-04）；引擎不可达归可重试（T13-05）。
 */
import { contentFingerprint, SUBSCRIPTION_FINGERPRINT_FIELDS } from './audit.js';
import { subscriptionRowOf } from './domain-rows.js';
import { notFoundTarget } from './domain-shared.js';
import type { ProposalDomainDeps } from './domain-types.js';
import type { DryRunResult, ExecOutcome, WriteDomainPort } from './executors.js';

type SqlRow = Record<string, unknown>;

/** 订阅指纹：只有本地登记的 name / enabled（管理员可配置字段）。 */
function subscriptionFingerprint(row: SqlRow): string {
  const picked: Record<string, unknown> = {};
  for (const field of SUBSCRIPTION_FINGERPRINT_FIELDS) picked[field] = row[field];
  return contentFingerprint(picked);
}

/** 更新字段的无害子集（T12-04；P1-2 与域 schema/契约同口径）：备注 / 标签。 */
const UPDATE_ALLOWED_FIELDS = new Set(['remark', 'tag']);

function subscriptionToggleDryRun(row: SqlRow, enabled: boolean): DryRunResult {
  return {
    ok: true,
    summary: enabled ? '启用该订阅（恢复参与聚合输出）' : '停用该订阅（聚合输出缺该成员）',
    targetFingerprint: subscriptionFingerprint(row),
    diff: { before: { enabled: Number(row.enabled) === 1 }, after: { enabled } },
    targetName: String(row.name ?? ''),
  };
}

function subscriptionDeleteDryRun(row: SqlRow): DryRunResult {
  return {
    ok: true,
    summary: '删除该订阅的本地登记（远端与引擎状态在下次对账时收敛）',
    targetFingerprint: subscriptionFingerprint(row),
    diff: { willDelete: { name: row.name, enabled: Number(row.enabled) === 1 } },
    targetName: String(row.name ?? ''),
  };
}

function subscriptionUpdateDryRun(row: SqlRow, args: Record<string, unknown>): DryRunResult {
  const input = (args.body ?? {}) as Record<string, unknown>;
  const keys = Object.keys(input);
  const illegal = keys.filter((key) => !UPDATE_ALLOWED_FIELDS.has(key));
  if (illegal.length)
    return { ok: false, errors: [`字段不可由提案修改：${illegal.slice(0, 6).join('、')}`] };
  return {
    ok: true,
    summary: keys.length ? `更新字段：${keys.slice(0, 8).join('、')}` : '无字段变化',
    targetFingerprint: subscriptionFingerprint(row),
    diff: { fields: keys },
    targetName: String(row.name ?? ''),
  };
}

function subscriptionDryRun(
  rowOf: (id: string) => Record<string, unknown> | null,
  kind: 'update' | 'toggle' | 'delete',
  args: Record<string, unknown>,
): DryRunResult {
  const row = rowOf(String(args.id ?? ''));
  if (!row) return notFoundTarget();
  if (kind === 'toggle') return subscriptionToggleDryRun(row, args.enabled === true);
  if (kind === 'delete') return subscriptionDeleteDryRun(row);
  return subscriptionUpdateDryRun(row, args);
}

export function subscriptionDomain(
  db: ProposalDomainDeps['db'],
  deps: ProposalDomainDeps,
  kind: 'update' | 'toggle' | 'delete',
): WriteDomainPort {
  const rowOf = (id: string): SqlRow | null => subscriptionRowOf(db, id);
  return {
    kind,
    targetType: 'subscription',
    dryRun: (args) => subscriptionDryRun(rowOf, kind, args),
    checkTarget(targetId, _expectedRevision, expectedFingerprint) {
      const row = targetId ? rowOf(targetId) : null;
      if (!row) return { ok: false, code: 'target_missing' };
      if (expectedFingerprint && subscriptionFingerprint(row) !== expectedFingerprint) {
        return { ok: false, code: 'target_changed' };
      }
      return { ok: true };
    },
    execute: (args, targetId) => executeSubscription(deps, kind, args, targetId),
    domainAudit(_toolName, outcome) {
      if (!outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: 'subscription',
        targetId: null,
        targetName: outcome.auditTargetName ?? '订阅',
        detail: outcome.auditDetail ?? {},
      };
    },
  };
}

async function executeSubscription(
  deps: ProposalDomainDeps,
  kind: 'update' | 'toggle' | 'delete',
  args: Record<string, unknown>,
  targetId: string | null,
): Promise<ExecOutcome> {
  const id = String(targetId ?? '');
  try {
    let result: Record<string, unknown> = {};
    if (kind === 'toggle')
      result = (await deps.subscriptions.setEnabled(id, args.enabled === true)) as Record<
        string,
        unknown
      >;
    else if (kind === 'delete')
      result = (await deps.subscriptions.remove(id)) as Record<string, unknown>;
    else
      result = (await deps.subscriptions.update(
        id,
        (args.body ?? {}) as Record<string, unknown>,
      )) as Record<string, unknown>;
    const audit = (result.audit ?? {}) as { enabled?: boolean; localOnly?: boolean };
    const warnings = (result.warnings ?? []) as string[];
    return {
      ok: true,
      engineSyncPending:
        kind !== 'delete'
          ? audit.localOnly === true ||
            result.engineSyncPending === true ||
            warnings.includes('engine_unavailable_local_only')
          : audit.localOnly === true,
      warnings,
      auditAction:
        kind === 'toggle'
          ? audit.enabled === true
            ? 'subscription.enable'
            : 'subscription.disable'
          : (
              { update: 'subscription.update', delete: 'subscription.delete' } as Record<
                string,
                string
              >
            )[kind],
      auditTargetName: String(
        (result.subscription as { name?: string } | undefined)?.name ?? '订阅',
      ),
      auditDetail: { enabled: audit.enabled ?? null },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (/不可用|unavailable|ENOTFOUND|ECONNREFUSED|timeout/i.test(message)) {
      return { ok: false, error: 'engine_unavailable' };
    }
    return { ok: false, error: message.slice(0, 200) };
  }
}

/*
 * 密钥限额 / 启停提案域（Phase 4 批 4，01 §4.9-j/k / 06-decision-02 三）：
 * - 两个非路由写提案工具（kind=config / toggle，elevated=1，标题动词由域给出）；
 * - dryRun 只读聚合 kind/name/hidden 与密钥预算/配额/启用列 + 复用服务层纯校验；
 * - execute 同步复核指纹后调用既有访问密钥 update / setEnabled 服务，丢弃服务返回值
 *   （不读取、不解密、不外传密钥名称 / 掩码 / 密文），域审计 detail 不含名称；
 * - 提案不提供直连执行入口，全程不出站、不触达上游。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { aggregateRowOf } from './domain-rows.js';
import type { DryRunResult, ExecOutcome, WriteDomainPort } from './executors.js';
import type { ProposalDomainDeps } from './domain-types.js';
import {
  BUDGET_RECOVERY_CLAUSE,
  BUDGET_WRITE_EXEC_MESSAGES,
  BUDGET_WRITE_REJECT,
  changeText,
  keyTargetName,
  safeTargetName,
} from './domain-budget-common.js';
import {
  deriveKeyLimits,
  failureDryRun,
  fieldLabelOf,
  keyDiffOf,
  keyFingerprintOf,
  keyLimitsViewOf,
  readKeyRowById,
  type KeyBudgetRow,
  type KeyLimitsView,
} from './domain-budget-key-view.js';
import { BUDGET_WRITE_TOOL_META } from '../tools/budget-write-schemas.js';

type AggregateRow = Record<string, unknown>;

interface LoadedAggregate {
  ok: true;
  row: AggregateRow;
  name: string;
  id: number;
}

interface LoadedTarget {
  ok: true;
  aggregate: LoadedAggregate;
  key: KeyBudgetRow;
}

interface FailedLoad {
  ok: false;
  message: string;
}

function loadAggregate(db: PlatformDatabase, aggregateId: unknown): LoadedAggregate | FailedLoad {
  const id = Number(aggregateId);
  if (!Number.isSafeInteger(id) || id < 1)
    return { ok: false, message: BUDGET_WRITE_REJECT.aggregateMissing };
  const row = aggregateRowOf(db, String(id));
  if (!row || Number(row.hidden) === 1) {
    return { ok: false, message: BUDGET_WRITE_REJECT.aggregateMissing };
  }
  if (String(row.kind) !== 'ai') return { ok: false, message: BUDGET_WRITE_REJECT.kindMismatch };
  return { ok: true, row, id, name: String(row.name ?? '') };
}

function loadTarget(
  db: PlatformDatabase,
  aggregateId: unknown,
  accessId: unknown,
): LoadedTarget | FailedLoad {
  const aggregate = loadAggregate(db, aggregateId);
  if (!aggregate.ok) return aggregate;
  const keyId = Number(accessId);
  if (!Number.isSafeInteger(keyId) || keyId < 1) {
    return { ok: false, message: BUDGET_WRITE_REJECT.keyMissing };
  }
  const key = readKeyRowById(db, keyId);
  if (!key || Number(key.aggregate_id) !== aggregate.id) {
    return { ok: false, message: BUDGET_WRITE_REJECT.keyMissing };
  }
  return { ok: true, aggregate, key };
}

function budgetActiveOf(view: KeyLimitsView): boolean {
  return (
    view.budgetEnabled &&
    [view.dailyTokens, view.monthlyTokens, view.dailyCost, view.monthlyCost].some(
      (value) => value !== null,
    )
  );
}

function limitsSummary(
  before: KeyLimitsView,
  after: KeyLimitsView,
  changes: Array<{ field: string; from: unknown; to: unknown }>,
): string {
  const parts = changes.map(
    (item) => `${fieldLabelOf(item.field)} ${changeText(item.from)}→${changeText(item.to)}`,
  );
  const firstEnable = !budgetActiveOf(before) && budgetActiveOf(after);
  const extra = firstEnable ? '；启用限额从 0 开始累计当前周期，不回算' : '';
  return `调整密钥限额：${parts.join(' / ')}；${BUDGET_RECOVERY_CLAUSE}${extra}`;
}

function aggregateNameOf(db: PlatformDatabase, aggregateId: number): string {
  const row = aggregateRowOf(db, String(aggregateId));
  return String(row?.name ?? '');
}

function checkKeyTarget(
  db: PlatformDatabase,
  targetId: string | null,
  expectedFingerprint: string | null,
): { ok: boolean; code?: string } {
  const keyId = Number(targetId);
  if (!Number.isSafeInteger(keyId) || keyId < 1) return { ok: false, code: 'target_missing' };
  const key = readKeyRowById(db, keyId);
  if (!key) return { ok: false, code: 'target_missing' };
  const aggregate = loadAggregate(db, key.aggregate_id);
  if (!aggregate.ok) {
    return {
      ok: false,
      code:
        aggregate.message === BUDGET_WRITE_REJECT.aggregateMissing
          ? 'target_missing'
          : 'target_changed',
    };
  }
  if (expectedFingerprint !== null && keyFingerprintOf(key) !== expectedFingerprint) {
    return { ok: false, code: 'target_changed' };
  }
  return { ok: true };
}

function keyServiceInput(body: unknown): Record<string, unknown> {
  const source = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  return {
    ...(source.budget !== undefined ? { budget: source.budget } : {}),
    ...(source.quota !== undefined ? { quota: source.quota } : {}),
  };
}

function executeKeyLimits(
  db: PlatformDatabase,
  deps: ProposalDomainDeps,
  args: Record<string, unknown>,
  targetId: string | null,
): ExecOutcome {
  const accessId = Number(args.accessId);
  if (!Number.isSafeInteger(accessId) || String(accessId) !== String(targetId)) {
    return { ok: false, message: BUDGET_WRITE_REJECT.keyMissing };
  }
  const target = loadTarget(db, args.aggregateId, accessId);
  if (!target.ok) return { ok: false, message: target.message };
  const expected = args.expectedFingerprint;
  if (typeof expected === 'string' && keyFingerprintOf(target.key) !== expected) {
    return { ok: false, conflict: true, message: BUDGET_WRITE_REJECT.targetChanged };
  }
  const derived = deriveKeyLimits(target.key, args.body);
  if (!derived.ok)
    return { ok: false, message: derived.errors?.[0] ?? BUDGET_WRITE_REJECT.budgetOrQuota };
  if (!derived.changes?.length) return { ok: false, message: BUDGET_WRITE_REJECT.noChange };
  if (!deps.accessKeys) return { ok: false, message: BUDGET_WRITE_EXEC_MESSAGES.keyLimitsFailed };
  try {
    deps.accessKeys.update(target.aggregate.id, accessId, keyServiceInput(args.body));
  } catch {
    return { ok: false, message: BUDGET_WRITE_EXEC_MESSAGES.keyLimitsFailed };
  }
  const groups = derived.changedGroups ?? [];
  const detail: Record<string, unknown> = {
    keyId: accessId,
    fields: groups,
    ...(groups.includes('budget') ? { budget: derived.budgetValue ?? null } : {}),
    ...(groups.includes('quota') ? { quota: derived.quotaValue } : {}),
  };
  return {
    ok: true,
    auditAction: 'aggregate.key_update',
    auditTargetId: target.aggregate.id,
    auditTargetName: keyTargetName(target.aggregate.name, accessId),
    auditDetail: detail,
  };
}

export function keyLimitsDomain(deps: ProposalDomainDeps, db: PlatformDatabase): WriteDomainPort {
  const meta = BUDGET_WRITE_TOOL_META.update_aggregate_key_limits;
  return {
    kind: meta.kind,
    targetType: 'aggregate',
    titleVerb: meta.titleVerb,
    dryRun(args): DryRunResult {
      const target = loadTarget(db, args.aggregateId, args.accessId);
      if (!target.ok) return failureDryRun(target.message);
      const derived = deriveKeyLimits(target.key, args.body);
      if (!derived.ok) {
        const message = derived.errors?.[0] ?? BUDGET_WRITE_REJECT.budgetOrQuota;
        return failureDryRun(message);
      }
      if (!derived.changes?.length) return failureDryRun(BUDGET_WRITE_REJECT.noChange);
      const before = derived.before as KeyLimitsView;
      const after = derived.after as KeyLimitsView;
      return {
        ok: true,
        summary: limitsSummary(before, after, derived.changes),
        targetRevision: null,
        targetFingerprint: keyFingerprintOf(target.key),
        targetId: Number(args.accessId),
        targetName: keyTargetName(target.aggregate.name, Number(args.accessId)),
        diff: keyDiffOf(before, after, derived.changes),
      };
    },
    checkTarget: (targetId, _expectedRevision, expectedFingerprint) =>
      checkKeyTarget(db, targetId, expectedFingerprint),
    execute: (args, targetId) => executeKeyLimits(db, deps, args, targetId),
    domainAudit(_toolName, outcome) {
      if (!outcome.ok || !outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: 'aggregate',
        targetId: outcome.auditTargetId ?? null,
        targetName: outcome.auditTargetName ?? '聚合',
        detail: outcome.auditDetail ?? {},
      };
    },
    confirmArgs: (row) => ({
      expectedRevision: row.target_revision,
      expectedFingerprint: row.target_fingerprint,
    }),
  };
}

function remainingEnabledKeys(db: PlatformDatabase, aggregateId: number, keyId: number): number {
  const row = db
    .prepare(
      'SELECT COUNT(*) AS n FROM aggregate_access_keys WHERE aggregate_id = ? AND enabled = 1 AND id <> ?',
    )
    .get(aggregateId, keyId) as { n?: unknown };
  const parsed = Number(row?.n);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function toggleSummary(db: PlatformDatabase, target: LoadedTarget, enabled: boolean): string {
  if (!enabled) {
    const remaining = remainingEnabledKeys(db, target.aggregate.id, Number(target.key.id));
    const zero = remaining === 0 ? '；停用后该聚合将无可用密钥，全部客户端将被拒绝' : '';
    return `停用后该密钥立即不可用；该聚合剩余可用密钥 ${remaining} 把${zero}；不轮换、不删除密钥；${BUDGET_RECOVERY_CLAUSE}`;
  }
  return `启用后该密钥立即恢复可用；不轮换、不删除密钥；${BUDGET_RECOVERY_CLAUSE}`;
}

function executeToggle(
  db: PlatformDatabase,
  deps: ProposalDomainDeps,
  args: Record<string, unknown>,
  targetId: string | null,
): ExecOutcome {
  const accessId = Number(args.accessId);
  if (!Number.isSafeInteger(accessId) || String(accessId) !== String(targetId)) {
    return { ok: false, message: BUDGET_WRITE_REJECT.keyMissing };
  }
  const target = loadTarget(db, args.aggregateId, accessId);
  if (!target.ok) return { ok: false, message: target.message };
  const expected = args.expectedFingerprint;
  if (typeof expected === 'string' && keyFingerprintOf(target.key) !== expected) {
    return { ok: false, conflict: true, message: BUDGET_WRITE_REJECT.targetChanged };
  }
  const enabled = args.enabled === true;
  if ((Number(target.key.enabled) === 1) === enabled) {
    return { ok: false, conflict: true, message: BUDGET_WRITE_REJECT.noChange };
  }
  if (!deps.accessKeys) return { ok: false, message: BUDGET_WRITE_EXEC_MESSAGES.keyToggleFailed };
  try {
    deps.accessKeys.setEnabled(target.aggregate.id, accessId, enabled);
  } catch {
    return { ok: false, message: BUDGET_WRITE_EXEC_MESSAGES.keyToggleFailed };
  }
  return {
    ok: true,
    auditAction: enabled ? 'aggregate.key_enable' : 'aggregate.key_disable',
    auditTargetId: target.aggregate.id,
    auditTargetName: keyTargetName(target.aggregate.name, accessId),
    auditDetail: { keyId: accessId, enabled },
  };
}

export function toggleKeyDomain(deps: ProposalDomainDeps, db: PlatformDatabase): WriteDomainPort {
  const meta = BUDGET_WRITE_TOOL_META.toggle_aggregate_key;
  return {
    kind: meta.kind,
    targetType: 'aggregate',
    titleVerb: meta.titleVerb,
    dryRun(args): DryRunResult {
      const target = loadTarget(db, args.aggregateId, args.accessId);
      if (!target.ok) return failureDryRun(target.message);
      const enabled = args.enabled === true;
      const before = Number(target.key.enabled) === 1;
      if (before === enabled) return failureDryRun(BUDGET_WRITE_REJECT.noChange);
      return {
        ok: true,
        summary: toggleSummary(db, target, enabled),
        targetRevision: null,
        targetFingerprint: keyFingerprintOf(target.key),
        targetId: Number(args.accessId),
        targetName: keyTargetName(target.aggregate.name, Number(args.accessId)),
        diff: { before: { enabled: before }, after: { enabled } },
      };
    },
    checkTarget: (targetId, _expectedRevision, expectedFingerprint) =>
      checkKeyTarget(db, targetId, expectedFingerprint),
    execute: (args, targetId) => executeToggle(db, deps, args, targetId),
    domainAudit(_toolName, outcome) {
      if (!outcome.ok || !outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: 'aggregate',
        targetId: outcome.auditTargetId ?? null,
        targetName: outcome.auditTargetName ?? '聚合',
        detail: outcome.auditDetail ?? {},
      };
    },
    confirmArgs: (row) => ({
      expectedRevision: row.target_revision,
      expectedFingerprint: row.target_fingerprint,
    }),
  };
}

export { keyLimitsViewOf, safeTargetName, aggregateNameOf };

/*
 * 工作台角色预算更新提案域（Phase 4 批 4，01 §4.9-j/k / 06-decision-02 四）：
 * - budget_policy 仅改 dailyTokens / monthlyTokens 两键（清除 = 删除键），保留既有四维与
 *   未知键；非法 JSON 拒绝不覆盖；revision CAS + 指纹复核（revision + 两键归一值）；
 * - 事务内重读并在 WHERE revision=? 更新；revision+1、updated_at 更新；域审计动作 ai.agent.budget_update（targetType ai_agent，detail 标量白名单）；
 * - 已停用角色允许配置 / 清除（仅影响重新启用后的新运行）。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { isPlainObject } from '../../../shared/object.js';
import { contentFingerprint } from './audit.js';
import type { DryRunResult, ExecOutcome, WriteDomainPort } from './executors.js';
import type { ProposalDomainDeps } from './domain-types.js';
import {
  BUDGET_RECOVERY_CLAUSE,
  BUDGET_WRITE_EXEC_MESSAGES,
  BUDGET_WRITE_REJECT,
  changeText,
  safeTargetName,
} from './domain-budget-common.js';
import { failureDryRun } from './domain-budget-key-view.js';
import { BUDGET_WRITE_TOOL_META } from '../tools/budget-write-schemas.js';
import {
  AGENT_BUDGET_TOKEN_MAX,
  parseAgentBudgetPolicy,
  readAgentBudgetUsage,
} from '../runtime/agent-budget.js';

interface RoleRow {
  id: number;
  name: string;
  enabled: number;
  budget_policy: string;
  revision: number;
}

interface RoleView {
  dailyTokens: number | null;
  monthlyTokens: number | null;
}

interface RoleDerived {
  ok: boolean;
  errors?: string[];
  rawBefore?: Record<string, unknown>;
  rawAfter?: Record<string, unknown>;
  before?: RoleView;
  after?: RoleView;
  changed?: boolean;
}

function readRoleRow(db: PlatformDatabase, agentId: number): RoleRow | null {
  const row = db
    .prepare(
      'SELECT id, name, enabled, budget_policy, revision FROM ai_workbench_agents WHERE id = ?',
    )
    .get(agentId) as RoleRow | undefined;
  return row ?? null;
}

function rawPolicyOf(text: unknown): Record<string, unknown> | null {
  if (text === null || text === undefined) return {};
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function validLimit(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return null;
  if (value < 0 || value > AGENT_BUDGET_TOKEN_MAX) return null;
  return value;
}

function viewOfRaw(raw: Record<string, unknown>): RoleView {
  return { dailyTokens: validLimit(raw.dailyTokens), monthlyTokens: validLimit(raw.monthlyTokens) };
}

interface BodyInput {
  daily?: number;
  monthly?: number;
  clearDaily?: boolean;
  clearMonthly?: boolean;
}

function readBody(body: unknown): BodyInput | null {
  if (!isPlainObject(body))
    return { daily: undefined, monthly: undefined, clearDaily: undefined, clearMonthly: undefined };
  const dailyRaw = body.dailyTokens;
  const monthlyRaw = body.monthlyTokens;
  const clearDaily = body.clearDaily === true;
  const clearMonthly = body.clearMonthly === true;
  return {
    ...(dailyRaw !== undefined ? { daily: dailyRaw as number } : {}),
    ...(monthlyRaw !== undefined ? { monthly: monthlyRaw as number } : {}),
    ...(clearDaily ? { clearDaily: true } : {}),
    ...(clearMonthly ? { clearMonthly: true } : {}),
  };
}

function bodyErrors(body: unknown): { raw: Record<string, unknown>; errors: string[] } {
  if (!isPlainObject(body)) return { raw: {}, errors: [BUDGET_WRITE_REJECT.roleAtLeastOne] };
  const errors: string[] = [];
  const keys = ['dailyTokens', 'monthlyTokens', 'clearDaily', 'clearMonthly'];
  if (!keys.some((key) => Object.hasOwn(body, key) && body[key] !== undefined)) {
    errors.push(BUDGET_WRITE_REJECT.roleAtLeastOne);
  }
  for (const key of ['dailyTokens', 'monthlyTokens']) {
    if (!Object.hasOwn(body, key) || body[key] === undefined) continue;
    const value = body[key];
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > AGENT_BUDGET_TOKEN_MAX
    ) {
      errors.push(BUDGET_WRITE_REJECT.roleLimitInvalid);
    }
  }
  if (body.clearDaily !== undefined && typeof body.clearDaily !== 'boolean') {
    errors.push(BUDGET_WRITE_REJECT.roleAtLeastOne);
  }
  if (body.clearMonthly !== undefined && typeof body.clearMonthly !== 'boolean') {
    errors.push(BUDGET_WRITE_REJECT.roleAtLeastOne);
  }
  if (
    (body.dailyTokens !== undefined && body.clearDaily === true) ||
    (body.monthlyTokens !== undefined && body.clearMonthly === true)
  ) {
    errors.push(BUDGET_WRITE_REJECT.roleConflict);
  }
  return { raw: body, errors: [...new Set(errors)] };
}

function applyChanges(raw: Record<string, unknown>, input: BodyInput): Record<string, unknown> {
  const next: Record<string, unknown> = { ...raw };
  if (input.clearDaily === true) delete next.dailyTokens;
  else if (input.daily !== undefined) next.dailyTokens = input.daily;
  if (input.clearMonthly === true) delete next.monthlyTokens;
  else if (input.monthly !== undefined) next.monthlyTokens = input.monthly;
  return next;
}

function deriveRoleChange(policyText: unknown, body: unknown): RoleDerived {
  const rawBefore = rawPolicyOf(policyText);
  if (!rawBefore) return { ok: false, errors: [BUDGET_WRITE_REJECT.roleBadJson] };
  const checked = bodyErrors(body);
  if (checked.errors.length) return { ok: false, errors: checked.errors };
  const input = readBody(body);
  if (!input) return { ok: false, errors: [BUDGET_WRITE_REJECT.roleAtLeastOne] };
  const rawAfter = applyChanges(rawBefore, input);
  const before = viewOfRaw(rawBefore);
  const after = viewOfRaw(rawAfter);
  const changed =
    before.dailyTokens !== after.dailyTokens || before.monthlyTokens !== after.monthlyTokens;
  return {
    ok: true,
    rawBefore,
    rawAfter,
    before,
    after,
    changed: changed || rawPolicyChanged(rawBefore, rawAfter),
  };
}

function rawPolicyChanged(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): boolean {
  return contentFingerprint(before) !== contentFingerprint(after);
}

function roleFingerprint(row: RoleRow): string {
  const limits = parseAgentBudgetPolicy(row.budget_policy);
  return contentFingerprint({
    revision: Number(row.revision) || 0,
    dailyTokens: limits.dailyTokens,
    monthlyTokens: limits.monthlyTokens,
  });
}

function summaryOf(before: RoleView, after: RoleView, disabled: boolean): string {
  const base = `调整角色预算：日上限 ${changeText(before.dailyTokens)}→${changeText(after.dailyTokens)} / 月上限 ${changeText(before.monthlyTokens)}→${changeText(after.monthlyTokens)}；只影响之后的新运行，在途运行不受影响；${BUDGET_RECOVERY_CLAUSE}`;
  return disabled ? `${base}；角色已停用，预算在重新启用后生效` : base;
}

function roleDryRun(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): DryRunResult {
  const agentId = Number(args.agentId);
  if (!Number.isSafeInteger(agentId) || agentId < 1)
    return failureDryRun(BUDGET_WRITE_REJECT.roleMissing);
  const row = readRoleRow(db, agentId);
  if (!row) return failureDryRun(BUDGET_WRITE_REJECT.roleMissing);
  const derived = deriveRoleChange(row.budget_policy, args.body);
  if (!derived.ok) return failureDryRun(derived.errors?.[0] ?? BUDGET_WRITE_REJECT.roleBadJson);
  if (!derived.changed) return failureDryRun(BUDGET_WRITE_REJECT.noChange);
  const usage = readAgentBudgetUsage(db, agentId, now);
  return {
    ok: true,
    summary: summaryOf(
      derived.before as RoleView,
      derived.after as RoleView,
      Number(row.enabled) !== 1,
    ),
    targetRevision: Number(row.revision) || null,
    targetFingerprint: roleFingerprint(row),
    targetId: agentId,
    targetName: safeTargetName(row.name),
    diff: {
      before: derived.before,
      after: derived.after,
      current: { dayUsedTokens: usage.dayUsed, monthUsedTokens: usage.monthUsed },
    },
  };
}

function roleCheckTarget(
  db: PlatformDatabase,
  targetId: string | null,
  expectedRevision: number | null,
  expectedFingerprint: string | null,
): { ok: boolean; code?: string } {
  const agentId = Number(targetId);
  if (!Number.isSafeInteger(agentId) || agentId < 1) return { ok: false, code: 'target_missing' };
  const row = readRoleRow(db, agentId);
  if (!row) return { ok: false, code: 'target_missing' };
  if (expectedRevision !== null && Number(row.revision) !== Number(expectedRevision)) {
    return { ok: false, code: 'target_changed' };
  }
  if (expectedFingerprint !== null && roleFingerprint(row) !== expectedFingerprint) {
    return { ok: false, code: 'target_changed' };
  }
  return { ok: true };
}

interface UpdateResult {
  ok: boolean;
  conflict?: boolean;
  message?: string;
  dailyTokens?: number | null;
  monthlyTokens?: number | null;
}

interface TxCheckOk {
  ok: true;
  derived: RoleDerived;
}

interface TxFailure {
  ok: false;
  conflict?: boolean;
  message?: string;
}

function txCheck(
  db: PlatformDatabase,
  agentId: number,
  body: unknown,
  expectedRevision: unknown,
  expectedFingerprint: unknown,
): TxCheckOk | TxFailure {
  const row = readRoleRow(db, agentId);
  if (!row) return { ok: false, message: BUDGET_WRITE_REJECT.roleMissing };
  if (typeof expectedRevision !== 'number' || Number(row.revision) !== expectedRevision) {
    return { ok: false, conflict: true, message: BUDGET_WRITE_REJECT.targetChanged };
  }
  if (typeof expectedFingerprint === 'string' && roleFingerprint(row) !== expectedFingerprint) {
    return { ok: false, conflict: true, message: BUDGET_WRITE_REJECT.targetChanged };
  }
  const derived = deriveRoleChange(row.budget_policy, body);
  if (!derived.ok) {
    return { ok: false, message: derived.errors?.[0] ?? BUDGET_WRITE_REJECT.roleBadJson };
  }
  if (!derived.changed) return { ok: false, message: BUDGET_WRITE_REJECT.noChange };
  return { ok: true, derived };
}

function updateRoleBudgetTx(
  db: PlatformDatabase,
  agentId: number,
  body: unknown,
  expectedRevision: unknown,
  expectedFingerprint: unknown,
  now: number,
): UpdateResult {
  db.exec('BEGIN IMMEDIATE');
  try {
    const checked = txCheck(db, agentId, body, expectedRevision, expectedFingerprint);
    if (!checked.ok) {
      db.exec('ROLLBACK');
      return checked;
    }
    const revision = Number(expectedRevision);
    const result = db
      .prepare(
        `UPDATE ai_workbench_agents
            SET budget_policy = ?, revision = revision + 1, updated_at = ?
          WHERE id = ? AND revision = ?`,
      )
      .run(JSON.stringify(checked.derived.rawAfter), now, agentId, revision) as {
      changes?: number | bigint;
    };
    const changes =
      typeof result.changes === 'bigint' ? Number(result.changes) : Number(result.changes ?? 0);
    if (changes !== 1) {
      db.exec('ROLLBACK');
      return { ok: false, conflict: true, message: BUDGET_WRITE_REJECT.targetChanged };
    }
    db.exec('COMMIT');
    return {
      ok: true,
      dailyTokens: checked.derived.after?.dailyTokens ?? null,
      monthlyTokens: checked.derived.after?.monthlyTokens ?? null,
    };
  } catch {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 事务可能已回滚 */
    }
    return { ok: false, message: BUDGET_WRITE_EXEC_MESSAGES.roleBudgetFailed };
  }
}

function executeRoleBudget(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  targetId: string | null,
  now: number,
): ExecOutcome {
  const agentId = Number(targetId);
  if (!Number.isSafeInteger(agentId) || agentId < 1 || Number(args.agentId) !== agentId) {
    return { ok: false, message: BUDGET_WRITE_REJECT.roleMissing };
  }
  const row = readRoleRow(db, agentId);
  if (!row) return { ok: false, message: BUDGET_WRITE_REJECT.roleMissing };
  const updated = updateRoleBudgetTx(
    db,
    agentId,
    args.body,
    args.expectedRevision,
    args.expectedFingerprint,
    now,
  );
  if (!updated.ok) {
    return {
      ok: false,
      ...(updated.conflict ? { conflict: true } : {}),
      message: updated.message ?? BUDGET_WRITE_EXEC_MESSAGES.roleBudgetFailed,
    };
  }
  return {
    ok: true,
    auditAction: 'ai.agent.budget_update',
    auditTargetId: agentId,
    auditTargetName: safeTargetName(row.name),
    auditDetail: {
      agentId,
      dailyTokens: updated.dailyTokens ?? null,
      monthlyTokens: updated.monthlyTokens ?? null,
    },
  };
}

export function roleBudgetDomain(
  deps: ProposalDomainDeps,
  db: PlatformDatabase,
  now: () => number,
): WriteDomainPort {
  void deps;
  const meta = BUDGET_WRITE_TOOL_META.update_role_budget;
  return {
    kind: meta.kind,
    targetType: 'ai_agent',
    titleVerb: meta.titleVerb,
    dryRun: (args) => roleDryRun(db, args, now()),
    checkTarget: (targetId, expectedRevision, expectedFingerprint) =>
      roleCheckTarget(db, targetId, expectedRevision, expectedFingerprint),
    execute: (args, targetId) => executeRoleBudget(db, args, targetId, now()),
    domainAudit(_toolName, outcome) {
      if (!outcome.ok || !outcome.auditAction) return null;
      return {
        action: outcome.auditAction,
        targetType: 'ai_agent',
        targetId: outcome.auditTargetId ?? null,
        targetName: outcome.auditTargetName ?? '角色',
        detail: outcome.auditDetail ?? {},
      };
    },
    confirmArgs: (row) => ({
      expectedRevision: row.target_revision,
      expectedFingerprint: row.target_fingerprint,
    }),
  };
}

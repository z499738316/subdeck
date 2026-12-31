/*
 * AI 聚合路由调整提案域（Phase 4 批 4，01 §4.9-j/k / 06-decision-02 三 / R-26..R-36）：
 * - checkTarget 比对聚合 revision 与路由指纹；execute 同步复核后仅提交 mode / targets
 *   给既有聚合 update 服务（保留预算 / 访问密钥 / slug / 旧键 / 启停），不触达上游；
 * - 域审计 detail 不含 slug；对象名与字符串叶子经 safe 清洗。
 */
import type { PlatformDatabase } from '../../../types/db.js';
import { isAggregateExpired } from '../../../shared/aggregate-expiry.js';
import { isPlainObject } from '../../../shared/object.js';
import type { DryRunResult, ExecOutcome, WriteDomainPort } from './executors.js';
import type { ProposalDomainDeps } from './domain-types.js';
import {
  BUDGET_WRITE_EXEC_MESSAGES,
  BUDGET_WRITE_REJECT,
  safeTargetName,
} from './domain-budget-common.js';
import { failureDryRun } from './domain-budget-key-view.js';
import { BUDGET_WRITE_TOOL_META } from '../tools/budget-write-schemas.js';
import {
  buildRouteDiff,
  loadRoutingAggregate,
  lookupResource,
  normalizeRouting,
  routingFingerprint,
  routingState,
  routingSummary,
  warningNotesOf,
} from './domain-budget-routing-view.js';

function routingDryRun(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  now: number,
): DryRunResult {
  const loaded = loadRoutingAggregate(db, args.aggregateId);
  if (typeof loaded === 'string') return failureDryRun(loaded);
  if (isAggregateExpired(loaded.expiresAt, now)) {
    return failureDryRun(BUDGET_WRITE_REJECT.aggregateExpired);
  }
  const body = isPlainObject(args.body) ? args.body : {};
  if (!Array.isArray(body.targets) || body.targets.length === 0) {
    return failureDryRun(BUDGET_WRITE_REJECT.routingEmpty);
  }
  if (body.targets.length > 100) return failureDryRun(BUDGET_WRITE_REJECT.routingTooMany);
  const lookup = lookupResource(db);
  const before = routingState(loaded.config, lookup);
  if (before.targets.length > 100) return failureDryRun(BUDGET_WRITE_REJECT.routingTooMany);
  const normalized = normalizeRouting(loaded.config, body, lookup);
  if (normalized.errors.length > 0) {
    return {
      ok: false,
      errors: normalized.errors.slice(0, 3).map((item) => String(item).slice(0, 200)),
    };
  }
  const after = { mode: normalized.mode, targets: normalized.targets };
  const parts = buildRouteDiff(before, after);
  if (
    before.mode === after.mode &&
    parts.addedTotal === 0 &&
    parts.removedTotal === 0 &&
    parts.changedTotal === 0
  ) {
    return failureDryRun(BUDGET_WRITE_REJECT.noChange);
  }
  const notes = warningNotesOf(normalized.warnings);
  return {
    ok: true,
    summary: routingSummary(before, after, parts, notes, lookup),
    targetRevision: loaded.revision || null,
    targetFingerprint: routingFingerprint(before),
    targetId: loaded.id,
    targetName: safeTargetName(loaded.name),
    diff: parts.diff,
  };
}

function routingCheckTarget(
  db: PlatformDatabase,
  targetId: string | null,
  expectedRevision: number | null,
  expectedFingerprint: string | null,
): { ok: boolean; code?: string } {
  const loaded = loadRoutingAggregate(db, targetId);
  if (typeof loaded === 'string') {
    return {
      ok: false,
      code: loaded === BUDGET_WRITE_REJECT.aggregateMissing ? 'target_missing' : 'target_changed',
    };
  }
  if (expectedRevision !== null && loaded.revision !== Number(expectedRevision)) {
    return { ok: false, code: 'target_changed' };
  }
  if (expectedFingerprint !== null) {
    const current = routingState(loaded.config, lookupResource(db));
    if (routingFingerprint(current) !== expectedFingerprint)
      return { ok: false, code: 'target_changed' };
  }
  return { ok: true };
}

async function executeRouting(
  db: PlatformDatabase,
  deps: ProposalDomainDeps,
  args: Record<string, unknown>,
  targetId: string | null,
  now: number,
): Promise<ExecOutcome> {
  const id = Number(targetId);
  if (!Number.isSafeInteger(id) || id < 1 || Number(args.aggregateId) !== id) {
    return { ok: false, message: BUDGET_WRITE_REJECT.aggregateMissing };
  }
  const loaded = loadRoutingAggregate(db, id);
  if (typeof loaded === 'string') return { ok: false, message: loaded };
  if (isAggregateExpired(loaded.expiresAt, now)) {
    return { ok: false, message: BUDGET_WRITE_REJECT.aggregateExpired };
  }
  const lookup = lookupResource(db);
  const current = routingState(loaded.config, lookup);
  const expectedRevision = args.expectedRevision;
  const expectedFingerprint = args.expectedFingerprint;
  const revisionMismatch =
    typeof expectedRevision === 'number' && expectedRevision !== loaded.revision;
  const fingerprintMismatch =
    typeof expectedFingerprint === 'string' && expectedFingerprint !== routingFingerprint(current);
  if (revisionMismatch || fingerprintMismatch) {
    return { ok: false, conflict: true, message: BUDGET_WRITE_REJECT.targetChanged };
  }
  const body = isPlainObject(args.body) ? args.body : {};
  if (!Array.isArray(body.targets)) return { ok: false, message: BUDGET_WRITE_REJECT.routingEmpty };
  if (!deps.aggregates.update)
    return { ok: false, message: BUDGET_WRITE_EXEC_MESSAGES.routingFailed };
  try {
    const result = (await deps.aggregates.update(
      id,
      { mode: body.mode, targets: body.targets },
      expectedRevision,
    )) as { conflict?: boolean } | undefined;
    if (result?.conflict === true) {
      return { ok: false, conflict: true, message: BUDGET_WRITE_REJECT.targetChanged };
    }
  } catch {
    return { ok: false, message: BUDGET_WRITE_EXEC_MESSAGES.routingFailed };
  }
  return {
    ok: true,
    auditAction: 'aggregate.update',
    auditTargetId: id,
    auditTargetName: safeTargetName(loaded.name),
    auditDetail: {
      fields: ['mode', 'targets'],
      mode: String(body.mode ?? ''),
      targetCount: Array.isArray(body.targets) ? body.targets.length : 0,
    },
  };
}

export function routingDomain(
  deps: ProposalDomainDeps,
  db: PlatformDatabase,
  now: () => number,
): WriteDomainPort {
  const meta = BUDGET_WRITE_TOOL_META.update_aggregate_routing;
  return {
    kind: meta.kind,
    targetType: 'aggregate',
    titleVerb: meta.titleVerb,
    dryRun: (args) => routingDryRun(db, args, now()),
    checkTarget: (targetId, expectedRevision, expectedFingerprint) =>
      routingCheckTarget(db, targetId, expectedRevision, expectedFingerprint),
    execute: (args, targetId) => executeRouting(db, deps, args, targetId, now()),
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

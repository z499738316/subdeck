/*
 * 计划步骤执行前重校验（Phase 4 批 6，R-18…R-21 / AC-12 ②）：
 * - 仅在执行链内（单步 approve 与整体确认共用的同一路径）调用，位置在能力复核之后、域 dryRun 之前；
 * - 引用步骤：来源 = 同计划前序 completed 步骤的服务端回写 target_id（正整数），否则 failed(target_missing)；
 *   解析值替换记号后必须重走同一 `validateWriteArgs` + 路径形状 + 保真检查 + 域 dryRun（由调用方继续）；
 * - 非引用步骤：按步骤工具 schema 重跑同一 `validateWriteArgs` + 路径形状 + 保真检查；
 * - 未知键 / 非法类型 / 原型键 / 非法引用槽位 / 敏感残留一律失败关闭零执行；
 * - 不修改落库 payload、不回显解析值。
 */
import { CREDENTIAL_PATTERN } from '../knowledge/builder.js';
import { hasSensitiveResidue, sanitizeValue } from '../../../shared/version-redaction.js';
import { stableStringify } from '../proposals/audit.js';
import { validateWriteArgs } from '../tools/dispatcher.js';
import { assertPathShape, isPlainArgs } from '../tools/validate.js';
import {
  FAILURE_PAYLOAD_SANITIZED,
  FAILURE_TARGET_MISSING,
  FAILURE_VALIDATION,
} from '../proposals/state.js';
import type { ProposalRow } from '../proposals/state.js';
import type { FinishFailureInput } from '../proposals/proposal-fail.js';
import type { PlatformDatabase } from '../../../types/db.js';
import { PLAN_MESSAGES, PLAN_REF_SLOTS } from './constants.js';
import { planPositionOf, refStepOfRow } from './plan-model.js';

export type PlanStepPrepareResult =
  { ok: true; args: Record<string, unknown> } | { ok: false; failure: FinishFailureInput };

function hasFidelityViolation(args: Record<string, unknown>): boolean {
  const serialized = stableStringify(args);
  if (CREDENTIAL_PATTERN.test(serialized)) return true;
  if (hasSensitiveResidue(serialized)) return true;
  return stableStringify(sanitizeValue(args)) !== serialized;
}

function tokenAtPath(args: Record<string, unknown>, path: string): Record<string, unknown> | null {
  let cursor: unknown = args;
  for (const segment of path.split('.')) {
    if (segment === '' || !isPlainArgs(cursor)) return null;
    cursor = cursor[segment];
  }
  return isPlainArgs(cursor) ? cursor : null;
}

function replacePathValue(
  root: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const segments = path.split('.');
  const clone: Record<string, unknown> = { ...root };
  let target: Record<string, unknown> = clone;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    const next = target[segment];
    const nextClone = isPlainArgs(next) ? { ...next } : {};
    target[segment] = nextClone;
    target = nextClone;
  }
  target[segments[segments.length - 1]] = value;
  return clone;
}

const POSITIVE_INT_PATTERN = /^[1-9][0-9]{0,11}$/;

function precheckFailure(): FinishFailureInput {
  return {
    failureKind: FAILURE_VALIDATION,
    retryable: false,
    message: PLAN_MESSAGES.precheckFailed,
  };
}

function targetMissingFailure(): FinishFailureInput {
  return {
    failureKind: FAILURE_TARGET_MISSING,
    retryable: false,
    message: PLAN_MESSAGES.targetMissing,
  };
}

function parseResolvedTarget(rawTarget: unknown): number | null {
  if (typeof rawTarget !== 'string' || !POSITIVE_INT_PATTERN.test(rawTarget)) return null;
  const value = Number(rawTarget);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

/**
 * B-01 / F-1 / F-2：解析来源 target_id 的存在性 + 同计划服务端回写溯源校验。
 * - 事件须存在于 status_page_events；
 * - 须有来源步骤执行成功时 writeDomainAudit 写入的追溯行：
 *   action='status_event.create' ∧ target_type='status_event' ∧ target_id=解析值 ∧
 *   request_id='proposal-<来源步骤提案 id>'（参数化，不引入新表/列/迁移）。
 * 任一不符 → target_missing（零写入、不回显解析值）。
 */
function sourceTargetProvenanceOk(
  db: PlatformDatabase,
  sourceProposalId: number,
  eventId: number,
): boolean {
  const event = db
    .prepare('SELECT 1 AS ok FROM status_page_events WHERE id = ? LIMIT 1')
    .get(eventId);
  if (!event) return false;
  const provenance = db
    .prepare(
      "SELECT 1 AS ok FROM audit_logs WHERE action = 'status_event.create' AND target_type = 'status_event' AND target_id = ? AND request_id = ? LIMIT 1",
    )
    .get(eventId, `proposal-${sourceProposalId}`);
  return Boolean(provenance);
}

function resolveRefArgs(
  db: PlatformDatabase,
  row: ProposalRow,
  args: Record<string, unknown>,
): { ok: true; args: Record<string, unknown> } | { ok: false; failure: FinishFailureInput } {
  const position = planPositionOf(db, row);
  if (!position) return { ok: false, failure: precheckFailure() };
  const refStep = refStepOfRow(row);
  if (refStep === null) return { ok: true, args };
  const slot = PLAN_REF_SLOTS.find((item) => item.tool === row.tool_name);
  if (!slot) return { ok: false, failure: precheckFailure() };
  // 引用只能指向前序步骤（refStep 1-based，position.index 当前步骤 0-based）。
  if (refStep - 1 >= position.index) return { ok: false, failure: targetMissingFailure() };
  const source = position.group.steps[refStep - 1];
  if (!source || source.status !== 'completed' || !slot.sources.includes(source.tool_name)) {
    return { ok: false, failure: targetMissingFailure() };
  }
  const resolvedValue = parseResolvedTarget(source.target_id);
  if (resolvedValue === null) return { ok: false, failure: targetMissingFailure() };
  if (!sourceTargetProvenanceOk(db, source.id, resolvedValue)) {
    return { ok: false, failure: targetMissingFailure() };
  }
  const token = tokenAtPath(args, slot.path);
  if (!token || Object.keys(token).length !== 1 || token.$step !== refStep) {
    return { ok: false, failure: precheckFailure() };
  }
  return { ok: true, args: replacePathValue(args, slot.path, resolvedValue) };
}

/** 执行前重解析 + 同源校验 + 保真复检（返回替换解析值后的入参；不写库）。 */
export function preparePlanStepArgs(
  db: PlatformDatabase,
  row: ProposalRow,
  inputSchemaJson: string,
  args: Record<string, unknown>,
): PlanStepPrepareResult {
  let resolved:
    { ok: true; args: Record<string, unknown> } | { ok: false; failure: FinishFailureInput };
  try {
    resolved = resolveRefArgs(db, row, args);
  } catch {
    return {
      ok: false,
      failure: {
        failureKind: FAILURE_VALIDATION,
        retryable: false,
        message: PLAN_MESSAGES.precheckFailed,
      },
    };
  }
  if (!resolved.ok) return resolved;
  let normalized: Record<string, unknown>;
  try {
    normalized = validateWriteArgs(inputSchemaJson, resolved.args, row.path, row.tool_name);
    assertPathShape(row.path, normalized);
  } catch {
    return {
      ok: false,
      failure: {
        failureKind: FAILURE_VALIDATION,
        retryable: false,
        message: PLAN_MESSAGES.precheckFailed,
      },
    };
  }
  if (hasFidelityViolation(resolved.args)) {
    return {
      ok: false,
      failure: {
        failureKind: FAILURE_PAYLOAD_SANITIZED,
        retryable: false,
        message: PLAN_MESSAGES.payloadSanitized,
      },
    };
  }
  return { ok: true, args: normalized };
}

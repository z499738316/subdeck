/*
 * 产出域端口的 dryRun / execute 动作实现（Phase 3 批次 1）：
 * dryRun 同一服务层校验 + 脱敏保真断言（零副作用）；execute 同一业务写方法（原子单语句）；
 * 服务方法不写审计（审计信息随 outcome 由执行链补写，恰一条）。
 */
import { stableStringify } from '../proposals/audit.js';
import type { DryRunResult, ExecOutcome } from '../proposals/executors.js';
import { OUTPUT_AUDIT_ACTIONS, outputAuditDetail } from './audit.js';
import {
  getOutputRow,
  insertOutput,
  OutputUniqueTitleError,
  setOutputEnabled,
  updateOutput,
  removeOutput,
  type OutputRow,
} from './store.js';
import {
  businessView,
  changedOutputFields,
  outputDiff,
  outputFingerprint,
  rowToBusiness,
  validationErrorOf,
  validationFailure,
} from './domain-shared.js';
import {
  assertOutputFidelity,
  outputDisplayName,
  validateOutputBody,
  type NormalizedOutput,
  type OutputValidationDeps,
} from './validate.js';
import { deliveryChannelNames } from '../triggers/view.js';
import { outputEffectText, outputGateErrors } from './gate.js';
import type { OutputType } from './constants.js';
import type { PlatformDatabase } from '../../../types/db.js';

type ValidationDeps = OutputValidationDeps;
type PreparedCreate =
  | { ok: true; value: NormalizedOutput; view: Record<string, unknown> }
  | { ok: false; errors: string[] };
type PreparedUpdate =
  | {
      ok: true;
      value: NormalizedOutput;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
      changed: string[];
    }
  | { ok: false; errors: string[] };

function plainBody(args: Record<string, unknown>): Record<string, unknown> {
  const body = args.body;
  return typeof body === 'object' && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

/** create 的同一校验（生成时与批准时共用）：封闭入参 + 服务层校验 + 保真断言。 */
function prepareCreate(deps: ValidationDeps, args: Record<string, unknown>): PreparedCreate {
  const body = plainBody(args);
  const result = validateOutputBody(body, deps, { mode: 'create' });
  if (!result.ok || !result.value) {
    return { ok: false, errors: result.errors ?? ['校验未通过'] };
  }
  const view = businessView(result.value);
  const fidelity = assertOutputFidelity(view);
  if (fidelity.length > 0) return { ok: false, errors: fidelity };
  return { ok: true, value: result.value, view };
}

/** update 的同一校验：原始入参禁键 → 合并现值 → 同一校验 → 保真 → 无变化拒绝。 */
function prepareUpdate(
  deps: ValidationDeps,
  current: OutputRow,
  args: Record<string, unknown>,
): PreparedUpdate {
  const raw = args.body;
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
    return { ok: false, errors: ['请求体必须是对象'] };
  }
  const rawBody = plainBody(args);
  const merged = { ...rowToBusiness(current), ...rawBody };
  const result = validateOutputBody(merged, deps, {
    mode: 'update',
    existingType: current.type as OutputType,
    existingId: current.id,
    rawBody,
  });
  if (!result.ok || !result.value) {
    return { ok: false, errors: result.errors ?? ['校验未通过'] };
  }
  const before = rowToBusiness(current);
  const after = businessView(result.value);
  const fidelity = assertOutputFidelity({ id: args.id, body: after });
  if (fidelity.length > 0) return { ok: false, errors: fidelity };
  const changed = changedOutputFields(before, after);
  if (changed.length === 0) return { ok: false, errors: ['没有任何实际变化，无需生成提案'] };
  return { ok: true, value: result.value, before, after, changed };
}

function effectOf(
  db: PlatformDatabase | undefined,
  type: string,
  delivery: Record<string, unknown>,
): string {
  const names = db ? deliveryChannelNames(db, stableStringify(delivery)) : [];
  return outputEffectText(type, delivery, names);
}

/** create 的 dryRun：封闭入参 + 同一校验 + 保真断言（生成时友好错误）。 */
export function createDryRun(
  db: PlatformDatabase | undefined,
  deps: ValidationDeps,
  args: Record<string, unknown>,
): DryRunResult {
  const prepared = prepareCreate(deps, args);
  if (!prepared.ok) return validationFailure(prepared.errors);
  const effect = effectOf(db, prepared.value.type, prepared.value.delivery);
  return {
    ok: true,
    summary: `将创建产出并启用：${effect}`,
    diff: { willCreate: prepared.view },
    targetName: outputDisplayName(prepared.value.title),
  };
}

/** delete / toggle 的 dryRun（目标行已存在）。 */
export function lifecycleDryRun(
  db: PlatformDatabase | undefined,
  kind: 'delete' | 'toggle',
  current: OutputRow,
  args: Record<string, unknown>,
): DryRunResult {
  if (kind === 'delete') {
    return {
      ok: true,
      summary: '删除该产出（不可恢复；执行前保留脱敏快照）',
      targetFingerprint: outputFingerprint(current),
      diff: { willDelete: { title: current.title, type: current.type } },
      targetName: outputDisplayName(current.title),
    };
  }
  const enabled = args.enabled;
  if (typeof enabled !== 'boolean') return { ok: false, errors: ['参数 enabled 必须是布尔'] };
  if (current.enabled === (enabled ? 1 : 0)) {
    return { ok: false, errors: ['产出已处于目标状态，无需启停'] };
  }
  if (enabled && db) {
    const gateErrors = outputGateErrors(db, current);
    if (gateErrors.length > 0) return validationFailure(gateErrors);
  }
  const parsedDelivery = (() => {
    try {
      return JSON.parse(current.delivery || '{}') as Record<string, unknown>;
    } catch {
      return {};
    }
  })();
  const summary = enabled
    ? `将启用该产出：${effectOf(db, current.type, parsedDelivery)}`
    : '将停用该产出（停用后不再生成与推送）';
  return {
    ok: true,
    summary,
    targetFingerprint: outputFingerprint(current),
    diff: { before: { enabled: current.enabled === 1 }, after: { enabled } },
    targetName: outputDisplayName(current.title),
  };
}

/** update 的 dryRun：字段级 diff（改前 / 改后，definition 整体对比）+ 目标指纹。 */
export function updateDryRun(
  db: PlatformDatabase | undefined,
  deps: ValidationDeps,
  current: OutputRow,
  args: Record<string, unknown>,
): DryRunResult {
  const prepared = prepareUpdate(deps, current, args);
  if (!prepared.ok) return validationFailure(prepared.errors);
  const effect = effectOf(db, prepared.value.type, prepared.value.delivery);
  return {
    ok: true,
    summary: `修改字段：${prepared.changed.slice(0, 8).join('、')}；批准后生效：${effect}`,
    targetFingerprint: outputFingerprint(current),
    diff: outputDiff(prepared.before, prepared.after, prepared.changed),
    targetName: outputDisplayName(prepared.value.title),
  };
}

/** create 的 execute：同一校验 → 显式列清单 INSERT（created_by 恒 'proposal'，默认启用）。 */
export function executeCreate(
  db: PlatformDatabase,
  deps: ValidationDeps,
  args: Record<string, unknown>,
): ExecOutcome {
  const prepared = prepareCreate(deps, args);
  if (!prepared.ok) return { ok: false, error: validationErrorOf(prepared.errors) };
  const created = insertOutput(db, {
    type: prepared.value.type,
    title: prepared.value.title,
    definition: stableStringify(prepared.value.definition),
    schedule: prepared.value.schedule,
    delivery: stableStringify(prepared.value.delivery),
    createdBy: 'proposal',
    now: Date.now(),
  });
  return {
    ok: true,
    auditAction: OUTPUT_AUDIT_ACTIONS.created,
    auditTargetId: created.id,
    auditTargetName: created.title,
    auditDetail: outputAuditDetail({ id: created.id, title: created.title, type: created.type }),
    // Phase 3 批 3：执行成功回写提案 target_id，完成后「查看结果」可直达 #/ai?output=<id>。
    resolvedTargetId: created.id,
  };
}

/** delete / toggle 的 execute（目标行已存在）。 */
export function executeLifecycle(
  db: PlatformDatabase,
  kind: 'delete' | 'toggle',
  row: OutputRow,
  args: Record<string, unknown>,
): ExecOutcome {
  if (kind === 'delete') {
    if (!removeOutput(db, row.id)) return { ok: false, error: '目标对象不存在' };
    return {
      ok: true,
      auditAction: OUTPUT_AUDIT_ACTIONS.deleted,
      auditTargetId: row.id,
      auditTargetName: row.title,
      auditDetail: outputAuditDetail({ id: row.id, title: row.title, type: row.type }),
    };
  }
  const enabled = args.enabled;
  if (typeof enabled !== 'boolean') return { ok: false, error: '参数 enabled 必须是布尔' };
  if (enabled) {
    const gateErrors = outputGateErrors(db, row);
    if (gateErrors.length > 0) return { ok: false, error: validationErrorOf(gateErrors) };
  }
  setOutputEnabled(db, row.id, enabled, Date.now());
  return {
    ok: true,
    auditAction: enabled ? OUTPUT_AUDIT_ACTIONS.enabled : OUTPUT_AUDIT_ACTIONS.disabled,
    auditTargetId: row.id,
    auditTargetName: row.title,
    auditDetail: outputAuditDetail({
      id: row.id,
      title: row.title,
      type: row.type,
      targetEnabled: enabled,
    }),
  };
}

/** update 的 execute：同一校验 → 显式列清单 UPDATE（enabled / created_by / content 不变）。 */
export function executeUpdate(
  db: PlatformDatabase,
  deps: ValidationDeps,
  row: OutputRow,
  args: Record<string, unknown>,
): ExecOutcome {
  const prepared = prepareUpdate(deps, row, args);
  if (!prepared.ok) return { ok: false, error: validationErrorOf(prepared.errors) };
  const updated = updateOutput(db, {
    id: row.id,
    title: prepared.value.title,
    definition: stableStringify(prepared.value.definition),
    schedule: prepared.value.schedule,
    delivery: stableStringify(prepared.value.delivery),
    now: Date.now(),
  });
  const title = updated?.title ?? prepared.value.title;
  return {
    ok: true,
    auditAction: OUTPUT_AUDIT_ACTIONS.updated,
    auditTargetId: row.id,
    auditTargetName: title,
    auditDetail: outputAuditDetail({
      id: row.id,
      title,
      type: row.type,
      changedFields: prepared.changed,
    }),
  };
}

/**
 * execute 的统一异常边界：唯一约束冲突映射为固定中文失败（不含表名 / 列名 / SQL）；
 * 其余异常不透传原始消息（对外固定类别，原始错误经服务层告警通道落日志）。
 */
export function executeErrorOf(
  err: unknown,
  warn?: (message: string, fields?: Record<string, unknown>) => void,
  proposal?: string,
): ExecOutcome {
  if (err instanceof OutputUniqueTitleError) return { ok: false, error: err.message };
  const name = err instanceof Error ? err.name : typeof err;
  warn?.('产出提案执行异常（对外固定文案，不记入参）', {
    proposal: proposal ?? '',
    errorName: name,
  });
  return { ok: false, error: '执行出错，请稍后重试或查看服务日志' };
}

/** 目标行解析（delete / toggle / update 共用；缺失即目标不存在）。 */
export function targetRowOf(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  targetId: string | null,
): OutputRow | undefined {
  const id = Number(targetId ?? args.id);
  return Number.isInteger(id) && id > 0 ? getOutputRow(db, id) : undefined;
}

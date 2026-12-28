/*
 * 触发器域端口的 dryRun / execute 动作实现（Phase 2 批次 1，从 domain.ts 拆出满足
 * 函数行数上限；每个动作函数 ≤ 60 行）。语义见 domain.ts 头注释：
 * dryRun 同一服务层校验 + 脱敏保真断言、零副作用；execute 同一业务写方法、原子单语句；
 * 服务方法不写审计（审计信息随 outcome 由执行链补写，T6-01）。
 */
import { forbidUnknownKeys } from '../proposals/domain-shared.js';
import type { DryRunResult, ExecOutcome } from '../proposals/executors.js';
import { TRIGGER_AUDIT_ACTIONS, triggerAuditDetail } from './audit.js';
import {
  getTriggerRow,
  insertTrigger,
  removeTrigger,
  setTriggerEnabled,
  updateTrigger,
  TriggerUniqueNameError,
  type TriggerRow,
} from './store.js';
import {
  businessView,
  changedKeys,
  cronErrorOf,
  forbiddenUpdateKeysOf,
  mergedUpdateBody,
  rowToBusiness,
  triggerFingerprint,
  validationDepsOf,
  validationFailure,
} from './domain-shared-internal.js';
import { assertSanitizationFidelity, validateTriggerBody, type TriggerType } from './validate.js';
import { digestPresetOf } from './digest.js';
import type { PlatformDatabase } from '../../../types/db.js';

type ValidationDeps = ReturnType<typeof validationDepsOf>;

/** create 的 dryRun：封闭入参 + 同一校验函数 + 保真断言 + cron 语法（生成时友好错误）。 */
export function createDryRun(
  db: PlatformDatabase,
  writeDeps: ValidationDeps,
  args: Record<string, unknown>,
): DryRunResult {
  const body = (args.body ?? {}) as Record<string, unknown>;
  forbidUnknownKeys(body);
  const result = validateTriggerBody(body, writeDeps, { mode: 'create' });
  const scheduleError = typeof body.schedule === 'string' ? cronErrorOf(body.schedule) : null;
  // M-7 补全（复审收尾）：创建路径与启用/修改同一渠道存在性校验。
  const channelError = triggerDeliveryChannelError(db, body.delivery);
  const errors = [
    ...assertSanitizationFidelity({ body }),
    ...(scheduleError ? [scheduleError] : []),
    ...(channelError ? [channelError] : []),
    ...(result.errors ?? []),
  ];
  if (errors.length > 0 || !result.value) return validationFailure(errors);
  return {
    ok: true,
    summary: '将创建触发器并启用（本批启用不执行调度，投递配置先存后用）',
    diff: { willCreate: body },
    targetName: result.targetName ?? '',
  };
}

/** delete / toggle 的 dryRun（目标行已存在）。 */
export function lifecycleDryRun(
  db: PlatformDatabase,
  writeDeps: ValidationDeps,
  kind: 'delete' | 'toggle',
  current: TriggerRow,
  args: Record<string, unknown>,
): DryRunResult {
  if (kind === 'delete') {
    return {
      ok: true,
      summary: '删除该触发器（不可恢复；执行前保留脱敏快照）',
      targetFingerprint: triggerFingerprint(current),
      diff: { willDelete: { name: current.name, type: current.type } },
      targetName: current.name,
    };
  }
  const enabled = args.enabled;
  if (typeof enabled !== 'boolean') return { ok: false, errors: ['参数 enabled 必须是布尔'] };
  if (current.enabled === (enabled ? 1 : 0)) {
    return { ok: false, errors: ['触发器已处于目标状态，无需启停'] };
  }
  // T-L-02：启用前过完整校验（与生成/更新同一函数）——存量或历史脏数据在启用时挡下。
  if (enabled) {
    const errors = enableGateErrors(db, writeDeps, current);
    if (errors.length > 0) return validationFailure(errors);
  }
  return {
    ok: true,
    summary: enabled ? '将启用该触发器（调度器总开关开启时按调度执行）' : '将停用该触发器',
    targetFingerprint: triggerFingerprint(current),
    diff: { before: { enabled: current.enabled === 1 }, after: { enabled } },
    targetName: current.name,
  };
}

/**
 * 启用闸门（T-L-02；M-7 终审返工补齐「渠道存在」）：时间表达式 / 事件键 / 过滤字段 /
 * 模板占位符 / **投递渠道存在且启用**——任一不过不启用（01 §9.5「逐个启用的核心价值」）。
 */
function enableGateErrors(
  db: PlatformDatabase,
  writeDeps: ValidationDeps,
  current: TriggerRow,
): string[] {
  const body = rowToBusiness(db, current);
  const result = validateTriggerBody(body, writeDeps, {
    mode: 'update',
    existingType: current.type as TriggerType,
    excludeId: current.id,
    rawBody: body,
  });
  const scheduleError = typeof body.schedule === 'string' ? cronErrorOf(body.schedule) : null;
  const channelError = triggerDeliveryChannelError(db, body.delivery);
  return [
    ...(scheduleError ? [scheduleError] : []),
    ...(result.errors ?? []),
    ...(channelError ? [channelError] : []),
  ];
}

/** 投递渠道存在性校验（M-7）：channelIds 每一个都必须在 notification_channels 存在且启用。 */
function triggerDeliveryChannelError(db: PlatformDatabase, delivery: unknown): string | null {
  // rowToBusiness 的 delivery 已是对象；launch 输入是 JSON 字符串——两种形状都接受。
  const parsed = ((): { channelIds?: unknown } => {
    if (delivery && typeof delivery === 'object' && !Array.isArray(delivery)) {
      return delivery as { channelIds?: unknown };
    }
    try {
      return JSON.parse(String(delivery || '{}')) as { channelIds?: unknown };
    } catch {
      return {};
    }
  })();
  const ids = Array.isArray(parsed.channelIds)
    ? parsed.channelIds.filter((id): id is number => Number.isInteger(id))
    : [];
  if (ids.length === 0) return null; // 无渠道 = 不外发（允许启用，运行时按渠道缺失记跳过）
  const missing = ids.filter((id) => {
    const row = db.prepare('SELECT enabled FROM notification_channels WHERE id = ?').get(id) as
      { enabled: number } | undefined;
    return !row || Number(row.enabled) !== 1;
  });
  if (missing.length === 0) return null;
  return `投递渠道不存在或已停用（编号：${missing.join('、')}）`;
}

/** update 的 dryRun：原始入参禁键 → 合并现值 → 同一校验 → 无变化拒绝 → 字段级 diff。 */
export function updateDryRun(
  db: PlatformDatabase,
  writeDeps: ValidationDeps,
  current: TriggerRow,
  args: Record<string, unknown>,
): DryRunResult {
  const body = (args.body ?? {}) as Record<string, unknown>;
  const forbidden = forbiddenUpdateKeysOf(body);
  if (forbidden) return { ok: false, errors: [forbidden] };
  // T-D-02：预设修改闸门在 dryRun 与 execute 共用的校验路径（presetPresetGateErrors）。
  const presetGate = presetGateErrors(current, body);
  if (presetGate) return { ok: false, errors: [presetGate] };
  const fullBody = mergedUpdateBody(db, current, body);
  const result = validateTriggerBody(fullBody, writeDeps, {
    mode: 'update',
    existingType: current.type as TriggerType,
    excludeId: current.id,
    rawBody: body,
  });
  const scheduleError =
    typeof fullBody.schedule === 'string' ? cronErrorOf(fullBody.schedule) : null;
  // M-7 补全（复审收尾）：修改路径同一渠道存在性校验（合并后投递配置）。
  const channelError = triggerDeliveryChannelError(db, fullBody.delivery);
  const errors = [
    ...assertSanitizationFidelity({ id: args.id, body: fullBody }),
    ...(scheduleError ? [scheduleError] : []),
    ...(channelError ? [channelError] : []),
    ...(result.errors ?? []),
  ];
  if (errors.length > 0 || !result.value) return validationFailure(errors);
  const changed = changedKeys(rowToBusiness(db, current), businessView(db, result.value));
  if (changed.length === 0) {
    return { ok: false, errors: ['没有任何实际变化，无需生成提案'] };
  }
  const before = rowToBusiness(db, current);
  const after = businessView(db, result.value);
  const beforeFields: Record<string, unknown> = {};
  const afterFields: Record<string, unknown> = {};
  for (const key of changed) {
    beforeFields[key] = before[key] ?? null;
    afterFields[key] = after[key];
  }
  return {
    ok: true,
    summary: `修改字段：${changed.slice(0, 8).join('、')}`,
    targetFingerprint: triggerFingerprint(current),
    diff: { before: beforeFields, after: afterFields },
    targetName: result.value.name,
  };
}

function validationErrorOf(errors: readonly string[] | undefined): string {
  return (errors ?? ['校验未通过']).join('；').slice(0, 200);
}

/**
 * 值班总结预设修改闸门（批次 3，T-D-02）：dryRun 与 execute 共用。
 * - 模板与内置常量不等即拒（「未提交模板」不算「修改模板」——入参未带 promptTemplate
 *   时合并值恒等于库内常量，闸门不误伤时间 / 投递 / 去重修改）；
 * - 类型恒 cron、事件键必须为空（预设不可转事件型）。
 */
function presetGateErrors(current: TriggerRow, body: Record<string, unknown>): string | null {
  if (digestPresetOf(current) === null) return null;
  if (typeof body.promptTemplate === 'string' && body.promptTemplate !== current.prompt_template) {
    return '内置总结模板不可修改（值班总结预设的提示词由系统固定；时间、投递与去重可改）';
  }
  return null;
}

/** create 的 execute：同一校验 → 显式列清单 INSERT（webhook_token 恒不入）。 */
export async function executeCreate(
  db: PlatformDatabase,
  writeDeps: ValidationDeps,
  args: Record<string, unknown>,
): Promise<ExecOutcome> {
  const body = (args.body ?? {}) as Record<string, unknown>;
  const result = validateTriggerBody(body, writeDeps, { mode: 'create' });
  if (!result.ok || !result.value) {
    return { ok: false, error: validationErrorOf(result.errors) };
  }
  const created = insertTrigger(db, { ...result.value, createdBy: 'proposal', now: Date.now() });
  return {
    ok: true,
    auditAction: TRIGGER_AUDIT_ACTIONS.created,
    auditTargetId: created.id,
    auditTargetName: created.name,
    auditDetail: triggerAuditDetail({ id: created.id, name: created.name, type: created.type }),
  };
}

/** delete / toggle 的 execute（目标行已存在）。 */
export async function executeLifecycle(
  db: PlatformDatabase,
  kind: 'delete' | 'toggle',
  row: TriggerRow,
  args: Record<string, unknown>,
): Promise<ExecOutcome> {
  if (kind === 'delete') {
    if (!removeTrigger(db, row.id)) return { ok: false, error: '目标对象不存在' };
    return {
      ok: true,
      auditAction: TRIGGER_AUDIT_ACTIONS.deleted,
      auditTargetId: row.id,
      auditTargetName: row.name,
      auditDetail: triggerAuditDetail({ id: row.id, name: row.name, type: row.type }),
    };
  }
  const enabled = args.enabled;
  if (typeof enabled !== 'boolean') return { ok: false, error: '参数 enabled 必须是布尔' };
  // T-L-02 执行侧同闸门：dryRun 之后目标可能被并发修改，执行时再验一次。
  if (enabled) {
    const errors = enableGateErrors(db, validationDepsOf(db), row);
    if (errors.length > 0) return { ok: false, error: validationErrorOf(errors) };
  }
  setTriggerEnabled(db, row.id, enabled, Date.now());
  return {
    ok: true,
    auditAction: enabled ? TRIGGER_AUDIT_ACTIONS.enabled : TRIGGER_AUDIT_ACTIONS.disabled,
    auditTargetId: row.id,
    auditTargetName: row.name,
    auditDetail: triggerAuditDetail({
      id: row.id,
      name: row.name,
      type: row.type,
      targetEnabled: enabled,
    }),
  };
}

/** update 的 execute：原始入参禁键 → 合并校验 → 显式列清单 UPDATE。 */
export async function executeUpdate(
  db: PlatformDatabase,
  writeDeps: ValidationDeps,
  row: TriggerRow,
  args: Record<string, unknown>,
): Promise<ExecOutcome> {
  const body = (args.body ?? {}) as Record<string, unknown>;
  const forbidden = forbiddenUpdateKeysOf(body);
  if (forbidden) return { ok: false, error: forbidden };
  // T-D-02 执行侧同闸门：dryRun 通过后行可能被并发改动，执行时再验一次。
  const presetGate = presetGateErrors(row, body);
  if (presetGate) return { ok: false, error: presetGate };
  const fullBody = mergedUpdateBody(db, row, body);
  const result = validateTriggerBody(fullBody, writeDeps, {
    mode: 'update',
    existingType: row.type as TriggerType,
    excludeId: row.id,
    rawBody: body,
  });
  if (!result.ok || !result.value) {
    return { ok: false, error: validationErrorOf(result.errors) };
  }
  const changed = changedKeys(rowToBusiness(db, row), businessView(db, result.value));
  const updated = updateTrigger(db, { id: row.id, ...result.value, now: Date.now() });
  const name = updated?.name ?? result.value.name;
  return {
    ok: true,
    auditAction: TRIGGER_AUDIT_ACTIONS.updated,
    auditTargetId: row.id,
    auditTargetName: name,
    auditDetail: triggerAuditDetail({
      id: row.id,
      name,
      type: row.type,
      changedFields: changed,
    }),
  };
}

/**
 * execute 的统一异常边界（MIN-5）：唯一约束冲突映射为固定中文失败（T3-01-2）；
 * 其余异常不透传原始消息（exec_result 仅管理员可见，但统一为固定类别避免内部
 * 结构信息进入管理面），失败不留半行；原始异常经服务层告警通道落日志（复验小观察：
 * 不落日志会丢排障线索）。
 */
export function executeErrorOf(
  err: unknown,
  warn?: (message: string, fields?: Record<string, unknown>) => void,
  proposal?: string,
): ExecOutcome {
  if (err instanceof TriggerUniqueNameError) return { ok: false, error: err.message };
  warn?.('触发器提案执行异常（原始错误见本条，对外固定文案）', {
    proposal: proposal ?? '',
    message: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
  });
  return { ok: false, error: '执行出错，请稍后重试或查看服务日志' };
}

/** 目标行解析（delete / toggle / update 共用；缺失即目标不存在）。 */
export function targetRowOf(
  db: PlatformDatabase,
  args: Record<string, unknown>,
  targetId: string | null,
): TriggerRow | undefined {
  return getTriggerRow(db, Number(targetId ?? args.id));
}

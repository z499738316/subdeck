/*
 * 触发器域端口的共享内部 helper（Phase 2 批次 1，从 domain.ts 拆出满足函数 / 文件行数上限）：
 * 指纹、行 / 归一化值 → 业务形状、禁键检查、错误整理。只被 triggers 域使用。
 */
import { contentFingerprint } from '../proposals/audit.js';
import type { DryRunResult } from '../proposals/executors.js';
import { validateCronSchedule } from './cron-schedule.js';
import { agentNameById, triggerNameTaken } from './store.js';
import type { TriggerRow } from './store.js';
import type { NormalizedTrigger } from './validate.js';
import type { PlatformDatabase } from '../../../types/db.js';

export const TRIGGER_TARGET_TYPE = 'trigger';

/**
 * 内容指纹字段集合（显式列出；只含管理员可配置字段）：
 * 不含 last_fired_at（批 2 开始触发后修改提案不得被误判为「确认前有变更」）
 * 与 created_at / updated_at / webhook_token / created_by / id。
 */
export const TRIGGER_FINGERPRINT_FIELDS = Object.freeze([
  'name',
  'type',
  'schedule',
  'event_key',
  'filter',
  'agent_id',
  'prompt_template',
  'delivery',
  'dedupe',
  'enabled',
]);

/** 从行算内容指纹（列名对齐触发器表；接受行对象或任意记录视图）。 */
export function triggerFingerprint(row: object): string {
  const source = row as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const field of TRIGGER_FINGERPRINT_FIELDS) {
    if (source[field] !== undefined) picked[field] = source[field];
  }
  return contentFingerprint(picked);
}

export function parseJsonObject(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {};
  }
}

/** 行 → 业务形状（与工具入参同键；空值字段省略，供修改的合并与 diff）。 */
export function rowToBusiness(db: PlatformDatabase, row: TriggerRow): Record<string, unknown> {
  const value: Record<string, unknown> = { name: row.name, type: row.type };
  if (row.schedule !== null) value.schedule = row.schedule;
  if (row.event_key !== null) value.eventKey = row.event_key;
  value.promptTemplate = row.prompt_template;
  value.filter = parseJsonObject(row.filter);
  value.delivery = parseJsonObject(row.delivery);
  value.dedupe = parseJsonObject(row.dedupe);
  const agentName = agentNameById(db, row.agent_id);
  if (agentName !== null) value.agent = agentName;
  return value;
}

/** 修改入参（部分更新）与现值合并为完整 body。 */
export function mergedUpdateBody(
  db: PlatformDatabase,
  row: TriggerRow,
  body: Record<string, unknown>,
): Record<string, unknown> {
  return { ...rowToBusiness(db, row), ...body };
}

/** 归一化值 → diff 用业务形状（agent 显示角色名）。 */
export function businessView(
  db: PlatformDatabase,
  normalized: NormalizedTrigger,
): Record<string, unknown> {
  const value: Record<string, unknown> = {
    name: normalized.name,
    type: normalized.type,
    promptTemplate: normalized.prompt_template,
    filter: parseJsonObject(normalized.filter),
    delivery: parseJsonObject(normalized.delivery),
    dedupe: parseJsonObject(normalized.dedupe),
  };
  if (normalized.schedule !== null) value.schedule = normalized.schedule;
  if (normalized.event_key !== null) value.eventKey = normalized.event_key;
  const agentName = agentNameById(db, normalized.agent_id);
  if (agentName !== null) value.agent = agentName;
  return value;
}

/** 修改入参的禁键检查（对用户原始入参；T3-05-2 / AC-07 / §4.2）。 */
export function forbiddenUpdateKeysOf(body: Record<string, unknown>): string | null {
  if ('type' in body) return '触发器类型不可修改，如需变更请删除后重新创建';
  if ('enabled' in body) return '字段 enabled 不可由提案指定（启停请使用启停操作）';
  if ('webhook_token' in body) return '字段 webhook_token 不可由提案指定';
  return null;
}

export function cronErrorOf(schedule: string): string | null {
  const result = validateCronSchedule(schedule);
  return result.ok ? null : (result.error ?? '时间表达式有误');
}

export function validationDepsOf(db: PlatformDatabase) {
  return {
    agentIdByName: (name: string) => agentNameQuery(db, name),
    nameTaken: (name: string, excludeId?: number) => triggerNameTaken(db, name, excludeId),
  };
}

function agentNameQuery(db: PlatformDatabase, name: string): number | null {
  const row = db
    .prepare('SELECT id FROM ai_workbench_agents WHERE name = ? AND enabled = 1')
    .get(name) as { id: unknown } | undefined;
  return row ? Number(row.id) : null;
}

export function changedKeys(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  return Object.keys(after).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
}

export interface TriggerExecOutcome {
  ok: boolean;
  error?: string;
  auditAction?: string;
  auditTargetId?: number | null;
  auditTargetName?: string;
  auditDetail?: Record<string, unknown>;
}

/** 校验失败 → DryRunResult（错误清单去重）。 */
export function validationFailure(errors: readonly string[]): DryRunResult {
  return { ok: false, errors: [...new Set(errors)] };
}

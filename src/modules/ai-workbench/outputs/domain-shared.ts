/*
 * 产出域端口共享内部 helper（Phase 3 批次 1）：
 * 指纹、行 / 归一化值 → 业务形状、字段变更比较、校验失败结果。
 */
import { contentFingerprint, stableStringify } from '../proposals/audit.js';
import type { DryRunResult } from '../proposals/executors.js';
import type { NormalizedOutput } from './validate.js';
import { outputTitleTaken, type OutputRow } from './store.js';
import type { PlatformDatabase } from '../../../types/db.js';

export const OUTPUT_TARGET_TYPE = 'output';

/**
 * 内容指纹字段集合（显式列出；只含管理员可配置字段）：
 * 不含 last_generated_at、content（批 2 开始生成后修改提案不得被误判为「确认前有变更」）
 * 与 created_at / updated_at / created_by / id。验收用例逐项锁定本集合。
 */
export const OUTPUT_FINGERPRINT_FIELDS = Object.freeze([
  'title',
  'type',
  'definition',
  'schedule',
  'delivery',
  'enabled',
]);

/** 从行算内容指纹（列名对齐产出表）。 */
export function outputFingerprint(row: object): string {
  const source = row as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const field of OUTPUT_FINGERPRINT_FIELDS) {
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
export function rowToBusiness(row: OutputRow): Record<string, unknown> {
  const value: Record<string, unknown> = {
    title: row.title,
    type: row.type,
    definition: parseJsonObject(row.definition),
    delivery: parseJsonObject(row.delivery),
  };
  if (row.schedule !== null) value.schedule = row.schedule;
  return value;
}

/** 归一化值 → diff / 存储用业务形状。 */
export function businessView(normalized: NormalizedOutput): Record<string, unknown> {
  const value: Record<string, unknown> = {
    title: normalized.title,
    type: normalized.type,
    definition: normalized.definition,
    delivery: normalized.delivery,
  };
  if (normalized.schedule !== null) value.schedule = normalized.schedule;
  return value;
}

/** 可改字段的变更名清单（只比较可改字段；类型不可改）。 */
export const OUTPUT_MUTABLE_FIELDS = Object.freeze(['title', 'definition', 'schedule', 'delivery']);

export function changedOutputFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  return OUTPUT_MUTABLE_FIELDS.filter(
    (key) => stableStringify(before[key] ?? null) !== stableStringify(after[key] ?? null),
  );
}

/** 字段级 diff（只含改动字段：改前 / 改后；缺省字段以 null 表示）。 */
export function outputDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  changed: readonly string[],
): Record<string, unknown> {
  const beforeFields: Record<string, unknown> = {};
  const afterFields: Record<string, unknown> = {};
  for (const key of changed) {
    beforeFields[key] = before[key] ?? null;
    afterFields[key] = after[key] ?? null;
  }
  return { before: beforeFields, after: afterFields };
}

export function validationDepsOf(db: PlatformDatabase) {
  return {
    titleTaken: (title: string, excludeId?: number) => outputTitleTaken(db, title, excludeId),
    channelEnabled: (id: number) => {
      const row = db.prepare('SELECT enabled FROM notification_channels WHERE id = ?').get(id) as
        { enabled: unknown } | undefined;
      return Boolean(row) && Number(row?.enabled) === 1;
    },
    eventExists: (id: number) => {
      const row = db.prepare('SELECT id FROM status_page_events WHERE id = ?').get(id) as
        { id: unknown } | undefined;
      return Boolean(row);
    },
  };
}

export interface OutputExecOutcome {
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

export function validationErrorOf(errors: readonly string[] | undefined): string {
  return (errors ?? ['校验未通过']).join('；').slice(0, 200);
}

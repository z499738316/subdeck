/*
 * AI 聚合目标（2026-12-22 方案 B 契约）：mode / targets 的唯一纯函数事实源。
 *
 * 目标身份 = resourceId + 上游 model + type + mapping（对外名）；目标直接指向
 * 资源的模型行，且只服务该行 mappings 中的一个对外名。一个聚合地址按客户端
 * model + 入站接口选行，目标池覆盖全部模型类型。
 * 本模块不 import db：资源由调用方注入 lookupResource(id)，读写路径共用同一套
 * 归一逻辑。
 */
import { AI_MODEL_TYPES } from './protocol/index.js';
import { aiModelRows } from './models.js';
import { isPlainObject } from '../object.js';
import type { AiModelResource, AiModelRow } from '../../types/ai.js';

export const AI_AGGREGATE_MODES = ['primary_backup', 'regular'];
export const AI_AGGREGATE_MODE_LABELS = {
  primary_backup: '主备',
  regular: '常规',
};
/** 8 类模型类型；与 targets[].type 的可选值一致。 */
export const AI_AGGREGATE_TARGET_TYPES = AI_MODEL_TYPES;
export const AI_TARGET_PRIORITY_MIN = 1;
export const AI_TARGET_PRIORITY_MAX = 100;
export const AI_TARGET_PRIORITY_DEFAULT = 10;
export const AI_TARGET_WEIGHT_MIN = 1;
export const AI_TARGET_WEIGHT_MAX = 100;
export const AI_TARGET_WEIGHT_DEFAULT = 10;
export const AI_TARGET_MODEL_MAX = 200;

const MODE_SET = new Set<unknown>(AI_AGGREGATE_MODES);
const TYPE_SET = new Set<unknown>(AI_AGGREGATE_TARGET_TYPES);

interface AggregateTarget {
  resourceId: number;
  model: string;
  type: string;
  /** 对外名（客户端 model）：必填，须命中目标行的 mappings 之一。 */
  mapping: string;
  priority: number;
  weight: number;
}

interface TargetLike {
  resourceId?: unknown;
  model?: unknown;
  type?: unknown;
  mapping?: unknown;
}

interface ResourceLike {
  kind?: unknown;
  id?: unknown;
  ai?: AiModelResource | null;
}

function trimText(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export function isAiAggregateMode(value: unknown) {
  return MODE_SET.has(value);
}

/** mode 缺失/非法按 primary_backup（写入路径单独报错）。 */
export function normalizeAiAggregateMode(value: unknown, fallback = 'primary_backup'): string {
  return MODE_SET.has(value) ? (value as string) : fallback;
}

function readIntegerInRange(value: unknown, min: number, max: number) {
  let number = value;
  if (typeof number === 'string') {
    if (!number.trim()) return null;
    number = Number(number.trim());
  }
  if (typeof number !== 'number' || !Number.isInteger(number)) return null;
  if (number < min || number > max) return null;
  return number;
}

/** priority/weight 接受数字或数字字符串，归一为 1–100 整数；非法返回 null。 */
export function normalizeTargetPriority(value: unknown) {
  return readIntegerInRange(value, AI_TARGET_PRIORITY_MIN, AI_TARGET_PRIORITY_MAX);
}

export function normalizeTargetWeight(value: unknown) {
  return readIntegerInRange(value, AI_TARGET_WEIGHT_MIN, AI_TARGET_WEIGHT_MAX);
}

/**
 * 写入校验用归一：返回 { target, errors, reasons }。
 * - errors 是直接展示给用户的精确文案（优先级/权重）；
 * - reasons 是目标失效的结构性原因，由调用方拼上「目标 #n」；
 * - mapping 缺失/空白记为原因「缺少对外名」，不自动补全、不自动展开；
 *   mapping 是否命中模型行由 resolveTargetRow 校验（需资源上下文）；
 * - options.mode 为 primary_backup 时隐藏字段不产生阻断错误：非法/缺省
 *   priority/weight 静默归一为默认 10，合法原值保留（读路径同口径）。
 * target 始终给出字段形状（best effort），便于调用方继续展示。
 */
export function normalizeTarget(
  raw: unknown,
  { mode = null }: { mode?: unknown } = {},
): { target: AggregateTarget; errors: string[]; reasons: string[] } {
  const source: Record<string, unknown> = isPlainObject(raw) ? raw : {};
  const errors: string[] = [];
  const reasons: string[] = [];
  const strictRange = mode !== 'primary_backup';
  const resourceId = Number(source.resourceId);
  if (!Number.isInteger(resourceId) || resourceId <= 0) reasons.push('资源不存在');
  const model = trimText(source.model);
  if (!model) reasons.push('模型不能为空');
  else if (model.length > AI_TARGET_MODEL_MAX) reasons.push('模型名过长');
  const type = trimText(source.type).toLowerCase();
  if (!TYPE_SET.has(type)) reasons.push('类型不合法');
  const mapping = trimText(source.mapping);
  if (!mapping) reasons.push('缺少对外名');
  let priority = normalizeTargetPriority(source.priority);
  if (priority === null) {
    priority = AI_TARGET_PRIORITY_DEFAULT;
    if (strictRange) errors.push('优先级需为 1–100 的整数');
  }
  let weight = normalizeTargetWeight(source.weight);
  if (weight === null) {
    weight = AI_TARGET_WEIGHT_DEFAULT;
    if (strictRange) errors.push('权重需为 1–100 的整数');
  }
  return {
    target: {
      resourceId: Number.isInteger(resourceId) ? resourceId : 0,
      model,
      type,
      mapping,
      priority,
      weight,
    },
    errors,
    reasons,
  };
}

/** 目标身份键（四元组）：聚合内唯一；mapping 区分大小写。 */
export function targetKeyOf(target: TargetLike | null | undefined) {
  return `${Number(target?.resourceId) || 0}\u0000${trimText(target?.model)}\u0000${trimText(
    target?.type,
  ).toLowerCase()}\u0000${trimText(target?.mapping)}`;
}

/**
 * 目标 → 唯一模型行 + mapping 合法性。
 * 同一资源内 model+type 多行时无法唯一定位，返回 ambiguous（视为失效）；
 * 定位到行后校验 mapping 必须命中该行 mappings（区分大小写、逐字）：
 * 缺失返回 mapping-missing，不在行内返回 mapping-invalid（资源侧改名/删除
 * 对外名即失效，不自动改写、不自动删除；恢复后目标自动可用）。
 */
export function resolveTargetRow(
  target: TargetLike | null | undefined,
  resource: ResourceLike | null | undefined,
): { ok: boolean; reason?: string; resource?: ResourceLike; row?: AiModelRow } {
  if (!resource || resource.kind !== 'ai_model') {
    return { ok: false, reason: 'resource-missing' };
  }
  if (!target) {
    return { ok: false, reason: 'resource-missing' };
  }
  if (Number(resource.id) !== Number(target?.resourceId)) {
    return { ok: false, reason: 'resource-missing' };
  }
  const model = trimText(target.model);
  const type = trimText(target.type).toLowerCase();
  const rows = aiModelRows(resource.ai).filter(
    (row) => row.model === model && row.effectiveType === type,
  );
  if (!rows.length) return { ok: false, reason: 'row-missing' };
  if (rows.length > 1) return { ok: false, reason: 'ambiguous' };
  const mapping = trimText(target.mapping);
  if (!mapping) return { ok: false, reason: 'mapping-missing' };
  if (!rows[0].mappings.includes(mapping)) return { ok: false, reason: 'mapping-invalid' };
  return { ok: true, resource, row: rows[0] };
}

/** 聚合配置 → 目标视图：读取 mode 与 targets 并逐项归一；失效目标由路由层逐项解析并排除。 */
export function resolveAggregateTargets(config: unknown): {
  mode: string;
  targets: AggregateTarget[];
} {
  const source: Record<string, unknown> = isPlainObject(config) ? config : {};
  const targets = Array.isArray(source.targets)
    ? source.targets.filter(isPlainObject).map((item) => normalizeTarget(item).target)
    : [];
  return {
    mode: normalizeAiAggregateMode(source.mode),
    targets,
  };
}

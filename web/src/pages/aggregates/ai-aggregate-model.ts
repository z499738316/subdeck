/*
 * AI 聚合 phase 2 表单/派生模型（父研发冻结契约）。
 *
 * 数据契约见 01 §3.2.2（2026-11-27 用户修正）：config = { mode, targets[], budget? }；
 * target = { resourceId, model(上游模型名), type, priority(1–100，大优先), weight }。
 * 一个聚合地址按客户端 model + 入站接口选行，目标池覆盖全部模型类型；
 * 旧配置 scene 只兼容读取，不进入表单/校验/保存/展示。
 * 本文件只做纯计算：表单归一、目标到模型行解析、静态健康、分组、预览派生。
 * 不请求接口、不写日志、不伪造运行时冷却。
 */
import type { JsonObject, Resource } from '@/pages/aggregates/aggregate-types';
import { aiModelRows, AI_MODEL_TYPE_SHORT, type AiModelRowView } from '@/lib/ai-models';

export type AiAggregateMode = 'primary_backup' | 'regular';
/** 目标列表视图：主备只有按顺序，常规只有按对外名分组（2026-11-29 冻结）。 */
export type AiTargetView = 'ordered' | 'grouped';

export interface AiAggregateModeInfo {
  value: AiAggregateMode;
  label: string;
  hint: string;
}

export const AI_AGGREGATE_MODES: AiAggregateModeInfo[] = [
  {
    value: 'primary_backup',
    label: '主备',
    hint: '忽略客户端模型名。按顺序第一为主，失败依次切换。',
  },
  {
    value: 'regular',
    label: '常规',
    hint: '按客户端模型名匹配（精确、区分大小写）。优先级数字越大越先，同层按权重随机。',
  },
];

export function normalizeAiMode(value: unknown): AiAggregateMode {
  return value === 'regular' ? 'regular' : 'primary_backup';
}

export function aiModeLabel(mode: unknown): string {
  return mode === 'regular' ? '常规' : '主备';
}

export function aiModeHint(mode: AiAggregateMode): string {
  return mode === 'regular'
    ? '按客户端模型名匹配（精确、区分大小写）。优先级数字越大越先，同层按权重随机。'
    : '忽略客户端模型名。按顺序第一为主，失败依次切换。';
}

/** 视图由模式派生：主备按顺序，常规按对外名分组。 */
export function aiTargetViewOf(mode: AiAggregateMode): AiTargetView {
  return mode === 'primary_backup' ? 'ordered' : 'grouped';
}

export interface AiTargetForm {
  resourceId: number;
  /** 上游模型名（发往上游的 model），不是对外名。 */
  model: string;
  type: string;
  /** 1–100 整数；输入态保存字符串，提交前转数字。 */
  priority: string;
  weight: string;
}

export const AI_TARGET_DEFAULT_PRIORITY = '10';
export const AI_TARGET_DEFAULT_WEIGHT = '10';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function integerText(value: unknown, fallback: string): string {
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  const trimmed = text(value);
  if (!trimmed) return fallback;
  return trimmed;
}

export function normalizeAiTarget(raw: unknown): AiTargetForm | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as JsonObject;
  const resourceId = Number(source.resourceId);
  const model = text(source.model);
  const type = text(source.type).toLowerCase();
  if (!Number.isInteger(resourceId) || resourceId <= 0 || !model || !type) return null;
  return {
    resourceId,
    model,
    type,
    priority: integerText(source.priority, AI_TARGET_DEFAULT_PRIORITY),
    weight: integerText(source.weight, AI_TARGET_DEFAULT_WEIGHT),
  };
}

export function createAiTargets(config: unknown): AiTargetForm[] {
  const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  const list = (source as JsonObject).targets;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: AiTargetForm[] = [];
  for (const item of list) {
    const target = normalizeAiTarget(item);
    if (!target) continue;
    const key = targetKeyOf(target);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(target);
  }
  return out;
}

export function targetKeyOf(target: Pick<AiTargetForm, 'resourceId' | 'model' | 'type'>): string {
  return `${target.resourceId}-${target.model}-${target.type}`;
}

export function aiTypeShort(type: string): string {
  return AI_MODEL_TYPE_SHORT[type] || type;
}

export interface AiTargetResolution {
  target: AiTargetForm;
  resource: Resource | null;
  row: AiModelRowView | null;
  /** 目标无法唯一定位到模型行时的原因。 */
  issue: 'resource' | 'row' | 'ambiguous' | null;
  enabled: boolean;
  hasKey: boolean;
  available: boolean;
}

export const AI_TARGET_ISSUE_TEXT: Record<NonNullable<AiTargetResolution['issue']>, string> = {
  resource: '资源已删除或不是 AI 模型',
  row: '模型行已删除，或 model / 类型已变化',
  ambiguous: '同一资源存在多条相同 model + 类型，无法唯一定位',
};

export const AI_TARGET_STATUS_TEXT = {
  invalid: '目标已失效',
  resourceDisabled: '停用（资源）',
  rowDisabled: '停用（模型行）',
  noKey: '无密钥',
  ready: '可用',
  pending: '待校验',
} as const;

export type AiTargetStatusKey = keyof typeof AI_TARGET_STATUS_TEXT;

function targetEnabled(resource: Resource | null, row: AiModelRowView | null): boolean {
  return Boolean(resource?.enabled && row?.enabled);
}

function targetHasKey(resource: Resource | null): boolean {
  if (!resource) return false;
  return resource.ai?.auth === 'none' || Boolean(resource.ai?.hasKey);
}

/** 解析一个目标到唯一模型行；不访问网络。 */
export function resolveAiTarget(
  target: AiTargetForm,
  resource: Resource | null | undefined,
): AiTargetResolution {
  if (!resource || resource.kind !== 'ai_model') {
    return {
      target,
      resource: resource || null,
      row: null,
      issue: 'resource',
      enabled: false,
      hasKey: false,
      available: false,
    };
  }
  const model = target.model.trim();
  const rows = aiModelRows(resource.ai).filter(
    (row) => row.model === model && row.effectiveType === target.type,
  );
  if (!rows.length) {
    return {
      target,
      resource,
      row: null,
      issue: 'row',
      enabled: false,
      hasKey: targetHasKey(resource),
      available: false,
    };
  }
  if (rows.length > 1) {
    return {
      target,
      resource,
      row: null,
      issue: 'ambiguous',
      enabled: false,
      hasKey: targetHasKey(resource),
      available: false,
    };
  }
  const row = rows[0];
  const enabled = targetEnabled(resource, row);
  const hasKey = targetHasKey(resource);
  return {
    target,
    resource,
    row,
    issue: null,
    enabled,
    hasKey,
    available: enabled && hasKey,
  };
}

export function aiResourceMap(resources?: Resource[] | null): Map<number, Resource> | null {
  if (!resources) return null;
  return new Map(resources.map((resource) => [resource.id, resource]));
}

export function resolveAiTargets(
  targets: AiTargetForm[],
  resources?: Resource[] | Map<number, Resource> | null,
): AiTargetResolution[] {
  const map =
    resources instanceof Map
      ? resources
      : resources
        ? new Map(resources.map((resource) => [resource.id, resource]))
        : null;
  return targets.map((target) => resolveAiTarget(target, map?.get(target.resourceId)));
}

export function aiTargetStatus(resolution: AiTargetResolution): {
  key: AiTargetStatusKey;
  tone: 'success' | 'warn' | 'danger' | 'muted';
  text: string;
} {
  if (resolution.issue)
    return { key: 'invalid', tone: 'danger', text: AI_TARGET_STATUS_TEXT.invalid };
  if (!resolution.resource)
    return { key: 'pending', tone: 'muted', text: AI_TARGET_STATUS_TEXT.pending };
  if (!resolution.resource.enabled) {
    return { key: 'resourceDisabled', tone: 'warn', text: AI_TARGET_STATUS_TEXT.resourceDisabled };
  }
  if (!resolution.row?.enabled) {
    return { key: 'rowDisabled', tone: 'warn', text: AI_TARGET_STATUS_TEXT.rowDisabled };
  }
  if (!resolution.hasKey) {
    return { key: 'noKey', tone: 'warn', text: AI_TARGET_STATUS_TEXT.noKey };
  }
  return { key: 'ready', tone: 'success', text: AI_TARGET_STATUS_TEXT.ready };
}

export interface AiAggregateSummary {
  targets: number;
  names: number;
  healthy: number;
  available: number;
  invalid: number;
  /** 按目标类型汇总（只计可唯一定位的目标）。 */
  coverage: { type: string; count: number }[];
}

export function aiAggregateSummary(resolutions: AiTargetResolution[]): AiAggregateSummary {
  const names = new Set<string>();
  const coverage = new Map<string, number>();
  let healthy = 0;
  let available = 0;
  let invalid = 0;
  for (const resolution of resolutions) {
    if (resolution.issue) invalid += 1;
    if (!resolution.row) continue;
    for (const mapping of resolution.row.mappings) names.add(mapping);
    coverage.set(resolution.target.type, (coverage.get(resolution.target.type) || 0) + 1);
    if (resolution.available) {
      healthy += 1;
      available += 1;
    }
  }
  return {
    targets: resolutions.length,
    names: names.size,
    healthy,
    available,
    invalid,
    coverage: [...coverage.entries()].map(([type, count]) => ({ type, count })),
  };
}

/** 健康文案：X/Y；0 目标返回 —（不造 0/0）。 */
export function aiHealthText(summary: Pick<AiAggregateSummary, 'targets' | 'healthy'>): string {
  return summary.targets > 0 ? `${summary.healthy}/${summary.targets}` : '—';
}

export interface AiTargetGroupEntry {
  resolution: AiTargetResolution;
  index: number;
}

export interface AiTargetGroup {
  /** 对外名（mapping）；组顺序按 targets[] 首次出现。 */
  mapping: string;
  types: string[];
  entries: AiTargetGroupEntry[];
}

/** 按对外名分组：同一目标多对外名时在每个组各出现一次。 */
export function groupAiTargetsByMapping(resolutions: AiTargetResolution[]): AiTargetGroup[] {
  const groups = new Map<string, AiTargetGroup>();
  resolutions.forEach((resolution, index) => {
    if (!resolution.row) return;
    for (const mapping of resolution.row.mappings) {
      const group = groups.get(mapping);
      if (group) {
        group.entries.push({ resolution, index });
        if (!group.types.includes(resolution.target.type)) group.types.push(resolution.target.type);
      } else {
        groups.set(mapping, {
          mapping,
          types: [resolution.target.type],
          entries: [{ resolution, index }],
        });
      }
    }
  });
  return [...groups.values()];
}

export function aiTargetMappings(resolution: AiTargetResolution): string[] {
  const mappings = resolution.row?.mappings || [];
  return mappings.length ? mappings : [resolution.target.model];
}

export {
  aiAggregatesOf,
  aiLegacyInfo,
  aiLegacySummary,
  aiPublicModels,
} from './ai-aggregate-legacy';
export type { AiLegacyInfo, AiPublicModel } from './ai-aggregate-legacy';

/** 目标失效原因（保存错误提示用）。 */
export function aiTargetIssueMessage(resolution: AiTargetResolution, index: number): string {
  if (!resolution.issue) return '';
  return `目标 #${index + 1}：${AI_TARGET_ISSUE_TEXT[resolution.issue]}，保存前请移除或修复`;
}

function integerInRange(value: string, min: number, max: number): boolean {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max;
}

/**
 * 本地校验（服务端仍会最终校验）。resources=null 表示资源未加载：
 * 只校验形状/唯一/优先级/权重，不伪造失效。
 * 主备下 priority/weight 输入隐藏：不校验范围，避免不可见阻断；常规严格校验。
 */
export function validateAiTargets(
  targets: AiTargetForm[],
  resources?: Resource[] | Map<number, Resource> | null,
  mode: AiAggregateMode = 'regular',
): string[] {
  const errors: string[] = [];
  if (!targets.length) {
    errors.push('请至少添加一个目标');
    return errors;
  }
  const seen = new Set<string>();
  for (const target of targets) {
    const key = targetKeyOf(target);
    if (seen.has(key)) errors.push('同一目标不能重复添加');
    seen.add(key);
  }
  const unique = [...new Set(errors)];
  if (mode === 'regular') {
    if (targets.some((target) => !integerInRange(target.priority, 1, 100))) {
      unique.push('优先级需为 1–100 的整数');
    }
    if (targets.some((target) => !integerInRange(target.weight, 1, 100))) {
      unique.push('权重需为 1–100 的整数');
    }
  }
  if (resources) {
    const resolutions = resolveAiTargets(targets, resources);
    resolutions.forEach((resolution, index) => {
      const message = aiTargetIssueMessage(resolution, index);
      if (message) unique.push(message);
    });
  }
  return [...new Set(unique)];
}

export function aiTargetsPayload(targets: AiTargetForm[]): JsonObject[] {
  return targets.map((target) => ({
    resourceId: Number(target.resourceId),
    model: target.model.trim(),
    type: target.type,
    priority: Number(target.priority),
    weight: Number(target.weight),
  }));
}

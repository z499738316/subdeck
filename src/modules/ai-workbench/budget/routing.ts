/*
 * 聚合路由只读视图（Phase 4 批 4，06-decision-02 二）：
 * - 从 aggregates.config 解析 mode 与 targets（≤100 项）；未迁移旧配置（仅 modelIds）
 *   只返回 mode 与空目标列表（不读取资源表、不派生旧目标）；
 * - 字符串叶子随后经模板 redact 与投影复扫（URL / IPv4 归零、凭据样式失败关闭）。
 */
import { normalizeAiAggregateMode, normalizeTarget } from '../../../shared/ai/aggregate-targets.js';
import { isPlainObject } from '../../../shared/object.js';

export interface BudgetRoutingTarget {
  resourceId: number;
  model: string;
  targetType: string;
  mapping: string;
  priority: number;
  weight: number;
}

export interface BudgetRoutingView {
  mode: string;
  targets: BudgetRoutingTarget[];
}

export const ROUTING_TARGET_LIMIT = 100;

export function parseConfigObject(config: unknown): Record<string, unknown> {
  if (isPlainObject(config)) return config;
  if (typeof config !== 'string' || !config.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(config);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function readAggregateRouting(config: unknown): BudgetRoutingView {
  const source = parseConfigObject(config);
  const mode = normalizeAiAggregateMode(source.mode);
  const rawTargets = Array.isArray(source.targets) ? source.targets : [];
  const targets: BudgetRoutingTarget[] = [];
  for (const raw of rawTargets.slice(0, ROUTING_TARGET_LIMIT)) {
    if (!isPlainObject(raw)) continue;
    const { target } = normalizeTarget(raw);
    targets.push({
      resourceId: Number(target.resourceId) || 0,
      model: String(target.model ?? ''),
      targetType: String(target.type ?? ''),
      mapping: String(target.mapping ?? ''),
      priority: Number(target.priority) || 0,
      weight: Number(target.weight) || 0,
    });
  }
  return { mode, targets };
}

/** 聚合配置引用的资源集合（targets.resourceId + 旧配置 modelIds；用于按聚合过滤模型构成）。 */
export function aggregateResourceIds(config: unknown): number[] {
  const source = parseConfigObject(config);
  const ids = new Set<number>();
  for (const raw of Array.isArray(source.targets) ? source.targets : []) {
    if (!isPlainObject(raw)) continue;
    const id = Number(raw.resourceId);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  for (const raw of Array.isArray(source.modelIds) ? source.modelIds : []) {
    const id = Number(raw);
    if (Number.isSafeInteger(id) && id > 0) ids.add(id);
  }
  return [...ids].sort((a, b) => a - b);
}

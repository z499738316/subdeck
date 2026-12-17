/*
 * B3b aggregates 版本恢复合并：按共享脱敏标记回填当前凭据、稳定身份匹配数组与兜底清理。
 * 用户字面文本 •••• 原样保留；绝不把内部脱敏标记写回现网配置。
 */
import { isRecord, projectStoredSnapshot } from './version-content.js';
import type { VersionSnapshot } from './version-content.js';
import { mergeRedactedValue } from '../../../shared/version-redaction-merge.js';
import { sanitizeVersionValue } from '../../../shared/version-redaction.js';

export interface MutableSnapshotFields {
  config?: unknown;
  ruleIds?: unknown;
  options?: unknown;
  rulePolicies?: unknown;
}

export interface MergedSnapshotFields {
  config: Record<string, unknown>;
  ruleIds: unknown[];
  options: Record<string, unknown>;
  rulePolicies: Record<string, unknown>;
}

function mergeField(snapshot: unknown, current: unknown): unknown {
  const merged = mergeRedactedValue(snapshot, current);
  return merged.keep ? merged.value : undefined;
}

function mergeOrdinaryFields(
  kind: string,
  snapshot: VersionSnapshot,
  current: MutableSnapshotFields,
): MergedSnapshotFields {
  const currentConfig = isRecord(current.config) ? current.config : {};
  const rawConfig = mergeField(snapshot.config, currentConfig);
  const config = isRecord(rawConfig) ? rawConfig : {};
  if (kind === 'ai' && Object.hasOwn(currentConfig, 'budget')) {
    config.budget = currentConfig.budget;
  }
  const mergedRuleIds = mergeField(snapshot.ruleIds, current.ruleIds);
  const mergedOptions = mergeField(snapshot.options, current.options);
  const mergedPolicies = mergeField(snapshot.rulePolicies, current.rulePolicies);
  return {
    config,
    ruleIds: Array.isArray(mergedRuleIds) ? mergedRuleIds : [],
    options: isRecord(mergedOptions) ? mergedOptions : {},
    rulePolicies: isRecord(mergedPolicies) ? mergedPolicies : {},
  };
}

/**
 * 将快照与当前原始配置合并：脱敏标记按稳定路径/身份回填当前值，当前不存在则省略；
 * 恢复只写快照定义的配置字段，并保留当前 AI 预算。
 */
export function mergeAggregateVersionFields(
  kind: string,
  targetSnapshot: unknown,
  current: MutableSnapshotFields,
): MergedSnapshotFields {
  if (kind === 'profile') {
    const snapshot = isRecord(targetSnapshot) ? sanitizeVersionValue(targetSnapshot) : {};
    const merged = mergeRedactedValue(snapshot, isRecord(current.config) ? current.config : {});
    const config = merged.keep && isRecord(merged.value) ? merged.value : {};
    return {
      config,
      ruleIds: Array.isArray(current.ruleIds) ? [...current.ruleIds] : [],
      options: isRecord(current.options) ? { ...current.options } : {},
      rulePolicies: isRecord(current.rulePolicies) ? { ...current.rulePolicies } : {},
    };
  }
  const snapshot = projectStoredSnapshot(kind, targetSnapshot) as VersionSnapshot;
  return mergeOrdinaryFields(kind, snapshot, current);
}

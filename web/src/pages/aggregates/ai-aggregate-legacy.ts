/*
 * AI 聚合旧配置只读展示与公开模型派生（phase 2）。
 * 数据口径见 01 §3.2.5 / 02 §4.7；不显示内部 id / token。
 * 旧 scene 只兼容读取，不进入只读块或任何展示。
 */
import type { Aggregate, JsonObject } from '@/pages/aggregates/aggregate-types';
import type { AiTargetResolution } from './ai-aggregate-model';

/** 旧配置只读展示（不显示内部 id / token）。 */
export interface AiLegacyInfo {
  present: boolean;
  strategyLabel: string;
  members: number;
  weightsText: string;
  failoverOff: boolean;
}

const LEGACY_STRATEGY_LABELS: Record<string, string> = {
  first: '首个生效 → 主备',
  normal: '常规 → 常规',
  weighted: '权重 → 常规',
  random: '权重 → 常规',
  round_robin: '权重 → 常规',
};

export function aiLegacyInfo(config: unknown): AiLegacyInfo {
  const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  const record = source as JsonObject;
  const present = ['modelIds', 'strategy', 'failover', 'modelWeights'].some((key) =>
    Object.hasOwn(record, key),
  );
  const members = Array.isArray(record.modelIds) ? record.modelIds.length : 0;
  const weights =
    record.modelWeights &&
    typeof record.modelWeights === 'object' &&
    !Array.isArray(record.modelWeights)
      ? Object.keys(record.modelWeights as JsonObject).length
      : 0;
  return {
    present,
    strategyLabel: LEGACY_STRATEGY_LABELS[String(record.strategy || '')] || '未知策略',
    members,
    weightsText: weights > 0 ? '已继承到目标权重' : '未使用',
    failoverOff: record.failover === false,
  };
}

export function aiLegacySummary(info: AiLegacyInfo): string {
  return [info.strategyLabel, `${info.members} 个资源`].join(' · ');
}

export interface AiPublicModel {
  name: string;
  type: string;
}

/** 可用目标的对外名（方案 B：每目标一个对外名，按名+类型去重合并），供接入弹窗/信息展示。 */
export function aiPublicModels(resolutions: AiTargetResolution[]): AiPublicModel[] {
  const out: AiPublicModel[] = [];
  const seen = new Set<string>();
  for (const resolution of resolutions) {
    if (!resolution.available || !resolution.row) continue;
    const mapping = resolution.target.mapping;
    const key = `${mapping}\u0000${resolution.target.type}`;
    if (!mapping || seen.has(key)) continue;
    seen.add(key);
    out.push({ name: mapping, type: resolution.target.type });
  }
  return out;
}

/** 聚合卡/概览用：从现有聚合数组挑出 kind=ai。 */
export function aiAggregatesOf(aggregates: Aggregate[]): Aggregate[] {
  return aggregates.filter((aggregate) => aggregate.kind === 'ai');
}

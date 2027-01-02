/*
 * AI 聚合公开模型与列表辅助：供接入弹窗、卡片与信息展示使用，不显示内部 id / token。
 */
import type { Aggregate } from '@/pages/aggregates/aggregate-types';
import type { AiTargetResolution } from './ai-aggregate-model';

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

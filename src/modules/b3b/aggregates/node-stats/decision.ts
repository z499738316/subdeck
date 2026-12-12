/*
 * 变化计算与骤降判定（4.9.0 纯函数）：
 * UI 展示与通知共用同一口径；只比较同格式、同成员序列的相邻统计点。
 */

export const NODE_DROP_BASELINE_MS = 30 * 24 * 60 * 60 * 1000;

export interface NodeStatsPointLike {
  nodeCount: number;
  statsAt?: unknown;
  partial?: unknown;
  unchanged?: unknown;
  protocolCounts: Record<string, unknown>;
  regionCounts: Record<string, unknown>;
  [key: string]: unknown;
}

export interface NodeDropConfigLike {
  enabled?: unknown;
  minCount?: unknown;
  minPercent?: unknown;
  [key: string]: unknown;
}

export interface NodeChange {
  kind: 'first' | 'same' | 'changed';
  totalDelta?: number;
  percent?: number | null;
  previousCount?: number;
  protocolDelta?: Record<string, number>;
  regionDelta?: Record<string, number>;
}

function countDelta(
  previous: Record<string, unknown> = {},
  current: Record<string, unknown> = {},
): Record<string, number> {
  const keys = new Set([...Object.keys(previous), ...Object.keys(current)]);
  const delta: Record<string, number> = {};
  for (const key of keys) {
    const value = Number(current[key] || 0) - Number(previous[key] || 0);
    if (value !== 0) delta[key] = value;
  }
  return delta;
}

/** 与同序列上一点比较；首点返回 first，摘要相同返回 same。 */
export function computeChange(
  previous: NodeStatsPointLike | null | undefined,
  current: NodeStatsPointLike,
): NodeChange {
  if (!previous && !current.unchanged) return { kind: 'first' };
  if (current.unchanged) {
    return {
      kind: 'same',
      totalDelta: 0,
      percent: 0,
      previousCount: previous?.nodeCount ?? current.nodeCount,
      protocolDelta: {},
      regionDelta: {},
    };
  }
  if (!previous) return { kind: 'first' };
  const totalDelta = current.nodeCount - previous.nodeCount;
  const percent =
    previous.nodeCount > 0 ? (totalDelta / previous.nodeCount) * 100 : totalDelta === 0 ? 0 : null;
  return {
    kind: 'changed',
    totalDelta,
    percent,
    previousCount: previous.nodeCount,
    protocolDelta: countDelta(previous.protocolCounts, current.protocolCounts),
    regionDelta: countDelta(previous.regionCounts, current.regionCounts),
  };
}

function withinBaseline(previous: NodeStatsPointLike, current: NodeStatsPointLike): boolean {
  const before = Date.parse(String(previous.statsAt || ''));
  const at = Date.parse(String(current.statsAt || ''));
  if (!Number.isFinite(before) || !Number.isFinite(at)) return false;
  return at - before <= NODE_DROP_BASELINE_MS;
}

/**
 * 骤降判定：减少数 ≥ 绝对阈值且减少比例 ≥ 相对阈值，全部条件满足才触发。
 * previous 必须存在且与 current 同格式、同序列；current 不是部分结果；上一点 >0。
 */
export function shouldDrop({
  previous,
  current,
  config,
  sameSequence,
}: {
  previous?: NodeStatsPointLike | null;
  current?: NodeStatsPointLike | null;
  config?: NodeDropConfigLike | null;
  sameSequence?: boolean;
}): boolean {
  if (!config?.enabled || !previous || !current) return false;
  if (!sameSequence || current.partial) return false;
  if (!withinBaseline(previous, current)) return false;
  if (previous.nodeCount <= 0) return false;
  const dropped = previous.nodeCount - current.nodeCount;
  if (dropped < Number(config.minCount)) return false;
  const percent = (dropped / previous.nodeCount) * 100;
  return percent >= Number(config.minPercent);
}

/** 展示用百分比：四舍五入到整数；上一点为 0 时返回 null。 */
export function displayPercent(percent: number | null): number | null {
  return percent === null || !Number.isFinite(percent) ? null : Math.round(percent);
}

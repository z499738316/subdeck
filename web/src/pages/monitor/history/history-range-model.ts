import type { MetricsRange } from '../monitor-types';

/** 历史对话框范围枚举与默认值（非组件文件，避免 Fast Refresh 警告）。 */
export const HISTORY_RANGES: ReadonlyArray<{ value: MetricsRange; label: string }> = [
  { value: '1h', label: '1 小时' },
  { value: '24h', label: '24 小时' },
  { value: '7d', label: '7 天' },
  { value: '30d', label: '30 天' },
];

export const HISTORY_DEFAULT_RANGE: MetricsRange = '24h';

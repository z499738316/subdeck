import type { JsonObject, ResourceAi } from '@/lib/api-types';
import { aiModelRows } from '@/lib/ai-models';

export interface AvailabilityTotals {
  requests: number;
  ok: number;
  fail: number;
  attempted: number;
  availability: number | null;
  avgFirstByteMs: number;
  avgDurationMs: number;
  latencySamples: number;
  lastSeenAt: string | null;
}

export interface AvailabilityBucket extends AvailabilityTotals {
  bucket: string;
  label: string;
}

export interface AvailabilityData {
  resourceId: number | null;
  resourceName: string;
  model: string;
  range: string;
  since: string;
  labels: string[];
  buckets: AvailabilityBucket[];
  current: AvailabilityTotals;
  totals: AvailabilityTotals;
}

/** 「全部模型」选中值（Radix Select 不接受空字符串 value，请求时再映射回空）。 */
export const AVAILABILITY_ALL_MODELS = '__all__';

export interface AvailabilityModelOption {
  value: string;
  label: string;
}

/**
 * 可用性模型选择器选项：全部模型 + 资源内全部对外名（映射，含停用行）。
 * 对外名来源与资源列表/映射 Tab 一致（aiModelRows → mappings），去重保序。
 */
export function availabilityModelOptions(
  ai: ResourceAi | null | undefined,
): AvailabilityModelOption[] {
  const options: AvailabilityModelOption[] = [
    { value: AVAILABILITY_ALL_MODELS, label: '全部模型' },
  ];
  const seen = new Set<string>();
  for (const row of aiModelRows(ai)) {
    for (const mapping of row.mappings) {
      if (seen.has(mapping)) continue;
      seen.add(mapping);
      options.push({ value: mapping, label: mapping });
    }
  }
  return options;
}

/** 默认选中：首个映射；没有模型时回退「全部模型」。 */
export function defaultAvailabilityModel(ai: ResourceAi | null | undefined): string {
  return aiModelRows(ai)[0]?.mappings[0] || AVAILABILITY_ALL_MODELS;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function nullableNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function totalsOf(raw: unknown): AvailabilityTotals {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    requests: num(record.requests),
    ok: num(record.ok),
    fail: num(record.fail),
    attempted: num(record.attempted),
    availability: nullableNum(record.availability),
    avgFirstByteMs: num(record.avgFirstByteMs),
    avgDurationMs: num(record.avgDurationMs),
    latencySamples: num(record.latencySamples),
    lastSeenAt: str(record.lastSeenAt) || null,
  };
}

export function normalizeAvailability(raw: JsonObject | undefined): AvailabilityData {
  const input = raw || {};
  const buckets = Array.isArray(input.buckets)
    ? (input.buckets as unknown[]).map((item) => {
        const record = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        return {
          ...totalsOf(record),
          bucket: str(record.bucket),
          label: str(record.label),
        };
      })
    : [];
  return {
    resourceId: typeof input.resourceId === 'number' ? input.resourceId : null,
    resourceName: str(input.resourceName),
    model: str(input.model),
    range: str(input.range),
    since: str(input.since),
    labels: Array.isArray(input.labels) ? input.labels.map(String) : [],
    buckets,
    current: totalsOf(input.current),
    totals: totalsOf(input.totals),
  };
}

export function availabilityChartData(data: AvailabilityData): Record<string, unknown>[] {
  return data.buckets.map((bucket) => ({
    label: bucket.label,
    availabilityPct:
      bucket.availability === null ? null : Number((bucket.availability * 100).toFixed(1)),
  }));
}

export function latencyChartData(data: AvailabilityData): Record<string, unknown>[] {
  return data.buckets.map((bucket) => ({
    label: bucket.label,
    firstByteMs: bucket.latencySamples > 0 ? bucket.avgFirstByteMs : null,
  }));
}

export function latencyReadout(current: AvailabilityTotals): {
  label: string;
  value: number;
  samples: number;
} {
  if (current.avgFirstByteMs > 0) {
    return {
      label: '当前延迟（首字）',
      value: current.avgFirstByteMs,
      samples: current.latencySamples,
    };
  }
  return {
    label: '当前延迟（平均响应）',
    value: current.avgDurationMs,
    samples: current.latencySamples,
  };
}

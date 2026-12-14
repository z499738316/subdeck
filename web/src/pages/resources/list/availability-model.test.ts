import { describe, expect, it } from 'vitest';
import type { ResourceAvailabilityResponse } from '@/lib/contracts/generated';
import type { ResourceAi } from '@/lib/contracts/generated';
import {
  AVAILABILITY_ALL_MODELS,
  availabilityChartData,
  availabilityModelOptions,
  defaultAvailabilityModel,
  latencyChartData,
  latencyReadout,
  normalizeAvailability,
  type AvailabilityData,
} from './availability-model';

function rawData(): ResourceAvailabilityResponse {
  return {
    data: {
      resourceId: 5,
      resourceName: 'GPT',
      model: 'gpt-4.1',
      range: '24h',
      since: '2026-11-10T00:00:00.000Z',
      labels: ['10:00', '11:00'],
      buckets: [
        {
          bucket: '2026-11-10T10:00:00.000Z',
          label: '10:00',
          requests: 10,
          ok: 9,
          fail: 1,
          attempted: 10,
          availability: 0.9,
          avgFirstByteMs: 120,
          latencySamples: 8,
        },
        {
          bucket: '2026-11-10T11:00:00.000Z',
          label: '11:00',
          requests: 0,
          ok: 0,
          fail: 0,
          attempted: 0,
          availability: null,
          avgFirstByteMs: 0,
          latencySamples: 0,
        },
      ],
      current: {
        requests: 4,
        ok: 3,
        fail: 1,
        attempted: 4,
        availability: 0.75,
        avgFirstByteMs: 88,
        latencySamples: 3,
        lastSeenAt: '2026-11-10T11:20:00.000Z',
      },
      totals: {
        requests: 10,
        ok: 9,
        fail: 1,
        attempted: 10,
        availability: 0.9,
        avgFirstByteMs: 120,
        latencySamples: 8,
        lastSeenAt: '2026-11-10T10:59:00.000Z',
      },
    },
  };
}

describe('normalizeAvailability', () => {
  it('parses buckets, current and totals', () => {
    const data = normalizeAvailability(rawData());
    expect(data.resourceId).toBe(5);
    expect(data.model).toBe('gpt-4.1');
    expect(data.buckets).toHaveLength(2);
    expect(data.buckets[1].availability).toBeNull();
    expect(data.current.availability).toBe(0.75);
    expect(data.totals.attempted).toBe(10);
  });

  it('keeps empty buckets and zero totals', () => {
    const data = normalizeAvailability({
      data: {
        resourceId: 0,
        resourceName: '',
        model: '',
        range: '24h',
        since: '',
        labels: [],
        buckets: [],
        current: {},
        totals: {},
      },
    });
    expect(data.buckets).toEqual([]);
    expect(data.current.requests).toBe(0);
    expect(data.current.availability).toBeNull();
    expect(data.labels).toEqual([]);
  });
});

describe('availabilityModelOptions', () => {
  const ai = {
    model: '',
    modelType: 'chat',
    models: [
      {
        model: 'glm-5',
        mappings: ['glm-5', 'glm-5-latest'],
        enabled: true,
        type: 'chat',
        endpoints: [],
      },
      {
        model: 'bge-m3',
        mappings: ['bge-m3'],
        enabled: false,
        type: 'embedding',
        endpoints: [],
      },
    ],
  };

  it('提供「全部模型」+ 资源内每个映射（含停用行），默认首个映射', () => {
    expect(availabilityModelOptions(ai)).toEqual([
      { value: AVAILABILITY_ALL_MODELS, label: '全部模型' },
      { value: 'glm-5', label: 'glm-5' },
      { value: 'glm-5-latest', label: 'glm-5-latest' },
      { value: 'bge-m3', label: 'bge-m3' },
    ]);
    expect(defaultAvailabilityModel(ai)).toBe('glm-5');
  });

  it('旧单模型（仅 ai.model）回退为单映射', () => {
    const legacy: ResourceAi = { model: 'legacy-model' };
    expect(availabilityModelOptions(legacy)).toEqual([
      { value: AVAILABILITY_ALL_MODELS, label: '全部模型' },
      { value: 'legacy-model', label: 'legacy-model' },
    ]);
    expect(defaultAvailabilityModel(legacy)).toBe('legacy-model');
  });

  it('没有模型时只有「全部模型」', () => {
    const empty: ResourceAi = { model: '', models: [] };
    expect(availabilityModelOptions(empty)).toEqual([
      { value: AVAILABILITY_ALL_MODELS, label: '全部模型' },
    ]);
    expect(defaultAvailabilityModel(empty)).toBe(AVAILABILITY_ALL_MODELS);
    expect(defaultAvailabilityModel(null)).toBe(AVAILABILITY_ALL_MODELS);
  });
});

describe('chart data', () => {
  const data = normalizeAvailability(rawData());

  it('maps availability percentages and keeps null buckets disconnected', () => {
    expect(availabilityChartData(data)).toEqual([
      { label: '10:00', availabilityPct: 90 },
      { label: '11:00', availabilityPct: null },
    ]);
  });

  it('maps first-byte latency only when the bucket has samples', () => {
    expect(latencyChartData(data)).toEqual([
      { label: '10:00', firstByteMs: 120 },
      { label: '11:00', firstByteMs: null },
    ]);
  });
});

describe('latencyReadout', () => {
  it('prefers first-byte latency when present', () => {
    const data: AvailabilityData = normalizeAvailability(rawData());
    expect(latencyReadout(data.current)).toEqual({
      label: '当前延迟（首字）',
      value: 88,
      samples: 3,
    });
  });

  it('falls back to average duration when no first-byte samples exist', () => {
    expect(
      latencyReadout({
        requests: 1,
        ok: 1,
        fail: 0,
        attempted: 1,
        availability: 1,
        avgFirstByteMs: 0,
        avgDurationMs: 250,
        latencySamples: 0,
        lastSeenAt: null,
      }),
    ).toEqual({ label: '当前延迟（平均响应）', value: 250, samples: 0 });
  });
});

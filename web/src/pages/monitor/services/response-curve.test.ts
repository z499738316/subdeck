import { describe, expect, it } from 'vitest';
import type { MonitorChartPoint } from '../monitor-types';
import {
  RESPONSE_BUCKET_MS,
  bucketResponsePoints,
  responseChartAriaLabel,
  responseChartRows,
  responseSummaryText,
  responseTableRows,
  summarizeResponseBuckets,
} from './response-curve';

const NOW = new Date(2026, 11, 3, 12, 0, 0).getTime();
const START = NOW - 24 * 60 * 60 * 1000;

describe('响应曲线桶聚合', () => {
  it('24h × 5 分钟共 288 桶，同桶取平均，缺失桶为 null', () => {
    const bucketAt = START + 280 * RESPONSE_BUCKET_MS;
    const points: MonitorChartPoint[] = [
      { at: bucketAt + 1_000, ms: 100 },
      { at: bucketAt + 2 * 60_000, ms: 200 },
      { at: NOW - 60_000, ms: 300 },
    ];
    const buckets = bucketResponsePoints(points, NOW);
    expect(buckets).toHaveLength(288);
    expect(buckets[280].ms).toBe(150);
    expect(buckets[281].ms).toBeNull();
    expect(buckets[286].ms).toBeNull();
    expect(buckets[287].ms).toBe(300);
  });

  it('窗口外、负值与非有限值被忽略', () => {
    const points: MonitorChartPoint[] = [
      { at: START - 1, ms: 100 },
      { at: NOW + 1, ms: 100 },
      { at: NOW - 1_000, ms: -1 },
      { at: Number.NaN, ms: 10 },
    ];
    const buckets = bucketResponsePoints(points, NOW);
    expect(buckets.every((bucket) => bucket.ms === null)).toBe(true);
  });

  it('摘要：当前取最新有效桶，最低/最高与有效点', () => {
    const summary = summarizeResponseBuckets(
      bucketResponsePoints(
        [
          { at: START + 10 * RESPONSE_BUCKET_MS, ms: 1_240 },
          { at: START + 20 * RESPONSE_BUCKET_MS, ms: 88 },
          { at: NOW - 60_000, ms: 212 },
        ],
        NOW,
      ),
    );
    expect(summary).toEqual({ state: 'ready', valid: 3, current: 212, min: 88, max: 1_240 });
    expect(responseSummaryText(summary)).toBe(
      '当前 212 ms · 最低 88 ms · 最高 1,240 ms · 3 个有效点',
    );
    expect(responseChartAriaLabel(summary)).toContain('当前 212 毫秒');
    expect(responseChartAriaLabel(summary)).toContain('最低 88 毫秒');
    expect(responseChartAriaLabel(summary)).toContain('最高 1240 毫秒');
    expect(responseChartAriaLabel(summary)).toContain('3 个有效点');
  });
});

describe('响应曲线空态与表格', () => {
  it('无成功心跳为暂无最近数据', () => {
    const summary = summarizeResponseBuckets(bucketResponsePoints([], NOW));
    expect(summary.state).toBe('empty');
    expect(summary.valid).toBe(0);
    expect(responseSummaryText(summary)).toBe('暂无最近数据');
    expect(responseChartAriaLabel(summary)).toBe('最近 24 小时响应时间曲线：暂无最近数据');
  });

  it('少于 2 个有效点为正在积累数据', () => {
    const buckets = bucketResponsePoints([{ at: NOW - 60_000, ms: 212 }], NOW);
    const summary = summarizeResponseBuckets(buckets);
    expect(summary.state).toBe('accumulating');
    expect(responseSummaryText(summary)).toBe('正在积累数据');
    expect(responseChartAriaLabel(summary)).toContain('正在积累数据');
    expect(responseChartAriaLabel(summary)).toContain('1 个有效点');
  });

  it('图表行保留缺失桶为 null，表格只列有效桶', () => {
    const buckets = bucketResponsePoints(
      [
        { at: START + 10 * RESPONSE_BUCKET_MS, ms: 212.4 },
        { at: NOW - 60_000, ms: 88.6 },
      ],
      NOW,
    );
    const rows = responseChartRows(buckets);
    expect(rows).toHaveLength(288);
    expect(rows[10]['响应 ms']).toBe(212);
    expect(rows[11]['响应 ms']).toBeNull();
    const table = responseTableRows(buckets);
    expect(table).toHaveLength(2);
    expect(table[0]).toEqual({ 时间: rows[10]['时间'], '响应 ms': 212 });
    expect(table[1]['响应 ms']).toBe(89);
  });
});

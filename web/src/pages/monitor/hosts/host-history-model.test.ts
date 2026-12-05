import { expect, it } from 'vitest';
import type { MetricsSeries } from '../monitor-types';
import { seriesPoints } from '../history/history-model';
import { buildHostHistory } from './host-history-model';

function series(metric: string, points: [number, number][]): MetricsSeries {
  return { metric, points };
}

const FULL: MetricsSeries[] = [
  series('subdeck_host_cpu_percent', [
    [100, 10],
    [160, 20],
  ]),
  series('subdeck_host_load1', [
    [100, 0.4],
    [160, 0.6],
  ]),
  series('subdeck_host_load5', [[160, 0.8]]),
  series('subdeck_host_load15', [[160, 0.9]]),
  series('subdeck_host_memory_used_bytes', [
    [100, 250],
    [160, 500],
  ]),
  series('subdeck_host_memory_total_bytes', [
    [100, 1000],
    [160, 1000],
  ]),
  series('subdeck_host_disk_used_bytes', [
    [100, 300],
    [160, 300],
  ]),
  series('subdeck_host_disk_total_bytes', [
    [100, 1000],
    [160, 0],
  ]),
  series('subdeck_host_network_receive_bytes_per_second', [
    [100, 1024],
    [160, 2048 * 1024],
  ]),
  series('subdeck_host_network_transmit_bytes_per_second', [[160, 1024 * 1024]]),
  series('subdeck_host_uptime_seconds', [[160, 3600]]),
  series('subdeck_host_latency_ms', [
    [100, 18],
    [160, 24],
  ]),
  series('subdeck_host_packet_loss_percent', [[160, 0]]),
];

it('固定 7 组顺序与摘要；网络换算 MB/s 并保留两条序列', () => {
  const { groups, hasAnyData } = buildHostHistory(FULL, '24h');
  expect(hasAnyData).toBe(true);
  expect(groups.map((group) => group.key)).toEqual([
    'cpu',
    'load',
    'memory',
    'disk',
    'network',
    'latency',
    'loss',
  ]);
  expect(groups[0].summary).toBe('最近 20.0% · 最低 10.0% · 最高 20.0%');
  expect(groups[1].series.map((item) => item.label)).toEqual(['1 分钟', '5 分钟', '15 分钟']);
  expect(groups[1].summary).toBe('最近 0.60 / 0.80 / 0.90 · 最高 0.60（1 分钟）');
  expect(groups[2].summary).toBe('最近 50.0% · 最低 25.0% · 最高 50.0%');
  // 磁盘 total=0 的时间点被跳过，只剩第一个点。
  expect(groups[3].rows).toHaveLength(1);
  expect(groups[3].summary).toBe('最近 30.0% · 最低 30.0% · 最高 30.0%');
  expect(groups[4].title).toBe('网络速率（MB/s）');
  expect(groups[4].series.map((item) => item.label)).toEqual(['下行', '上行']);
  expect(groups[4].summary).toContain('峰值 2.0 MB/s');
  expect(groups[5].summary).toBe('最近 24 ms · 平均 21 ms · 最高 24 ms');
  expect(groups[6].summary).toBe('最近 0.0% · 最高 0.0%');
  expect(groups[0].yDomain).toEqual([0, 100]);
  expect(groups[0].chartAriaLabel).toContain('CPU 使用率（%）折线图，24 小时');
});

it('缺失组 hasData=false 且 rows 为空；整体无数据返回空态信号', () => {
  const { groups, hasAnyData } = buildHostHistory([], '1h');
  expect(hasAnyData).toBe(false);
  expect(groups).toHaveLength(7);
  expect(groups.every((group) => !group.hasData && group.rows.length === 0)).toBe(true);
  expect(groups[0].chartAriaLabel).toContain('暂无数据');
});

it('seriesPoints 合并标签变体、按时间升序并过滤非有限值', () => {
  const points = seriesPoints(
    [
      series('m', [
        [160, 2],
        [100, 1],
      ]),
      series('m', [
        [160, 3],
        [Number.NaN, 4] as unknown as [number, number],
        [220, Number.POSITIVE_INFINITY],
      ]),
    ],
    'm',
  );
  expect(points).toEqual([
    [100, 1],
    [160, 3],
  ]);
});

it('CPU 使用率 0 是有效值，不当作缺失', () => {
  const { groups } = buildHostHistory([series('subdeck_host_cpu_percent', [[100, 0]])], '1h');
  expect(groups[0].hasData).toBe(true);
  expect(groups[0].summary).toContain('0.0%');
  expect(groups[0].rows[0].value).toBe(0);
});

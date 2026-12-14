import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveNetworkRates,
  normalizeHostSeries,
  normalizeServiceSeries,
  parseMetricsQuery,
} from '../src/modules/vm-metrics/query-range.js';
import { HOST_METRICS, SERVICE_METRICS } from '../src/modules/vm-metrics/prometheus.js';

/*
 * 查询参数与序列派生（AC-04）：range/step 边界、step 提升、网络重置/缺口、
 * 服务桶聚合语义、按 ID 合并标签变体、非有限值过滤。
 */
const q = (search: string) => new URLSearchParams(search);

test('parseMetricsQuery：默认值与 step 提升/回显', () => {
  assert.deepEqual(parseMetricsQuery(q('')), {
    range: '1h',
    step: 60,
    effectiveStep: 60,
    rangeSeconds: 3600,
  });
  assert.equal(parseMetricsQuery(q('range=24h')).effectiveStep, 300);
  assert.equal(parseMetricsQuery(q('range=7d')).effectiveStep, 1800);
  assert.equal(parseMetricsQuery(q('range=30d')).effectiveStep, 7200);
  assert.equal(parseMetricsQuery(q('range=1h&step=30')).effectiveStep, 30);
  assert.equal(parseMetricsQuery(q('range=1h&step=3600')).effectiveStep, 3600);
  // 30d + step=60 提升到 2592s（约 1000 点）；7d + step=30 提升到 605s。
  assert.equal(parseMetricsQuery(q('range=30d&step=60')).effectiveStep, 2592);
  assert.equal(parseMetricsQuery(q('range=7d&step=30')).effectiveStep, 605);
  assert.equal(parseMetricsQuery(q('range=30d&step=2592')).effectiveStep, 2592);
});

test('parseMetricsQuery：非法 range/step 返回 400 可识别 code', () => {
  for (const search of ['range=2h', 'range=', 'range=1H']) {
    assert.throws(
      () => parseMetricsQuery(q(search)),
      (err: { status?: number; extra?: { code?: string } }) =>
        err.status === 400 && err.extra?.code === 'invalid_range',
      search,
    );
  }
  for (const search of ['step=29', 'step=0', 'step=86401', 'step=1.5', 'step=abc', 'step=-1']) {
    assert.throws(
      () => parseMetricsQuery(q(search)),
      (err: { status?: number; extra?: { code?: string } }) =>
        err.status === 400 && err.extra?.code === 'invalid_step',
      search,
    );
  }
});

test('normalizeHostSeries：固定指标、按时间合并标签变体、空序列丢弃', () => {
  const raw = [
    {
      metric: { __name__: HOST_METRICS.cpu, host_name: 'old' },
      points: [
        [100, 10],
        [160, 20],
      ],
    },
    {
      metric: { __name__: HOST_METRICS.cpu, host_name: 'new' },
      points: [
        [160, 25],
        [220, 30],
      ],
    },
    { metric: { __name__: HOST_METRICS.up }, points: [[160, 1]] },
    { metric: { __name__: 'evil_metric' }, points: [[160, 1]] },
    { metric: { __name__: HOST_METRICS.latency }, points: [] },
  ];
  const series = normalizeHostSeries(raw, 60);
  assert.deepEqual(
    series.map((item) => item.metric),
    [HOST_METRICS.cpu, HOST_METRICS.up],
  );
  const cpu = series[0];
  assert.deepEqual(cpu.points, [
    [100, 10],
    [160, 25],
    [220, 30],
  ]);
  assert.ok(!series.some((item) => item.metric === HOST_METRICS.latency), '空序列不返回');
  assert.ok(!series.some((item) => item.metric === 'evil_metric'), '白名单外指标过滤');
});

test('deriveNetworkRates：正常速率、计数器归零跳过、缺口跨步跳过、首点无速率', () => {
  const normal = deriveNetworkRates(
    [
      [0, 1000],
      [60, 1600],
      [120, 2200],
    ],
    60,
  );
  assert.deepEqual(normal, [
    [60, 10],
    [120, 10],
  ]);
  const reset = deriveNetworkRates(
    [
      [0, 1000],
      [60, 500],
      [120, 900],
    ],
    60,
  );
  assert.deepEqual(reset, [[120, (900 - 500) / 60]]);
  const gap = deriveNetworkRates(
    [
      [0, 1000],
      [600, 5000],
      [660, 5200],
    ],
    60,
  );
  assert.deepEqual(gap, [[660, (5200 - 5000) / 60]], '跨缺口不计算，仅保留紧邻点');
});

test('normalizeHostSeries：网络累计值转为 B/s 派生序列', () => {
  const raw = [
    {
      metric: { __name__: HOST_METRICS.networkReceiveTotal },
      points: [
        [0, 1000],
        [60, 7000],
      ],
    },
    {
      metric: { __name__: HOST_METRICS.networkTransmitTotal },
      points: [
        [0, 500],
        [60, 2500],
      ],
    },
  ];
  const series = normalizeHostSeries(raw, 60);
  const receive = series.find(
    (item) => item.metric === 'subdeck_host_network_receive_bytes_per_second',
  );
  const transmit = series.find(
    (item) => item.metric === 'subdeck_host_network_transmit_bytes_per_second',
  );
  assert.ok(receive);
  assert.ok(transmit);
  assert.deepEqual(receive.points, [[60, 100]]);
  assert.deepEqual(transmit.points, [[60, 2000 / 60]]);
  assert.ok(!series.some((item) => item.metric === HOST_METRICS.networkReceiveTotal));
});

test('normalizeServiceSeries：可用率 0% 有效、无样本断线、HTTP/证书仅 http 类型', () => {
  const results = {
    availability: [
      {
        metric: { name: 'a' },
        points: [
          [0, 0],
          [60, 100],
        ],
      },
      { metric: { name: 'b' }, points: [[120, 50]] },
    ],
    latency: [
      {
        metric: {},
        points: [
          [0, 20],
          [60, 40],
        ],
      },
    ],
    httpStatus: [
      {
        metric: {},
        points: [
          [0, 200],
          [60, 500],
        ],
      },
    ],
    cert: [{ metric: {}, points: [[60, 1_800_000_000]] }],
  };
  const http = normalizeServiceSeries(results, 'http');
  assert.deepEqual(
    http.map((item) => item.metric),
    [
      'subdeck_service_availability_percent',
      SERVICE_METRICS.latency,
      SERVICE_METRICS.httpStatus,
      SERVICE_METRICS.certExpires,
    ],
  );
  assert.deepEqual(http[0].points, [
    [0, 0],
    [60, 100],
    [120, 50],
  ]);

  const tcp = normalizeServiceSeries(results, 'tcp');
  assert.deepEqual(
    tcp.map((item) => item.metric),
    ['subdeck_service_availability_percent', SERVICE_METRICS.latency],
  );
});

test('normalizeServiceSeries：过滤非有限/越界值；空结果返回空数组', () => {
  const dirty = {
    availability: [
      {
        metric: {},
        points: [
          [0, 120],
          [60, Number.NaN],
          [120, 33.3],
        ],
      },
    ],
    latency: [{ metric: {}, points: [[0, -1]] }],
  };
  const series = normalizeServiceSeries(dirty, 'http');
  assert.deepEqual(series[0].points, [[120, 33.3]]);
  assert.deepEqual(normalizeServiceSeries({}, 'tcp'), []);
});

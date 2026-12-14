import { describe, expect, it } from 'vitest';
import type { MetricsSeries } from '../monitor-types';
import { buildServiceHistory } from './service-history-model';

function series(metric: string, points: [number, number][]): MetricsSeries {
  return { metric, points };
}

const HTTP_SERIES: MetricsSeries[] = [
  series('subdeck_service_availability_percent', [
    [100, 100],
    [160, 0],
    [220, 50],
  ]),
  series('subdeck_service_latency_ms', [
    [100, 20],
    [160, 40],
  ]),
  series('subdeck_service_http_status', [
    [100, 200],
    [160, 500],
    [220, 200],
  ]),
  series('subdeck_service_cert_expires_timestamp_seconds', [
    [100, 100 + 10 * 86400],
    [160, 160 + 40 * 86400],
  ]),
];

describe('服务历史模型', () => {
  it('HTTP：4 组；可用率 0% 有效；状态码 stepAfter；非 2xx 计数', () => {
    const { groups, hasAnyData } = buildServiceHistory(HTTP_SERIES, 'http', '24h');
    expect(hasAnyData).toBe(true);
    expect(groups.map((group) => group.key)).toEqual(['availability', 'latency', 'http', 'cert']);
    expect(groups[0].summary).toBe('最近 50.0% · 最低 0.0%');
    expect(groups[0].yDomain).toEqual([0, 100]);
    expect(groups[1].summary).toBe('最近 40 ms · 平均 30 ms · 最高 40 ms');
    expect(groups[2].curve).toBe('stepAfter');
    expect(groups[2].summary).toBe('最近 200 · 非 2xx 1 个时段');
    expect(groups[2].summaryTone).toBeUndefined();
  });

  it('证书：按样本时间计算剩余天数，30 天内 warn，过期 danger', () => {
    const warn = buildServiceHistory(
      [series('subdeck_service_cert_expires_timestamp_seconds', [[100, 100 + 20 * 86400]])],
      'http',
      '7d',
    );
    const cert = warn.groups.find((group) => group.key === 'cert');
    expect(cert?.summary).toBe('剩余 20 天 · 最低 20 天（30 天内到期）');
    expect(cert?.summaryTone).toBe('warn');

    const expired = buildServiceHistory(
      [series('subdeck_service_cert_expires_timestamp_seconds', [[1000, 500]])],
      'http',
      '1h',
    );
    const expiredCert = expired.groups.find((group) => group.key === 'cert');
    expect(expiredCert?.summary).toBe('过期');
    expect(expiredCert?.summaryTone).toBe('danger');
  });

  it('非 HTTP 不渲染状态码与证书组；证书无点时不渲染证书组', () => {
    const tcp = buildServiceHistory(HTTP_SERIES, 'tcp', '24h');
    expect(tcp.groups.map((group) => group.key)).toEqual(['availability', 'latency']);
    const noCert = buildServiceHistory(
      [series('subdeck_service_http_status', [[100, 200]])],
      'http',
      '24h',
    );
    expect(noCert.groups.map((group) => group.key)).toEqual(['availability', 'latency', 'http']);
    expect(noCert.groups[0].hasData).toBe(false);
    expect(noCert.groups[0].rows).toEqual([]);
    expect(noCert.groups[0].chartAriaLabel).toContain('暂无数据');
  });

  it('无任何数据：hasAnyData=false；HTTP 组仍保留标题位', () => {
    const { groups, hasAnyData } = buildServiceHistory([], 'http', '1h');
    expect(hasAnyData).toBe(false);
    expect(groups.map((group) => group.key)).toEqual(['availability', 'latency', 'http']);
    expect(groups.every((group) => group.hasData === false)).toBe(true);
  });
});

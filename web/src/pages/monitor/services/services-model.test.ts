import { describe, expect, it } from 'vitest';
import type { MonitorHeartbeat, MonitorItem } from '../monitor-types';
import {
  certificateState,
  filterMonitors,
  formatAvailability,
  formatResponseMs,
  heartbeatAriaLabel,
  heartbeatCounts,
  intervalLabel,
  lastCheckedLabel,
  monitorErrorLabel,
  monitorErrorLabelOrDash,
  monitorRelativeTime,
  overallStatusLabel,
  overallStatusOf,
  rowResponseText,
  sortMonitors,
  summarizeTarget,
} from './services-model';

const NOW = new Date(2026, 11, 3, 12, 0, 0).getTime();

function makeMonitor(overrides: Partial<MonitorItem> = {}): MonitorItem {
  return {
    id: 1,
    name: 'NAS 面板',
    group: '家庭',
    type: 'http',
    status: 'up',
    targetSummary: 'https://nas.example.com:5001',
    method: 'GET',
    expectedStatus: 200,
    intervalSeconds: 60,
    timeoutSeconds: 10,
    retries: 2,
    notifyEnabled: true,
    enabled: true,
    lastCheckedAt: new Date(NOW - 60_000).toISOString(),
    lastResponseMs: 42,
    lastErrorType: '',
    lastFailureReason: '',
    assertionCount: 0,
    assertions: null,
    maintenance: null,
    lastHttpStatus: 200,
    certExpiresAt: null,
    availability24h: 99.42,
    availability30d: 99.87,
    heartbeats: [],
    ...overrides,
  };
}

function makeHeartbeat(overrides: Partial<MonitorHeartbeat> = {}): MonitorHeartbeat {
  return {
    status: 'up',
    checkedAt: new Date(NOW - 60_000).toISOString(),
    responseMs: 42,
    attempts: 1,
    errorType: '',
    httpStatus: 200,
    ...overrides,
  };
}

describe('服务状态与错误类型', () => {
  it('状态与错误类型映射为中文，未知类型回退未知错误', () => {
    expect(monitorErrorLabel('dns')).toBe('DNS 解析失败');
    expect(monitorErrorLabel('timeout')).toBe('连接超时');
    expect(monitorErrorLabel('refused')).toBe('连接被拒绝');
    expect(monitorErrorLabel('reset')).toBe('连接被重置');
    expect(monitorErrorLabel('tls')).toBe('证书错误');
    expect(monitorErrorLabel('http_status')).toBe('状态码不符');
    expect(monitorErrorLabel('redirect')).toBe('重定向异常');
    expect(monitorErrorLabel('blocked_target')).toBe('目标被阻止');
    expect(monitorErrorLabel('invalid_target')).toBe('目标无效');
    expect(monitorErrorLabel('something_new')).toBe('未知错误');
    expect(monitorErrorLabel('')).toBe('');
    expect(monitorErrorLabelOrDash('')).toBe('—');
  });

  it('可用率两位小数，100% 与 0% 省略小数，缺失为 —', () => {
    expect(formatAvailability(99.42)).toBe('99.42%');
    expect(formatAvailability(100)).toBe('100%');
    expect(formatAvailability(99.999)).toBe('100%');
    expect(formatAvailability(0)).toBe('0%');
    expect(formatAvailability(null)).toBe('—');
    expect(formatAvailability(undefined)).toBe('—');
  });

  it('响应毫秒整数且大于 999 加千分位', () => {
    expect(formatResponseMs(212)).toBe('212 ms');
    expect(formatResponseMs(1240)).toBe('1,240 ms');
    expect(formatResponseMs(null)).toBe('—');
  });

  it('间隔文案固定为每 N 秒', () => {
    expect(intervalLabel(60)).toBe('每 60 秒');
    expect(intervalLabel(300)).toBe('每 300 秒');
  });
});

describe('证书剩余天数', () => {
  it('无证书为 —，今天到期、过期与 ≤30 天警示', () => {
    expect(certificateState(null, NOW)).toEqual({ text: '—', tone: 'default' });
    expect(certificateState(new Date(NOW + 3_600_000).toISOString(), NOW)).toEqual({
      text: '今天到期',
      tone: 'warn',
    });
    expect(certificateState(new Date(NOW - 60_000).toISOString(), NOW)).toEqual({
      text: '过期',
      tone: 'danger',
    });
    expect(certificateState(new Date(NOW + 29 * 86_400_000 + 60_000).toISOString(), NOW)).toEqual({
      text: '剩余 29 天',
      tone: 'warn',
    });
    expect(certificateState(new Date(NOW + 87 * 86_400_000 + 60_000).toISOString(), NOW)).toEqual({
      text: '剩余 87 天',
      tone: 'default',
    });
  });
});

describe('相对时间与最后检查', () => {
  it('刚刚/分钟/小时/天', () => {
    expect(monitorRelativeTime(new Date(NOW - 5_000).toISOString(), NOW)).toBe('刚刚');
    expect(monitorRelativeTime(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe('5 分钟前');
    expect(monitorRelativeTime(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe('3 小时前');
    expect(monitorRelativeTime(new Date(NOW - 2 * 86_400_000).toISOString(), NOW)).toBe('2 天前');
    expect(monitorRelativeTime(null, NOW)).toBe('—');
  });

  it('待检测/暂停/环境不支持使用固定文案', () => {
    expect(lastCheckedLabel(makeMonitor({ status: 'pending', lastCheckedAt: null }), NOW)).toBe(
      '等待首次探测',
    );
    expect(lastCheckedLabel(makeMonitor({ status: 'paused' }), NOW)).toBe('暂停期间不探测');
    expect(lastCheckedLabel(makeMonitor({ status: 'unsupported' }), NOW)).toBe('未探测');
    expect(lastCheckedLabel(makeMonitor({ lastCheckedAt: null }), NOW)).toBe('—');
  });

  it('离线与待检测的响应显示 —，其余显示最近成功响应', () => {
    expect(rowResponseText(makeMonitor({ status: 'down' }))).toBe('—');
    expect(rowResponseText(makeMonitor({ status: 'pending', lastResponseMs: null }))).toBe('—');
    expect(rowResponseText(makeMonitor({ lastResponseMs: 212 }))).toBe('212 ms');
  });
});

describe('目标摘要', () => {
  it('HTTP 仅保留协议、host 与端口', () => {
    expect(summarizeTarget('http', 'https://user:pass@nas.example.com:5001/health?x=1#top')).toBe(
      'https://nas.example.com:5001',
    );
    expect(summarizeTarget('http', 'http://example.com')).toBe('http://example.com');
    expect(summarizeTarget('http', 'http://[::1]:8080/path')).toBe('http://[::1]:8080');
  });

  it('TCP/Ping 去掉路径与查询', () => {
    expect(summarizeTarget('tcp', 'db.example.com:3306')).toBe('db.example.com:3306');
    expect(summarizeTarget('tcp', 'db.example.com:3306/path?q=1')).toBe('db.example.com:3306');
    expect(summarizeTarget('ping', 'nas.example.com')).toBe('nas.example.com');
    expect(summarizeTarget('ping', 'nas.example.com/')).toBe('nas.example.com');
    expect(summarizeTarget('http', '   ')).toBe('—');
  });
});

describe('整体状态优先级', () => {
  it('任一离线→异常；否则待检测→检测中；无正常→无可用监控；否则正常', () => {
    const base = { total: 5, up: 3, down: 0, paused: 1, unsupported: 1, pending: 0 };
    expect(overallStatusOf({ ...base, down: 1 })).toBe('abnormal');
    expect(overallStatusOf({ ...base, down: 0, pending: 1 })).toBe('checking');
    expect(overallStatusOf({ ...base, up: 0, pending: 0 })).toBe('none');
    expect(overallStatusOf({ ...base, up: 4 })).toBe('normal');
    expect(overallStatusOf({ total: 0, up: 0, down: 0, pending: 0 })).toBe('none');
    expect(overallStatusLabel('abnormal')).toBe('异常');
  });
});

describe('筛选与排序', () => {
  const items = [
    makeMonitor({ id: 1, name: 'Bravo', group: '', status: 'up', availability24h: 99 }),
    makeMonitor({ id: 2, name: 'alpha', group: '家庭', status: 'down', availability24h: 100 }),
    makeMonitor({ id: 3, name: 'Charlie', group: '网络', status: 'paused', availability24h: null }),
    makeMonitor({ id: 4, name: 'delta', group: '家庭', status: 'pending', availability24h: 98 }),
    makeMonitor({ id: 5, name: 'Echo', group: '网络', status: 'unsupported' }),
  ];

  it('搜索匹配名称或分组，分组支持未分组，状态精确', () => {
    expect(filterMonitors(items, { q: 'fam', group: '', status: '' })).toHaveLength(0);
    expect(
      filterMonitors(items, { q: '家庭', group: '', status: '' }).map((item) => item.id),
    ).toEqual([2, 4]);
    expect(
      filterMonitors(items, { q: 'ALPHA', group: '', status: '' }).map((item) => item.id),
    ).toEqual([2]);
    expect(
      filterMonitors(items, { q: '', group: '__none__', status: '' }).map((item) => item.id),
    ).toEqual([1]);
    expect(filterMonitors(items, { q: '', group: '网络', status: 'unsupported' })).toHaveLength(1);
  });

  it('默认排序：离线→待检测/环境不支持→正常→暂停，同状态名称升序', () => {
    const sorted = sortMonitors(items, 'default');
    expect(sorted.map((item) => item.id)).toEqual([2, 4, 5, 1, 3]);
  });

  it('名称升序、最近检查降序且从未检查最后、24h 可用率升序且缺失最后', () => {
    expect(sortMonitors(items, 'name').map((item) => item.name)).toEqual([
      'alpha',
      'Bravo',
      'Charlie',
      'delta',
      'Echo',
    ]);
    const checked = items.map((item, index) =>
      makeMonitor({
        ...item,
        id: item.id,
        lastCheckedAt: index === 2 ? null : new Date(NOW - index * 60_000).toISOString(),
      }),
    );
    const byCheck = sortMonitors(checked, 'lastChecked');
    expect(byCheck[byCheck.length - 1].id).toBe(3);
    expect(byCheck[0].id).toBe(1);
    const byAvailability = sortMonitors(items, 'availability');
    expect(byAvailability[byAvailability.length - 1].id).toBe(3);
    expect(byAvailability[0].id).toBe(4);
  });
});

describe('心跳摘要', () => {
  it('按时间升序统计，文本含正常/离线与最新详情', () => {
    const heartbeats = [
      makeHeartbeat({
        status: 'down',
        checkedAt: new Date(NOW - 10_000).toISOString(),
        errorType: 'timeout',
        responseMs: null,
      }),
      makeHeartbeat({
        status: 'up',
        checkedAt: new Date(NOW - 20_000).toISOString(),
        responseMs: 88,
      }),
      makeHeartbeat({
        status: 'up',
        checkedAt: new Date(NOW - 30_000).toISOString(),
        responseMs: 120,
      }),
    ];
    expect(heartbeatCounts(heartbeats)).toEqual({ total: 3, up: 2, down: 1 });
    const label = heartbeatAriaLabel(heartbeats);
    expect(label).toContain('正常 2，离线 1');
    expect(label).toContain('最新');
    expect(label).toContain('离线');
    expect(label).toContain('连接超时');
  });

  it('无心跳返回暂无心跳', () => {
    expect(heartbeatAriaLabel([])).toBe('暂无心跳');
  });
});

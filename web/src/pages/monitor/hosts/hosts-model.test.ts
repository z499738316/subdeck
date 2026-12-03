import { describe, expect, it } from 'vitest';
import {
  filterHosts,
  formatExpiryDate,
  formatHostCapacity,
  formatHostCapacityPair,
  formatHostLatency,
  formatHostLoad,
  formatHostLoss,
  formatHostPercent,
  formatHostRate,
  formatHostRelative,
  formatHostUptime,
  hostExpiryInfo,
  hostGroupOptions,
  hostAgentVersionText,
  hostProbeCounts,
  hostProbeTitle,
  hostRateParts,
  hostUpgrade,
  hostVirtLabel,
  parseHostVersion,
  sortHosts,
  compareHostVersion,
  validateHostExpiry,
  validateHostGroup,
  validateHostName,
  validateHostTags,
  validateTagDraft,
} from './hosts-model';
import { makeHost } from './hosts-test-fixtures';

describe('hosts-model 格式化', () => {
  it('百分比取整，缺失 —', () => {
    expect(formatHostPercent(58.4)).toBe('58%');
    expect(formatHostPercent(0)).toBe('0%');
    expect(formatHostPercent(null)).toBe('—');
  });

  it('负载两位小数', () => {
    expect(formatHostLoad(0.4)).toBe('0.40');
    expect(formatHostLoad(undefined)).toBe('—');
  });

  it('速率 B/s 取整、KB/s/MB/s 一位小数', () => {
    expect(hostRateParts(100)).toEqual({ value: '100', unit: 'B/s' });
    expect(hostRateParts(1536)).toEqual({ value: '1.5', unit: 'KB/s' });
    expect(hostRateParts(18.1 * 1024 ** 2)).toEqual({ value: '18.1', unit: 'MB/s' });
    expect(formatHostRate(null)).toBe('—');
  });

  it('容量与“已用 / 总量”同单位', () => {
    expect(formatHostCapacity(1024)).toBe('1 KB');
    expect(formatHostCapacity(16 * 1024 ** 3)).toBe('16 GB');
    expect(formatHostCapacityPair(8.2 * 1024 ** 3, 16 * 1024 ** 3)).toBe('8.2 GB / 16 GB');
    expect(formatHostCapacityPair(180 * 1024 ** 2, 512 * 1024 ** 2)).toBe('180 MB / 512 MB');
  });

  it('延迟/丢包/运行时长/相对时间', () => {
    expect(formatHostLatency(12.4)).toBe('12 ms');
    expect(formatHostLoss(33.33)).toBe('33.3%');
    expect(formatHostLoss(100)).toBe('100.0%');
    expect(formatHostUptime(30)).toBe('不足 1 分钟');
    expect(formatHostUptime(90)).toBe('1 分钟');
    expect(formatHostUptime(12 * 86400 + 3 * 3600)).toBe('12 天 3 小时');
    expect(formatHostUptime(42 * 86400)).toBe('42 天');
    const now = new Date('2026-12-03T10:00:00+08:00').getTime();
    expect(formatHostRelative(new Date(now - 30_000).toISOString(), now)).toBe('刚刚');
    expect(formatHostRelative(new Date(now - 5 * 60_000).toISOString(), now)).toBe('5 分钟前');
    expect(formatHostRelative(new Date(now - 3 * 3600_000).toISOString(), now)).toBe('3 小时前');
    expect(formatHostRelative(new Date(now - 2 * 86400_000).toISOString(), now)).toBe('2 天前');
  });

  it('虚拟化映射与未知回退', () => {
    expect(hostVirtLabel('kvm')).toBe('KVM');
    expect(hostVirtLabel('physical')).toBe('物理机');
    expect(hostVirtLabel('unknown')).toBe('未知');
    expect(hostVirtLabel(null)).toBe('—');
  });
});

describe('hosts-model 到期天数', () => {
  const now = new Date(2026, 11, 3, 10, 0, 0);

  it('剩 N 天 / 今天到期 / 已过期 / 空', () => {
    const future = hostExpiryInfo('2027-06-01', now);
    expect(future.dateText).toBe('2027/06/01');
    expect(future.statusText).toBe('剩 180 天');
    expect(future.title).toContain('按站点本地日期');

    expect(hostExpiryInfo('2026-12-03', now).statusText).toBe('今天到期');
    expect(hostExpiryInfo('2026-12-02', now).statusText).toBe('已过期');
    const empty = hostExpiryInfo('', now);
    expect(empty.hasValue).toBe(false);
    expect(empty.dateText).toBe('—');
    expect(formatExpiryDate('2027-06-01')).toBe('2027/06/01');
  });
});

describe('hosts-model 过滤与排序', () => {
  const hosts = [
    makeHost({ id: 1, name: 'beta', status: 'offline', group: 'B' }),
    makeHost({ id: 2, name: 'Alpha', status: 'online', group: '' }),
    makeHost({ id: 3, name: 'gamma', status: 'pending', group: 'A', last: null, lastSeenAt: null }),
    makeHost({
      id: 4,
      name: 'delta',
      status: 'online',
      group: 'A',
      last: { ...makeHost().last!, cpuPct: 10 },
    }),
  ];

  it('搜索名称/分组/IP，大小写不敏感，与筛选 AND', () => {
    expect(filterHosts(hosts, { q: 'alp', group: '', status: '' }).map((host) => host.id)).toEqual([
      2,
    ]);
    expect(
      filterHosts(hosts, { q: '', group: '__none__', status: '' }).map((host) => host.id),
    ).toEqual([2]);
    expect(
      filterHosts(hosts, { q: '', group: 'A', status: 'online' }).map((host) => host.id),
    ).toEqual([4]);
    expect(
      filterHosts(hosts, { q: '192.168.1.21', group: '', status: 'offline' }).map(
        (host) => host.id,
      ),
    ).toEqual([1]);
  });

  it('默认排序：在线 → 待接入 → 离线，同状态名称升序', () => {
    expect(sortHosts(hosts, '').map((host) => host.id)).toEqual([2, 4, 3, 1]);
  });

  it('CPU/内存降序缺失最后；最近上报从未上报最后', () => {
    expect(sortHosts(hosts, 'cpu').map((host) => host.id)).toEqual([2, 1, 4, 3]);
    expect(sortHosts(hosts, 'lastReport')[3].id).toBe(3);
  });

  it('分组选项去重且忽略空分组', () => {
    expect(hostGroupOptions(hosts)).toEqual(['A', 'B']);
  });
});

describe('hosts-model 采集器版本', () => {
  it('严格三段十进制；其余非法', () => {
    expect(parseHostVersion('2.8.1')).toEqual([2, 8, 1]);
    expect(parseHostVersion('2.10.0')).toEqual([2, 10, 0]);
    for (const value of ['', 'unknown', 'v2.8.1', '2.8', '2.8.1-beta', '2.8.1.0', 'a.b.c']) {
      expect(parseHostVersion(value)).toBeNull();
    }
    expect(parseHostVersion(null)).toBeNull();
    expect(parseHostVersion(undefined)).toBeNull();
  });

  it('按数值比较：2.10.0 > 2.9.9；同版本相等', () => {
    expect(compareHostVersion('2.10.0', '2.9.9')).toBeGreaterThan(0);
    expect(compareHostVersion('2.9.9', '2.10.0')).toBeLessThan(0);
    expect(compareHostVersion('2.8.1', '2.8.1')).toBe(0);
    expect(compareHostVersion('2.8.1', 'bad')).toBe(0);
  });

  it('hostAgentVersionText 合法返回版本，非法/缺失返回 null', () => {
    expect(hostAgentVersionText(makeHost({ agentVersion: '2.8.1' }))).toBe('2.8.1');
    expect(hostAgentVersionText(makeHost({ agentVersion: 'v2.8.1' }))).toBeNull();
    expect(hostAgentVersionText(makeHost({ agentVersion: '' }))).toBeNull();
  });

  it('hostUpgrade 只在当前低于最新时返回；同/高/非法/缺失返回 null', () => {
    expect(hostUpgrade(makeHost({ agentVersion: '2.8.1' }), '2.8.2')).toEqual({
      current: '2.8.1',
      latest: '2.8.2',
    });
    expect(hostUpgrade(makeHost({ agentVersion: '2.8.2' }), '2.8.2')).toBeNull();
    expect(hostUpgrade(makeHost({ agentVersion: '2.8.3' }), '2.8.2')).toBeNull();
    expect(hostUpgrade(makeHost({ agentVersion: '2.8.1' }), '')).toBeNull();
    expect(hostUpgrade(makeHost({ agentVersion: '2.8.1' }), 'latest')).toBeNull();
    expect(hostUpgrade(makeHost({ agentVersion: '2.8' }), '2.8.2')).toBeNull();
  });
});

describe('hosts-model 表单校验', () => {
  it('名称/分组/到期', () => {
    expect(validateHostName('', [])).toBe('请输入主机名称');
    expect(validateHostName('a'.repeat(33), [])).toBe('名称最多 32 个字符');
    expect(validateHostName('Debian-Lab', ['debian-lab'])).toBe('名称重复，请换一个');
    expect(validateHostGroup('a'.repeat(21))).toBe('分组最多 20 个字符');
    expect(validateHostExpiry('abc')).toBe('日期格式应为 YYYY-MM-DD');
    expect(validateHostExpiry('2027-02-30')).toBe('请输入有效日期');
    expect(validateHostExpiry('2101-01-01')).toBe('日期需在 1970/01/01–2100/12/31 之间');
    expect(validateHostExpiry('')).toBeNull();
  });

  it('标签 1–16、去重、最多 3 个、控制字符', () => {
    expect(validateTagDraft('  主力  ', []).tag).toBe('主力');
    expect(validateTagDraft('', []).error).toBe('标签 1–16 个字符');
    expect(validateTagDraft('a'.repeat(17), []).error).toBe('标签 1–16 个字符');
    expect(validateTagDraft('主力', ['主力']).error).toBe('标签重复，请换一个');
    expect(validateTagDraft('lab', ['a', 'b', 'c']).error).toBe('最多 3 个标签');
    expect(validateTagDraft('a\u0001', []).error).toBe('标签包含非法字符');
    expect(validateHostTags(['a', 'A'])).toBe('标签重复，请换一个');
    expect(validateHostTags(['a', 'b', 'c', 'd'])).toBe('最多 3 个标签');
  });

  it('探测条格数与标题', () => {
    expect(hostProbeCounts(makeHost({ last: null }))).toEqual({ received: 0, lost: 0 });
    expect(hostProbeCounts(makeHost({ last: makeHost().last }))).toEqual({ received: 3, lost: 0 });
    const partial = makeHost({ last: { ...makeHost().last!, latencyMs: 8, packetLossPct: 33.3 } });
    expect(hostProbeCounts(partial)).toEqual({ received: 2, lost: 1 });
    const zero = makeHost({ last: { ...makeHost().last!, latencyMs: null, packetLossPct: 100 } });
    expect(hostProbeCounts(zero)).toEqual({ received: 0, lost: 3 });
    expect(hostProbeTitle(0, 0)).toBe('延迟探测未执行或当前环境不支持');
    expect(hostProbeTitle(0, 3)).toBe('本周期 3 个 ICMP echo 无响应');
  });
});

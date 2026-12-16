import { describe, expect, it } from 'vitest';
import {
  HOST_AUTO_UPDATE_MIN_VERSION,
  HOST_EXPIRY_OPTIONS,
  filterHosts,
  formatExpiryDate,
  formatHostCapacity,
  formatHostCapacityPair,
  formatHostDateTime,
  formatHostLatency,
  formatHostLoad,
  formatHostLoss,
  formatHostPercent,
  formatHostRate,
  formatHostRelative,
  formatHostUptime,
  hostAutoUpdateCardTitle,
  hostAutoUpdateEnabled,
  hostAutoUpdateErrorLabel,
  hostExpiryDays,
  hostExpiryInfo,
  hostGroupOptions,
  hostAgentVersionText,
  hostLastUpgradeResult,
  hostLastUpgradeText,
  hostLastUpgradeTitle,
  hostMatches,
  hostMatchesExpiry,
  hostMatchesTag,
  hostProbeCounts,
  hostProbeTitle,
  hostRateParts,
  hostSupportsAutoUpdate,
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
import { makeHost, makeLastUpgrade } from './hosts-test-fixtures';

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

const now = new Date(2026, 11, 3, 10, 0, 0);
const localDate = (year: number, month: number, day: number) => {
  const date = new Date(year, month - 1, day);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${mm}-${dd}`;
};

describe('hosts-model 到期信息与天数', () => {
  it('剩 N 天 / 今天到期 / 过期 / 空', () => {
    const future = hostExpiryInfo('2027-06-01', now);
    expect(future.dateText).toBe('2027/06/01');
    expect(future.statusText).toBe('剩 180 天');
    expect(future.title).toContain('按站点本地日期');

    expect(hostExpiryInfo('2026-12-03', now).statusText).toBe('今天到期');
    expect(hostExpiryInfo('2026-12-02', now).statusText).toBe('过期');
    const empty = hostExpiryInfo('', now);
    expect(empty.hasValue).toBe(false);
    expect(empty.dateText).toBe('—');
    expect(formatExpiryDate('2027-06-01')).toBe('2027/06/01');
  });

  it('到期天数边界：昨天 -1、今天 0、7 天 7、第 8 天 8、非法/空 null', () => {
    expect(hostExpiryDays(localDate(2026, 12, 2), now)).toBe(-1);
    expect(hostExpiryDays(localDate(2026, 12, 3), now)).toBe(0);
    expect(hostExpiryDays(localDate(2026, 12, 10), now)).toBe(7);
    expect(hostExpiryDays(localDate(2026, 12, 11), now)).toBe(8);
    expect(hostExpiryDays('2026-02-30', now)).toBeNull();
    expect(hostExpiryDays('bad', now)).toBeNull();
    expect(hostExpiryDays('', now)).toBeNull();
    expect(hostExpiryDays(null, now)).toBeNull();
    expect(hostExpiryDays(undefined, now)).toBeNull();
  });
});

describe('hosts-model 到期筛选', () => {
  it('到期筛选选项文案与顺序', () => {
    expect(HOST_EXPIRY_OPTIONS).toEqual([
      { value: '', label: '全部' },
      { value: 'within7d', label: '7 天内到期' },
      { value: 'expired', label: '过期' },
      { value: 'unset', label: '未设置' },
    ]);
  });

  it('到期谓词：过期 <0、7 天内含今天、未设置为无/非法日期', () => {
    const daysAgo = localDate(2026, 12, 2);
    const today = localDate(2026, 12, 3);
    const day7 = localDate(2026, 12, 10);
    const day8 = localDate(2026, 12, 11);
    const hostAt = (expiresAt: string | null) => makeHost({ expiresAt });
    expect(hostMatchesExpiry(hostAt(daysAgo), 'expired', now)).toBe(true);
    expect(hostMatchesExpiry(hostAt(daysAgo), 'within7d', now)).toBe(false);
    expect(hostMatchesExpiry(hostAt(today), 'within7d', now)).toBe(true);
    expect(hostMatchesExpiry(hostAt(today), 'expired', now)).toBe(false);
    expect(hostMatchesExpiry(hostAt(day7), 'within7d', now)).toBe(true);
    expect(hostMatchesExpiry(hostAt(day8), 'within7d', now)).toBe(false);
    expect(hostMatchesExpiry(hostAt(day8), 'unset', now)).toBe(false);
    expect(hostMatchesExpiry(hostAt(null), 'unset', now)).toBe(true);
    expect(hostMatchesExpiry(hostAt('bad'), 'unset', now)).toBe(true);
    expect(hostMatchesExpiry(hostAt(''), '', now)).toBe(true);
    expect(hostMatchesExpiry(hostAt(today), undefined, now)).toBe(true);
  });

  it('标签谓词：精确匹配，空串不筛选', () => {
    const host = makeHost({ tags: ['主力', '200 Mbps', 'lab'] });
    expect(hostMatchesTag(host, '主力')).toBe(true);
    expect(hostMatchesTag(host, '主')).toBe(false);
    expect(hostMatchesTag(host, '')).toBe(true);
  });
});

const hosts = [
  makeHost({ id: 1, name: 'beta', status: 'offline', group: 'B', tags: ['备用'] }),
  makeHost({ id: 2, name: 'Alpha', status: 'online', group: '', tags: ['主力'] }),
  makeHost({
    id: 3,
    name: 'gamma',
    status: 'pending',
    group: 'A',
    tags: ['测试'],
    last: null,
    lastSeenAt: null,
  }),
  makeHost({
    id: 4,
    name: 'delta',
    status: 'online',
    group: 'A',
    tags: ['主力', 'nas'],
    last: { ...makeHost().last!, cpuPct: 10 },
  }),
];

describe('hosts-model 过滤', () => {
  it('搜索名称/分组/IP/标签，大小写不敏感，与筛选 AND', () => {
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
      filterHosts(hosts, { q: '192.0.2.21', group: '', status: 'offline' }).map((host) => host.id),
    ).toEqual([1]);
    expect(filterHosts(hosts, { q: 'nas', group: '', status: '' }).map((host) => host.id)).toEqual([
      4,
    ]);
    expect(filterHosts(hosts, { q: '测试', group: '', status: '' }).map((host) => host.id)).toEqual(
      [3],
    );
  });

  it('标签精确筛选与到期筛选组合（AND）', () => {
    const now = new Date(2026, 11, 3, 10, 0, 0);
    const dated = [
      makeHost({ id: 10, tags: ['主力'], expiresAt: '2026-12-02' }),
      makeHost({ id: 11, tags: ['主力'], expiresAt: '2026-12-03' }),
      makeHost({ id: 12, tags: ['备用'], expiresAt: '2026-12-10' }),
      makeHost({ id: 13, tags: ['主力'], expiresAt: '2026-12-11' }),
      makeHost({ id: 14, tags: ['主力'], expiresAt: null }),
    ];
    const ids = (filter: Parameters<typeof filterHosts>[1]) =>
      filterHosts(dated, filter, now).map((host) => host.id);
    expect(ids({ q: '', group: '', status: '', tag: '主力' })).toEqual([10, 11, 13, 14]);
    expect(ids({ q: '', group: '', status: '', expiry: 'expired' })).toEqual([10]);
    expect(ids({ q: '', group: '', status: '', expiry: 'within7d' })).toEqual([11, 12]);
    expect(ids({ q: '', group: '', status: '', expiry: 'unset' })).toEqual([14]);
    expect(ids({ q: '', group: '', status: '', tag: '主力', expiry: 'within7d' })).toEqual([11]);
  });
});

describe('hosts-model 匹配', () => {
  it('hostMatches 支持 tag 与 expiry', () => {
    const host = makeHost({ tags: ['主力'], expiresAt: '2026-12-03' });
    expect(
      hostMatches(host, { q: '', group: '', status: '', tag: '主力' }, new Date(2026, 11, 3)),
    ).toBe(true);
    expect(
      hostMatches(host, { q: '', group: '', status: '', tag: '备用' }, new Date(2026, 11, 3)),
    ).toBe(false);
    expect(
      hostMatches(
        host,
        { q: '', group: '', status: '', expiry: 'within7d' },
        new Date(2026, 11, 3),
      ),
    ).toBe(true);
  });
});

describe('hosts-model 排序与分组', () => {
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
    for (const value of ['', 'unknown', 'v2.8.1', '2.8', '2.8.1-beta', '2.8.1.' + '0', 'a.b.c']) {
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

describe('hosts-model 自动升级', () => {
  const at = '2026-12-03T15:02:00+08:00';

  it('支持阈值 2.9.0：边界、更高版本、非法/缺失', () => {
    expect(HOST_AUTO_UPDATE_MIN_VERSION).toBe('2.9.0');
    expect(hostSupportsAutoUpdate(makeHost({ agentVersion: '2.9.0' }))).toBe(true);
    expect(hostSupportsAutoUpdate(makeHost({ agentVersion: '2.9.1' }))).toBe(true);
    expect(hostSupportsAutoUpdate(makeHost({ agentVersion: '2.10.0' }))).toBe(true);
    expect(hostSupportsAutoUpdate(makeHost({ agentVersion: '2.8.9' }))).toBe(false);
    for (const value of ['', 'unknown', 'v2.9.0', '2.9', '2.9.0-beta']) {
      expect(hostSupportsAutoUpdate(makeHost({ agentVersion: value }))).toBe(false);
    }
  });

  it('开关缺失按关闭；最近结果缺失/非法按无记录', () => {
    expect(hostAutoUpdateEnabled(makeHost({ autoUpdate: true }))).toBe(true);
    expect(hostAutoUpdateEnabled(makeHost({ autoUpdate: false }))).toBe(false);
    expect(hostAutoUpdateEnabled(makeHost({ autoUpdate: undefined as unknown as boolean }))).toBe(
      false,
    );
    expect(hostLastUpgradeResult(makeHost({ lastUpgrade: null }))).toBe('none');
    expect(
      hostLastUpgradeResult(
        makeHost({ lastUpgrade: { result: 'other' as never, from: '', to: '', at, error: '' } }),
      ),
    ).toBe('none');
    expect(hostLastUpgradeResult(makeHost({ lastUpgrade: makeLastUpgrade() }))).toBe('success');
    expect(
      hostLastUpgradeResult(
        makeHost({ lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'timeout' }) }),
      ),
    ).toBe('failed');
  });

  it('错误码 13 枚举 + 未知/缺失均映射中文且不泄漏原始值', () => {
    const cases: Array<[string, string]> = [
      ['download_failed', '下载失败'],
      ['timeout', '下载超时'],
      ['size_exceeded', '文件超限'],
      ['hash_mismatch', '哈希校验失败'],
      ['signature_invalid', '签名校验失败'],
      ['version_mismatch', '版本不匹配'],
      ['arch_mismatch', '架构不匹配'],
      ['origin_invalid', '地址非 HTTPS 或跨源'],
      ['permission_denied', '无写入或执行权限'],
      ['disk_full', '磁盘空间不足'],
      ['replace_failed', '替换失败'],
      ['exec_failed', '新版本无法执行'],
      ['internal_error', '未知原因'],
    ];
    for (const [code, label] of cases) expect(hostAutoUpdateErrorLabel(code)).toBe(label);
    expect(hostAutoUpdateErrorLabel('mystery_code')).toBe('未知原因');
    expect(hostAutoUpdateErrorLabel('')).toBe('未知原因');
    expect(hostAutoUpdateErrorLabel(null)).toBe('未知原因');
    expect(hostAutoUpdateErrorLabel(undefined)).toBe('未知原因');
  });
});

describe('hosts-model 自动升级最近结果', () => {
  const at = '2026-12-03T15:02:00+08:00';
  const time = formatHostDateTime(at);

  it('最近一行：无记录/成功/失败/未知码；关闭也展示历史', () => {
    expect(hostLastUpgradeText(makeHost({ lastUpgrade: null }))).toBe('最近：暂无升级记录');
    const success = makeHost({ lastUpgrade: makeLastUpgrade({ at }) });
    expect(hostLastUpgradeText(success)).toBe(`最近：升级成功 · 2.8.9 → 2.9.0 · ${time}`);
    const failed = makeHost({
      autoUpdate: false,
      lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'hash_mismatch', at }),
    });
    expect(hostLastUpgradeText(failed)).toBe(`最近：升级失败 · 哈希校验失败 · ${time}`);
    expect(
      hostLastUpgradeText(
        makeHost({
          lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'internal_error', at }),
        }),
      ),
    ).toBe(`最近：升级失败（未知原因） · ${time}`);
    expect(
      hostLastUpgradeText(
        makeHost({ lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'mystery', at }) }),
      ),
    ).toBe(`最近：升级失败（未知原因） · ${time}`);
  });

  it('title 只对已知枚举码追加错误码；未知码不回显', () => {
    const failed = makeHost({
      lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'disk_full', at }),
    });
    expect(hostLastUpgradeTitle(failed)).toBe(
      `最近：升级失败 · 磁盘空间不足 · ${time}（错误码 disk_full）`,
    );
    const unknown = makeHost({
      lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'mystery', at }),
    });
    expect(hostLastUpgradeTitle(unknown)).toBe(`最近：升级失败（未知原因） · ${time}`);
    expect(hostLastUpgradeTitle(makeHost({ lastUpgrade: makeLastUpgrade({ at }) }))).toBe(
      `最近：升级成功 · 2.8.9 → 2.9.0 · ${time}`,
    );
  });
});

describe('hosts-model 自动升级卡片 title', () => {
  const at = '2026-12-03T15:02:00+08:00';
  const time = formatHostDateTime(at);

  it('卡片 title 四态；关闭不展示历史；缺失按关闭', () => {
    expect(hostAutoUpdateCardTitle(makeHost({ autoUpdate: false }))).toBe('自动升级关');
    expect(
      hostAutoUpdateCardTitle(
        makeHost({ autoUpdate: false, lastUpgrade: makeLastUpgrade({ result: 'failed', at }) }),
      ),
    ).toBe('自动升级关');
    expect(hostAutoUpdateCardTitle(makeHost({ autoUpdate: true, lastUpgrade: null }))).toBe(
      '自动升级开 · 暂无升级记录',
    );
    expect(
      hostAutoUpdateCardTitle(makeHost({ autoUpdate: true, lastUpgrade: makeLastUpgrade({ at }) })),
    ).toBe(`自动升级开 · 最近升级成功：2.8.9 → 2.9.0（${time}）`);
    expect(
      hostAutoUpdateCardTitle(
        makeHost({
          autoUpdate: true,
          lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'hash_mismatch', at }),
        }),
      ),
    ).toBe(`自动升级开 · 最近升级失败：哈希校验失败（${time}）`);
    expect(
      hostAutoUpdateCardTitle(
        makeHost({
          autoUpdate: true,
          lastUpgrade: makeLastUpgrade({ result: 'failed', error: 'mystery', at }),
        }),
      ),
    ).toBe(`自动升级开 · 最近升级失败：未知原因（${time}）`);
    expect(
      hostAutoUpdateCardTitle(
        makeHost({
          autoUpdate: undefined as unknown as boolean,
          lastUpgrade: makeLastUpgrade({ at }),
        }),
      ),
    ).toBe('自动升级关');
  });

  it('from/to 非法时兜底 —，不回显任意文本', () => {
    const host = makeHost({
      autoUpdate: true,
      lastUpgrade: makeLastUpgrade({ from: 'https://evil.example', to: 'token', at }),
    });
    expect(hostLastUpgradeText(host)).toBe(`最近：升级成功 · — → — · ${time}`);
    expect(hostAutoUpdateCardTitle(host)).toBe(`自动升级开 · 最近升级成功：— → —（${time}）`);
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

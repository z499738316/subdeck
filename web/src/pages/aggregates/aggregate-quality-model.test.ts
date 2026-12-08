import { describe, expect, it } from 'vitest';
import { formatDateTime } from '@/lib/format';
import {
  changeText,
  changeTitle,
  deltaItems,
  distributionTotal,
  failureAtLabel,
  failureLabel,
  failureIsNewer,
  formatLabel,
  qualityState,
  sortDistribution,
  trendAriaLabel,
  trendLabels,
  trendRows,
  trendSummaryText,
  type QualityChange,
  type QualityPoint,
  type QualityTrendPoint,
} from './aggregate-quality-model';

function point(at: string, nodeCount: number): QualityTrendPoint {
  return { at, nodeCount };
}

const localAt = (day: number, hour: number, minute: number, second = 0) =>
  new Date(2026, 11, day, hour, minute, second);

describe('内容质量格式化：格式与失败类别', () => {
  it('固定 mihomo / sing-box 标签，未知格式原样返回', () => {
    expect(formatLabel('mihomo')).toBe('mihomo');
    expect(formatLabel('singbox')).toBe('sing-box');
    expect(formatLabel('json')).toBe('json');
  });

  it('失败类别只用固定中文，未知回退统计暂不可用', () => {
    expect(failureLabel('parse_failed')).toBe('解析失败');
    expect(failureLabel('too_large')).toBe('内容过大');
    expect(failureLabel('timeout')).toBe('解析超时');
    expect(failureLabel('internal_error')).toBe('统计暂不可用');
    expect(failureLabel('boom')).toBe('统计暂不可用');
  });

  it('失败时间用完整日期时间，空值破折号', () => {
    expect(failureAtLabel('2026-12-08T02:00:00.000Z')).toBe(
      formatDateTime('2026-12-08T02:00:00.000Z'),
    );
    expect(failureAtLabel(null)).toBe('—');
  });

  it('只有晚于成功统计的失败才算最近统计失败', () => {
    const failure = { category: 'parse_failed', at: '2026-12-08T03:00:00.000Z' };
    expect(failureIsNewer(failure, '2026-12-08T02:00:00.000Z')).toBe(true);
    expect(failureIsNewer(failure, '2026-12-08T04:00:00.000Z')).toBe(false);
    expect(failureIsNewer(null, '2026-12-08T02:00:00.000Z')).toBe(false);
  });
});

describe('内容质量变化文案', () => {
  const changed = (overrides: Partial<QualityChange> = {}): QualityChange => ({
    kind: 'changed',
    totalDelta: 0,
    percent: 0,
    previousCount: 100,
    protocolDelta: {},
    regionDelta: {},
    ...overrides,
  });

  it('首次 / 无变化 / 增加 / 减少 / 零变化', () => {
    expect(changeText({ kind: 'first' })).toBe('首次统计');
    expect(changeText({ kind: 'same' })).toBe('较上次无变化');
    expect(changeText(changed({ totalDelta: 3, percent: 2.4 }))).toBe('较上次 +3（+2%）');
    expect(changeText(changed({ totalDelta: -21, percent: -21 }))).toBe('较上次 −21（−21%）');
    expect(changeText(changed())).toBe('较上次 0（0%）');
  });

  it('上一点为 0 时比例为空，只显示增减数', () => {
    expect(changeText(changed({ totalDelta: 5, percent: null, previousCount: 0 }))).toBe(
      '较上次 +5',
    );
    expect(changeText(changed({ totalDelta: -5, percent: null, previousCount: 0 }))).toBe(
      '较上次 −5',
    );
  });

  it('changeTitle 给上次 → 当前，首次/无变化返回 null', () => {
    expect(changeTitle(changed({ previousCount: 100 }), 79)).toBe('上次 100 → 当前 79');
    expect(changeTitle({ kind: 'first' }, 79)).toBeNull();
    expect(changeTitle({ kind: 'same' }, 79)).toBeNull();
    expect(changeTitle(null, 79)).toBeNull();
  });

  it('分项差只保留非零项，按绝对差降序并带符号', () => {
    const items = deltaItems({ ss: -21, vmess: 2, trojan: 0, broken: 'x', empty: null });
    expect(items.map((item) => [item.name, item.text])).toEqual([
      ['ss', '−21'],
      ['vmess', '+2'],
    ]);
    expect(deltaItems(null)).toEqual([]);
    expect(deltaItems([])).toEqual([]);
  });
});

describe('内容质量分布', () => {
  it('正计数降序、同数按名称、其他/未知最后', () => {
    const items = sortDistribution({
      aa: 5,
      zz: 5,
      bb: 2,
      其他: 100,
      未知: 1,
      zero: 0,
      bad: 'x',
    });
    expect(items.map((item) => item.name)).toEqual(['aa', 'zz', 'bb', '其他', '未知']);
  });

  it('合计累加正计数，非法输入为 0', () => {
    expect(distributionTotal({ a: 2, b: 3, zero: 0, bad: 'x' })).toBe(5);
    expect(distributionTotal(null)).toBe(0);
    expect(sortDistribution(null)).toEqual([]);
  });
});

describe('内容质量趋势', () => {
  it('跨度 <10 分钟用 HH:mm:ss，<24h 用 HH:mm', () => {
    const first = localAt(8, 10, 0, 0);
    const minute = localAt(8, 10, 0, 59);
    expect(trendLabels([point(first.toISOString(), 1), point(minute.toISOString(), 2)])).toEqual([
      '10:00:00',
      '10:00:59',
    ]);
    const halfHour = localAt(8, 10, 30, 0);
    expect(trendLabels([point(first.toISOString(), 1), point(halfHour.toISOString(), 2)])).toEqual([
      '10:00',
      '10:30',
    ]);
    const tenMinutes = localAt(8, 10, 10, 0);
    expect(
      trendLabels([point(first.toISOString(), 1), point(tenMinutes.toISOString(), 2)]),
    ).toEqual(['10:00', '10:10']);
  });

  it('≤7 天用 MM-DD HH:mm，>7 天用 MM-DD', () => {
    const first = localAt(8, 10, 0);
    const twoDays = localAt(10, 10, 0);
    expect(trendLabels([point(first.toISOString(), 1), point(twoDays.toISOString(), 2)])).toEqual([
      '12-08 10:00',
      '12-10 10:00',
    ]);
    const eightDays = localAt(16, 10, 0);
    expect(trendLabels([point(first.toISOString(), 1), point(eightDays.toISOString(), 2)])).toEqual(
      ['12-08', '12-16'],
    );
  });

  it('无效时间原样保留；趋势行包含时间与节点数', () => {
    expect(trendLabels([point('not-a-date', 1)])).toEqual(['not-a-date']);
    const rows = trendRows([
      point(localAt(8, 10, 0).toISOString(), 132),
      point(localAt(8, 11, 0).toISOString(), 79),
    ]);
    expect(rows).toEqual([
      { 时间: '10:00', 节点数: 132 },
      { 时间: '11:00', 节点数: 79 },
    ]);
  });

  it('摘要与图表替代文本覆盖点数、首末值与高低值', () => {
    const trend = [
      point(localAt(8, 10, 0).toISOString(), 132),
      point(localAt(8, 11, 0).toISOString(), 79),
      point(localAt(8, 12, 0).toISOString(), 79),
    ];
    expect(trendSummaryText(trend)).toBe('当前序列 3 个统计点 · 最高 132 · 最低 79 · 最新 79');
    expect(trendAriaLabel(trend)).toBe(
      '节点数趋势：当前序列 3 个统计点，从 132 到 79，最高 132，最低 79。',
    );
    expect(trendSummaryText([])).toBe('');
    expect(trendAriaLabel([])).toBe('');
  });
});

describe('内容质量状态判定', () => {
  const latest = {
    format: 'mihomo',
    statsAt: '2026-12-08T02:00:00.000Z',
    nodeCount: 12,
    dedupeCount: 12,
    duplicateCount: 0,
    protocolCounts: {},
    regionCounts: {},
    memberSequence: 'seq',
    partial: false,
  } satisfies QualityPoint;
  const base = {
    isPending: false,
    isError: false,
    hasData: true,
    latest: null,
    contentCache: [] as Array<{ formatId?: string }>,
  };

  it('加载优先，其次无缓存错误', () => {
    expect(qualityState({ ...base, isPending: true })).toBe('loading');
    expect(qualityState({ ...base, isError: true, hasData: false })).toBe('error');
    expect(qualityState({ ...base, isError: true, hasData: true })).toBe('empty');
  });

  it('有统计即 ready；无统计按快照区分待首次/不支持/空', () => {
    expect(qualityState({ ...base, latest })).toBe('ready');
    expect(qualityState({ ...base, contentCache: [{ formatId: 'mihomo' }] })).toBe('pending');
    expect(qualityState({ ...base, contentCache: [{ formatId: 'singbox' }] })).toBe('pending');
    expect(qualityState({ ...base, contentCache: [{ formatId: 'json' }] })).toBe('unsupported');
    expect(qualityState(base)).toBe('empty');
  });
});

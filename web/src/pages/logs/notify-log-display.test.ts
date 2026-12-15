import { describe, expect, it } from 'vitest';
import {
  formatNotifyAttempts,
  formatNotifyDuration,
  formatNotifyOutcomeMeta,
  notifyResultMeta,
} from './notify-log-display';

describe('通知记录 · 结果中文映射', () => {
  it('sent 与旧 success 为成功，failed 失败，skipped/空为跳过', () => {
    expect(notifyResultMeta('sent')).toEqual({ label: '成功', tone: 'success' });
    expect(notifyResultMeta('success')).toEqual({ label: '成功', tone: 'success' });
    expect(notifyResultMeta('failed')).toEqual({ label: '失败', tone: 'danger' });
    expect(notifyResultMeta('skipped')).toEqual({ label: '跳过', tone: 'warn' });
    expect(notifyResultMeta('')).toEqual({ label: '跳过', tone: 'warn' });
    expect(notifyResultMeta('   ')).toEqual({ label: '跳过', tone: 'warn' });
    expect(notifyResultMeta(null)).toEqual({ label: '跳过', tone: 'warn' });
    expect(notifyResultMeta(undefined)).toEqual({ label: '跳过', tone: 'warn' });
  });

  it('忽略大小写与首尾空白；未知值统一为未知且不返回英文原值', () => {
    expect(notifyResultMeta(' SENT ')).toEqual({ label: '成功', tone: 'success' });
    expect(notifyResultMeta('Success')).toEqual({ label: '成功', tone: 'success' });
    expect(notifyResultMeta('FAILED')).toEqual({ label: '失败', tone: 'danger' });
    for (const raw of ['queued', 'error', 'timeout', 42]) {
      const meta = notifyResultMeta(raw);
      expect(meta).toEqual({ label: '未知', tone: 'neutral' });
      expect(meta.label).not.toMatch(/[A-Za-z]/);
    }
  });
});

describe('通知记录 · 耗时与尝试次数格式', () => {
  it('耗时小于 1000ms 显示整数毫秒，大于等于 1000ms 显示一位小秒', () => {
    expect(formatNotifyDuration(1)).toBe('1 ms');
    expect(formatNotifyDuration(120)).toBe('120 ms');
    expect(formatNotifyDuration(999)).toBe('999 ms');
    expect(formatNotifyDuration(1000)).toBe('1.0 s');
    expect(formatNotifyDuration(1249)).toBe('1.2 s');
    expect(formatNotifyDuration(5120)).toBe('5.1 s');
  });

  it('耗时 0、负数、缺失与非有限数显示破折号', () => {
    for (const value of [0, -1, null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(formatNotifyDuration(value)).toBe('—');
    }
  });

  it('尝试次数为非负整数，缺失按 0', () => {
    expect(formatNotifyAttempts(0)).toBe('尝试 0 次');
    expect(formatNotifyAttempts(2)).toBe('尝试 2 次');
    expect(formatNotifyAttempts(3)).toBe('尝试 3 次');
    expect(formatNotifyAttempts(undefined)).toBe('尝试 0 次');
    expect(formatNotifyAttempts(null)).toBe('尝试 0 次');
    expect(formatNotifyAttempts(-2)).toBe('尝试 0 次');
  });

  it('元信息拼成一条展示串', () => {
    expect(formatNotifyOutcomeMeta(120, 1)).toBe('耗时 120 ms · 尝试 1 次');
    expect(formatNotifyOutcomeMeta(5100, 3)).toBe('耗时 5.1 s · 尝试 3 次');
    expect(formatNotifyOutcomeMeta(0, 0)).toBe('耗时 — · 尝试 0 次');
  });
});

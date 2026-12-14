import { describe, expect, it } from 'vitest';
import { formatDuration } from './format';

describe('formatDuration 进位边界', () => {
  it('分钟/小时/天按最小单位四舍五入后逐级进位', () => {
    expect(formatDuration(59)).toBe('59 秒');
    expect(formatDuration(60)).toBe('1 分钟');
    expect(formatDuration(3599)).toBe('60 分钟');
    expect(formatDuration(3600)).toBe('1 小时');
    expect(formatDuration(3660)).toBe('1 小时 1 分');
    expect(formatDuration(7199)).toBe('2 小时');
    expect(formatDuration(86399)).toBe('24 小时');
    expect(formatDuration(172799)).toBe('2 天');
    expect(formatDuration(86400)).toBe('1 天');
  });

  it('非法值返回占位符', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(undefined)).toBe('—');
    expect(formatDuration(Number.NaN)).toBe('—');
    expect(formatDuration(-1)).toBe('0 秒');
  });
});

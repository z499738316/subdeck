import { expect, it } from 'vitest';
import { DEFAULT_LAG_SECONDS, formatLagNote, normalizeLagSeconds } from './history-model';

/** 延迟提示取值：10/30/60、字段缺失与非法值回退（02-ui §3.1/§9.3）。 */

it('normalizeLagSeconds：正整数原样返回，缺失/非法值回退 10', () => {
  expect(DEFAULT_LAG_SECONDS).toBe(10);
  for (const value of [10, 30, 60, 300, 1]) {
    expect(normalizeLagSeconds(value)).toBe(value);
  }
  for (const value of [undefined, null, 0, -1, 1.5, '30', '', NaN, Infinity]) {
    expect(normalizeLagSeconds(value)).toBe(10);
  }
});

it('formatLagNote：秒数原样显示，不做分钟换算', () => {
  expect(formatLagNote(10)).toBe('最新点可能延迟约 10 秒');
  expect(formatLagNote(30)).toBe('最新点可能延迟约 30 秒');
  expect(formatLagNote(60)).toBe('最新点可能延迟约 60 秒');
  expect(formatLagNote(300)).toBe('最新点可能延迟约 300 秒');
});

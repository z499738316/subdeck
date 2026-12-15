import { describe, expect, it } from 'vitest';
import {
  accessRangeOptions,
  parseRetentionDays,
  rangeDays,
  resolveAccessRange,
} from './access-range-model';
import { ACCESS_RANGES, rangeLabel } from './logs-labels';

describe('访问日志保留期与范围模型', () => {
  it('范围超集与标签包含 180 天/365 天', () => {
    expect([...ACCESS_RANGES]).toEqual(['24h', '7d', '30d', '90d', '180d', '365d']);
    expect(rangeLabel('180d')).toBe('180 天');
    expect(rangeLabel('365d')).toBe('365 天');
    expect(rangeDays('365d')).toBe(365);
  });

  it('保留期解析：空/非法/越界按 90 天', () => {
    for (const raw of [undefined, null, '', 'abc', '6', '366', 0, -1, '30.5']) {
      expect(parseRetentionDays(raw)).toBe(90);
    }
    expect(parseRetentionDays('7')).toBe(7);
    expect(parseRetentionDays(365)).toBe(365);
  });

  it('选项按保留期追加：基础四档恒在，≥180 加 180d，≥365 加 365d', () => {
    expect(accessRangeOptions('90')).toEqual(['24h', '7d', '30d', '90d']);
    expect(accessRangeOptions('180')).toEqual(['24h', '7d', '30d', '90d', '180d']);
    expect(accessRangeOptions('365')).toEqual(['24h', '7d', '30d', '90d', '180d', '365d']);
    expect(accessRangeOptions('bad')).toEqual(['24h', '7d', '30d', '90d']);
  });

  it('收敛规则：超范围降到不超过保留期的最大选项，非法回落 7d', () => {
    expect(resolveAccessRange(null, '365')).toEqual({ range: '7d', converged: false });
    expect(resolveAccessRange('bad', '365')).toEqual({ range: '7d', converged: true });
    expect(resolveAccessRange('365d', '365')).toEqual({ range: '365d', converged: false });
    expect(resolveAccessRange('180d', '180')).toEqual({ range: '180d', converged: false });
    expect(resolveAccessRange('365d', '180')).toEqual({ range: '180d', converged: true });
    expect(resolveAccessRange('365d', '90')).toEqual({ range: '90d', converged: true });
    expect(resolveAccessRange('180d', '90')).toEqual({ range: '90d', converged: true });
    expect(resolveAccessRange('180d', '30')).toEqual({ range: '30d', converged: true });
    expect(resolveAccessRange('90d', '7')).toEqual({ range: '7d', converged: true });
    expect(resolveAccessRange('24h', '7')).toEqual({ range: '24h', converged: false });
  });
});

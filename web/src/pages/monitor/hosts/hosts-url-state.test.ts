import { describe, expect, it } from 'vitest';
import {
  canonicalHostsParams,
  clearHostsFilters,
  hasHostFilters,
  readHostsUrlState,
  writeHostsUrlState,
} from './hosts-url-state';

describe('hosts-url-state', () => {
  it('读取 q/group/status/sort', () => {
    const params = new URLSearchParams('q=lab&group=A&status=online&sort=cpu');
    expect(readHostsUrlState(params)).toEqual({
      state: { q: 'lab', group: 'A', status: 'online', sort: 'cpu' },
      canonical: false,
    });
  });

  it('非法 status/sort 回默认并标记 canonical', () => {
    const result = readHostsUrlState(new URLSearchParams('status=bogus&sort=nope'));
    expect(result.state.status).toBe('');
    expect(result.state.sort).toBe('');
    expect(result.canonical).toBe(true);
    const cleaned = canonicalHostsParams(new URLSearchParams('status=bogus&sort=nope&q=x'));
    expect(cleaned.toString()).toBe('q=x');
  });

  it('写入：q 去首尾空格，空值移除，其余保留', () => {
    const base = new URLSearchParams('sort=name');
    const next = writeHostsUrlState(base, { q: '  lab  ', group: 'A', status: 'pending' });
    expect(next.get('q')).toBe('lab');
    expect(next.get('group')).toBe('A');
    expect(next.get('status')).toBe('pending');
    expect(next.get('sort')).toBe('name');

    const removed = writeHostsUrlState(next, { q: '', group: '', status: '' });
    expect(removed.get('q')).toBeNull();
    expect(removed.get('group')).toBeNull();
    expect(removed.get('status')).toBeNull();
    expect(removed.get('sort')).toBe('name');
  });

  it('清除筛选移除 q/group/status，保留 sort', () => {
    const params = new URLSearchParams('q=lab&group=A&status=offline&sort=memory');
    const cleared = clearHostsFilters(params);
    expect(cleared.toString()).toBe('sort=memory');
    expect(hasHostFilters({ q: '', group: '', status: '' })).toBe(false);
    expect(hasHostFilters({ q: 'lab', group: '', status: '' })).toBe(true);
  });
});

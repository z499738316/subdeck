import { describe, expect, it } from 'vitest';
import {
  buildServicesSearch,
  canonicalServicesPatch,
  clearFiltersPatch,
  parseServicesFilters,
  queryPatch,
} from './services-url-state';

function params(search: string): URLSearchParams {
  return new URLSearchParams(search);
}

describe('服务 URL 状态', () => {
  it('解析 q/group/status/sort，缺省为空与默认排序', () => {
    expect(parseServicesFilters(params(''))).toEqual({
      q: '',
      group: '',
      status: '',
      sort: 'default',
    });
    expect(
      parseServicesFilters(params('q=nas&group=%E5%AE%B6%E5%BA%AD&status=down&sort=lastChecked')),
    ).toEqual({
      q: 'nas',
      group: '家庭',
      status: 'down',
      sort: 'lastChecked',
    });
  });

  it('非法 status/sort 回默认并给出 replace 补丁', () => {
    const parsed = parseServicesFilters(params('status=bogus&sort=weird&q=nas'));
    expect(parsed.status).toBe('');
    expect(parsed.sort).toBe('default');
    expect(parsed.q).toBe('nas');
    expect(canonicalServicesPatch(params('status=bogus&sort=weird&q=nas'))).toEqual({
      status: null,
      sort: null,
    });
    expect(canonicalServicesPatch(params('status=down&sort=name'))).toBeNull();
    expect(canonicalServicesPatch(params('sort=default'))).toEqual({ sort: null });
  });

  it('搜索去首尾空格；空串删除参数', () => {
    expect(queryPatch('  nas  ')).toEqual({ q: 'nas' });
    expect(queryPatch('   ')).toEqual({ q: null });
    expect(buildServicesSearch(params('q=old'), { q: '' }).search).toBe('');
  });

  it('清除筛选移除 q/group/status 并保留 sort', () => {
    expect(clearFiltersPatch()).toEqual({ q: null, group: null, status: null });
    const result = buildServicesSearch(
      params('q=nas&group=家庭&status=down&sort=lastChecked'),
      clearFiltersPatch(),
    );
    expect(result.changed).toBe(true);
    expect(result.search).toBe('sort=lastChecked');
  });

  it('写入同值不产生变更', () => {
    const result = buildServicesSearch(params('status=down'), { status: 'down' });
    expect(result.changed).toBe(false);
  });
});

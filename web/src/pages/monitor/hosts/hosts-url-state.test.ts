import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLocation, useNavigationType } from 'react-router-dom';
import { renderWithProviders } from '@/test/utils';
import {
  canonicalHostsParams,
  clearHostsFilters,
  hasHostFilters,
  readHostsUrlState,
  useHostsUrlState,
  writeHostsUrlState,
} from './hosts-url-state';

describe('hosts-url-state 读取', () => {
  it('读取 q/group/status/tag/expiry/sort/page', () => {
    const params = new URLSearchParams(
      'q=lab&group=A&status=online&tag=主力&expiry=within7d&sort=cpu&page=2',
    );
    expect(readHostsUrlState(params)).toEqual({
      state: {
        q: 'lab',
        group: 'A',
        status: 'online',
        tag: '主力',
        expiry: 'within7d',
        sort: 'cpu',
        page: 2,
      },
      canonical: false,
    });
  });

  it('缺省 URL 返回默认值且无需 canonical', () => {
    expect(readHostsUrlState(new URLSearchParams())).toEqual({
      state: {
        q: '',
        group: '',
        status: '',
        tag: '',
        expiry: '',
        sort: '',
        page: 1,
      },
      canonical: false,
    });
  });

  it('非法 status/sort 回默认并标记 canonical，保留无关参数', () => {
    const result = readHostsUrlState(new URLSearchParams('status=bogus&sort=nope'));
    expect(result.state.status).toBe('');
    expect(result.state.sort).toBe('');
    expect(result.canonical).toBe(true);
    const cleaned = canonicalHostsParams(new URLSearchParams('status=bogus&sort=nope&q=x&keep=1'));
    expect(cleaned.toString()).toBe('q=x&keep=1');
  });
});

describe('hosts-url-state 清洗', () => {
  it('tag 去首尾空格、超长/空/控制字符清理并标记 canonical', () => {
    const spaced = readHostsUrlState(new URLSearchParams('tag=%20主力%20'));
    expect(spaced.state.tag).toBe('主力');
    expect(spaced.canonical).toBe(true);
    expect(canonicalHostsParams(new URLSearchParams('tag=%20主力%20')).get('tag')).toBe('主力');

    const tooLong = 'a'.repeat(17);
    const long = readHostsUrlState(new URLSearchParams({ tag: tooLong }));
    expect(long.state.tag).toBe('');
    expect(long.canonical).toBe(true);
    expect(canonicalHostsParams(new URLSearchParams({ tag: tooLong })).get('tag')).toBeNull();

    const empty = readHostsUrlState(new URLSearchParams('tag='));
    expect(empty.state.tag).toBe('');
    expect(empty.canonical).toBe(true);
    expect(canonicalHostsParams(new URLSearchParams('tag=')).get('tag')).toBeNull();

    const control = readHostsUrlState(new URLSearchParams({ tag: 'a\u0001' }));
    expect(control.state.tag).toBe('');
    expect(control.canonical).toBe(true);
  });

  it('expiry 合法枚举保留；all/空/非法清理并标记 canonical', () => {
    for (const value of ['expired', 'within7d', 'unset']) {
      const result = readHostsUrlState(new URLSearchParams({ expiry: value }));
      expect(result.state.expiry).toBe(value);
      expect(result.canonical).toBe(false);
    }
    for (const value of ['all', '', 'bogus']) {
      const params = new URLSearchParams({ expiry: value });
      const result = readHostsUrlState(params);
      expect(result.state.expiry).toBe('');
      expect(result.canonical).toBe(true);
      expect(canonicalHostsParams(params).get('expiry')).toBeNull();
    }
  });
});

describe('hosts-url-state 分页', () => {
  it('page 正整数解析；1 省略；非法值回 1 并标记 canonical', () => {
    const valid = readHostsUrlState(new URLSearchParams('page=3'));
    expect(valid.state.page).toBe(3);
    expect(valid.canonical).toBe(false);
    expect(canonicalHostsParams(new URLSearchParams('page=3')).get('page')).toBe('3');

    for (const raw of ['abc', '0', '-1', '1.5', '01', '', '1000001']) {
      const result = readHostsUrlState(new URLSearchParams({ page: raw }));
      expect(result.state.page).toBe(1);
      expect(result.canonical).toBe(true);
      expect(canonicalHostsParams(new URLSearchParams({ page: raw })).get('page')).toBeNull();
    }

    const one = readHostsUrlState(new URLSearchParams('page=1'));
    expect(one.state.page).toBe(1);
    expect(one.canonical).toBe(true);
    expect(canonicalHostsParams(new URLSearchParams('page=1')).get('page')).toBeNull();
  });
});

describe('hosts-url-state 写入与清除', () => {
  it('写入：q 去首尾空格，空值移除，筛选/排序变化重置 page', () => {
    const base = new URLSearchParams('sort=name&page=2&keep=1');
    const next = writeHostsUrlState(base, { q: '  lab  ', group: 'A', status: 'pending' });
    expect(next.get('q')).toBe('lab');
    expect(next.get('group')).toBe('A');
    expect(next.get('status')).toBe('pending');
    expect(next.get('sort')).toBe('name');
    expect(next.get('keep')).toBe('1');
    expect(next.get('page')).toBeNull();

    const removed = writeHostsUrlState(next, { q: '', group: '', status: '' });
    expect(removed.get('q')).toBeNull();
    expect(removed.get('group')).toBeNull();
    expect(removed.get('status')).toBeNull();
    expect(removed.get('sort')).toBe('name');
  });

  it('写入 tag/expiry/page：清洗非法值，page<=1 省略，写 page 不动筛选', () => {
    const base = new URLSearchParams('q=lab&tag=old&expiry=expired&page=4');
    const tagged = writeHostsUrlState(base, { tag: ' 主力 ', expiry: 'within7d' });
    expect(tagged.get('tag')).toBe('主力');
    expect(tagged.get('expiry')).toBe('within7d');
    expect(tagged.get('page')).toBeNull();

    const clearedTag = writeHostsUrlState(tagged, { tag: '', expiry: '' });
    expect(clearedTag.get('tag')).toBeNull();
    expect(clearedTag.get('expiry')).toBeNull();

    const invalidTag = writeHostsUrlState(tagged, { tag: 'a'.repeat(17) });
    expect(invalidTag.get('tag')).toBeNull();

    const paged = writeHostsUrlState(new URLSearchParams('q=lab&sort=cpu&page=2'), { page: 3 });
    expect(paged.get('page')).toBe('3');
    expect(paged.get('q')).toBe('lab');
    expect(paged.get('sort')).toBe('cpu');

    const pageOne = writeHostsUrlState(paged, { page: 1 });
    expect(pageOne.get('page')).toBeNull();
    expect(pageOne.get('q')).toBe('lab');
  });

  it('清除筛选移除 q/group/status/tag/expiry/page，保留 sort 与无关参数', () => {
    const params = new URLSearchParams(
      'q=lab&group=A&status=offline&tag=主力&expiry=within7d&page=3&sort=memory&keep=1',
    );
    const cleared = clearHostsFilters(params);
    expect(cleared.toString()).toBe('sort=memory&keep=1');
    expect(hasHostFilters({ q: '', group: '', status: '', tag: '', expiry: '' })).toBe(false);
    expect(hasHostFilters({ q: 'lab', group: '', status: '', tag: '', expiry: '' })).toBe(true);
    expect(hasHostFilters({ q: '', group: '', status: '', tag: '主力', expiry: '' })).toBe(true);
    expect(hasHostFilters({ q: '', group: '', status: '', tag: '', expiry: 'unset' })).toBe(true);
    expect(hasHostFilters({ q: '   ', group: '', status: '', tag: '  ', expiry: '' })).toBe(false);
  });
});

function UrlProbe() {
  const url = useHostsUrlState();
  const location = useLocation();
  const navigationType = useNavigationType();
  return createElement(
    'div',
    null,
    createElement('button', { onClick: () => url.setQuery('lab') }, 'set-query'),
    createElement('button', { onClick: () => url.setTag('主力') }, 'set-tag'),
    createElement('button', { onClick: () => url.setExpiry('within7d') }, 'set-expiry'),
    createElement('button', { onClick: () => url.setSort('cpu') }, 'set-sort'),
    createElement('button', { onClick: () => url.setPage(3) }, 'set-page-3'),
    createElement('button', { onClick: () => url.setPage(1) }, 'set-page-1'),
    createElement('button', { onClick: url.clearFilters }, 'clear'),
    createElement('span', { 'data-testid': 'url-search' }, location.search),
    createElement('span', { 'data-testid': 'url-nav' }, navigationType),
    createElement(
      'span',
      { 'data-testid': 'url-state' },
      JSON.stringify({
        q: url.state.q,
        tag: url.state.tag,
        expiry: url.state.expiry,
        sort: url.state.sort,
        page: url.state.page,
      }),
    ),
  );
}

function renderProbe(route: string) {
  return renderWithProviders(createElement(UrlProbe), { route });
}

describe('useHostsUrlState', () => {
  it('q 用 replace 并重置 page；筛选/排序 push 并重置 page；翻页 push；1 省略', async () => {
    const user = userEvent.setup();
    renderProbe('/monitor/hosts?q=x&page=3&sort=cpu');
    expect(screen.getByTestId('url-search')).toHaveTextContent('?q=x&page=3&sort=cpu');

    await user.click(screen.getByRole('button', { name: 'set-query' }));
    expect(screen.getByTestId('url-search')).toHaveTextContent('?q=lab&sort=cpu');
    expect(screen.getByTestId('url-nav')).toHaveTextContent('REPLACE');

    await user.click(screen.getByRole('button', { name: 'set-page-3' }));
    expect(screen.getByTestId('url-search')).toHaveTextContent('?q=lab&sort=cpu&page=3');
    expect(screen.getByTestId('url-nav')).toHaveTextContent('PUSH');

    await user.click(screen.getByRole('button', { name: 'set-tag' }));
    expect(screen.getByTestId('url-search')).toHaveTextContent(
      '?q=lab&sort=cpu&tag=%E4%B8%BB%E5%8A%9B',
    );
    expect(screen.getByTestId('url-nav')).toHaveTextContent('PUSH');

    await user.click(screen.getByRole('button', { name: 'set-page-3' }));
    await user.click(screen.getByRole('button', { name: 'set-expiry' }));
    expect(screen.getByTestId('url-search')).toHaveTextContent(
      '?q=lab&sort=cpu&tag=%E4%B8%BB%E5%8A%9B&expiry=within7d',
    );

    await user.click(screen.getByRole('button', { name: 'set-page-3' }));
    expect(screen.getByTestId('url-search')).toHaveTextContent('page=3');
    await user.click(screen.getByRole('button', { name: 'set-page-1' }));
    expect(screen.getByTestId('url-search')).not.toHaveTextContent('page=1');
    expect(screen.getByTestId('url-nav')).toHaveTextContent('PUSH');
  });

  it('clearFilters 清除筛选与 page，保留 sort', async () => {
    const user = userEvent.setup();
    renderProbe('/monitor/hosts?q=x&tag=主力&expiry=unset&page=2&sort=cpu');
    await user.click(screen.getByRole('button', { name: 'clear' }));
    expect(screen.getByTestId('url-search')).toHaveTextContent('?sort=cpu');
  });

  it('canonical 非法值用 replace 清理', async () => {
    renderProbe('/monitor/hosts?status=bogus&tag=abc&page=1&sort=name');
    expect(await screen.findByTestId('url-search')).toHaveTextContent('?tag=abc&sort=name');
    expect(screen.getByTestId('url-nav')).toHaveTextContent('REPLACE');
  });
});

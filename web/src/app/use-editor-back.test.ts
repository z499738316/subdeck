/*
 * R1：编辑页返回来路只信 location.state.from，且必须过列表路由白名单。
 * 非法/外部/非对象/缺字段一律返回 null（按「无来路」处理，走静态 fallback）。
 */
import { describe, expect, it } from 'vitest';
import { readListOrigin, type ListOrigin } from './use-editor-back';

function state(from: unknown): unknown {
  return { from };
}

function origin(pathname: string, search = ''): ListOrigin {
  return { pathname, search };
}

const validCases: [string, string][] = [
  ['/', ''],
  ['/', '?q=demo&kind=ai_model'],
  ['/rules', '?q=rule'],
  ['/rules/proxy', ''],
  ['/rules/replace', '?enabled=enabled'],
  ['/rules/toc', ''],
  ['/tvbox', ''],
  ['/booksources', '?q=book'],
  ['/opml', ''],
  ['/generic', ''],
  ['/ai-models', '?q=cluster'],
  ['/subscriptions', ''],
  ['/aggregates', '?kind=profile'],
  ['/aggregates', '?kind=mcp&q=x'],
];

describe('readListOrigin 合法来路', () => {
  it.each(validCases)('%s%s 原样返回', (pathname, search) => {
    expect(readListOrigin(state({ pathname, search }))).toEqual(origin(pathname, search));
  });
});

const invalidCases: [string, unknown][] = [
  ['外部绝对地址', state({ pathname: 'https://evil.example', search: '' })],
  ['协议相对地址', state({ pathname: '//evil.example', search: '' })],
  ['反斜杠转义', state({ pathname: '/\\evil.example', search: '' })],
  ['javascript 伪协议', state({ pathname: 'javascript:alert(1)', search: '' })],
  ['编辑页自身的路由', state({ pathname: '/r/1', search: '' })],
  ['登录页', state({ pathname: '/login', search: '' })],
  ['未知规则子类型', state({ pathname: '/rules/unknown', search: '' })],
  ['聚合缺 kind', state({ pathname: '/aggregates', search: '' })],
  ['聚合未知 kind', state({ pathname: '/aggregates', search: '?kind=unknown' })],
  ['query 带 from', state({ pathname: '/', search: '?from=//evil.example' })],
  ['query 带 redirect', state({ pathname: '/', search: '?redirect=//evil.example' })],
  ['query 带 next', state({ pathname: '/', search: '?next=https://evil.example' })],
  ['非对象 from', state('https://evil.example')],
  ['数组 from', state(['/', ''])],
  ['null from', state(null)],
  ['缺 pathname', state({ search: '' })],
  ['缺 search', state({ pathname: '/' })],
  ['pathname 非字符串', state({ pathname: 1, search: '' })],
  ['search 非字符串', state({ pathname: '/', search: 1 })],
  ['空 pathname', state({ pathname: '', search: '' })],
  ['state 本身为 null', null],
  ['state 本身为字符串', 'https://evil.example'],
  ['state 无 from', {}],
];

describe('readListOrigin 非法来路一律返回 null', () => {
  it.each(invalidCases)('%s', (_label, value) => {
    expect(readListOrigin(value)).toBeNull();
  });

  it('state.from 里的其他字段不参与返回（只取 pathname/search）', () => {
    expect(
      readListOrigin({
        from: { pathname: '/', search: '?q=x', redirect: '//evil.example', scrollTop: 999 },
      }),
    ).toEqual(origin('/', '?q=x'));
  });
});

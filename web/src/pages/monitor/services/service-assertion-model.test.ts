import { describe, expect, it } from 'vitest';
import {
  EMPTY_ASSERTIONS,
  assertionCountOf,
  assertionFormFromItem,
  assertionSummaryRows,
  buildAssertionsPayload,
  failureReasonLabel,
  isValidJsonPath,
  validateAssertionsForm,
  withoutBodyAssertions,
} from './service-assertion-model';

describe('服务断言模型', () => {
  it('回读与计数：六类断言最多 5 项', () => {
    const values = assertionFormFromItem({
      bodyContains: 'ok',
      bodyNotContains: 'error',
      json: { path: '$.data.items[0].id', mode: 'equals', value: 7 },
      header: { name: 'x-health', value: 'ok' },
      maxResponseMs: 1500,
    });
    expect(assertionCountOf(values)).toBe(5);
    expect(values.jsonValue).toBe('7');
    expect(assertionFormFromItem(null)).toEqual(EMPTY_ASSERTIONS);
  });

  it('校验：阈值范围与超时关系', () => {
    const base = { ...EMPTY_ASSERTIONS, jsonPath: 'a.b', jsonMode: 'equals' as const };
    expect(
      validateAssertionsForm(
        { ...base, maxResponseMs: '99' },
        { method: 'GET', timeoutSeconds: 10 },
      ),
    ).toMatchObject({ maxResponseMs: '需为 100–60000 的整数' });
    expect(
      validateAssertionsForm(
        { ...base, maxResponseMs: '10000' },
        { method: 'GET', timeoutSeconds: 10 },
      ),
    ).toMatchObject({ maxResponseMs: '需小于超时 10000 ms' });
  });
});

describe('服务断言模型 · 路径与载荷', () => {
  it('校验：JSON 路径与期望值', () => {
    const base = { ...EMPTY_ASSERTIONS, jsonPath: 'a.b', jsonMode: 'equals' as const };
    expect(
      validateAssertionsForm({ ...base, jsonValue: '[1]' }, { method: 'GET', timeoutSeconds: 10 }),
    ).toMatchObject({ jsonValue: '期望值需为 JSON 字符串、数字、布尔或 null' });
    expect(
      validateAssertionsForm({ ...base, jsonValue: '"ok"' }, { method: 'GET', timeoutSeconds: 10 }),
    ).toEqual({});
    expect(isValidJsonPath('__proto__.x')).toBe(false);
    expect(isValidJsonPath('a.b[0].c')).toBe(true);
  });

  it('HEAD 清空正文断言；提交载荷只带非空项', () => {
    const values = {
      ...EMPTY_ASSERTIONS,
      bodyContains: 'ok',
      headerName: 'x-a',
      maxResponseMs: '1000',
    };
    const head = withoutBodyAssertions(values);
    expect(head.bodyContains).toBe('');
    expect(head.headerName).toBe('x-a');
    const payload = buildAssertionsPayload(head, 'HEAD');
    expect(payload).toEqual({ header: { name: 'x-a' }, maxResponseMs: 1000 });
    expect(buildAssertionsPayload(EMPTY_ASSERTIONS, 'GET')).toBeUndefined();
  });

  it('摘要与失败原因标签不包含正文', () => {
    const rows = assertionSummaryRows({
      header: { name: 'x-a' },
      json: { path: 'data.id', mode: 'equals', value: 'x' },
    });
    expect(rows.map((row) => row.label)).toEqual(['响应头', 'JSON']);
    expect(rows[0].value).toBe('x-a 存在');
    expect(failureReasonLabel('json_path_missing')).toBe('JSON 路径不存在');
    expect(failureReasonLabel('unknown')).toBe('');
  });
});

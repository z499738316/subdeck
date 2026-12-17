import { describe, expect, it } from 'vitest';
import type { ResourceValidationResponse } from '@/lib/contracts/generated';
import {
  issueLineText,
  issuePrefix,
  normalizeValidation,
  validationHasIssues,
  validationStatus,
  validationSummaryText,
} from './validation-model';

const PAGINATION = { page: 1, pageSize: 50, total: 0, totalPages: 1, hasMore: false };

function response(partial: Partial<ResourceValidationResponse> = {}): ResourceValidationResponse {
  return {
    data: [],
    pagination: PAGINATION,
    meta: { summary: {} },
    ...partial,
  };
}

describe('normalizeValidation', () => {
  it('reads meta.summary and maps issues into error/warning messages', () => {
    const view = normalizeValidation(
      response({
        data: [
          {
            id: 1,
            name: 'A',
            slug: 'a',
            kind: 'rules',
            errors: 1,
            warnings: 0,
            issues: [{ level: 'error', message: '坏规则' }],
          },
          {
            id: 2,
            name: 'B',
            slug: 'b',
            kind: 'raw',
            errors: 0,
            warnings: 1,
            issues: [{ level: 'warning', message: '缺少换行' }],
          },
        ],
        pagination: { ...PAGINATION, total: 2 },
        meta: { summary: { resources: 3, clean: 1, withIssues: 2, errors: 3, warnings: 1 } },
      }),
    );
    expect(view.summary).toEqual({ resources: 3, clean: 1, withIssues: 2, errors: 3, warnings: 1 });
    expect(view.items[0].errors).toEqual(['坏规则']);
    expect(view.items[1].warnings).toEqual(['缺少换行']);
    expect(view.pagination).toEqual({
      page: 1,
      pageSize: 50,
      total: 2,
      totalPages: 1,
      hasMore: false,
    });
  });
});

describe('normalizeValidation 不按当页条目推算 summary', () => {
  it('does not derive summary counts from items when meta.summary is absent', () => {
    const view = normalizeValidation(
      response({
        data: [
          {
            id: 1,
            name: 'A',
            slug: 'a',
            kind: 'raw',
            issues: [
              { level: 'error', message: 'e1' },
              { level: 'error', message: 'e2' },
              { level: 'warning', message: 'w1' },
            ],
          },
          { id: 2, name: 'B', slug: 'b', kind: 'raw', issues: [] },
        ],
        pagination: { ...PAGINATION, total: 2 },
      }),
    );
    expect(view.summary).toEqual({
      resources: 0,
      clean: 0,
      withIssues: 0,
      errors: 0,
      warnings: 0,
    });
    expect(view.pagination.total).toBe(2);
  });

  it('handles an empty response without throwing', () => {
    const view = normalizeValidation(response());
    expect(view.items).toEqual([]);
    expect(view.summary.withIssues).toBe(0);
    expect(view.pagination.totalPages).toBe(1);
  });

  it('falls back to total=items.length and totalPages=1 when pagination is missing', () => {
    const legacy = {
      data: [{ id: 1, name: 'A', slug: 'a', kind: 'raw', issues: [] }],
      meta: { summary: { resources: 1, withIssues: 1 } },
    } as unknown as ResourceValidationResponse;
    const view = normalizeValidation(legacy);
    expect(view.pagination).toEqual({
      page: 1,
      pageSize: 50,
      total: 1,
      totalPages: 1,
      hasMore: false,
    });
  });
});

describe('validationStatus', () => {
  const clean = normalizeValidation(
    response({
      pagination: { ...PAGINATION, total: 2 },
      meta: { summary: { resources: 2, withIssues: 0 } },
    }),
  );
  const issues = normalizeValidation(
    response({
      pagination: { ...PAGINATION, total: 2 },
      meta: { summary: { resources: 2, withIssues: 1 } },
    }),
  );

  it('reports loading and failure before data status', () => {
    expect(validationStatus({ data: null, loading: true, error: false })).toBe('busy');
    expect(validationStatus({ data: clean, loading: true, error: false })).toBe('busy');
    expect(validationStatus({ data: clean, loading: false, error: true })).toBe('error');
  });

  it('reports ok, issues and idle', () => {
    expect(validationStatus({ data: clean, loading: false, error: false })).toBe('ok');
    expect(validationStatus({ data: issues, loading: false, error: false })).toBe('issues');
    expect(validationStatus({ data: null, loading: false, error: false })).toBe('idle');
  });
});

describe('validationStatus warning-only', () => {
  it('treats warning-only summaries as issues', () => {
    const warningOnly = normalizeValidation(
      response({
        data: [
          {
            id: 1,
            name: '仅警告',
            slug: 'warn',
            kind: 'raw',
            errors: 0,
            warnings: 1,
            issues: [{ level: 'warning', message: '可优化' }],
          },
        ],
        pagination: { ...PAGINATION, total: 1 },
        meta: { summary: { resources: 1, clean: 0, withIssues: 1, errors: 0, warnings: 1 } },
      }),
    );
    expect(warningOnly.items[0].errors).toEqual([]);
    expect(warningOnly.items[0].warnings).toEqual(['可优化']);
    expect(warningOnly.summary.withIssues).toBe(1);
    expect(validationStatus({ data: warningOnly, loading: false, error: false })).toBe('issues');
    expect(
      validationStatus({
        data: normalizeValidation(
          response({
            meta: { summary: { resources: 1, clean: 1, withIssues: 0, errors: 0, warnings: 1 } },
          }),
        ),
        loading: false,
        error: false,
      }),
    ).toBe('issues');
  });
});

describe('校验辅助函数', () => {
  it('prefixes error and warning issue lines', () => {
    expect(issuePrefix('error')).toBe('错误：');
    expect(issuePrefix('warning')).toBe('警告：');
    expect(issueLineText('error', '坏规则')).toBe('错误：坏规则');
    expect(issueLineText('warning', '缺少换行')).toBe('警告：缺少换行');
  });

  it('builds the full summary line from meta summary counts', () => {
    const clean = { resources: 4, clean: 4, withIssues: 0, errors: 0, warnings: 0 };
    const issues = { resources: 10, clean: 7, withIssues: 3, errors: 1, warnings: 4 };
    expect(validationHasIssues(clean)).toBe(false);
    expect(validationHasIssues(issues)).toBe(true);
    expect(validationSummaryText(clean)).toBe('共检查 4 个资源，未发现问题。');
    expect(validationSummaryText(issues)).toBe(
      '共检查 10 个资源，3 个有问题：1 个错误、4 个警告。',
    );
  });

  it('keeps summary larger than the current page', () => {
    const view = normalizeValidation(
      response({
        data: [
          {
            id: 1,
            name: 'A',
            slug: 'a',
            kind: 'raw',
            errors: 1,
            warnings: 0,
            issues: [{ level: 'error', message: '问题一' }],
          },
        ],
        pagination: { ...PAGINATION, total: 9, totalPages: 2, hasMore: true },
        meta: { summary: { resources: 30, clean: 21, withIssues: 9, errors: 10, warnings: 2 } },
      }),
    );
    expect(view.items).toHaveLength(1);
    expect(view.summary).toEqual({
      resources: 30,
      clean: 21,
      withIssues: 9,
      errors: 10,
      warnings: 2,
    });
  });

  it('falls back withIssues=1 when summary has problem counts without withIssues', () => {
    const view = normalizeValidation(
      response({
        meta: { summary: { resources: 2, clean: 1, errors: 0, warnings: 1 } },
      }),
    );
    expect(view.summary.withIssues).toBe(1);
    expect(validationStatus({ data: view, loading: false, error: false })).toBe('issues');
  });
});

describe('校验消息展示层清洗', () => {
  it('去除 C0/DEL/C1/U+2028/U+2029 并限长，不按括号截断或改写', () => {
    const control = String.fromCharCode(0, 1, 0x7f, 0x85, 0x9f, 0x2028, 0x2029);
    const message = `字段「x」SENTINEL[a]${control}${'尾'.repeat(260)}`;
    const view = normalizeValidation(
      response({
        data: [
          {
            id: 1,
            name: 'A',
            slug: 'a',
            kind: 'raw',
            errors: 1,
            warnings: 0,
            issues: [{ level: 'error', message }],
          },
        ],
        pagination: { ...PAGINATION, total: 1 },
      }),
    );
    const shown = view.items[0].errors[0];
    expect(shown).toContain('字段「x」SENTINEL[a]');
    expect(Array.from(shown).length).toBe(200);
    // eslint-disable-next-line no-control-regex -- 断言展示消息不含控制字符
    expect(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(shown)).toBe(false);
  });
});

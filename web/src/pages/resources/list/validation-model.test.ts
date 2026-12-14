import { describe, expect, it } from 'vitest';
import type { ResourceValidationResponse } from '@/lib/contracts/generated';
import { normalizeValidation, validationStatus } from './validation-model';

const PAGINATION = { page: 1, pageSize: 200, total: 0, totalPages: 0, hasMore: false };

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
  });
});

describe('normalizeValidation 派生计数', () => {
  it('derives counts from items when meta.summary is absent', () => {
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
    expect(view.summary.resources).toBe(2);
    expect(view.summary.withIssues).toBe(1);
    expect(view.summary.errors).toBe(2);
    expect(view.summary.warnings).toBe(1);
  });

  it('handles an empty response without throwing', () => {
    const view = normalizeValidation(response());
    expect(view.items).toEqual([]);
    expect(view.summary.withIssues).toBe(0);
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

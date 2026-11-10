import { describe, expect, it } from 'vitest';
import { normalizeValidation, validationStatus } from './validation-model';

describe('normalizeValidation', () => {
  it('parses summary, items and checkedAt', () => {
    const view = normalizeValidation({
      summary: { resources: 3, clean: 1, withIssues: 2, errors: 3, warnings: 1 },
      items: [
        { name: 'A', slug: 'a', kind: 'rules', errors: ['坏规则'], warnings: [] },
        { name: 'B', slug: 'b', kind: 'raw', errors: [], warnings: [{ message: '缺少换行' }] },
      ],
      checkedAt: '2026-11-10T10:00:00.000Z',
    });
    expect(view.summary).toEqual({ resources: 3, clean: 1, withIssues: 2, errors: 3, warnings: 1 });
    expect(view.items[0].errors).toEqual(['坏规则']);
    expect(view.items[1].warnings).toEqual(['缺少换行']);
    expect(view.checkedAt).toBe('2026-11-10T10:00:00.000Z');
  });

  it('derives counts when summary is missing', () => {
    const view = normalizeValidation({
      issues: [
        { name: 'A', errors: ['e1', 'e2'], warnings: ['w1'] },
        { name: 'B', errors: [], warnings: [] },
      ],
    });
    expect(view.summary.resources).toBe(0);
    expect(view.summary.withIssues).toBe(1);
    expect(view.summary.errors).toBe(2);
    expect(view.summary.warnings).toBe(1);
  });

  it('handles an empty response without throwing', () => {
    const view = normalizeValidation(undefined);
    expect(view.items).toEqual([]);
    expect(view.summary.withIssues).toBe(0);
    expect(view.checkedAt).toBeNull();
  });
});

describe('validationStatus', () => {
  const clean = normalizeValidation({ summary: { resources: 2, withIssues: 0 } });
  const issues = normalizeValidation({ summary: { resources: 2, withIssues: 1 } });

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

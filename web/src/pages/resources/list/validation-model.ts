import type { ResourceValidationResponse } from '@/lib/contracts/generated';

export interface ValidationFinding {
  name: string;
  slug: string;
  kind: string;
  errors: string[];
  warnings: string[];
}

export interface ValidationSummaryView {
  resources: number;
  clean: number;
  withIssues: number;
  errors: number;
  warnings: number;
}

export interface ValidationView {
  summary: ValidationSummaryView;
  items: ValidationFinding[];
}

function num(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function messagesOf(
  issues: ResourceValidationResponse['data'][number]['issues'],
  level: 'error' | 'warning',
): string[] {
  return (issues ?? [])
    .filter((issue) => issue.level === level)
    .map((issue) => issue.message)
    .filter(Boolean);
}

function findingOf(item: ResourceValidationResponse['data'][number]): ValidationFinding {
  return {
    name: item.name || '未命名资源',
    slug: item.slug ?? '',
    kind: item.kind ?? '',
    errors: messagesOf(item.issues, 'error'),
    warnings: messagesOf(item.issues, 'warning'),
  };
}

/** 契约校验响应 → 列表横幅视图；计数优先取 meta.summary，缺失时按条目本地汇总。 */
export function normalizeValidation(response: ResourceValidationResponse): ValidationView {
  const summary = response.meta.summary;
  const items = response.data.map(findingOf);
  const errors = num(summary.errors) || items.reduce((sum, item) => sum + item.errors.length, 0);
  const warnings =
    num(summary.warnings) || items.reduce((sum, item) => sum + item.warnings.length, 0);
  const withIssues = num(summary.withIssues) || items.filter(hasFinding).length;
  const resources = num(summary.resources) || response.pagination.total;
  return {
    summary: {
      resources,
      clean: num(summary.clean) || Math.max(0, resources - withIssues),
      withIssues,
      errors,
      warnings,
    },
    items,
  };
}

function hasFinding(item: ValidationFinding): boolean {
  return item.errors.length > 0 || item.warnings.length > 0;
}

export type ValidationStatus = 'idle' | 'busy' | 'ok' | 'issues' | 'error';

export function validationStatus(input: {
  data: ValidationView | null;
  loading: boolean;
  error: boolean;
}): ValidationStatus {
  if (input.loading) return 'busy';
  if (input.error) return 'error';
  if (!input.data) return 'idle';
  return input.data.summary.withIssues > 0 ? 'issues' : 'ok';
}

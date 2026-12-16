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

export interface ValidationPaginationView {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

export interface ValidationView {
  summary: ValidationSummaryView;
  items: ValidationFinding[];
  pagination: ValidationPaginationView;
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

function paginationOf(
  response: ResourceValidationResponse,
  itemCount: number,
): ValidationPaginationView {
  const pagination = response.pagination as
    Partial<NonNullable<ResourceValidationResponse['pagination']>> | null | undefined;
  if (!pagination) {
    return {
      page: 1,
      pageSize: 50,
      total: itemCount,
      totalPages: 1,
      hasMore: false,
    };
  }
  return {
    page: num(pagination.page) || 1,
    pageSize: num(pagination.pageSize) || 50,
    total:
      typeof pagination.total === 'number' && Number.isFinite(pagination.total)
        ? pagination.total
        : itemCount,
    totalPages: Math.max(1, num(pagination.totalPages)),
    hasMore: Boolean(pagination.hasMore),
  };
}

/**
 * 契约校验响应 → 列表横幅视图：summary 为服务端全量统计（meta.summary），
 * 不得由当前页 items 推算；缺 pagination 时按单页兼容回退。
 */
export function normalizeValidation(response: ResourceValidationResponse): ValidationView {
  const summary = response.meta?.summary;
  const items = response.data.map(findingOf);
  return {
    summary: {
      resources: num(summary?.resources),
      clean: num(summary?.clean),
      withIssues: num(summary?.withIssues),
      errors: num(summary?.errors),
      warnings: num(summary?.warnings),
    },
    items,
    pagination: paginationOf(response, items.length),
  };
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

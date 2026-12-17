import type { ResourceValidationResponse } from '@/lib/contracts/generated';
import { sanitizeIssueText } from '@/lib/validation-text';

export type ValidationIssueLevel = 'error' | 'warning';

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

const ISSUE_PREFIX: Record<ValidationIssueLevel, string> = {
  error: '错误：',
  warning: '警告：',
};

export function issuePrefix(level: ValidationIssueLevel): string {
  return ISSUE_PREFIX[level];
}

export function issueLineText(level: ValidationIssueLevel, message: string): string {
  return `${ISSUE_PREFIX[level]}${message}`;
}

export function validationHasIssues(summary: ValidationSummaryView): boolean {
  return summary.withIssues > 0 || summary.errors > 0 || summary.warnings > 0;
}

export function validationSummaryText(summary: ValidationSummaryView): string {
  if (!validationHasIssues(summary)) {
    return `共检查 ${summary.resources} 个资源，未发现问题。`;
  }
  const withIssues = summary.withIssues > 0 ? summary.withIssues : 1;
  return `共检查 ${summary.resources} 个资源，${withIssues} 个有问题：${summary.errors} 个错误、${summary.warnings} 个警告。`;
}

function num(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function messagesOf(
  issues: ResourceValidationResponse['data'][number]['issues'],
  level: ValidationIssueLevel,
): string[] {
  return (issues ?? [])
    .filter((issue) => issue.level === level)
    .map((issue) => sanitizeIssueText(issue.message))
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

function summaryOf(
  summary: ResourceValidationResponse['meta']['summary'] | undefined,
): ValidationSummaryView {
  const errors = num(summary?.errors);
  const warnings = num(summary?.warnings);
  const rawWithIssues = num(summary?.withIssues);
  const withIssues = rawWithIssues > 0 ? rawWithIssues : errors > 0 || warnings > 0 ? 1 : 0;
  return {
    resources: num(summary?.resources),
    clean: num(summary?.clean),
    withIssues,
    errors,
    warnings,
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
  const items = (response.data ?? []).map(findingOf);
  return {
    summary: summaryOf(response.meta?.summary),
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
  return validationHasIssues(input.data.summary) ? 'issues' : 'ok';
}

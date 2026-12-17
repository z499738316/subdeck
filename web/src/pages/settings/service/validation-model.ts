import type { ResourceValidationResponse } from '@/lib/contracts/generated';
import type { JsonObject } from '@/lib/types';
import type { LampStatus } from '@/components/common/status-lamp';
import { sanitizeIssueText } from '@/lib/validation-text';

export type ValidationState = 'unchecked' | 'checking' | 'passed' | 'problems' | 'error';

export interface ValidationSummary {
  resources: number;
  clean: number;
  withIssues: number;
  errors: number;
  warnings: number;
}

export interface ValidationResourceIssue {
  level?: string;
  message?: string;
  [key: string]: unknown;
}

export interface ValidationResourceResult {
  id: number | string;
  name: string;
  slug: string;
  kind: string;
  errors: number;
  warnings: number;
  issues: ValidationResourceIssue[];
}

export interface ValidationPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ValidationView {
  summary: ValidationSummary;
  items: ValidationResourceResult[];
  pagination: ValidationPagination;
}

export interface ValidationPanelState {
  status: ValidationState;
  view?: ValidationView;
  error?: string;
  page?: number;
}

function numberField(source: JsonObject | undefined, key: string): number {
  const value = source?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function textField(source: JsonObject, key: string, fallback = ''): string {
  const value = source[key];
  return typeof value === 'string' ? value : fallback;
}

function toIssue(value: unknown): ValidationResourceIssue {
  if (!value || typeof value !== 'object') return {};
  const issue = value as ValidationResourceIssue;
  return typeof issue.message === 'string'
    ? { ...issue, message: sanitizeIssueText(issue.message) }
    : issue;
}

export function validationIssuePrefix(level: string | undefined): '错误：' | '警告：' {
  return level === 'warning' ? '警告：' : '错误：';
}

export function validationHasIssues(summary: ValidationSummary): boolean {
  return summary.withIssues > 0 || summary.errors > 0 || summary.warnings > 0;
}

function summaryOf(source: JsonObject | undefined): ValidationSummary {
  const errors = numberField(source, 'errors');
  const warnings = numberField(source, 'warnings');
  const rawWithIssues = numberField(source, 'withIssues');
  const withIssues = rawWithIssues > 0 ? rawWithIssues : errors > 0 || warnings > 0 ? 1 : 0;
  return {
    resources: numberField(source, 'resources'),
    clean: numberField(source, 'clean'),
    withIssues,
    errors,
    warnings,
  };
}

function readPagination(
  response: ResourceValidationResponse,
  itemCount: number,
): ValidationPagination {
  const pagination = response.pagination as JsonObject | null | undefined;
  if (!pagination || typeof pagination !== 'object') {
    return { page: 1, pageSize: 50, total: itemCount, totalPages: 1 };
  }
  const page = numberField(pagination, 'page') || 1;
  const pageSize = numberField(pagination, 'pageSize') || 50;
  const total =
    typeof pagination.total === 'number' && Number.isFinite(pagination.total)
      ? pagination.total
      : itemCount;
  const totalPages = Math.max(1, numberField(pagination, 'totalPages'));
  return { page, pageSize, total, totalPages };
}

function issueCount(
  item: JsonObject,
  issues: ValidationResourceIssue[],
  level: 'error' | 'warning',
): number {
  const raw = item[level === 'error' ? 'errors' : 'warnings'];
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  return issues.filter((issue) => issue.level === level && issue.message).length;
}

function toResult(item: JsonObject): ValidationResourceResult {
  const issues = Array.isArray(item.issues) ? item.issues.map(toIssue) : [];
  return {
    id: typeof item.id === 'number' || typeof item.id === 'string' ? item.id : '',
    name: textField(item, 'name', '未命名资源'),
    slug: textField(item, 'slug'),
    kind: textField(item, 'kind'),
    errors: issueCount(item, issues, 'error'),
    warnings: issueCount(item, issues, 'warning'),
    issues,
  };
}

/** 3.0 契约：data 为问题资源页，meta.summary 为全量汇总，pagination 为服务端分页。 */
export function readValidationView(response: ResourceValidationResponse): ValidationView {
  const data = Array.isArray(response.data)
    ? response.data.filter((item): item is JsonObject => Boolean(item) && typeof item === 'object')
    : [];
  const summarySource = (response.meta?.summary ?? undefined) as JsonObject | undefined;
  const items = data.map(toResult);
  return {
    summary: summaryOf(summarySource),
    items,
    pagination: readPagination(response, items.length),
  };
}

export function validatedStatus(view: ValidationView | undefined): ValidationState {
  if (!view) return 'unchecked';
  return validationHasIssues(view.summary) ? 'problems' : 'passed';
}

export const VALIDATION_STATUS_META: Record<ValidationState, { label: string; lamp: LampStatus }> =
  {
    unchecked: { label: '未检查', lamp: 'idle' },
    checking: { label: '检查中', lamp: 'busy' },
    passed: { label: '通过', lamp: 'ok' },
    problems: { label: '存在问题', lamp: 'warn' },
    error: { label: '检查失败', lamp: 'error' },
  };

export function validationResultText(view: ValidationView): string {
  if (!validationHasIssues(view.summary)) {
    return `共检查 ${view.summary.resources} 个资源，未发现问题。`;
  }
  const withIssues = view.summary.withIssues > 0 ? view.summary.withIssues : 1;
  return `共检查 ${view.summary.resources} 个资源，${withIssues} 个有问题：${view.summary.errors} 个错误、${view.summary.warnings} 个警告。`;
}

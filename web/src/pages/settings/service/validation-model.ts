import type { ResourceValidationResponse } from '@/lib/contracts/generated';
import type { JsonObject } from '@/lib/types';
import type { LampStatus } from '@/components/common/status-lamp';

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
  return value && typeof value === 'object' ? (value as ValidationResourceIssue) : {};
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

/** 3.0 契约：data 为问题资源页，meta.summary 为全量汇总，pagination 为服务端分页。 */
export function readValidationView(response: ResourceValidationResponse): ValidationView {
  const summarySource = response.meta.summary;
  const summary: ValidationSummary = {
    resources: numberField(summarySource, 'resources'),
    clean: numberField(summarySource, 'clean'),
    withIssues: numberField(summarySource, 'withIssues'),
    errors: numberField(summarySource, 'errors'),
    warnings: numberField(summarySource, 'warnings'),
  };
  const items = response.data
    .filter((item): item is JsonObject => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      id: typeof item.id === 'number' || typeof item.id === 'string' ? item.id : '',
      name: textField(item, 'name', '未命名资源'),
      slug: textField(item, 'slug'),
      kind: textField(item, 'kind'),
      errors: numberField(item, 'errors'),
      warnings: numberField(item, 'warnings'),
      issues: Array.isArray(item.issues) ? item.issues.map(toIssue) : [],
    }));
  return { summary, items, pagination: readPagination(response, items.length) };
}

export function validatedStatus(view: ValidationView | undefined): ValidationState {
  if (!view) return 'unchecked';
  return view.summary.errors > 0 ? 'problems' : 'passed';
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
  if (view.summary.errors === 0 && view.summary.warnings === 0) {
    return `共检查 ${view.summary.resources} 个资源，未发现问题。`;
  }
  return `共检查 ${view.summary.resources} 个资源，${view.summary.withIssues} 个有问题：${view.summary.errors} 个错误、${view.summary.warnings} 个警告。`;
}

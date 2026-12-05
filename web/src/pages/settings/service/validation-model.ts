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

export interface ValidationView {
  summary: ValidationSummary;
  items: ValidationResourceResult[];
}

export interface ValidationPanelState {
  status: ValidationState;
  view?: ValidationView;
  error?: string;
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

/** 3.0 契约：data 为资源列表，meta.summary 为汇总。 */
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
  return { summary, items };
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
  if (!view.summary.resources) return '当前没有可校验的资源。';
  if (view.summary.errors === 0 && view.summary.warnings === 0) {
    return `已检查 ${view.summary.resources} 个资源，未发现问题。`;
  }
  return `已检查 ${view.summary.resources} 个资源，${view.summary.withIssues} 个存在问题：${view.summary.errors} 个错误、${view.summary.warnings} 个警告。`;
}

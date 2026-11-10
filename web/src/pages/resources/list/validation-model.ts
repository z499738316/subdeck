import type { JsonObject } from '@/lib/api-types';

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
  checkedAt: string | null;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function messagesOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>;
        return str(record.message) || str(record.msg) || str(record.detail);
      }
      return '';
    })
    .filter(Boolean);
}

function findingOf(raw: unknown): ValidationFinding {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    name: str(record.name),
    slug: str(record.slug),
    kind: str(record.kind),
    errors: messagesOf(record.errors),
    warnings: messagesOf(record.warnings),
  };
}

/** 把后端只读校验响应当作不可信数据解析；字段缺失时按空处理。 */
export function normalizeValidation(raw: JsonObject | undefined): ValidationView {
  const input = raw || {};
  const list = Array.isArray(input.items)
    ? input.items
    : Array.isArray(input.issues)
      ? input.issues
      : [];
  const items = (list as unknown[]).map(findingOf);
  const summary = (
    input.summary && typeof input.summary === 'object' ? input.summary : {}
  ) as Record<string, unknown>;
  const errors = num(summary.errors) || items.reduce((sum, item) => sum + item.errors.length, 0);
  const warnings =
    num(summary.warnings) || items.reduce((sum, item) => sum + item.warnings.length, 0);
  const withIssues = num(summary.withIssues) || items.filter(hasFinding).length;
  return {
    summary: {
      resources: num(summary.resources),
      clean: num(summary.clean) || Math.max(0, num(summary.resources) - withIssues),
      withIssues,
      errors,
      warnings,
    },
    items,
    checkedAt: str(input.checkedAt) || null,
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

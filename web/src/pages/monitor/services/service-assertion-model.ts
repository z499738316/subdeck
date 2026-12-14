import type { B4MonitorView } from '@/lib/contracts/generated';

/** 服务监控响应断言：默认值、回读、校验与摘要（02-ui §2.2）。 */

export type AssertionJsonMode = 'exists' | 'equals';

export interface AssertionFormValues {
  maxResponseMs: string;
  headerName: string;
  headerValue: string;
  bodyContains: string;
  bodyNotContains: string;
  jsonPath: string;
  jsonMode: AssertionJsonMode;
  jsonValue: string;
}

export type AssertionFormErrors = Partial<Record<keyof AssertionFormValues | 'form', string>>;

export const EMPTY_ASSERTIONS: AssertionFormValues = {
  maxResponseMs: '',
  headerName: '',
  headerValue: '',
  bodyContains: '',
  bodyNotContains: '',
  jsonPath: '',
  jsonMode: 'exists',
  jsonValue: '',
};

export type MonitorAssertions = NonNullable<B4MonitorView['assertions']>;

export function assertionFormFromItem(
  assertions: MonitorAssertions | null | undefined,
): AssertionFormValues {
  if (!assertions) return EMPTY_ASSERTIONS;
  return {
    maxResponseMs: assertions.maxResponseMs === undefined ? '' : String(assertions.maxResponseMs),
    headerName: assertions.header?.name ?? '',
    headerValue: assertions.header?.value ?? '',
    bodyContains: assertions.bodyContains ?? '',
    bodyNotContains: assertions.bodyNotContains ?? '',
    jsonPath: assertions.json?.path ?? '',
    jsonMode: assertions.json?.mode === 'equals' ? 'equals' : 'exists',
    jsonValue:
      assertions.json?.mode === 'equals' && assertions.json.value !== undefined
        ? JSON.stringify(assertions.json.value)
        : '',
  };
}

/** 清空正文断言（GET→HEAD 或类型切换）。 */
export function withoutBodyAssertions(values: AssertionFormValues): AssertionFormValues {
  return {
    ...values,
    bodyContains: '',
    bodyNotContains: '',
    jsonPath: '',
    jsonMode: 'exists',
    jsonValue: '',
  };
}

/** 存量配置是否含正文断言（GET→HEAD 时用于提交显式清空）。 */
export function hasStoredBodyAssertions(assertions: MonitorAssertions | null | undefined): boolean {
  if (!assertions) return false;
  return (
    typeof assertions.bodyContains === 'string' ||
    typeof assertions.bodyNotContains === 'string' ||
    Boolean(assertions.json)
  );
}

export function assertionCountOf(values: AssertionFormValues): number {
  let count = 0;
  if (values.maxResponseMs.trim()) count += 1;
  if (values.headerName.trim()) count += 1;
  if (values.bodyContains) count += 1;
  if (values.bodyNotContains) count += 1;
  if (values.jsonPath.trim()) count += 1;
  return count;
}

export function hasAssertions(values: AssertionFormValues): boolean {
  return assertionCountOf(values) > 0;
}

function countCodePoints(value: string): number {
  return [...value].length;
}

const HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);
const KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

export function isValidJsonPath(raw: string): boolean {
  const text = raw.trim();
  if (!text || text.length > 256) return false;
  const body = text.startsWith('$.') ? text.slice(2) : text;
  if (!body || body.startsWith('.') || body.endsWith('.') || body.includes('..')) return false;
  const parts = body.split('.');
  let segments = 0;
  for (const part of parts) {
    const match = /^([^[]*)((?:\[\d+\])*)$/.exec(part);
    if (!match) return false;
    const [, key, indexes] = match;
    if (key) {
      if (!KEY_PATTERN.test(key) || DANGEROUS.has(key)) return false;
      segments += 1;
    }
    if (indexes) {
      const list = indexes.match(/\[\d+\]/g) || [];
      segments += list.length;
    }
    if (!key && !indexes) return false;
  }
  return segments > 0 && segments <= 16;
}

export function validateAssertionsForm(
  values: AssertionFormValues,
  { method, timeoutSeconds }: { method: 'GET' | 'HEAD'; timeoutSeconds: number },
): AssertionFormErrors {
  const errors: AssertionFormErrors = {};
  const maxRaw = values.maxResponseMs.trim();
  if (maxRaw) {
    const value = Number(maxRaw);
    if (!/^\d+$/.test(maxRaw) || value < 100 || value > 60000) {
      errors.maxResponseMs = '需为 100–60000 的整数';
    } else if (value >= timeoutSeconds * 1000) {
      errors.maxResponseMs = `需小于超时 ${timeoutSeconds * 1000} ms`;
    }
  }
  const headerName = values.headerName.trim();
  if (headerName || values.headerValue) {
    if (!headerName) errors.headerName = '头名不能为空';
    else if (headerName.length > 64 || !HEADER_NAME_PATTERN.test(headerName)) {
      errors.headerName = '头名只能包含字母、数字和 -_';
    } else if (DANGEROUS.has(headerName.toLowerCase())) {
      errors.headerName = '头名不合法';
    }
    if (values.headerValue.length > 200) errors.headerValue = '值最多 200 个字符';
  }
  if (method === 'GET') {
    for (const key of ['bodyContains', 'bodyNotContains'] as const) {
      const value = values[key];
      if (value && countCodePoints(value) > 200) errors[key] = '最多 200 个字符';
    }
    const path = values.jsonPath.trim();
    if (path && !isValidJsonPath(path)) errors.jsonPath = '路径只能包含键名和数字下标';
    if (path && values.jsonMode === 'equals') {
      const text = values.jsonValue.trim();
      if (!text) errors.jsonValue = '期望值需为 JSON 字符串、数字、布尔或 null';
      else {
        try {
          const parsed = JSON.parse(text);
          const scalar =
            parsed === null ||
            typeof parsed === 'string' ||
            typeof parsed === 'boolean' ||
            (typeof parsed === 'number' && Number.isFinite(parsed));
          if (!scalar) errors.jsonValue = '期望值需为 JSON 字符串、数字、布尔或 null';
        } catch {
          errors.jsonValue = '期望值需为 JSON 字符串、数字、布尔或 null';
        }
      }
    }
  }
  return errors;
}

/** 提交载荷：只带非空断言；HEAD/非 HTTP 不提交正文断言。 */
export function buildAssertionsPayload(
  values: AssertionFormValues,
  method: 'GET' | 'HEAD',
): MonitorAssertions | undefined {
  if (assertionCountOf(values) === 0) return undefined;
  const payload: MonitorAssertions = {};
  const maxRaw = values.maxResponseMs.trim();
  if (maxRaw) payload.maxResponseMs = Number(maxRaw);
  const headerName = values.headerName.trim();
  if (headerName) payload.header = { name: headerName };
  if (values.headerValue) {
    payload.header = { ...(payload.header || { name: headerName }), value: values.headerValue };
  }
  if (method === 'GET') {
    if (values.bodyContains) payload.bodyContains = values.bodyContains;
    if (values.bodyNotContains) payload.bodyNotContains = values.bodyNotContains;
    const path = values.jsonPath.trim();
    if (path) {
      payload.json = { path, mode: values.jsonMode };
      if (values.jsonMode === 'equals') {
        payload.json.value = JSON.parse(values.jsonValue.trim());
      }
    }
  }
  return payload;
}

const REASON_LABELS: Record<string, string> = {
  keyword_missing: '关键字未匹配',
  keyword_present: '响应含排除关键字',
  json_invalid: '响应不是有效 JSON',
  json_path_missing: 'JSON 路径不存在',
  json_value_mismatch: 'JSON 值不匹配',
  header_missing: '响应头缺失',
  header_value_mismatch: '响应头值不匹配',
  body_too_large: '响应体超过 256 KiB',
  body_undecodable: '响应体无法解码',
};

export function failureReasonLabel(reason: string | null | undefined): string {
  if (!reason) return '';
  return REASON_LABELS[reason] || '';
}

export interface AssertionSummaryRow {
  label: string;
  value: string;
}

/** 详情只读摘要（不含正文、不进入列表/通知）。 */
export function assertionSummaryRows(
  assertions: MonitorAssertions | null | undefined,
): AssertionSummaryRow[] {
  if (!assertions) return [];
  const rows: AssertionSummaryRow[] = [];
  if (assertions.maxResponseMs !== undefined) {
    rows.push({ label: '响应时间', value: `≤ ${assertions.maxResponseMs} ms` });
  }
  if (assertions.header) {
    rows.push({
      label: '响应头',
      value: assertions.header.value
        ? `${assertions.header.name} 包含 ${assertions.header.value}`
        : `${assertions.header.name} 存在`,
    });
  }
  if (assertions.bodyContains) rows.push({ label: '响应体包含', value: assertions.bodyContains });
  if (assertions.bodyNotContains)
    rows.push({ label: '响应体不包含', value: assertions.bodyNotContains });
  if (assertions.json) {
    const { path, mode, value } = assertions.json;
    rows.push({
      label: 'JSON',
      value: mode === 'equals' ? `${path} 等于 ${JSON.stringify(value)}` : `${path} 存在`,
    });
  }
  return rows;
}

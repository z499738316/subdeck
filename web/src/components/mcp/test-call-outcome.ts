import { ApiError } from '@/lib/errors';
import type { McpTestCallResponse } from '@/lib/api-types';

/*
 * 试调用结果归一化：成功 / 空结果 / 截断 / 超时 / 错误，文案只含稳定错误码，
 * 不透传上游 URL、host、Token 或原始响应头。
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type TestCallKind = 'success' | 'empty' | 'truncated' | 'timeout' | 'error';

export interface TestCallOutcome {
  kind: TestCallKind;
  title: string;
  detail?: string;
  errorCode?: string;
  durationMs?: number;
  resultText?: string;
  resultChars?: number;
}

export const TEST_CALL_ERROR_MESSAGES: Record<string, string> = {
  tool_not_found: '工具不存在或已被移除，请刷新工具列表。',
  tool_disabled: '工具未启用，请先在工具列表中启用并保存。',
  confirmation_required: '该工具不是只读工具，需要二次确认。',
  invalid_params: '参数不符合工具 schema，请检查必填项和类型。',
  upstream_error: '上游返回错误；详情已脱敏。',
  network: '无法连接上游。',
  response_too_large: '上游响应超过限制。',
  timeout: '调用超时。',
  builtin_not_supported: '内置端点不支持试调用。',
  unsupported_endpoint: '该端点暂不支持试调用。',
  unknown: '未知错误。',
};

const SAFE_MESSAGES = new Set([
  'invalid_params',
  'confirmation_required',
  'tool_not_found',
  'tool_disabled',
]);

export function errorOutcome(
  code: string | undefined,
  options: { durationMs?: number; timeoutSeconds?: number; message?: string } = {},
): TestCallOutcome {
  const key = code && TEST_CALL_ERROR_MESSAGES[code] ? code : 'unknown';
  const safeMessage = key === 'unknown' || !SAFE_MESSAGES.has(key) ? '' : options.message || '';
  if (key === 'timeout') {
    return {
      kind: 'timeout',
      title: '调用超时',
      detail: `上游在 ${options.timeoutSeconds ?? 60} 秒内未返回；可调大超时后重试。`,
      errorCode: key,
      durationMs: options.durationMs,
    };
  }
  return {
    kind: 'error',
    title: '调用失败',
    detail: safeMessage || TEST_CALL_ERROR_MESSAGES[key],
    errorCode: key,
    durationMs: options.durationMs,
  };
}

export function outcomeFromResponse(data: McpTestCallResponse): TestCallOutcome {
  if (!data.ok) {
    return errorOutcome(data.errorCode, { durationMs: data.durationMs });
  }
  const resultText = formatResult(data.result);
  if (data.truncated) {
    return {
      kind: 'truncated',
      title: '调用成功（结果已截断）',
      detail: `仅显示前 ${data.resultChars} 字符；完整结果不会保存。`,
      durationMs: data.durationMs,
      resultText,
      resultChars: data.resultChars,
    };
  }
  if (data.result === null || data.result === undefined || resultText === '') {
    return {
      kind: 'empty',
      title: '工具返回空结果',
      detail: '上游返回 null/空字符串；这不是错误。',
      durationMs: data.durationMs,
    };
  }
  return {
    kind: 'success',
    title: '调用成功',
    durationMs: data.durationMs,
    resultText,
  };
}

function apiErrorCode(error: ApiError): string {
  const data = error.data;
  if (isRecord(data) && isRecord(data.error) && typeof data.error.code === 'string') {
    return data.error.code;
  }
  return '';
}

export function outcomeFromError(error: unknown, timeoutSeconds = 60): TestCallOutcome {
  if (!(error instanceof ApiError)) return errorOutcome('unknown');
  if (error.status === 413) {
    return {
      kind: 'error',
      title: '参数过大',
      detail: '请求体超过 256 KB，请精简参数后重试。',
    };
  }
  if (error.status === 401) {
    return { kind: 'error', title: '登录已过期', detail: '请重新登录后再试。' };
  }
  const code = apiErrorCode(error);
  if (code) return errorOutcome(code, { timeoutSeconds, message: error.message });
  if (error.status === 0) return errorOutcome('network', { timeoutSeconds });
  return errorOutcome('unknown');
}

export function formatResult(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

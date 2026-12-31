/*
 * 虚拟客户端模拟报告通用构造与分类（Phase 4 批 2，01 §4.9-c/d/e/f/g/h）：
 * - 步骤名、错误类别码、固定文案与提示全部来自封闭常量；
 * - ok ⇔ errors 为空；提示只进 notes，不影响 ok；
 * - 状态码归类：429 → rate_limited；携带有效凭据仍 401/403/404 → auth_failed；
 *   其余非 2xx 或 409/502/503/5xx → http_error。
 */
import { messageFor, normalSummary, errorSummary } from './client-copy.js';
import { headerOf, type SimRequestOutcome } from './client-simulation-http.js';
import type { ClientToolName } from './client-tool-names.js';

export interface SimErrorEntry {
  step: string;
  errorCode: string;
  httpStatus: number;
  message: string;
}

export interface SimTarget {
  kind: string;
  id: number;
  name: string;
}

export interface SimReportBase {
  ok: boolean;
  summary: string;
  target: SimTarget;
  checkedAt: string;
  latencyMs: number;
  errors: SimErrorEntry[];
  notes: string[];
  [key: string]: unknown;
}

export function buildBaseReport(
  targetType: string,
  targetId: number,
  targetName: string,
  now: number,
): SimReportBase {
  return {
    ok: true,
    summary: '',
    target: { kind: targetType, id: targetId, name: targetName },
    checkedAt: new Date(now).toISOString(),
    latencyMs: 0,
    errors: [],
    notes: [],
  };
}

export function pushError(
  report: SimReportBase,
  step: string,
  code: string,
  httpStatus: number,
  message?: string,
): void {
  report.errors.push({
    step,
    errorCode: code,
    httpStatus: Number.isFinite(httpStatus) ? httpStatus : 0,
    message: message ?? messageFor(code),
  });
}

export function pushNote(report: SimReportBase, note: string): void {
  if (note && !report.notes.includes(note)) report.notes.push(note);
}

export function sealReport(
  toolName: ClientToolName,
  targetPrefix: string,
  report: SimReportBase,
  normalDetail: string | null,
  startedAt: number,
  now: () => number,
): void {
  report.latencyMs = Math.max(0, Number(now()) - startedAt);
  report.ok = report.errors.length === 0;
  const first = report.errors[0];
  report.summary =
    report.ok && normalDetail !== null
      ? normalSummary(
          toolName,
          targetPrefix,
          report.target.name,
          normalDetail,
          report.latencyMs,
          report.notes.length,
        )
      : errorSummary(
          toolName,
          targetPrefix,
          report.target.name,
          first?.message ?? messageFor('internal_error'),
          report.notes.length,
        );
}

export function contentTypePrefixOk(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  prefix: string,
): boolean {
  const value = headerOf(headers, 'content-type').trim().toLowerCase();
  return value.startsWith(prefix);
}

/** 有服务端有效凭据时 401/403/404 归 auth_failed；429 归 rate_limited；其余非 2xx 归 http_error。 */
export function statusFailureCode(status: number, credentialPresent: boolean): string {
  if (status === 429) return 'rate_limited';
  if (credentialPresent && (status === 401 || status === 403 || status === 404)) {
    return 'auth_failed';
  }
  if (status === 401 || status === 403) return 'auth_failed';
  return 'http_error';
}

export function outcomeFailure(outcome: Extract<SimRequestOutcome, { ok: false }>): {
  code: string;
  httpStatus: number;
} {
  return { code: outcome.code, httpStatus: outcome.httpStatus };
}

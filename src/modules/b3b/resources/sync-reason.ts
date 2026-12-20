/*
 * 来源同步失败的固定原因分类（4.26.0 可观测性补齐）。
 *
 * 日志（b6a/tasks）、`source_error`（import-preview 的 markSyncFailed）与通知
 * （b6a/monitor-notify）三处共用同一分类，避免三套文案漂移。
 * 红线约束（安全终审 R25–R27）：分类只取错误的固定枚举/状态码/extra.reason，
 * 不携带 URL、上游正文、解析器错误原文；`source_error` 只输出固定模板文案。
 */
import { HttpError } from '../../../infra/errors.js';

export type SyncFailureReason =
  | 'content_invalid'
  | 'content_too_large'
  | 'no_rules'
  | 'unknown_content'
  | 'unsupported_kind'
  | 'http_status'
  | 'timeout'
  | 'network';

export const SYNC_FAILURE_REASON_LABELS: Readonly<Record<SyncFailureReason, string>> =
  Object.freeze({
    content_invalid: '来源内容格式不合法',
    content_too_large: '来源内容超过大小限制',
    no_rules: '来源内容没有可用的规则行',
    unknown_content: '来源内容全部是未知格式的行',
    unsupported_kind: '该资源类型不支持来源同步',
    http_status: '源请求失败：网络或上游异常',
    timeout: '源请求失败：超时',
    network: '源请求失败：网络或上游异常',
  });

export interface SyncFailureInfo {
  /** HttpError 的 code（validation_failed/timeout 等）；非 HttpError 为空串。 */
  code: string;
  /** 固定原因枚举。 */
  reason: SyncFailureReason;
  /** HTTP 状态码；非 HttpError 为 null。 */
  httpStatus: number | null;
}

/** HttpError extra 上由 syncContentInvalid/contentTooLarge 写入的细分原因。 */
interface SyncFailureExtraView {
  code?: unknown;
  reason?: unknown;
}

const REASONS: ReadonlySet<string> = new Set(Object.keys(SYNC_FAILURE_REASON_LABELS));

/** 把同步链路错误归一为 { code, reason, httpStatus }；任何输入都产出固定枚举。 */
export function classifySyncFailure(err: unknown): SyncFailureInfo {
  if (err instanceof HttpError) {
    const view = (err.extra ?? {}) as SyncFailureExtraView;
    const code = typeof view.code === 'string' ? view.code : '';
    if (err.status === 504) return { code: code || 'timeout', reason: 'timeout', httpStatus: 504 };
    if (err.status === 422) {
      const reason =
        typeof view.reason === 'string' && REASONS.has(view.reason)
          ? (view.reason as SyncFailureReason)
          : 'content_invalid';
      return { code: code || 'validation_failed', reason, httpStatus: 422 };
    }
    if (Number.isFinite(err.status) && err.status >= 400) {
      return { code, reason: 'http_status', httpStatus: err.status };
    }
    return { code, reason: 'network', httpStatus: null };
  }
  return { code: '', reason: 'network', httpStatus: null };
}

/** `source_error` 固定模板文案：既有三类兜底文案逐字节保持，422 细分为固定枚举文案。 */
export function syncFailureReasonText(err: unknown): string {
  if (err instanceof HttpError) {
    if (err.status === 504) return '源请求失败：超时';
    if (err.status === 422) {
      const info = classifySyncFailure(err);
      if (info.reason === 'content_invalid') return '来源内容格式不合法或超过限制';
      return SYNC_FAILURE_REASON_LABELS[info.reason];
    }
    return '源请求失败：网络或上游异常';
  }
  return '源请求失败';
}

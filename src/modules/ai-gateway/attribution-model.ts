/*
 * AI 失败链路归因纯规则：错误类别映射、最终错误类别推导、响应类型与详情预算嵌入。
 * 只处理固定枚举/状态码/计数与已清洗文本，不保留原始错误报文、URL、请求头或正文。
 */
import { HttpError } from '../../infra/errors.js';
import { redactPatTokens } from '../../shared/pat-redact.js';
import {
  ATTRIBUTION_DETAIL_LIMIT,
  ATTRIBUTION_ERROR_CATEGORIES,
} from '../../shared/ai/attribution.js';
import type { AttributionTrace } from '../../shared/ai/attribution.js';
import { fitAttributionToBudget } from '../../shared/ai/attribution-codec.js';
import { AiUpstreamError } from './errors.js';

const CATEGORY_SET: ReadonlySet<string> = new Set(
  ATTRIBUTION_ERROR_CATEGORIES as readonly string[],
);
const QUOTA_CODES: ReadonlySet<string> = new Set([
  'ai_rpm_exceeded',
  'ai_tpm_exceeded',
  'ai_concurrency_exceeded',
]);
const BUDGET_CODES: ReadonlySet<string> = new Set(['ai_budget_exceeded']);
const INVALID_STATUSES: ReadonlySet<number> = new Set([400, 404, 405, 413, 415, 422]);
const UNAVAILABLE_PATTERN =
  /端点|模型池|无可用上游|没有可用上游|均不可用|没有可用的上游密钥|未配置.*模型/;
const BINARY_PREFIX = /^(?:audio|video|image|font)\//i;
const BINARY_TYPES: ReadonlySet<string> = new Set([
  'application/octet-stream',
  'application/pdf',
  'application/zip',
  'application/gzip',
]);

/** 详情读取视图：只读取归因需要的既有键。 */
export interface AttributionDetailView {
  error?: unknown;
  stream_error?: unknown;
  abort_stage?: unknown;
  attribution?: unknown;
  [key: string]: unknown;
}

interface ErrorView {
  name?: unknown;
  code?: unknown;
  message?: unknown;
  status?: unknown;
  upstreamStatus?: unknown;
  extra?: unknown;
}

interface ResponseView {
  headersSent?: unknown;
  getHeader?: unknown;
}

interface DetailErrorView {
  type?: unknown;
  code?: unknown;
  status_code?: unknown;
}

function intOf(value: unknown) {
  const number = Math.round(Number(value) || 0);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function errorViewOf(err: unknown): ErrorView {
  return err && typeof err === 'object' ? (err as ErrorView) : {};
}

function errorCodeOf(err: unknown) {
  const view = errorViewOf(err);
  const extra = objectRecord(view.extra);
  const extraError = objectRecord(extra.error);
  for (const candidate of [extra.code, extraError.code, view.code]) {
    if (typeof candidate === 'string' && candidate) return candidate;
  }
  return '';
}

/** 上游/尝试状态 → 固定尝试错误类别；不依赖任何原始报文。 */
export function attemptCategoryForStatus(upstreamStatus: unknown, gatewayStatus: unknown = 0) {
  const upstream = intOf(upstreamStatus);
  const gateway = intOf(gatewayStatus);
  if (gateway === 504 || upstream === 408 || upstream === 504) return 'upstream_timeout';
  if (upstream === 429) return 'upstream_rate_limited';
  if (upstream === 401 || upstream === 403) return 'upstream_auth';
  if (upstream >= 500) return 'upstream_unavailable';
  if (upstream >= 400) return 'upstream_rejected';
  if (upstream === 0) return 'upstream_network';
  return 'upstream_rejected';
}

export function classifyAttemptError(
  err: unknown,
  { aborted = false }: { aborted?: boolean } = {},
) {
  if (aborted) return 'client_abort';
  if (err instanceof HttpError) {
    return Number(err.status) === 499 ? 'client_abort' : 'upstream_blocked';
  }
  if (err instanceof AiUpstreamError) {
    return attemptCategoryForStatus(err.upstreamStatus, err.status);
  }
  if (errorViewOf(err).name === 'AbortError') return 'client_abort';
  return 'upstream_network';
}

function httpErrorCategory(err: HttpError) {
  const status = intOf(err.status);
  const message = String(err.message || '');
  if (status === 499) return null;
  if (status === 503) return 'gateway_unavailable';
  if ((status === 400 || status === 404) && UNAVAILABLE_PATTERN.test(message)) {
    return 'gateway_unavailable';
  }
  if (INVALID_STATUSES.has(status)) return 'gateway_invalid';
  if (status >= 500) return 'gateway_internal';
  return null;
}

function upstreamErrorCategory(err: AiUpstreamError) {
  const upstream = intOf(err.upstreamStatus);
  const status = intOf(err.status);
  if (upstream === 0 && status === 503 && UNAVAILABLE_PATTERN.test(String(err.message || ''))) {
    return 'gateway_unavailable';
  }
  return attemptCategoryForStatus(upstream, status);
}

/** recordGatewayError 路径的显式类别（预算/配额/网关错误）；无法判定返回 null。 */
export function explicitErrorCategory(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const code = errorCodeOf(err);
  if (BUDGET_CODES.has(code)) return 'gateway_budget';
  if (QUOTA_CODES.has(code)) return 'gateway_quota';
  if (err instanceof HttpError) return httpErrorCategory(err);
  if (err instanceof AiUpstreamError) return upstreamErrorCategory(err);
  return null;
}

function statusCategory(status: number): string | null {
  if (status === 499) return 'client_abort';
  if (status === 429) return 'gateway_quota';
  if (status === 503) return 'gateway_unavailable';
  if (INVALID_STATUSES.has(status)) return 'gateway_invalid';
  if (status >= 500) return 'gateway_internal';
  return null;
}

function detailErrorCategory(value: unknown): string | null {
  const view = objectRecord(value) as DetailErrorView;
  if (!view.type) return null;
  const type = String(view.type);
  const code = intOf(view.code);
  const status = intOf(view.status_code);
  if (type === 'upstream_error') {
    if (code === 0 && status === 503) return 'gateway_unavailable';
    return attemptCategoryForStatus(code, status);
  }
  if (type === 'http_error' || type === 'internal_error') return statusCategory(status);
  return null;
}

export function detailRecordOf(detail: unknown): AttributionDetailView {
  return objectRecord(detail) as AttributionDetailView;
}

export function detailFlag(detail: unknown, key: string) {
  return detailRecordOf(detail)[key] === true;
}

export function detailAbortStage(detail: unknown) {
  const value = detailRecordOf(detail).abort_stage;
  return typeof value === 'string' ? value : '';
}

export interface FinalCategoryInput {
  status: number;
  detail: unknown;
  explicitError?: string | null;
  streamError?: boolean;
}

/** 固定 15 枚举内的最终错误类别推导：显式标记 > 499/流式错误 > detail.error > 状态码。 */
export function finalErrorCategory({
  status,
  detail,
  explicitError = null,
  streamError = false,
}: FinalCategoryInput) {
  if (typeof explicitError === 'string' && CATEGORY_SET.has(explicitError)) return explicitError;
  const code = intOf(status);
  if (code === 499) return 'client_abort';
  const detailView = detailRecordOf(detail);
  if (streamError || detailView.stream_error === true) return 'stream_mid_error';
  const mapped = detailErrorCategory(detailView.error);
  if (mapped) return mapped;
  if (code === 429) return 'gateway_quota';
  if (INVALID_STATUSES.has(code)) return 'gateway_invalid';
  if (code >= 500) return 'gateway_internal';
  return 'none';
}

function readContentType(res: unknown) {
  const view = res && typeof res === 'object' ? (res as ResponseView) : {};
  if (typeof view.getHeader !== 'function') return '';
  try {
    const getHeader = view.getHeader as (this: unknown, name: string) => unknown;
    return String(getHeader.call(view, 'content-type') ?? '');
  } catch {
    return '';
  }
}

function classifyContentType(value: string) {
  const type = String(value).split(';')[0].trim().toLowerCase();
  if (type === 'text/event-stream') return 'sse';
  if (BINARY_PREFIX.test(type) || BINARY_TYPES.has(type)) return 'binary';
  return 'json';
}

/** 响应类型：优先 headersSent + content-type；无信息时回退 stream/status。 */
export function responseTypeFor(
  res: unknown,
  { status = 0, isStream = false }: { status?: number; isStream?: boolean } = {},
) {
  const view = res && typeof res === 'object' ? (res as ResponseView) : {};
  if (view.headersSent === false) return '';
  const contentType = readContentType(res);
  if (contentType) return classifyContentType(contentType);
  if (isStream) return 'sse';
  return status ? 'json' : '';
}

function safeJsonLength(value: unknown): number | null {
  try {
    return redactPatTokens(JSON.stringify(value)).length;
  } catch {
    return null;
  }
}

function baseDetailOf(detail: unknown): Record<string, unknown> {
  const source = objectRecord(detail);
  const base: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key !== 'attribution') base[key] = value;
  }
  return base;
}

function embedWithinBudget(base: Record<string, unknown>, trace: AttributionTrace) {
  const baseLength = safeJsonLength(base);
  if (baseLength === null) return null;
  const hasKeys = Object.keys(base).length > 0;
  let maxChars = ATTRIBUTION_DETAIL_LIMIT - baseLength - 14 - (hasKeys ? 1 : 0);
  for (let round = 0; round < 3; round += 1) {
    if (maxChars < 120) return null;
    const fitted = fitAttributionToBudget(trace, maxChars);
    if (!fitted) return null;
    const candidate = { ...base, attribution: fitted.stored };
    const length = safeJsonLength(candidate);
    if (length === null) return null;
    if (length <= ATTRIBUTION_DETAIL_LIMIT) return candidate;
    maxChars -= length - ATTRIBUTION_DETAIL_LIMIT;
  }
  return null;
}

/**
 * 归因详情附件：finalize → 预裁剪到 detail 上限内再附加；
 * 任何异常/无法纳入预算时保持原 detail（或去掉 attribution）不抛错。
 */
export interface AttributionSource {
  finalize?: (info: Record<string, unknown>) => AttributionTrace | null;
}

export function applyAttributionDetail(
  detail: unknown,
  source: unknown,
  info: Record<string, unknown>,
) {
  try {
    const attribution = source as AttributionSource | null | undefined;
    if (!attribution || typeof attribution.finalize !== 'function') return detail;
    const trace = attribution.finalize(info);
    if (!trace) return detail;
    const base = baseDetailOf(detail);
    const embedded = embedWithinBudget(base, trace);
    if (embedded) return embedded;
    return Object.keys(base).length ? base : detail;
  } catch {
    return detail;
  }
}

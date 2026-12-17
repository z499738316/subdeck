/*
 * 访问日志失败链路归因查询（AC-14）：只读 access_logs 单行并按白名单构造响应。
 *
 * 不返回原始 detail、请求/响应正文、头、URL 或密钥明文；历史行（无 attribution）
 * 返回 available:false + reason:'legacy'，不回填、不重建；归因随日志保留期清理。
 */
import { HttpError } from '../../infra/errors.js';
import { parseDetail } from '../../infra/access-log-detail.js';
import { ATTRIBUTION_ERROR_CATEGORIES, cleanAttributionText } from '../../shared/ai/attribution.js';
import { decodeAttribution } from '../../shared/ai/attribution-codec.js';
import type {
  AttributionAttempt,
  AttributionCandidate,
  AttributionFinal,
  AttributionTrace,
} from '../../shared/ai/attribution.js';
import type { PlatformDatabase } from '../../types/db.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 90;
const ERROR_CATEGORIES: ReadonlySet<string> = new Set(
  ATTRIBUTION_ERROR_CATEGORIES as readonly string[],
);
const ENDPOINT_NAMES: ReadonlySet<string> = new Set([
  'messages',
  'chat',
  'responses',
  'embeddings',
  'rerank',
  'moderation',
  'tts',
  'asr',
  'image',
  'video',
  'count_tokens',
]);
const ATTRIBUTION_COLUMNS = `id, created_at, kind, target_id, target_name, slug, variant,
  method, path, status, duration_ms, model, input_tokens, output_tokens, is_stream,
  detail, request_id`;

interface AccessLogRow {
  id?: unknown;
  created_at?: unknown;
  kind?: unknown;
  target_id?: unknown;
  target_name?: unknown;
  slug?: unknown;
  variant?: unknown;
  method?: unknown;
  path?: unknown;
  status?: unknown;
  duration_ms?: unknown;
  model?: unknown;
  input_tokens?: unknown;
  output_tokens?: unknown;
  is_stream?: unknown;
  detail?: unknown;
  request_id?: unknown;
}

export interface AttributionRequestSummary {
  requestId: string;
  at: string;
  aggregateId: number | null;
  aggregateName: string;
  aggregateSlug: string;
  clientModel: string;
  protocol: string;
  endpointType: string;
  isStream: boolean;
  accessKeyId: number | null;
  accessKeyName: string;
  accessKeyMask: string;
  status: number;
  errorCategory: string;
  durationMs: number;
  responseType: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cost: number | null;
  costUnknown: number;
}

export interface AccessLogAttribution {
  available: boolean;
  reason: string;
  request: AttributionRequestSummary;
  candidates: AttributionCandidate[];
  attempts: AttributionAttempt[];
  final: AttributionFinal | null;
  truncated: boolean;
  candidatesTotal: number;
  attemptsTotal: number;
}

interface AttributionInput {
  db: PlatformDatabase;
  id: unknown;
  readRetentionDays?: () => number;
  now?: number;
}

function invalidId(): HttpError {
  return new HttpError(422, '请求参数校验未通过', {
    code: 'validation_failed',
    fieldErrors: [{ path: 'params.id', message: '必须是正整数' }],
  });
}

function parseLogId(id: unknown): number {
  const text = typeof id === 'number' ? String(id) : String(id ?? '');
  if (!/^[1-9][0-9]{0,11}$/.test(text)) throw invalidId();
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 1) throw invalidId();
  return value;
}

function notFound(): HttpError {
  return new HttpError(404, '日志不存在或超过保留期', { code: 'not_found' });
}

function retentionDaysOf(readRetentionDays?: () => number): number {
  if (typeof readRetentionDays !== 'function') return DEFAULT_RETENTION_DAYS;
  const days = Number(readRetentionDays());
  return Number.isSafeInteger(days) && days >= 1 && days <= 365 ? days : DEFAULT_RETENTION_DAYS;
}

function loadRow(db: PlatformDatabase, id: number): AccessLogRow | undefined {
  return db
    .prepare(`SELECT ${ATTRIBUTION_COLUMNS} FROM access_logs WHERE id = ?`)
    .get(id) as unknown as AccessLogRow | undefined;
}

function requireVisibleRow(
  row: AccessLogRow | undefined,
  readRetentionDays: (() => number) | undefined,
  now: number,
): AccessLogRow {
  if (!row) throw notFound();
  const retention = retentionDaysOf(readRetentionDays);
  const createdMs = Date.parse(String(row.created_at ?? ''));
  if (Number.isFinite(createdMs) && createdMs < now - retention * DAY_MS) throw notFound();
  if (String(row.kind ?? '') !== 'ai') {
    throw new HttpError(422, '只有 AI 访问日志支持归因', { code: 'not_ai_log' });
  }
  return row;
}

function nonNegInt(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

function positiveIdOf(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^[1-9]\d*$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? cleanAttributionText(value, max) : '';
}

function endpointFromText(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  const text = value.split('?')[0].toLowerCase();
  if (text.includes('/count_tokens')) return 'count_tokens';
  if (text.includes('/v1/messages')) return 'messages';
  if (text.includes('/v1/chat/completions')) return 'chat';
  if (text.includes('/v1/responses')) return 'responses';
  if (text.includes('/v1/embeddings')) return 'embeddings';
  if (text.includes('/v1/rerank')) return 'rerank';
  if (text.includes('/v1/moderations')) return 'moderation';
  if (text.includes('/v1/audio/speech')) return 'tts';
  if (text.includes('/v1/audio/transcriptions')) return 'asr';
  if (text.includes('/v1/images/generations')) return 'image';
  if (text.includes('/v1/videos')) return 'video';
  return '';
}

function endpointTypeOf(detail: Record<string, unknown>, row: AccessLogRow): string {
  const stored = cleanText(detail.endpoint_type, 32);
  if (stored) return stored;
  const fromPath = endpointFromText(row.path);
  if (fromPath) return fromPath;
  const fromVariant = endpointFromText(row.variant);
  if (fromVariant) return fromVariant;
  const variant = typeof row.variant === 'string' ? row.variant.trim().toLowerCase() : '';
  return ENDPOINT_NAMES.has(variant) ? variant : '';
}

function upstreamFailureCategory(upstream: number, gateway: number): string {
  if (gateway === 504 || upstream === 408 || upstream === 504) return 'upstream_timeout';
  if (upstream === 429) return 'upstream_rate_limited';
  if (upstream === 401 || upstream === 403) return 'upstream_auth';
  if (upstream >= 500) return 'upstream_unavailable';
  if (upstream >= 400) return 'upstream_rejected';
  if (upstream === 0) return 'upstream_network';
  return 'upstream_rejected';
}

function gatewayStatusCategory(status: number): string | null {
  if (status === 499) return 'client_abort';
  if (status === 429) return 'gateway_quota';
  if (status === 503) return 'gateway_unavailable';
  if ([400, 404, 405, 413, 415, 422].includes(status)) return 'gateway_invalid';
  if (status >= 500) return 'gateway_internal';
  return null;
}

function detailErrorCategory(value: unknown): string | null {
  if (typeof value === 'string') return ERROR_CATEGORIES.has(value) ? value : null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const error = value as { type?: unknown; code?: unknown; status_code?: unknown };
  if (!error.type) return null;
  const type = String(error.type);
  const code = nonNegInt(error.code);
  const statusCode = nonNegInt(error.status_code);
  if (type === 'upstream_error') {
    if (code === 0 && statusCode === 503) return 'gateway_unavailable';
    return upstreamFailureCategory(code, statusCode);
  }
  if (type === 'http_error' || type === 'internal_error') return gatewayStatusCategory(statusCode);
  return null;
}

function legacyErrorCategory(status: number, detail: Record<string, unknown>): string {
  if (status === 499) return 'client_abort';
  if (detail.stream_error === true || detail.stream_error === 1) return 'stream_mid_error';
  const mapped = detailErrorCategory(detail.error);
  if (mapped) return mapped;
  if (status === 429) return 'gateway_quota';
  if (status >= 400 && status < 500) return 'gateway_invalid';
  if (status >= 500) return 'gateway_internal';
  return 'none';
}

function cacheTokens(detail: Record<string, unknown>): { read: number; write: number } {
  const raw = detail.cache;
  const cache =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    read: nonNegInt(cache.read_tokens),
    write: nonNegInt(cache.creation_tokens),
  };
}

function legalCost(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function aggregateIdOf(row: AccessLogRow): number | null {
  if (row.target_id === null || row.target_id === undefined) return null;
  const value = Number(row.target_id);
  return Number.isSafeInteger(value) ? value : null;
}

function buildRequestSummary(
  row: AccessLogRow,
  detail: Record<string, unknown>,
  trace: AttributionTrace | null,
): AttributionRequestSummary {
  const status = nonNegInt(row.status);
  const cache = cacheTokens(detail);
  const clientModel = cleanAttributionText(detail.client_model || row.model || '', 120);
  return {
    requestId: String(row.request_id || detail.request_id || ''),
    at: String(row.created_at ?? ''),
    aggregateId: aggregateIdOf(row),
    aggregateName: String(row.target_name ?? ''),
    aggregateSlug: String(row.slug ?? ''),
    clientModel,
    protocol: cleanText(detail.protocol, 24),
    endpointType: endpointTypeOf(detail, row),
    isStream: Boolean(Number(row.is_stream)),
    accessKeyId: positiveIdOf(detail.access_key_id),
    accessKeyName: String(detail.access_key_name ?? ''),
    accessKeyMask: String(detail.access_key_mask ?? ''),
    status,
    errorCategory: trace ? trace.errorCategory : legacyErrorCategory(status, detail),
    durationMs: nonNegInt(row.duration_ms),
    responseType: trace?.final.responseType || '',
    inputTokens: nonNegInt(row.input_tokens),
    outputTokens: nonNegInt(row.output_tokens),
    cacheReadTokens: cache.read,
    cacheWriteTokens: cache.write,
    cost: legalCost(detail.cost),
    costUnknown: detail.cost_unknown === true || detail.cost_unknown === 1 ? 1 : 0,
  };
}

function traceResult(
  trace: AttributionTrace,
  request: AttributionRequestSummary,
): AccessLogAttribution {
  return {
    available: true,
    reason: '',
    request,
    candidates: trace.candidates,
    attempts: trace.attempts,
    final: trace.final,
    truncated: trace.truncated,
    candidatesTotal: trace.candidatesTotal,
    attemptsTotal: trace.attemptsTotal,
  };
}

function legacyResult(request: AttributionRequestSummary): AccessLogAttribution {
  return {
    available: false,
    reason: 'legacy',
    request,
    candidates: [],
    attempts: [],
    final: null,
    truncated: false,
    candidatesTotal: 0,
    attemptsTotal: 0,
  };
}

/** 读取单条访问日志归因；不存在/超保留期 404、非 AI 422、历史 200 legacy。 */
export function getAccessLogAttribution({
  db,
  id,
  readRetentionDays,
  now = Date.now(),
}: AttributionInput): AccessLogAttribution {
  const logId = parseLogId(id);
  const row = requireVisibleRow(loadRow(db, logId), readRetentionDays, now);
  const detail = parseDetail(row.detail) as Record<string, unknown>;
  const trace = decodeAttribution(detail.attribution);
  const request = buildRequestSummary(row, detail, trace);
  return trace ? traceResult(trace, request) : legacyResult(request);
}

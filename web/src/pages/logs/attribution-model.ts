/*
 * AI 失败链路归因（只读、白名单）：响应安全解析与展示纯函数。
 * 只解析契约显式字段，未知名/原始报文/请求头不进入 UI 模型。
 */
import { record, records, text } from './logs-util';

export interface AttributionRequest {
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

export interface AttributionCandidate {
  index: number;
  resourceId: number | null;
  resourceName: string;
  resourceSlug: string;
  model: string;
  upstreamModel: string;
  modelType: string;
  targetType: string;
  mode: string;
  priority: number | null;
  weight: number | null;
  attempted: boolean;
  skipReason: string;
  attemptIndexes: number[];
}

export interface AttributionAttempt {
  index: number;
  candidateIndex: number;
  resourceId: number | null;
  resourceName: string;
  resourceSlug: string;
  model: string;
  upstreamModel: string;
  endpointType: string;
  protocol: string;
  upstreamKeyOrdinal: number | null;
  upstreamKeyId: number | null;
  upstreamKeyName: string;
  upstreamKeyPrefix: string;
  upstreamStatus: number;
  errorCategory: string;
  durationMs: number;
  retry: boolean;
  failover: boolean;
  result: string;
  streamError: boolean;
}

export interface AttributionFinal {
  clientStatus: number;
  errorCategory: string;
  finalCandidateIndex: number | null;
  finalAttemptIndex: number | null;
  finalResourceId: number | null;
  finalResourceName: string;
  finalResourceSlug: string;
  finalModel: string;
  finalUpstreamModel: string;
  finalEndpointType: string;
  finalUpstreamKeyOrdinal: number | null;
  finalUpstreamKeyId: number | null;
  finalUpstreamKeyName: string;
  finalUpstreamKeyPrefix: string;
  candidatesTotal: number;
  attemptsTotal: number;
  retryCount: number;
  failoverCount: number;
  truncated: boolean;
  streamError: boolean;
  abortStage: string;
  responseType: string;
}

export interface AttributionData {
  available: boolean;
  reason: string;
  request: AttributionRequest;
  candidates: AttributionCandidate[];
  attempts: AttributionAttempt[];
  final: AttributionFinal;
  truncated: boolean;
  candidatesTotal: number;
  attemptsTotal: number;
}

function flag(value: unknown): boolean {
  return value === true || value === 1;
}

function nullableNonNegInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function nullablePositiveInt(value: unknown): number | null {
  const parsed = nullableNonNegInt(value);
  return parsed !== null && parsed >= 1 ? parsed : null;
}

function nonNegInt(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  if (value === null || value === undefined || value === '' || !Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(0, Math.round(parsed));
}

function positiveIndex(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : fallback;
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function attemptIndexList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => Number(item))
    .filter((item) => Number.isSafeInteger(item) && item >= 1);
}

function parseRequest(value: unknown): AttributionRequest {
  const raw = record(value);
  return {
    requestId: text(raw.requestId),
    at: text(raw.at),
    aggregateId: nullablePositiveInt(raw.aggregateId),
    aggregateName: text(raw.aggregateName),
    aggregateSlug: text(raw.aggregateSlug),
    clientModel: text(raw.clientModel),
    protocol: text(raw.protocol),
    endpointType: text(raw.endpointType),
    isStream: flag(raw.isStream),
    accessKeyId: nullablePositiveInt(raw.accessKeyId),
    accessKeyName: text(raw.accessKeyName),
    accessKeyMask: text(raw.accessKeyMask),
    status: nonNegInt(raw.status),
    errorCategory: text(raw.errorCategory),
    durationMs: nonNegInt(raw.durationMs),
    responseType: text(raw.responseType),
    inputTokens: nonNegInt(raw.inputTokens),
    outputTokens: nonNegInt(raw.outputTokens),
    cacheReadTokens: nonNegInt(raw.cacheReadTokens),
    cacheWriteTokens: nonNegInt(raw.cacheWriteTokens),
    cost: nullableNumber(raw.cost),
    costUnknown: nonNegInt(raw.costUnknown),
  };
}

function parseCandidate(value: unknown, position: number): AttributionCandidate {
  const raw = record(value);
  return {
    index: positiveIndex(raw.index, position + 1),
    resourceId: nullablePositiveInt(raw.resourceId),
    resourceName: text(raw.resourceName),
    resourceSlug: text(raw.resourceSlug),
    model: text(raw.model),
    upstreamModel: text(raw.upstreamModel),
    modelType: text(raw.modelType),
    targetType: text(raw.targetType),
    mode: text(raw.mode),
    priority: nullableNumber(raw.priority),
    weight: nullableNumber(raw.weight),
    attempted: flag(raw.attempted),
    skipReason: text(raw.skipReason),
    attemptIndexes: attemptIndexList(raw.attemptIndexes),
  };
}

function parseAttempt(value: unknown, position: number): AttributionAttempt {
  const raw = record(value);
  return {
    index: positiveIndex(raw.index, position + 1),
    candidateIndex: positiveIndex(raw.candidateIndex, 0),
    resourceId: nullablePositiveInt(raw.resourceId),
    resourceName: text(raw.resourceName),
    resourceSlug: text(raw.resourceSlug),
    model: text(raw.model),
    upstreamModel: text(raw.upstreamModel),
    endpointType: text(raw.endpointType),
    protocol: text(raw.protocol),
    upstreamKeyOrdinal: nullableNonNegInt(raw.upstreamKeyOrdinal),
    upstreamKeyId: nullablePositiveInt(raw.upstreamKeyId),
    upstreamKeyName: text(raw.upstreamKeyName),
    upstreamKeyPrefix: text(raw.upstreamKeyPrefix),
    upstreamStatus: nonNegInt(raw.upstreamStatus),
    errorCategory: text(raw.errorCategory),
    durationMs: nonNegInt(raw.durationMs),
    retry: flag(raw.retry),
    failover: flag(raw.failover),
    result: text(raw.result),
    streamError: flag(raw.streamError),
  };
}

interface FinalFallback {
  candidatesTotal: number;
  attemptsTotal: number;
  truncated: boolean;
}

function finalTotal(raw: Record<string, unknown>, key: string, fallback: number): number {
  if (raw[key] === null || raw[key] === undefined || raw[key] === '') return fallback;
  return nonNegInt(raw[key], fallback);
}

function parseFinal(value: unknown, fallback: FinalFallback): AttributionFinal {
  const raw = record(value);
  return {
    clientStatus: nonNegInt(raw.clientStatus),
    errorCategory: text(raw.errorCategory),
    finalCandidateIndex: nullablePositiveInt(raw.finalCandidateIndex),
    finalAttemptIndex: nullablePositiveInt(raw.finalAttemptIndex),
    finalResourceId: nullablePositiveInt(raw.finalResourceId),
    finalResourceName: text(raw.finalResourceName),
    finalResourceSlug: text(raw.finalResourceSlug),
    finalModel: text(raw.finalModel),
    finalUpstreamModel: text(raw.finalUpstreamModel),
    finalEndpointType: text(raw.finalEndpointType),
    finalUpstreamKeyOrdinal: nullableNonNegInt(raw.finalUpstreamKeyOrdinal),
    finalUpstreamKeyId: nullablePositiveInt(raw.finalUpstreamKeyId),
    finalUpstreamKeyName: text(raw.finalUpstreamKeyName),
    finalUpstreamKeyPrefix: text(raw.finalUpstreamKeyPrefix),
    candidatesTotal: finalTotal(raw, 'candidatesTotal', fallback.candidatesTotal),
    attemptsTotal: finalTotal(raw, 'attemptsTotal', fallback.attemptsTotal),
    retryCount: nonNegInt(raw.retryCount),
    failoverCount: nonNegInt(raw.failoverCount),
    truncated: flag(raw.truncated) || fallback.truncated,
    streamError: flag(raw.streamError),
    abortStage: text(raw.abortStage),
    responseType: text(raw.responseType),
  };
}

/** 归因响应解析：缺失/坏数据回退安全默认，不抛页面错误。输入形状不强校验。 */
export function parseAccessLogAttribution(raw: unknown): AttributionData {
  const source = record(raw);
  const data = record(source.data);
  const candidates = records(data.candidates).map(parseCandidate);
  const attempts = records(data.attempts).map(parseAttempt);
  const candidatesTotal =
    data.candidatesTotal === null ||
    data.candidatesTotal === undefined ||
    data.candidatesTotal === ''
      ? candidates.length
      : nonNegInt(data.candidatesTotal, candidates.length);
  const attemptsTotal =
    data.attemptsTotal === null || data.attemptsTotal === undefined || data.attemptsTotal === ''
      ? attempts.length
      : nonNegInt(data.attemptsTotal, attempts.length);
  const truncated = flag(data.truncated);
  const final = parseFinal(data.final, { candidatesTotal, attemptsTotal, truncated });
  return {
    available: flag(data.available),
    reason: text(data.reason),
    request: parseRequest(data.request),
    candidates,
    attempts,
    final,
    truncated: truncated || final.truncated,
    candidatesTotal,
    attemptsTotal,
  };
}

export const parseAttribution = parseAccessLogAttribution;

export function isAttributionNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { status?: unknown; kind?: unknown };
  return candidate.status === 404 || candidate.kind === 'notFound';
}

export * from './attribution-display';

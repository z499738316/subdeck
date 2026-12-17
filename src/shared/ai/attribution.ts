/*
 * AI 失败链路归因：固定枚举、掩码与有界轨迹的紧凑存储编码（纯函数，无 IO）。
 *
 * 访问日志 `detail.attribution` 存紧凑数组形态（c/a/f）控制 8000 字节预算；
 * 查询 API 通过 `decodeAttribution` 还原为对外字段名。所有文本在写入前
 * 去控制/格式字符并限长；不接收正文、请求头、密钥明文或 URL。
 */

export const ATTRIBUTION_VERSION = 1;
export const ATTRIBUTION_MAX_CANDIDATES = 50;
export const ATTRIBUTION_MAX_ATTEMPTS = 20;
export const ATTRIBUTION_DETAIL_LIMIT = 8000;

export const ATTRIBUTION_ERROR_CATEGORIES = Object.freeze([
  'none',
  'client_abort',
  'stream_mid_error',
  'upstream_rate_limited',
  'upstream_auth',
  'upstream_rejected',
  'upstream_unavailable',
  'upstream_timeout',
  'upstream_network',
  'upstream_blocked',
  'gateway_quota',
  'gateway_budget',
  'gateway_invalid',
  'gateway_unavailable',
  'gateway_internal',
]);

export const ATTRIBUTION_SKIP_REASONS = Object.freeze([
  'no_endpoint',
  'no_key',
  'cooldown',
  'invalid_config',
  'client_abort',
  'budget',
  'quota',
  'other',
]);

export const ATTRIBUTION_RESULTS = Object.freeze(['success', 'failed', 'interrupted']);

const CONTROL_PATTERN = /[\p{Cc}\p{Cf}]/gu;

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
  upstreamKeyOrdinal: number;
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
  finalUpstreamKeyOrdinal: number;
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

export interface AttributionTrace {
  version: 1;
  truncated: boolean;
  retryCount: number;
  failoverCount: number;
  errorCategory: string;
  candidatesTotal: number;
  attemptsTotal: number;
  candidates: AttributionCandidate[];
  attempts: AttributionAttempt[];
  final: AttributionFinal;
}

/** 去掉 Cc/Cf 控制与格式字符并按码点限长；越界/空返回空串。 */
export function cleanAttributionText(value: unknown, max: number): string {
  const limit = Math.max(0, Math.floor(Number(max) || 0));
  if (!limit) return '';
  const text = String(value ?? '')
    .replace(CONTROL_PATTERN, '')
    .trim();
  if (!text) return '';
  let out = '';
  let count = 0;
  for (const point of text) {
    if (count >= limit) break;
    out += point;
    count += 1;
  }
  return out;
}

/** 访问密钥日志掩码：最多末 4 位（历史 key_hint 的前 4 位不进入日志/导出）。 */
export function logMaskFromHint(hint: unknown): string {
  const text = String(hint ?? '');
  const marker = text.lastIndexOf('****');
  if (marker < 0) return '****';
  const tail = text.slice(marker + 4).replace(/[^A-Za-z0-9_-]/g, '');
  if (!tail) return '****';
  return `****${tail.slice(-4)}`;
}

/**
 * 归因上游密钥前缀：只保留末 4 位掩码（或空串表示无鉴权），不暴露前 4+末 4 组合。
 * 兼容历史 maskSecret 形式（abcd…wxyz / abcd****wxyz）与裸前缀。
 */
export function maskUpstreamKeyPrefix(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const parts = text.split(/…|\*\*\*\*|••••/);
  const tailSource = parts.length > 1 ? parts[parts.length - 1] : text;
  const cleaned = tailSource.replace(/[^A-Za-z0-9_-]/g, '');
  if (!cleaned) return '****';
  return `****${cleaned.slice(-4)}`;
}

const CANDIDATE_ORDER_SYMBOL = Symbol('subdeckAttributionCandidateOrder');

/** 候选在目标池评估/路由顺序中的位置（不改 JSON 输出/枚举）。 */
export function setCandidateRouteOrder(entry: unknown, order: number): void {
  if (!entry || typeof entry !== 'object') return;
  if (!Number.isSafeInteger(order) || order < 1) return;
  try {
    Object.defineProperty(entry, CANDIDATE_ORDER_SYMBOL, {
      value: order,
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch {
    /* 不可扩展对象忽略，回退注册顺序 */
  }
}

export function candidateRouteOrder(entry: unknown): number | null {
  if (!entry || typeof entry !== 'object') return null;
  const value = (entry as Record<symbol, unknown>)[CANDIDATE_ORDER_SYMBOL];
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

export function normalizeErrorCategory(value: unknown): string {
  const text = String(value ?? '');
  return (ATTRIBUTION_ERROR_CATEGORIES as readonly string[]).includes(text) ? text : 'none';
}

export function normalizeSkipReason(value: unknown): string {
  const text = String(value ?? '');
  return (ATTRIBUTION_SKIP_REASONS as readonly string[]).includes(text) ? text : 'other';
}

export function normalizeAttemptResult(value: unknown): string {
  const text = String(value ?? '');
  return (ATTRIBUTION_RESULTS as readonly string[]).includes(text) ? text : 'failed';
}

function finiteInt(value: unknown, fallback = 0): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : fallback;
}

function nullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function sortedAttemptIndexes(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const list = value
    .map((item) => Number(item))
    .filter((item) => Number.isSafeInteger(item) && item >= 1 && item <= ATTRIBUTION_MAX_ATTEMPTS);
  return [...new Set(list)].sort((a, b) => a - b).slice(0, ATTRIBUTION_MAX_ATTEMPTS);
}

/** 规范化候选行（写入前与解码后共用）；文本字段统一清洗限长。 */
export function normalizeCandidate(raw: Partial<AttributionCandidate>): AttributionCandidate {
  const skipReason = raw.skipReason ? normalizeSkipReason(raw.skipReason) : '';
  return {
    index: Math.max(1, finiteInt(raw.index, 1)),
    resourceId: nullableInt(raw.resourceId),
    resourceName: cleanAttributionText(raw.resourceName, 80),
    resourceSlug: cleanAttributionText(raw.resourceSlug, 80),
    model: cleanAttributionText(raw.model, 120),
    upstreamModel: cleanAttributionText(raw.upstreamModel, 120),
    modelType: cleanAttributionText(raw.modelType, 24),
    targetType: cleanAttributionText(raw.targetType, 24),
    mode: cleanAttributionText(raw.mode, 24),
    priority: nullableNumber(raw.priority),
    weight: nullableNumber(raw.weight),
    attempted: Boolean(raw.attempted),
    skipReason,
    attemptIndexes: sortedAttemptIndexes(raw.attemptIndexes),
  };
}

export function normalizeAttempt(raw: Partial<AttributionAttempt>): AttributionAttempt {
  return {
    index: Math.max(1, finiteInt(raw.index, 1)),
    candidateIndex: Math.max(1, finiteInt(raw.candidateIndex, 1)),
    resourceId: nullableInt(raw.resourceId),
    resourceName: cleanAttributionText(raw.resourceName, 80),
    resourceSlug: cleanAttributionText(raw.resourceSlug, 80),
    model: cleanAttributionText(raw.model, 120),
    upstreamModel: cleanAttributionText(raw.upstreamModel, 120),
    endpointType: cleanAttributionText(raw.endpointType, 24),
    protocol: cleanAttributionText(raw.protocol, 16),
    upstreamKeyOrdinal: finiteInt(raw.upstreamKeyOrdinal),
    upstreamKeyId: nullableInt(raw.upstreamKeyId),
    upstreamKeyName: cleanAttributionText(raw.upstreamKeyName, 60),
    upstreamKeyPrefix: cleanAttributionText(maskUpstreamKeyPrefix(raw.upstreamKeyPrefix), 16),
    upstreamStatus: Math.min(999, finiteInt(raw.upstreamStatus)),
    errorCategory: normalizeErrorCategory(raw.errorCategory),
    durationMs: finiteInt(raw.durationMs),
    retry: Boolean(raw.retry),
    failover: Boolean(raw.failover),
    result: normalizeAttemptResult(raw.result),
    streamError: Boolean(raw.streamError),
  };
}

export function normalizeFinal(raw: Partial<AttributionFinal>): AttributionFinal {
  return {
    clientStatus: Math.min(999, finiteInt(raw.clientStatus)),
    errorCategory: normalizeErrorCategory(raw.errorCategory),
    finalCandidateIndex: nullableInt(raw.finalCandidateIndex),
    finalAttemptIndex: nullableInt(raw.finalAttemptIndex),
    finalResourceId: nullableInt(raw.finalResourceId),
    finalResourceName: cleanAttributionText(raw.finalResourceName, 80),
    finalResourceSlug: cleanAttributionText(raw.finalResourceSlug, 80),
    finalModel: cleanAttributionText(raw.finalModel, 120),
    finalUpstreamModel: cleanAttributionText(raw.finalUpstreamModel, 120),
    finalEndpointType: cleanAttributionText(raw.finalEndpointType, 24),
    finalUpstreamKeyOrdinal: finiteInt(raw.finalUpstreamKeyOrdinal),
    finalUpstreamKeyId: nullableInt(raw.finalUpstreamKeyId),
    finalUpstreamKeyName: cleanAttributionText(raw.finalUpstreamKeyName, 60),
    finalUpstreamKeyPrefix: cleanAttributionText(
      maskUpstreamKeyPrefix(raw.finalUpstreamKeyPrefix),
      16,
    ),
    candidatesTotal: finiteInt(raw.candidatesTotal),
    attemptsTotal: finiteInt(raw.attemptsTotal),
    retryCount: finiteInt(raw.retryCount),
    failoverCount: finiteInt(raw.failoverCount),
    truncated: Boolean(raw.truncated),
    streamError: Boolean(raw.streamError),
    abortStage: cleanAttributionText(raw.abortStage, 40),
    responseType: cleanAttributionText(raw.responseType, 12),
  };
}

export function normalizeTrace(input: Partial<AttributionTrace>): AttributionTrace {
  const candidatesTotal = finiteInt(
    input.candidatesTotal,
    Array.isArray(input.candidates) ? input.candidates.length : 0,
  );
  const attemptsTotal = finiteInt(
    input.attemptsTotal,
    Array.isArray(input.attempts) ? input.attempts.length : 0,
  );
  const candidates = (Array.isArray(input.candidates) ? input.candidates : [])
    .map((item) => normalizeCandidate(item))
    .slice(0, ATTRIBUTION_MAX_CANDIDATES);
  const attempts = (Array.isArray(input.attempts) ? input.attempts : [])
    .map((item) => normalizeAttempt(item))
    .slice(0, ATTRIBUTION_MAX_ATTEMPTS);
  const retryCount = finiteInt(input.retryCount);
  const failoverCount = finiteInt(input.failoverCount);
  const truncated =
    Boolean(input.truncated) ||
    candidatesTotal > candidates.length ||
    attemptsTotal > attempts.length;
  const final = normalizeFinal({
    ...(input.final || {}),
    candidatesTotal,
    attemptsTotal,
    retryCount,
    failoverCount,
    truncated,
  });
  return {
    version: ATTRIBUTION_VERSION,
    truncated,
    retryCount,
    failoverCount,
    errorCategory: final.errorCategory,
    candidatesTotal,
    attemptsTotal,
    candidates,
    attempts,
    final,
  };
}

/* 公共插件路由与流式出站的冻结限额/超时默认值与注入解析（测试可覆盖，生产默认值不变）。 */
export const PUBLIC_HTTP_METHODS = Object.freeze([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);
export const PUBLIC_HTTP_ALLOW = 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS';
export const PUBLIC_HTTP_DENY_REASONS = Object.freeze([
  'invalid_path',
  'invalid_query',
  'invalid_headers',
  'invalid_body',
  'invalid_credential',
  'not_found',
  'method_not_allowed',
  'request_timeout',
  'payload_too_large',
  'unsupported_encoding',
  'rate_limited',
  'plugin_busy',
  'plugin_unavailable',
] as const);
export type PublicHttpDenyReason = (typeof PUBLIC_HTTP_DENY_REASONS)[number];
export const PUBLIC_HTTP_EXPOSE_HEADERS =
  'X-Request-Id, Retry-After, Content-Type, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset';
export const PUBLIC_HTTP_ALLOW_HEADERS =
  'Authorization, Content-Type, Accept, Accept-Language, X-API-Key, Anthropic-Version, Anthropic-Beta, OpenAI-Organization, OpenAI-Project, Idempotency-Key, X-Session-Id';
export const PUBLIC_HTTP_MAX_TARGET_BYTES = 8192;
export const PUBLIC_HTTP_MAX_SUBPATH_BYTES = 2048;
export const PUBLIC_HTTP_MAX_QUERY_BYTES = 8192;
export const PUBLIC_HTTP_MAX_QUERY_KEYS = 100;
export const PUBLIC_HTTP_MAX_QUERY_KEY_CHARS = 100;
export const PUBLIC_HTTP_MAX_QUERY_VALUE_CHARS = 2048;
export const STREAM_CHUNK_BYTES = 16 * 1024;
export const STREAM_WINDOW_CHUNKS = 4;
export const STREAM_MAX_FRAME_BYTES = 32 * 1024;
export const PUBLIC_HTTP_MAX_REQUEST_BYTES = 32 * 1024 * 1024;
export const PUBLIC_HTTP_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
export const PUBLIC_HTTP_CONCURRENCY_PER_PLUGIN = 8;
export const PUBLIC_HTTP_CONCURRENCY_GLOBAL = 64;
export const PUBLIC_HTTP_RATE_WINDOW_MS = 60_000;
export const PUBLIC_HTTP_RATE_GLOBAL_IP = 300;
export const PUBLIC_HTTP_RATE_PLUGIN_IP = 120;
export const PUBLIC_HTTP_RATE_PLUGIN = 600;
export const PUBLIC_HTTP_FIRST_BYTE_MS = 60_000;
export const PUBLIC_HTTP_RESPONSE_IDLE_MS = 120_000;
export const PUBLIC_HTTP_TOTAL_MS = 1_800_000;
export const PUBLIC_HTTP_BODY_IDLE_MS = 15_000;
export const PUBLIC_HTTP_BODY_TOTAL_MS = 300_000;
export const PUBLIC_HTTP_CONNECT_CLOSE_MS = 1_000;

export interface PublicHttpTimings {
  firstByteMs: number;
  responseIdleMs: number;
  totalMs: number;
  connectCloseMs: number;
  requestBodyIdleMs: number;
  requestBodyTotalMs: number;
  maxRequestBodyBytes: number;
  maxResponseBytes: number;
  concurrencyPerPlugin: number;
  concurrencyGlobal: number;
  rateGlobalIp: number;
  ratePluginIp: number;
  ratePlugin: number;
}

export const DEFAULT_PUBLIC_HTTP_TIMINGS: PublicHttpTimings = Object.freeze({
  firstByteMs: PUBLIC_HTTP_FIRST_BYTE_MS,
  responseIdleMs: PUBLIC_HTTP_RESPONSE_IDLE_MS,
  totalMs: PUBLIC_HTTP_TOTAL_MS,
  connectCloseMs: PUBLIC_HTTP_CONNECT_CLOSE_MS,
  requestBodyIdleMs: PUBLIC_HTTP_BODY_IDLE_MS,
  requestBodyTotalMs: PUBLIC_HTTP_BODY_TOTAL_MS,
  maxRequestBodyBytes: PUBLIC_HTTP_MAX_REQUEST_BYTES,
  maxResponseBytes: PUBLIC_HTTP_MAX_RESPONSE_BYTES,
  concurrencyPerPlugin: PUBLIC_HTTP_CONCURRENCY_PER_PLUGIN,
  concurrencyGlobal: PUBLIC_HTTP_CONCURRENCY_GLOBAL,
  rateGlobalIp: PUBLIC_HTTP_RATE_GLOBAL_IP,
  ratePluginIp: PUBLIC_HTTP_RATE_PLUGIN_IP,
  ratePlugin: PUBLIC_HTTP_RATE_PLUGIN,
});

export interface HttpStreamTimings {
  headTimeoutMs: number;
  hostCallWaitMs: number;
  idleMs: number;
  stallMs: number;
  totalMs: number;
  requestBodyIdleMs: number;
  requestBodyTotalMs: number;
  maxRequestBodyBytes: number;
  maxResponseBytes: number;
  ratePerMinute: number;
  concurrencyPerPlugin: number;
  concurrencyGlobal: number;
  maxRedirects: number;
}

export const DEFAULT_HTTP_STREAM_TIMINGS: HttpStreamTimings = Object.freeze({
  headTimeoutMs: 60_000,
  hostCallWaitMs: 65_000,
  idleMs: 120_000,
  stallMs: 120_000,
  totalMs: 1_800_000,
  requestBodyIdleMs: 15_000,
  requestBodyTotalMs: 300_000,
  maxRequestBodyBytes: 32 * 1024 * 1024,
  maxResponseBytes: 128 * 1024 * 1024,
  ratePerMinute: 120,
  concurrencyPerPlugin: 8,
  concurrencyGlobal: 32,
  maxRedirects: 3,
});

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

export function resolvePublicHttpTimings(
  overrides?: Partial<PublicHttpTimings> | null,
): PublicHttpTimings {
  const source = overrides || {};
  const out = { ...DEFAULT_PUBLIC_HTTP_TIMINGS };
  for (const key of Object.keys(out) as Array<keyof PublicHttpTimings>) {
    out[key] = positiveInt(source[key], DEFAULT_PUBLIC_HTTP_TIMINGS[key]);
  }
  return out;
}

export function resolveHttpStreamTimings(
  overrides?: Partial<HttpStreamTimings> | null,
): HttpStreamTimings {
  const source = overrides || {};
  const out = { ...DEFAULT_HTTP_STREAM_TIMINGS };
  for (const key of Object.keys(out) as Array<keyof HttpStreamTimings>) {
    out[key] = positiveInt(source[key], DEFAULT_HTTP_STREAM_TIMINGS[key]);
  }
  return out;
}

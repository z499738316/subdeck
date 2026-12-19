/* host.http.stream 入参解析（未知字段/URL/方法/头/body 标记校验；与 http.request 同安全口径）。 */
import type { HopDeps } from './outbound-client.js';
import { failDenied, failParams, parseHeaders } from './outbound-client-request.js';
import type { HttpStreamTimings } from './plugin-http-limits.js';
import type { StreamChannel } from './stream-frames.js';
import type { PluginPermissions } from './types.js';

export interface OutboundStreamResult {
  status: number;
  result: 'ok' | 'failed' | 'aborted';
  errorCategory: string;
  durationMs: number;
  requestBytes: number;
  responseBytes: number;
}

export interface OutboundSessionInit {
  sessionId: string;
  plugin: { id: string; version: string; permissions: PluginPermissions };
  parsed: ParsedStreamInput;
  channel: StreamChannel;
  timings: HttpStreamTimings;
  deps: HopDeps;
  clock: () => number;
  deny: (reason: string) => void;
  onFinish: (result: OutboundStreamResult) => void;
}

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const ALLOWED_KEYS = new Set(['url', 'method', 'headers', '_streamBody']);
// eslint-disable-next-line no-control-regex -- 拒绝控制字符与空白
const URL_FORBIDDEN = /[\u0000- \u007f]/;

export interface ParsedStreamInput {
  url: URL;
  method: string;
  headers: Record<string, string>;
  hasBody: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseStreamUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2000) {
    failParams('url 格式无效');
  }
  if (URL_FORBIDDEN.test(raw)) failParams('url 格式无效');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    failParams('url 格式无效');
  }
  if (url.username || url.password) failDenied('不允许在 URL 中包含凭据');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') failDenied('仅支持 http/https 协议');
  if (!url.hostname) failParams('url 缺少主机名');
  return url;
}

export function parseHttpStreamInput(input: unknown): ParsedStreamInput {
  if (!isPlainObject(input)) failParams('http.stream 参数必须是对象');
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) failParams('http.stream 包含未知字段');
  }
  const url = parseStreamUrl(input.url);
  const rawMethod = input.method === undefined ? 'GET' : input.method;
  if (typeof rawMethod !== 'string') failParams('不支持的 HTTP 方法');
  const method = rawMethod.toUpperCase();
  if (!ALLOWED_METHODS.has(method)) failParams('不支持的 HTTP 方法');
  if (input._streamBody !== undefined && typeof input._streamBody !== 'boolean') {
    failParams('hasBody 必须是布尔值');
  }
  const hasBody = input._streamBody === true;
  if (hasBody && (method === 'GET' || method === 'HEAD')) {
    failParams('GET/HEAD 不允许请求体');
  }
  const headers = parseHeaders(input.headers);
  return { url, method, headers, hasBody };
}

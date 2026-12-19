import { systemHeaders, UpstreamError } from './upstream-http.js';
import type { UpstreamDeps, UpstreamResponse } from './upstream-http.js';
import type { McpConfig } from '../config.js';
import { createSseBlockParser } from '../../../../shared/ai/protocol/sse.js';

/** 上游 JSON-RPC 结果载荷（被动输入；字段由既有守卫读取）。 */
export interface RpcPayload {
  [key: string]: unknown;
}

/** 上游 JSON-RPC 消息（请求响应/通知共用）。 */
export interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
  result?: RpcPayload | null;
  error?: { code?: unknown; message?: unknown } | null;
  [key: string]: unknown;
}

/** 单个 SSE 事件块（event/id/data 已按行解析）。 */
export interface SseEvent {
  event: string;
  id: string;
  data: string;
}

/** 响应体上限必填（工厂内部 deps 已解析；测试可用同形子集）。 */
export type BodyLimitDeps = UpstreamDeps & { MCP_UPSTREAM_BODY_LIMIT: number };

export async function readBodyLimited(
  deps: BodyLimitDeps,
  response: UpstreamResponse,
  limit = deps.MCP_UPSTREAM_BODY_LIMIT,
) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value?.byteLength || 0;
    if (bytes > limit) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      throw new UpstreamError('upstream_response_too_large', '上游响应体超过 4 MB');
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return text;
}

function normalizeSseNewlines(text: string) {
  return text.replace(/\r\n?/g, '\n');
}

/** 仅判断块内是否出现 event: 行，用于保留“显式空 event: 得到 ''”的旧语义。 */
function hasExplicitEventLine(normalizedBlock: string): boolean {
  for (const line of normalizedBlock.split('\n')) {
    if (line.startsWith('event:')) return true;
  }
  return false;
}

function normalizeSseEvent(
  rawEvent: string | undefined,
  hasEventLine: boolean,
  fallback: string,
): string {
  if (rawEvent === undefined) return hasEventLine ? '' : fallback;
  return rawEvent.trim().slice(0, 64);
}

function normalizeSseDataLines(data: string): string {
  return data
    .split('\n')
    .map((line) => line.trimStart())
    .join('\n');
}

function normalizeSseId(rawId: string | undefined): string {
  const id = String(rawId ?? '')
    .trim()
    .slice(0, 1024);
  if (/\p{Cc}/u.test(id)) return '';
  return id;
}

export function sseEvents(text: unknown) {
  const events: Array<{ event: string; data: string }> = [];
  const parseBlock = createSseBlockParser();
  for (const block of normalizeSseNewlines(String(text || '')).split('\n\n')) {
    if (!block.trim()) continue;
    const parsed = parseBlock(block);
    if (!parsed) continue;
    const event = normalizeSseEvent(parsed.event, hasExplicitEventLine(block), 'message');
    events.push({ event, data: normalizeSseDataLines(parsed.data) });
  }
  return events;
}

export function parseJsonMessage(text: string): RpcMessage | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 解析单个 SSE 事件块（不含结尾空行）。 */
export function parseSseBlock(block: unknown): SseEvent {
  const normalized = normalizeSseNewlines(String(block || ''));
  const parsed = createSseBlockParser({ injectEmptyData: true })(normalized);
  const event = normalizeSseEvent(parsed?.event, hasExplicitEventLine(normalized), 'message');
  return {
    event,
    id: normalizeSseId(parsed?.id),
    data: normalizeSseDataLines(parsed?.data ?? ''),
  };
}

export function jsonRpcRequest(id: unknown, method: string, params?: unknown) {
  const payload: { jsonrpc: string; id: unknown; method: string; params?: unknown } = {
    jsonrpc: '2.0',
    id,
    method,
  };
  if (params !== undefined) payload.params = params;
  return payload;
}

export function isResponseFor(
  message: { id?: unknown } | null | undefined,
  id: unknown,
): message is RpcMessage {
  return (
    message !== null &&
    message !== undefined &&
    typeof message === 'object' &&
    !Array.isArray(message) &&
    message.id === id
  );
}

/** 协议版本必填（工厂内部 deps 已解析；测试可用同形子集）。 */
export type RequestHeaderDeps = UpstreamDeps & { MCP_PROTOCOL_VERSION: string };

export function requestHeaders(
  deps: RequestHeaderDeps,
  config: McpConfig,
  extra: { [key: string]: string } = {},
): { [key: string]: string } {
  const headers = { ...systemHeaders(deps.MCP_PROTOCOL_VERSION), ...extra };
  for (const item of config.headers || []) headers[item.key] = item.value;
  return headers;
}

import { systemHeaders, UpstreamError } from './upstream-http.js';
import type { UpstreamDeps, UpstreamResponse } from './upstream-http.js';
import type { McpConfig } from '../config.js';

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

export function sseEvents(text: unknown) {
  const events: Array<{ event: string; data: string }> = [];
  for (const block of normalizeSseNewlines(String(text || '')).split('\n\n')) {
    if (!block.trim()) continue;
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim().slice(0, 64);
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length) events.push({ event, data: data.join('\n') });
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
  let event = 'message';
  let id = '';
  const data: string[] = [];
  for (const line of normalizeSseNewlines(String(block || '')).split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim().slice(0, 64);
    else if (line.startsWith('id:')) id = line.slice(3).trim().slice(0, 1024);
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  return { event, id, data: data.join('\n') };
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

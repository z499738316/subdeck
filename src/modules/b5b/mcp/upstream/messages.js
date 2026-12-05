import { systemHeaders, UpstreamError } from './upstream-http.js';

export async function readBodyLimited(deps, response, limit = deps.MCP_UPSTREAM_BODY_LIMIT) {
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

export function sseEvents(text) {
  const events = [];
  for (const block of String(text || '').split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let event = 'message';
    const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length) events.push({ event, data: data.join('\n') });
  }
  return events;
}

export function parseJsonMessage(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 解析单个 SSE 事件块（不含结尾空行）。 */
export function parseSseBlock(block) {
  let event = 'message';
  let id = '';
  const data = [];
  for (const line of String(block || '').split(/\r?\n/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('id:')) id = line.slice(3).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  return { event, id, data: data.join('\n') };
}

export function jsonRpcRequest(id, method, params) {
  const payload = { jsonrpc: '2.0', id, method };
  if (params !== undefined) payload.params = params;
  return payload;
}

export function isResponseFor(message, id) {
  return message && typeof message === 'object' && !Array.isArray(message) && message.id === id;
}

export function requestHeaders(deps, config, extra = {}) {
  const headers = { ...systemHeaders(deps.MCP_PROTOCOL_VERSION), ...extra };
  for (const item of config.headers || []) headers[item.key] = item.value;
  return headers;
}

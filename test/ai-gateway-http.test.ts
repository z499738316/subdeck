import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

type RequestBody = Record<string, unknown>;

interface ApiOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

interface GatewayOptions extends ApiOptions {
  slug?: string;
}

interface GatewayResult {
  response: Response;
  text: string;
}

interface MockRequestBody {
  thinking?: { type?: string };
}

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: RequestBody;
}

interface AccessLogDetail {
  cache?: { read_tokens: number; creation_tokens: number };
  error?: { type?: string; code?: number; status_code?: number };
  request_type?: string;
  request_id?: string;
  upstream_resource?: string;
  resource_id?: number;
  resource_slug?: string;
  upstream_response_model?: string;
  no_usage_from_upstream?: boolean;
  has_safeguards?: boolean;
  client_model?: string;
  stream_error?: boolean;
  [key: string]: unknown;
}

interface AccessLogRow {
  id: number;
  path: string;
  model: string;
  upstreamModel: string;
  inputTokens: number;
  outputTokens: number;
  firstByteMs: number;
  isStream: boolean;
  status: number;
  ip: string;
  detail: AccessLogDetail;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'http-test-gateway-token';
const UPSTREAM_KEY = 'http-test-upstream-key';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-http-test-'));
// 3.0 空库不生成 secret.key；AI 资源写 API Key 需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));

let mock: http.Server | null = null;
let mockPort = 0;
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
const requests: RecordedRequest[] = [];

function lastRequest(): RecordedRequest {
  const entry = requests.at(-1);
  assert.ok(entry);
  return entry;
}
let upstreamMode = 'ok';
// 常规策略（normal）专用资源/聚合金句：避免与既有测试的 slug、路径互相影响。
const normal: {
  resources: Record<string, { id: number }>;
  aggregates: Record<string, { id: number }>;
} = { resources: {}, aggregates: {} };

function sendJson(res: http.ServerResponse, status: number, value: unknown) {
  const text = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

function listen(server: http.Server) {
  return new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const running = child;
  assert.ok(running);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (running.exitCode !== null) {
      throw new Error(`临时服务提前退出（${running.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/v1/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname: string, { method = 'GET', body, headers = {} }: ApiOptions = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  if (cookie) finalHeaders.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

/** 3.0 资源更新是整单 PUT + If-Match：先取当前 ETag 与必填 name。 */
async function updateResource(id: string, patch: RequestBody) {
  const current = await api(`/api/v1/resources/${id}`);
  const etag = current.response.headers.get('etag');
  assert.ok(etag);
  return api(`/api/v1/resources/${id}`, {
    method: 'PUT',
    headers: { 'if-match': etag },
    body: { name: current.json.data.name, ...patch },
  });
}

async function gateway(
  pathname: string,
  { method = 'GET', headers = {}, body, slug = 'http-ai' }: GatewayOptions = {},
) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  const response = await fetch(`${base}/ai/${slug}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

function handleMockRequest(req: http.IncomingMessage, res: http.ServerResponse) {
  let raw = '';
  req.on('data', (chunk) => {
    raw += chunk;
  });
  req.on('end', () => handleMockEnd(req, res, raw));
}

function handleMockEnd(req: http.IncomingMessage, res: http.ServerResponse, raw: string) {
  let body;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = raw;
  }
  assert.ok(req.url);
  assert.ok(req.method);
  requests.push({ method: req.method, url: req.url, headers: req.headers, body });
  if (req.url.startsWith('/normal/')) {
    handleMockNormal(req, res);
    return;
  }
  if (upstreamMode.startsWith('model-echo-')) {
    handleMockModelEcho(res);
    return;
  }
  if (req.url === '/v1/messages/count_tokens') {
    handleMockCountTokens(res, body);
    return;
  }
  if (req.url === '/v1/responses' || req.url === '/v1/responses/compact') {
    handleMockResponses(req, res);
    return;
  }
  if (req.url === '/v1/messages') {
    handleMockMessagesPart1(res, body);
    return;
  }
  if (req.url === '/v1/chat/completions') {
    const origin = `http://127.0.0.1:${mockPort}`;
    handleMockChatPart1(res, origin);
    return;
  }
  sendJson(res, 404, { error: { message: 'not found' } });
}

function handleMockNormal(req: http.IncomingMessage, res: http.ServerResponse) {
  assert.ok(req.url);
  const rest = req.url.slice('/normal/'.length);
  const [tag] = rest.split('/');
  if (rest.endsWith('/v1/messages/count_tokens')) {
    sendJson(res, 200, { input_tokens: 231 });
    return;
  }
  if (tag === 'a' || tag === 'f') {
    sendJson(res, 500, { error: { message: 'normal upstream boom' } });
    return;
  }
  if (tag === 'bad') {
    sendJson(res, 400, { error: { message: 'normal upstream bad params' } });
    return;
  }
  if (tag === 'oa') {
    handleMockNormalOa(res);
    return;
  }
  if (tag === 'resp') {
    handleMockNormalResp(res, rest);
    return;
  }
  sendJson(res, 200, {
    id: 'msg_normal',
    type: 'message',
    role: 'assistant',
    model: 'normal-model',
    content: [{ type: 'text', text: 'pong' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 5, output_tokens: 1 },
  });
  return;
}

function handleMockNormalOa(res: http.ServerResponse) {
  sendJson(res, 200, {
    id: 'chatcmpl-normal',
    object: 'chat.completion',
    model: 'normal-model',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: 'pong' },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 1 },
  });
  return;
}

function handleMockNormalResp(res: http.ServerResponse, rest: string) {
  if (rest.endsWith('/v1/responses/compact')) {
    sendJson(res, 200, {
      id: 'normal-compact',
      object: 'response.compaction',
      status: 'completed',
      model: 'normal-model',
      output: [],
    });
    return;
  }
  sendJson(res, 200, {
    id: 'normal-response',
    object: 'response',
    status: 'completed',
    model: 'normal-model',
    output: [
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'pong' }],
      },
    ],
    usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
  });
  return;
}

function handleMockCountTokens(res: http.ServerResponse, body: MockRequestBody) {
  if (upstreamMode === 'reject-thinking-disabled' && body?.thinking?.type === 'disabled') {
    sendJson(res, 400, {
      error: { message: 'thinking.type.disabled is not supported for this model' },
    });
    return;
  }
  if (upstreamMode === 'count-invalid') {
    sendJson(res, 200, { input_tokens: null });
    return;
  }
  sendJson(res, 200, { input_tokens: 231 });
  return;
}

function handleMockResponses(req: http.IncomingMessage, res: http.ServerResponse) {
  const origin = `http://127.0.0.1:${mockPort}`;
  if (upstreamMode === 'responses-sse') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      [
        'event: response.created',
        'data: {"type":"response.created","response":{"id":"resp_sse","status":"in_progress","model":"resp-upstream-model"}}',
        '',
        'event: response.completed',
        'data: {"type":"response.completed","response":{"id":"resp_sse","status":"completed","model":"resp-upstream-model","usage":{"input_tokens":12,"output_tokens":3,"total_tokens":15},"output":[]}}',
        '',
      ].join('\n'),
    );
    return;
  }
  if (upstreamMode === 'responses-error') {
    sendJson(res, 400, {
      error: {
        message: `responses rejected sk-should-not-leak at ${origin}`,
        type: 'invalid_request_error',
      },
    });
    return;
  }
  if (req.url === '/v1/responses/compact') {
    sendJson(res, 200, {
      id: 'resp_compact_mock',
      object: 'response.compaction',
      status: 'completed',
      model: 'resp-upstream-model',
      output: [],
    });
    return;
  }
  sendJson(res, 200, {
    id: 'resp_mock',
    object: 'response',
    status: 'completed',
    model: 'resp-upstream-model',
    output: [
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'pong' }],
      },
    ],
    usage: { input_tokens: 12, output_tokens: 3, total_tokens: 15 },
  });
  return;
}

function handleMockMessagesPart1(res: http.ServerResponse, body: MockRequestBody) {
  if (upstreamMode === 'reject-thinking-disabled' && body?.thinking?.type === 'disabled') {
    sendJson(res, 400, {
      error: { message: 'thinking.type.disabled is not supported for this model' },
    });
    return;
  }
  if (upstreamMode === 'bad-request') {
    sendJson(res, 400, {
      error: { message: 'upstream rejected params sk-should-not-leak' },
    });
    return;
  }
  if (upstreamMode === 'ok-error') {
    sendJson(res, 200, {
      type: 'error',
      error: {
        type: 'api_error',
        message: `upstream body error sk-should-not-leak at http://127.0.0.1:${mockPort}`,
      },
    });
    return;
  }
  if (upstreamMode === 'sse-error-scalar') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('event: error\ndata: "sk-should-not-leak at 127.0.0.1"\n\n');
    return;
  }
  if (upstreamMode === 'sse-error-data-only-raw') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: "sk-should-not-leak at ${origin}"\n\n`);
    return;
  }
  if (upstreamMode === 'sse-error-data-only-array') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify([{ error: { message: `sk-should-not-leak at ${origin}` } }])}\n\n`,
    );
    return;
  }
  if (upstreamMode === 'sse-error-data-only-object') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ delta: `sk-should-not-leak at ${origin}` })}\n\n`);
    return;
  }
  handleMockMessagesPart2(res);
}

function handleMockMessagesPart2(res: http.ServerResponse) {
  if (upstreamMode === 'sse-error-data-only-error-field') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({
        error: {
          type: 'api_error',
          message: `data-only-error sk-should-not-leak at ${origin}`,
          token: 'sk-should-not-leak',
        },
      })}\n\n`,
    );
    return;
  }
  if (upstreamMode === 'sse-placeholder-error-message-typed') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `event: message\ndata: ${JSON.stringify({
        type: 'message',
        error: null,
        message: `placeholder-typed sk-should-not-leak at ${origin}`,
        token: 'sk-should-not-leak',
      })}\n\n`,
    );
    return;
  }
  if (upstreamMode === 'sse-unknown-text-secret') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      [
        `upstream proxy error sk-should-not-leak at ${origin}`,
        `: comment sk-should-not-leak at ${origin}`,
        `X-Secret: sk-should-not-leak at ${origin}`,
        ` data: {"type":"message_start","message":"sk-should-not-leak at ${origin}"}`,
        `{"error":"sk-should-not-leak at ${origin}"}`,
        '',
      ].join('\n\n'),
    );
    return;
  }
  handleMockMessagesPart3(res);
}

function handleMockMessagesPart3(res: http.ServerResponse) {
  if (upstreamMode === 'sse-event-line-and-illegal-data') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      [
        `event: message_start sk-should-not-leak at ${origin}`,
        'data: {"type":"message_start","message":{"id":"msg_1"}}',
        '',
        'event: message_start',
        `data: ["sk-should-not-leak","${origin}"]`,
        '',
        'event: message_start',
        `data: upstream proxy error sk-should-not-leak at ${origin}`,
        '',
        'event: message_start',
        'data: [DONE]',
        `X-Secret: sk-should-not-leak at ${origin}`,
        '',
        'event: sk-should-not-leak',
        'data: {"type":"ping"}',
        '',
      ].join('\n'),
    );
    return;
  }
  if (upstreamMode === 'sse-named-nonobject-data') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      [
        'event: message',
        `data: ["sk-should-not-leak","${origin}"]`,
        '',
        'event: message',
        `data: upstream proxy error sk-should-not-leak at ${origin}`,
        '',
      ].join('\n'),
    );
    return;
  }
  if (upstreamMode === 'sse-mislabeled-json') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      JSON.stringify({
        type: 'error',
        error: {
          type: 'api_error',
          message: `mislabeled sk-should-not-leak at ${origin}`,
        },
        token: 'sk-should-not-leak',
      }),
    );
    return;
  }
  handleMockMessagesPart4(res);
}

function handleMockMessagesPart4(res: http.ServerResponse) {
  if (upstreamMode === 'sse-done-only') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: [DONE]\n\n');
    return;
  }
  if (upstreamMode === 'sse-keepalive-ping') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      [
        'event: message_start',
        'data: {"type":"message_start","message":{"id":"msg_ping","type":"message","role":"assistant","model":"mock-model","content":[],"usage":{"input_tokens":5,"output_tokens":0}}}',
        '',
        'data: ping',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}',
        '',
        'event: message_stop',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n'),
    );
    return;
  }
  if (upstreamMode === 'sse-success-placeholder-detail') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      [
        'event: message_start',
        'data: {"type":"message_start","message":{"id":"msg_placeholder","type":"message","role":"assistant","model":"mock-model","content":[],"usage":{"input_tokens":5,"output_tokens":0}}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"},"error":{"code":0,"detail":0}}',
        '',
        'event: message_delta',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1},"error":{"code":0,"detail":false}}',
        '',
        'event: message_stop',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n'),
    );
    return;
  }
  if (upstreamMode === 'sse-named-done-no-blank') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_done","type":"message","role":"assistant","model":"mock-model","content":[],"usage":{"input_tokens":5,"output_tokens":0}}}\n\n' +
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\n\n' +
        'event: message\ndata: [DONE]',
    );
    return;
  }
  handleMockMessagesPart5(res);
}

function handleMockMessagesPart5(res: http.ServerResponse) {
  if (upstreamMode === 'null-error-nonstring-message') {
    const origin = `http://127.0.0.1:${mockPort}`;
    sendJson(res, 200, {
      error: { message: { detail: `boom sk-should-not-leak at ${origin}` } },
      token: 'sk-should-not-leak',
    });
    return;
  }
  if (upstreamMode === 'object-error-200') {
    const origin = `http://127.0.0.1:${mockPort}`;
    sendJson(res, 200, {
      object: 'error',
      type: 'BadRequestError',
      code: 400,
      message: `boom sk-should-not-leak at ${origin}`,
      token: 'sk-should-not-leak',
    });
    return;
  }
  if (upstreamMode === 'success-placeholder-detail') {
    sendJson(res, 200, {
      id: 'msg_mock',
      type: 'message',
      role: 'assistant',
      model: 'mock-model',
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 5, output_tokens: 1 },
      error: { code: 0, detail: 0 },
    });
    return;
  }
  if (upstreamMode === 'success-null-error-message') {
    sendJson(res, 200, {
      type: 'message',
      role: 'assistant',
      model: 'mock-model',
      content: [{ type: 'text', text: 'hello' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
      error: null,
      message: 'status ok',
    });
    return;
  }
  handleMockMessagesPart6(res);
}

function handleMockMessagesPart6(res: http.ServerResponse) {
  if (upstreamMode === 'success-type-real-error') {
    const origin = `http://127.0.0.1:${mockPort}`;
    sendJson(res, 200, {
      id: 'msg_mock',
      type: 'message',
      role: 'assistant',
      model: 'mock-model',
      content: [{ type: 'text', text: 'should-not-show' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
      error: {
        type: 'api_error',
        message: `boom sk-should-not-leak at ${origin}`,
      },
      message: 'status ok',
    });
    return;
  }
  if (upstreamMode === 'null-error-message') {
    const origin = `http://127.0.0.1:${mockPort}`;
    sendJson(res, 200, {
      error: null,
      message: `null-error sk-should-not-leak at ${origin}`,
    });
    return;
  }
  if (upstreamMode === 'sse-error-plain-event' || upstreamMode === 'sse-error-empty-event') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      upstreamMode === 'sse-error-plain-event'
        ? 'event: error\ndata: plain boom sk-should-not-leak\n\n'
        : 'event: error\n\n',
    );
    return;
  }
  if (upstreamMode === 'sse-error-event-mixed-case') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `event: Error\ndata: ${JSON.stringify({
        type: 'Error',
        message: `mixed-case sk-should-not-leak at ${origin}`,
        token: 'sk-should-not-leak',
      })}\n\n`,
    );
    return;
  }
  handleMockMessagesPart7(res);
}

function handleMockMessagesPart7(res: http.ServerResponse) {
  if (upstreamMode === 'sse-usage-last-wins') {
    // AI 日志 e2e 专用：两帧 message_delta 携带递增的累计 output_tokens，
    // 验证采集器按最后一帧为准（last-wins）；message_start 带 cache 用量。
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      [
        'event: message_start',
        'data: {"type":"message_start","message":{"id":"msg_usage","type":"message","role":"assistant","model":"mock-model","content":[],"usage":{"input_tokens":11,"output_tokens":0,"cache_read_input_tokens":7,"cache_creation_input_tokens":2}}}',
        '',
        'event: content_block_delta',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hel"}}',
        '',
        'event: message_delta',
        'data: {"type":"message_delta","delta":{"stop_reason":null},"usage":{"output_tokens":3}}',
        '',
        'event: message_delta',
        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}',
        '',
        'event: message_stop',
        'data: {"type":"message_stop"}',
        '',
      ].join('\n'),
    );
    return;
  }
  if (upstreamMode === 'upstream-500') {
    // AI 日志 e2e 专用：上游 5xx，验证 detail.error 三件套里的上游原始状态码。
    sendJson(res, 500, { error: { message: 'mock upstream failure' } });
    return;
  }
  if (upstreamMode === 'sse-ok-cr') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      'event: message_start\rdata: {"type":"message_start","message":{"id":"msg_cr","type":"message","role":"assistant","model":"mock-model","content":[],"usage":{"input_tokens":5,"output_tokens":0}}}\r\r' +
        'event: content_block_delta\rdata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}\r\r' +
        'event: message_stop\rdata: {"type":"message_stop"}\r\r',
    );
    return;
  }
  if (upstreamMode === 'sse-error-cr-only') {
    const origin = `http://127.0.0.1:${mockPort}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `event: error\rdata: ${JSON.stringify({
        type: 'error',
        error: {
          type: 'api_error',
          message: `cr-only sk-should-not-leak at ${origin}`,
          token: 'sk-should-not-leak',
        },
      })}\r\r`,
    );
    return;
  }
  handleMockMessagesPart8(res);
}

function handleMockMessagesPart8(res: http.ServerResponse) {
  if (
    upstreamMode === 'sse-error-array' ||
    upstreamMode === 'sse-error-nested' ||
    upstreamMode === 'sse-error-data-only'
  ) {
    const origin = `http://127.0.0.1:${mockPort}`;
    let block;
    if (upstreamMode === 'sse-error-array') {
      block = `event: error\ndata: ${JSON.stringify({
        type: 'error',
        error: ['sk-should-not-leak', origin],
      })}\n\n`;
    } else if (upstreamMode === 'sse-error-nested') {
      block = `event: error\ndata: ${JSON.stringify({
        type: 'error',
        error: {
          type: 'api_error',
          message: `boom sk-should-not-leak at ${origin}`,
          upstream: origin,
          token: 'sk-should-not-leak',
        },
      })}\n\n`;
    } else {
      block = `data: ${JSON.stringify({
        type: 'error',
        error: {
          type: 'api_error',
          message: `data-only sk-should-not-leak at ${origin}`,
        },
      })}\n\n`;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(block);
    return;
  }
  sendJson(res, 200, {
    id: 'msg_mock',
    type: 'message',
    role: 'assistant',
    model: 'mock-model',
    content: [{ type: 'text', text: 'pong' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 5, output_tokens: 1 },
  });
  return;
}

function handleMockChatPart1(res: http.ServerResponse, origin: string) {
  if (upstreamMode === 'chat-sse-error-event-only') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `event: error\ndata: ${JSON.stringify({
        message: `event-only sk-should-not-leak at ${origin}`,
        token: 'sk-should-not-leak',
      })}\n\n`,
    );
    return;
  }
  if (upstreamMode === 'chat-sse-error-scalar-event') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`event: error\ndata: "sk-should-not-leak at ${origin}"\n\n`);
    return;
  }
  if (upstreamMode === 'chat-sse-error-null-message') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({
        error: null,
        message: `null-error sk-should-not-leak at ${origin}`,
        token: 'sk-should-not-leak',
      })}\n\n`,
    );
    return;
  }
  if (upstreamMode === 'chat-sse-error-done') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('event: error\ndata: [DONE]\n\n');
    return;
  }
  if (upstreamMode === 'chat-sse-error-true') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({
        choices: [],
        error: true,
        token: 'sk-should-not-leak',
        upstream: origin,
      })}\n\n`,
    );
    return;
  }
  if (upstreamMode === 'chat-sse-error-plain' || upstreamMode === 'chat-sse-error-empty') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      upstreamMode === 'chat-sse-error-plain'
        ? 'event: error\ndata: plain boom sk-should-not-leak\n\n'
        : 'event: error\n\n',
    );
    return;
  }
  handleMockChatPart2(res, origin);
}

function handleMockChatPart2(res: http.ServerResponse, origin: string) {
  if (upstreamMode === 'chat-sse-placeholder-error') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({
        choices: [{ index: 0, delta: { content: 'A' } }],
        error: {},
      })}\n\n` +
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { content: 'B' } }],
          error: { code: 0 },
        })}\n\n` +
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { content: 'C' } }],
          error: { code: '0' },
        })}\n\n` +
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { content: 'D' } }],
          error: { code: 0, detail: 0 },
        })}\n\n` +
        `data: ${JSON.stringify({
          choices: [{ index: 0, delta: { content: 'E' } }],
          error: { code: 0, detail: false },
        })}\n\n` +
        'data: [DONE]\n\n',
    );
    return;
  }
  if (upstreamMode === 'chat-success-type-real-error') {
    sendJson(res, 200, {
      id: 'chatcmpl-mock',
      object: 'chat.completion',
      type: 'chat.completion',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'should-not-show' },
          finish_reason: 'stop',
        },
      ],
      error: {
        type: 'api_error',
        message: `boom sk-should-not-leak at ${origin}`,
      },
      message: 'status ok',
    });
    return;
  }
  handleMockChatPart3(res, origin);
}

function handleMockChatPart3(res: http.ServerResponse, origin: string) {
  if (upstreamMode === 'chat-success-placeholder-detail') {
    sendJson(res, 200, {
      id: 'chatcmpl-mock',
      object: 'chat.completion',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'ok' },
          finish_reason: 'stop',
        },
      ],
      error: { code: 0, detail: false },
    });
    return;
  }
  if (upstreamMode === 'chat-success-null-error-message') {
    sendJson(res, 200, {
      id: 'chatcmpl-mock',
      object: 'chat.completion',
      type: 'chat.completion',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'hello' },
          finish_reason: 'stop',
        },
      ],
      error: null,
      message: 'status ok',
    });
    return;
  }
  if (upstreamMode === 'chat-null-error-message') {
    sendJson(res, 200, {
      error: null,
      message: `null-error sk-should-not-leak at ${origin}`,
    });
    return;
  }
  if (upstreamMode === 'chat-sse-error-type-only') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({
        type: 'error',
        message: `type-only sk-should-not-leak at ${origin}`,
        upstream: origin,
      })}\n\n`,
    );
    return;
  }
  handleMockChatPart4(res, origin);
}

function handleMockChatPart4(res: http.ServerResponse, origin: string) {
  if (upstreamMode === 'chat-sse-named-nonobject-data') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `event: message\ndata: ["sk-should-not-leak","${origin}"]\n\n` +
        `event: message\ndata: upstream proxy error sk-should-not-leak at ${origin}\n\n`,
    );
    return;
  }
  if (upstreamMode === 'chat-sse-named-nonjson') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`event: message\ndata: upstream proxy error sk-should-not-leak at ${origin}\n\n`);
    return;
  }
  if (upstreamMode === 'chat-sse-mislabeled-json') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      JSON.stringify({
        error: {
          message: `mislabeled sk-should-not-leak at ${origin}`,
        },
        token: 'sk-should-not-leak',
      }),
    );
    return;
  }
  if (upstreamMode === 'chat-sse-done-only') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: [DONE]\n\n');
    return;
  }
  if (upstreamMode === 'chat-sse-keepalive-ping') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({
        id: 'chatcmpl-ping',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { content: 'first' }, finish_reason: null }],
      })}\n\n` +
        'data: ping\n\n' +
        `data: ${JSON.stringify({
          id: 'chatcmpl-ping',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: 'second' }, finish_reason: null }],
        })}\n\n` +
        'data: [DONE]\n\n',
    );
    return;
  }
  handleMockChatPart5(res, origin);
}

function handleMockChatPart5(res: http.ServerResponse, origin: string) {
  if (upstreamMode === 'chat-sse-named-done-no-blank') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({
        id: 'chatcmpl-done',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }],
      })}\n\n` + 'event: message\ndata: [DONE]',
    );
    return;
  }
  if (upstreamMode === 'chat-usage-ok') {
    // AI 日志 e2e 专用：非流式 OpenAI 成功响应带 usage。model 故意与资源
    // 配置的 mock-model 不同，验证响应体模型只进 detail、不覆盖 upstream_model。
    sendJson(res, 200, {
      id: 'chatcmpl-usage',
      object: 'chat.completion',
      model: 'gpt-mock-real',
      choices: [
        { index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' },
      ],
      usage: {
        prompt_tokens: 42,
        completion_tokens: 8,
        prompt_tokens_details: { cached_tokens: 4 },
      },
    });
    return;
  }
  if (upstreamMode === 'chat-reasoning-json') {
    handleMockChatReasoningJson(res);
    return;
  }
  if (upstreamMode === 'chat-reasoning-sse') {
    handleMockChatReasoningSse(res);
    return;
  }
  if (upstreamMode === 'chat-sse-usage-penultimate') {
    handleMockChatUsagePenultimate(res);
    return;
  }
  handleMockChatPart6(res, origin);
}

function handleMockChatReasoningJson(res: http.ServerResponse) {
  // A29：非流式 OpenAI 上游返回 reasoning_content，Anthropic 客户端应看到 thinking 块。
  sendJson(res, 200, {
    id: 'chatcmpl-reasoning',
    object: 'chat.completion',
    model: 'gpt-mock-real',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: '答案是 4',
          reasoning_content: '先算 2+2',
        },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
}

function handleMockChatReasoningSse(res: http.ServerResponse) {
  // A29：流式 OpenAI 上游 reasoning_content 增量 → Anthropic thinking_delta。
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(
    `data: ${JSON.stringify({
      id: 'chatcmpl-reasoning-sse',
      object: 'chat.completion.chunk',
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', reasoning_content: '先算' },
          finish_reason: null,
        },
      ],
    })}\n\n` +
      `data: ${JSON.stringify({
        id: 'chatcmpl-reasoning-sse',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { reasoning_content: ' 2+2' }, finish_reason: null }],
      })}\n\n` +
      `data: ${JSON.stringify({
        id: 'chatcmpl-reasoning-sse',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: { content: '答案是 4' }, finish_reason: 'stop' }],
      })}\n\n` +
      'data: [DONE]\n\n',
  );
}

function handleMockChatUsagePenultimate(res: http.ServerResponse) {
  // AI 日志 e2e 专用：usage 出现在倒数第二帧（部分上游的行为），
  // 验证逐帧 last-wins 采集不依赖 usage 一定在最后一帧。
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(
    `data: ${JSON.stringify({
      id: 'chatcmpl-usage',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { content: 'po' }, finish_reason: null }],
    })}\n\n` +
      `data: ${JSON.stringify({
        id: 'chatcmpl-usage',
        object: 'chat.completion.chunk',
        choices: [],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      })}\n\n` +
      `data: ${JSON.stringify({
        id: 'chatcmpl-usage',
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      })}\n\n` +
      'data: [DONE]\n\n',
  );
}

function handleMockChatPart6(res: http.ServerResponse, origin: string) {
  if (upstreamMode === 'chat-object-error-200') {
    sendJson(res, 200, {
      object: 'error',
      type: 'BadRequestError',
      code: 400,
      message: `boom sk-should-not-leak at ${origin}`,
      token: 'sk-should-not-leak',
    });
    return;
  }
  if (upstreamMode === 'chat-error-message-object') {
    sendJson(res, 200, {
      error: { message: { detail: `boom sk-should-not-leak at ${origin}` } },
      token: 'sk-should-not-leak',
    });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(
    `data: ${JSON.stringify({
      id: 'chatcmpl-mock',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { content: 'pong' }, finish_reason: null }],
    })}\n\ndata: [DONE]\n\n`,
  );
  return;
}

/* ---- 直通响应 model 回写（2026-12-20）：上游回显名与配置名不同，以便断言覆写 ---- */
const MODEL_ECHO = 'upstream-real-model';
const MODEL_ECHO_MESSAGES_BLOCKS = [
  `event: message_start\ndata: {"type":"message_start","message":{"id":"msg_me","type":"message","role":"assistant","model":"${MODEL_ECHO}","content":[],"usage":{"input_tokens":5,"output_tokens":0}}}`,
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}',
  'event: message_stop\ndata: {"type":"message_stop"}',
];
const MODEL_ECHO_RESPONSES_BLOCKS = [
  `event: response.created\ndata: {"type":"response.created","response":{"id":"resp_me","status":"in_progress","model":"${MODEL_ECHO}"}}`,
  'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hi"}',
  `event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_me","status":"completed","model":"${MODEL_ECHO}","usage":{"input_tokens":5,"output_tokens":1,"total_tokens":6},"output":[]}}`,
];
const MODEL_ECHO_CHAT_USAGE = { prompt_tokens: 3, completion_tokens: 2 };

function sseBlocksText(blocks: string[]): string {
  return `${blocks.join('\n\n')}\n\n`;
}

function replaceModelInBlocks(blocks: string[], model: string): string[] {
  return blocks.map((block) => block.replace(`"model":"${MODEL_ECHO}"`, `"model":"${model}"`));
}

function handleMockModelEcho(res: http.ServerResponse) {
  if (upstreamMode === 'model-echo-chat-sse') return mockModelEchoChatSse(res);
  if (upstreamMode.startsWith('model-echo-messages-sse')) return mockModelEchoMessagesSse(res);
  if (upstreamMode.startsWith('model-echo-responses-sse')) return mockModelEchoResponsesSse(res);
  if (upstreamMode.startsWith('model-echo-chat-')) return mockModelEchoChatJson(res);
  if (upstreamMode.startsWith('model-echo-messages-')) return mockModelEchoMessagesJson(res);
  if (upstreamMode.startsWith('model-echo-responses-')) return mockModelEchoResponsesJson(res);
  sendJson(res, 500, { error: { message: `unknown model-echo mode ${upstreamMode}` } });
}

function mockModelEchoChatSse(res: http.ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(
    `data: ${JSON.stringify({ id: 'chatcmpl-me', object: 'chat.completion.chunk', model: MODEL_ECHO, choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ id: 'chatcmpl-me', object: 'chat.completion.chunk', model: MODEL_ECHO, choices: [], usage: MODEL_ECHO_CHAT_USAGE })}\n\n` +
      `data: ${JSON.stringify({ id: 'chatcmpl-me', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
  );
}

function mockModelEchoMessagesSse(res: http.ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const blocks = [...MODEL_ECHO_MESSAGES_BLOCKS];
  if (upstreamMode === 'model-echo-messages-sse-nomessage') {
    blocks[0] = 'event: message_start\ndata: {"type":"message_start"}';
  }
  res.end(sseBlocksText(blocks));
}

const MODEL_ECHO_RESPONSES_FAILED_BLOCK = `event: response.failed\ndata: {"type":"response.failed","response":{"id":"resp_me","status":"failed","model":"${MODEL_ECHO}","error":{"code":"server_error"}}}`;
const MODEL_ECHO_RESPONSES_INCOMPLETE_BLOCK = `event: response.incomplete\ndata: {"type":"response.incomplete","response":{"id":"resp_me","status":"incomplete","model":"${MODEL_ECHO}","incomplete_details":{"reason":"max_output_tokens"}}}`;

function mockModelEchoResponsesSse(res: http.ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  if (upstreamMode === 'model-echo-responses-sse-failed') {
    res.end(
      sseBlocksText([
        ...MODEL_ECHO_RESPONSES_BLOCKS.slice(0, 2),
        MODEL_ECHO_RESPONSES_FAILED_BLOCK,
      ]),
    );
    return;
  }
  if (upstreamMode === 'model-echo-responses-sse-incomplete') {
    res.end(sseBlocksText([MODEL_ECHO_RESPONSES_BLOCKS[0], MODEL_ECHO_RESPONSES_INCOMPLETE_BLOCK]));
    return;
  }
  res.end(sseBlocksText(MODEL_ECHO_RESPONSES_BLOCKS));
}

/** model-echo JSON 夹具的 model 字段：按模式后缀取 缺失/null/空串/回显名。 */
function modelEchoField(kind: string): Record<string, unknown> {
  const suffix = upstreamMode.slice(`model-echo-${kind}-`.length);
  if (suffix === 'no-model') return {};
  if (suffix === 'null-model') return { model: null };
  if (suffix === 'empty-model') return { model: '' };
  return { model: MODEL_ECHO };
}

function mockModelEchoChatJson(res: http.ServerResponse) {
  const modelPart = modelEchoField('chat');
  sendJson(res, 200, {
    id: 'chatcmpl-me',
    object: 'chat.completion',
    ...modelPart,
    choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
    ...(upstreamMode === 'model-echo-chat-json' ? { usage: MODEL_ECHO_CHAT_USAGE } : {}),
  });
}

function mockModelEchoMessagesJson(res: http.ServerResponse) {
  sendJson(res, 200, {
    id: 'msg_me',
    type: 'message',
    role: 'assistant',
    ...modelEchoField('messages'),
    content: [{ type: 'text', text: 'pong' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 5, output_tokens: 1 },
  });
}

function mockModelEchoResponsesJson(res: http.ServerResponse) {
  sendJson(res, 200, {
    id: 'resp_me',
    object: 'response',
    status: 'completed',
    ...modelEchoField('responses'),
    output: [
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'pong' }],
      },
    ],
    usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
  });
}

async function startHttpGateway() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
      PROXY_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  assert.ok(child.stdout);
  assert.ok(child.stderr);
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });

  await waitForServer();

  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    body: { username: 'httptest', password: 'http-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie);
}

type AiPrimaryTarget = { resourceId: number; model?: string; mapping?: string; type?: string };

/** 主备聚合配置：默认 mock-model 同时暴露 client-model 与 mock-model 两个对外名，单/多目标按顺序尝试。 */
function aiPrimaryConfig(targets: AiPrimaryTarget[]): RequestBody {
  const expanded = targets.flatMap((item) => {
    const model = item.model ?? 'mock-model';
    const type = item.type ?? 'chat';
    const mappings = item.mapping
      ? [item.mapping]
      : model === 'mock-model'
        ? ['client-model', 'mock-model']
        : [model];
    return mappings.map((mapping, index) => ({
      resourceId: item.resourceId,
      model,
      type,
      mapping,
      priority: 10 - index,
      weight: 10,
    }));
  });
  return { mode: 'primary_backup', targets: expanded };
}

async function createAnthropicResources() {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Mock Anthropic',
      slug: 'http-mock-anthropic',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: 'x-api-key',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  // 管理端 API 返回的 ai 必须带上 thinkingPolicy（未提供时归一化为 auto），否则 UI 无法回显。
  assert.equal(resource.json.data.resource.ai.thinkingPolicy, 'auto');

  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'HTTP AI',
      slug: 'http-ai',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId: resource.json.data.resource.id }]),
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
}

async function createOpenAiResources() {
  const openaiResource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Mock OpenAI',
      slug: 'http-mock-openai',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: 'bearer',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(openaiResource.response.status, 201, openaiResource.text);

  const openaiAggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'HTTP AI OpenAI',
      slug: 'http-ai-openai',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId: openaiResource.json.data.resource.id }]),
    },
  });
  assert.equal(openaiAggregate.response.status, 201, openaiAggregate.text);
}

function aiResponsesConfig(resourceId: number): RequestBody {
  return aiPrimaryConfig([
    { resourceId, model: 'resp-model', mapping: 'client-model' },
    { resourceId, model: 'resp-model', mapping: 'resp-model' },
  ]);
}

async function createResponsesResources() {
  const responsesResource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Mock Responses',
      slug: 'http-mock-responses',
      kind: 'ai_model',
      enabled: true,
      ai: {
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'resp-model',
        models: [
          {
            model: 'resp-model',
            mappings: ['client-model', 'resp-model'],
            type: 'chat',
            endpoints: [
              { type: 'openai-response', path: '/v1/responses', method: 'POST' },
              {
                type: 'openai-response-compact',
                path: '/v1/responses/compact',
                method: 'POST',
              },
            ],
          },
        ],
        auth: 'bearer',
        apiKey: UPSTREAM_KEY,
        endpoints: [
          { type: 'openai-response', path: '/v1/responses', method: 'POST' },
          { type: 'openai-response-compact', path: '/v1/responses/compact', method: 'POST' },
        ],
      },
    },
  });
  assert.equal(responsesResource.response.status, 201, responsesResource.text);
  assert.deepEqual(
    responsesResource.json.data.resource.ai.endpoints.map((item: { type: string }) => item.type),
    ['openai-response', 'openai-response-compact'],
  );

  const responsesAggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'HTTP AI Responses',
      slug: 'http-ai-responses',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiResponsesConfig(responsesResource.json.data.resource.id),
    },
  });
  assert.equal(responsesAggregate.response.status, 201, responsesAggregate.text);
}

async function createNormalResources() {
  // 常规策略（normal）资源：按 /normal/<tag> 路径区分同名资源的行为。
  const createNormalResource = async (
    key: string,
    { ai: aiOverrides = {}, ...rest }: { ai?: RequestBody; [key: string]: unknown } = {},
  ) => {
    const created = await api('/api/v1/resources', {
      method: 'POST',
      body: {
        name: `Normal ${key}`,
        slug: `normal-${key}`,
        kind: 'ai_model',
        enabled: true,
        ...rest,
        ai: {
          protocol: 'anthropic',
          baseUrl: `http://127.0.0.1:${mockPort}/normal/${key}`,
          model: 'normal-model',
          auth: 'x-api-key',
          apiKey: UPSTREAM_KEY,
          ...aiOverrides,
        },
      },
    });
    assert.equal(created.response.status, 201, created.text);
    normal.resources[key] = created.json.data.resource;
  };
  await createNormalResource('a');
  await createNormalResource('b');
  await createNormalResource('c');
  await createNormalResource('f');
  await createNormalResource('bad');
  await createNormalResource('other', { ai: { model: 'other-model' } });
  await createNormalResource('down', { enabled: false });
  await createNormalResource('oa', {
    ai: {
      protocol: 'openai',
      auth: 'bearer',
      endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    },
  });
  await createNormalResource('resp', {
    ai: {
      protocol: 'openai',
      auth: 'bearer',
      endpoints: [
        { type: 'openai-response', path: '/v1/responses', method: 'POST' },
        { type: 'openai-response-compact', path: '/v1/responses/compact', method: 'POST' },
      ],
    },
  });
}

async function createNormalAggregates() {
  const createNormalAggregate = async (key: string, config?: RequestBody) => {
    const id = (name: string) => normal.resources[name].id;
    const target = (name: string, index: number) => {
      const model = name === 'other' ? 'other-model' : 'normal-model';
      return {
        resourceId: id(name),
        model,
        type: 'chat',
        mapping: model,
        priority: 100 - index,
        weight: 10,
      };
    };
    const targetsOf = (...names: string[]) => names.map((name, index) => target(name, index));
    const specs: Record<string, { mode: string; targets: ReturnType<typeof target>[] }> = {
      main: { mode: 'regular', targets: targetsOf('a', 'b', 'other') },
      solo: { mode: 'regular', targets: targetsOf('b', 'c') },
      nofail: { mode: 'regular', targets: targetsOf('f', 'b') },
      count: { mode: 'regular', targets: targetsOf('c') },
      bad: { mode: 'regular', targets: targetsOf('bad', 'b') },
      down: { mode: 'regular', targets: targetsOf('down') },
      oa: { mode: 'regular', targets: targetsOf('oa') },
      resp: { mode: 'regular', targets: targetsOf('resp') },
      endpoint: { mode: 'regular', targets: targetsOf('resp', 'b') },
    };
    const created = await api('/api/v1/aggregates', {
      method: 'POST',
      body: {
        name: `Normal ${key}`,
        slug: `http-ai-normal-${key}`,
        kind: 'ai',
        enabled: true,
        accessToken: TOKEN,
        config: { ...specs[key], ...config },
      },
    });
    assert.equal(created.response.status, 201, created.text);
    normal.aggregates[key] = created.json.data.aggregate;
  };
  for (const key of ['main', 'solo', 'nofail', 'count', 'bad', 'down', 'oa', 'resp', 'endpoint']) {
    await createNormalAggregate(key);
  }
}

test.before(async () => {
  mock = http.createServer(handleMockRequest);
  await listen(mock);
  mockPort = (mock.address() as { port: number }).port;
  await startHttpGateway();
  await createAnthropicResources();
  await createOpenAiResources();
  await createResponsesResources();
  await createNormalResources();
  await createNormalAggregates();
});

test.after(async () => {
  const running = child;
  if (running && running.exitCode === null) {
    running.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      running.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (running.exitCode === null) running.kill('SIGKILL');
  }
  const mockServer = mock;
  if (mockServer) {
    mockServer.close();
    await new Promise((resolve) => mockServer.once('close', resolve));
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* Windows 下偶发文件锁，保留临时目录即可 */
  }
});

test.beforeEach(() => {
  upstreamMode = 'ok';
  requests.length = 0;
});

test('HTTP 网关：未认证请求也带 request-id', async () => {
  const result = await gateway('/v1/models');
  assert.equal(result.response.status, 401);
  assert.ok(result.response.headers.get('request-id'));
  assert.equal(
    result.response.headers.get('x-request-id'),
    result.response.headers.get('request-id'),
  );
});

test('HTTP 网关：多认证头任一匹配，模型列表与详情可用', async () => {
  const models = await gateway('/v1/models', {
    headers: { 'x-api-key': 'wrong-key', authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(models.response.status, 200, models.text);
  assert.deepEqual(models.json.data.map((item: { id: string }) => item.id).sort(), [
    'client-model',
    'mock-model',
  ]);
  const listed = models.json.data.find((item: { id: string }) => item.id === 'mock-model');
  assert.match(models.response.headers.get('access-control-expose-headers') || '', /request-id/);

  const detail = await gateway(`/v1/models/${encodeURIComponent('mock-model')}`, {
    headers: { 'x-access-token': TOKEN },
  });
  assert.equal(detail.response.status, 200, detail.text);
  assert.deepEqual(detail.json, listed);

  const missing = await gateway('/v1/models/missing-model', {
    headers: { 'x-access-token': TOKEN },
  });
  assert.equal(missing.response.status, 404);
  assert.ok(missing.response.headers.get('request-id'));
  assert.equal(
    missing.response.headers.get('x-request-id'),
    missing.response.headers.get('request-id'),
  );

  const malformed = await gateway('/v1/models/%E0%A4%A', {
    headers: { 'x-access-token': TOKEN },
  });
  assert.equal(malformed.response.status, 400);

  const head = await gateway('/v1/models/mock-model', {
    method: 'HEAD',
    headers: { 'x-access-token': TOKEN },
  });
  assert.equal(head.response.status, 200);
  assert.equal(head.text, '');
});

test('HTTP 网关：OPTIONS 预检返回 204 和 request-id', async () => {
  const response = await fetch(`${base}/ai/http-ai/v1/models`, { method: 'OPTIONS' });
  assert.equal(response.status, 204);
  assert.ok(response.headers.get('request-id'));
});

test('HTTP 网关：405 响应也带 request-id', async () => {
  const result = await gateway('', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
  });
  assert.equal(result.response.status, 405, result.text);
  assert.equal(result.response.headers.get('allow'), 'GET, HEAD');
  assert.ok(result.response.headers.get('request-id'));
  assert.equal(
    result.response.headers.get('x-request-id'),
    result.response.headers.get('request-id'),
  );
});

test('HTTP 网关：入口校验失败时不请求上游', async () => {
  const missingMax = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(missingMax.response.status, 400, missingMax.text);
  assert.match(missingMax.json.error.message, /max_tokens/);

  const conflict = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      thinking: { type: 'enabled', budget_tokens: 50 },
      tool_choice: { type: 'any' },
    },
  });
  assert.equal(conflict.response.status, 400, conflict.text);
  assert.match(conflict.json.error.message, /tool_choice/);
  assert.equal(requests.length, 0);
});

test('探活：GET /health 无需登录返回版本，非 GET/HEAD 返回 405', async () => {
  const response = await fetch(`${base}/health`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /application\/json/);
  const json = await response.json();
  assert.equal(json.status, 'ok');
  assert.ok(json.version);

  const head = await fetch(`${base}/health`, { method: 'HEAD' });
  assert.equal(head.status, 200);

  const post = await fetch(`${base}/health`, { method: 'POST' });
  assert.equal(post.status, 405);
});

test('HTTP 网关：非法 anthropic-version 在入口返回 400，不请求上游', async () => {
  const body = {
    model: 'client-model',
    max_tokens: 16,
    messages: [{ role: 'user', content: 'hello' }],
  };
  for (const version of ['1999-01-01', 'not-a-date']) {
    const result = await gateway('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN, 'anthropic-version': version },
      body,
    });
    assert.equal(result.response.status, 400, `${version}: ${result.text}`);
    assert.equal(result.json.error.type, 'invalid_request_error');
  }
  assert.equal(requests.length, 0);

  const valid = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
    body,
  });
  assert.equal(valid.response.status, 200, valid.text);
});

test('HTTP 网关：count_tokens 同样校验 anthropic-version', async () => {
  const result = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN, 'anthropic-version': '1999-01-01' },
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(result.response.status, 400, result.text);
  assert.equal(requests.length, 0);
});

test('HTTP 网关：预算过小时补 disabled，显式设置保持原样', async () => {
  const baseMessage = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const message = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: baseMessage,
  });
  assert.equal(message.response.status, 200, message.text);
  assert.equal(message.json.type, 'message');
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });
  assert.equal(lastRequest().headers['x-api-key'], UPSTREAM_KEY);

  const explicit = { type: 'enabled', budget_tokens: 50 };
  const thinking = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...baseMessage, thinking: explicit },
  });
  assert.equal(thinking.response.status, 200, thinking.text);
  assert.deepEqual(lastRequest().body.thinking, explicit);
});

test('HTTP 网关：预算足够大时不注入 thinking，强制工具选择仍注入', async () => {
  const post = (body: RequestBody) =>
    gateway('/v1/messages', { method: 'POST', headers: { 'x-api-key': TOKEN }, body });

  // max_tokens 100 < 默认阈值 1024 → 补 disabled（上一条测试已覆盖，这里作为对照）。
  const small = await post({
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  });
  assert.equal(small.response.status, 200, small.text);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });

  // max_tokens 达到阈值 → 不注入，保留上游默认（客户端才能看到思考流）。
  const large = await post({
    model: 'client-model',
    max_tokens: 1024,
    messages: [{ role: 'user', content: 'hello' }],
  });
  assert.equal(large.response.status, 200, large.text);
  assert.equal(lastRequest().body.thinking, undefined);

  // 预算够大但强制工具选择 → 仍然注入：在默认开思考的中转类上游上于强制工具调用前
  // 抑制思考、省预算与时延。对真 Anthropic 上游结果中性（官方语义：强制工具选择下
  // 响应以工具调用开始、本就不返回思考块）。
  const forced = await post({
    model: 'client-model',
    max_tokens: 4096,
    messages: [{ role: 'user', content: 'hello' }],
    tool_choice: { type: 'any' },
  });
  assert.equal(forced.response.status, 200, forced.text);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });
});

test('HTTP 网关：上游拒绝 thinking.disabled 时去掉字段重试，system role 正常透传', async () => {
  upstreamMode = 'reject-thinking-disabled';
  const body = {
    model: 'client-model',
    max_tokens: 100,
    messages: [
      { role: 'user', content: 'hello' },
      { role: 'system', content: 'mid-conversation instruction' },
    ],
  };
  const message = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(message.response.status, 200, message.text);
  assert.equal(message.json.type, 'message');
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].body.thinking, { type: 'disabled' });
  assert.equal(requests[1].body.thinking, undefined);
  assert.deepEqual(requests[1].body.messages, body.messages);

  requests.length = 0;
  const count = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-access-token': TOKEN },
    body: { ...body, temperature: 0.7, top_p: 0.9, top_k: 5 },
  });
  assert.equal(count.response.status, 200, count.text);
  assert.deepEqual(count.json, { input_tokens: 231 });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.thinking, undefined);
  assert.equal(requests[1].body.temperature, undefined);
  assert.equal(requests[1].body.top_p, undefined);
  assert.equal(requests[1].body.top_k, undefined);
});

test('HTTP 网关：count_tokens 转发并去掉生成参数，非法返回值回退本地估算', async () => {
  const body = {
    model: 'client-model',
    max_tokens: 100,
    stream: true,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const count = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-access-token': TOKEN },
    body,
  });
  assert.equal(count.response.status, 200, count.text);
  assert.deepEqual(count.json, { input_tokens: 231 });
  assert.equal(lastRequest().url, '/v1/messages/count_tokens');
  assert.equal(lastRequest().body.max_tokens, undefined);
  assert.equal(lastRequest().body.stream, undefined);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });

  upstreamMode = 'count-invalid';
  const fallback = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-access-token': TOKEN },
    body,
  });
  assert.equal(fallback.response.status, 200, fallback.text);
  assert.ok(fallback.json.input_tokens > 0);
});

test('HTTP 网关：上游 400 映射为 400 且不泄漏详情', async () => {
  upstreamMode = 'bad-request';
  const result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(result.response.status, 400, result.text);
  assert.equal(result.json.error.type, 'invalid_request_error');
  assert.doesNotMatch(result.text, /should-not-leak/);
});

test('HTTP 网关：上游 200 错误体映射为 502，SSE 标量错误回退通用文案', async () => {
  const body = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };

  upstreamMode = 'ok-error';
  const bodyError = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(bodyError.response.status, 502, bodyError.text);
  assert.match(bodyError.json.error.message, /AI 上游返回错误响应/);
  assert.doesNotMatch(bodyError.text, /should-not-leak|127\.0\.0\.1/);

  upstreamMode = 'sse-error-scalar';
  const sse = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...body, stream: true },
  });
  assert.equal(sse.response.status, 200, sse.text);
  assert.match(sse.text, /上游流式响应返回错误/);
  assert.doesNotMatch(sse.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：SSE 错误数组/嵌套字段/无 event 行都完成脱敏', async () => {
  const base = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'sse-error-array';
  const arrayAnthropic = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...base, max_tokens: 100 },
  });
  assert.equal(arrayAnthropic.response.status, 200, arrayAnthropic.text);
  assert.match(arrayAnthropic.text, /上游流式响应返回错误/);
  assert.doesNotMatch(arrayAnthropic.text, /should-not-leak|127\.0\.0\.1/);

  const arrayOpenAi = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: base,
  });
  assert.equal(arrayOpenAi.response.status, 200, arrayOpenAi.text);
  assert.match(arrayOpenAi.text, /上游流式响应返回错误/);
  assert.doesNotMatch(arrayOpenAi.text, /should-not-leak|127\.0\.0\.1/);

  upstreamMode = 'sse-error-nested';
  const nested = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...base, max_tokens: 100 },
  });
  assert.equal(nested.response.status, 200, nested.text);
  assert.match(nested.text, /boom/);
  assert.doesNotMatch(nested.text, /should-not-leak|127\.0\.0\.1|"upstream"|"token"/);

  upstreamMode = 'sse-error-data-only';
  const dataOnly = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...base, max_tokens: 100 },
  });
  assert.equal(dataOnly.response.status, 200, dataOnly.text);
  assert.match(dataOnly.text, /data-only/);
  assert.doesNotMatch(dataOnly.text, /should-not-leak|127\.0\.0\.1/);
});

async function runOpenAiStreamErrorVariants(base: RequestBody) {
  upstreamMode = 'chat-sse-error-null-message';
  const nullMessage = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: base,
    slug: 'http-ai-openai',
  });
  assert.equal(nullMessage.response.status, 200, nullMessage.text);
  assert.doesNotMatch(nullMessage.text, /should-not-leak|127\.0\.0\.1|"token"/);

  upstreamMode = 'chat-sse-error-scalar-event';
  const scalar = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: base,
    slug: 'http-ai-openai',
  });
  assert.equal(scalar.response.status, 200, scalar.text);
  assert.match(scalar.text, /\[redacted\]/);
  assert.doesNotMatch(scalar.text, /should-not-leak|127\.0\.0\.1/);
}

test('HTTP 网关：OpenAI 上游 event: error 帧与无 error 字段错误都完成脱敏', async () => {
  const base = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'chat-sse-error-event-only';
  const passthrough = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: base,
    slug: 'http-ai-openai',
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.match(passthrough.text, /event-only/);
  assert.doesNotMatch(passthrough.text, /should-not-leak|127\.0\.0\.1|"token"/);

  upstreamMode = 'chat-sse-error-type-only';
  const typeOnly = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: base,
    slug: 'http-ai-openai',
  });
  assert.equal(typeOnly.response.status, 200, typeOnly.text);
  assert.match(typeOnly.text, /type-only/);
  assert.doesNotMatch(typeOnly.text, /should-not-leak|127\.0\.0\.1|"upstream"/);
  await runOpenAiStreamErrorVariants(base);
  // Anthropic 入站 → OpenAI 上游：event: error 帧转成 Anthropic SSE 后仍要脱敏。
  upstreamMode = 'chat-sse-error-event-only';
  const anthropicInbound = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: { ...base, max_tokens: 100 },
    slug: 'http-ai-openai',
  });
  assert.equal(anthropicInbound.response.status, 200, anthropicInbound.text);
  assert.match(anthropicInbound.text, /event: error/);
  assert.doesNotMatch(anthropicInbound.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：OpenAI 入站转 Anthropic 上游时识别无 event/type 的 data-only 错误帧', async () => {
  upstreamMode = 'sse-error-data-only-error-field';
  const result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /data-only-error/);
  assert.match(result.text, /\[DONE\]/);
  assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1|"token"/);
});

test('HTTP 网关：error:null + 顶层 message 的错误体按 502 处理且不泄漏', async () => {
  upstreamMode = 'null-error-message';
  const anthropic = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(anthropic.response.status, 502, anthropic.text);
  assert.doesNotMatch(anthropic.text, /should-not-leak|127\.0\.0\.1/);

  upstreamMode = 'chat-null-error-message';
  const openai = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
    },
    slug: 'http-ai-openai',
  });
  assert.equal(openai.response.status, 502, openai.text);
  assert.doesNotMatch(openai.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：正常 chunk 的 error:{} / {code:0} / {code:"0"} / {detail:0,false} 占位不会中断流', async () => {
  upstreamMode = 'chat-sse-placeholder-error';

  const passthrough = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
    slug: 'http-ai-openai',
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.match(passthrough.text, /"content":"A"/);
  assert.match(passthrough.text, /"content":"B"/);
  assert.match(passthrough.text, /"content":"C"/);
  assert.match(passthrough.text, /"content":"D"/);
  assert.match(passthrough.text, /"content":"E"/);
  assert.doesNotMatch(passthrough.text, /上游流式响应返回错误/);

  const converted = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
    slug: 'http-ai-openai',
  });
  assert.equal(converted.response.status, 200, converted.text);
  assert.match(converted.text, /"text":"A"/);
  assert.match(converted.text, /"text":"B"/);
  assert.match(converted.text, /"text":"C"/);
  assert.match(converted.text, /"text":"D"/);
  assert.match(converted.text, /"text":"E"/);
  assert.doesNotMatch(converted.text, /event: error/);
});

test('HTTP 网关：Anthropic 上游流式 chunk 中的 {code:0,detail:0/false} 占位不会中断流', async () => {
  upstreamMode = 'sse-success-placeholder-detail';

  const passthrough = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.match(passthrough.text, /"text":"ok"/);
  assert.doesNotMatch(passthrough.text, /event: error/);

  const converted = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(converted.response.status, 200, converted.text);
  assert.match(converted.text, /"content":"ok"/);
  assert.doesNotMatch(converted.text, /"error"/);
});

test('HTTP 网关：非流式成功响应中的 {code:0,detail:0/false} 占位不会误判为错误', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };

  upstreamMode = 'chat-success-placeholder-detail';
  let result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"content":"ok"/);
  result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"text":"ok"/);

  upstreamMode = 'success-placeholder-detail';
  result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"content":"ok"/);
  result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"text":"ok"/);
});

test('HTTP 网关：error:true 被当作错误并脱敏', async () => {
  upstreamMode = 'chat-sse-error-true';
  const passthrough = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
    slug: 'http-ai-openai',
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.match(passthrough.text, /"error":/);
  assert.doesNotMatch(passthrough.text, /should-not-leak|127\.0\.0\.1|"token"|"upstream"/);

  const converted = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
    slug: 'http-ai-openai',
  });
  assert.equal(converted.response.status, 200, converted.text);
  assert.match(converted.text, /event: error/);
  assert.doesNotMatch(converted.text, /should-not-leak|127\.0\.0\.1|"token"|"upstream"/);
});

test('HTTP 网关：非 JSON 或空 data 的 event: error 不会被当成正常结束', async () => {
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  for (const mode of ['chat-sse-error-plain', 'chat-sse-error-empty', 'chat-sse-error-done']) {
    upstreamMode = mode;
    const passthrough = await gateway('/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: openaiBody,
      slug: 'http-ai-openai',
    });
    assert.equal(passthrough.response.status, 200, passthrough.text);
    assert.match(passthrough.text, /"error":/);
    assert.match(passthrough.text, /\[DONE\]/);
    assert.doesNotMatch(passthrough.text, /plain boom|should-not-leak/);

    const converted = await gateway('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: anthropicBody,
      slug: 'http-ai-openai',
    });
    assert.equal(converted.response.status, 200, converted.text);
    assert.match(converted.text, /event: error/);
    assert.doesNotMatch(converted.text, /plain boom|should-not-leak/);
  }

  for (const mode of ['sse-error-plain-event', 'sse-error-empty-event']) {
    upstreamMode = mode;
    const converted = await gateway('/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: openaiBody,
    });
    assert.equal(converted.response.status, 200, converted.text);
    assert.match(converted.text, /"error":/);
    assert.match(converted.text, /\[DONE\]/);
    assert.doesNotMatch(converted.text, /plain boom|should-not-leak/);
  }
});

test('HTTP 网关：Anthropic 透传拦截无 event 行标量/数组与大小写错误事件', async () => {
  const body = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  for (const mode of [
    'sse-error-data-only-raw',
    'sse-error-data-only-array',
    'sse-error-data-only-object',
  ]) {
    upstreamMode = mode;
    const result = await gateway('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body,
    });
    assert.equal(result.response.status, 200, `${mode}: ${result.text}`);
    assert.match(result.text, /上游流式响应返回错误/);
    assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1/);
  }

  upstreamMode = 'sse-error-event-mixed-case';
  const mixed = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(mixed.response.status, 200, mixed.text);
  assert.match(mixed.text, /mixed-case/);
  assert.doesNotMatch(mixed.text, /should-not-leak|127\.0\.0\.1|"token"/);
});

test('HTTP 网关：带 type/event 行的 error:null + message 按错误脱敏', async () => {
  upstreamMode = 'sse-placeholder-error-message-typed';

  const anthropic = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(anthropic.response.status, 200, anthropic.text);
  assert.match(anthropic.text, /event: error/);
  assert.match(anthropic.text, /placeholder-typed/);
  assert.doesNotMatch(anthropic.text, /should-not-leak|127\.0\.0\.1|"token"/);

  const openai = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(openai.response.status, 200, openai.text);
  assert.match(openai.text, /"error":/);
  assert.match(openai.text, /placeholder-typed/);
  assert.doesNotMatch(openai.text, /should-not-leak|127\.0\.0\.1|"token"/);
});

test('HTTP 网关：无 data 行的未知文本不会原样回显', async () => {
  upstreamMode = 'sse-unknown-text-secret';
  const result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /event: error/);
  assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：非流式成功响应附带 error:null + message 不会被误判为 502', async () => {
  upstreamMode = 'success-null-error-message';
  const body = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };

  const anthropic = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(anthropic.response.status, 200, anthropic.text);
  assert.match(anthropic.text, /hello/);
  assert.doesNotMatch(anthropic.text, /AI 上游返回错误响应/);

  const openai = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(openai.response.status, 200, openai.text);
  assert.match(openai.text, /hello/);
});

test('HTTP 网关：event 名与非法 data 不会原样回显', async () => {
  upstreamMode = 'sse-event-line-and-illegal-data';
  const result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(result.response.status, 200, result.text);
  // 数组与纯文本 data 两块降级为错误；具名事件 + [DONE] 与其他流式路径
  // 一致，按结束标记重建（丢弃夹带的未知行），不再计为错误。
  assert.ok((result.text.match(/event: error/g) || []).length >= 2, result.text);
  assert.match(result.text, /event: message_start\ndata: \[DONE\]/);
  assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1/);
});

async function assertStreamTypeRealErrorCases(
  anthropicBody: RequestBody,
  openaiBody: RequestBody,
  assertSafe502: (result: GatewayResult, label: string) => void,
) {
  // 客户端请求流式、上游忽略 stream 返回普通 JSON：四条路径都要返回 502。
  const streamCases: Array<[string, string, RequestBody, string]> = [
    ['success-type-real-error', '/v1/messages', anthropicBody, 'http-ai'],
    ['success-type-real-error', '/v1/chat/completions', openaiBody, 'http-ai'],
    ['chat-success-type-real-error', '/v1/chat/completions', openaiBody, 'http-ai-openai'],
    ['chat-success-type-real-error', '/v1/messages', anthropicBody, 'http-ai-openai'],
  ];
  for (const [mode, pathname, body, slug] of streamCases) {
    upstreamMode = mode;
    assertSafe502(
      await gateway(pathname, {
        method: 'POST',
        headers: { 'x-api-key': TOKEN },
        body: { ...body, stream: true },
        slug,
      }),
      `stream ${mode} ${pathname}`,
    );
  }
}

test('HTTP 网关：成功 type 附带真实 error 仍按 502 处理且不泄漏', async () => {
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
  };
  const assertSafe502 = (result: GatewayResult, label: string) => {
    assert.equal(result.response.status, 502, `${label}: ${result.text}`);
    assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1|boom/, label);
    assert.doesNotMatch(result.text, /should-not-show/, label);
  };

  // 非流式：Anthropic 上游的同协议透传与 OpenAI 入站转换。
  upstreamMode = 'success-type-real-error';
  for (const [pathname, body] of [
    ['/v1/messages', anthropicBody],
    ['/v1/chat/completions', openaiBody],
  ] as Array<[string, RequestBody]>) {
    assertSafe502(
      await gateway(pathname, {
        method: 'POST',
        headers: { 'x-api-key': TOKEN },
        body,
      }),
      `anthropic upstream ${pathname}`,
    );
  }

  // 非流式：OpenAI 上游的同协议透传与 Anthropic 入站转换。
  upstreamMode = 'chat-success-type-real-error';
  for (const [pathname, body] of [
    ['/v1/chat/completions', openaiBody],
    ['/v1/messages', anthropicBody],
  ] as Array<[string, RequestBody]>) {
    assertSafe502(
      await gateway(pathname, {
        method: 'POST',
        headers: { 'x-api-key': TOKEN },
        body,
        slug: 'http-ai-openai',
      }),
      `openai upstream ${pathname}`,
    );
  }
  await assertStreamTypeRealErrorCases(anthropicBody, openaiBody, assertSafe502);
});

test('HTTP 网关：OpenAI 上游成功响应附带 error:null + message 不会被误判为 502', async () => {
  upstreamMode = 'chat-success-null-error-message';
  for (const [pathname, body] of [
    [
      '/v1/chat/completions',
      { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
    ],
    [
      '/v1/messages',
      {
        model: 'client-model',
        max_tokens: 100,
        messages: [{ role: 'user', content: 'hello' }],
      },
    ],
  ] as Array<[string, RequestBody]>) {
    const result = await gateway(pathname, {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body,
      slug: 'http-ai-openai',
    });
    assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
    assert.match(result.text, /hello/, pathname);
  }
});

test('HTTP 网关：OpenAI 入站 + Anthropic 上游的 data-only 未知帧降级为错误', async () => {
  for (const mode of [
    'sse-error-data-only-raw',
    'sse-error-data-only-array',
    'sse-error-data-only-object',
  ]) {
    upstreamMode = mode;
    const result = await gateway('/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: {
        model: 'client-model',
        messages: [{ role: 'user', content: 'hello' }],
        stream: true,
      },
    });
    assert.equal(result.response.status, 200, `${mode}: ${result.text}`);
    assert.match(result.text, /"error"/, mode);
    assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1/, mode);
  }
});

test('HTTP 网关：OpenAI 具名事件的非对象/非 JSON data 不会静默成功', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  for (const mode of ['chat-sse-named-nonobject-data', 'chat-sse-named-nonjson']) {
    upstreamMode = mode;
    const passthrough = await gateway('/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: openaiBody,
      slug: 'http-ai-openai',
    });
    assert.equal(passthrough.response.status, 200, `${mode}: ${passthrough.text}`);
    assert.match(passthrough.text, /"error"/, mode);
    assert.match(passthrough.text, /data: \[DONE\]/, mode);
    assert.doesNotMatch(passthrough.text, /should-not-leak|127\.0\.0\.1/, mode);

    const converted = await gateway('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body: anthropicBody,
      slug: 'http-ai-openai',
    });
    assert.equal(converted.response.status, 200, `${mode}: ${converted.text}`);
    assert.match(converted.text, /event: error/, mode);
    assert.doesNotMatch(converted.text, /should-not-leak|127\.0\.0\.1/, mode);
  }
});

test('HTTP 网关：Anthropic 上游具名事件的非对象/非 JSON data 会降级', async () => {
  upstreamMode = 'sse-named-nonobject-data';
  const converted = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(converted.response.status, 200, converted.text);
  assert.match(converted.text, /"error"/);
  assert.doesNotMatch(converted.text, /should-not-leak|127\.0\.0\.1/);

  const passthrough = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.match(passthrough.text, /event: error/);
  assert.doesNotMatch(passthrough.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：只有 [DONE] 的空流不会被误判为错误', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'chat-sse-done-only';
  let result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.doesNotMatch(result.text, /"error"/);
  assert.match(result.text, /data: \[DONE\]/);

  result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.doesNotMatch(result.text, /event: error/);
  assert.match(result.text, /message_stop/);

  upstreamMode = 'sse-done-only';
  result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.doesNotMatch(result.text, /"error"/);
  assert.match(result.text, /data: \[DONE\]/);
});

test('HTTP 网关：data: ping 心跳不会截断正常流', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  // OpenAI 上游：Anthropic→OpenAI 转换与 OpenAI 透传两条路径。
  upstreamMode = 'chat-sse-keepalive-ping';
  for (const [pathname, body] of [
    ['/v1/messages', anthropicBody],
    ['/v1/chat/completions', openaiBody],
  ] as Array<[string, RequestBody]>) {
    const result = await gateway(pathname, {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body,
      slug: 'http-ai-openai',
    });
    assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
    assert.match(result.text, /first/, pathname);
    assert.match(result.text, /second/, pathname);
    assert.doesNotMatch(result.text, /"error"|event: error/, pathname);
  }

  // Anthropic 上游：原始透传与 Anthropic→OpenAI 转换两条路径。
  upstreamMode = 'sse-keepalive-ping';
  for (const [pathname, body] of [
    ['/v1/messages', anthropicBody],
    ['/v1/chat/completions', openaiBody],
  ] as Array<[string, RequestBody]>) {
    const result = await gateway(pathname, {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body,
    });
    assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
    assert.match(result.text, /hello/, pathname);
    assert.doesNotMatch(result.text, /"error"|event: error/, pathname);
  }
});

test('HTTP 网关：尾部具名事件 + [DONE] 缺少结尾空行时正常结束', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'chat-sse-named-done-no-blank';
  let result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"content":"ok"/);
  assert.doesNotMatch(result.text, /"error"/);
  assert.match(result.text, /data: \[DONE\]/);

  result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
    slug: 'http-ai-openai',
  });
  assert.equal(result.response.status, 200, result.text);
  assert.doesNotMatch(result.text, /event: error/);
  assert.match(result.text, /message_stop/);

  upstreamMode = 'sse-named-done-no-blank';
  result = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"text":"hi"/);
  assert.doesNotMatch(result.text, /event: error/);
  assert.match(result.text, /data: \[DONE\]/);

  result = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.text, /"content":"hi"/);
  assert.doesNotMatch(result.text, /"error"/);
  assert.match(result.text, /data: \[DONE\]/);
});

test('HTTP 网关：误标为 SSE 的 JSON 错误体不会静默成空成功', async () => {
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'chat-sse-mislabeled-json';
  for (const [pathname, body, slug] of [
    ['/v1/chat/completions', openaiBody, 'http-ai-openai'],
    ['/v1/messages', anthropicBody, 'http-ai-openai'],
  ] as Array<[string, RequestBody, string]>) {
    const result = await gateway(pathname, {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      body,
      slug,
    });
    assert.equal(result.response.status, 200, `${pathname}: ${result.text}`);
    assert.match(result.text, /"error"|event: error/, pathname);
    assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1/, pathname);
  }

  upstreamMode = 'sse-mislabeled-json';
  const anthropicPassthrough = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: anthropicBody,
  });
  assert.equal(anthropicPassthrough.response.status, 200, anthropicPassthrough.text);
  assert.match(anthropicPassthrough.text, /event: error/);
  assert.doesNotMatch(anthropicPassthrough.text, /should-not-leak|127\.0\.0\.1/);

  const anthropicConverted = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: openaiBody,
  });
  assert.equal(anthropicConverted.response.status, 200, anthropicConverted.text);
  assert.match(anthropicConverted.text, /"error"/);
  assert.doesNotMatch(anthropicConverted.text, /should-not-leak|127\.0\.0\.1/);
});

test('HTTP 网关：HTTP 200 的 object:"error" 与对象 message 错误体返回 502', async () => {
  const anthropicBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const openaiBody = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
  };
  const assertSafe502 = (result: GatewayResult, label: string) => {
    assert.equal(result.response.status, 502, `${label}: ${result.text}`);
    assert.doesNotMatch(result.text, /should-not-leak|127\.0\.0\.1|boom/, label);
  };

  for (const [mode, pathname, body, slug] of [
    ['object-error-200', '/v1/messages', anthropicBody, 'http-ai'],
    ['object-error-200', '/v1/chat/completions', openaiBody, 'http-ai'],
    ['chat-object-error-200', '/v1/chat/completions', openaiBody, 'http-ai-openai'],
    ['chat-object-error-200', '/v1/messages', anthropicBody, 'http-ai-openai'],
    ['null-error-nonstring-message', '/v1/messages', anthropicBody, 'http-ai'],
    ['null-error-nonstring-message', '/v1/chat/completions', openaiBody, 'http-ai'],
    ['chat-error-message-object', '/v1/chat/completions', openaiBody, 'http-ai-openai'],
    ['chat-error-message-object', '/v1/messages', anthropicBody, 'http-ai-openai'],
  ] as Array<[string, string, RequestBody, string]>) {
    upstreamMode = mode;
    assertSafe502(
      await gateway(pathname, {
        method: 'POST',
        headers: { 'x-api-key': TOKEN },
        body,
        slug,
      }),
      `${mode} ${pathname}`,
    );
  }
});

test('HTTP 网关：CR 行终止符的正常 SSE 透传，错误帧仍被脱敏', async () => {
  const body = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
    stream: true,
  };

  upstreamMode = 'sse-ok-cr';
  const normal = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(normal.response.status, 200, normal.text);
  assert.match(normal.text, /"text":"hi"/);
  assert.match(normal.text, /message_stop/);
  assert.doesNotMatch(normal.text, /event: error/);

  upstreamMode = 'sse-error-cr-only';
  const error = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body,
  });
  assert.equal(error.response.status, 200, error.text);
  assert.match(error.text, /cr-only/);
  assert.doesNotMatch(error.text, /should-not-leak|127\.0\.0\.1|"token"/);
});

test('HTTP 网关：并发错误登录最多 6 个进入校验，其余直接 429', async () => {
  const ip = '198.51.100.201';
  const responses = await Promise.all(
    Array.from({ length: 10 }, () =>
      fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ username: 'httptest', password: 'wrong-password-123' }),
      }),
    ),
  );
  const statuses = responses.map((response) => response.status).sort();
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 401, 429, 429, 429, 429]);

  // 锁定期间即使密码正确也只能得到 429。
  const locked = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify({ username: 'httptest', password: 'http-test-password-123' }),
  });
  assert.equal(locked.status, 429);
});

test('HTTP 网关：访问日志按可信代理链记录右起第一个未受信任地址', async () => {
  // 使用本文件其他用例不会访问的路径，避免命中更早写入的同路径日志。
  const result = await gateway('/v1/models/ip-probe', {
    headers: {
      'x-access-token': TOKEN,
      'x-forwarded-for': '203.0.113.9, 192.0.2.1',
    },
  });
  assert.equal(result.response.status, 404, result.text);

  let item = null;
  for (let attempt = 0; attempt < 20 && !item; attempt += 1) {
    const listed = await api('/api/v1/logs/access?kind=ai&range=24h&pageSize=50');
    assert.equal(listed.response.status, 200, listed.text);
    item = (listed.json?.data || []).find(
      (entry: AccessLogRow) => entry.path === '/ai/http-ai/v1/models/ip-probe',
    );
    if (!item) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(item, '访问日志应记录网关请求');
  assert.equal(item.ip, '192.0.2.1');
  assert.ok(!JSON.stringify(item).includes(TOKEN));
});

/*
 * 保底开关的端到端证明。单元层测试都是直接 setSetting() 写库，绕过了生产上真正
 * 会走的那条路：设置页下拉框 → PUT /api/settings → updateSettings → 网关下一个请求。
 * 这条链路没被覆盖时，「改完之后 AI 调用不了了」的逃生开关本身可能是坏的，而没人会发现。
 * 放在文件末尾，因为它会改全局 DB 状态；结束时恢复 none 并验证默认行为回来了。
 */
async function runThinkingOverrideChecks(
  putOverride: (value: string) => Promise<{ aiThinkingOverride: string }>,
  post: (body: RequestBody) => Promise<GatewayResult>,
  largeBody: RequestBody,
  smallBody: RequestBody,
) {
  // 基线：不覆盖 → 预算足够大时不注入，保留上游默认推理。
  const before = await post(largeBody);
  assert.equal(before.response.status, 200, before.text);
  assert.equal(lastRequest().body.thinking, undefined, '默认下大预算不该注入');

  // always：大预算、客户端未显式提供 thinking 也注入 disabled。子进程是
  // AI_THINKING_MODE=off + 默认阈值 1024 起来的，4096 远高于阈值，所以这一步
  // 只可能来自 DB 覆盖生效——即翻动后不需要重启容器。
  assert.equal((await putOverride('always')).aiThinkingOverride, 'always');
  const forced = await post(largeBody);
  assert.equal(forced.response.status, 200, forced.text);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });

  // never：小预算（100 < 1024）也不注入，覆盖优先级高于阈值。
  assert.equal((await putOverride('never')).aiThinkingOverride, 'never');
  const small = await post(smallBody);
  assert.equal(small.response.status, 200, small.text);
  assert.equal(lastRequest().body.thinking, undefined, 'never 时小预算也不该注入');

  // 白名单外的值由契约 422 拒绝，并且不能把已有设置写坏（仍是 never）。
  const bogus = await api('/api/v1/settings', {
    method: 'PUT',
    body: { aiThinkingOverride: 'sometimes' },
  });
  assert.equal(bogus.response.status, 422, bogus.text);
  assert.equal(bogus.json.error.code, 'validation_failed');
  const afterBogus = await post(smallBody);
  assert.equal(afterBogus.response.status, 200, afterBogus.text);
  assert.equal(lastRequest().body.thinking, undefined, '非法值不该改变生效中的策略');

  // 客户端显式意图优先于紧急覆盖：always 也不能覆盖 adaptive。
  assert.equal((await putOverride('always')).aiThinkingOverride, 'always');
  const explicit = { type: 'adaptive' };
  const passthrough = await post({ ...largeBody, thinking: explicit });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.deepEqual(lastRequest().body.thinking, explicit, '客户端显式 thinking 不该被覆盖');
}

test('HTTP 管理端：thinking 紧急覆盖可单独翻动，网关立即生效且无需重启', async () => {
  upstreamMode = 'ok';
  const post = (body: RequestBody) =>
    gateway('/v1/messages', { method: 'POST', headers: { 'x-api-key': TOKEN }, body });
  const putOverride = async (value: string) => {
    // 只带 aiThinkingOverride，不带 aiBaseUrl / aiModel / aiApiKey：紧急情况下要能
    // 只翻这一个字段，不该被同一 payload 里其他设置的校验或半编辑状态拖累。
    const saved = await api('/api/v1/settings', {
      method: 'PUT',
      body: { aiThinkingOverride: value },
    });
    assert.equal(saved.response.status, 200, saved.text);
    return saved.json.data.settings;
  };

  const initial = await api('/api/v1/settings');
  assert.equal(initial.response.status, 200, initial.text);
  assert.equal(initial.json.data.settings.aiThinkingOverride, 'none');

  const largeBody = {
    model: 'client-model',
    max_tokens: 4096,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const smallBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };
  await runThinkingOverrideChecks(putOverride, post, largeBody, smallBody);
  // 恢复现场：回到 none 后，默认阈值行为完全回来（小预算注入、大预算不注入）。
  assert.equal((await putOverride('none')).aiThinkingOverride, 'none');
  const restoredSmall = await post(smallBody);
  assert.equal(restoredSmall.response.status, 200, restoredSmall.text);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });
  const restoredLarge = await post(largeBody);
  assert.equal(restoredLarge.response.status, 200, restoredLarge.text);
  assert.equal(lastRequest().body.thinking, undefined);
});

/*
 * 设置页「模式 / 阈值」两个新字段的端到端证明，与紧急覆盖同一套路：单元层直接
 * setSetting 写库，这里走设置页真正的路径——单字段 PUT /api/settings → updateSettings
 * → 网关下一个请求。子进程是 AI_THINKING_MODE=off + 无阈值 env（默认 1024）起来的，
 * 所以任何「DB 让行为偏离 off/1024」的现象都只能来自设置页保存的值，证明 DB 压过 env、
 * 且翻动后立即生效无需重启。放在文件末尾，因为它会改全局 DB 状态；结束时清空三个键并
 * 验证基线（小预算注入、大预算不注入）回来。
 */
async function createThinkingModeResources() {
  const mkResource = async (slug: string, thinkingPolicy: string) => {
    const created = await api('/api/v1/resources', {
      method: 'POST',
      body: {
        name: `HTTP Mock ${slug}`,
        slug,
        kind: 'ai_model',
        enabled: true,
        ai: {
          protocol: 'anthropic',
          baseUrl: `http://127.0.0.1:${mockPort}`,
          model: 'mock-model',
          models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
          auth: 'x-api-key',
          apiKey: UPSTREAM_KEY,
          thinkingPolicy,
        },
      },
    });
    assert.equal(created.response.status, 201, created.text);
    assert.equal(created.json.data.resource.ai.thinkingPolicy, thinkingPolicy);
    const agg = await api('/api/v1/aggregates', {
      method: 'POST',
      body: {
        name: `HTTP AI ${slug}`,
        slug: `agg-${slug}`,
        kind: 'ai',
        enabled: true,
        accessToken: TOKEN,
        config: aiPrimaryConfig([{ resourceId: created.json.data.resource.id }]),
      },
    });
    assert.equal(agg.response.status, 201, agg.text);
    return `agg-${slug}`;
  };
  const neverSlug = await mkResource('http-mock-never', 'never');
  const alwaysSlug = await mkResource('http-mock-always', 'always');
  return { neverSlug, alwaysSlug };
}

async function runThinkingModeChecksA(
  post: (body: RequestBody, slug?: string) => Promise<GatewayResult>,
  putSettings: (patch: RequestBody) => Promise<Record<string, string>>,
  largeBody: RequestBody,
  smallBody: RequestBody,
) {
  await runThinkingModeSwitchChecks(post, putSettings, smallBody);
  await runThinkingThresholdChecks(post, putSettings, largeBody, smallBody);
}

async function runThinkingModeSwitchChecks(
  post: (body: RequestBody, slug?: string) => Promise<GatewayResult>,
  putSettings: (patch: RequestBody) => Promise<Record<string, string>>,
  smallBody: RequestBody,
) {
  // 模式 passthrough：小预算也不注入（DB 压过 env=off）。
  assert.equal(
    (await putSettings({ aiThinkingMode: 'passthrough' })).aiThinkingMode,
    'passthrough',
  );
  const r = await post(smallBody);
  assert.equal(r.response.status, 200, r.text);
  assert.equal(lastRequest().body.thinking, undefined, 'passthrough 下小预算不该注入');
  // 模式翻回 off：小预算重新注入（证明可来回翻、立即生效、无需重启）。
  assert.equal((await putSettings({ aiThinkingMode: 'off' })).aiThinkingMode, 'off');
  await post(smallBody);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });
  // 白名单外的模式由契约 422 拒绝，且不写坏现有设置（仍是 off，小预算仍注入）。
  const badMode = await api('/api/v1/settings', {
    method: 'PUT',
    body: { aiThinkingMode: 'turbo' },
  });
  assert.equal(badMode.response.status, 422, badMode.text);
  await post(smallBody);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });
  // 清空模式（回落 env=off），改测阈值。
  assert.equal((await putSettings({ aiThinkingMode: '' })).aiThinkingMode, '');
}

async function runThinkingThresholdChecks(
  post: (body: RequestBody, slug?: string) => Promise<GatewayResult>,
  putSettings: (patch: RequestBody) => Promise<Record<string, string>>,
  largeBody: RequestBody,
  smallBody: RequestBody,
) {
  // 阈值 999999：大预算（4096 < 999999）也注入（DB 压过默认 1024）。
  assert.equal(
    (await putSettings({ aiThinkingMinMaxTokens: '999999' })).aiThinkingMinMaxTokens,
    '999999',
  );
  await post(largeBody);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' }, '大阈值下大预算应注入');
  // 非法阈值/超长数字串由契约 422 拒绝，不写坏现有设置（仍是 999999）。
  for (const value of ['abc', '99999999999999999999']) {
    const bad = await api('/api/v1/settings', {
      method: 'PUT',
      body: { aiThinkingMinMaxTokens: value },
    });
    assert.equal(bad.response.status, 422, bad.text);
  }
  const currentThreshold = await api('/api/v1/settings');
  assert.equal(currentThreshold.json.data.settings.aiThinkingMinMaxTokens, '999999');
  // 阈值 0：小预算也从不注入。
  assert.equal((await putSettings({ aiThinkingMinMaxTokens: '0' })).aiThinkingMinMaxTokens, '0');
  await post(smallBody);
  assert.equal(lastRequest().body.thinking, undefined, '阈值 0 下小预算不该注入');
  // 阈值 0 对 count_tokens 路径同样生效。
  const ct = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    body: largeBody,
  });
  assert.equal(ct.response.status, 200, ct.text);
  assert.equal(lastRequest().body.thinking, undefined, '阈值 0 下 count_tokens 也不该注入');
  // 清空阈值，改测优先级链。
  assert.equal((await putSettings({ aiThinkingMinMaxTokens: '' })).aiThinkingMinMaxTokens, '');
}

async function runThinkingModeChecksB(
  post: (body: RequestBody, slug?: string) => Promise<GatewayResult>,
  putSettings: (patch: RequestBody) => Promise<Record<string, string>>,
  largeBody: RequestBody,
  smallBody: RequestBody,
  neverSlug: string,
  alwaysSlug: string,
) {
  let r;
  // 紧急覆盖压过设置页阈值：阈值 999999 下 override=never → 大预算也不注入。
  await putSettings({ aiThinkingMinMaxTokens: '999999' });
  await putSettings({ aiThinkingOverride: 'never' });
  await post(largeBody);
  assert.equal(lastRequest().body.thinking, undefined, 'override=never 应压过 DB 阈值');
  await putSettings({ aiThinkingOverride: 'none' });

  // 每资源策略压过设置页阈值：阈值 999999（会令 auto 大预算注入）下 never 资源不注入。
  r = await post(largeBody, neverSlug);
  assert.equal(r.response.status, 200, r.text);
  assert.equal(lastRequest().body.thinking, undefined, 'per-resource never 应压过 DB 阈值');
  // auto 资源在同样阈值下应注入，佐证上一步的差异来自 per-resource 策略。
  await post(largeBody);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });
  await putSettings({ aiThinkingMinMaxTokens: '' });

  // 每资源策略压过设置页模式：模式 passthrough（会令 auto 不注入）下 always 资源仍注入。
  await putSettings({ aiThinkingMode: 'passthrough' });
  r = await post(largeBody, alwaysSlug);
  assert.equal(r.response.status, 200, r.text);
  assert.deepEqual(
    lastRequest().body.thinking,
    { type: 'disabled' },
    'per-resource always 应压过 DB passthrough',
  );
  // auto 资源在 passthrough 下不注入，佐证差异来自 per-resource 策略。
  await post(smallBody);
  assert.equal(lastRequest().body.thinking, undefined);
}

async function runThinkingModeSettingsTest() {
  upstreamMode = 'ok';
  const post = (body: RequestBody, slug = 'http-ai') =>
    gateway('/v1/messages', { method: 'POST', headers: { 'x-api-key': TOKEN }, body, slug });
  const putSettings = async (patch: RequestBody) => {
    // 只带要翻动的字段，不带 aiBaseUrl / aiModel / aiApiKey：设置页每个控件都应能
    // 单独保存生效，不被同一 payload 里其他字段的校验或半编辑状态拖累。
    const saved = await api('/api/v1/settings', { method: 'PUT', body: patch });
    assert.equal(saved.response.status, 200, saved.text);
    return saved.json.data.settings;
  };

  const largeBody = {
    model: 'client-model',
    max_tokens: 4096,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const smallBody = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hello' }],
  };

  // 起点：DB 三个键都未设置（回显空串），基线跟随 env=off + 默认阈值 1024。
  const initial = await api('/api/v1/settings');
  assert.equal(initial.response.status, 200, initial.text);
  assert.equal(initial.json.data.settings.aiThinkingOverride, 'none');
  assert.equal(initial.json.data.settings.aiThinkingMode, '');
  assert.equal(initial.json.data.settings.aiThinkingMinMaxTokens, '');
  let r = await post(largeBody);
  assert.equal(r.response.status, 200, r.text);
  assert.equal(lastRequest().body.thinking, undefined, '基线大预算不该注入');
  await post(smallBody);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' }, '基线小预算应注入');
  const { neverSlug, alwaysSlug } = await createThinkingModeResources();
  try {
    await runThinkingModeChecksA(post, putSettings, largeBody, smallBody);
    await runThinkingModeChecksB(post, putSettings, largeBody, smallBody, neverSlug, alwaysSlug);
  } finally {
    await putSettings({
      aiThinkingOverride: 'none',
      aiThinkingMode: '',
      aiThinkingMinMaxTokens: '',
    });
  }
  // 恢复现场：清空三个键后，基线阈值行为完全回来（小预算注入、大预算不注入）。
  r = await post(smallBody);
  assert.equal(r.response.status, 200, r.text);
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });
  r = await post(largeBody);
  assert.equal(r.response.status, 200, r.text);
  assert.equal(lastRequest().body.thinking, undefined);
}

test('HTTP 管理端：thinking 模式/阈值可单独翻动，DB 压过 env，紧急覆盖与每资源策略仍压过它', async () => {
  await runThinkingModeSettingsTest();
});

/*
 * 1.13.0 AI 日志改造的端到端证明：网关成功/失败请求都把消耗指标写进
 * access_logs 的新列（model/upstream_model/input_tokens/output_tokens/
 * is_stream/first_byte_ms）与 detail JSON（request_type/cache/error 三件套），
 * 管理端 /api/logs/access 可读取、可按模型与流式过滤，且日志任何字段都不含
 * 上游 API Key、访问令牌或上游错误体原文（安全红线）。
 * 放在文件末尾：会创建专用资源与聚合（路径前缀 /ai/http-ai-usage 全文件唯一），
 * 以便在共享的 access_logs 里精确定位本测试写入的行。
 */

/** 轮询管理端访问日志，直到出现符合路径与条件的行（有界队列批量落库，预算 ≥3 秒）。 */
async function findAccessRow(
  pathname: string,
  predicate: (entry: AccessLogRow) => boolean = () => true,
  attempts = 80,
): Promise<AccessLogRow | null> {
  for (let i = 0; i < attempts; i += 1) {
    const listed = await api('/api/v1/logs/access?kind=ai&range=24h&pageSize=50');
    assert.equal(listed.response.status, 200, listed.text);
    const row = (listed.json?.data || []).find(
      (entry: AccessLogRow) => entry.path === pathname && predicate(entry),
    );
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

/** 断言日志行（含 detail 序列化后）不含任何密钥、上游地址或上游错误体原文。 */
function assertNoSecrets(row: AccessLogRow) {
  const dump = JSON.stringify(row);
  assert.ok(!dump.includes(UPSTREAM_KEY), '访问日志不得含上游 API Key');
  assert.ok(!dump.includes(TOKEN), '访问日志不得含访问令牌');
  assert.ok(!dump.includes('sk-should-not-leak'), '访问日志不得含上游错误体原文');
  // 上游地址（带端口的完整 baseUrl）也不得出现；只查完整串，避免误伤
  // ip 字段里合法的客户端地址 127.0.0.1。
  assert.ok(!dump.includes(`http://127.0.0.1:${mockPort}`), '访问日志不得含上游地址');
}

async function runAiLogUsagePlainAndStream(
  resource: Awaited<ReturnType<typeof api>>,
  messagesPath: string,
  postMessages: (extra?: RequestBody) => Promise<GatewayResult>,
) {
  // ① 非流式成功：body.usage / body.model 直接落列。
  upstreamMode = 'ok';
  const plain = await postMessages();
  assert.equal(plain.response.status, 200, plain.text);
  const plainRow = await findAccessRow(messagesPath, (entry) => !entry.isStream);
  assert.ok(plainRow, '非流式成功请求应写入带指标的访问日志');
  assert.equal(plainRow.model, 'client-model');
  assert.equal(plainRow.upstreamModel, 'mock-model');
  assert.equal(plainRow.inputTokens, 5);
  assert.equal(plainRow.outputTokens, 1);
  assert.equal(plainRow.isStream, false);
  assert.ok(
    Number.isInteger(plainRow.firstByteMs) && plainRow.firstByteMs >= 0,
    `firstByteMs 应是非负整数，实际 ${plainRow.firstByteMs}`,
  );
  assert.equal(plainRow.status, 200);
  assert.equal(plainRow.detail.request_type, 'messages');
  // 网关生成的请求 ID 必须同时出现在响应头和访问日志里，客户端报错才能反查。
  assert.equal(
    plainRow.detail.request_id,
    plain.response.headers.get('request-id'),
    '访问日志 detail.request_id 应与响应 request-id 头一致',
  );
  const byRequestId = await api(
    `/api/v1/logs/access?kind=ai&range=24h&pageSize=50&q=${encodeURIComponent(plainRow.detail.request_id)}`,
  );
  assert.equal(byRequestId.response.status, 200, byRequestId.text);
  assert.ok(
    (byRequestId.json?.data || []).some((entry: AccessLogRow) => entry.id === plainRow.id),
    '访问日志应支持按请求 ID 搜索',
  );
  assert.equal(plainRow.detail.upstream_resource, 'HTTP Mock Usage');
  // 1.13.2 起 detail 记录稳定归属键，供资源卡片按 ID/slug 统计可用性。
  assert.equal(plainRow.detail.resource_id, resource.json.data.resource.id);
  assert.equal(plainRow.detail.resource_slug, 'http-mock-usage');
  assertNoSecrets(plainRow);

  // ② 流式成功：message_delta 两帧累计值，最后一帧生效（last-wins）；cache 进 detail。
  upstreamMode = 'sse-usage-last-wins';
  const streamed = await postMessages({ stream: true });
  assert.equal(streamed.response.status, 200, streamed.text);
  const streamRow = await findAccessRow(messagesPath, (entry) => entry.isStream);
  assert.ok(streamRow, '流式成功请求应写入带指标的访问日志');
  assert.equal(streamRow.model, 'client-model');
  assert.equal(streamRow.upstreamModel, 'mock-model');
  assert.equal(streamRow.inputTokens, 11);
  assert.equal(streamRow.outputTokens, 7, 'output_tokens 应取 message_delta 最后一帧');
  assert.equal(streamRow.isStream, true);
  assert.ok(streamRow.firstByteMs >= 0);
  assert.deepEqual(streamRow.detail.cache, { read_tokens: 7, creation_tokens: 2 });
  assert.equal(streamRow.detail.request_type, 'messages');
  assertNoSecrets(streamRow);
}

async function runAiLogUsageFiltersAndCount(messagesPath: string, countPath: string) {
  // ③ 查询过滤：model 精确匹配 + 只看流式。
  const filtered = await api(
    '/api/v1/logs/access?kind=ai&range=24h&pageSize=50&model=client-model&stream=true',
  );
  assert.equal(filtered.response.status, 200, filtered.text);
  const streamKeys = new Set(
    (filtered.json?.data || []).map((entry: AccessLogRow) => `${entry.path}|${entry.isStream}`),
  );
  assert.ok(streamKeys.has(`${messagesPath}|true`), 'stream=true 应命中流式行');
  assert.ok(!streamKeys.has(`${messagesPath}|false`), 'stream=true 不应命中非流式行');
  const noModel = await api(
    '/api/v1/logs/access?kind=ai&range=24h&pageSize=50&model=no-such-model',
  );
  assert.equal(noModel.response.status, 200, noModel.text);
  assert.equal(noModel.json.data.length, 0, '不存在的模型过滤应为空');

  // ④ count_tokens 成功转发：上游计数落 input_tokens 列，request_type 进 detail。
  upstreamMode = 'ok';
  const counted = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    slug: 'http-ai-usage',
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(counted.response.status, 200, counted.text);
  const countRow = await findAccessRow(countPath, (entry) => entry.inputTokens === 231);
  assert.ok(countRow, 'count_tokens 应写入访问日志');
  assert.equal(countRow.detail.request_type, 'count_tokens');
  assert.equal(countRow.outputTokens, 0);
  assert.equal(countRow.isStream, false);
  assert.equal(countRow.model, 'client-model');
  assertNoSecrets(countRow);

  // ⑤ count_tokens 本地估算回退：估算值不写 input_tokens 列（避免虚增总量），
  //    只标 no_usage_from_upstream。
  upstreamMode = 'count-invalid';
  const fallback = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    slug: 'http-ai-usage',
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(fallback.response.status, 200, fallback.text);
  const fallbackRow = await findAccessRow(
    countPath,
    (entry) => entry.detail?.no_usage_from_upstream === true,
  );
  assert.ok(fallbackRow, '本地估算回退也应写入访问日志');
  assert.equal(fallbackRow.inputTokens, 0, '本地估算值不应写进 token 列');
  assert.equal(fallbackRow.model, '');
  assertNoSecrets(fallbackRow);
}

async function runAiLogUsageErrors(
  messagesPath: string,
  postMessages: (extra?: RequestBody) => Promise<GatewayResult>,
) {
  // ⑥ 上游 200 错误体 → 502：error 三件套 code=0（拿不到上游状态码）。
  //    先测这个，后面的 500 会让资源进冷却，避免影响本请求真正打到上游。
  upstreamMode = 'ok-error';
  const bodyError = await postMessages();
  assert.equal(bodyError.response.status, 502, bodyError.text);
  const bodyRow = await findAccessRow(messagesPath, (entry) => entry.status === 502);
  assert.ok(bodyRow, '失败请求也应写入访问日志');
  assert.deepEqual(bodyRow.detail.error, {
    type: 'upstream_error',
    code: 0,
    status_code: 502,
  });
  assert.equal(bodyRow.inputTokens, 0);
  assertNoSecrets(bodyRow);

  // ⑦ 上游 400：客户端参数错误原样映射 400，code 记上游原始状态码。
  upstreamMode = 'bad-request';
  const rejected = await postMessages();
  assert.equal(rejected.response.status, 400, rejected.text);
  const badRow = await findAccessRow(messagesPath, (entry) => entry.status === 400);
  assert.ok(badRow, '上游 400 应写入访问日志');
  assert.deepEqual(badRow.detail.error, {
    type: 'upstream_error',
    code: 400,
    status_code: 400,
  });
  assertNoSecrets(badRow);

  // ⑧ 上游 500：网关映射 502，但 code 保留上游原始 500（排障时区分错误来源）。
  upstreamMode = 'upstream-500';
  const failed = await postMessages();
  assert.ok(failed.response.status >= 500, failed.text);
  const failRow = await findAccessRow(messagesPath, (entry) => entry.detail?.error?.code === 500);
  assert.ok(failRow, '上游 500 应写入访问日志');
  assert.ok(failRow.detail.error);
  assert.equal(failRow.detail.error.type, 'upstream_error');
  assert.equal(failRow.detail.error.status_code, failed.response.status);
  assertNoSecrets(failRow);
}

test('HTTP 网关：AI 日志记录消耗指标与 error 三件套且不泄漏密钥', async () => {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Mock Usage',
      slug: 'http-mock-usage',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: 'x-api-key',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'HTTP AI Usage',
      slug: 'http-ai-usage',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId: resource.json.data.resource.id }]),
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  const messagesPath = '/ai/http-ai-usage/v1/messages';
  const countPath = '/ai/http-ai-usage/v1/messages/count_tokens';
  const postMessages = (extra = {}) =>
    gateway('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      slug: 'http-ai-usage',
      body: {
        model: 'client-model',
        max_tokens: 100,
        messages: [{ role: 'user', content: 'hello' }],
        ...extra,
      },
    });
  await runAiLogUsagePlainAndStream(resource, messagesPath, postMessages);
  await runAiLogUsageFiltersAndCount(messagesPath, countPath);
  await runAiLogUsageErrors(messagesPath, postMessages);
});

async function runAvailabilityRecordedCall(resourceId: number) {
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'HTTP AI Availability',
      slug: 'http-ai-availability',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId }]),
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);

  const messagesPath = '/ai/http-ai-availability/v1/messages';
  const called = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    slug: 'http-ai-availability',
    body: {
      model: 'client-model',
      max_tokens: 50,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(called.response.status, 200, called.text);

  const row = await findAccessRow(messagesPath);
  assert.ok(row, '成功请求应写入访问日志');
  assert.equal(row.detail.resource_id, resourceId);
  assert.equal(row.detail.resource_slug, 'http-mock-availability');

  // 落库走进程内有界队列：这里靠延长轮询等待批量落库（最多约 1 秒）。
  const result = await api(`/api/v1/resources/${resourceId}/availability?range=7d&tzMinutes=480`);
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.json.data.range, '7d');
  assert.equal(result.json.data.buckets.length, 7);
  assert.equal(result.json.data.totals.requests, 1);
  assert.equal(result.json.data.totals.ok, 1);
  assert.equal(result.json.data.totals.fail, 0);
  assert.equal(result.json.data.totals.availability, 1);
  assert.equal(result.json.data.current.availability, 1, '刚发生的调用应计入最近一小时');
  assert.ok(result.json.data.totals.avgFirstByteMs >= 0);
  assert.equal(typeof result.json.data.buckets[0].label, 'string');
  await assertAvailabilityModelFilter(resourceId);
}

/* 按对外名（映射）过滤：query 参数透传到 totals/current/buckets，响应回显选中值。 */
async function assertAvailabilityModelFilter(resourceId: number) {
  const filtered = await api(
    `/api/v1/resources/${resourceId}/availability?range=7d&tzMinutes=480&model=client-model`,
  );
  assert.equal(filtered.response.status, 200, filtered.text);
  assert.equal(filtered.json.data.model, 'client-model');
  assert.equal(filtered.json.data.totals.requests, 1);
  assert.equal(filtered.json.data.totals.availability, 1);
  assert.equal(filtered.json.data.current.requests, 1);

  const other = await api(
    `/api/v1/resources/${resourceId}/availability?range=7d&tzMinutes=480&model=not-called-model`,
  );
  assert.equal(other.response.status, 200, other.text);
  assert.equal(other.json.data.model, 'not-called-model');
  assert.equal(other.json.data.totals.requests, 0);
  assert.equal(other.json.data.current.requests, 0);
}

test('HTTP 管理端：模型可用性接口鉴权、404 与按资源归属返回当前/历史数据', async () => {
  // 未带会话：401，且不返回任何统计内容。
  const anonymous = await fetch(`${base}/api/v1/resources/1/availability`);
  assert.equal(anonymous.status, 401);

  const raw = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Raw Availability',
      slug: 'http-raw-availability',
      kind: 'raw',
      enabled: true,
      content: 'payload',
    },
  });
  assert.equal(raw.response.status, 201, raw.text);
  const nonAi = await api(`/api/v1/resources/${raw.json.data.resource.id}/availability`);
  assert.equal(nonAi.response.status, 404, nonAi.text);

  const missing = await api('/api/v1/resources/999999/availability');
  assert.equal(missing.response.status, 404, missing.text);

  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Mock Availability',
      slug: 'http-mock-availability',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: 'x-api-key',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  const resourceId = resource.json.data.resource.id;

  // 新资源尚无调用：24 个桶、可用率为 null。
  const empty = await api(`/api/v1/resources/${resourceId}/availability?range=24h&tzMinutes=480`);
  assert.equal(empty.response.status, 200, empty.text);
  assert.equal(empty.json.data.resourceId, resourceId);
  assert.equal(empty.json.data.resourceName, 'HTTP Mock Availability');
  // 方案 B：默认选中模型取该资源有效目标的对外名（mappings 首位）。
  assert.equal(empty.json.data.model, 'client-model');
  assert.equal(empty.json.data.range, '24h');
  assert.equal(empty.json.data.buckets.length, 24);
  assert.equal(empty.json.data.totals.requests, 0);
  assert.equal(empty.json.data.totals.availability, null);
  await runAvailabilityRecordedCall(resourceId);
});

async function runOpenAiUsageLogChecks(
  chatPath: string,
  postChat: (extra?: RequestBody) => Promise<GatewayResult>,
) {
  // ① 非流式：prompt/completion_tokens 映射 input/output，prompt_tokens_details
  //    的 cached_tokens 进 detail.cache；upstream_model 是实际发往上游的模型名，
  //    上游响应体回显的模型名只进 detail.upstream_response_model。
  upstreamMode = 'chat-usage-ok';
  const plain = await postChat();
  assert.equal(plain.response.status, 200, plain.text);
  const plainRow = await findAccessRow(chatPath, (entry) => !entry.isStream);
  assert.ok(plainRow, 'OpenAI 非流式请求应写入访问日志');
  assert.equal(plainRow.model, 'client-model');
  assert.equal(plainRow.upstreamModel, 'mock-model', 'upstream_model = 实际发往上游的模型名');
  assert.equal(
    plainRow.detail.upstream_response_model,
    'gpt-mock-real',
    '上游响应体回显模型只进 detail',
  );
  assert.equal(plainRow.inputTokens, 42);
  assert.equal(plainRow.outputTokens, 8);
  assert.equal(plainRow.detail.request_type, 'chat_completions');
  assert.deepEqual(plainRow.detail.cache, { read_tokens: 4, creation_tokens: 0 });
  assertNoSecrets(plainRow);

  // ② 流式：usage 在倒数第二帧也能采到（逐帧 last-wins）。
  upstreamMode = 'chat-sse-usage-penultimate';
  const streamed = await postChat({ stream: true });
  assert.equal(streamed.response.status, 200, streamed.text);
  const streamRow = await findAccessRow(chatPath, (entry) => entry.isStream);
  assert.ok(streamRow, 'OpenAI 流式请求应写入访问日志');
  assert.equal(streamRow.inputTokens, 10);
  assert.equal(streamRow.outputTokens, 5);
  assert.equal(streamRow.isStream, true);
  assert.ok(streamRow.firstByteMs >= 0);
  assert.equal(streamRow.detail.request_type, 'chat_completions');
  assertNoSecrets(streamRow);
}

test('HTTP 网关：OpenAI 协议日志映射 usage 并采集上游实际模型', async () => {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Mock OpenAI Usage',
      slug: 'http-mock-openai-usage',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: 'bearer',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'HTTP AI OpenAI Usage',
      slug: 'http-ai-openai-usage',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId: resource.json.data.resource.id }]),
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);

  const chatPath = '/ai/http-ai-openai-usage/v1/chat/completions';
  const postChat = (extra = {}) =>
    gateway('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      slug: 'http-ai-openai-usage',
      body: {
        model: 'client-model',
        messages: [{ role: 'user', content: 'hello' }],
        ...extra,
      },
    });
  await runOpenAiUsageLogChecks(chatPath, postChat);
});

async function createXUsageResources() {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Mock XUsage',
      slug: 'http-mock-xusage',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: 'bearer',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'HTTP AI XUsage',
      slug: 'http-ai-xusage',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId: resource.json.data.resource.id }]),
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);

  const messagesPath = '/ai/http-ai-xusage/v1/messages';
  return messagesPath;
}

async function runXUsageNonStreamChecks() {
  // ② 非流式转换路径不注入（非流式上游本来就回 usage，不动语义）。
  upstreamMode = 'chat-usage-ok';
  const plain = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    slug: 'http-ai-xusage',
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(plain.response.status, 200, plain.text);
  assert.equal(lastRequest().body.stream_options, undefined, '非流式不该注入 stream_options');

  // ③ 对照组：OpenAI→OpenAI 透传是纯中继，客户端没要 include_usage 就不注入。
  upstreamMode = 'chat-sse-usage-penultimate';
  const passthrough = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}` },
    slug: 'http-ai-openai-usage',
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(passthrough.response.status, 200, passthrough.text);
  assert.equal(lastRequest().body.stream_options, undefined, '透传路径不该注入 include_usage');
}

test('HTTP 网关：Anthropic→OpenAI 流式转换主动请求 usage，透传路径不注入', async () => {
  const messagesPath = await createXUsageResources();
  // ① Anthropic 入站 → OpenAI 上游流式：主动注入 stream_options.include_usage，
  //    否则 OpenAI 上游默认不回 usage 帧，Anthropic 客户端要求的 message_delta
  //    usage 与日志 token 指标都采不到（1.13.0 协议审查 minor-1）。
  upstreamMode = 'chat-sse-usage-penultimate';
  const streamed = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    slug: 'http-ai-xusage',
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(streamed.response.status, 200, streamed.text);
  assert.equal(lastRequest().body.stream, true);
  assert.deepEqual(
    lastRequest().body.stream_options,
    { include_usage: true },
    '转换路径流式应注入 include_usage',
  );
  // usage 帧（choices:[]）被转换器内部消化：不泄漏 OpenAI 形状给 Anthropic 客户端。
  assert.ok(!streamed.text.includes('prompt_tokens'), 'OpenAI usage 帧不得透传给客户端');
  assert.ok(!streamed.text.includes('chat.completion.chunk'), 'OpenAI chunk 形状不得透传给客户端');
  // 注入后 usage 真能采到：倒数第二帧的 10/5 落列。
  const row = await findAccessRow(messagesPath, (entry) => entry.isStream);
  assert.ok(row, '转换路径流式请求应写入访问日志');
  assert.equal(row.inputTokens, 10, 'include_usage 注入后应采到 usage 帧');
  assert.equal(row.outputTokens, 5);
  assertNoSecrets(row);
  await runXUsageNonStreamChecks();
});

async function createObsResources() {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'HTTP Mock Obs',
      slug: 'http-mock-obs',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: 'x-api-key',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'HTTP AI Obs',
      slug: 'http-ai-obs',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId: resource.json.data.resource.id }]),
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);

  const messagesPath = '/ai/http-ai-obs/v1/messages';
  const countPath = '/ai/http-ai-obs/v1/messages/count_tokens';
  const postMessages = (extra = {}) =>
    gateway('/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': TOKEN },
      slug: 'http-ai-obs',
      body: {
        model: 'client-model',
        max_tokens: 100,
        messages: [{ role: 'user', content: 'hello' }],
        ...extra,
      },
    });
  return { messagesPath, countPath, postMessages };
}

async function runObsClientModelChecks(
  messagesPath: string,
  postMessages: (extra?: RequestBody) => Promise<GatewayResult>,
) {
  // ① messages 路径：client_model 记客户端原文（列 model 是映射后的
  //    mock-model，1.13.0 协议审查 minor-3 修订）；没带 safeguards → 不写键。
  upstreamMode = 'ok';
  const plain = await postMessages();
  assert.equal(plain.response.status, 200, plain.text);
  const plainRow = await findAccessRow(
    messagesPath,
    (entry) =>
      !entry.isStream && entry.status === 200 && entry.detail?.client_model === 'client-model',
  );
  assert.ok(plainRow, 'messages 请求应写入带 client_model 的访问日志');
  assert.equal(plainRow.model, 'client-model', '列 model 是命中 mapping');
  assert.equal(plainRow.detail.client_model, 'client-model');
  assert.ok(!('has_safeguards' in plainRow.detail), '无 safeguards 时不写键（缺键即无）');
  assertNoSecrets(plainRow);

  // ② 带 safeguards 字段：只写 has_safeguards=true，内容任何字段不落库
  //    （载荷可能含工具描述/计划摘要，属敏感正文，修订测试 c）。
  const guarded = await postMessages({
    safeguards: { mode: 'strict-marker', plan_summary: 'secret-plan-marker' },
  });
  assert.equal(guarded.response.status, 200, guarded.text);
  const guardRow = await findAccessRow(
    messagesPath,
    (entry) => entry.detail?.has_safeguards === true,
  );
  assert.ok(guardRow, '带 safeguards 的请求应标记 has_safeguards=true');
  const guardDump = JSON.stringify(guardRow);
  assert.ok(!guardDump.includes('strict-marker'), 'safeguards 内容不得落库');
  assert.ok(!guardDump.includes('secret-plan-marker'), 'safeguards 嵌套字段也不得落库');
  assert.ok(!guardDump.includes('plan_summary'), 'safeguards 键名不得落库');
  assertNoSecrets(guardRow);

  // ③ 超长 model 截断到 120（修订测试 d）：主备忽略名称，未知 model 仍 200
  //    （2026-11-29 语义），入站 client_model 观测字段仍必须落库并截断。
  const longModel = 'x'.repeat(121);
  const truncated = await postMessages({ model: longModel });
  assert.equal(truncated.response.status, 200, truncated.text);
  const truncRow = await findAccessRow(
    messagesPath,
    (entry) => entry.detail?.client_model?.length === 120,
  );
  assert.ok(truncRow, '121 字符 model 应写入访问日志');
  assert.equal(truncRow.detail.client_model, 'x'.repeat(120), 'client_model 应截断到 120');
  assertNoSecrets(truncRow);
  await runObsHostileClientModelCheck(messagesPath, postMessages);
}

/** 超长 + 控制字符：仍只按 trim 后 120 截断入库；列 model/upstream_model 不被客户端覆盖。 */
async function runObsHostileClientModelCheck(
  messagesPath: string,
  postMessages: (extra?: RequestBody) => Promise<GatewayResult>,
) {
  const hostileModel = `ctrl\u0000\u001b[31m${'y'.repeat(200)}`;
  const expectedClientModel = hostileModel.trim().slice(0, 120);
  const hostile = await postMessages({ model: hostileModel });
  assert.equal(hostile.response.status, 200, hostile.text);
  const ctrlRow = await findAccessRow(
    messagesPath,
    (entry) => entry.detail?.client_model === expectedClientModel,
  );
  assert.ok(ctrlRow, '含控制字符的超长 model 应写入截断后的 client_model');
  assert.ok(ctrlRow.detail.client_model);
  assert.equal(ctrlRow.detail.client_model.length, 120, 'client_model 只按 120 截断');
  // 方案 B：列 model 记命中目标（首个目标）的对外名，不被客户端名称覆盖。
  assert.equal(ctrlRow.model, 'client-model', '列 model 记命中目标的对外名，不被客户端名称覆盖');
  assert.equal(ctrlRow.upstreamModel, 'mock-model', 'upstream_model 不被客户端名称覆盖');
  assertNoSecrets(ctrlRow);
}

/** 主备忽略客户端 model 名称：未知名称仍按 targets[] 顺序命中首个目标。 */
async function runObsPrimaryUnknownNameCheck(
  messagesPath: string,
  postMessages: (extra?: RequestBody) => Promise<GatewayResult>,
) {
  upstreamMode = 'ok';
  const unknown = await postMessages({ model: 'not-in-any-mapping' });
  assert.equal(unknown.response.status, 200, unknown.text);
  const row = await findAccessRow(
    messagesPath,
    (entry) => entry.detail?.client_model === 'not-in-any-mapping',
  );
  assert.ok(row, '主备未知名称请求应写入访问日志');
  // 方案 B：列 model 取命中目标（首个目标）的对外名。
  assert.equal(row.model, 'client-model', '列 model 取命中目标的对外名');
  assert.equal(row.upstreamModel, 'mock-model');
  assertNoSecrets(row);
}

async function runObsCountAndChatChecks(countPath: string) {
  // ④ count_tokens 路径同样写 client_model。
  const counted = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    slug: 'http-ai-obs',
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(counted.response.status, 200, counted.text);
  const countRow = await findAccessRow(
    countPath,
    (entry) => entry.detail?.client_model === 'client-model',
  );
  assert.ok(countRow, 'count_tokens 请求应写入带 client_model 的访问日志');
  assert.equal(countRow.detail.request_type, 'count_tokens');
  assert.ok(!('has_safeguards' in countRow.detail));
  assertNoSecrets(countRow);

  // ⑤ chat_completions 路径也写 client_model（复用 OpenAI 日志测试的聚合；
  //    旧行没有该字段，predicate 不会误配）。
  upstreamMode = 'chat-usage-ok';
  const chat = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}` },
    slug: 'http-ai-openai-usage',
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(chat.response.status, 200, chat.text);
  const chatRow = await findAccessRow(
    '/ai/http-ai-openai-usage/v1/chat/completions',
    (entry) => !entry.isStream && entry.detail?.client_model === 'client-model',
  );
  assert.ok(chatRow, 'chat_completions 请求应写入带 client_model 的访问日志');
  assert.equal(chatRow.detail.request_type, 'chat_completions');
  assertNoSecrets(chatRow);
}

async function runObsHandlerErrorChecks(
  messagesPath: string,
  postMessages: (extra?: RequestBody) => Promise<GatewayResult>,
) {
  // ⑥ handler 校验 400（缺 max_tokens，不 throw 也不触发 reportUsage）：
  //    入站挂载保证失败路径也有 client_model（修订测试 a）。
  const invalid = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    slug: 'http-ai-obs',
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(invalid.response.status, 400, invalid.text);
  const invalidRow = await findAccessRow(
    messagesPath,
    (entry) => entry.status === 400 && entry.detail?.client_model === 'client-model',
  );
  assert.ok(invalidRow, 'handler 内 400 直接返回也应留下 client_model');
  assert.equal(invalidRow.detail.error, undefined, '校验 400 不走 recordGatewayError');

  // ⑦ Anthropic 透传路径中途错误帧：流正常结束不 throw，recordGatewayError 不
  //    触发，只能靠 detail.stream_error 布尔标记（错误报文原文不落库）。
  upstreamMode = 'sse-error-data-only-error-field';
  const errored = await postMessages({ stream: true });
  assert.equal(errored.response.status, 200, errored.text);
  const errRow = await findAccessRow(
    messagesPath,
    (entry) => entry.isStream && entry.detail?.stream_error === true,
  );
  assert.ok(errRow, '透传路径中途错误帧应打 detail.stream_error 标记');
  assert.equal(errRow.detail.error, undefined, '未 throw 的中途错误不该记 error 三件套');
  assert.equal(errRow.detail.client_model, 'client-model', '流式错误帧路径也保留入站字段');
  assertNoSecrets(errRow);
}

async function runObsFailureChecks(
  messagesPath: string,
  postMessages: (extra?: RequestBody) => Promise<GatewayResult>,
) {
  // ⑧ 上游全候选失败（500 → throw 路径，修订测试 b）：recordGatewayError 与
  //    入站 context 浅合并，client_model + has_safeguards 不丢。放 obs 聚合的
  //    最后一步：500 retryable 会让资源进冷却。
  upstreamMode = 'upstream-500';
  const failed = await postMessages({ safeguards: { mode: 'strict-marker' } });
  assert.ok(failed.response.status >= 500, failed.text);
  const failRow = await findAccessRow(
    messagesPath,
    (entry) => entry.detail?.error?.code === 500 && entry.detail?.client_model === 'client-model',
  );
  assert.ok(failRow, '上游 500 throw 路径应保留 client_model');
  assert.equal(failRow.detail.has_safeguards, true, 'throw 路径也应保留 has_safeguards');
  assert.ok(failRow.detail.error);
  assert.equal(failRow.detail.error.type, 'upstream_error');
  assertNoSecrets(failRow);

  // ⑨ OpenAI 透传路径同样打 stream_error（具名 event: error 帧）。
  upstreamMode = 'chat-sse-error-event-only';
  const chatErr = await gateway('/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}` },
    slug: 'http-ai-openai-usage',
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
      stream: true,
    },
  });
  assert.equal(chatErr.response.status, 200, chatErr.text);
  const chatErrRow = await findAccessRow(
    '/ai/http-ai-openai-usage/v1/chat/completions',
    (entry) => entry.isStream && entry.detail?.stream_error === true,
  );
  assert.ok(chatErrRow, 'OpenAI 透传路径中途错误帧也应打标');
  assertNoSecrets(chatErrRow);
}

test('HTTP 网关：detail 记录 client_model、has_safeguards 与中途错误帧打标', async () => {
  const { messagesPath, countPath, postMessages } = await createObsResources();
  await runObsClientModelChecks(messagesPath, postMessages);
  await runObsPrimaryUnknownNameCheck(messagesPath, postMessages);
  await runObsCountAndChatChecks(countPath);
  await runObsHandlerErrorChecks(messagesPath, postMessages);
  await runObsFailureChecks(messagesPath, postMessages);
});

/*
 * 日志保留期设置的端到端证明：单元层直接 setSetting 写库，这里走设置页真正的
 * 路径——PUT /api/settings → updateSettings → listAccessLogs/pruneLogs 读取。
 * 会改全局 DB 状态，放最后并在 finally 里清空恢复默认。
 */
test('HTTP 管理端：访问日志保留天数可设置（7-365），非法值 422 且不改旧值', async () => {
  const put = async (value: string) => {
    const saved = await api('/api/v1/settings', {
      method: 'PUT',
      body: { logRetentionDays: value },
    });
    assert.equal(saved.response.status, 200, saved.text);
    return saved.json.data.settings;
  };
  const current = async () => (await api('/api/v1/settings')).json.data.settings;
  try {
    assert.equal((await put('30')).logRetentionDays, '30');

    // 白名单外整单 422，且不写坏已有设置。
    for (const value of ['3', '400', 'abc', '30.5']) {
      const rejected = await api('/api/v1/settings', {
        method: 'PUT',
        body: { logRetentionDays: value },
      });
      assert.equal(rejected.response.status, 422, String(value));
      assert.equal(rejected.json.error.code, 'validation_failed');
      assert.equal((await current()).logRetentionDays, '30', `${value} 不应改动已保存值`);
    }

    // 边界值合法。
    assert.equal((await put('7')).logRetentionDays, '7');
    assert.equal((await put('365')).logRetentionDays, '365');

    // 空串清除设置。
    assert.equal((await put('')).logRetentionDays, '');
  } finally {
    await put('');
  }
});

test('HTTP 管理端：备案信息可设置、归一化、公开回显与清空', async () => {
  const put = async (body: RequestBody) => {
    const saved = await api('/api/v1/settings', { method: 'PUT', body });
    assert.equal(saved.response.status, 200, saved.text);
    return saved.json.data.settings;
  };
  const publicMe = async () => {
    // 不带 cookie，模拟登录页访客。
    const response = await fetch(`${base}/api/v1/auth/me`);
    assert.equal(response.status, 200);
    return (await response.json()).data;
  };
  try {
    const saved = await put({
      icpNumber: '  京ICP备12345678号-1  ',
      policeNumber: '京公网安备\n11010502030123号',
    });
    assert.equal(saved.icpNumber, '京ICP备12345678号-1', '首尾空白应去掉');
    assert.equal(saved.policeNumber, '京公网安备 11010502030123号', '换行应折叠为空格');

    const listed = await api('/api/v1/settings');
    assert.equal(listed.response.status, 200, listed.text);
    assert.equal(listed.json.data.settings.icpNumber, '京ICP备12345678号-1');

    const anonymous = await publicMe();
    assert.equal(anonymous.authenticated, false);
    assert.equal(anonymous.icpNumber, '京ICP备12345678号-1');
    assert.equal(anonymous.policeNumber, '京公网安备 11010502030123号');

    // 超长内容由契约 422 拒绝，不改动已保存值。
    const overlong = await api('/api/v1/settings', {
      method: 'PUT',
      body: { icpNumber: `京ICP备${'9'.repeat(80)}号` },
    });
    assert.equal(overlong.response.status, 422, overlong.text);
    assert.equal(
      (await api('/api/v1/settings')).json.data.settings.icpNumber,
      '京ICP备12345678号-1',
    );

    // 空串清除，登录页页脚随之不再展示。
    const cleared = await put({ icpNumber: '', policeNumber: '' });
    assert.equal(cleared.icpNumber, '');
    assert.equal(cleared.policeNumber, '');
    const afterClear = await publicMe();
    assert.equal(afterClear.icpNumber, '');
    assert.equal(afterClear.policeNumber, '');
  } finally {
    await put({ icpNumber: '', policeNumber: '' });
  }
});

test('HTTP 网关：/v1/responses 非流式直通并将响应 model 覆写为对外名', async () => {
  const result = await gateway('/v1/responses', {
    method: 'POST',
    slug: 'http-ai-responses',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'hello', stream: false },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.json.id, 'resp_mock');
  assert.equal(result.json.model, 'client-model');
  const upstream = lastRequest();
  assert.equal(upstream.url, '/v1/responses');
  assert.equal(upstream.headers.authorization, `Bearer ${UPSTREAM_KEY}`);
  assert.equal(upstream.body.model, 'resp-model');
  assert.equal(upstream.body.input, 'hello');
});

test('HTTP 网关：/v1/responses 流式转发 SSE 并将 response.model 覆写为对外名', async () => {
  upstreamMode = 'responses-sse';
  const result = await gateway('/v1/responses', {
    method: 'POST',
    slug: 'http-ai-responses',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'hi', stream: true },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.response.headers.get('content-type') || '', /text\/event-stream/);
  assert.match(result.text, /event: response\.created/);
  assert.match(result.text, /event: response\.completed/);
  assert.match(result.text, /"input_tokens":12/);
  assert.match(result.text, /"model":"client-model"/);
  assert.doesNotMatch(result.text, /resp-upstream-model/);
});

test('HTTP 网关：/v1/responses/compact 只在配置该端点时可用', async () => {
  const compact = await gateway('/v1/responses/compact', {
    method: 'POST',
    slug: 'http-ai-responses',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'compact please' },
  });
  assert.equal(compact.response.status, 200, compact.text);
  assert.equal(compact.json.id, 'resp_compact_mock');
  assert.equal(lastRequest().url, '/v1/responses/compact');

  const missing = await gateway('/v1/responses/compact', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'compact please' },
  });
  assert.equal(missing.response.status, 400, missing.text);
  assert.match(missing.json.error.message, /Responses Compact/);
});

test('HTTP 网关：模型没有对应 Responses 端点时返回明确 400', async () => {
  const result = await gateway('/v1/responses', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'hello' },
  });
  assert.equal(result.response.status, 400, result.text);
  assert.match(result.json.error.message, /未配置 OpenAI Responses 端点/);
  assert.equal(requests.length, 0);
});

test('HTTP 网关：/v1/responses 校验请求体并脱敏上游错误', async () => {
  const missingInput = await gateway('/v1/responses', {
    method: 'POST',
    slug: 'http-ai-responses',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'x' },
  });
  assert.equal(missingInput.response.status, 400, missingInput.text);
  assert.match(missingInput.json.error.message, /input/);

  upstreamMode = 'responses-error';
  const failed = await gateway('/v1/responses', {
    method: 'POST',
    slug: 'http-ai-responses',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'hello' },
  });
  assert.equal(failed.response.status, 400, failed.text);
  // 上游 400 的原始文案不回显给网关客户端，只保留脱敏后的通用提示。
  assert.match(failed.json.error.message, /上游拒绝/);
  assert.doesNotMatch(failed.text, /sk-should-not-leak/);
  assert.doesNotMatch(failed.text, /127\.0\.0\.1/);
});

test('HTTP 网关：/v1/models 返回 supported_endpoint_types', async () => {
  const models = await gateway('/v1/models', {
    headers: { 'x-api-key': TOKEN },
    slug: 'http-ai-responses',
  });
  assert.equal(models.response.status, 200, models.text);
  assert.deepEqual(models.json.data[0].supported_endpoint_types, [
    'openai-response',
    'openai-response-compact',
  ]);
});

test('HTTP 网关：代理共享密钥与客户端 XFF 不会转发给上游', async () => {
  const before = requests.length;
  const result = await gateway('/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': TOKEN,
      'x-subdeck-proxy-token': 'client-supplied-proxy-secret',
      'x-forwarded-for': '203.0.113.9, 192.0.2.1',
    },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(requests.length, before + 1);
  const headers = lastRequest().headers;
  // 上游请求头按白名单构造，代理密钥和客户端 XFF 都不应透传。
  assert.equal(headers['x-subdeck-proxy-token'], undefined);
  assert.equal(headers['x-forwarded-for'], undefined);
  assert.equal(headers['x-api-key'], UPSTREAM_KEY);
});

async function runLegacyAuthCreateCases() {
  // 契约内旧值（x-api-key/bearer）归一为 auto；空串与未知值由 schema 422 拒绝。
  for (const legacy of ['', 'foo']) {
    const rejected = await api('/api/v1/resources', {
      method: 'POST',
      body: {
        name: `鉴权拒绝 ${legacy || 'empty'}`,
        slug: `http-auth-reject-${legacy || 'empty'}-${Date.now().toString(36)}`,
        kind: 'ai_model',
        enabled: true,
        ai: {
          protocol: 'anthropic',
          baseUrl: 'https://api.example.com',
          model: 'auth-model',
          auth: legacy,
          apiKey: 'sk-http-legacy-auth',
        },
      },
    });
    assert.equal(rejected.response.status, 422, rejected.text);
    assert.equal(rejected.json.error.code, 'validation_failed');
  }
  const legacyCases = ['x-api-key', 'bearer'];
  for (const legacy of legacyCases) {
    const slug = `http-auth-${legacy.replace(/[^a-z0-9]/gi, 'x') || 'empty'}-${Date.now().toString(36)}`;
    const created = await api('/api/v1/resources', {
      method: 'POST',
      body: {
        name: `鉴权归一 ${legacy || 'empty'}`,
        slug,
        kind: 'ai_model',
        enabled: true,
        ai: {
          protocol: 'anthropic',
          baseUrl: 'https://api.example.com',
          model: 'auth-model',
          auth: legacy,
          apiKey: 'sk-http-legacy-auth',
        },
      },
    });
    assert.equal(created.response.status, 201, created.text);
    assert.equal(created.json.data.resource.ai.auth, 'auto', `auth=${JSON.stringify(legacy)}`);
    assert.equal(created.json.data.resource.ai.hasKey, true);
    assert.doesNotMatch(created.text, /未知的鉴权方式/);
  }
}

async function runAuthMissingCase() {
  // 不携带 auth 的新建默认 auto。
  const missing = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: '鉴权缺省',
      slug: 'http-auth-missing',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://api.example.com',
        model: 'auth-model',
        apiKey: 'sk-http-missing-auth',
      },
    },
  });
  assert.equal(missing.response.status, 201, missing.text);
  assert.equal(missing.json.data.resource.ai.auth, 'auto');
}

async function runAuthNoKeyCase() {
  // 新建 auto 且无 Key 仍是原有 400 文案，不因归一新增错误。
  const noKey = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: '鉴权无 Key',
      slug: 'http-auth-no-key',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://api.example.com',
        model: 'auth-model',
        auth: 'bearer',
      },
    },
  });
  assert.equal(noKey.response.status, 422, noKey.text);
  assert.equal(noKey.json.error.code, 'validation_failed');
  assert.ok(
    noKey.json.error.fieldErrors.some((item: { message: string }) => /API Key/.test(item.message)),
  );
  assert.doesNotMatch(noKey.text, /未知的鉴权方式/);
}

async function runAuthNoneCases() {
  // none 保持；编辑不带 auth 仍是 none；显式空字符串变为 auto。
  const none = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: '鉴权 none',
      slug: 'http-auth-none',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://api.example.com',
        model: 'none-model',
        auth: 'none',
      },
    },
  });
  assert.equal(none.response.status, 201, none.text);
  assert.equal(none.json.data.resource.ai.auth, 'none');

  const keepNone = await updateResource(none.json.data.resource.id, {
    ai: { model: 'none-model-2' },
  });
  assert.equal(keepNone.response.status, 200, keepNone.text);
  assert.equal(keepNone.json.data.resource.ai.auth, 'none');

  const clearNone = await updateResource(none.json.data.resource.id, {
    ai: { model: 'none-model-2', auth: 'auto', apiKey: 'sk-http-none-now-auto' },
  });
  assert.equal(clearNone.response.status, 200, clearNone.text);
  assert.equal(clearNone.json.data.resource.ai.auth, 'auto');
}

async function runLegacyAuthReadCase(childDb: Database) {
  // 直接写入旧值模拟旧库；读取 API 归一到 auto，且不回写数据库。
  const readLegacy = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: '旧库鉴权读取',
      slug: 'http-auth-read-legacy',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: 'auto',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(readLegacy.response.status, 201, readLegacy.text);
  const readLegacyId = readLegacy.json.data.resource.id;
  childDb.prepare('UPDATE resources SET ai_auth = ? WHERE id = ?').run('bearer', readLegacyId);
  const fetched = await api(`/api/v1/resources/${readLegacyId}`);
  assert.equal(fetched.response.status, 200, fetched.text);
  assert.equal(fetched.json.data.ai.auth, 'auto');
  const legacyAuthRow = childDb
    .prepare('SELECT ai_auth FROM resources WHERE id = ?')
    .get(readLegacyId);
  assert.ok(legacyAuthRow);
  assert.equal(legacyAuthRow.ai_auth, 'bearer', '读取归一不应回写数据库');
  return readLegacyId;
}

async function runLegacyAuthGatewayCase(childDb: Database, readLegacyId: number) {
  // 旧行进入网关时按实际端点协议发送（Anthropic → x-api-key）。
  const readAggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: '旧库鉴权聚合',
      slug: 'http-ai-auth-legacy',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId: readLegacyId }]),
    },
  });
  assert.equal(readAggregate.response.status, 201, readAggregate.text);
  const legacyCall = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    slug: 'http-ai-auth-legacy',
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(legacyCall.response.status, 200, legacyCall.text);
  const legacyUpstream = lastRequest();
  assert.equal(legacyUpstream.headers['x-api-key'], UPSTREAM_KEY);
  assert.equal(legacyUpstream.headers.authorization, undefined);
  // 验证完旧行行为后恢复，便于最后检查“通过 API 保存的值”集合。
  childDb.prepare('UPDATE resources SET ai_auth = ? WHERE id = ?').run('auto', readLegacyId);
}

async function runNoneWithKeyResourceCase(childDb: Database, readLegacyId: number) {
  // none 即使库中存在 Key 也不发送鉴权头。
  const noneCall = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: '免鉴权有 Key',
      slug: 'http-auth-none-with-key',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: 'none',
      },
    },
  });
  assert.equal(noneCall.response.status, 201, noneCall.text);
  // 直接把上一条资源的加密 Key 复制到 none 行，模拟“库里有 Key 但选择免鉴权”。
  childDb
    .prepare(
      `INSERT INTO ai_upstream_keys
         (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
       SELECT ?, name, key_cipher, key_prefix, enabled, weight, sort, created_at
         FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort ASC, id ASC LIMIT 1`,
    )
    .run(noneCall.json.data.resource.id, readLegacyId);
  return noneCall.json.data.resource.id;
}

async function runNoneAuthGatewayCase(noneResourceId: number) {
  const noneAggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: '免鉴权聚合',
      slug: 'http-ai-auth-none',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId: noneResourceId }]),
    },
  });
  assert.equal(noneAggregate.response.status, 201, noneAggregate.text);
  const noneGateway = await gateway('/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': TOKEN },
    slug: 'http-ai-auth-none',
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(noneGateway.response.status, 200, noneGateway.text);
  const noneUpstream = lastRequest();
  assert.equal(noneUpstream.headers['x-api-key'], undefined);
  assert.equal(noneUpstream.headers.authorization, undefined);
  assert.equal(noneGateway.text.includes(UPSTREAM_KEY), false);
}

function assertAuthValuesConverged(childDb: Database) {
  // 所有通过 API 保存的 AI 模型，库里只出现 auto / none。
  const rawAuths = childDb
    .prepare(`SELECT DISTINCT ai_auth FROM resources WHERE kind = 'ai_model'`)
    .all()
    .map((row) => row.ai_auth);
  for (const value of rawAuths) {
    assert.ok(value === 'auto' || value === 'none', `库中出现非收敛值：${value}`);
  }
}

async function runAuthNormalizationTest() {
  upstreamMode = 'ok';
  const dbPath = path.join(dataDir, 'subdeck.db');
  const childDb = new Database(dbPath);
  childDb.exec('PRAGMA busy_timeout = 5000;');
  try {
    await runLegacyAuthCreateCases();
    await runAuthMissingCase();
    await runAuthNoKeyCase();
    await runAuthNoneCases();
    const readLegacyId = await runLegacyAuthReadCase(childDb);
    await runLegacyAuthGatewayCase(childDb, readLegacyId);
    const noneResourceId = await runNoneWithKeyResourceCase(childDb, readLegacyId);
    await runNoneAuthGatewayCase(noneResourceId);
    assertAuthValuesConverged(childDb);
  } finally {
    childDb.close();
  }
}

test('HTTP 管理端：AI 鉴权方式保存与读取只出现 auto / none', async () => {
  await runAuthNormalizationTest();
});

/* ------------------------------------------------------------------ */
/* 常规策略（normal）                                                    */
/* ------------------------------------------------------------------ */

const normalHeaders = { 'x-api-key': TOKEN };
const normalOpenAiHeaders = { authorization: `Bearer ${TOKEN}` };
const normalAnthropicBody = (model = 'normal-model') => ({
  model,
  max_tokens: 32,
  messages: [{ role: 'user', content: 'hello' }],
});
const normalUpstreamUrls = () =>
  requests.filter((entry) => entry.url.startsWith('/normal/')).map((entry) => entry.url);

test('HTTP 常规策略：网关信息返回 regular，/v1/models 字段不变', async () => {
  const info = await gateway('', { slug: 'http-ai-normal-main', headers: normalHeaders });
  assert.equal(info.response.status, 200, info.text);
  assert.equal(info.json.mode, 'regular');
  assert.equal(Object.hasOwn(info.json, 'scene'), false, '旧 scene 不再出现在公开 info');
  assert.equal(Object.hasOwn(info.json, 'strategy'), false);
  assert.equal(Object.hasOwn(info.json, 'failover'), false);
  assert.equal(info.json.kind, 'ai');
  assert.deepEqual(info.json.targets.map((target: { name: string }) => target.name).sort(), [
    'normal-model',
    'normal-model',
    'other-model',
  ]);

  const models = await gateway('/v1/models', {
    slug: 'http-ai-normal-main',
    headers: normalHeaders,
  });
  assert.equal(models.response.status, 200, models.text);
  assert.deepEqual(models.json.data.map((item: { id: string }) => item.id).sort(), [
    'normal-model',
    'other-model',
  ]);
  for (const model of models.json.data) {
    assert.equal(Object.hasOwn(model, 'weight'), false, '/v1/models 不新增 weight 字段');
    assert.equal(Object.hasOwn(model, 'apiKey'), false);
  }

  const soloInfo = await gateway('', { slug: 'http-ai-normal-solo', headers: normalHeaders });
  assert.equal(soloInfo.json.mode, 'regular');
});

test('HTTP 常规策略：同名资源间故障转移，不跨模型名', async () => {
  const result = await gateway('/v1/messages', {
    slug: 'http-ai-normal-main',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody(),
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.json.type, 'message');
  assert.deepEqual(normalUpstreamUrls(), ['/normal/a/v1/messages', '/normal/b/v1/messages']);
  assert.ok(
    !normalUpstreamUrls().some((url) => url.includes('/normal/other/')),
    '不得跨模型名回退到 other-model',
  );
});

test('HTTP 常规策略：旧 failover=false 已忽略，仍会切到可服务的同名目标', async () => {
  requests.length = 0;
  const solo = await gateway('/v1/messages', {
    slug: 'http-ai-normal-solo',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody(),
  });
  assert.equal(solo.response.status, 200, solo.text);
  assert.deepEqual(normalUpstreamUrls(), ['/normal/b/v1/messages']);

  requests.length = 0;
  const nofail = await gateway('/v1/messages', {
    slug: 'http-ai-normal-nofail',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody(),
  });
  assert.equal(nofail.response.status, 200, nofail.text);
  assert.deepEqual(
    normalUpstreamUrls(),
    ['/normal/f/v1/messages', '/normal/b/v1/messages'],
    '旧 failover=false 不再限制切换',
  );
});

test('HTTP 常规策略：failover=false 先过滤入站端点，再取第一个同名资源', async () => {
  requests.length = 0;
  const converted = await gateway('/v1/messages', {
    slug: 'http-ai-normal-endpoint',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody(),
  });
  assert.equal(converted.response.status, 200, converted.text);
  assert.deepEqual(
    normalUpstreamUrls(),
    ['/normal/b/v1/messages'],
    '跳过只支持 Responses 的同名资源',
  );

  const anthropicMissing = await gateway('/v1/messages', {
    slug: 'http-ai-normal-resp',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody(),
  });
  assert.equal(anthropicMissing.response.status, 400, anthropicMissing.text);
  assert.equal(anthropicMissing.json.error.type, 'invalid_request_error');
  assert.match(anthropicMissing.json.error.message, /Anthropic Messages 端点/);

  const openaiMissing = await gateway('/v1/chat/completions', {
    slug: 'http-ai-normal-resp',
    method: 'POST',
    headers: normalOpenAiHeaders,
    body: { model: 'normal-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(openaiMissing.response.status, 400, openaiMissing.text);
  assert.equal(openaiMissing.json.error.type, 'invalid_request_error');
  assert.match(openaiMissing.json.error.message, /OpenAI Chat Completions 端点/);
});

test('HTTP 常规策略：无同名模型按三种入站协议返回 404，且不请求上游', async () => {
  requests.length = 0;
  const anthropic = await gateway('/v1/messages', {
    slug: 'http-ai-normal-main',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody('ghost-model'),
  });
  assert.equal(anthropic.response.status, 404, anthropic.text);
  assert.equal(anthropic.json.type, 'error');
  assert.equal(anthropic.json.error.type, 'not_found_error');
  assert.match(anthropic.json.error.message, /ghost-model/);
  assert.equal(Object.hasOwn(anthropic.json.error, 'code'), false, 'Anthropic 404 不带 code');

  for (const [pathname, body] of [
    ['/v1/chat/completions', { model: 'ghost-model', messages: [{ role: 'user', content: 'hi' }] }],
    ['/v1/responses', { model: 'ghost-model', input: 'hi' }],
    ['/v1/responses/compact', { model: 'ghost-model', input: 'hi' }],
  ] as Array<[string, RequestBody]>) {
    const result = await gateway(pathname, {
      slug: 'http-ai-normal-main',
      method: 'POST',
      headers: normalOpenAiHeaders,
      body,
    });
    assert.equal(result.response.status, 404, result.text);
    assert.equal(result.json.error.type, 'invalid_request_error');
    assert.equal(result.json.error.code, 'model_not_found');
    assert.equal(result.json.error.param, null);
    assert.match(result.json.error.message, /ghost-model/);
  }
  assert.deepEqual(normalUpstreamUrls(), [], '404 路径不得产生上游请求');
});

test('HTTP 常规策略：缺失 model 三种入站均 400', async () => {
  const anthropic = await gateway('/v1/messages', {
    slug: 'http-ai-normal-main',
    method: 'POST',
    headers: normalHeaders,
    body: { max_tokens: 32, messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(anthropic.response.status, 400, anthropic.text);
  assert.equal(anthropic.json.error.type, 'invalid_request_error');
  assert.equal(anthropic.json.error.message, 'model 必须是非空字符串');

  for (const [pathname, body] of [
    ['/v1/chat/completions', { messages: [{ role: 'user', content: 'hi' }] }],
    ['/v1/responses', { input: 'hi' }],
    ['/v1/responses/compact', { input: 'hi' }],
  ] as Array<[string, RequestBody]>) {
    const result = await gateway(pathname, {
      slug: 'http-ai-normal-main',
      method: 'POST',
      headers: normalOpenAiHeaders,
      body,
    });
    assert.equal(result.response.status, 400, result.text);
    assert.equal(result.json.error.message, 'model 必须是非空字符串');
    assert.equal(result.json.error.param, 'model');
    assert.equal(result.json.error.code, null);
  }
  assert.deepEqual(normalUpstreamUrls(), []);
});

test('HTTP 常规策略：同名资源全部停用返回 503，不跨模型名', async () => {
  requests.length = 0;
  const anthropic = await gateway('/v1/messages', {
    slug: 'http-ai-normal-down',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody(),
  });
  assert.equal(anthropic.response.status, 503, anthropic.text);
  assert.equal(anthropic.json.error.type, 'overloaded_error');
  assert.equal(anthropic.json.error.message, '模型「normal-model」当前没有可用上游');

  for (const [pathname, body] of [
    [
      '/v1/chat/completions',
      { model: 'normal-model', messages: [{ role: 'user', content: 'hi' }] },
    ],
    ['/v1/responses', { model: 'normal-model', input: 'hi' }],
    ['/v1/responses/compact', { model: 'normal-model', input: 'hi' }],
  ] as Array<[string, RequestBody]>) {
    const result = await gateway(pathname, {
      slug: 'http-ai-normal-down',
      method: 'POST',
      headers: normalOpenAiHeaders,
      body,
    });
    assert.equal(result.response.status, 503, result.text);
    assert.equal(result.json.error.type, 'server_error');
    assert.equal(result.json.error.code, null);
  }
  assert.deepEqual(normalUpstreamUrls(), [], '503 路径不得请求上游');
});

test('HTTP 常规策略：上游 400 直接返回，不切换同名资源', async () => {
  requests.length = 0;
  const result = await gateway('/v1/messages', {
    slug: 'http-ai-normal-bad',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody(),
  });
  assert.equal(result.response.status, 400, result.text);
  assert.deepEqual(normalUpstreamUrls(), ['/normal/bad/v1/messages'], '400 后不再尝试 B');
});

test('HTTP 常规策略：count_tokens 命中同名资源；无同名时返回本地估算', async () => {
  requests.length = 0;
  const counted = await gateway('/v1/messages/count_tokens', {
    slug: 'http-ai-normal-count',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody(),
  });
  assert.equal(counted.response.status, 200, counted.text);
  assert.equal(counted.json.input_tokens, 231);
  assert.equal(counted.response.headers.get('x-subdeck-token-estimate'), null);
  assert.deepEqual(normalUpstreamUrls(), ['/normal/c/v1/messages/count_tokens']);

  requests.length = 0;
  const estimated = await gateway('/v1/messages/count_tokens', {
    slug: 'http-ai-normal-main',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody('ghost-model'),
  });
  assert.equal(estimated.response.status, 200, estimated.text);
  assert.equal(estimated.response.headers.get('x-subdeck-token-estimate'), '1');
  assert.equal(typeof estimated.json.input_tokens, 'number');
  assert.deepEqual(normalUpstreamUrls(), [], 'count_tokens 不因 404 阻断、也不请求上游');
});

test('HTTP 常规策略：OpenAI Chat 与 Responses 入站正常路由', async () => {
  requests.length = 0;
  const chat = await gateway('/v1/chat/completions', {
    slug: 'http-ai-normal-oa',
    method: 'POST',
    headers: normalOpenAiHeaders,
    body: { model: 'normal-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(chat.response.status, 200, chat.text);
  assert.equal(chat.json.object, 'chat.completion');
  assert.deepEqual(normalUpstreamUrls(), ['/normal/oa/v1/chat/completions']);

  requests.length = 0;
  const responses = await gateway('/v1/responses', {
    slug: 'http-ai-normal-resp',
    method: 'POST',
    headers: normalOpenAiHeaders,
    body: { model: 'normal-model', input: 'hello' },
  });
  assert.equal(responses.response.status, 200, responses.text);
  assert.equal(responses.json.object, 'response');
  assert.deepEqual(normalUpstreamUrls(), ['/normal/resp/v1/responses']);

  requests.length = 0;
  const compact = await gateway('/v1/responses/compact', {
    slug: 'http-ai-normal-resp',
    method: 'POST',
    headers: normalOpenAiHeaders,
    body: { model: 'normal-model', input: 'hello' },
  });
  assert.equal(compact.response.status, 200, compact.text);
  assert.equal(compact.json.object, 'response.compaction');
  assert.deepEqual(normalUpstreamUrls(), ['/normal/resp/v1/responses/compact']);
});

test('HTTP 常规策略：访问日志记录 client_model，404 不写 upstream_model', async () => {
  const path = '/ai/http-ai-normal-main/v1/messages';
  const missing = await gateway('/v1/messages', {
    slug: 'http-ai-normal-main',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody('ghost-log-model'),
  });
  assert.equal(missing.response.status, 404, missing.text);
  const missingRow = await findAccessRow(
    path,
    (entry) => entry.status === 404 && entry.detail?.client_model === 'ghost-log-model',
  );
  assert.ok(missingRow, '404 路径应写入访问日志');
  assert.ok(!missingRow.upstreamModel, '404 不写 upstream_model');
  assertNoSecrets(missingRow);

  const success = await gateway('/v1/messages', {
    slug: 'http-ai-normal-main',
    method: 'POST',
    headers: normalHeaders,
    body: normalAnthropicBody(),
  });
  assert.equal(success.response.status, 200, success.text);
  const successRow = await findAccessRow(
    path,
    (entry) => entry.status === 200 && entry.detail?.client_model === 'normal-model',
  );
  assert.ok(successRow, '成功路径应写入访问日志');
  assert.equal(successRow.model, 'normal-model');
  assert.equal(successRow.upstreamModel, 'normal-model');
  assertNoSecrets(successRow);
});

/* ---- 直通响应 model 回写（2026-12-20）：客户端可见名恒为命中条目的对外名 ---- */

/** 从 SSE 文本里解析所有 JSON data 帧（跳过 [DONE] 与事件名行）。 */
function modelEchoFrames(text: string): Array<Record<string, unknown>> {
  const frames: Array<Record<string, unknown>> = [];
  for (const block of text.split('\n\n')) {
    const line = block.split('\n').find((item) => item.startsWith('data:'));
    if (!line) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    frames.push(JSON.parse(raw) as Record<string, unknown>);
  }
  return frames;
}

/** 从 SSE 文本里取第一个匹配事件块的 data JSON。 */
function modelEchoEventData<T>(text: string, eventName: string): T {
  const block = text.split('\n\n').find((item) => item.startsWith(`event: ${eventName}\n`));
  assert.ok(block, `缺少事件 ${eventName}`);
  const line = block.split('\n').find((item) => item.startsWith('data:'));
  assert.ok(line, `事件 ${eventName} 缺少 data 行`);
  return JSON.parse(line.slice(5).trim()) as T;
}

async function modelEchoRow(result: GatewayResult, pathname: string): Promise<AccessLogRow> {
  const requestId = result.response.headers.get('request-id');
  assert.ok(requestId, '缺少响应 request-id');
  const row = await findAccessRow(pathname, (entry) => entry.detail?.request_id === requestId);
  assert.ok(row, '应写入访问日志');
  return row;
}

test('网关响应模型名回写：/v1/chat/completions 非流式 OpenAI→OpenAI 覆写为对外名', async () => {
  upstreamMode = 'model-echo-chat-json';
  const result = await gateway('/v1/chat/completions', {
    method: 'POST',
    slug: 'http-ai-openai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.json.model, 'client-model');
  assert.deepEqual(result.json, {
    id: 'chatcmpl-me',
    object: 'chat.completion',
    model: 'client-model',
    choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
    usage: MODEL_ECHO_CHAT_USAGE,
  });
  assert.deepEqual(Object.keys(result.json), ['id', 'object', 'model', 'choices', 'usage']);
  assert.equal(lastRequest().body.model, 'mock-model', '请求侧仍发上游模型名');
  const row = await modelEchoRow(result, '/ai/http-ai-openai/v1/chat/completions');
  assert.equal(row.model, 'client-model');
  assert.equal(row.upstreamModel, 'mock-model');
  assert.equal(row.detail.upstream_response_model, MODEL_ECHO);
});

test('网关响应模型名回写：/v1/chat/completions 流式逐帧覆写 model，无 model 帧不新增', async () => {
  upstreamMode = 'model-echo-chat-sse';
  const result = await gateway('/v1/chat/completions', {
    method: 'POST',
    slug: 'http-ai-openai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', stream: true, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.ok(result.text.endsWith('data: [DONE]\n\n'), '保留 [DONE] 边界');
  const frames = modelEchoFrames(result.text);
  assert.equal(frames.length, 3);
  assert.equal(frames[0].model, 'client-model');
  assert.equal(frames[1].model, 'client-model');
  assert.deepEqual(frames[1].usage, MODEL_ECHO_CHAT_USAGE);
  assert.equal(Object.hasOwn(frames[2], 'model'), false, '上游无 model 的帧不新增字段');
  assert.equal(lastRequest().body.model, 'mock-model');
  const row = await modelEchoRow(result, '/ai/http-ai-openai/v1/chat/completions');
  assert.equal(row.model, 'client-model');
  assert.equal(row.upstreamModel, 'mock-model');
  assert.equal(row.detail.upstream_response_model, MODEL_ECHO);
});

test('网关响应模型名回写：/v1/messages 非流式 Anthropic→Anthropic 覆写为对外名', async () => {
  upstreamMode = 'model-echo-messages-json';
  const result = await gateway('/v1/messages', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', max_tokens: 16, messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.json.model, 'client-model');
  assert.equal(result.json.id, 'msg_me');
  assert.equal(result.json.type, 'message');
  assert.equal(result.json.stop_reason, 'end_turn');
  assert.deepEqual(result.json.content, [{ type: 'text', text: 'pong' }]);
  assert.deepEqual(result.json.usage, { input_tokens: 5, output_tokens: 1 });
  assert.equal(lastRequest().body.model, 'mock-model', '请求侧仍发上游模型名');
  const row = await modelEchoRow(result, '/ai/http-ai/v1/messages');
  assert.equal(row.model, 'client-model');
  assert.equal(row.upstreamModel, 'mock-model');
  assert.equal(row.detail.upstream_response_model, MODEL_ECHO);
});

test('网关响应模型名回写：/v1/messages 流式仅改 message_start 的 message.model，其余字节不变', async () => {
  upstreamMode = 'model-echo-messages-sse';
  const result = await gateway('/v1/messages', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 16,
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(
    result.text,
    sseBlocksText(replaceModelInBlocks(MODEL_ECHO_MESSAGES_BLOCKS, 'client-model')),
  );
  const row = await modelEchoRow(result, '/ai/http-ai/v1/messages');
  assert.equal(row.model, 'client-model');
  assert.equal(row.upstreamModel, 'mock-model');
  assert.equal(row.detail.upstream_response_model, MODEL_ECHO);
  assert.notEqual(row.detail.stream_error, true, 'model 改写不得打 stream_error');
});

test('网关响应模型名回写：message_start 无 message 字段时原样透传且不记错误', async () => {
  upstreamMode = 'model-echo-messages-sse-nomessage';
  const result = await gateway('/v1/messages', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 16,
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    },
  });
  assert.equal(result.response.status, 200, result.text);
  const expected = sseBlocksText([
    'event: message_start\ndata: {"type":"message_start"}',
    ...MODEL_ECHO_MESSAGES_BLOCKS.slice(1),
  ]);
  assert.equal(result.text, expected, '无 message/model 时整段原样透传');
  const row = await modelEchoRow(result, '/ai/http-ai/v1/messages');
  assert.notEqual(row.detail.stream_error, true, '解析不到 message 不得当作错误');
});

test('网关响应模型名回写：/v1/responses 非流式覆写 model 且键序不变', async () => {
  upstreamMode = 'model-echo-responses-json';
  const result = await gateway('/v1/responses', {
    method: 'POST',
    slug: 'http-ai-responses',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'hello', stream: false },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.json.model, 'client-model');
  assert.deepEqual(Object.keys(result.json), [
    'id',
    'object',
    'status',
    'model',
    'output',
    'usage',
  ]);
  assert.equal(result.json.id, 'resp_me');
  assert.equal(result.json.output[0].content[0].text, 'pong');
  assert.deepEqual(result.json.usage, { input_tokens: 5, output_tokens: 1, total_tokens: 6 });
  assert.equal(lastRequest().body.model, 'resp-model', '请求侧仍发上游模型名');
  const row = await modelEchoRow(result, '/ai/http-ai-responses/v1/responses');
  assert.equal(row.model, 'client-model');
  assert.equal(row.upstreamModel, 'resp-model');
  assert.equal(row.detail.upstream_response_model, MODEL_ECHO);
});

test('网关响应模型名回写：上游无 model 字段时不新增字段（三条链路非流式）', async () => {
  upstreamMode = 'model-echo-chat-no-model';
  const chat = await gateway('/v1/chat/completions', {
    method: 'POST',
    slug: 'http-ai-openai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(chat.response.status, 200, chat.text);
  assert.equal(Object.hasOwn(chat.json, 'model'), false, 'chat 不得新增 model');

  upstreamMode = 'model-echo-messages-no-model';
  const messages = await gateway('/v1/messages', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', max_tokens: 16, messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(messages.response.status, 200, messages.text);
  assert.equal(Object.hasOwn(messages.json, 'model'), false, 'messages 不得新增 model');

  upstreamMode = 'model-echo-responses-no-model';
  const responses = await gateway('/v1/responses', {
    method: 'POST',
    slug: 'http-ai-responses',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'hello', stream: false },
  });
  assert.equal(responses.response.status, 200, responses.text);
  assert.equal(Object.hasOwn(responses.json, 'model'), false, 'responses 不得新增 model');
});

test('网关响应模型名回写：上游 model 为 null / 空串时同样覆写为对外名', async () => {
  for (const mode of ['model-echo-chat-null-model', 'model-echo-chat-empty-model']) {
    upstreamMode = mode;
    const result = await gateway('/v1/chat/completions', {
      method: 'POST',
      slug: 'http-ai-openai',
      headers: { 'x-api-key': TOKEN },
      body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
    });
    assert.equal(result.response.status, 200, `${mode}: ${result.text}`);
    assert.equal(result.json.model, 'client-model', mode);
  }
});

test('网关响应模型名回写：/v1/responses 流式改写 response.model 事件，其余事件不变', async () => {
  upstreamMode = 'model-echo-responses-sse';
  const result = await gateway('/v1/responses', {
    method: 'POST',
    slug: 'http-ai-responses',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'hi', stream: true },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(
    result.text,
    sseBlocksText(replaceModelInBlocks(MODEL_ECHO_RESPONSES_BLOCKS, 'client-model')),
  );
  const blocks = result.text.split('\n\n').filter(Boolean);
  assert.equal(blocks[1], MODEL_ECHO_RESPONSES_BLOCKS[1], '无 response.model 的事件逐字节不变');
  const created = modelEchoEventData<{ response: { model: string } }>(
    result.text,
    'response.created',
  );
  assert.equal(created.response.model, 'client-model');
  const completed = modelEchoEventData<{ response: { model: string } }>(
    result.text,
    'response.completed',
  );
  assert.equal(completed.response.model, 'client-model');
  const row = await modelEchoRow(result, '/ai/http-ai-responses/v1/responses');
  assert.equal(row.model, 'client-model');
  assert.equal(row.upstreamModel, 'resp-model');
  assert.equal(row.detail.upstream_response_model, MODEL_ECHO);
  assert.notEqual(row.detail.stream_error, true);
});

test('网关响应模型名回写：上游忽略 stream=true 返回 JSON 时合成 SSE 同样覆写 model', async () => {
  upstreamMode = 'model-echo-chat-json';
  const chat = await gateway('/v1/chat/completions', {
    method: 'POST',
    slug: 'http-ai-openai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', stream: true, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(chat.response.status, 200, chat.text);
  assert.match(chat.response.headers.get('content-type') || '', /text\/event-stream/);
  const chatFrames = modelEchoFrames(chat.text);
  assert.ok(chatFrames.length >= 2, 'chat 合成 SSE 应有 chunk');
  for (const frame of chatFrames) assert.equal(frame.model, 'client-model');

  upstreamMode = 'model-echo-messages-json';
  const messages = await gateway('/v1/messages', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 16,
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    },
  });
  assert.equal(messages.response.status, 200, messages.text);
  const start = modelEchoEventData<{ message: { model: string } }>(messages.text, 'message_start');
  assert.equal(start.message.model, 'client-model');

  upstreamMode = 'model-echo-responses-json';
  const responses = await gateway('/v1/responses', {
    method: 'POST',
    slug: 'http-ai-responses',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'hi', stream: true },
  });
  assert.equal(responses.response.status, 200, responses.text);
  const completed = modelEchoEventData<{ response: { model: string } }>(
    responses.text,
    'response.completed',
  );
  assert.equal(completed.response.model, 'client-model');
});

test('网关响应模型名回写：合成 SSE 的上游 JSON 无 model 时合成帧仍为对外名', async () => {
  upstreamMode = 'model-echo-chat-no-model';
  const chat = await gateway('/v1/chat/completions', {
    method: 'POST',
    slug: 'http-ai-openai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', stream: true, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(chat.response.status, 200, chat.text);
  const chatFrames = modelEchoFrames(chat.text);
  assert.ok(chatFrames.length >= 2, 'chat 合成 SSE 应有 chunk');
  for (const frame of chatFrames) assert.equal(frame.model, 'client-model');

  upstreamMode = 'model-echo-messages-no-model';
  const messages = await gateway('/v1/messages', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 16,
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    },
  });
  assert.equal(messages.response.status, 200, messages.text);
  const start = modelEchoEventData<{ message: { model: string } }>(messages.text, 'message_start');
  assert.equal(start.message.model, 'client-model');
});

test('网关响应模型名回写：主备未知名称与故障转移到备目标时覆写值=日志 model', async () => {
  upstreamMode = 'model-echo-messages-json';
  const unknown = await gateway('/v1/messages', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'not-in-any-mapping',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'hi' }],
    },
  });
  assert.equal(unknown.response.status, 200, unknown.text);
  const unknownRow = await modelEchoRow(unknown, '/ai/http-ai/v1/messages');
  assert.equal(unknownRow.model, 'client-model', '主备未知名称取命中目标（首个目标）的对外名');
  assert.equal(unknown.json.model, unknownRow.model, '响应 model 与日志 model 一致');

  await createModelEchoResources();
  const failover = await gateway('/v1/messages', {
    method: 'POST',
    slug: 'http-ai-model-echo-failover',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'unknown-alias',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'hi' }],
    },
  });
  assert.equal(failover.response.status, 200, failover.text);
  const row = await modelEchoRow(failover, '/ai/http-ai-model-echo-failover/v1/messages');
  assert.equal(row.model, 'alias-ok', '故障转移后取备目标对外名');
  assert.equal(failover.json.model, 'alias-ok', '响应 model 与日志 model 一致');
  assert.equal(row.upstreamModel, 'failover-up');
  assert.equal(row.detail.upstream_response_model, 'normal-model');
  assert.deepEqual(
    requests.slice(-2).map((item) => item.url),
    ['/normal/f/v1/messages', '/normal/ok/v1/messages'],
  );
});

async function createModelEchoResources() {
  const make = async (slug: string, basePath: string, mappings: string[]) => {
    const created = await api('/api/v1/resources', {
      method: 'POST',
      body: {
        name: `Model Echo ${slug}`,
        slug,
        kind: 'ai_model',
        enabled: true,
        ai: {
          protocol: 'anthropic',
          baseUrl: `http://127.0.0.1:${mockPort}${basePath}`,
          model: 'failover-up',
          models: [{ model: 'failover-up', mappings, type: 'chat' }],
          auth: 'x-api-key',
          apiKey: UPSTREAM_KEY,
        },
      },
    });
    assert.equal(created.response.status, 201, created.text);
    return created.json.data.resource.id as number;
  };
  const failing = await make('model-echo-fail', '/normal/f', ['alias-fail']);
  const ok = await make('model-echo-ok', '/normal/ok', ['alias-ok']);
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'Model Echo Failover',
      slug: 'http-ai-model-echo-failover',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: {
        mode: 'primary_backup',
        targets: [
          {
            resourceId: failing,
            model: 'failover-up',
            type: 'chat',
            mapping: 'alias-fail',
            priority: 10,
            weight: 10,
          },
          {
            resourceId: ok,
            model: 'failover-up',
            type: 'chat',
            mapping: 'alias-ok',
            priority: 10,
            weight: 10,
          },
        ],
      },
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
}

test('网关响应模型名回写：未配置映射（上游回显与配置名相同）时响应与修复前一致', async () => {
  upstreamMode = 'ok';
  const result = await gateway('/v1/chat/completions', {
    method: 'POST',
    slug: 'http-ai-normal-oa',
    headers: normalOpenAiHeaders,
    body: { model: 'normal-model', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.json.model, 'normal-model', '未配置映射沿用既有回退取值');
});

/* ---- 返工（2026-12-20）：D-01 跨协议非流式转换 + 断言缺口 ---- */

async function createD01ConversionResources(): Promise<string> {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'D01 Conversion Mock',
      slug: 'd01-conv-openai',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: 'bearer',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: 'D01 Conversion Aggregate',
      slug: 'http-ai-d01-xusage',
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId: resource.json.data.resource.id }]),
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
  return '/ai/http-ai-d01-xusage/v1/messages';
}

test('D-01 转换：Anthropic 入站 + OpenAI 上游，非流式与合成 SSE 的 model 均为对外名', async () => {
  const messagesPath = await createD01ConversionResources();
  // ① 非流式：/v1/messages → 上游 /v1/chat/completions 返回 JSON（回显 gpt-mock-real ≠ 对外名）。
  upstreamMode = 'chat-usage-ok';
  const plain = await gateway('/v1/messages', {
    method: 'POST',
    slug: 'http-ai-d01-xusage',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(plain.response.status, 200, plain.text);
  assert.equal(plain.json.type, 'message');
  assert.equal(plain.json.model, 'client-model', '非流式转换：对外名优先');
  assert.equal(lastRequest().body.model, 'mock-model', '请求侧仍发上游模型名');
  const plainRow = await modelEchoRow(plain, messagesPath);
  assert.equal(plainRow.model, 'client-model');
  assert.equal(plainRow.upstreamModel, 'mock-model');
  assert.equal(plainRow.detail.upstream_response_model, 'gpt-mock-real', '采集仍为上游回显名');
  assertNoSecrets(plainRow);

  // ② 上游忽略 stream=true 直接返回 JSON：合成 message_start 的 message.model 同样为对外名。
  const streamed = await gateway('/v1/messages', {
    method: 'POST',
    slug: 'http-ai-d01-xusage',
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      stream: true,
      messages: [{ role: 'user', content: 'hello' }],
    },
  });
  assert.equal(streamed.response.status, 200, streamed.text);
  const start = modelEchoEventData<{ message: { model: string } }>(streamed.text, 'message_start');
  assert.equal(start.message.model, 'client-model', '合成 SSE 转换：对外名优先');
  assert.doesNotMatch(streamed.text, /gpt-mock-real/, '客户端不得看到上游回显名');
  const streamRow = await modelEchoRow(streamed, messagesPath);
  assert.equal(streamRow.detail.upstream_response_model, 'gpt-mock-real');
  assertNoSecrets(streamRow);
});

/** A29 专用资源：OpenAI 上游 + Anthropic 入站（独立 slug，不依赖其他用例创建顺序）。 */
let a29Ready: Promise<void> | null = null;
function createA29Resources(): Promise<void> {
  a29Ready = a29Ready || createA29Aggregates();
  return a29Ready;
}

/** 创建一个 A29 ai_model 资源 + 聚合，返回聚合创建断言。 */
async function createA29Aggregate(
  name: string,
  resourceSlug: string,
  aggregateSlug: string,
  protocol: 'openai' | 'anthropic',
): Promise<void> {
  const resource = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name,
      slug: resourceSlug,
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol,
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'mock-model',
        models: [{ model: 'mock-model', mappings: ['client-model', 'mock-model'], type: 'chat' }],
        auth: protocol === 'openai' ? 'bearer' : 'x-api-key',
        apiKey: UPSTREAM_KEY,
      },
    },
  });
  assert.equal(resource.response.status, 201, resource.text);
  const aggregate = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: `${name} Aggregate`,
      slug: aggregateSlug,
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: aiPrimaryConfig([{ resourceId: resource.json.data.resource.id }]),
    },
  });
  assert.equal(aggregate.response.status, 201, aggregate.text);
}

async function createA29Aggregates(): Promise<void> {
  // A29 count_tokens 对照资源：Anthropic 上游（mock /v1/messages/count_tokens → 231），
  // 独立 slug，避免其他用例的失败冷却让转发回退本地估算。
  await createA29Aggregate(
    'A29 Reasoning Mock',
    'a29-conv-openai',
    'http-ai-a29-reasoning',
    'openai',
  );
  await createA29Aggregate(
    'A29 CountTokens Mock',
    'a29-ct-anthropic',
    'http-ai-a29-count',
    'anthropic',
  );
}

test('A29 HTTP 网关：OpenAI 上游 reasoning_content 转为 thinking（流式与非流式）', async () => {
  await createA29Resources();
  const slug = 'http-ai-a29-reasoning';
  // ① 非流式：content[0] 为 thinking 块，无 signature。
  upstreamMode = 'chat-reasoning-json';
  const plain = await gateway('/v1/messages', {
    method: 'POST',
    slug,
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: '2+2=?' }],
    },
  });
  assert.equal(plain.response.status, 200, plain.text);
  assert.equal(plain.json.type, 'message');
  assert.equal(plain.json.content[0].type, 'thinking');
  assert.equal(plain.json.content[0].thinking, '先算 2+2');
  assert.equal('signature' in plain.json.content[0], false);
  assert.equal(plain.json.content[1].type, 'text');
  assert.equal(plain.json.content[1].text, '答案是 4');

  // ② 流式：thinking_delta 增量、无 signature_delta。
  upstreamMode = 'chat-reasoning-sse';
  const streamed = await gateway('/v1/messages', {
    method: 'POST',
    slug,
    headers: { 'x-api-key': TOKEN },
    body: {
      model: 'client-model',
      max_tokens: 100,
      stream: true,
      messages: [{ role: 'user', content: '2+2=?' }],
    },
  });
  assert.equal(streamed.response.status, 200, streamed.text);
  const thinkingDeltas = streamed.text
    .split('\n\n')
    .filter((block) => block.includes('"thinking_delta"'))
    .map((block) =>
      JSON.parse(
        block
          .split('\n')
          .find((l) => l.startsWith('data:'))!
          .slice(5),
      ),
    );
  assert.deepEqual(
    thinkingDeltas.map((frame) => frame.delta.thinking),
    ['先算', ' 2+2'],
  );
  assert.doesNotMatch(streamed.text, /signature_delta/, '合成流不得出现 signature_delta');
  const textDelta = streamed.text.split('\n\n').find((block) => block.includes('"text_delta"'));
  assert.ok(textDelta);
  assert.match(textDelta, /答案是 4/);
});

test('A29 HTTP 网关：请求侧 thinking/redacted_thinking 不下发 OpenAI 上游，count_tokens 不变', async () => {
  await createA29Resources();
  const slug = 'http-ai-a29-reasoning';
  upstreamMode = 'chat-usage-ok';
  const thinkingMessages = [
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: '内部推理', signature: 'SIG-ABC' },
        { type: 'redacted_thinking', data: 'xxxx' },
        { type: 'text', text: '继续' },
      ],
    },
    { role: 'user', content: 'hi' },
  ];
  const result = await gateway('/v1/messages', {
    method: 'POST',
    slug,
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', max_tokens: 100, messages: thinkingMessages },
  });
  assert.equal(result.response.status, 200, result.text);
  assertThinkingStripped(lastRequest().body);
  assert.match(JSON.stringify(lastRequest().body.messages), /继续/, '正文正常下发');

  // count_tokens 请求与响应保持现状（thinking: disabled、生成参数剥离不回归）。
  // 使用 A29 专属 Anthropic 上游聚合，避免其他用例的失败冷却干扰转发判定。
  upstreamMode = 'ok';
  const body = {
    model: 'client-model',
    max_tokens: 100,
    stream: true,
    messages: [{ role: 'user', content: 'hello' }],
  };
  const count = await gateway('/v1/messages/count_tokens', {
    method: 'POST',
    slug: 'http-ai-a29-count',
    headers: { 'x-access-token': TOKEN },
    body,
  });
  assert.equal(count.response.status, 200, count.text);
  assert.deepEqual(count.json, { input_tokens: 231 });
  assert.equal(lastRequest().url, '/v1/messages/count_tokens');
  assert.deepEqual(lastRequest().body.thinking, { type: 'disabled' });
});

/** 断言转发到 OpenAI 上游的请求体不含 thinking/redacted_thinking 内容与签名。 */
function assertThinkingStripped(sent: Record<string, unknown>) {
  const messages = sent.messages as Array<{ role: string; content: unknown }> | undefined;
  assert.ok(Array.isArray(messages));
  const assistantMessage = messages.find((m) => m.role === 'assistant');
  assert.ok(assistantMessage, 'assistant 消息仍在请求中');
  assert.equal(
    JSON.stringify(assistantMessage.content).includes('内部推理'),
    false,
    'thinking 内容不得下发 OpenAI 上游',
  );
  assert.equal(
    JSON.stringify(assistantMessage.content).includes('SIG-ABC'),
    false,
    'thinking 签名不得下发',
  );
  assert.equal(
    JSON.stringify(sent).includes('redacted_thinking'),
    false,
    'redacted_thinking 块不得下发',
  );
}

test('D-01 转换：OpenAI 入站 + Anthropic 上游，非流式与合成 SSE 的 model 均为对外名', async () => {
  const path = '/ai/http-ai/v1/chat/completions';
  // 上游（Anthropic）非流式 JSON 回显 upstream-real-model；配置映射 client-model（A≠B）。
  upstreamMode = 'model-echo-messages-json';
  const plain = await gateway('/v1/chat/completions', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(plain.response.status, 200, plain.text);
  assert.equal(plain.json.object, 'chat.completion');
  assert.equal(plain.json.model, 'client-model', '非流式转换：对外名优先');
  assert.equal(lastRequest().body.model, 'mock-model', '请求侧仍发上游模型名');
  const plainRow = await modelEchoRow(plain, path);
  assert.equal(plainRow.model, 'client-model');
  assert.equal(plainRow.upstreamModel, 'mock-model');
  assert.equal(
    plainRow.detail.upstream_response_model,
    'upstream-real-model',
    '采集仍为上游回显名',
  );

  // 上游忽略 stream=true：合成 chat chunk 的 model 为对外名。
  const streamed = await gateway('/v1/chat/completions', {
    method: 'POST',
    slug: 'http-ai',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', stream: true, messages: [{ role: 'user', content: 'hello' }] },
  });
  assert.equal(streamed.response.status, 200, streamed.text);
  const frames = modelEchoFrames(streamed.text);
  assert.ok(frames.length >= 2);
  for (const frame of frames) assert.equal(frame.model, 'client-model');
});

test('AC-07 补测：messages / responses 直通路径 null 与空串 model 同样覆写为对外名', async () => {
  for (const mode of ['model-echo-messages-null-model', 'model-echo-messages-empty-model']) {
    upstreamMode = mode;
    const result = await gateway('/v1/messages', {
      method: 'POST',
      slug: 'http-ai',
      headers: { 'x-api-key': TOKEN },
      body: { model: 'client-model', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
    });
    assert.equal(result.response.status, 200, `${mode}: ${result.text}`);
    assert.equal(result.json.model, 'client-model', mode);
  }
  for (const mode of ['model-echo-responses-null-model', 'model-echo-responses-empty-model']) {
    upstreamMode = mode;
    const result = await gateway('/v1/responses', {
      method: 'POST',
      slug: 'http-ai-responses',
      headers: { 'x-api-key': TOKEN },
      body: { model: 'client-model', input: 'hi', stream: false },
    });
    assert.equal(result.response.status, 200, `${mode}: ${result.text}`);
    assert.equal(result.json.model, 'client-model', mode);
  }
});

test('AC-06 补测：responses 合成 response.completed 帧在上游无 model 时不新增字段', async () => {
  upstreamMode = 'model-echo-responses-no-model';
  const result = await gateway('/v1/responses', {
    method: 'POST',
    slug: 'http-ai-responses',
    headers: { 'x-api-key': TOKEN },
    body: { model: 'client-model', input: 'hi', stream: true },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.match(result.response.headers.get('content-type') || '', /text\/event-stream/);
  const completed = modelEchoEventData<{ response: Record<string, unknown> }>(
    result.text,
    'response.completed',
  );
  assert.equal(
    Object.hasOwn(completed.response, 'model'),
    false,
    '合成帧结构与直通一致：不新增 model',
  );
  assert.equal(completed.response.id, 'resp_me');
  assert.doesNotMatch(result.text, /client-model/, '无 model 时不凭空写入对外名');
});

test('AC-05 补测：response.failed / response.incomplete 帧转为固定脱敏错误帧，不透传上游回显名', async () => {
  for (const mode of ['model-echo-responses-sse-failed', 'model-echo-responses-sse-incomplete']) {
    upstreamMode = mode;
    const result = await gateway('/v1/responses', {
      method: 'POST',
      slug: 'http-ai-responses',
      headers: { 'x-api-key': TOKEN },
      body: { model: 'client-model', input: 'hi', stream: true },
    });
    assert.equal(result.response.status, 200, `${mode}: ${result.text}`);
    // 既有安全行为：failed/incomplete 不透传，统一替换为通用错误帧（保持不变）。
    assert.match(result.text, /event: error/, mode);
    assert.match(result.text, /上游流式响应中断/, mode);
    assert.doesNotMatch(result.text, new RegExp(MODEL_ECHO), `${mode}：不得透传上游回显名`);
    assert.doesNotMatch(
      result.text,
      /server_error|max_output_tokens/,
      `${mode}：不透传上游错误细节`,
    );
    // failed/incomplete 帧之前的 created/delta 事件仍正常转发并完成 model 覆写。
    if (mode === 'model-echo-responses-sse-failed') {
      const created = modelEchoEventData<{ response: { model: string } }>(
        result.text,
        'response.created',
      );
      assert.equal(created.response.model, 'client-model');
    }
    const row = await modelEchoRow(result, '/ai/http-ai-responses/v1/responses');
    assert.equal(row.detail.stream_error, true, `${mode}：failed/incomplete 打 stream_error`);
  }
});

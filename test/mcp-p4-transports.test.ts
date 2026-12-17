import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { ChildProcess } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

import { startSyntheticInstance } from './helpers/p2cd-instance.ts';
import { generateSecretKey } from '../src/platform/crypto.js';

type Instance = Awaited<ReturnType<typeof startSyntheticInstance>>;
type HttpResult = Awaited<ReturnType<Instance['request']>>;
type RequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
};
type InstanceWithRequest = Omit<Instance, 'request'> & {
  request: (pathname: string, options?: RequestOptions) => Promise<HttpResult>;
};
type ResourceInfo = { id: number; name?: string; transport?: string; slug?: string };
type ToolConfig = { toolCount: number; tools: Array<{ name: string }> };
type RpcParams = { name?: string; arguments?: Record<string, unknown> };
type RpcMessage = { id?: number; method?: string; params?: RpcParams };
type HttpCustomState = {
  session: {
    seq: number;
    records: Array<{ method?: string; sid: string }>;
    valid: Set<string>;
    expireNextCall: boolean;
  };
  sseHuge: { stream: ServerResponse | null };
  sseDrop: { gets: number; stream: ServerResponse | null };
  sseBadEndpoint: { stream: ServerResponse | null; posts: number };
};
type CustomServer = { server: http.Server; port: number };

/*
 * P4 迁移回归：MCP 上游四种传输（stdio / http / sse / ws）回环 stub 测试。
 *
 * - 每个传输至少覆盖成功、错误映射、边界/资源上限；
 * - 全部上游都在 127.0.0.1 回环内：复用 test/fixtures/mcp-mock-*.ts，
 *   需要特殊行为（4xx/5xx、4 MB / 1 MB 上限、SSE 断线重连、WS 断线）时
 *   在本文件内起回环服务；stdio 特殊脚本写到 mkdtemp 目录；
 * - 用 startSyntheticInstance 起隔离实例（preload:false，让子进程能访问回环
 *   mock），不触网、不写既有数据；
 * - stdio 的“并发上限 1”与“3 次失败后 30s 冷却”只验证可观测行为：
 *   串行日志顺序、冷却期不 spawn、源码常量（import 源码会打开生产 DB，故读源码）；
 * - 清理：dispose 实例、SIGKILL mock、ps 兜底清理 stdio 进程、删除临时目录。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const httpFixture = path.join(root, 'test/fixtures/mcp-mock-http.ts');
const wsFixture = path.join(root, 'test/fixtures/mcp-mock-ws.ts');
const scriptsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-p4-scripts-'));
const stdioFixture = path.join(scriptsDir, 'mcp-mock-stdio.ts');
fs.copyFileSync(path.join(root, 'test/fixtures/mcp-mock-stdio.ts'), stdioFixture);
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

let instance: InstanceWithRequest | null = null;
let customHttp: CustomServer | null = null;
let customWs: CustomServer | null = null;
let httpPort = 0;
let ssePort = 0;
let wsPort = 0;
const mockProcs: ChildProcess[] = [];
const wsSockets = new Set<Duplex>();

const INIT_RESULT = {
  protocolVersion: '2025-06-18',
  capabilities: { tools: {} },
  serverInfo: { name: 'mock-p4', version: '1.0.0' },
};
const MOCK_TOOLS = [
  {
    name: 'echo',
    description: 'Echo text',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  },
  {
    name: 'sum',
    description: 'Sum two integers',
    inputSchema: {
      type: 'object',
      properties: { a: { type: 'integer' }, b: { type: 'integer' } },
    },
  },
];

/* ----------------------------- 通用桩状态 ----------------------------- */

const httpState: HttpCustomState = {
  // Mcp-Session-Id：seq 自增，记录每次 POST 携带的会话，expireNextCall 模拟会话过期。
  session: { seq: 0, records: [], valid: new Set(), expireNextCall: false },
  sseHuge: { stream: null },
  sseDrop: { gets: 0, stream: null },
  sseBadEndpoint: { stream: null, posts: 0 },
};
const wsState = { closeSeen: 0 };

/* ------------------------------- 小工具 ------------------------------- */

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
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

function waitForPort(port: number, timeoutMs = 10_000) {
  return new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const attempt = () => {
      const socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() > deadline) reject(new Error(`端口 ${port} 未就绪`));
        else setTimeout(attempt, 60);
      });
    };
    attempt();
  });
}

function listProcesses(): string[] {
  try {
    return execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' }).split('\n');
  } catch {
    return [];
  }
}

async function waitFor(predicate: () => boolean, timeoutMs: number, message: string) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(50);
  }
  assert.fail(message);
}

async function waitForProcessGone(marker: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = listProcesses().filter(
      (line) => line.includes(stdioFixture) && line.includes(marker),
    );
    if (!remaining.length) return;
    await delay(100);
  }
  assert.fail(`stdio 进程仍在运行：${marker}`);
}

function parseJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function jsonRpcResult(id: number | undefined, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

function rpcFor(message: RpcMessage) {
  const { id, method, params } = message;
  if (method === 'initialize') return jsonRpcResult(id, INIT_RESULT);
  if (method === 'tools/list') return jsonRpcResult(id, { tools: MOCK_TOOLS });
  if (method === 'tools/call') return toolCallResult(id, params);
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
}

function toolCallResult(id: number | undefined, params: RpcParams | undefined) {
  const name = params?.name;
  const args = params?.arguments || {};
  if (name === 'echo') {
    return jsonRpcResult(id, { content: [{ type: 'text', text: String(args.text ?? '') }] });
  }
  if (name === 'sum') {
    const total = Number(args.a || 0) + Number(args.b || 0);
    return jsonRpcResult(id, { content: [{ type: 'text', text: String(total) }] });
  }
  return jsonRpcResult(id, { content: [{ type: 'text', text: `called:${name}` }] });
}

/* --------------------------- 实例 API 封装 --------------------------- */

function requireInstance(): InstanceWithRequest {
  assert.ok(instance, '实例必须已启动');
  return instance;
}

function requireCustomHttp(): CustomServer {
  assert.ok(customHttp, '自定义 HTTP 服务必须已启动');
  return customHttp;
}

function requireCustomWs(): CustomServer {
  assert.ok(customWs, '自定义 WS 服务必须已启动');
  return customWs;
}

async function api(pathname: string, options: RequestOptions = {}) {
  return requireInstance().request(pathname, options);
}

async function createResource(body: { name: string; [key: string]: unknown }) {
  const result = await api('/api/v1/mcp/servers', { method: 'POST', body });
  assert.equal(result.status, 201, result.text);
  return result.body.data.server as ResourceInfo;
}

async function loadTools(id: number): Promise<ToolConfig> {
  const result = await api(`/api/v1/mcp/servers/${id}/tools`);
  assert.equal(result.status, 200, result.text);
  return result.body.data as ToolConfig;
}

async function enableAllTools(id: number) {
  const config = await loadTools(id);
  const tools = Object.fromEntries(config.tools.map((tool) => [tool.name, true]));
  const saved = await api(`/api/v1/mcp/servers/${id}/tools`, { method: 'PUT', body: { tools } });
  assert.equal(saved.status, 200, saved.text);
  return config;
}

async function createToken(id: number) {
  const result = await api(`/api/v1/mcp/servers/${id}/tokens`, {
    method: 'POST',
    body: { name: `p4-${id}-${Date.now()}`, profile: 'full', rateLimit: 600 },
  });
  assert.equal(result.status, 201, result.text);
  return result.body.data.plaintext;
}

async function checkResource(id: number) {
  const result = await api(`/api/v1/mcp/servers/${id}/actions/check`, { method: 'POST' });
  assert.equal(result.status, 200, result.text);
  return result.body.data.result;
}

async function prepareResource(id: number): Promise<string> {
  await enableAllTools(id);
  return createToken(id);
}

async function callTool(
  server: ResourceInfo,
  token: string,
  name: string,
  args: Record<string, unknown> = {},
  id = 1,
) {
  const response = await fetch(`${requireInstance().baseUrl}/mcp/s/${server.slug}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  return { response, text, json: parseJson(text) };
}

/* --------------------------- 自建 HTTP/SSE 桩 --------------------------- */

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(payload));
}

function respondRpc(res: ServerResponse, message: RpcMessage | null) {
  if (!message || message.id === undefined) {
    res.writeHead(202).end();
    return;
  }
  sendJson(res, 200, rpcFor(message));
}

function startSse(res: ServerResponse) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
}

function writeSse(res: ServerResponse, event: string, data: string) {
  res.write(`event: ${event}\ndata: ${data}\n\n`);
}

function safeWriteSse(stream: ServerResponse | null, event: string, data: string) {
  if (!stream || stream.writableEnded) return;
  try {
    writeSse(stream, event, data);
  } catch {
    /* 客户端已断开 */
  }
}

async function handleSessionRoute(req: IncomingMessage, res: ServerResponse) {
  const state = httpState.session;
  const message = parseJson(await readBody(req));
  if (!message) {
    res.writeHead(400).end();
    return;
  }
  if (message.method === 'initialize') {
    state.seq += 1;
    const sid = `sess-${state.seq}`;
    state.valid.add(sid);
    sendJson(res, 200, rpcFor(message), { 'Mcp-Session-Id': sid });
    return;
  }
  const sid = String(req.headers['mcp-session-id'] || '');
  state.records.push({ method: message.method, sid });
  if (message.method === 'notifications/initialized') {
    res.writeHead(202).end();
    return;
  }
  if (message.method === 'tools/call' && state.expireNextCall) {
    state.expireNextCall = false;
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('session expired');
    return;
  }
  if (!state.valid.has(sid)) {
    res.writeHead(400).end();
    return;
  }
  sendJson(res, 200, rpcFor(message), { 'Mcp-Session-Id': sid });
}

function respondBig(res: ServerResponse) {
  const payload = {
    jsonrpc: '2.0',
    id: 1,
    result: {},
    pad: 'x'.repeat(4 * 1024 * 1024 + 4096),
  };
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
}

async function handleSlowRoute(req: IncomingMessage, res: ServerResponse) {
  const message = parseJson(await readBody(req));
  if (!message || message.method !== 'tools/call') {
    respondRpc(res, message);
    return;
  }
  const timer = setTimeout(() => {
    try {
      respondRpc(res, message);
    } catch {
      /* 客户端已超时断开 */
    }
  }, 2500);
  if (typeof timer.unref === 'function') timer.unref();
  res.on('close', () => clearTimeout(timer));
}

function handleSseHugeGet(res: ServerResponse) {
  httpState.sseHuge.stream = res;
  startSse(res);
  writeSse(res, 'endpoint', '/sse-huge-msg?sid=1');
}

async function handleSseHugePost(req: IncomingMessage, res: ServerResponse) {
  const message = parseJson(await readBody(req));
  res.writeHead(202).end();
  if (!message || message.id === undefined) return;
  if (message.method === 'tools/list') {
    const huge = JSON.stringify(
      jsonRpcResult(message.id, { tools: [], pad: 'x'.repeat(1024 * 1024 + 2048) }),
    );
    safeWriteSse(httpState.sseHuge.stream, 'message', huge);
    return;
  }
  safeWriteSse(httpState.sseHuge.stream, 'message', JSON.stringify(rpcFor(message)));
}

function handleSseDropGet(res: ServerResponse) {
  const state = httpState.sseDrop;
  state.gets += 1;
  if (state.gets === 1) state.stream = res;
  startSse(res);
  writeSse(res, 'endpoint', '/sse-drop-msg?sid=1');
  if (state.gets > 1) {
    // 重连后立刻断开：持续消耗重连额度，验证最多 2 次。
    const timer = setTimeout(() => {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }, 30);
    if (typeof timer.unref === 'function') timer.unref();
  }
}

function handleSseBadEndpointGet(res: ServerResponse) {
  httpState.sseBadEndpoint.stream = res;
  startSse(res);
  // endpoint 事件指向 file:，复检必须拒绝且绝不向该目标 POST。
  writeSse(res, 'endpoint', 'file:///etc/passwd');
}

async function handleSseBadEndpointPost(req: IncomingMessage, res: ServerResponse) {
  httpState.sseBadEndpoint.posts += 1;
  await readBody(req);
  res.writeHead(202).end();
}

async function handleSseDropPost(req: IncomingMessage, res: ServerResponse) {
  const message = parseJson(await readBody(req));
  res.writeHead(202).end();
  if (!message || message.id === undefined) return;
  if (message.method === 'tools/call') {
    try {
      httpState.sseDrop.stream?.end();
    } catch {
      /* ignore */
    }
    return;
  }
  safeWriteSse(httpState.sseDrop.stream, 'message', JSON.stringify(rpcFor(message)));
}

async function handleCustomHttp(req: IncomingMessage, res: ServerResponse) {
  const { pathname } = new URL(req.url ?? '', 'http://127.0.0.1');
  if (pathname === '/mcp-session') return handleSessionRoute(req, res);
  if (pathname === '/mcp-404') {
    await readBody(req);
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('missing');
    return;
  }
  if (pathname === '/mcp-500') {
    await readBody(req);
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('boom');
    return;
  }
  if (pathname === '/mcp-big') {
    await readBody(req);
    respondBig(res);
    return;
  }
  if (pathname === '/mcp-slow') return handleSlowRoute(req, res);
  if (pathname === '/sse-huge') return handleSseHugeGet(res);
  if (pathname === '/sse-huge-msg') return handleSseHugePost(req, res);
  if (pathname === '/sse-drop') return handleSseDropGet(res);
  if (pathname === '/sse-drop-msg') return handleSseDropPost(req, res);
  if (pathname === '/sse-bad-endpoint') return handleSseBadEndpointGet(res);
  if (pathname === '/sse-bad-endpoint-msg') return handleSseBadEndpointPost(req, res);
  res.writeHead(404).end();
}

function startCustomHttpServer(): Promise<CustomServer> {
  const server = http.createServer((req, res) => {
    req.on('error', () => {});
    res.on('error', () => {});
    handleCustomHttp(req, res).catch(() => {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    });
  });
  server.on('clientError', (err, socket) => socket.destroy());
  return new Promise<CustomServer>((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as { port: number }).port }),
    );
  });
}

/* ----------------------------- 自建 WS 桩 ----------------------------- */

function encodeWsFrame(text: string, opcode = 0x1) {
  const payload = Buffer.from(String(text), 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[1] = payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, payload]);
}

function decodeWsFrames(buffer: Buffer): {
  frames: Array<{ opcode: number; payload: Buffer }>;
  rest: Buffer;
} {
  const frames: Array<{ opcode: number; payload: Buffer }> = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = Boolean(second & 0x80);
    let length = second & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (cursor + 2 > buffer.length) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (cursor + 8 > buffer.length) break;
      length = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    let mask = null;
    if (masked) {
      if (cursor + 4 > buffer.length) break;
      mask = buffer.subarray(cursor, cursor + 4);
      cursor += 4;
    }
    if (cursor + length > buffer.length) break;
    const payload = Buffer.from(buffer.subarray(cursor, cursor + length));
    if (mask) {
      for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4];
    }
    frames.push({ opcode, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

function handleWsText(socket: Duplex, pathName: string, text: string) {
  const message = parseJson(text);
  if (!message) return;
  if (message.method === 'notifications/initialized') return;
  if (message.id === undefined) return;
  if (pathName === '/ws-drop' && message.method === 'tools/call') {
    socket.destroy();
    return;
  }
  socket.write(encodeWsFrame(JSON.stringify(rpcFor(message)), 0x1));
}

function handleWsUpgrade(req: IncomingMessage, socket: Duplex) {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  wsSockets.add(socket);
  socket.on('close', () => wsSockets.delete(socket));
  socket.on('error', () => {});
  const accept = crypto
    .createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const { pathname } = new URL(req.url ?? '', 'http://127.0.0.1');
  let buffer: Buffer = Buffer.alloc(0);
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    const { frames, rest } = decodeWsFrames(buffer);
    buffer = rest;
    for (const frame of frames) {
      if (frame.opcode === 0x8) {
        wsState.closeSeen += 1;
        try {
          socket.end(encodeWsFrame('', 0x8));
        } catch {
          /* ignore */
        }
        return;
      }
      if (frame.opcode === 0x1) handleWsText(socket, pathname, frame.payload.toString('utf8'));
    }
  });
}

function startCustomWsServer(): Promise<CustomServer> {
  const server = http.createServer((req, res) => res.writeHead(426).end('websocket only'));
  server.on('upgrade', (req, socket) => handleWsUpgrade(req, socket));
  return new Promise<CustomServer>((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as { port: number }).port }),
    );
  });
}

/* --------------------------- stdio 临时脚本 --------------------------- */

const STDIO_ERROR_SCRIPT = String.raw`
const mode = process.argv[2] || 'call-error';
const TOOLS = [
  { name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: {} } },
  { name: 'fail', description: 'Always fails', inputSchema: { type: 'object', properties: {} } },
];
function write(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}
function handle(message) {
  const { id, method, params } = message;
  if (method === 'initialize') {
    if (mode === 'init-error') {
      write({ jsonrpc: '2.0', id, error: { code: -32000, message: 'init denied token=leak-secret' } });
      return;
    }
    write({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-p4-error', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'tools/list') {
    write({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'tools/call') {
    if (params?.name === 'fail') {
      write({ jsonrpc: '2.0', id, error: { code: -32000, message: 'boom-fail token=leak-secret' } });
      return;
    }
    write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'script-ok' }] } });
    return;
  }
  write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
}
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\n');
  while (index !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\n');
    if (!line) continue;
    try {
      handle(JSON.parse(line));
    } catch {
      /* 忽略坏行 */
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const STDIO_LOCK_SCRIPT = String.raw`
import fs from 'node:fs';
const logPath = process.argv[2];
function log(line) {
  fs.appendFileSync(logPath, line + '\n');
}
log('START ' + process.pid);
process.on('SIGTERM', () => {
  log('END ' + process.pid);
  process.exit(0);
});
const TOOLS = [
  { name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: {} } },
  { name: 'sum', description: 'Sum', inputSchema: { type: 'object', properties: {} } },
];
function write(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}
function handle(message) {
  const { id, method } = message;
  if (method === 'initialize') {
    setTimeout(() => {
      write({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'mock-p4-lock', version: '1.0.0' },
        },
      });
    }, 150);
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'tools/list') {
    setTimeout(() => write({ jsonrpc: '2.0', id, result: { tools: TOOLS } }), 150);
  }
}
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf('\n');
  while (index !== -1) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    index = buffer.indexOf('\n');
    if (!line) continue;
    try {
      handle(JSON.parse(line));
    } catch {
      /* 忽略坏行 */
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const STDIO_CRASH_SCRIPT = String.raw`
import fs from 'node:fs';
fs.appendFileSync(process.argv[2], 'START ' + process.pid + '\n');
process.exit(3);
`;

function writeStdioScript(name: string, source: string) {
  const filePath = path.join(scriptsDir, name);
  fs.writeFileSync(filePath, source, { mode: 0o600 });
  return filePath;
}

/* ------------------------------- 生命周期 ------------------------------- */

function spawnMock(script: string, args: string[]): ChildProcess {
  const proc = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', () => {});
  mockProcs.push(proc);
  return proc;
}

function closeServer(server: http.Server) {
  return new Promise<void>((resolve) => {
    try {
      server.closeAllConnections?.();
    } catch {
      /* ignore */
    }
    try {
      server.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

function killStdioLeftovers() {
  for (const line of listProcesses()) {
    if (!line.includes(stdioFixture) && !line.includes(scriptsDir)) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
  }
}

async function cleanup() {
  if (instance) {
    const current = instance;
    instance = null;
    try {
      await current.dispose();
    } catch {
      /* ignore */
    } finally {
      removeInstanceDataDir(current.dataDir);
    }
  }
  for (const dir of [...instanceDataDirs]) removeInstanceDataDir(dir);
  for (const proc of mockProcs) {
    try {
      proc.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
  for (const socket of wsSockets) {
    try {
      socket.destroy();
    } catch {
      /* ignore */
    }
  }
  if (customWs) {
    await closeServer(customWs.server);
    customWs = null;
  }
  if (customHttp) {
    await closeServer(customHttp.server);
    customHttp = null;
  }
  killStdioLeftovers();
  fs.rmSync(scriptsDir, { recursive: true, force: true });
  delete process.env.MOCK_PARENT_SECRET;
}

function customHttpUrl(pathname: string) {
  return `http://127.0.0.1:${requireCustomHttp().port}${pathname}`;
}

function customWsUrl(pathname: string) {
  return `ws://127.0.0.1:${requireCustomWs().port}${pathname}`;
}

test.before(async () => {
  // 宿主敏感变量：只应存在于实例进程，不得透传给 stdio 上游。
  process.env.MOCK_PARENT_SECRET = 'stdio-parent-secret-must-not-leak';
  httpPort = await freePort();
  ssePort = await freePort();
  wsPort = await freePort();
  spawnMock(httpFixture, [String(httpPort), 'http', '2']);
  spawnMock(httpFixture, [String(ssePort), 'sse', '2']);
  spawnMock(wsFixture, [String(wsPort)]);
  await Promise.all([waitForPort(httpPort), waitForPort(ssePort), waitForPort(wsPort)]);
  customHttp = await startCustomHttpServer();
  customWs = await startCustomWsServer();
  await startFreshInstance();
});

const instanceDataDirs = new Set<string>();

function removeInstanceDataDir(dir: string) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 测试自有临时目录清理失败不掩盖用例结果 */
  }
  instanceDataDirs.delete(dir);
}

/** 3.0 空库不生成 secret.key；MCP 端点配置加密需要配对 key（见 schema-3.0 §9）。 */
async function startFreshInstance() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-transports-'));
  instanceDataDirs.add(dir);
  try {
    generateSecretKey(path.join(dir, 'secret.key'));
    instance = (await startSyntheticInstance({
      preload: false,
      dataDir: dir,
    })) as InstanceWithRequest;
  } catch (err) {
    removeInstanceDataDir(dir);
    throw err;
  }
  await instance.login();
}

/** 管理写/动作路由按 IP 限流；每个用例换新进程，避免跨用例累计 429。 */
async function renewInstance() {
  if (instance) {
    const previous = instance;
    instance = null;
    try {
      await previous.dispose();
    } finally {
      removeInstanceDataDir(previous.dataDir);
    }
  }
  await startFreshInstance();
}

test.after(async () => {
  await cleanup();
});

/* -------------------------------- http -------------------------------- */

test('http 上游：fixture 真实 initialize/tools/list/tools/call 回环', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 HTTP 基础',
    transport: 'http',
    url: `http://127.0.0.1:${httpPort}/mcp`,
    allowPrivate: true,
    directEnabled: true,
    timeout: 3,
  });
  const config = await loadTools(server.id);
  assert.equal(config.toolCount, 2);
  assert.deepEqual(config.tools.map((tool) => tool.name).sort(), ['echo', 'sum']);
  const checked = await checkResource(server.id);
  assert.equal(checked.status, 'on');
  assert.equal(checked.toolCount, 2);
  const token = await prepareResource(server.id);
  const called = await callTool(server, token, 'sum', { a: 2, b: 5 });
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.result.content[0].text, '7');
});

test('http 上游：Mcp-Session-Id 透传、保持，过期后重新 initialize', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 HTTP 会话',
    transport: 'http',
    url: customHttpUrl('/mcp-session'),
    allowPrivate: true,
    directEnabled: true,
    timeout: 3,
  });
  await enableAllTools(server.id);
  const listRecord = httpState.session.records.find((record) => record.method === 'tools/list');
  assert.ok(listRecord && listRecord.sid, 'tools/list 未携带会话 ID');
  const token = await createToken(server.id);
  const seqBefore = httpState.session.seq;
  const recordsBefore = httpState.session.records.length;
  httpState.session.expireNextCall = true;
  const called = await callTool(server, token, 'echo', { text: 'session-ok' });
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.result.content[0].text, 'session-ok');
  // initialize 一次 + 404 后重新 initialize 一次。
  assert.equal(httpState.session.seq - seqBefore, 2);
  const calls = httpState.session.records
    .slice(recordsBefore)
    .filter((record) => record.method === 'tools/call');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].sid, `sess-${seqBefore + 1}`);
  assert.equal(calls[1].sid, `sess-${seqBefore + 2}`);
});

test('http 上游：404/500 分别映射为 protocol/unavailable', async () => {
  await renewInstance();
  const missing = await createResource({
    name: 'P4 HTTP 404',
    transport: 'http',
    url: customHttpUrl('/mcp-404'),
    allowPrivate: true,
    timeout: 2,
  });
  const protocol = await checkResource(missing.id);
  assert.equal(protocol.status, 'bad');
  assert.equal(protocol.errorCode, 'upstream_protocol_error');
  assert.match(protocol.error, /HTTP 404/);
  const failing = await createResource({
    name: 'P4 HTTP 500',
    transport: 'http',
    url: customHttpUrl('/mcp-500'),
    allowPrivate: true,
    timeout: 2,
  });
  const unavailable = await checkResource(failing.id);
  assert.equal(unavailable.status, 'bad');
  assert.equal(unavailable.errorCode, 'upstream_unavailable');
  assert.match(unavailable.error, /HTTP 500/);
});

test('http 上游：响应体超过 4 MB 拒绝并映射为 upstream_response_too_large', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 HTTP 4MB',
    transport: 'http',
    url: customHttpUrl('/mcp-big'),
    allowPrivate: true,
    timeout: 5,
  });
  const started = Date.now();
  const checked = await checkResource(server.id);
  assert.equal(checked.status, 'bad');
  assert.equal(checked.errorCode, 'upstream_response_too_large');
  assert.ok(Date.now() - started < 5000, '应在读取上限后立即拒绝');
});

test('http 上游：tools/call 超时映射为 upstream_timeout', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 HTTP 超时',
    transport: 'http',
    url: customHttpUrl('/mcp-slow'),
    allowPrivate: true,
    directEnabled: true,
    timeout: 1,
  });
  const token = await prepareResource(server.id);
  const started = Date.now();
  const called = await callTool(server, token, 'echo', { text: 'late' });
  const elapsed = Date.now() - started;
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.error.data.error_code, 'upstream_timeout');
  assert.ok(elapsed < 4000, `超时应尽快返回（${elapsed}ms）`);
});

/* --------------------------------- sse --------------------------------- */

test('sse 上游：fixture 真实握手、工具列表与调用回环', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 SSE 基础',
    transport: 'sse',
    url: `http://127.0.0.1:${ssePort}/sse`,
    allowPrivate: true,
    directEnabled: true,
    timeout: 3,
  });
  const config = await loadTools(server.id);
  assert.equal(config.toolCount, 2);
  const checked = await checkResource(server.id);
  assert.equal(checked.status, 'on');
  assert.equal(checked.toolCount, 2);
  const token = await prepareResource(server.id);
  const called = await callTool(server, token, 'echo', { text: 'sse-p4' });
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.result.content[0].text, 'sse-p4');
});

test('sse 上游：单条事件超过 1 MB 拒绝并映射为 upstream_response_too_large', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 SSE 1MB',
    transport: 'sse',
    url: customHttpUrl('/sse-huge'),
    allowPrivate: true,
    timeout: 3,
  });
  const started = Date.now();
  const checked = await checkResource(server.id);
  // initialize 已成功、tools/list 事件超限 → warn。
  assert.equal(checked.status, 'warn', JSON.stringify(checked));
  assert.equal(checked.errorCode, 'upstream_response_too_large');
  assert.ok(Date.now() - started < 5000, '应在单条事件上限处立即拒绝');
});

test('sse 上游：调用中断线最多重连 2 次后报 upstream_unavailable', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 SSE 重连',
    transport: 'sse',
    url: customHttpUrl('/sse-drop'),
    allowPrivate: true,
    directEnabled: true,
    timeout: 5,
  });
  const token = await prepareResource(server.id);
  httpState.sseDrop.gets = 0;
  httpState.sseDrop.stream = null;
  const started = Date.now();
  const called = await callTool(server, token, 'echo', { text: 'drop' });
  const elapsed = Date.now() - started;
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.error.data.error_code, 'upstream_unavailable');
  assert.equal(httpState.sseDrop.gets, 3, '初始 1 条 + 最多 2 次重连');
  assert.match(called.json.error.data.error, /重连失败/);
  assert.ok(elapsed < 5000, `重连应有界（${elapsed}ms）`);
});

test('sse 上游：endpoint 事件复检协议，非法目标不发起 POST', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 SSE endpoint 复检',
    transport: 'sse',
    url: customHttpUrl('/sse-bad-endpoint'),
    allowPrivate: true,
    timeout: 3,
  });
  httpState.sseBadEndpoint.posts = 0;
  const started = Date.now();
  const checked = await checkResource(server.id);
  assert.notEqual(checked.status, 'on', JSON.stringify(checked));
  assert.equal(checked.errorCode, 'upstream_unavailable');
  assert.equal(httpState.sseBadEndpoint.posts, 0, '非法 endpoint 不得发起 POST');
  assert.ok(Date.now() - started < 5000, '应在 endpoint 复检处立即拒绝');
});

/* ---------------------------------- ws ---------------------------------- */

test('ws 上游：fixture 真实握手、工具列表与调用回环', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 WS 基础',
    transport: 'ws',
    url: `ws://127.0.0.1:${wsPort}/`,
    allowPrivate: true,
    directEnabled: true,
    timeout: 3,
  });
  const config = await loadTools(server.id);
  assert.equal(config.toolCount, 2);
  const checked = await checkResource(server.id);
  assert.equal(checked.status, 'on');
  const token = await prepareResource(server.id);
  const called = await callTool(server, token, 'sum', { a: 4, b: 6 });
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.result.content[0].text, '10');
});

test('ws 上游：调用结束发送 close 帧', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 WS 关闭',
    transport: 'ws',
    url: customWsUrl('/ws'),
    allowPrivate: true,
    directEnabled: true,
    timeout: 3,
  });
  const token = await prepareResource(server.id);
  const before = wsState.closeSeen;
  const called = await callTool(server, token, 'echo', { text: 'ws-close' });
  assert.equal(called.json.result.content[0].text, 'ws-close');
  await waitFor(() => wsState.closeSeen > before, 2000, '上游未收到 WebSocket 关闭帧');
});

test('ws 上游：断线/无法连接映射为 upstream_unavailable', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 WS 断线',
    transport: 'ws',
    url: customWsUrl('/ws-drop'),
    allowPrivate: true,
    directEnabled: true,
    timeout: 3,
  });
  const token = await prepareResource(server.id);
  const called = await callTool(server, token, 'echo', { text: 'drop' });
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.error.data.error_code, 'upstream_unavailable');
  const deadPort = await freePort();
  const dead = await createResource({
    name: 'P4 WS 不可达',
    transport: 'ws',
    url: `ws://127.0.0.1:${deadPort}/`,
    allowPrivate: true,
    timeout: 2,
  });
  const checked = await checkResource(dead.id);
  assert.equal(checked.status, 'bad');
  assert.equal(checked.errorCode, 'upstream_unavailable');
});

/* -------------------------------- stdio -------------------------------- */

test('stdio 上游：fixture initialize/tools/list/tools/call 回环', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 stdio 基础',
    transport: 'stdio',
    command: process.execPath,
    args: [stdioFixture, 'normal'],
    directEnabled: true,
    timeout: 3,
  });
  assert.equal(server.transport, 'stdio');
  const config = await loadTools(server.id);
  assert.equal(config.toolCount, 6);
  const checked = await checkResource(server.id);
  assert.equal(checked.status, 'on');
  assert.equal(checked.toolCount, 6);
  const token = await prepareResource(server.id);
  const echo = await callTool(server, token, 'echo', { text: 'stdio-p4' });
  assert.equal(echo.json.result.content[0].text, 'stdio-p4');
  const sum = await callTool(server, token, 'sum', { a: 3, b: 4 }, 2);
  assert.equal(sum.json.result.content[0].text, '7');
});

test('stdio 上游：env 白名单隔离宿主变量，cwd 限定数据目录', async () => {
  await renewInstance();
  const envServer = await createResource({
    name: 'P4 stdio env',
    transport: 'stdio',
    command: process.execPath,
    args: [stdioFixture, 'env'],
    env: [{ key: 'MOCK_ALLOWED', value: 'yes' }],
    directEnabled: true,
    timeout: 3,
  });
  const envToken = await prepareResource(envServer.id);
  const env = await callTool(envServer, envToken, 'env');
  const values = JSON.parse(env.json.result.content[0].text);
  assert.equal(values.MOCK_ALLOWED, 'yes');
  assert.equal(values.MOCK_PARENT_SECRET, undefined, '宿主敏感变量不得传入 stdio');
  assert.equal(values.PATH, '/usr/local/bin:/usr/bin:/bin');
  assert.equal(values.HOME, path.join(requireInstance().dataDir, 'mcp-home'));
  const cwdDir = path.join(requireInstance().dataDir, 'p4-custom-cwd');
  fs.mkdirSync(cwdDir, { recursive: true });
  const cwdServer = await createResource({
    name: 'P4 stdio cwd',
    transport: 'stdio',
    command: process.execPath,
    args: [stdioFixture, 'normal'],
    cwd: cwdDir,
    directEnabled: true,
    timeout: 3,
  });
  const cwdToken = await prepareResource(cwdServer.id);
  const cwd = await callTool(cwdServer, cwdToken, 'cwd');
  assert.equal(cwd.json.result.content[0].text, fs.realpathSync(cwdDir));
  const escape = await api('/api/v1/mcp/servers', {
    method: 'POST',
    body: {
      name: 'P4 cwd 逃逸',
      transport: 'stdio',
      command: process.execPath,
      args: [stdioFixture, 'normal'],
      cwd: '/tmp',
    },
  });
  assert.equal(escape.status, 400, escape.text);
  assert.equal(escape.body.error.code, 'invalid_config');
  assert.ok(
    escape.body.error.fieldErrors.some(
      (item: { path: string; message: string }) =>
        item.path.endsWith('cwd') && item.message.includes('cwd'),
    ),
    escape.text,
  );
});

test('stdio 上游：上游 JSON-RPC error 映射为 protocol/upstream_error', async () => {
  await renewInstance();
  const script = writeStdioScript('mcp-p4-error.mjs', STDIO_ERROR_SCRIPT);
  const initServer = await createResource({
    name: 'P4 stdio init 错误',
    transport: 'stdio',
    command: process.execPath,
    args: [script, 'init-error'],
    directEnabled: false,
    timeout: 2,
  });
  const initCheck = await checkResource(initServer.id);
  assert.equal(initCheck.status, 'bad');
  assert.equal(initCheck.errorCode, 'upstream_protocol_error');
  assert.match(initCheck.error, /init denied/);
  // 注：check 路径的 sanitizeMessage 只脱敏 ?token=/&token=/Bearer 等形态；
  // 上游错误里裸写的 token=... 会原样出现在 /check 的 error（已单独报告，未在本次修）。
  const callServer = await createResource({
    name: 'P4 stdio 调用错误',
    transport: 'stdio',
    command: process.execPath,
    args: [script, 'call-error'],
    directEnabled: true,
    timeout: 2,
  });
  const token = await prepareResource(callServer.id);
  const failed = await callTool(callServer, token, 'fail');
  assert.equal(failed.response.status, 200, failed.text);
  assert.equal(failed.json.error.data.error_code, 'upstream_error');
  assert.equal(failed.json.error.data.error, '[host] token=[redacted]', '上游消息按主机/凭据脱敏');
  assert.equal(failed.text.includes('leak-secret'), false, '错误消息必须脱敏');
});

test('stdio 上游：调用超时映射为 upstream_timeout 且进程回收', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 stdio 超时',
    transport: 'stdio',
    command: process.execPath,
    args: [stdioFixture, 'sleep'],
    directEnabled: true,
    timeout: 1,
  });
  const token = await prepareResource(server.id);
  const called = await callTool(server, token, 'slow');
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.error.data.error_code, 'upstream_timeout');
  await waitForProcessGone(' sleep', 3000);
});

test('stdio 上游：忽略 SIGTERM 时升级 SIGKILL', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 stdio 忽略 SIGTERM',
    transport: 'stdio',
    command: process.execPath,
    args: [stdioFixture, 'ignore'],
    directEnabled: true,
    timeout: 1,
  });
  const token = await prepareResource(server.id);
  const called = await callTool(server, token, 'slow');
  assert.equal(called.json.error.data.error_code, 'upstream_timeout');
  await waitForProcessGone(' ignore', 6000);
});

test('stdio 上游：stdout 超过 1 MB 映射为 upstream_output_too_large', async () => {
  await renewInstance();
  const server = await createResource({
    name: 'P4 stdio 巨量输出',
    transport: 'stdio',
    command: process.execPath,
    args: [stdioFixture, 'normal'],
    directEnabled: true,
    timeout: 2,
  });
  const token = await prepareResource(server.id);
  const called = await callTool(server, token, 'huge');
  assert.equal(called.response.status, 200, called.text);
  assert.equal(called.json.error.data.error_code, 'upstream_output_too_large');
});

test('stdio 上游：同配置并发请求串行，最多 1 个在途会话', async () => {
  await renewInstance();
  const logPath = path.join(scriptsDir, 'p4-lock.log');
  const script = writeStdioScript('mcp-p4-lock.mjs', STDIO_LOCK_SCRIPT);
  const config = {
    transport: 'stdio',
    command: process.execPath,
    args: [script, logPath],
    directEnabled: false,
    timeout: 5,
  };
  const first = await createResource({ name: 'P4 并发 1', ...config });
  const second = await createResource({ name: 'P4 并发 2', ...config });
  const started = Date.now();
  const [one, two] = await Promise.all([checkResource(first.id), checkResource(second.id)]);
  const elapsed = Date.now() - started;
  assert.equal(one.status, 'on');
  assert.equal(two.status, 'on');
  assert.ok(elapsed >= 500, `并发检查应串行执行（${elapsed}ms）`);
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
  assert.equal(lines.length, 4, lines.join(' | '));
  const [startOne, endOne, startTwo, endTwo] = lines;
  assert.match(startOne, /^START \d+$/);
  assert.match(startTwo, /^START \d+$/);
  assert.equal(endOne, `END ${startOne.slice('START '.length)}`);
  assert.equal(endTwo, `END ${startTwo.slice('START '.length)}`);
  assert.notEqual(startOne, startTwo);
});

test('stdio 上游：连续 3 次启动失败后进入 30s 冷却，冷却期不再 spawn', async () => {
  await renewInstance();
  const logPath = path.join(scriptsDir, 'p4-crash.log');
  const script = writeStdioScript('mcp-p4-crash.mjs', STDIO_CRASH_SCRIPT);
  const server = await createResource({
    name: 'P4 stdio 崩溃',
    transport: 'stdio',
    command: process.execPath,
    args: [script, logPath],
    directEnabled: false,
    timeout: 1,
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await checkResource(server.id);
    assert.equal(result.status, 'bad');
    assert.equal(result.errorCode, 'upstream_unavailable');
  }
  const started = Date.now();
  const cooled = await checkResource(server.id);
  assert.equal(cooled.status, 'bad');
  assert.equal(cooled.errorCode, 'upstream_unavailable');
  assert.match(cooled.error, /已暂停/);
  assert.ok(Date.now() - started < 1000, '冷却期应快速失败，不等待 30s');
  const starts = fs.readFileSync(logPath, 'utf8').trim().split('\n');
  assert.equal(starts.length, 3, '冷却期不得再 spawn');
  // 只读 3.0 上游常量源码确认冷却参数。
  const source = fs.readFileSync(
    path.join(root, 'src/modules/b5b/mcp/upstream/constants.ts'),
    'utf8',
  );
  assert.match(source, /MCP_STDIO_MAX_RESTARTS\s*=\s*3\s*;/);
  assert.match(source, /MCP_STDIO_RESTART_COOLDOWN_MS\s*=\s*30_000\s*;/);
});

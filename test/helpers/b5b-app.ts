/*
 * B5b 测试底座：临时 3.0 库 + secret.key + buildApp + 管理员会话 + 回环 MCP stub。
 * 所有目录在 /tmp 下，close 时删除；不读写仓库 data/ 或生产 secret.key。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { initDb } from '../../src/platform/db.js';
import { generateSecretKey } from '../../src/platform/crypto.js';
import { buildApp } from '../../src/composition/fastify-app.js';
import type { BuiltApp } from '../../src/composition/fastify-app.js';
import type { PlatformDatabase } from '../../src/types/db.js';

type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: unknown;
  remoteAddress?: string;
};

type RawInjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string | string[]>;
  payload?: string;
};

type InjectCall = {
  (options: InjectOptions): Promise<HttpResult>;
  (options: RawInjectOptions): Promise<HttpResult>;
};

type HttpResult = {
  statusCode: number;
  payload: string;
  body: string;
  headers: Record<string, string>;
  json(): ReturnType<typeof JSON.parse>;
};

type TestApp = Omit<BuiltApp, 'listen'> & {
  inject: InjectCall;
  listen(options: unknown): Promise<string>;
};

type SetupInjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};

type SetupApp = {
  services?: unknown;
  inject?: (options: SetupInjectOptions) => Promise<{ statusCode: number; payload: string }>;
};

type SeedAppEnv = {
  app: TestApp;
  db: PlatformDatabase;
  dir: string;
  key: Buffer | null;
};

type CreateB5bOptions = {
  withSecretKey?: boolean;
  withAdmin?: boolean;
  seed?: ((env: SeedAppEnv) => unknown) | null;
  fetchImpl?: typeof fetch;
  [key: string]: unknown;
};

type B5bRequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  origin?: string | null;
};

type B5bResponse = {
  status: number;
  headers: Record<string, string>;
  text: string;
  json: ReturnType<typeof JSON.parse>;
};

type B5bContext = {
  app: TestApp;
  db: PlatformDatabase;
  dir: string;
  key: Buffer | null;
  cookie: string;
  listen(): Promise<string>;
  request(method: string, url: string, options?: B5bRequestOptions): Promise<B5bResponse>;
};

type CloseableB5b = {
  app?: { close?: () => Promise<unknown> } | null;
  db?: { close?: () => unknown } | null;
  dir?: string | null;
};

type CsrfState = {
  csrfToken: string;
  csrfCookie: string;
};

type StubOptions = {
  toolCount?: number;
  toolNames?: string[] | null;
  callResult?: unknown;
  callDelayMs?: number;
  failCall?: boolean;
  failMessage?: string;
  authorized?: boolean;
  [key: string]: unknown;
};

type StubState = {
  toolCount: number;
  toolNames: string[] | null;
  callResult: unknown;
  callDelayMs: number;
  failCall: boolean;
  failMessage: string;
  authorized: boolean;
  calls: string[];
  urls: string[];
};

type StubMessage = {
  id?: unknown;
  method?: string;
  params?: { name?: string };
} | null;

type StubHeaders = Record<string, string>;

type RpcOptions = {
  token?: string;
  headers?: Record<string, string>;
  method?: string;
};

type RpcResult = {
  response: Response;
  text: string;
  json: ReturnType<typeof JSON.parse>;
  headers: Headers;
};

type StreamReader = {
  readUntil(needle: string, timeoutMs: number): Promise<string>;
  pump(durationMs: number): Promise<void>;
  readonly text: string;
  close(): Promise<void>;
};

type LoopbackFetch = {
  fetchImpl: typeof fetch;
  calls: string[];
};

export function makeTempDir(prefix = 'subdeck-b5b-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

export function sessionCookie(response: {
  statusCode?: number;
  payload?: string;
  headers?: Record<string, string | string[] | undefined> | null;
}): string {
  const raw = response.headers?.['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value || '').split(';')[0];
}

export async function setupAdmin(
  app: SetupApp,
  {
    username = 'admin',
    password = 'admin-pass-123',
  }: { username?: string; password?: string } = {},
): Promise<{ cookie: string; username: string; password: string }> {
  const inject = app.inject?.bind(app);
  if (!inject) throw new Error('setupAdmin 需要 app.inject');
  const res = await inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password }),
  });
  if (res.statusCode !== 201) throw new Error(`setup 失败：${res.statusCode} ${res.payload}`);
  return { cookie: sessionCookie(res), username, password };
}

async function loadCsrf(app: TestApp, cookie: string): Promise<CsrfState> {
  const me = await app.inject({
    method: 'GET',
    url: '/api/v1/auth/me',
    headers: { cookie },
  });
  let csrfToken;
  try {
    csrfToken = JSON.parse(me.payload).data.csrfToken;
  } catch {
    csrfToken = '';
  }
  const raw = me.headers['set-cookie'];
  const text = Array.isArray(raw) ? raw.join(';') : String(raw || '');
  const match = /(?:^|,\s*)_csrf=([^;,]+)/.exec(text);
  return { csrfToken, csrfCookie: match ? `_csrf=${match[1]}` : '' };
}

function makeB5bRequest(
  app: TestApp,
  auth: { cookie: string; csrfToken?: string; csrfCookie?: string },
) {
  return async (
    method: string,
    url: string,
    { body, headers = {}, origin = null }: B5bRequestOptions = {},
  ) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const requestHeaders: Record<string, string | string[]> = {};
    const cookieHeader = [auth.cookie, auth.csrfCookie].filter(Boolean).join('; ');
    if (cookieHeader) requestHeaders.cookie = cookieHeader;
    if (payload !== undefined) {
      requestHeaders['content-type'] = 'application/json';
      requestHeaders.origin = origin || 'http://localhost';
      if (auth.csrfToken) requestHeaders['x-csrf-token'] = auth.csrfToken;
    }
    Object.assign(requestHeaders, headers);
    const response = await app.inject({
      method,
      url,
      headers: requestHeaders,
      ...(payload === undefined ? {} : { payload }),
    });
    let json;
    try {
      json = response.payload ? JSON.parse(response.payload) : null;
    } catch {
      json = null;
    }
    return {
      status: response.statusCode,
      headers: response.headers,
      text: response.payload,
      json,
    };
  };
}

export async function createB5bApp(options: CreateB5bOptions = {}): Promise<B5bContext> {
  const {
    withSecretKey = true,
    withAdmin = false,
    seed = null,
    fetchImpl = globalThis.fetch,
    ...appOptions
  } = options;
  const dir = makeTempDir();
  const context: CloseableB5b = { dir };
  try {
    const key = withSecretKey ? generateSecretKey(path.join(dir, 'secret.key')) : null;
    const { db } = initDb({ dataDir: dir });
    context.db = db;
    const app = (await buildApp({ db, dataDir: dir, fetchImpl, ...appOptions })) as TestApp;
    context.app = app;
    const env = { app, db, dir, key };
    if (seed) await seed(env);
    const auth: { cookie: string; csrfToken?: string; csrfCookie?: string } = { cookie: '' };
    if (withAdmin) {
      ({ cookie: auth.cookie } = await setupAdmin(app));
      const csrf = await loadCsrf(app, auth.cookie);
      auth.csrfToken = csrf.csrfToken;
      auth.csrfCookie = csrf.csrfCookie;
    }
    return {
      ...env,
      cookie: auth.cookie,
      async listen(): Promise<string> {
        const address = await app.listen({ port: 0, host: '127.0.0.1' });
        return address.replace(/\/+$/, '');
      },
      request: makeB5bRequest(app, auth),
    };
  } catch (err) {
    await closeB5b(context);
    throw err;
  }
}

export async function closeB5b(context: CloseableB5b): Promise<void> {
  try {
    await context?.app?.close?.();
  } finally {
    try {
      context?.db?.close?.();
    } finally {
      if (context?.dir) fs.rmSync(context.dir, { recursive: true, force: true });
    }
  }
}

function createStubState(options: StubOptions): StubState {
  const {
    toolCount = 6,
    toolNames = null,
    callResult = null,
    callDelayMs = 0,
    failCall = false,
    failMessage = 'stub failure https://secret.example/x',
    authorized = true,
  } = options;
  return {
    toolCount,
    toolNames,
    callResult,
    callDelayMs,
    failCall,
    failMessage,
    authorized,
    calls: [],
    urls: [],
  };
}

function stubHeaders(): StubHeaders {
  return { 'content-type': 'application/json', 'mcp-session-id': 'b5b-stub' };
}

function replyStubResult(
  res: ServerResponse,
  headers: StubHeaders,
  id: unknown,
  result: unknown,
): void {
  res.writeHead(200, headers).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
}

function replyStubError(
  res: ServerResponse,
  headers: StubHeaders,
  id: unknown,
  error: unknown,
): void {
  res.writeHead(200, headers).end(JSON.stringify({ jsonrpc: '2.0', id, error }));
}

function parseStubMessage(body: string): StubMessage {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function stubToolNames(state: StubState): string[] {
  if (state.toolNames) return state.toolNames;
  return Array.from(
    { length: state.toolCount },
    (_, index) => `tool-${String(index + 1).padStart(4, '0')}`,
  );
}

function handleStubToolsCall(
  state: StubState,
  message: NonNullable<StubMessage>,
  res: ServerResponse,
  headers: StubHeaders,
): void {
  const finish = () => {
    if (state.failCall) {
      replyStubError(res, headers, message.id, {
        code: -32000,
        message: state.failMessage,
      });
      return;
    }
    replyStubResult(
      res,
      headers,
      message.id,
      state.callResult || { content: [{ type: 'text', text: `called:${message.params?.name}` }] },
    );
  };
  if (state.callDelayMs > 0) setTimeout(finish, state.callDelayMs);
  else finish();
}

function handleStubMessage(
  state: StubState,
  message: StubMessage,
  res: ServerResponse,
  headers: StubHeaders,
): void {
  if (!state.authorized) {
    res.writeHead(401, headers).end();
    return;
  }
  if (!message || message.id === undefined) {
    res.writeHead(202, headers).end();
    return;
  }
  if (message.method === undefined) {
    replyStubError(res, headers, message.id, { code: -32601, message: 'Method not found' });
    return;
  }
  state.calls.push(message.method);
  if (message.method === 'initialize') {
    replyStubResult(res, headers, message.id, {
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'b5b-stub', version: '1.0.0' },
    });
    return;
  }
  if (message.method === 'tools/list') {
    replyStubResult(res, headers, message.id, {
      tools: stubToolNames(state).map((name) => ({
        name,
        description: name,
        inputSchema: { type: 'object', properties: {} },
      })),
    });
    return;
  }
  if (message.method === 'tools/call') {
    handleStubToolsCall(state, message, res, headers);
    return;
  }
  replyStubError(res, headers, message.id, { code: -32601, message: 'Method not found' });
}

function readStubBody(req: IncomingMessage, onBody: (body: string) => void): void {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => onBody(body));
}

function handleStubRequest(state: StubState, req: IncomingMessage, res: ServerResponse): void {
  readStubBody(req, (body) => {
    state.urls.push(req.url || '');
    handleStubMessage(state, parseStubMessage(body), res, stubHeaders());
  });
}

/**
 * 回环 MCP 上游 stub：initialize / tools/list（可配工具数）/ tools/call。
 * 记录 method 命中与收到的 URL；不访问任何真实外网。
 */
export async function startMcpStub(options: StubOptions = {}): Promise<{
  url: string;
  port: number;
  calls: string[];
  urls: string[];
  close(): Promise<void>;
}> {
  const state = createStubState(options);
  const server = http.createServer((req, res) => handleStubRequest(state, req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  // 边界：Node server.address() 的联合类型；本 stub 固定监听 TCP 回环端口。
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    calls: state.calls,
    urls: state.urls,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

/** 只允许回环地址的 fetch 守卫：证明测试 0 真实外网。 */
export function createLoopbackFetch(handler: typeof fetch = globalThis.fetch): LoopbackFetch {
  const calls: string[] = [];
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(url));
    calls.push(parsed.href);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error(`测试禁止真实外网：${parsed.hostname}`);
    }
    return handler(url, init);
  };
  return { fetchImpl, calls };
}

/** 网关 RPC 请求（真实回环端口）。 */
export async function rpc(
  base: string,
  pathName: string,
  payload: unknown,
  { token, headers = {}, method = 'POST' }: RpcOptions = {},
): Promise<RpcResult> {
  const body =
    method === 'GET' || method === 'DELETE'
      ? undefined
      : typeof payload === 'string'
        ? payload
        : JSON.stringify(payload);
  const response = await fetch(`${base}${pathName}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body,
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json, headers: response.headers };
}

/**
 * 无损 SSE 读取器：后台持续 read（不做 read/timeout 竞速，避免孤儿 read）。
 */
export function streamReader(response: { body: ReadableStream<Uint8Array> }): StreamReader {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let stopped = false;
  const pump = (async () => {
    while (!stopped) {
      const { done, value } = await reader.read();
      if (value) buffer += decoder.decode(value, { stream: true });
      if (done) break;
    }
  })();
  pump.catch((): null => null);
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  return {
    async readUntil(needle, timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (buffer.includes(needle)) return buffer;
        await sleep(50);
      }
      return buffer;
    },
    async pump(durationMs) {
      const deadline = Date.now() + durationMs;
      while (Date.now() < deadline) await sleep(50);
    },
    get text() {
      return buffer;
    },
    async close() {
      stopped = true;
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
    },
  };
}

export function countNeedle(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** 读取 create 响应里的资源/聚合对象。 */
export function dataOf(result: { json?: { data?: unknown } } | null): unknown {
  return result?.json?.data;
}

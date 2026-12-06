/*
 * B5b 测试底座：临时 3.0 库 + secret.key + buildApp + 管理员会话 + 回环 MCP stub。
 * 所有目录在 /tmp 下，close 时删除；不读写仓库 data/ 或生产 secret.key。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../src/platform/db.js';
import { generateSecretKey } from '../../src/platform/crypto.js';
import { buildApp } from '../../src/composition/fastify-app.js';

export function makeTempDir(prefix = 'subdeck-b5b-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

export function sessionCookie(response) {
  const raw = response.headers['set-cookie'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return String(value || '').split(';')[0];
}

export async function setupAdmin(app, { username = 'admin', password = 'admin-pass-123' } = {}) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username, password }),
  });
  if (res.statusCode !== 201) throw new Error(`setup 失败：${res.statusCode} ${res.payload}`);
  return { cookie: sessionCookie(res), username, password };
}

async function loadCsrf(app, cookie) {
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

export async function createB5bApp(options = {}) {
  const {
    withSecretKey = true,
    withAdmin = false,
    seed = null,
    fetchImpl = globalThis.fetch,
    ...appOptions
  } = options;
  const dir = makeTempDir();
  const key = withSecretKey ? generateSecretKey(path.join(dir, 'secret.key')) : null;
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({ db, dataDir: dir, fetchImpl, ...appOptions });
  const env = { app, db, dir, key };
  if (seed) await seed(env);
  let cookie = '';
  let csrfToken;
  let csrfCookie;
  if (withAdmin) {
    ({ cookie } = await setupAdmin(app));
    ({ csrfToken, csrfCookie } = await loadCsrf(app, cookie));
  }
  return {
    ...env,
    cookie,
    async listen() {
      const address = await app.listen({ port: 0, host: '127.0.0.1' });
      return address.replace(/\/+$/, '');
    },
    async request(method, url, { body, headers = {}, origin = null } = {}) {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const response = await app.inject({
        method,
        url,
        headers: {
          ...(() => {
            const cookieHeader = [cookie, csrfCookie].filter(Boolean).join('; ');
            return cookieHeader ? { cookie: cookieHeader } : {};
          })(),
          ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
          ...(payload === undefined ? {} : { origin: origin || 'http://localhost' }),
          ...(payload === undefined || !csrfToken ? {} : { 'x-csrf-token': csrfToken }),
          ...headers,
        },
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
    },
  };
}

export async function closeB5b(context) {
  try {
    await context?.app?.close();
  } finally {
    try {
      context?.db?.close();
    } finally {
      if (context?.dir) fs.rmSync(context.dir, { recursive: true, force: true });
    }
  }
}

function createStubState(options) {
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

function stubHeaders() {
  return { 'content-type': 'application/json', 'mcp-session-id': 'b5b-stub' };
}

function replyStubResult(res, headers, id, result) {
  res.writeHead(200, headers).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
}

function replyStubError(res, headers, id, error) {
  res.writeHead(200, headers).end(JSON.stringify({ jsonrpc: '2.0', id, error }));
}

function parseStubMessage(body) {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function stubToolNames(state) {
  if (state.toolNames) return state.toolNames;
  return Array.from(
    { length: state.toolCount },
    (_, index) => `tool-${String(index + 1).padStart(4, '0')}`,
  );
}

function handleStubToolsCall(state, message, res, headers) {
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

function handleStubMessage(state, message, res, headers) {
  if (!state.authorized) {
    res.writeHead(401, headers).end();
    return;
  }
  if (!message || message.id === undefined) {
    res.writeHead(202, headers).end();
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

function readStubBody(req, onBody) {
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => onBody(body));
}

function handleStubRequest(state, req, res) {
  readStubBody(req, (body) => {
    state.urls.push(req.url || '');
    handleStubMessage(state, parseStubMessage(body), res, stubHeaders());
  });
}

/**
 * 回环 MCP 上游 stub：initialize / tools/list（可配工具数）/ tools/call。
 * 记录 method 命中与收到的 URL；不访问任何真实外网。
 */
export async function startMcpStub(options = {}) {
  const state = createStubState(options);
  const server = http.createServer((req, res) => handleStubRequest(state, req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    calls: state.calls,
    urls: state.urls,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

/** 只允许回环地址的 fetch 守卫：证明测试 0 真实外网。 */
export function createLoopbackFetch(handler = globalThis.fetch) {
  const calls = [];
  const fetchImpl = async (url, init) => {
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
export async function rpc(base, pathName, payload, { token, headers = {}, method = 'POST' } = {}) {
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
export function streamReader(response) {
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
  pump.catch(() => null);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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

export function countNeedle(text, needle) {
  return text.split(needle).length - 1;
}

/** 读取 create 响应里的资源/聚合对象。 */
export function dataOf(result) {
  return result?.json?.data;
}

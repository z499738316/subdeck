/*
 * P1a 1a FetchModels（01 §3.5 / AC-1a-04）：真实 server + mock 上游。
 * - GET {baseUrl}/v1/models，只读、不写资源/用量/计费；
 * - apiKey 优先，否则第一个启用密钥；auth=none 不发送；
 * - 401/403、非 JSON、空列表、网络/重定向、缺 baseUrl 的可读错误；
 * - 响应去重/trim、不返回密钥。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-fetch-http-'));
// 3.0 空库不生成 secret.key；写 API Key 需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
let mock: http.Server | null = null;
let mockPort = 0;
const seen: Array<{ url: string; authorization: string }> = [];

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const running = child;
  assert.ok(running);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (running.exitCode !== null) throw new Error(`临时服务提前退出：\n${serverLog}`);
    try {
      const response = await fetch(`${base}/api/v1/auth/me`);
      if (response.ok) return;
    } catch {
      /* 未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(
  pathname: string,
  { method = 'GET', body }: { method?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON */
  }
  return { response, text, json };
}

function mockHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = String(req.url || '');
  seen.push({ url, authorization: req.headers.authorization || '' });
  if (url === '/v1/models') {
    const body = JSON.stringify({
      object: 'list',
      data: [{ id: ' model-a ' }, { id: 'model-b' }, { id: 'model-a' }, { id: '' }],
    });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
    return;
  }
  if (url === '/authed/v1/models') {
    if (req.headers.authorization !== 'Bearer sk-fetch-first') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":"bad key"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"data":[{"id":"ok-model"}]}');
    return;
  }
  if (url === '/text/v1/models') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html>not json</html>');
    return;
  }
  if (url === '/empty/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"data":[]}');
    return;
  }
  if (url === '/redirect/v1/models') {
    res.writeHead(302, { location: '/v1/models' });
    res.end();
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"error":"not found"}');
}

async function createResource(ai: Record<string, unknown>, name: string) {
  const response = await api('/api/v1/resources', {
    method: 'POST',
    body: { name, kind: 'ai_model', ai },
  });
  assert.equal(response.response.status, 201, response.text);
  return response.json.data.resource;
}

function aiBase(overrides: Record<string, unknown> = {}) {
  return {
    baseUrl: `http://127.0.0.1:${mockPort}`,
    auth: 'none',
    model: 'mock-chat',
    modelType: 'chat',
    endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    ...overrides,
  };
}

test.before(async () => {
  const mockServer = http.createServer(mockHandler);
  mock = mockServer;
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  mockPort = (mockServer.address() as { port: number }).port;
  const port = await freePort();
  child = spawn(process.execPath, ['dist/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      ADMIN_PASSWORD: 'fetch-test-password',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.ok(child.stdout);
  assert.ok(child.stderr);
  child.stdout.on('data', (chunk) => (serverLog += chunk));
  child.stderr.on('data', (chunk) => (serverLog += chunk));
  base = `http://127.0.0.1:${port}`;
  await waitForServer();
  const login = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'fetch-test-password' }),
  });
  cookie = login.headers.get('set-cookie')?.split(';')[0] || '';
  assert.ok(cookie);
});

test.after(async () => {
  const running = child;
  if (running) {
    running.kill('SIGTERM');
    await new Promise((resolve) => running.once('exit', resolve));
  }
  const mockServer = mock;
  if (mockServer) await new Promise((resolve) => mockServer.close(resolve));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('auth=none：GET /v1/models，去重/trim，空 ID 忽略；不写资源/用量', async () => {
  const resource = await createResource(aiBase(), 'fetch-none');
  const before = await api(`/api/v1/resources/${resource.id}`);
  const result = await api('/api/v1/ai/models/actions/fetch', {
    method: 'POST',
    body: { resourceId: resource.id, baseUrl: aiBase().baseUrl, auth: 'none' },
  });
  assert.equal(result.response.status, 200, result.text);
  assert.deepEqual(
    result.json.data.models.map((item: { id: string }) => item.id),
    ['model-a', 'model-b'],
  );
  assert.equal(result.json.data.count, 2);
  assert.ok(result.json.data.ok);
  assert.ok(!result.text.includes('sk-'));
  const after = await api(`/api/v1/resources/${resource.id}`);
  assert.deepEqual(after.json.data.ai.models, before.json.data.ai.models);
  const db = new Database(path.join(dataDir, 'subdeck.db'));
  const counters = db.prepare('SELECT COUNT(*) AS count FROM ai_usage_counters').get();
  db.close();
  assert.ok(counters);
  assert.equal(Number(counters.count), 0, 'FetchModels 不写用量');
});

test('auth=auto：使用第一个启用密钥；提交 apiKey 优先', async () => {
  const resource = await createResource(
    aiBase({
      baseUrl: `http://127.0.0.1:${mockPort}/authed`,
      auth: 'auto',
      apiKey: 'sk-fetch-first',
    }),
    'fetch-auto',
  );
  const viaStored = await api('/api/v1/ai/models/actions/fetch', {
    method: 'POST',
    body: { resourceId: resource.id, baseUrl: `http://127.0.0.1:${mockPort}/authed`, auth: 'auto' },
  });
  assert.equal(viaStored.response.status, 200, viaStored.text);
  assert.deepEqual(viaStored.json.data.models, [{ id: 'ok-model' }]);
  const viaSubmitted = await api('/api/v1/ai/models/actions/fetch', {
    method: 'POST',
    body: {
      resourceId: resource.id,
      baseUrl: `http://127.0.0.1:${mockPort}/authed`,
      auth: 'auto',
      apiKey: 'sk-fetch-first',
    },
  });
  assert.equal(viaSubmitted.response.status, 200, viaSubmitted.text);
  assert.ok(
    seen.some(
      (item) =>
        item.url.includes('/authed/v1/models') && item.authorization.includes('sk-fetch-first'),
    ),
  );
});

test('错误：401、非 JSON、空列表、重定向、缺 baseUrl 均不静默成功', async () => {
  const resource = await createResource(aiBase(), 'fetch-errors');
  const headers401 = await api('/api/v1/ai/models/actions/fetch', {
    method: 'POST',
    body: { resourceId: resource.id, baseUrl: `http://127.0.0.1:${mockPort}/authed`, auth: 'none' },
  });
  assert.equal(headers401.response.status, 502, headers401.text);
  assert.equal(headers401.json.error.code, 'upstream_error');
  assert.equal(headers401.json.error.details.reason, 'auth');

  const text = await api('/api/v1/ai/models/actions/fetch', {
    method: 'POST',
    body: { resourceId: resource.id, baseUrl: `http://127.0.0.1:${mockPort}/text`, auth: 'none' },
  });
  assert.equal(text.response.status, 502, text.text);
  assert.equal(text.json.error.code, 'upstream_error');

  const empty = await api('/api/v1/ai/models/actions/fetch', {
    method: 'POST',
    body: { resourceId: resource.id, baseUrl: `http://127.0.0.1:${mockPort}/empty`, auth: 'none' },
  });
  assert.equal(empty.response.status, 200, empty.text);
  assert.equal(empty.json.data.count, 0);

  const redirect = await api('/api/v1/ai/models/actions/fetch', {
    method: 'POST',
    body: {
      resourceId: resource.id,
      baseUrl: `http://127.0.0.1:${mockPort}/redirect`,
      auth: 'none',
    },
  });
  assert.equal(redirect.response.status, 502, redirect.text);
  assert.equal(redirect.json.error.code, 'upstream_error');

  const missing = await api('/api/v1/ai/models/actions/fetch', {
    method: 'POST',
    body: { resourceId: resource.id, baseUrl: '', auth: 'none' },
  });
  assert.equal(missing.response.status, 422, missing.text);
  assert.equal(missing.json.error.code, 'validation_failed');
});

test('未登录不能调用 FetchModels', async () => {
  const response = await fetch(`${base}/api/v1/ai/models/actions/fetch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(response.status, 401);
});

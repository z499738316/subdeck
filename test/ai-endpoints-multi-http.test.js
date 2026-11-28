import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

/*
 * 修复「新建 AI 模型只能配置单个端点」的真实 HTTP 回归：
 * 1. 管理端 API 创建含 anthropic + openai 两个端点的 chat 模型，读回与列表一致；
 * 2. 非对话模型提交多个端点仍被后端拒绝（保持单端点契约）；
 * 3. 重复端点类型被拒绝。
 * 所有测试数据在临时 DATA_DIR 内，结束后删除资源并核对列表。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-endpoints-http-'));
let child = null;
let base = '';
let cookie = '';
let serverLog = '';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 服务尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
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

function baseAi(overrides = {}) {
  return {
    modelType: 'chat',
    capabilities: [],
    typeConfig: {},
    limits: {},
    baseUrl: 'https://api.example.com',
    model: 'multi-endpoint-model',
    auth: 'auto',
    apiKey: 'http-test-key-not-real',
    allowPrivate: false,
    ...overrides,
  };
}

test.before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      AI_THINKING_MODE: 'off',
      PROXY_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });

  await waitForServer();
  const setup = await api('/api/auth/setup', {
    method: 'POST',
    body: { username: 'endpointtest', password: 'endpoint-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers.getSetCookie().map((item) => item.split(';')[0]).join('; ');
  assert.ok(cookie);
});

test.after(async () => {
  if (child) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('HTTP：创建含 2 个端点的对话模型并读取校验', async () => {
  const endpoints = [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ];
  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'HTTP 多端点对话模型',
      slug: 'http-multi-endpoint-chat',
      kind: 'ai_model',
      enabled: true,
      ai: baseAi({ endpoints }),
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const id = created.json.resource.id;
  assert.deepEqual(created.json.resource.ai.endpoints, endpoints);
  assert.equal(created.json.resource.ai.modelType, 'chat');
  assert.equal(created.json.resource.ai.protocol, 'anthropic');

  const read = await api(`/api/resources/${id}`);
  assert.equal(read.response.status, 200, read.text);
  assert.deepEqual(read.json.resource.ai.endpoints, endpoints, '读取应完整回显两个端点');

  const list = await api('/api/resources');
  const card = (list.json.items || []).find((item) => item.id === id);
  assert.ok(card, '资源列表应包含新建的多端点模型');
  assert.deepEqual(card.ai.endpoints, endpoints);

  const removed = await api(`/api/resources/${id}`, { method: 'DELETE' });
  assert.equal(removed.response.status, 200, removed.text);
  const after = await api('/api/resources');
  assert.equal(
    (after.json.items || []).some((item) => item.id === id),
    false,
    '测试资源应清理干净'
  );
});

test('HTTP：非对话模型仍只允许 1 个端点', async () => {
  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'HTTP 多端点向量模型',
      slug: 'http-multi-endpoint-embedding',
      kind: 'ai_model',
      enabled: true,
      ai: baseAi({
        modelType: 'embedding',
        model: 'bge-m3',
        endpoints: [
          { name: 'Embeddings', type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
          { name: 'Rerank', type: 'jina-rerank', path: '/v1/rerank', method: 'POST' },
        ],
      }),
    },
  });
  assert.equal(created.response.status, 400, created.text);
  assert.match(created.json.error.message, /只能有 1 条端点/);
});

test('HTTP：重复端点类型被拒绝', async () => {
  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'HTTP 重复端点模型',
      slug: 'http-duplicate-endpoint-chat',
      kind: 'ai_model',
      enabled: true,
      ai: baseAi({
        endpoints: [
          { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
          { name: 'Anthropic 2', type: 'anthropic', path: '/v1/messages', method: 'POST' },
        ],
      }),
    },
  });
  assert.equal(created.response.status, 400, created.text);
  assert.match(created.json.error.message, /重复/);
});

test('HTTP：单端点对话模型创建与读取不回归', async () => {
  const endpoints = [
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ];
  const created = await api('/api/resources', {
    method: 'POST',
    body: {
      name: 'HTTP 单端点对话模型',
      slug: 'http-single-endpoint-chat',
      kind: 'ai_model',
      enabled: true,
      ai: baseAi({ endpoints }),
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const id = created.json.resource.id;
  const read = await api(`/api/resources/${id}`);
  assert.equal(read.response.status, 200, read.text);
  assert.deepEqual(read.json.resource.ai.endpoints, endpoints);

  const removed = await api(`/api/resources/${id}`, { method: 'DELETE' });
  assert.equal(removed.response.status, 200, removed.text);
});

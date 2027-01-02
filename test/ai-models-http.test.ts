/*
 * AI 多模型 P1a（01 AC-01/02/03/06 + AC-09 后端）端到端：
 * 资源内多条目按客户端模型名命中，上游收到映射名；停用条目 404 且 0 次上游；
 * /v1/models 按条目展开；access_logs.model=逻辑名、upstream_model=实际发送名；
 * 旧单模型资源（只提交 ai.model）读取/转发与改造前等价。
 *
 * 用临时 DATA_DIR 启动真实 server + 本地 mock 上游，不碰仓库 data/ 与生产。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { cleanupTempDir, createTempDir } from './helpers/temp-dir.ts';
import { generateSecretKey } from '../src/platform/crypto.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_PREFIX = 'subdeck-ai-models-http-';
const dataDir = createTempDir(DATA_PREFIX);
// 3.0 空库不生成 secret.key；写 API Key 需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));
const TOKEN = 'ai-models-http-token';
const UPSTREAM_KEY = 'ai-models-http-upstream-key';
const SLUG = 'ai-models-http';
const AGG = 'ai-models-http-agg';

type RecordedRequest = {
  method: string;
  url: string;
  body: { model?: string } | null;
};
type AccessLogEntry = { path?: string; model?: string; upstreamModel?: string };
type ModelEntry = {
  id: string;
  capabilities?: unknown;
  supported_endpoint_types?: string[];
  model_type?: string;
};

interface ApiOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

interface GatewayOptions extends ApiOptions {
  slug?: string;
}

let mock: http.Server | null = null;
let mockPort = 0;
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
const requests: RecordedRequest[] = [];

function entryOf(modelMap: Map<string, ModelEntry>, id: string): ModelEntry {
  const entry = modelMap.get(id);
  assert.ok(entry);
  return entry;
}

function lastRequest(): RecordedRequest {
  const entry = requests.at(-1);
  assert.ok(entry);
  return entry;
}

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

async function waitForServer(timeoutMs: number = 30_000) {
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
  const finalHeaders: Record<string, string> = { ...headers };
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

async function gateway(
  pathname: string,
  { method = 'GET', body, slug = AGG, headers: extraHeaders = {} }: GatewayOptions = {},
) {
  const headers: Record<string, string> = { ...extraHeaders };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}/ai/${slug}${pathname}`, {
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

function handleMockEnd(req: http.IncomingMessage, res: http.ServerResponse, raw: string) {
  let body;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = raw;
  }
  assert.ok(req.url);
  assert.ok(req.method);
  requests.push({ method: req.method, url: req.url, body });
  if (req.url === '/v1/chat/completions' || req.url === '/custom/chat') {
    sendJson(res, 200, {
      id: 'chatcmpl-multi',
      object: 'chat.completion',
      model: `response-${body?.model || ''}`,
      choices: [
        { index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' },
      ],
      usage: { prompt_tokens: 7, completion_tokens: 2 },
    });
    return;
  }
  if (req.url === '/v1/embeddings' || req.url === '/custom/embeddings') {
    sendJson(res, 200, {
      object: 'list',
      model: body?.model || '',
      data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
      usage: { prompt_tokens: 3, total_tokens: 3 },
    });
    return;
  }
  if (req.url === '/v1/messages/count_tokens') {
    sendJson(res, 200, { input_tokens: 5 });
    return;
  }
  sendJson(res, 404, { error: { message: 'not found' } });
}

async function startMock() {
  mock = http.createServer((req: http.IncomingMessage, res: http.ServerResponse) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => handleMockEnd(req, res, raw));
  });
  await listen(mock);
  mockPort = (mock.address() as { port: number }).port;
}

async function startServer() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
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
}

async function stopServer() {
  if (!child) return;
  const current = child;
  child = null;
  // 子进程已退出时不再等 'exit'（事件已错过会挂住），保证失败路径的 after 也能收尾。
  if (current.exitCode !== null) return;
  current.kill('SIGTERM');
  await new Promise((resolve) => current.once('exit', resolve));
}

// 子进程与 mock 都停止后再删临时 DATA_DIR；用例失败时 after 同样执行。
test.after(async () => {
  await stopServer();
  mock?.close();
  (cleanupTempDir as (dir: string, options: { prefix: string }) => void)(dataDir, {
    prefix: DATA_PREFIX,
  });
});

async function setupAdmin() {
  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    body: { username: 'multitest', password: 'multi-test-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie);
}

/** 多模型行：模型=上游名、映射=对外名；同类型两 chat 行不同 path/method、embedding 行独立端点、一条停用行。 */
function multiModelRows() {
  return [
    {
      model: 'chat-up',
      mappings: ['chat-logical'],
      enabled: true,
      type: 'chat',
      endpoints: [
        { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
        { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
      ],
    },
    {
      model: 'chat-alt-up',
      mappings: ['chat-alt-logical', 'chat-alt-alias'],
      enabled: true,
      type: 'chat',
      endpoints: [{ name: 'Chat', type: 'openai', path: '/custom/chat', method: 'GET' }],
    },
    {
      model: 'emb-up',
      mappings: ['emb-logical'],
      enabled: true,
      type: 'embedding',
      endpoints: [
        { name: 'Embeddings', type: 'embeddings', path: '/custom/embeddings', method: 'POST' },
      ],
    },
    {
      model: 'off-up',
      mappings: ['off-logical'],
      enabled: false,
      type: 'chat',
      endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    },
  ];
}

async function createMultiResource() {
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'Multi Model',
      slug: SLUG,
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        auth: 'bearer',
        apiKey: UPSTREAM_KEY,
        model: 'chat-logical',
        modelType: 'chat',
        models: multiModelRows(),
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
  const ai = created.json.data.resource.ai;
  assert.equal(ai.model, 'chat-logical');
  assert.equal(ai.models.length, 4);
  // 行端点原样回读：同类型两 chat 行各自 path/method，embedding 行独立端点
  assert.deepEqual(ai.models[0].endpoints, [
    { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ]);
  assert.deepEqual(ai.models[1].endpoints, [
    { name: 'Chat', type: 'openai', path: '/custom/chat', method: 'GET' },
  ]);
  assert.deepEqual(ai.models[2].endpoints, [
    { name: 'Embeddings', type: 'embeddings', path: '/custom/embeddings', method: 'POST' },
  ]);
  // 兼容镜像 ai.endpoints = 首个启用行端点
  assert.deepEqual(ai.endpoints, ai.models[0].endpoints);
  // 模型=上游名、映射=对外名；旧字段不出现
  assert.equal(ai.models[0].type, 'chat');
  assert.equal(ai.models[0].model, 'chat-up');
  assert.deepEqual(ai.models[0].mappings, ['chat-logical']);
  assert.deepEqual(ai.models[1].mappings, ['chat-alt-logical', 'chat-alt-alias']);
  assert.equal(Object.hasOwn(ai.models[0], 'upstream'), false);
  assert.equal(Object.hasOwn(ai.models[0], 'capabilities'), false);
  assert.equal(ai.models[3].enabled, false);
  return created.json.data.resource;
}

function multiModelAggregateTargets(resourceId: number) {
  return [
    { resourceId, model: 'chat-up', type: 'chat', mapping: 'chat-logical' },
    { resourceId, model: 'chat-alt-up', type: 'chat', mapping: 'chat-alt-logical' },
    { resourceId, model: 'chat-alt-up', type: 'chat', mapping: 'chat-alt-alias' },
    { resourceId, model: 'emb-up', type: 'embedding', mapping: 'emb-logical' },
    { resourceId, model: 'off-up', type: 'chat', mapping: 'off-logical' },
  ].map((target, index) => ({ ...target, priority: 100 - index, weight: 10 }));
}

async function createAggregate(slug: string, id: number) {
  const targets =
    multiResource && id === multiResource.id
      ? multiModelAggregateTargets(id)
      : [{ resourceId: id, model: 'legacy-model', type: 'chat', mapping: 'legacy-model' }];
  const created = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: `Agg ${slug}`,
      slug,
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: {
        mode: 'regular',
        targets: targets.map((target, index) => ({
          ...target,
          priority: 100 - index,
          weight: 10,
        })),
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
}

async function createLegacyResource() {
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'Legacy Single',
      slug: 'ai-models-legacy',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        auth: 'bearer',
        apiKey: UPSTREAM_KEY,
        model: 'legacy-model',
        modelType: 'chat',
        endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
  return created.json.data.resource;
}

async function findAccessRow(
  pathname: string,
  predicate: (entry: AccessLogEntry) => boolean = () => true,
  attempts = 30,
) {
  for (let i = 0; i < attempts; i += 1) {
    const listed = await api('/api/v1/logs/access?kind=ai&range=24h&pageSize=50');
    const row = (listed.json?.data || []).find(
      (entry: AccessLogEntry) => entry.path === pathname && predicate(entry),
    );
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return null;
}

let multiResource: { id: number };

async function assertMultiResourceSaved() {
  multiResource = await createMultiResource();
  await createAggregate(AGG, multiResource.id);
  await createAggregate('ai-models-emb', multiResource.id);
  const legacy = await createLegacyResource();
  await createAggregate('ai-models-legacy-agg', legacy.id);
  assert.equal(legacy.ai.models.length, 1);
  assert.equal(legacy.ai.models[0].model, 'legacy-model');
  assert.equal(legacy.ai.model, 'legacy-model');
}

async function assertChatMappingForwarding() {
  // ① chat 命中 chat 条目：上游收到映射名与命中行端点 path/method
  const chat = await gateway('/v1/chat/completions?token=' + TOKEN, {
    method: 'POST',
    body: { model: 'chat-logical', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(chat.response.status, 200, chat.text);
  assert.equal(lastRequest().url, '/v1/chat/completions');
  assert.equal(lastRequest().method, 'POST');
  const chatBody = lastRequest().body;
  assert.ok(chatBody);
  assert.equal(chatBody.model, 'chat-up');
  const chatRow = await findAccessRow(`/ai/${AGG}/v1/chat/completions`);
  assert.ok(chatRow, '成功请求应写入访问日志');
  assert.equal(chatRow.model, 'chat-logical');
  assert.equal(chatRow.upstreamModel, 'chat-up');

  // ①b 同一行的第二个映射：同样按上游名转发
  const alias = await gateway('/v1/chat/completions?token=' + TOKEN, {
    method: 'POST',
    body: {
      model: 'chat-alt-alias',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'hi' }],
    },
  });
  assert.equal(alias.response.status, 200, alias.text);
  assert.equal(lastRequest().url, '/custom/chat');
  assert.equal(lastRequest().body, null, 'GET 端点不携带请求体');
  const aliasRow = await findAccessRow(
    `/ai/${AGG}/v1/chat/completions`,
    (entry) => entry.model === 'chat-alt-alias',
  );
  assert.ok(aliasRow, '映射别名应写入访问日志');
  assert.equal(aliasRow.upstreamModel, 'chat-alt-up');
}

async function assertChatAltAndDisabledRows() {
  // ② 同类型第二个 chat 行：用自己的 path/method，不串用第一行端点
  const alt = await gateway('/v1/chat/completions?token=' + TOKEN, {
    method: 'POST',
    body: {
      model: 'chat-alt-logical',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'hi' }],
    },
  });
  assert.equal(alt.response.status, 200, alt.text);
  assert.equal(lastRequest().url, '/custom/chat');
  assert.equal(lastRequest().method, 'GET');
  assert.equal(lastRequest().body, null, 'GET 端点不携带请求体');
  const altRow = await findAccessRow(
    `/ai/${AGG}/v1/chat/completions`,
    (entry) => entry.model === 'chat-alt-logical',
  );
  assert.ok(altRow, '第二个 chat 行应写入访问日志');
  assert.equal(altRow.upstreamModel, 'chat-alt-up');

  // ③ 停用条目：目标存在但不可用 → 503，且 0 次上游
  const before = requests.length;
  const disabled = await gateway('/v1/chat/completions?token=' + TOKEN, {
    method: 'POST',
    body: { model: 'off-logical', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(disabled.response.status, 503, disabled.text);
  assert.equal(requests.length, before, '停用条目不触达上游');
}

async function assertChatMappingAndDisabledRows() {
  await assertChatMappingForwarding();
  await assertChatAltAndDisabledRows();
}

async function assertCountTokensRowEndpoints() {
  // 只有命中 chat 行自身有 Anthropic 端点才走上游计数
  const countHeaders = { 'anthropic-version': '2023-06-01' };
  const count = await gateway('/v1/messages/count_tokens?token=' + TOKEN, {
    method: 'POST',
    headers: countHeaders,
    body: { model: 'chat-logical', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(count.response.status, 200, count.text);
  assert.equal(count.json.input_tokens, 5);
  assert.equal(lastRequest().url, '/v1/messages/count_tokens');
  const countBody = lastRequest().body;
  assert.ok(countBody);
  assert.equal(countBody.model, 'chat-up');
  // chat-alt 行只有 OpenAI 端点：0 次上游，回退本地估算
  const beforeEstimate = requests.length;
  const estimated = await gateway('/v1/messages/count_tokens?token=' + TOKEN, {
    method: 'POST',
    headers: countHeaders,
    body: { model: 'chat-alt-logical', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(estimated.response.status, 200, estimated.text);
  assert.equal(estimated.response.headers.get('x-subdeck-token-estimate'), '1');
  assert.equal(requests.length, beforeEstimate, '无 Anthropic 端点的行不触达上游');
}

async function assertEmbeddingMappingAndModels() {
  // ④ embedding 条目：上游收到 emb-up 与该行自定义端点，日志 model/upstream_model 分别为逻辑名/发送名
  const emb = await gateway('/v1/embeddings?token=' + TOKEN, {
    method: 'POST',
    body: { model: 'emb-logical', input: 'hello' },
    slug: 'ai-models-emb',
  });
  assert.equal(emb.response.status, 200, emb.text);
  const embReq = lastRequest();
  assert.equal(embReq.url, '/custom/embeddings');
  assert.equal(embReq.method, 'POST');
  assert.equal(embReq.body?.model, 'emb-up');
  const embRow = await findAccessRow('/ai/ai-models-emb/v1/embeddings');
  assert.ok(embRow, 'embedding 请求应写入访问日志');
  assert.equal(embRow.model, 'emb-logical');
  assert.equal(embRow.upstreamModel, 'emb-up');

  // ⑤ /v1/models 按条目展开（目标池覆盖全部类型）；supported_endpoint_types 来自各自行端点
  const models = await gateway('/v1/models?token=' + TOKEN);
  assert.deepEqual(
    models.json.data.map((item: ModelEntry) => item.id),
    ['chat-logical', 'chat-alt-logical', 'chat-alt-alias', 'emb-logical'],
  );
  for (const item of models.json.data) {
    assert.deepEqual(item.capabilities, [], '公开模型 list capabilities 恒为空数组');
  }
  const modelsById = new Map<string, ModelEntry>(
    models.json.data.map((item: ModelEntry): [string, ModelEntry] => [item.id, item]),
  );
  assert.deepEqual(entryOf(modelsById, 'chat-logical').supported_endpoint_types, [
    'openai',
    'anthropic',
  ]);
  assert.deepEqual(entryOf(modelsById, 'chat-alt-logical').supported_endpoint_types, ['openai']);
  assert.deepEqual(entryOf(modelsById, 'chat-alt-alias').supported_endpoint_types, ['openai']);
  assert.deepEqual(entryOf(modelsById, 'emb-logical').supported_endpoint_types, ['embeddings']);
  // 旧 scene 不再过滤：embedding 别名聚合同样暴露该资源的全部模型行。
  const embModels = await gateway('/v1/models?token=' + TOKEN, { slug: 'ai-models-emb' });
  assert.deepEqual(
    embModels.json.data.map((item: ModelEntry) => item.id),
    ['chat-logical', 'chat-alt-logical', 'chat-alt-alias', 'emb-logical'],
  );
  const embById = new Map<string, ModelEntry>(
    embModels.json.data.map((item: ModelEntry): [string, ModelEntry] => [item.id, item]),
  );
  assert.equal(entryOf(embById, 'emb-logical').model_type, 'embedding');
  assert.deepEqual(entryOf(embById, 'emb-logical').supported_endpoint_types, ['embeddings']);

  // 2.6.0 /info 不再下发 models[]/scene：只给 targets 的对外名/类型摘要，不泄露内部 id/权重。
  const info = await gateway('/?token=' + TOKEN);
  assert.equal(info.response.status, 200, info.text);
  assert.equal(Object.hasOwn(info.json, 'models'), false);
  assert.equal(Object.hasOwn(info.json, 'scene'), false);
  assert.ok(Array.isArray(info.json.targets));
  assert.ok(info.json.targets.length > 0);
  for (const target of info.json.targets) {
    assert.deepEqual(Object.keys(target).sort(), ['name', 'type']);
  }
  assert.equal(info.json.mode, 'regular');
}

async function assertLegacyResourceEquivalent() {
  // ⑤ 单模型旧资源：请求与响应模型名保持不变
  const legacyReq = await gateway('/v1/chat/completions?token=' + TOKEN, {
    method: 'POST',
    slug: 'ai-models-legacy-agg',
    body: { model: 'legacy-model', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(legacyReq.response.status, 200, legacyReq.text);
  const legacyBody = lastRequest().body;
  assert.ok(legacyBody);
  assert.equal(legacyBody.model, 'legacy-model');

  // 公开 /v1/models 的单模型 id 与升级前一致（映射默认同名，上游名不出现）。
  const legacyModels = await gateway('/v1/models?token=' + TOKEN, {
    slug: 'ai-models-legacy-agg',
  });
  assert.deepEqual(
    legacyModels.json.data.map((item: ModelEntry) => item.id),
    ['legacy-model'],
  );
  assert.equal(legacyModels.text.includes('"upstream"'), false);
}

test('AI 多模型 P1a：保存回读、按条目转发、停用 503、日志语义、/v1/models 与单模型等价', async () => {
  await startMock();
  await startServer();
  try {
    await setupAdmin();
    await assertMultiResourceSaved();
    await assertChatMappingAndDisabledRows();
    await assertCountTokensRowEndpoints();
    await assertEmbeddingMappingAndModels();
    await assertLegacyResourceEquivalent();
  } finally {
    await stopServer();
    mock?.close();
  }
});

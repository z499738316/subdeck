import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

/*
 * AC-08 真实 HTTP 回归：1.32.2 旧 AI 资源（openai /v1/chat/completions +
 * 模型名 bge-m3、ai_model_type 为空）在 1.33.0 启动迁移后必须仍可保存。
 *
 * 旧资源只有对话端点，模型名可能恰好带 embedding 关键词。推断必须先看
 * 端点语义：存在对话端点就是 chat，不能被 bge-m3 带偏；否则迁移会写入
 * embedding，与保留的对话端点冲突，哪怕只改描述也会 400。
 *
 * 只使用临时 DATA_DIR、随机端口和假 Key；结束后关闭服务并删除目录。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USERNAME = 'legacy-http-admin';
const PASSWORD = 'legacy-http-password-1330';
const bgeKey = 'legacy-http-fake-key-bge';
const gptKey = 'legacy-http-fake-key-gpt';

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

type ServerHandle = { child: ChildProcess; port: number; log: () => string };

async function startServer(dataDir: string, port: number) {
  const child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUB_DECK_HOLIDAY_SCHEDULER: '0',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let log = '';
  child.stdout.on('data', (chunk) => {
    log += chunk;
  });
  child.stderr.on('data', (chunk) => {
    log += chunk;
  });
  for (let i = 0; i < 300; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return { child, port, log: () => log };
    } catch {
      /* 等待启动 */
    }
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出：${log}`);
    }
    await sleep(100);
  }
  throw new Error(`临时服务未就绪：${log}`);
}

async function stopServer(handle: ServerHandle | null) {
  if (!handle) return;
  const { child } = handle;
  child.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, 10_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function api(
  base: string,
  cookie: string,
  url: string,
  {
    method = 'GET',
    body,
    headers = {},
  }: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...headers,
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { status: response.status, headers: response.headers, data, text };
}

async function login(base: string) {
  const response = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
  });
  await response.text();
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  assert.ok(cookie, `登录失败：${response.status}`);
  return cookie;
}

const legacyEndpoints = [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }];
/* 读取层会给端点补内置短名；DB 镜像列可能仍是无 name 的旧形状。 */
const expectedEndpoints = [
  { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
];

function legacyAi(model: string, apiKey: string) {
  return {
    protocol: 'openai',
    endpoints: legacyEndpoints,
    baseUrl: 'http://127.0.0.1:9/',
    model,
    auth: 'bearer',
    apiKey,
    allowPrivate: true,
    pricing: { mode: 'per_request', request: 0.02, multiplier: 1.5 },
  };
}

interface LegacyAi {
  protocol?: unknown;
  endpoints?: unknown;
  baseUrl?: unknown;
  model?: unknown;
  modelType?: unknown;
  capabilities?: unknown;
  typeConfig?: unknown;
  limits?: unknown;
  auth?: unknown;
  allowPrivate?: unknown;
  thinkingPolicy?: unknown;
  hasKey?: unknown;
  pricing?: unknown;
  budget?: unknown;
}

interface LegacyResource {
  name: string;
  slug: string;
  kind: string;
  enabled: boolean;
  description?: string;
  ai: LegacyAi;
}

function aiSnapshot(resource: { ai?: LegacyAi } | null) {
  const ai = resource?.ai || {};
  return {
    protocol: ai.protocol,
    endpoints: ai.endpoints,
    baseUrl: ai.baseUrl,
    model: ai.model,
    modelType: ai.modelType,
    capabilities: ai.capabilities,
    typeConfig: ai.typeConfig,
    limits: ai.limits,
    auth: ai.auth,
    allowPrivate: ai.allowPrivate,
    thinkingPolicy: ai.thinkingPolicy,
    hasKey: ai.hasKey,
    pricing: ai.pricing,
    budget: ai.budget,
  };
}

type ApiResult = Awaited<ReturnType<typeof api>>;

interface LegacyCtx {
  dataDir: string;
  handle: ServerHandle | null;
  base: string;
  port: number;
  cookie: string;
  bgeId: number;
  gptId: number;
  firstGet?: ApiResult;
  currentEtag?: string;
  descriptionResource?: LegacyResource;
  descriptionEtag?: string;
}

async function runLegacyMigrationHttpFlow() {
  const ctx: LegacyCtx = {
    dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-legacy-http-')),
    handle: null,
    base: '',
    port: 0,
    cookie: '',
    bgeId: 0,
    gptId: 0,
  };
  // 3.0 空库不生成 secret.key；写 API Key 需要配对 key（见 schema-3.0 §9）。
  generateSecretKey(path.join(ctx.dataDir, 'secret.key'));
  try {
    await createLegacyMigrationResources(ctx);
    await migrateLegacyChatResource(ctx);
    assert.ok(ctx.firstGet);
    await assertDescriptionSave(ctx, ctx.firstGet);
    await assertFullPayloadSave(ctx);
    await assertLegacyControlAndDatabase(ctx);
  } finally {
    await stopServer(ctx.handle);
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  }
}

async function createLegacyMigrationResources(ctx: LegacyCtx) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  ctx.handle = await startServer(ctx.dataDir, port);

  const setup = await fetch(`${base}/api/v1/auth/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: USERNAME, password: PASSWORD }),
  });
  await setup.text();
  assert.ok([200, 201].includes(setup.status), `初始化管理员失败：${setup.status}`);
  const cookie = await login(base);

  const createdBge = await api(base, cookie, '/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'legacy-bge',
      slug: 'legacy-bge',
      kind: 'ai_model',
      enabled: true,
      description: 'legacy row',
      ai: legacyAi('bge-m3', bgeKey),
    },
  });
  assert.equal(createdBge.status, 201, createdBge.text);
  const bgeId = createdBge.data.data.resource.id;

  const createdGpt = await api(base, cookie, '/api/v1/resources', {
    method: 'POST',
    body: {
      name: 'legacy-gpt',
      slug: 'legacy-gpt',
      kind: 'ai_model',
      enabled: true,
      ai: legacyAi('gpt-4o-mini', gptKey),
    },
  });
  assert.equal(createdGpt.status, 201, createdGpt.text);
  const gptId = createdGpt.data.data.resource.id;

  // 模拟 1.32.2 旧行：只有旧的对话端点与模型名，没有模型类型。
  await stopServer(ctx.handle);
  ctx.handle = null;
  const db = new Database(path.join(ctx.dataDir, 'subdeck.db'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare("UPDATE resources SET ai_model_type = '' WHERE id IN (?, ?)").run(bgeId, gptId);
  } finally {
    db.close();
  }
  ctx.base = base;
  ctx.port = port;
  ctx.cookie = cookie;
  ctx.bgeId = bgeId;
  ctx.gptId = gptId;
}

async function migrateLegacyChatResource(ctx: LegacyCtx) {
  // 第一次启动触发迁移回填。
  ctx.handle = await startServer(ctx.dataDir, ctx.port);
  ctx.cookie = await login(ctx.base);
  const firstGet = await api(ctx.base, ctx.cookie, `/api/v1/resources/${ctx.bgeId}`);
  assert.equal(firstGet.status, 200, firstGet.text);
  const firstAi = firstGet.data.data.ai;
  assert.equal(
    firstAi.modelType,
    'chat',
    `对话端点必须优先于模型名推断：${JSON.stringify(firstAi.endpoints)} model=${firstAi.model}`,
  );
  assert.deepEqual(firstAi.endpoints, expectedEndpoints, '迁移不得改端点 path/method，只补 name');
  assert.equal(firstAi.model, 'bge-m3');
  assert.equal(firstAi.models.length, 1);
  assert.equal(firstAi.models[0].model, 'bge-m3');
  assert.deepEqual(firstAi.models[0].mappings, ['bge-m3']);
  assert.deepEqual(firstAi.models[0].endpoints, expectedEndpoints);
  assert.equal(firstAi.hasKey, true);
  assert.equal(firstAi.pricing.mode, 'per_request');
  assert.equal(firstAi.pricing.request, 0.02);
  assert.equal(firstAi.pricing.multiplier, 1.5);
  assert.equal(firstAi.budget.enabled, false, '资源级预算不再由保存配置');

  // 第二次启动：迁移幂等，字段完全不变。
  await stopServer(ctx.handle);
  ctx.handle = await startServer(ctx.dataDir, ctx.port);
  ctx.cookie = await login(ctx.base);
  const secondGet = await api(ctx.base, ctx.cookie, `/api/v1/resources/${ctx.bgeId}`);
  assert.equal(secondGet.status, 200, secondGet.text);
  assert.equal(secondGet.data.data.ai.modelType, 'chat');
  assert.deepEqual(
    aiSnapshot(secondGet.data.data),
    aiSnapshot(firstGet.data.data),
    '重复启动不应改变迁移结果',
  );
  ctx.firstGet = firstGet;
  const secondEtag = secondGet.headers.get('etag');
  assert.ok(secondEtag);
  ctx.currentEtag = secondEtag;
}

async function assertDescriptionSave(ctx: LegacyCtx, firstGet: ApiResult) {
  assert.ok(ctx.currentEtag);
  // AC-08：仅改描述保存。
  const descriptionSave = await api(ctx.base, ctx.cookie, `/api/v1/resources/${ctx.bgeId}`, {
    method: 'PUT',
    headers: { 'if-match': ctx.currentEtag },
    body: { name: firstGet.data.data.name, description: 'legacy row edited' },
  });
  assert.equal(
    descriptionSave.status,
    200,
    `仅改描述必须 200：${descriptionSave.status} ${descriptionSave.text}`,
  );
  assert.equal(descriptionSave.data.data.resource.description, 'legacy row edited');
  assert.deepEqual(
    aiSnapshot(descriptionSave.data.data.resource),
    aiSnapshot(firstGet.data.data),
    '仅改描述不得丢失端点/Key/计费/预算/密钥策略',
  );
  ctx.descriptionResource = descriptionSave.data.data.resource;
  const descriptionEtag = descriptionSave.headers.get('etag');
  assert.ok(descriptionEtag);
  ctx.descriptionEtag = descriptionEtag;
}

async function assertFullPayloadSave(ctx: LegacyCtx) {
  // 按 UI 实际提交的完整资源再保存一次。
  const before = ctx.descriptionResource;
  assert.ok(before);
  const fullBody = {
    name: before.name,
    slug: before.slug,
    kind: before.kind,
    enabled: before.enabled,
    description: 'legacy row edited via full payload',
    ai: {
      protocol: before.ai.protocol,
      endpoints: before.ai.endpoints,
      baseUrl: before.ai.baseUrl,
      model: before.ai.model,
      auth: before.ai.auth,
      allowPrivate: before.ai.allowPrivate,
      modelType: before.ai.modelType,
      capabilities: before.ai.capabilities,
      typeConfig: before.ai.typeConfig,
      limits: before.ai.limits,
      pricing: before.ai.pricing,
      budget: before.ai.budget,
      thinkingPolicy: before.ai.thinkingPolicy,
    },
  };
  assert.ok(ctx.descriptionEtag);
  const fullSave = await api(ctx.base, ctx.cookie, `/api/v1/resources/${ctx.bgeId}`, {
    method: 'PUT',
    headers: { 'if-match': ctx.descriptionEtag },
    body: fullBody,
  });
  assert.equal(
    fullSave.status,
    200,
    `UI 完整 payload 必须 200：${fullSave.status} ${fullSave.text}`,
  );
  assert.equal(fullSave.data.data.resource.description, 'legacy row edited via full payload');
  assert.deepEqual(
    aiSnapshot(fullSave.data.data.resource),
    aiSnapshot(before),
    '完整 payload 保存不得丢失端点/Key/计费/预算/密钥策略',
  );
}

async function assertLegacyControlAndDatabase(ctx: LegacyCtx) {
  // 对照：旧资源 gpt-4o-mini 仍为 chat 且可保存。
  const gptGet = await api(ctx.base, ctx.cookie, `/api/v1/resources/${ctx.gptId}`);
  assert.equal(gptGet.status, 200, gptGet.text);
  assert.equal(gptGet.data.data.ai.modelType, 'chat');
  const gptEtag = gptGet.headers.get('etag');
  assert.ok(gptEtag);
  const gptSave = await api(ctx.base, ctx.cookie, `/api/v1/resources/${ctx.gptId}`, {
    method: 'PUT',
    headers: { 'if-match': gptEtag },
    body: { name: gptGet.data.data.name, description: 'control edited' },
  });
  assert.equal(gptSave.status, 200, gptSave.text);

  // 数据库落库类型与端点保持不变。
  await stopServer(ctx.handle);
  ctx.handle = null;
  const verifyDb = new Database(path.join(ctx.dataDir, 'subdeck.db'));
  try {
    verifyDb.exec('PRAGMA busy_timeout = 5000');
    const row = verifyDb
      .prepare('SELECT ai_model_type, ai_endpoints, ai_model FROM resources WHERE id = ?')
      .get(ctx.bgeId) as { ai_model_type: string; ai_endpoints: string; ai_model: string };
    assert.equal(row.ai_model_type, 'chat');
    assert.equal(row.ai_model, 'bge-m3');
    const keyRows = verifyDb
      .prepare('SELECT key_cipher FROM ai_upstream_keys WHERE resource_id = ?')
      .all(ctx.bgeId);
    assert.ok(
      keyRows.length > 0 && keyRows.every((item) => item.key_cipher),
      'Key 密文不得被保存流程清空',
    );
    assert.deepEqual(JSON.parse(row.ai_endpoints), expectedEndpoints);
  } finally {
    verifyDb.close();
  }
}

test(
  'AC-08 迁移旧资源保留 chat 类型，仅改描述与完整 payload 均可保存',
  { timeout: 180_000 },
  async () => {
    await runLegacyMigrationHttpFlow();
  },
);

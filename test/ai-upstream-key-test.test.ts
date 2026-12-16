/*
 * 2.6.6 功能批：单密钥测试（AC-09～AC-13 / R10–R17）。
 *
 * 覆盖：
 * - 路由未登录 401；只认路径 keyId 与可选 modelRowId，body 里的 baseUrl/apiKey 被忽略；
 * - 跨资源 keyId 404 且 0 上游请求；视频类型 400；
 * - 通过：使用指定密钥且只发一次请求，清除该密钥冷却与失败次数，其他密钥不变；
 * - 失败：401/429/500/超时/网络错误不改任何密钥状态；
 * - 响应/日志不含密钥明文与上游主机。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { generateSecretKey } from '../src/platform/crypto.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-key-test-'));
// 3.0 空库不生成 secret.key；写 API Key 需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));
process.env.DATA_DIR = dataDir;

const { startSyntheticInstance } = await import('./helpers/p2cd-instance.ts');
const { startFakeServer, sendJson } = await import('./helpers/fake-http-server.ts');
const { testAiUpstreamKey } = await import('../src/modules/ai-gateway/test-upstream.js');

type SqliteDatabase = InstanceType<typeof Database>;
type UpstreamKeyView = {
  id: number;
  cooldownUntil: string;
  failureCount: number;
  enabled: boolean;
  lastUsedAt: string;
};
type InstanceData = {
  resource: { id: number };
  key: { id: number };
  items: UpstreamKeyView[];
  ok: boolean;
  durationMs: number;
  status: number;
  errorKind: string;
  ai: unknown;
};
type InstanceResponse = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  body: { data: InstanceData; error: { code?: string } };
};
type InstanceRequestOptions = { method?: string; body?: unknown; auth?: boolean };
type Instance = Omit<Awaited<ReturnType<typeof startSyntheticInstance>>, 'request'> & {
  request: (pathname: string, options?: InstanceRequestOptions) => Promise<InstanceResponse>;
};

type RunTestAiUpstreamKeyFn = (options: {
  config: unknown;
  apiKey: string;
  timeoutMs?: number;
}) => Promise<{ ok: boolean; errorKind?: string }>;

let instance: Instance;
let writeDb: SqliteDatabase;
let sequence = 0;

const CHAT_MODEL = {
  model: 's416-key-model',
  mappings: ['s416-key-model'],
  enabled: true,
  type: 'chat',
  endpoints: [{ name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
};

type CreateAiResourceOptions = {
  baseUrl?: string;
  models?: Array<typeof CHAT_MODEL>;
  auth?: string;
};

function chatResponse(text = 'pong') {
  return { choices: [{ message: { role: 'assistant', content: text } }] };
}

async function createAiResource({
  baseUrl,
  models = [CHAT_MODEL],
  auth = 'auto',
}: CreateAiResourceOptions = {}) {
  sequence += 1;
  const response = await instance.request('/api/v1/resources', {
    method: 'POST',
    body: {
      name: `R1-T-KEY-${sequence}-模型`,
      slug: `r1-t-key-${sequence}-model`,
      kind: 'ai_model',
      ai: {
        protocol: 'openai',
        modelType: 'chat',
        model: 's416-key-model',
        baseUrl,
        auth,
        ...(auth === 'none' ? {} : { apiKey: `sk-r1-t-key-initial-${sequence}-0001` }),
        models,
      },
      enabled: true,
    },
  });
  assert.equal(response.status, 201, response.text);
  return response.body.data.resource;
}

async function addKey(resourceId: number, name: string, key: string) {
  const response = await instance.request(`/api/v1/resources/${resourceId}/ai-upstream-keys`, {
    method: 'POST',
    body: { name, key },
  });
  assert.equal(response.status, 201, response.text);
  return response.body.data.key;
}

async function listKeys(resourceId: number): Promise<UpstreamKeyView[]> {
  const response = await instance.request(`/api/v1/resources/${resourceId}/ai-upstream-keys`);
  assert.equal(response.status, 200, response.text);
  return response.body.data.items;
}

function findKey(items: UpstreamKeyView[], id: number): UpstreamKeyView {
  const found = items.find((item) => item.id === id);
  assert.ok(found);
  return found;
}

function setCooldown(keyId: number, resourceId: number) {
  const until = new Date(Date.now() + 4 * 60_000 + 30_000).toISOString();
  writeDb
    .prepare(
      `UPDATE ai_upstream_keys SET cooldown_until = ?, failure_count = 1, last_error_code = '401'
       WHERE id = ? AND resource_id = ?`,
    )
    .run(until, Number(keyId), Number(resourceId));
}

test.before(async () => {
  instance = await startSyntheticInstance({ silent: true, preload: false, dataDir });
  await instance.login();
  writeDb = new Database(instance.dbPath);
});

test.after(async () => {
  try {
    writeDb?.close();
  } catch {
    /* already closed */
  }
  await instance?.dispose();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('未登录 401；不存在的密钥 404 且不发出上游请求', async () => {
  const upstream = await startFakeServer((req: IncomingMessage, res: ServerResponse) =>
    sendJson(res, 200, chatResponse()),
  );
  try {
    const resource = await createAiResource({ baseUrl: upstream.url });
    const key = await addKey(resource.id, 'k1', 'sk-r1-t-key-unauth-0001');
    const unauth = await instance.request(
      `/api/v1/resources/${resource.id}/ai-upstream-keys/${key.id}/actions/test`,
      { method: 'POST', auth: false, body: {} },
    );
    assert.equal(unauth.status, 401, unauth.text);
    const missing = await instance.request(
      `/api/v1/resources/${resource.id}/ai-upstream-keys/999999/actions/test`,
      { method: 'POST', body: {} },
    );
    assert.equal(missing.status, 404, missing.text);
    assert.equal(upstream.requests.length, 0);
  } finally {
    await upstream.close();
  }
});

test('跨资源 keyId 404 且 0 请求；视频类型 400', async () => {
  let calls = 0;
  const upstream = await startFakeServer((req: IncomingMessage, res: ServerResponse) => {
    calls += 1;
    sendJson(res, 200, chatResponse());
  });
  try {
    const first = await createAiResource({ baseUrl: upstream.url });
    const second = await createAiResource({ baseUrl: upstream.url });
    await addKey(first.id, 'first', 'sk-r1-t-key-first-0001');
    const foreign = await addKey(second.id, 'foreign', 'sk-r1-t-key-foreign-0001');
    const cross = await instance.request(
      `/api/v1/resources/${first.id}/ai-upstream-keys/${foreign.id}/actions/test`,
      { method: 'POST', body: {} },
    );
    assert.equal(cross.status, 404, cross.text);
    assert.equal(calls, 0, '跨资源不得发出上游请求');

    const video = await createAiResource({
      baseUrl: upstream.url,
      models: [
        {
          model: 's416-video-model',
          mappings: ['s416-video-model'],
          enabled: true,
          type: 'video',
          endpoints: [{ name: 'video', type: 'openai-video', path: '/v1/videos', method: 'POST' }],
        },
      ],
    });
    const videoKey = await addKey(video.id, 'video', 'sk-r1-t-key-video-0001');
    const rejected = await instance.request(
      `/api/v1/resources/${video.id}/ai-upstream-keys/${videoKey.id}/actions/test`,
      { method: 'POST', body: {} },
    );
    assert.equal(rejected.status, 400, rejected.text);
    assert.equal(rejected.body.error.code, 'model_row_unavailable');
    assert.equal(calls, 0);
  } finally {
    await upstream.close();
  }
});

test('通过：只发一次请求、用指定密钥、清该密钥冷却且不影响其他密钥', async () => {
  const upstream = await startFakeServer((req: IncomingMessage, res: ServerResponse) =>
    sendJson(res, 200, chatResponse()),
  );
  try {
    const resource = await createAiResource({ baseUrl: upstream.url });
    const keyA = await addKey(resource.id, 'A', 'sk-r1-t-key-a-0001');
    const keyB = await addKey(resource.id, 'B', 'sk-r1-t-key-b-0001');
    setCooldown(keyB.id, resource.id);
    const beforeB = findKey(await listKeys(resource.id), keyB.id);
    assert.notEqual(beforeB.cooldownUntil, '');
    assert.equal(beforeB.failureCount, 1);

    const rejected = await instance.request(
      `/api/v1/resources/${resource.id}/ai-upstream-keys/${keyB.id}/actions/test`,
      {
        method: 'POST',
        body: {
          // R11：客户端传入的地址/密钥/请求体在新契约中被严格拒绝（不再静默忽略）。
          baseUrl: 'http://203.0.113.9/evil',
          apiKey: 'sk-r1-t-key-evil-0001',
          endpoint: '/evil',
          body: { model: 'evil' },
        },
      },
    );
    assert.equal(rejected.status, 422, rejected.text);
    assert.equal(upstream.requests.length, 0, '被拒绝的请求不得发出上游请求');

    const response = await instance.request(
      `/api/v1/resources/${resource.id}/ai-upstream-keys/${keyB.id}/actions/test`,
      { method: 'POST', body: {} },
    );
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.data.ok, true, JSON.stringify(response.body));
    assert.equal(typeof response.body.data.durationMs, 'number');
    assert.equal(upstream.requests.length, 1, '一次点击只发一次请求');
    assert.equal(
      upstream.requests[0].headers.authorization,
      'Bearer sk-r1-t-key-b-0001',
      '必须使用指定的 B 密钥',
    );
    assert.equal(upstream.requests[0].url, '/v1/chat/completions');
    assert.ok(!response.text.includes('sk-r1-t-key-b-0001'), '响应不得含密钥');
    assert.ok(!response.text.includes('127.0.0.1'), '响应不得含上游主机');

    const items = await listKeys(resource.id);
    const afterB = findKey(items, keyB.id);
    const afterA = findKey(items, keyA.id);
    assert.equal(afterB.cooldownUntil, '');
    assert.equal(afterB.failureCount, 0);
    assert.equal(afterB.enabled, true);
    assert.equal(afterA.cooldownUntil, '');
    assert.equal(afterA.failureCount, 0);
    assert.equal(afterA.lastUsedAt, '');
  } finally {
    await upstream.close();
  }
});

test('失败：401/429/500 只返回状态码，不改密钥状态', async () => {
  for (const status of [401, 429, 500]) {
    let calls = 0;
    const upstream = await startFakeServer((req: IncomingMessage, res: ServerResponse) => {
      calls += 1;
      sendJson(res, status, { error: { message: 'upstream-secret-body' } });
    });
    try {
      const resource = await createAiResource({ baseUrl: upstream.url });
      const key = await addKey(resource.id, `fail${status}`, `sk-r1-t-key-fail-${status}`);
      const response = await instance.request(
        `/api/v1/resources/${resource.id}/ai-upstream-keys/${key.id}/actions/test`,
        { method: 'POST', body: {} },
      );
      assert.equal(response.status, 200, response.text);
      assert.equal(response.body.data.ok, false, String(status));
      assert.equal(response.body.data.status, status, String(status));
      assert.equal(response.body.data.errorKind, status < 500 ? 'http_4xx' : 'http_5xx');
      assert.equal(calls, 1, '失败也只发一次');
      assert.ok(!response.text.includes('upstream-secret-body'), '不回显上游响应体');
      assert.ok(!response.text.includes('127.0.0.1'), '不回显上游主机');
      const item = (await listKeys(resource.id)).find((row: UpstreamKeyView) => row.id === key.id);
      assert.ok(item);
      assert.equal(item.cooldownUntil, '');
      assert.equal(item.failureCount, 0);
      assert.equal(item.enabled, true);
    } finally {
      await upstream.close();
    }
  }
});

test('失败：网络错误与超时不改状态（超时用服务层短超时注入）', async () => {
  const closed = await startFakeServer((req: IncomingMessage, res: ServerResponse) =>
    sendJson(res, 200, chatResponse()),
  );
  const closedUrl = closed.url;
  await closed.close();
  const resource = await createAiResource({ baseUrl: closedUrl });
  const key = await addKey(resource.id, 'network', 'sk-r1-t-key-network-0001');
  const response = await instance.request(
    `/api/v1/resources/${resource.id}/ai-upstream-keys/${key.id}/actions/test`,
    { method: 'POST', body: {} },
  );
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.data.ok, false);
  assert.equal(response.body.data.errorKind, 'network');
  const item = (await listKeys(resource.id)).find((row: UpstreamKeyView) => row.id === key.id);
  assert.ok(item);
  assert.equal(item.failureCount, 0);
  assert.equal(item.cooldownUntil, '');

  const slow = await startFakeServer(async (req: IncomingMessage, res: ServerResponse) => {
    await delay(1500);
    sendJson(res, 200, chatResponse());
  });
  try {
    const slowResource = await createAiResource({ baseUrl: slow.url });
    await addKey(slowResource.id, 'slow', 'sk-r1-t-key-slow-0001');
    const config = (await instance.request(`/api/v1/resources/${slowResource.id}`)).body.data.ai;
    const result = await (testAiUpstreamKey as RunTestAiUpstreamKeyFn)({
      config,
      apiKey: 'sk-r1-t-key-slow-0001',
      timeoutMs: 1000,
    });
    assert.equal(result.ok, false);
    assert.equal(result.errorKind, 'timeout');
  } finally {
    await slow.close();
  }
});

test('auth=none：即使库中存在密钥也拒绝单密钥测试，0 上游请求', async () => {
  let calls = 0;
  const upstream = await startFakeServer((req: IncomingMessage, res: ServerResponse) => {
    calls += 1;
    sendJson(res, 200, chatResponse());
  });
  try {
    const resource = await createAiResource({ baseUrl: upstream.url, auth: 'none' });
    const key = await addKey(resource.id, 'none-key', 'sk-r1-t-key-none-0001');
    const response = await instance.request(
      `/api/v1/resources/${resource.id}/ai-upstream-keys/${key.id}/actions/test`,
      { method: 'POST', body: {} },
    );
    assert.equal(response.status, 400, response.text);
    assert.equal(response.body.error.code, 'upstream_key_unavailable');
    assert.equal(calls, 0, 'auth=none 时不得向上游发请求，避免「通过但未验证密钥」');
    const item = (await listKeys(resource.id)).find((row: UpstreamKeyView) => row.id === key.id);
    assert.ok(item);
    assert.equal(item.failureCount, 0);
  } finally {
    await upstream.close();
  }
});

test('全局并发上限 4：不同密钥同时测试时超出的请求返回 409 busy', async () => {
  const upstream = await startFakeServer(async (req: IncomingMessage, res: ServerResponse) => {
    await delay(250);
    sendJson(res, 200, chatResponse());
  });
  // 单密钥测试路由限流 10 次/分钟/IP；本用例发 5 个并发请求，用独立实例隔离限流桶。
  const concurrentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-key-conc-'));
  generateSecretKey(path.join(concurrentDir, 'secret.key'));
  const previousInstance = instance;
  const concurrentInstance = await startSyntheticInstance({
    silent: true,
    preload: false,
    dataDir: concurrentDir,
  });
  instance = concurrentInstance;
  try {
    await instance.login();
    const resource = await createAiResource({ baseUrl: upstream.url });
    const keys: Array<{ id: number }> = [];
    for (let index = 0; index < 5; index += 1) {
      keys.push(await addKey(resource.id, `concurrent-${index}`, `sk-r1-t-key-conc-${index}-0001`));
    }
    const responses = await Promise.all(
      keys.map((key) =>
        instance.request(
          `/api/v1/resources/${resource.id}/ai-upstream-keys/${key.id}/actions/test`,
          {
            method: 'POST',
            body: {},
          },
        ),
      ),
    );
    const ok = responses.filter((response) => response.status === 200);
    const busy = responses.filter((response) => response.status === 409);
    assert.equal(ok.length, 4, responses.map((response) => response.status).join(','));
    assert.equal(busy.length, 1, responses.map((response) => response.status).join(','));
    assert.equal(busy[0].body.error.code, 'upstream_key_test_busy');
  } finally {
    instance = previousInstance;
    try {
      await concurrentInstance.dispose();
    } finally {
      await upstream.close();
      try {
        const stat = fs.lstatSync(concurrentDir);
        if (!stat.isSymbolicLink() && stat.isDirectory()) {
          fs.rmSync(concurrentDir, { recursive: true, force: true });
        }
      } catch {
        /* 已由 dispose 清理 */
      }
    }
  }
});

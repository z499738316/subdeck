/* B3b-AC-04 resources AI：reveal/预算/上游密钥 CRUD/order/test/并发。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { decryptCiphertext } from '../src/platform/crypto.js';
import {
  assertNoStore,
  auditRows,
  closeB3b,
  createB3bApp,
  findForbiddenKeys,
  json,
  tableCount,
} from './helpers/b3b-app.ts';
import { seedAiResource, seedUpstreamKey } from './helpers/b3b-seed.ts';
import { poisonFetch, startFakeServer } from './helpers/b3b-stubs.ts';

type B3bContext = Awaited<ReturnType<typeof createB3bApp>>;
type Db = B3bContext['db'];
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string | string[];
  contentType?: string;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type Context = Omit<B3bContext, 'request' | 'app'> & {
  request: Request;
  app: B3bContext['app'] & { inject: (options: InjectOptions) => Promise<HttpResult> };
};
type AiKeyRow = { id: number; key_cipher: string };
type SeedUpstreamKey = (
  db: Db,
  key: Buffer,
  resourceId: number,
  plain?: string,
  overrides?: Record<string, unknown>,
) => { id: number; cipher: string; prefix: string };
type FetchCall = { url: string; body: string };
type FetchImpl = (url: string | URL, options?: { body?: unknown }) => Promise<Response>;

const AI_BODY = {
  name: 'AI Model',
  kind: 'ai_model',
  ai: {
    protocol: 'openai',
    baseUrl: 'https://api.example.test/v1',
    model: 'fixture-model',
    modelType: 'chat',
    auth: 'bearer',
    models: [{ model: 'fixture-model', enabled: true, type: 'chat' }],
    apiKey: 'sk-fixture-resource-key-123456',
  },
};

function requireKey(context: Context): Buffer {
  const key = context.key;
  if (key === null) throw new Error('B3b 临时实例缺少 secret.key');
  return key;
}

function seedUpstream(
  context: Context,
  resourceId: number,
  plain: string,
  overrides: Record<string, unknown> = {},
): ReturnType<SeedUpstreamKey> {
  return (seedUpstreamKey as SeedUpstreamKey)(
    context.db,
    requireKey(context),
    resourceId,
    plain,
    overrides,
  );
}

test('资源创建写入 ai_upstream_keys；reveal 审计/no-store/无 key 语义', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const created = await context.request('POST', '/api/v1/resources', { body: AI_BODY });
  assert.equal(created.statusCode, 201, created.payload);
  const resource = json(created).data.resource;
  assert.equal(resource.ai.hasKey, true);
  assert.deepEqual(findForbiddenKeys(json(created), ['apiKey', 'keyCipher', 'key_cipher']), []);
  const keyRows = context.db
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ?')
    .all(resource.id) as AiKeyRow[];
  assert.equal(keyRows.length, 1);
  assert.equal(keyRows[0].key_cipher.includes('sk-fixture-resource-key'), false);
  assert.equal(
    decryptCiphertext(requireKey(context), keyRows[0].key_cipher),
    'sk-fixture-resource-key-123456',
  );

  const reveal = await context.request(
    'POST',
    `/api/v1/resources/${resource.id}/secrets/ai-key/reveal`,
  );
  assert.equal(reveal.statusCode, 200, reveal.payload);
  assert.deepEqual(json(reveal).data, {
    apiKey: 'sk-fixture-resource-key-123456',
    keyId: keyRows[0].id,
    keyName: '密钥 1',
    enabled: true,
  });
  assertNoStore(assert, reveal);
  const audits = auditRows(context.db, 'ai.key_reveal');
  assert.equal(audits.length, 1);
  assert.ok(!audits[0].detail.includes('sk-fixture'));

  const noKeyId = seedAiResource(context.db, { name: 'No Key AI', slug: 'no-key-ai' });
  const empty = await context.request('POST', `/api/v1/resources/${noKeyId}/secrets/ai-key/reveal`);
  assert.equal(empty.statusCode, 200, empty.payload);
  assert.deepEqual(json(empty).data, {
    apiKey: '',
    keyId: null,
    keyName: '',
    enabled: false,
  });
  assert.equal(auditRows(context.db, 'ai.key_reveal').length, 2);

  context.db
    .prepare('UPDATE ai_upstream_keys SET key_cipher = ? WHERE id = ?')
    .run('v1.bad.bad.bad', keyRows[0].id);
  const broken = await context.request(
    'POST',
    `/api/v1/resources/${resource.id}/secrets/ai-key/reveal`,
  );
  assert.equal(broken.statusCode, 500);
  assert.equal(json(broken).error.code, 'internal_error');
  assert.equal(auditRows(context.db, 'ai.key_reveal').length, 3);
});

test('reveal 限流 10/60s：第 11 次 429 + Retry-After 整数', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = seedAiResource(context.db, { name: 'Rate AI', slug: 'rate-ai' });
  for (let i = 0; i < 10; i += 1) {
    const res = await context.request('POST', `/api/v1/resources/${id}/secrets/ai-key/reveal`);
    assert.equal(res.statusCode, 200);
  }
  const limited = await context.request('POST', `/api/v1/resources/${id}/secrets/ai-key/reveal`);
  assert.equal(limited.statusCode, 429);
  assert.match(String(limited.headers['retry-after']), /^\d+$/);
  assert.equal(json(limited).error.code, 'rate_limited');
});

test('资源级预算接口已移除：GET/PUT 均 404，旧 ai_budget 不读回', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aiId = seedAiResource(context.db, {
    name: 'Budget AI',
    slug: 'budget-ai',
    ai_budget: JSON.stringify({ enabled: true, dailyCost: 10 }),
  });
  const detail = await context.request('GET', `/api/v1/resources/${aiId}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  assert.equal(Object.hasOwn(json(detail).data.ai, 'budget'), false);
  assert.equal(Object.hasOwn(json(detail).data.ai, 'capabilities'), false);
  const aiRes = await context.request('GET', `/api/v1/resources/${aiId}/ai-budget`);
  assert.equal(aiRes.statusCode, 404, aiRes.payload);
  assert.equal(json(aiRes).error.code, 'not_found');
  const rulesId = seedAiResource(context.db, {
    name: 'Rules Resource',
    kind: 'rules',
    content: 'x',
    slug: 'rules-budget',
  });
  assert.equal(
    (await context.request('GET', `/api/v1/resources/${rulesId}/ai-budget`)).statusCode,
    404,
  );
  const put = await context.request('PUT', `/api/v1/resources/${aiId}/ai-budget`, {
    body: { budget: { enabled: false } },
  });
  assert.equal(put.statusCode, 404);
  assert.equal(json(put).error.code, 'not_found');
});

async function keyScenario(t: TestContext) {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = seedAiResource(context.db, { name: 'Keys AI', slug: 'keys-ai' });
  const first = seedUpstream(context, id, 'sk-first-sentinel', { name: 'first' });
  const second = seedUpstream(context, id, 'sk-second-sentinel', {
    name: 'second',
    enabled: 0,
    sort: 1,
  });
  return { context, id, first, second };
}

test('上游密钥列表/创建/去重/更新保留旧密文', async (t) => {
  const { context, id, first } = await keyScenario(t);
  const list = await context.request('GET', `/api/v1/resources/${id}/ai-upstream-keys`);
  assert.equal(list.statusCode, 200, list.payload);
  const listData = json(list).data;
  assert.equal(listData.count, 2);
  assert.equal(listData.enabledCount, 1);
  assert.equal(listData.max, 10);
  assert.deepEqual(findForbiddenKeys(listData, ['key', 'keyCipher', 'key_cipher', 'mask']), []);
  assert.equal(listData.items[0].keyPrefix.length > 0, true);

  const created = await context.request('POST', `/api/v1/resources/${id}/ai-upstream-keys`, {
    body: { name: 'third', key: 'sk-third-sentinel' },
  });
  assert.equal(created.statusCode, 201, created.payload);
  assert.match(created.headers.location as string, /ai-upstream-keys\/\d+$/);
  const createdKey = json(created).data.key;
  assert.equal('key' in createdKey, false);
  const dbRow = context.db
    .prepare('SELECT * FROM ai_upstream_keys WHERE id = ?')
    .get(createdKey.id) as { key_cipher: string } | undefined;
  assert.ok(dbRow);
  assert.equal(decryptCiphertext(requireKey(context), dbRow.key_cipher), 'sk-third-sentinel');

  const duplicate = await context.request('POST', `/api/v1/resources/${id}/ai-upstream-keys`, {
    body: { name: 'duplicate', key: 'sk-third-sentinel' },
  });
  assert.equal(duplicate.statusCode, 409);
  assert.equal(json(duplicate).error.code, 'conflict');

  const updated = await context.request(
    'PUT',
    `/api/v1/resources/${id}/ai-upstream-keys/${first.id}`,
    {
      body: { name: 'renamed' },
    },
  );
  assert.equal(updated.statusCode, 200, updated.payload);
  const cipherRow = context.db
    .prepare('SELECT key_cipher FROM ai_upstream_keys WHERE id = ?')
    .get(first.id) as { key_cipher: string } | undefined;
  assert.ok(cipherRow);
  const cipher = cipherRow.key_cipher;
  assert.equal(cipher, first.cipher);
});

test('上游密钥排序/换 key/删除与审计脱敏', async (t) => {
  const { context, id, first, second } = await keyScenario(t);
  const created = await context.request('POST', `/api/v1/resources/${id}/ai-upstream-keys`, {
    body: { name: 'third', key: 'sk-third-sentinel' },
  });
  const createdKey = json(created).data.key;
  const order = await context.request('PUT', `/api/v1/resources/${id}/ai-upstream-keys/order`, {
    body: { ids: [second.id, first.id, createdKey.id] },
  });
  assert.equal(order.statusCode, 200, order.payload);
  assert.deepEqual(
    json(order).data.items.map((item: { id: unknown }) => item.id),
    [second.id, first.id, createdKey.id],
  );
  const badOrder = await context.request('PUT', `/api/v1/resources/${id}/ai-upstream-keys/order`, {
    body: { ids: [first.id, first.id] },
  });
  assert.equal(badOrder.statusCode, 422);
  const partialOrder = await context.request(
    'PUT',
    `/api/v1/resources/${id}/ai-upstream-keys/order`,
    {
      body: { ids: [first.id] },
    },
  );
  assert.equal(partialOrder.statusCode, 422);
  const upgrade = await context.request(
    'PUT',
    `/api/v1/resources/${id}/ai-upstream-keys/${second.id}`,
    {
      body: { key: 'sk-replaced-sentinel' },
    },
  );
  assert.equal(upgrade.statusCode, 200, upgrade.payload);
  assert.equal(
    decryptCiphertext(
      requireKey(context),
      (
        context.db
          .prepare('SELECT key_cipher FROM ai_upstream_keys WHERE id = ?')
          .get(second.id) as {
          key_cipher: string;
        }
      ).key_cipher,
    ),
    'sk-replaced-sentinel',
  );
  const deleted = await context.request(
    'DELETE',
    `/api/v1/resources/${id}/ai-upstream-keys/${createdKey.id}`,
  );
  assert.equal(deleted.statusCode, 204);
  const audits = auditRows(context.db, 'resource.ai_upstream_key_create');
  assert.equal(audits.length, 1);
  assert.ok(!audits[0].detail.includes('sk-third-sentinel'));
});

test('上游密钥上限/空 key/最后启用/非 AI', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = seedAiResource(context.db, { name: 'Limit AI', slug: 'limit-ai' });
  for (let i = 0; i < 10; i += 1) {
    seedUpstream(context, id, `sk-limit-${i}`, { sort: i, enabled: 1 });
  }
  const over = await context.request('POST', `/api/v1/resources/${id}/ai-upstream-keys`, {
    body: { name: '11th', key: 'sk-11th-sentinel' },
  });
  assert.equal(over.statusCode, 409);
  assert.equal(json(over).error.code, 'too_many_upstream_keys');

  const emptyKey = await context.request('POST', `/api/v1/resources/${id}/ai-upstream-keys`, {
    body: { name: 'empty', key: '   ' },
  });
  assert.equal(emptyKey.statusCode, 422);
  assert.equal(json(emptyKey).error.code, 'invalid_upstream_key');
  assert.equal(
    (
      await context.request('POST', '/api/v1/resources/9999/ai-upstream-keys', {
        body: { key: 'sk-x' },
      })
    ).statusCode,
    404,
  );
});

async function setupTestAi(t: TestContext) {
  const server = await startFakeServer(async (req: unknown, { url }: { url: URL }) => {
    if (url.pathname.endsWith('/v1/chat/completions')) {
      return {
        status: 200,
        body: JSON.stringify({ id: 'fixture', choices: [{ message: { content: 'ok' } }] }),
        contentType: 'application/json',
      };
    }
    return { status: 404, body: 'nope', contentType: 'text/plain' };
  });
  const context = (await createB3bApp()) as Context;
  t.after(async () => {
    await closeB3b(context);
    await server.close();
  });
  const aiBase = {
    protocol: 'openai',
    baseUrl: server.url,
    model: 'fixture-model',
    modelType: 'chat',
    models: [{ model: 'fixture-model', enabled: true, type: 'chat' }],
    endpoints: [{ type: 'chat', path: '/v1/chat/completions', method: 'POST' }],
  };
  const created = await context.request('POST', '/api/v1/resources', {
    body: {
      ...AI_BODY,
      name: 'Test AI',
      ai: { ...aiBase, apiKey: 'sk-fixture-resource-key-123456' },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.resource.id;
  const key = context.db
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1')
    .get(id);
  if (key === undefined) throw new Error('测试用上游密钥行不存在');
  return { context, id, key, aiBase };
}

test('R23 单密钥测试成功、无 body、审计不含 Key', async (t) => {
  const { context, id, key } = await setupTestAi(t);
  const path = `/api/v1/resources/${id}/ai-upstream-keys/${key.id}/actions/test`;
  const result = await context.request('POST', path, { body: {} });
  assert.equal(result.statusCode, 200, result.payload);
  const testData = json(result).data;
  assert.equal(testData.ok, true);
  assert.equal(testData.key.id, key.id);
  assert.equal('key' in testData.key, false);
  const audits = auditRows(context.db, 'resource.ai_upstream_key_test');
  assert.equal(audits.length, 1);
  assert.ok(!audits[0].detail.includes('sk-fixture-resource-key'));
  const noBody = await context.request('POST', path);
  assert.equal(noBody.statusCode, 200);
});

test('R23 fetch seam：密钥测试走注入 fetchImpl，0 全局外呼', async (t) => {
  const calls: FetchCall[] = [];
  const fetchImpl: FetchImpl = async (url, options) => {
    calls.push({ url: String(url), body: String(options?.body || '') });
    return new Response(
      JSON.stringify({ id: 'fixture', choices: [{ message: { content: 'ok' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const poison = poisonFetch();
  const context = (await createB3bApp({ fetchImpl })) as Context;
  t.after(async () => {
    poison.restore();
    await closeB3b(context);
  });
  const created = await context.request('POST', '/api/v1/resources', {
    body: { ...AI_BODY, name: 'Seam Test AI', slug: 'seam-test-ai' },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.resource.id;
  const key = context.db
    .prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1')
    .get(id);
  if (key === undefined) throw new Error('测试用上游密钥行不存在');
  const result = await context.request(
    'POST',
    `/api/v1/resources/${id}/ai-upstream-keys/${key.id}/actions/test`,
    { body: {} },
  );
  assert.equal(result.statusCode, 200, result.payload);
  assert.equal(json(result).data.ok, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/api\.example\.test\/v1\/chat\/completions$/);
  assert.match(calls[0].body, /"model":"fixture-model"/);
  assert.equal(poison.calls.length, 0, '注入 fetchImpl 后不得调用全局 fetch');
});

test('写原子性：10 把密钥时带新 apiKey 的 PUT 409 且资源行/审计不变', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = seedAiResource(context.db, { name: 'Half Write AI', slug: 'half-write-ai' });
  for (let index = 0; index < 10; index += 1) {
    seedUpstream(context, id, `sk-half-${index}`, { sort: index, enabled: 1 });
  }
  const detail = await context.request('GET', `/api/v1/resources/${id}`);
  const before = context.db.prepare('SELECT * FROM resources WHERE id = ?').get(id);
  const put = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: {
      name: 'Half Write Renamed',
      ai: {
        ...AI_BODY.ai,
        apiKey: 'sk-half-write-new-sentinel',
      },
    },
    ifMatch: detail.headers.etag,
  });
  assert.equal(put.statusCode, 409, put.payload);
  assert.equal(json(put).error.code, 'too_many_upstream_keys');
  const after = context.db.prepare('SELECT * FROM resources WHERE id = ?').get(id);
  assert.ok(before);
  assert.ok(after);
  assert.equal(after.name, before.name);
  assert.equal(Number(after.revision), Number(before.revision));
  assert.equal(tableCount(context.db, 'ai_upstream_keys'), 10);
  assert.equal(auditRows(context.db, 'resource.update').length, 0);
});

test('写原子性：缺 secret.key 时 create/update 带 apiKey 500 且资源行不落库', async (t) => {
  const context = (await createB3bApp({ withSecretKey: false })) as Context;
  t.after(() => closeB3b(context));
  const created = await context.request('POST', '/api/v1/resources', { body: AI_BODY });
  assert.equal(created.statusCode, 500, created.payload);
  assert.equal(json(created).error.code, 'internal_error');
  assert.equal(tableCount(context.db, 'resources'), 0);
  assert.equal(tableCount(context.db, 'ai_upstream_keys'), 0);

  const id = seedAiResource(context.db, { name: 'No Key Update', slug: 'no-key-update' });
  const detail = await context.request('GET', `/api/v1/resources/${id}`);
  const put = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: {
      name: 'No Key Update Renamed',
      ai: { ...AI_BODY.ai, apiKey: 'sk-no-key-sentinel' },
    },
    ifMatch: detail.headers.etag,
  });
  assert.equal(put.statusCode, 500, put.payload);
  const row = context.db.prepare('SELECT name, revision FROM resources WHERE id = ?').get(id);
  assert.ok(row);
  assert.equal(row.name, 'No Key Update');
  assert.equal(Number(row.revision), 1);
  assert.equal(tableCount(context.db, 'ai_upstream_keys'), 0);
});

test('clearKey：必须 auth=none，成功删除全部并写审计', async (t) => {
  const { context, id, aiBase } = await setupTestAi(t);
  const clearBody = { name: 'Test AI', ai: { ...aiBase, auth: 'bearer', clearKey: true } };
  const clearWithoutNone = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: clearBody,
    ifMatch: (await context.request('GET', `/api/v1/resources/${id}`)).headers.etag,
  });
  assert.equal(clearWithoutNone.statusCode, 422, clearWithoutNone.payload);
  const current = await context.request('GET', `/api/v1/resources/${id}`);
  const cleared = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: { name: 'Test AI', ai: { ...aiBase, auth: 'none', clearKey: true } },
    ifMatch: current.headers.etag,
  });
  assert.equal(cleared.statusCode, 200, cleared.payload);
  assert.equal(json(cleared).data.warnings.includes('已删除该资源的全部上游密钥'), true);
  assert.equal(tableCount(context.db, 'ai_upstream_keys'), 0);
  assert.equal(auditRows(context.db, 'resource.ai_key_clear').length, 1);
  assert.ok(!auditRows(context.db, 'resource.ai_key_clear')[0].detail.includes('sk-'));
});

test('R23 并发：同 key 409 in_flight，全局 4 在途 busy', async (t) => {
  const server = await startFakeServer(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return {
      status: 200,
      body: JSON.stringify({ id: 'fixture', choices: [{ message: { content: 'ok' } }] }),
      contentType: 'application/json',
    };
  });
  const context = (await createB3bApp()) as Context;
  t.after(async () => {
    await closeB3b(context);
    await server.close();
  });
  const created = await context.request('POST', '/api/v1/resources', {
    body: {
      ...AI_BODY,
      name: 'Concurrent AI',
      ai: {
        ...AI_BODY.ai,
        baseUrl: server.url,
        endpoints: [{ type: 'chat', path: '/v1/chat/completions', method: 'POST' }],
      },
    },
  });
  const id = json(created).data.resource.id;
  const first = context.db.prepare('SELECT * FROM ai_upstream_keys WHERE resource_id = ?').get(id);
  assert.ok(first);
  const path = `/api/v1/resources/${id}/ai-upstream-keys/${first.id}/actions/test`;
  const [a, b] = await Promise.all([
    context.request('POST', path, { body: {} }),
    context.request('POST', path, { body: {} }),
  ]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 409]);
  const conflict = a.statusCode === 409 ? a : b;
  assert.equal(json(conflict).error.code, 'upstream_key_test_in_flight');

  for (let i = 0; i < 5; i += 1) {
    seedUpstream(context, id, `sk-concurrent-${i}`, { sort: i + 1 });
  }
  const keys = context.db
    .prepare('SELECT id FROM ai_upstream_keys WHERE resource_id = ? AND enabled = 1')
    .all(id);
  const results = await Promise.all(
    keys.slice(0, 5).map((key) =>
      context.request('POST', `/api/v1/resources/${id}/ai-upstream-keys/${key.id}/actions/test`, {
        body: {},
      }),
    ),
  );
  const statuses = results.map((res) => res.statusCode).sort();
  assert.deepEqual(statuses, [200, 200, 200, 200, 409]);
  const busy = results.find((res) => res.statusCode === 409);
  assert.ok(busy);
  assert.equal(json(busy).error.code, 'upstream_key_test_busy');
  assert.ok(!JSON.stringify(results.map((res) => res.payload)).includes('sk-fixture-resource-key'));
});

/* A2 旧资源级 ai_budget：任意 AI PUT 保留原值、模型行预算不变、旧预算不告警/不拦截。 */
const LEGACY_BUDGET = {
  enabled: true,
  dailyTokens: 1000,
  monthlyTokens: 20000,
  dailyCost: 10,
  monthlyCost: 100,
  softPercent: 80,
  hardAction: 'reject',
};
const LEGACY_ROW_BUDGET = {
  enabled: true,
  dailyTokens: 50,
  monthlyTokens: 500,
  dailyCost: 2,
  monthlyCost: 20,
  softPercent: 80,
  hardAction: 'warn',
};

function seedLegacyBudgetAi(context: Context, slug: string): number {
  const id = seedAiResource(context.db, {
    name: 'Legacy Budget AI',
    slug,
    ai_budget: JSON.stringify(LEGACY_BUDGET),
    ai_models: JSON.stringify([
      {
        model: 'fixture-model',
        mappings: ['fixture-model'],
        enabled: true,
        type: 'chat',
        endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
        budget: LEGACY_ROW_BUDGET,
      },
    ]),
  });
  seedUpstream(context, id, 'sk-budget-fixture');
  return id;
}

async function assertLegacyBudgetHidden(context: Context, id: number) {
  const detail = await context.request('GET', `/api/v1/resources/${id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  const ai = json(detail).data.ai;
  assert.equal(Object.hasOwn(ai, 'budget'), false, '资源详情不得返回旧 budget');
  assert.equal(Object.hasOwn(ai, 'capabilities'), false, '资源详情不得返回旧 capabilities');
  const row = context.db
    .prepare('SELECT ai_budget, ai_models FROM resources WHERE id = ?')
    .get(id) as { ai_budget: string; ai_models: string };
  assert.deepEqual(JSON.parse(row.ai_models)[0]?.budget, LEGACY_ROW_BUDGET, '模型行预算保留');
  const readOnly = await context.request('GET', `/api/v1/resources/${id}/ai-budget`);
  assert.equal(readOnly.statusCode, 404);
}

async function assertLegacyFieldsCleared(context: Context, id: number) {
  const row = context.db
    .prepare('SELECT ai_budget, ai_capabilities, ai_models FROM resources WHERE id = ?')
    .get(id) as { ai_budget: string; ai_capabilities: string; ai_models: string };
  assert.equal(row.ai_budget, '', '保存写清空旧资源级 ai_budget');
  assert.equal(row.ai_capabilities, '[]', '保存写清空旧资源级 ai_capabilities');
  const detail = await context.request('GET', `/api/v1/resources/${id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  assert.equal(Object.hasOwn(json(detail).data.ai, 'budget'), false);
  assert.equal(Object.hasOwn(json(detail).data.ai, 'capabilities'), false);
  return row;
}

async function putClearsLegacyFields(context: Context, id: number, body: Record<string, unknown>) {
  const detail = await context.request('GET', `/api/v1/resources/${id}`);
  assert.equal(detail.statusCode, 200, detail.payload);
  const res = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: { name: json(detail).data.name, ...body },
    ifMatch: detail.headers.etag,
  });
  assert.equal(res.statusCode, 200, res.payload);
  return assertLegacyFieldsCleared(context, id);
}

test('A2 多写路径 PUT 清理旧资源级 ai_budget/能力并保留模型行预算', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const id = seedLegacyBudgetAi(context, 'legacy-budget-ai');
  await assertLegacyBudgetHidden(context, id);
  const models = [
    {
      model: 'fixture-model-2',
      mappings: ['fixture-model-2'],
      enabled: true,
      type: 'chat',
      endpoints: [
        { name: 'Chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
        { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
      ],
    },
  ];
  const kept = await putClearsLegacyFields(context, id, {
    name: 'Legacy Budget Renamed',
    description: 'renamed path',
  });
  assert.deepEqual(JSON.parse(kept.ai_models)[0]?.budget, LEGACY_ROW_BUDGET, '模型行预算保留');
  for (const body of [
    { ai: { models, pricing: { configured: true, input: 1, output: 2 } } },
    { ai: { apiKey: 'sk-budget-new-key-999' } },
    { ai: { auth: 'none', clearKey: true } },
    { enabled: false },
    { ai: { thinkingPolicy: 'always', limits: { maxOutputTokens: 128 } } },
  ]) {
    await putClearsLegacyFields(context, id, body);
  }
});

test('A2 新建 AI 资源无资源级预算；损坏旧 ai_budget 保存清理', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const created = await context.request('POST', '/api/v1/resources', { body: AI_BODY });
  assert.equal(created.statusCode, 201, created.payload);
  const newId = json(created).data.resource.id;
  const newRow = context.db
    .prepare('SELECT ai_budget, ai_capabilities FROM resources WHERE id = ?')
    .get(newId) as { ai_budget: string; ai_capabilities: string };
  assert.equal(newRow.ai_budget, '');
  assert.equal(newRow.ai_capabilities, '[]');
  assert.equal(
    (await context.request('GET', `/api/v1/resources/${newId}/ai-budget`)).statusCode,
    404,
  );

  const corruptId = seedAiResource(context.db, {
    name: 'Corrupt Budget AI',
    slug: 'corrupt-budget-ai',
    ai_budget: '{broken-budget-json',
  });
  seedUpstream(context, corruptId, 'sk-corrupt-budget-key');
  await putClearsLegacyFields(context, corruptId, { description: 'corrupt preserved' });
});

const OLD_BUDGET_RESOURCE_BODY = {
  name: 'Old Budget HTTP',
  slug: 'old-budget-http',
  kind: 'ai_model',
  enabled: true,
  ai: {
    protocol: 'openai',
    baseUrl: 'https://api.example.test',
    model: 'fixture-model',
    modelType: 'chat',
    auth: 'bearer',
    apiKey: 'sk-old-budget-fixture',
    models: [
      {
        model: 'fixture-model',
        mappings: ['fixture-model'],
        type: 'chat',
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      },
    ],
  },
};

async function seedOldBudgetHttpWorld(context: Context) {
  const created = await context.request('POST', '/api/v1/resources', {
    body: OLD_BUDGET_RESOURCE_BODY,
  });
  assert.equal(created.statusCode, 201, created.payload);
  const resourceId = json(created).data.resource.id as number;
  context.db
    .prepare('UPDATE resources SET ai_budget = ? WHERE id = ?')
    .run(JSON.stringify(LEGACY_BUDGET), resourceId);
  const aggregate = await context.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Old Budget Agg',
      slug: 'old-budget-agg',
      kind: 'ai',
      enabled: true,
      accessToken: 'old-budget-agg-token',
      config: { modelIds: [resourceId], strategy: 'first', failover: false },
    },
  });
  assert.equal(aggregate.statusCode, 201, aggregate.payload);
  return { resourceId, aggregateId: json(aggregate).data.aggregate.id as number };
}

function oldBudgetCall(context: Context) {
  return context.app.inject({
    method: 'POST',
    url: '/ai/old-budget-agg/v1/chat/completions',
    headers: { 'x-api-key': 'old-budget-agg-token', 'content-type': 'application/json' },
    payload: JSON.stringify({
      model: 'fixture-model',
      messages: [{ role: 'user', content: 'hi' }],
    }),
  });
}

function assertModelCounterAlertFree(context: Context, resourceId: number) {
  const modelRow = context.db
    .prepare(
      "SELECT * FROM ai_usage_counters WHERE scope_type = 'model' AND scope_id = ? AND period_type = 'day' ORDER BY updated_at DESC LIMIT 1",
    )
    .get(resourceId) as {
    tokens_in: number;
    soft_alert_at: string | null;
    hard_alert_at: string | null;
  };
  assert.ok(modelRow);
  assert.equal(Number(modelRow.tokens_in), 10);
  assert.equal(modelRow.soft_alert_at, null);
  assert.equal(modelRow.hard_alert_at, null);
}

function oldBudgetFakeFetch(state: { calls: number }) {
  return async () => {
    state.calls += 1;
    const payload = JSON.stringify({
      id: 'chatcmpl-old-budget',
      object: 'chat.completion',
      model: 'fixture-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
    return new Response(payload, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}

test('A2 旧资源级预算不触发 model scope 告警/拦截，聚合预算回归', async (t) => {
  const state = { calls: 0 };
  const context = (await createB3bApp({ fetchImpl: oldBudgetFakeFetch(state) })) as Context;
  t.after(() => closeB3b(context));
  const { resourceId, aggregateId } = await seedOldBudgetHttpWorld(context);
  const first = await oldBudgetCall(context);
  assert.equal(first.statusCode, 200, first.payload);
  assert.equal(state.calls, 1);
  assertModelCounterAlertFree(context, resourceId);
  const budgetUpdate = await context.request('PUT', `/api/v1/aggregates/${aggregateId}/ai-budget`, {
    body: { budget: { enabled: true, dailyTokens: 1 } },
  });
  assert.equal(budgetUpdate.statusCode, 200, budgetUpdate.payload);
  const limited = await oldBudgetCall(context);
  assert.equal(limited.statusCode, 429, limited.payload);
  assert.equal(state.calls, 1);
});

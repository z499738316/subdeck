// R16：AI 聚合“零密钥 / 全部密钥停用 / 至少一枚启用”访问语义矩阵。
// 全部使用临时 DATA_DIR、本地注入 fetch 与合成密钥；不访问真实外网。
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { flushAppAccessLogs } from './helpers/access-log-flush.ts';

const KEY_A = 'ai-key-enabled-alpha-0001';
const KEY_B = 'ai-key-disabled-bravo-0002';
const KEY_C = 'ai-key-all-disabled-charlie-0003';
const KEY_D = 'ai-key-all-disabled-delta-0004';
const KEY_E = 'ai-key-zero-echo-0005';
const WRONG = 'ai-key-wrong-sentinel-0006';
const VOLATILE_HEADERS = new Set(['request-id', 'x-request-id']);

type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = { body?: unknown; headers?: Record<string, string> };
type InjectOptions = {
  method: string;
  url: string;
  payload?: unknown;
  headers?: Record<string, string>;
};
type Request = (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
type Context = Omit<Awaited<ReturnType<typeof createB3bApp>>, 'request' | 'app'> & {
  request: Request;
  app: Awaited<ReturnType<typeof createB3bApp>>['app'] & {
    inject: (options: InjectOptions) => Promise<HttpResult>;
  };
};
type KeyRow = { id: number; enabled: number; request_count: number; last_used_at: string | null };

async function createContext(t: TestContext) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    calls.push(String(input));
    throw new Error('不应触达上游');
  }) as typeof fetch;
  const context = (await createB3bApp({ fetchImpl })) as unknown as Context;
  t.after(() => closeB3b(context));
  return { context, calls };
}

async function createAiResource(context: Context) {
  const response = await context.request('POST', '/api/v1/resources', {
    body: {
      name: 'KEY AI 资源',
      kind: 'ai_model',
      ai: {
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:1',
        model: 'key-state-model',
        auth: 'none',
        endpoints: [{ type: 'chat', path: '/v1/chat/completions', method: 'POST' }],
      },
    },
  });
  assert.equal(response.statusCode, 201, response.payload);
  return Number(json(response).data.resource.id);
}

async function createAiAggregate(
  context: Context,
  slug: string,
  token: string,
  resourceId: number,
) {
  const response = await context.request('POST', '/api/v1/aggregates', {
    body: {
      name: `KEY ${slug}`,
      slug,
      kind: 'ai',
      accessToken: token,
      config: { modelIds: [resourceId], failover: true },
    },
  });
  assert.equal(response.statusCode, 201, response.payload);
  return Number(json(response).data.aggregate.id);
}

async function addKey(context: Context, aggregateId: number, name: string, value: string) {
  const response = await context.request('POST', `/api/v1/aggregates/${aggregateId}/keys`, {
    body: { name, value },
  });
  assert.equal(response.statusCode, 201, response.payload);
  return Number(json(response).data.key.id);
}

async function setKeyEnabled(
  context: Context,
  aggregateId: number,
  keyId: number,
  enabled: boolean,
) {
  const response = await context.request(
    'PATCH',
    `/api/v1/aggregates/${aggregateId}/keys/${keyId}/enabled`,
    { body: { enabled } },
  );
  assert.equal(response.statusCode, 200, response.payload);
}

async function listKeys(context: Context, aggregateId: number) {
  const response = await context.request('GET', `/api/v1/aggregates/${aggregateId}/keys`);
  assert.equal(response.statusCode, 200, response.payload);
  return json(response).data as Array<{ id: number }>;
}

async function deleteAllKeys(context: Context, aggregateId: number) {
  for (const item of await listKeys(context, aggregateId)) {
    const response = await context.request(
      'DELETE',
      `/api/v1/aggregates/${aggregateId}/keys/${item.id}`,
    );
    assert.equal(response.statusCode, 204, response.payload);
  }
}

async function gateway(
  context: Context,
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<HttpResult> {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  return context.app.inject({
    method,
    url,
    headers: finalHeaders,
    payload: body === undefined ? undefined : JSON.stringify(body),
  });
}

function stableHeaders(response: HttpResult) {
  const entries = Object.entries(response.headers)
    .filter(([key]) => !VOLATILE_HEADERS.has(key.toLowerCase()))
    .map(([key, value]) => [key.toLowerCase(), value]);
  return Object.fromEntries(entries);
}

function assertSame401(actual: HttpResult, baseline: HttpResult, label: string) {
  assert.equal(actual.statusCode, 401, `${label}: ${actual.payload}`);
  assert.equal(actual.payload, baseline.payload, `${label} 响应体逐字节一致`);
  assert.deepEqual(stableHeaders(actual), stableHeaders(baseline), `${label} 响应头一致`);
  assert.equal(actual.headers['www-authenticate'], 'Bearer', label);
  assert.equal(actual.headers['cache-control'], 'no-store', label);
  assert.ok(actual.headers['request-id'], label);
}

function keyRows(context: Context, aggregateId: number): KeyRow[] {
  return context.db
    .prepare(
      `SELECT id, enabled, request_count, last_used_at
         FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY id ASC`,
    )
    .all(aggregateId) as unknown as KeyRow[];
}

function aggregateMirror(context: Context, aggregateId: number) {
  return context.db
    .prepare('SELECT access_token, access_keys_migrated FROM aggregates WHERE id = ?')
    .get(aggregateId) as { access_token: string | null; access_keys_migrated: number } | undefined;
}

async function setupEnabled(context: Context) {
  const resourceId = await createAiResource(context);
  const id = await createAiAggregate(context, 'key-enabled', KEY_A, resourceId);
  const disabledId = await addKey(context, id, '停用键', KEY_B);
  await setKeyEnabled(context, id, disabledId, false);
  return id;
}

async function setupAllDisabled(context: Context) {
  const resourceId = await createAiResource(context);
  const id = await createAiAggregate(context, 'key-all-disabled', KEY_C, resourceId);
  const secondId = await addKey(context, id, '第二枚', KEY_D);
  for (const item of await listKeys(context, id)) {
    await setKeyEnabled(context, id, item.id, false);
  }
  assert.ok(secondId > 0);
  return id;
}

test('R16-01 启用密钥：有效凭据正常；缺失/错误/停用统一 401；探活口径不变', async (t) => {
  const { context, calls } = await createContext(t);
  const id = await setupEnabled(context);
  const base = '/ai/key-enabled';
  const baseline = await gateway(context, 'GET', `${base}/v1/models`, { 'x-api-key': WRONG });
  assert.equal(baseline.statusCode, 401);
  const validCases: Array<[string, Record<string, string>]> = [
    [`${base}/v1/models?token=${KEY_A}`, {}],
    [`${base}/v1/models`, { 'x-api-key': KEY_A }],
    [`${base}/v1/models`, { authorization: `Bearer ${KEY_A}` }],
    [`${base}/v1/models`, { 'x-access-token': KEY_A }],
  ];
  for (const [url, headers] of validCases) {
    const response = await gateway(context, 'GET', url, headers);
    assert.equal(response.statusCode, 200, `${url} ${response.payload}`);
  }
  const missing = await gateway(context, 'GET', `${base}/v1/models`);
  assertSame401(missing, baseline, '缺失凭据');
  const wrong = await gateway(context, 'GET', `${base}/v1/models`, { 'x-api-key': WRONG });
  assertSame401(wrong, baseline, '错误凭据');
  const disabled = await gateway(context, 'GET', `${base}/v1/models`, { 'x-api-key': KEY_B });
  assertSame401(disabled, baseline, '停用凭据');
  const chatWrong = await gateway(
    context,
    'POST',
    `${base}/v1/chat/completions`,
    { 'x-api-key': WRONG },
    { model: 'key-state-model', messages: [] },
  );
  assert.equal(chatWrong.statusCode, 401);
  const probeNoAuth = await gateway(context, 'GET', `${base}/api/hello`);
  assert.equal(probeNoAuth.statusCode, 200);
  assert.deepEqual(JSON.parse(probeNoAuth.payload), { ok: true });
  assert.equal(probeNoAuth.headers['cache-control'], 'no-store');
  const probeHead = await gateway(context, 'HEAD', `${base}/api/hello`);
  assert.equal(probeHead.statusCode, 200);
  assert.equal(probeHead.payload, '');
  const probeValid = await gateway(context, 'GET', `${base}/api/hello`, { 'x-api-key': KEY_A });
  assert.equal(probeValid.statusCode, 200);
  const probeWrong = await gateway(context, 'GET', `${base}/api/hello`, { 'x-api-key': WRONG });
  const probeDisabled = await gateway(context, 'GET', `${base}/api/hello`, {
    'x-api-key': KEY_B,
  });
  assert.equal(probeWrong.statusCode, 401);
  assertSame401(probeDisabled, probeWrong, '停用凭据探活');
  const keys = keyRows(context, id);
  assert.equal(keys.length, 2);
  assert.equal(keys.filter((row) => row.enabled === 1).length, 1);
  assert.equal(calls.length, 0, '401/模型列表/探活不触达上游');
});

test('R16-02 全部停用：非探活 401 与错误密钥逐字节一致（含 OpenAI/Anthropic 信封）', async (t) => {
  const { context, calls } = await createContext(t);
  await setupEnabled(context);
  const disabledId = await setupAllDisabled(context);
  const baselineGet = await gateway(context, 'GET', '/ai/key-enabled/v1/models', {
    'x-api-key': WRONG,
  });
  const baselinePost = await gateway(
    context,
    'POST',
    '/ai/key-enabled/v1/chat/completions',
    { 'x-api-key': WRONG },
    { model: 'key-state-model', messages: [] },
  );
  assert.equal(baselineGet.statusCode, 401);
  assert.equal(baselinePost.statusCode, 401);
  const getCases: Array<[string, Record<string, string>]> = [
    ['', {}],
    ['?token=wrong', {}],
    ['', { 'x-api-key': WRONG }],
    ['', { 'x-api-key': KEY_C }],
    ['', { 'x-api-key': KEY_D }],
    ['', { authorization: `Bearer ${KEY_C}` }],
    ['', { 'x-access-token': KEY_D }],
  ];
  for (const [query, headers] of getCases) {
    const response = await gateway(
      context,
      'GET',
      `/ai/key-all-disabled/v1/models${query}`,
      headers,
    );
    assertSame401(response, baselineGet, `GET ${query} ${JSON.stringify(headers)}`);
  }
  const postCases: Array<Record<string, string>> = [
    {},
    { 'x-api-key': WRONG },
    { 'x-api-key': KEY_C },
    { authorization: `Bearer ${KEY_D}` },
  ];
  for (const headers of postCases) {
    const response = await gateway(
      context,
      'POST',
      '/ai/key-all-disabled/v1/chat/completions',
      headers,
      { model: 'key-state-model', messages: [] },
    );
    assertSame401(response, baselinePost, `POST ${JSON.stringify(headers)}`);
  }
  assert.equal(aggregateMirror(context, disabledId)?.access_token, null, '全停用镜像保持 NULL');
  assert.equal(calls.length, 0, '全停用拒绝不触达上游');
});

test('R16-03 全部停用：探活 GET/HEAD 无凭据 200，带任意凭据 401', async (t) => {
  const { context } = await createContext(t);
  await setupEnabled(context);
  await setupAllDisabled(context);
  const probeBaselineGet = await gateway(context, 'GET', '/ai/key-enabled/api/hello', {
    'x-api-key': WRONG,
  });
  const probeBaselineHead = await gateway(context, 'HEAD', '/ai/key-enabled/api/hello', {
    'x-api-key': WRONG,
  });
  assert.equal(probeBaselineGet.statusCode, 401);
  assert.equal(probeBaselineHead.statusCode, 401);
  const getNoAuth = await gateway(context, 'GET', '/ai/key-all-disabled/api/hello');
  assert.equal(getNoAuth.statusCode, 200);
  assert.deepEqual(JSON.parse(getNoAuth.payload), { ok: true });
  assert.equal(getNoAuth.headers['cache-control'], 'no-store');
  const headNoAuth = await gateway(context, 'HEAD', '/ai/key-all-disabled/api/hello');
  assert.equal(headNoAuth.statusCode, 200);
  assert.equal(headNoAuth.payload, '');
  assert.equal(headNoAuth.headers['cache-control'], 'no-store');
  const authCases: Array<[string, Record<string, string>]> = [
    ['', { 'x-api-key': WRONG }],
    ['', { 'x-api-key': KEY_C }],
    ['', { 'x-api-key': KEY_D }],
    ['', { authorization: `Bearer ${KEY_C}` }],
    [`?token=${KEY_D}`, {}],
  ];
  for (const [query, headers] of authCases) {
    for (const method of ['GET', 'HEAD']) {
      const response = await gateway(
        context,
        method,
        `/ai/key-all-disabled/api/hello${query}`,
        headers,
      );
      const baseline = method === 'HEAD' ? probeBaselineHead : probeBaselineGet;
      assertSame401(response, baseline, `${method} ${query} ${JSON.stringify(headers)}`);
    }
  }
});

test('R16-04 全部停用：不记密钥 ID / 使用统计 / 配额，镜像保持 NULL', async (t) => {
  const { context, calls } = await createContext(t);
  const disabledId = await setupAllDisabled(context);
  for (let index = 0; index < 3; index += 1) {
    const response = await gateway(context, 'GET', '/ai/key-all-disabled/v1/models', {
      'x-api-key': KEY_C,
    });
    assert.equal(response.statusCode, 401);
  }
  await gateway(
    context,
    'POST',
    '/ai/key-all-disabled/v1/chat/completions',
    {},
    {
      model: 'key-state-model',
      messages: [],
    },
  );
  await gateway(context, 'GET', '/ai/key-all-disabled/api/hello', { 'x-api-key': KEY_D });
  for (const row of keyRows(context, disabledId)) {
    assert.equal(Number(row.request_count), 0, '全停用请求不得写访问密钥使用统计');
    assert.equal(row.last_used_at, null);
  }
  const usage = context.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_counters').get() as {
    n: number;
  };
  assert.equal(Number(usage.n), 0, '全停用拒绝不得写 AI 用量/配额');
  const mirror = aggregateMirror(context, disabledId);
  assert.equal(mirror?.access_token, null);
  assert.equal(Number(mirror?.access_keys_migrated), 1);
  flushAppAccessLogs(context.app);
  const logs = context.db
    .prepare('SELECT detail, slug FROM access_logs WHERE slug = ?')
    .all('key-all-disabled') as Array<{ detail: string }>;
  assert.ok(logs.length >= 4, '拒绝请求仍记录访问日志');
  const serialized = JSON.stringify(logs);
  assert.equal(serialized.includes('access_key_id'), false, '全停用拒绝不得记录密钥 ID');
  assert.equal(serialized.includes(KEY_C), false);
  assert.equal(serialized.includes(KEY_D), false);
  assert.equal(calls.length, 0, '全停用拒绝不触达上游');
});

async function assertZeroKeyPaths(context: Context) {
  const paths = ['', '/v1/models', '/v1/chat/completions', '/v1/messages', '/api/hello', '/nope'];
  const credentialSets: Array<[string, Record<string, string>]> = [
    ['', {}],
    ['?token=wrong', {}],
    ['', { 'x-api-key': WRONG }],
    ['', { 'x-api-key': KEY_E }],
    ['', { authorization: `Bearer ${KEY_E}` }],
  ];
  for (const pathname of paths) {
    for (const [query, headers] of credentialSets) {
      const method =
        pathname === '/v1/chat/completions' || pathname === '/v1/messages' ? 'POST' : 'GET';
      const response = await gateway(
        context,
        method,
        `/ai/key-zero${pathname}${query}`,
        headers,
        method === 'POST' ? { model: 'key-state-model', messages: [] } : undefined,
      );
      assert.equal(response.statusCode, 404, `${method} ${pathname}${query} ${response.payload}`);
      assert.equal(response.headers['cache-control'], 'no-store');
    }
  }
}

async function assertZeroKeyProbe(context: Context) {
  for (const method of ['GET', 'HEAD']) {
    const probe = await gateway(context, method, '/ai/key-zero/api/hello');
    assert.equal(probe.statusCode, 404, '零密钥探活也 404');
    assert.equal(probe.headers['cache-control'], 'no-store');
    const withKey = await gateway(context, method, '/ai/key-zero/api/hello', {
      'x-api-key': KEY_E,
    });
    assert.equal(withKey.statusCode, 404);
  }
}

async function assertInactiveAggregates404(context: Context, resourceId: number) {
  const disabledId = await createAiAggregate(context, 'key-off', KEY_A, resourceId);
  context.db.prepare('UPDATE aggregates SET enabled = 0 WHERE id = ?').run(disabledId);
  const expiredId = await createAiAggregate(context, 'key-exp', KEY_B, resourceId);
  context.db
    .prepare('UPDATE aggregates SET expires_at = ? WHERE id = ?')
    .run('2020-01-01T00:00:00.000Z', expiredId);
  const cases: Array<[string, string, Record<string, string>]> = [
    ['GET', '/v1/models', { 'x-api-key': KEY_A }],
    ['GET', '/api/hello', {}],
    ['HEAD', '/api/hello', { 'x-api-key': KEY_B }],
  ];
  for (const slug of ['key-off', 'key-exp']) {
    for (const [method, pathname, headers] of cases) {
      const response = await gateway(context, method, `/ai/${slug}${pathname}`, headers);
      assert.equal(response.statusCode, 404, `${slug} ${method} ${pathname}`);
      assert.equal(response.headers['cache-control'], 'no-store');
    }
  }
}

test('R16-05 零密钥：所有路径含探活/HEAD/带凭据均 404；停用/到期/不存在仍 404', async (t) => {
  const { context, calls } = await createContext(t);
  const resourceId = await createAiResource(context);
  const zeroId = await createAiAggregate(context, 'key-zero', KEY_E, resourceId);
  await deleteAllKeys(context, zeroId);
  const mirror = aggregateMirror(context, zeroId);
  assert.equal(mirror?.access_token, null);
  assert.equal(Number(mirror?.access_keys_migrated), 1);
  assert.equal(keyRows(context, zeroId).length, 0);
  await assertZeroKeyPaths(context);
  await assertZeroKeyProbe(context);
  await assertInactiveAggregates404(context, resourceId);
  assert.equal(calls.length, 0, '零密钥/停用/到期均不触达上游');
});

async function createRulesFixture(context: Context) {
  const ruleResource = await context.request('POST', '/api/v1/resources', {
    body: {
      name: 'KEY 规则资源',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN-SUFFIX,key-rules.example,PROXY\n',
    },
  });
  assert.equal(ruleResource.statusCode, 201, ruleResource.payload);
  const ruleId = Number(json(ruleResource).data.resource.id);
  const rules = await context.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'KEY 规则聚合',
      slug: 'key-rules',
      kind: 'rules',
      accessToken: KEY_A,
      ruleIds: [ruleId],
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    },
  });
  assert.equal(rules.statusCode, 201, rules.payload);
  return { ruleId, rulesId: Number(json(rules).data.aggregate.id) };
}

async function createProfileFixture(context: Context, ruleId: number) {
  const profile = await context.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'KEY 整包',
      slug: 'key-profile',
      kind: 'profile',
      accessToken: KEY_B,
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
        groups: [{ name: 'Proxy', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
        settings: {},
        final: 'Proxy',
      },
    },
  });
  assert.equal(profile.statusCode, 201, profile.payload);
  return Number(json(profile).data.aggregate.id);
}

async function disableAllKeys(context: Context, aggregateId: number) {
  for (const item of await listKeys(context, aggregateId)) {
    await setKeyEnabled(context, aggregateId, item.id, false);
  }
}

test('R16-06 普通聚合与整包回归：普通全停用 404、删最后匿名可读；整包保持 404', async (t) => {
  const { context } = await createContext(t);
  const { ruleId, rulesId } = await createRulesFixture(context);
  await disableAllKeys(context, rulesId);
  assert.equal(
    (await gateway(context, 'GET', '/rules/proxy/key-rules')).statusCode,
    404,
    '普通聚合全停用不得匿名',
  );
  assert.equal(
    (await gateway(context, 'GET', `/rules/proxy/key-rules?token=${KEY_A}`)).statusCode,
    404,
  );
  await deleteAllKeys(context, rulesId);
  assert.equal(
    (await gateway(context, 'GET', '/rules/proxy/key-rules')).statusCode,
    200,
    '普通聚合删除最后一枚恢复匿名可读',
  );
  const profileId = await createProfileFixture(context, ruleId);
  await disableAllKeys(context, profileId);
  assert.equal(
    (await gateway(context, 'GET', `/profile/key-profile?token=${KEY_B}`)).statusCode,
    404,
  );
  await deleteAllKeys(context, profileId);
  assert.equal(
    (await gateway(context, 'GET', '/profile/key-profile')).statusCode,
    404,
    '整包零密钥仍 404',
  );
});

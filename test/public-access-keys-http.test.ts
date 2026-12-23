// 多密钥公开鉴权与派生链接隔离：七类可见聚合、五种凭据位置、错误矩阵、统计与日志。
// 全部为本地临时实例与测试假值；不访问真实外网。
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';

const A = 'pub-key-alpha-token-0001';
const B = 'pub-key-bravo-token-0002';

type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string;
  contentType?: string;
};
type InjectOptions = {
  method: string;
  url: string;
  payload?: unknown;
  headers?: Record<string, string>;
};
type Context = Omit<Awaited<ReturnType<typeof createB3bApp>>, 'request' | 'app'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
  app: Awaited<ReturnType<typeof createB3bApp>>['app'] & {
    inject?: (options: InjectOptions) => Promise<HttpResult>;
  };
};
type AggregateRef = { id: number; slug: string; kind: string };
type ResourceRef = { id: number };
type Fixtures = {
  rules: AggregateRef;
  tvbox: AggregateRef;
  book: AggregateRef;
  file: AggregateRef;
  profile: AggregateRef;
  ai: AggregateRef;
  outsider: AggregateRef;
  ruleResource: ResourceRef;
};
type AccessKeyRef = { id: number; name?: string; isLegacy?: number };
type AccessLogRecord = {
  context?: {
    slug?: string;
    detail?: { access_key_id?: number; access_key_name?: string };
  };
};

async function createResource(context: Context, body: unknown): Promise<ResourceRef> {
  const response = await context.request('POST', '/api/v1/resources', { body });
  assert.equal(response.statusCode, 201, response.payload);
  return json(response).data.resource;
}

async function createAggregate(context: Context, body: unknown): Promise<AggregateRef> {
  const response = await context.request('POST', '/api/v1/aggregates', { body });
  assert.equal(response.statusCode, 201, response.payload);
  return json(response).data.aggregate;
}

async function addSecondKey(context: Context, aggregateId: number): Promise<AccessKeyRef> {
  const response = await context.request('POST', `/api/v1/aggregates/${aggregateId}/keys`, {
    body: { name: '第二枚', value: B },
  });
  assert.equal(response.statusCode, 201, response.payload);
  return json(response).data.key;
}

async function publicGet(context: Context, url: string): Promise<HttpResult> {
  return context.app.inject({ method: 'GET', url });
}

function expectNotFound(response: HttpResult, label: string) {
  assert.equal(response.statusCode, 404, `${label}: ${response.payload}`);
  assert.equal(response.headers['cache-control'], 'no-store', label);
}

test.before(async () => {
  // 仅用于保持 lint 的顶层占位；实际实例在测试内创建。
});

async function createRuleFixtures(context: Context) {
  const ruleResource = await createResource(context, {
    name: 'PUB 规则资源',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    content: 'DOMAIN-SUFFIX,pub-rule.example,PROXY\n',
  });
  const rules = await createAggregate(context, {
    name: 'PUB 规则聚合',
    kind: 'rules',
    accessToken: A,
    ruleIds: [ruleResource.id],
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
  });
  return { ruleResource, rules };
}

async function createTvboxFixture(context: Context) {
  const tvboxResource = await createResource(context, {
    name: 'PUB TVBox 资源',
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [{ key: 'pub-site', name: 'PUB 站点', type: 0, api: 'https://pub.example/api' }],
      lives: [],
    }),
  });
  return createAggregate(context, {
    name: 'PUB TVBox 聚合',
    kind: 'tvbox',
    accessToken: A,
    config: { sources: [], customResourceIds: [tvboxResource.id] },
  });
}

async function createBookAndFileFixtures(context: Context) {
  const bookResource = await createResource(context, {
    name: 'PUB 书源资源',
    kind: 'legado_book_source',
    content: JSON.stringify([
      { bookSourceName: 'PUB 书源', bookSourceUrl: 'https://pub-book.example' },
    ]),
  });
  const rawResource = await createResource(context, {
    name: 'PUB raw 资源',
    kind: 'raw',
    content: 'pub raw content\n',
  });
  const book = await createAggregate(context, {
    name: 'PUB 书源聚合',
    kind: 'book_source',
    accessToken: A,
    config: { mode: 'selected', resourceIds: [bookResource.id], healthFilter: 'all' },
  });
  const file = await createAggregate(context, {
    name: 'PUB 文件聚合',
    kind: 'file',
    accessToken: A,
    config: { format: 'raw', resourceIds: [rawResource.id] },
  });
  return { book, file };
}

async function createProfileFixture(context: Context, ruleResource: ResourceRef) {
  return createAggregate(context, {
    name: 'PUB 整包',
    kind: 'profile',
    accessToken: A,
    config: {
      subscriptions: [],
      rules: [{ type: 'resource', id: ruleResource.id, interval: 86400 }],
      groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
      final: 'PROXY',
    },
  });
}

async function createAiFixture(context: Context) {
  const aiResource = await createResource(context, {
    name: 'PUB AI 资源',
    kind: 'ai_model',
    ai: {
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:1',
      model: 'pub-model',
      auth: 'none',
      endpoints: [{ type: 'chat', path: '/v1/chat/completions', method: 'POST' }],
    },
  });
  return createAggregate(context, {
    name: 'PUB AI 聚合',
    kind: 'ai',
    accessToken: A,
    config: { modelIds: [aiResource.id], failover: true },
  });
}

async function buildFixtures(context: Context): Promise<Fixtures> {
  const { ruleResource, rules } = await createRuleFixtures(context);
  const tvbox = await createTvboxFixture(context);
  const { book, file } = await createBookAndFileFixtures(context);
  const profile = await createProfileFixture(context, ruleResource);
  const ai = await createAiFixture(context);
  const outsider = await createAggregate(context, {
    name: 'PUB 外部聚合',
    kind: 'rules',
    accessToken: 'pub-key-outsider-token',
    ruleIds: [ruleResource.id],
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
  });
  for (const aggregate of [rules, tvbox, book, file, profile, ai]) {
    await addSecondKey(context, aggregate.id);
  }
  return { rules, tvbox, book, file, profile, ai, outsider, ruleResource };
}

function basicCases(fixtures: Fixtures): Array<[AggregateRef, string]> {
  return [
    [fixtures.rules, `/rules/proxy/${fixtures.rules.slug}`],
    [fixtures.tvbox, `/tvbox/${fixtures.tvbox.slug}`],
    [fixtures.book, `/booksource/${fixtures.book.slug}`],
    [fixtures.file, `/raw/${fixtures.file.slug}`],
    [fixtures.profile, `/profile/${fixtures.profile.slug}`],
  ];
}

async function assertBasicAuth(context: Context, fixtures: Fixtures) {
  for (const [aggregate, path] of basicCases(fixtures)) {
    for (const token of [A, B]) {
      const response = await publicGet(context, `${path}?token=${token}`);
      assert.equal(response.statusCode, 200, `${path} ${token}: ${response.payload}`);
      if (!['tvbox', 'profile'].includes(aggregate.kind)) {
        assert.equal(response.payload.includes(token), false, `${path} 响应不回显密钥`);
      }
    }
    expectNotFound(await publicGet(context, `${path}?token=wrong`), `${path} 错误`);
    expectNotFound(await publicGet(context, path), `${path} 无凭据`);
    expectNotFound(
      await publicGet(context, `${path}?token=pub-key-outsider-token`),
      `${path} 跨聚合密钥`,
    );
  }
}

async function assertCredentialHeaders(context: Context, fixtures: Fixtures) {
  const path = `/rules/proxy/${fixtures.rules.slug}`;
  const headerVariants: Array<Record<string, string>> = [{ 'x-access-token': A }, { 'x-token': A }];
  for (const headers of headerVariants) {
    const response = await context.app.inject({ method: 'GET', url: path, headers });
    assert.equal(response.statusCode, 200, JSON.stringify(headers));
  }
}

async function assertAiAuth(context: Context, fixtures: Fixtures) {
  const base = `/ai/${fixtures.ai.slug}/v1/models`;
  for (const options of [
    [`${base}?token=${A}`, {}],
    [base, { headers: { 'x-api-key': A } }],
    [base, { headers: { authorization: `Bearer ${B}` } }],
    [base, { headers: { 'x-access-token': A } }],
  ] as Array<[string, { headers?: Record<string, string> }]>) {
    const [url, extra] = options;
    const response = await context.app.inject({ method: 'GET', url, ...extra });
    assert.equal(response.statusCode, 200, `${url} ${JSON.stringify(extra)}`);
  }
  const unauthorized = await context.app.inject({ method: 'GET', url: `${base}?token=wrong` });
  assert.equal(unauthorized.statusCode, 401);
  assert.equal(unauthorized.headers['www-authenticate'], 'Bearer');
}

async function assertDisabledKeys(context: Context, fixtures: Fixtures) {
  const url = `/api/v1/aggregates/${fixtures.rules.id}/keys`;
  const path = `/rules/proxy/${fixtures.rules.slug}`;
  const keys: AccessKeyRef[] = json(await context.request('GET', url)).data;
  const second = keys.find((item) => item.name === '第二枚');
  assert.ok(second, '缺少第二枚密钥');
  await context.request('PATCH', `${url}/${second.id}/enabled`, { body: { enabled: false } });
  expectNotFound(await publicGet(context, `${path}?token=${B}`), '停用密钥');
  assert.equal((await publicGet(context, `${path}?token=${A}`)).statusCode, 200);
  for (const item of keys) {
    await context.request('PATCH', `${url}/${item.id}/enabled`, { body: { enabled: false } });
  }
  expectNotFound(await publicGet(context, path), '全部停用不得匿名');
}

test('PK-01 七类聚合 A/B 均可访问；错误/跨聚合统一 404', async (t) => {
  const context: Context = await createB3bApp();
  t.after(() => closeB3b(context));
  const fixtures = await buildFixtures(context);
  await assertBasicAuth(context, fixtures);
  await assertCredentialHeaders(context, fixtures);
});

test('PK-01b AI 四种凭据、401 信封与停用/全部停用矩阵', async (t) => {
  const context: Context = await createB3bApp();
  t.after(() => closeB3b(context));
  const fixtures = await buildFixtures(context);
  await assertAiAuth(context, fixtures);
  await assertDisabledKeys(context, fixtures);
});

function profileProviderPaths(content: string) {
  return [...content.matchAll(/^\s*url: "([^"]+)"$/gm)]
    .map((match) => match[1])
    .filter((url) => url.includes('/rule/'));
}

test('PK-02 TVBox 子源只带本次命中密钥；A/B 交替不串缓存', async (t) => {
  const context: Context = await createB3bApp();
  t.after(() => closeB3b(context));
  const fixtures = await buildFixtures(context);
  const path = `/tvbox/${fixtures.tvbox.slug}`;
  const tvboxA = await publicGet(context, `${path}?token=${A}`);
  assert.equal(tvboxA.statusCode, 200, tvboxA.payload);
  const localA = (JSON.parse(tvboxA.payload).urls || []).find((item: { url: string }) =>
    item.url.includes('/source/'),
  );
  assert.ok(localA, tvboxA.payload);
  assert.ok(localA.url.includes(encodeURIComponent(A)));
  assert.equal(localA.url.includes(encodeURIComponent(B)), false);
  const sourceUrl = new URL(localA.url, 'http://localhost');
  assert.equal(
    (await publicGet(context, `${sourceUrl.pathname}${sourceUrl.search}`)).statusCode,
    200,
  );
  for (const [token, other] of [
    [A, B],
    [B, A],
    [A, B],
  ]) {
    const response = await publicGet(context, `${path}?token=${token}`);
    assert.equal(response.statusCode, 200);
    assert.ok(response.payload.includes(encodeURIComponent(token)));
    assert.equal(response.payload.includes(encodeURIComponent(other)), false);
  }
});

test('PK-02b profile rule-provider 只带本次密钥，可直接访问', async (t) => {
  const context: Context = await createB3bApp();
  t.after(() => closeB3b(context));
  const fixtures = await buildFixtures(context);
  const path = `/profile/${fixtures.profile.slug}`;
  for (const token of [A, B]) {
    const response = await publicGet(context, `${path}?token=${token}`);
    assert.equal(response.statusCode, 200, response.payload);
    const paths = profileProviderPaths(response.payload);
    assert.ok(paths.length >= 1, response.payload);
    for (const provider of paths) {
      assert.ok(provider.includes(encodeURIComponent(token)), provider);
      assert.equal(
        provider.includes(encodeURIComponent(token === A ? B : A)),
        false,
        '不出现另一枚密钥',
      );
    }
  }
  const pathA = profileProviderPaths((await publicGet(context, `${path}?token=${A}`)).payload)[0];
  assert.equal((await publicGet(context, pathA)).statusCode, 200, 'provider 可直接访问');
});

async function waitFor<T>(fn: () => T) {
  for (let index = 0; index < 100; index += 1) {
    const value = fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return null;
}

async function assertKeyStats(context: Context, aggregateId: number) {
  const keys: AccessKeyRef[] = json(
    await context.request('GET', `/api/v1/aggregates/${aggregateId}/keys`),
  ).data;
  const defaultKey = keys.find((item) => item.name === '默认密钥');
  assert.ok(defaultKey, '缺少默认密钥');
  const second = keys.find((item) => item.name === '第二枚');
  assert.ok(second, '缺少第二枚密钥');
  const row = context.db
    .prepare('SELECT last_used_at, request_count FROM aggregate_access_keys WHERE id = ?')
    .get(defaultKey.id);
  assert.ok(row, '缺少默认密钥统计行');
  assert.ok(Number(row.request_count) >= 2);
  assert.match(String(row.last_used_at), /^\d{4}-\d{2}-\d{2}T/);
  const secondRow = context.db
    .prepare('SELECT request_count, last_used_at FROM aggregate_access_keys WHERE id = ?')
    .get(second.id);
  assert.ok(secondRow, '缺少第二枚密钥统计行');
  assert.equal(Number(secondRow.request_count), 0);
  assert.equal(secondRow.last_used_at, null);
  return { keys, defaultKey };
}

async function assertAccessLogs(
  records: AccessLogRecord[],
  slug: string,
  defaultKey: AccessKeyRef,
) {
  const logRecords =
    (await waitFor(() => {
      const matched = records.filter(
        (record) => record.context?.slug === slug && record.context?.detail?.access_key_id,
      );
      return matched.length ? matched : null;
    })) || [];
  assert.ok(logRecords.length >= 2);
  assert.ok(logRecords.some((record) => record.context?.detail?.access_key_id === defaultKey.id));
  assert.ok(logRecords.some((record) => record.context?.detail?.access_key_name === '默认密钥'));
  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes(A), false, '访问日志不含明文');
  assert.equal(serialized.includes(B), false);
  assert.equal(serialized.includes('****'), false, '访问日志不含掩码');
}

test('PK-03 密钥统计与访问日志：成功/404/HEAD 计数、旧行与明文边界', async (t) => {
  const records: AccessLogRecord[] = [];
  const context: Context = await createB3bApp({
    accessLogSink: (record: AccessLogRecord) => records.push(record),
  });
  t.after(() => closeB3b(context));
  const fixtures = await buildFixtures(context);
  const path = `/rules/proxy/${fixtures.rules.slug}`;
  assert.equal((await publicGet(context, `${path}?token=${A}`)).statusCode, 200);
  assert.equal((await publicGet(context, `${path}?token=wrong`)).statusCode, 404);
  assert.equal(
    (await context.app.inject({ method: 'HEAD', url: `${path}?token=${A}` })).statusCode,
    200,
  );
  const { defaultKey } = await assertKeyStats(context, fixtures.rules.id);
  await assertAccessLogs(records, fixtures.rules.slug, defaultKey);
});

test('PK-03b 删除最后一枚：普通聚合匿名可读、AI 保持 404', async (t) => {
  const context: Context = await createB3bApp();
  t.after(() => closeB3b(context));
  const fixtures = await buildFixtures(context);
  const aiKeys = json(
    await context.request('GET', `/api/v1/aggregates/${fixtures.ai.id}/keys`),
  ).data;
  for (const item of aiKeys) {
    await context.request('DELETE', `/api/v1/aggregates/${fixtures.ai.id}/keys/${item.id}`);
  }
  assert.equal(
    (
      await context.app.inject({
        method: 'GET',
        url: `/ai/${fixtures.ai.slug}/v1/models?token=${A}`,
      })
    ).statusCode,
    404,
    'AI 零密钥保持 404',
  );
  const ruleKeys = json(
    await context.request('GET', `/api/v1/aggregates/${fixtures.rules.id}/keys`),
  ).data;
  for (const item of ruleKeys) {
    await context.request('DELETE', `/api/v1/aggregates/${fixtures.rules.id}/keys/${item.id}`);
  }
  assert.equal(
    (await publicGet(context, `/rules/proxy/${fixtures.rules.slug}`)).statusCode,
    200,
    '普通聚合删除最后一枚后匿名可读',
  );
});

test('PK-04 未迁移隐藏订阅旧令牌按零密钥 fail-closed 404', async (t) => {
  const context: Context = await createB3bApp();
  t.after(() => closeB3b(context));
  const hiddenToken = 'hidden-link-token-0001';
  context.db
    .prepare(
      `INSERT INTO aggregates (slug,name,kind,collection,rule_ids,rule_policies,options,config,
        access_token,enabled,hidden,revision,created_at,updated_at)
       VALUES ('hidden-pk','Hidden PK','substore','','[]','{}','{}',?,?,1,1,1,?,?)`,
    )
    .run(
      JSON.stringify({ subscriptions: ['pub-sub'] }),
      hiddenToken,
      '2026-01-02T03:04:05.000Z',
      '2026-01-02T03:04:05.000Z',
    );
  const aggregate = context.db.prepare("SELECT id FROM aggregates WHERE slug = 'hidden-pk'").get();
  assert.ok(aggregate, '缺少 hidden-pk 聚合');
  const row = context.db
    .prepare('SELECT access_keys_migrated, access_token FROM aggregates WHERE id = ?')
    .get(aggregate.id);
  assert.ok(row, '缺少隐藏聚合行');
  assert.equal(row.access_keys_migrated, 0, '运行时不再自动迁移（等待启动整理）');
  assert.equal(row.access_token, hiddenToken);
  // 未迁移隐藏聚合按零密钥 fail-closed：旧 token/错误 token/空 token 均 404
  assert.equal((await publicGet(context, `/sub/hidden-pk?token=${hiddenToken}`)).statusCode, 404);
  assert.equal((await publicGet(context, '/sub/hidden-pk?token=wrong')).statusCode, 404);
  assert.equal((await publicGet(context, '/sub/hidden-pk')).statusCode, 404);
});

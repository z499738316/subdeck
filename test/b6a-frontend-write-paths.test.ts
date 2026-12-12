/*
 * B6a 前端写路径真实证：默认入口 + 临时 DATA_DIR 走真实 inject，
 * 请求体与前端单测断言的字面量一致（use-resource-mutations.test.tsx、ai-cards.test.tsx），
 * 防止 mock 掩盖 3.0 strict schema 的 422（缺 name / 旧 accessToken+origin）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.js';
import { PUBLIC_TEST_URL, fetchReturning } from './helpers/b3b-resources-fixtures.js';

type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  ifMatch?: string;
};
type Context = Omit<Awaited<ReturnType<typeof createB3bApp>>, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};

/** 与 web/src/pages/resources/list/resource-write-payloads.ts 的输出对齐。 */
const TOGGLE_BODY = {
  name: '资源 7',
  kind: 'raw',
  slug: 'r-7',
  enabled: false,
  interval: 86400,
  description: '',
  sourceUrl: '',
  sourceAutoUpdate: true,
  sourceInterval: 21600,
  behavior: 'classical',
  format: 'text',
};

/** 与 web/src/pages/ai/use-ai-actions.ts 保存修改的 body 对齐。 */
const AI_UPDATE_BODY = { name: '演示规则', content: 'new-content' };

/** 与 web/src/pages/ai/ai-model.ts createPayload 的输出对齐。 */
const AI_CREATE_BODY = {
  name: '新规则',
  slug: 'new-rules',
  kind: 'rules',
  ruleType: 'proxy',
  interval: 3600,
  description: '由 AI 生成',
  content: 'payload',
  enabled: true,
};

function etagOf(response: HttpResult) {
  return String(response.headers.etag || '');
}

async function createResource(context: Context, body: unknown) {
  return context.request('POST', '/api/v1/resources', { body });
}

async function detailOf(context: Context, id: number) {
  return context.request('GET', `/api/v1/resources/${id}`);
}

test('资源启停：合并 name 的合法 body 走真实 PUT 200，内容不被清空', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const created = await createResource(context, {
    name: '资源 7',
    kind: 'raw',
    slug: 'r-7',
    content: '原始内容',
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.resource.id;
  const before = await detailOf(context, id);
  const updated = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: TOGGLE_BODY,
    ifMatch: etagOf(before),
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const resource = json(updated).data.resource;
  assert.equal(resource.enabled, false);
  assert.equal(resource.name, '资源 7');
  assert.equal(resource.content, '原始内容');
  const after = await detailOf(context, id);
  assert.equal(json(after).data.content, '原始内容');
  assert.equal(json(after).data.enabled, false);
});

test('资源启停：用新 ETag 可再次启用', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const created = await createResource(context, {
    name: '资源 7',
    kind: 'raw',
    slug: 'r-7',
    content: '原始内容',
  });
  const id = json(created).data.resource.id;
  const before = await detailOf(context, id);
  const disabled = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: TOGGLE_BODY,
    ifMatch: etagOf(before),
  });
  const enabled = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: { ...TOGGLE_BODY, enabled: true },
    ifMatch: etagOf(disabled),
  });
  assert.equal(enabled.statusCode, 200, enabled.payload);
  assert.equal(json(enabled).data.resource.enabled, true);
  assert.equal(json(enabled).data.resource.revision, 3);
});

test('AI 助手保存修改：必填 name + content 走真实 PUT 200', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const created = await createResource(context, {
    name: '演示规则',
    kind: 'rules',
    ruleType: 'proxy',
    content: 'old-content',
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.resource.id;
  const before = await detailOf(context, id);
  const updated = await context.request('PUT', `/api/v1/resources/${id}`, {
    body: AI_UPDATE_BODY,
    ifMatch: etagOf(before),
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const resource = json(updated).data.resource;
  assert.equal(resource.name, '演示规则');
  assert.equal(resource.content, 'new-content');
  assert.equal(resource.revision, 2);
});

test('AI 助手新建资源：无 accessToken/origin 的 body 走真实 POST 201', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const created = await createResource(context, AI_CREATE_BODY);
  assert.equal(created.statusCode, 201, created.payload);
  const resource = json(created).data.resource;
  assert.equal(resource.name, '新规则');
  assert.equal(resource.kind, 'rules');
  assert.equal(resource.content, 'payload');
  assert.equal(resource.enabled, true);
  assert.equal(Object.hasOwn(resource, 'accessToken'), false);
});

test('回归钉子：旧 accessToken/origin 字段仍被 strict schema 拒绝 422', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const created = await createResource(context, {
    ...AI_CREATE_BODY,
    accessToken: '',
    origin: 'ai',
  });
  assert.equal(created.statusCode, 422, created.payload);
  const paths = json(created).error.fieldErrors.map((item: { path: string }) => item.path);
  assert.deepEqual(paths.sort(), ['body.accessToken', 'body.origin']);
});

/*
 * F8：资源新建/导入预览。body 与 web/src/pages/resources/list/new-resource-schema.ts
 * 的非规则分支对齐：ruleType/behavior/format 只在 rules（proxy）发送，空串不再出现。
 * 生成类内容用等价最小夹具（前端模板同形状），重点验证 strict schema 接受真实 payload。
 */
const NON_RULE_CREATE_CASES = [
  {
    kind: 'tvbox_json',
    content: JSON.stringify({
      sites: [
        {
          key: 'example',
          name: '示例站点',
          type: 3,
          api: 'https://example.com/api.php/provide/vod',
        },
      ],
    }),
  },
  {
    kind: 'legado_book_source',
    content: JSON.stringify([
      { bookSourceName: '示例书源', bookSourceUrl: 'https://www.example.com' },
    ]),
  },
  { kind: 'opml', content: '' },
  { kind: 'raw', content: '' },
];

test('资源新建：TVBox/书源/OPML/通用 payload 不带 ruleType，真实 POST 201', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  for (const { kind, content } of NON_RULE_CREATE_CASES) {
    const body = {
      name: `新建 ${kind}`,
      kind,
      content,
      sourceUrl: '',
      description: '',
      enabled: true,
    };
    const response = await createResource(context, body);
    assert.equal(response.statusCode, 201, `${kind}: ${response.payload}`);
    const resource = json(response).data.resource;
    assert.equal(resource.kind, kind);
    assert.equal(resource.ruleType, '');
    assert.equal(resource.enabled, true);
  }
  const proxy = await createResource(context, {
    name: '新建代理规则',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'domain',
    format: 'yaml',
    content: 'DOMAIN-SUFFIX,example.test,PROXY\n',
    sourceUrl: '',
    description: '',
    enabled: true,
  });
  assert.equal(proxy.statusCode, 201, proxy.payload);
  assert.equal(json(proxy).data.resource.ruleType, 'proxy');
  assert.equal(json(proxy).data.resource.behavior, 'domain');
  assert.equal(json(proxy).data.resource.format, 'yaml');
});

test('来源导入预览：不带 ruleType/空串真实 POST 200；空 ruleType 回归 422', async (t) => {
  const fetchImpl = fetchReturning('hello fixture\n');
  const context = (await createB3bApp({ fetchImpl })) as Context;
  t.after(() => closeB3b(context));

  const raw = await context.request('POST', '/api/v1/resources/import', {
    body: { url: PUBLIC_TEST_URL, kind: 'raw' },
  });
  assert.equal(raw.statusCode, 200, raw.payload);
  assert.equal(json(raw).data.kind, 'raw');
  assert.equal(json(raw).data.content, 'hello fixture\n');

  const rules = await context.request('POST', '/api/v1/resources/import', {
    body: { url: PUBLIC_TEST_URL, kind: 'rules', ruleType: 'proxy' },
  });
  assert.equal(rules.statusCode, 200, rules.payload);
  assert.equal(json(rules).data.kind, 'rules');

  const emptyRuleType = await context.request('POST', '/api/v1/resources/import', {
    body: { url: PUBLIC_TEST_URL, kind: 'raw', ruleType: '' },
  });
  assert.equal(emptyRuleType.statusCode, 422, emptyRuleType.payload);
  assert.deepEqual(
    json(emptyRuleType).error.fieldErrors.map((item: { path: string }) => item.path),
    ['body.ruleType'],
  );
});

test('AI 助手新建非规则资源：服务端返回 ruleType 为空串时 body 省略该字段，真实 POST 201', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  // 与 web/src/pages/ai/ai-model.ts createPayload 对齐：非 rules 提案即使带 ruleType:''
  // 也不进 body；behavior/format 只为代理规则发送。
  const created = await createResource(context, {
    name: 'AI TVBox 源',
    slug: 'ai-tvbox',
    kind: 'tvbox_json',
    interval: 86400,
    description: '由 AI 生成',
    content: JSON.stringify({ sites: [] }),
    enabled: true,
  });
  assert.equal(created.statusCode, 201, created.payload);
  const resource = json(created).data.resource;
  assert.equal(resource.kind, 'tvbox_json');
  assert.equal(resource.ruleType, '');
});

test('回归钉子：非规则资源创建带空 ruleType 仍被 strict schema 拒绝 422', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const response = await createResource(context, {
    name: '空枚举',
    kind: 'tvbox_json',
    ruleType: '',
    content: JSON.stringify({ sites: [] }),
  });
  assert.equal(response.statusCode, 422, response.payload);
  assert.deepEqual(
    json(response).error.fieldErrors.map((item: { path: string }) => item.path),
    ['body.ruleType'],
  );
});

/*
 * F9：通知渠道编辑。更新 strict schema 不接受 body.id（id 只在路径）；
 * 草稿测试仍允许 id（审计目标），由调用方单独补。
 */
test('通知渠道编辑：无 id 的真实 PUT 200；body 带 id 回归 422', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const created = await context.request('POST', '/api/v1/notification-channels', {
    body: {
      type: 'webhook',
      name: '运维 Webhook',
      enabled: true,
      events: ['service_down'],
      url: 'https://hooks.example.test/fixture-token',
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.channel.id;

  const updateBody = {
    type: 'webhook',
    name: '运维 Webhook',
    enabled: false,
    events: ['service_down', 'service_recovered'],
  };
  const updated = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: updateBody,
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.equal(json(updated).data.channel.id, id);
  assert.equal(json(updated).data.channel.enabled, false);
  assert.deepEqual(json(updated).data.channel.events, ['service_down', 'service_recovered']);

  const withId = await context.request('PUT', `/api/v1/notification-channels/${id}`, {
    body: { ...updateBody, id },
  });
  assert.equal(withId.statusCode, 422, withId.payload);
  assert.deepEqual(
    json(withId).error.fieldErrors.map((item: { path: string }) => item.path),
    ['body.id'],
  );
});

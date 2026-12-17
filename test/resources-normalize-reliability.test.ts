/*
 * B3 资源可靠性：AC-01（空 OPML / 0 模型 AI 启停与局部更新）与 AC-11 资源 slug 不可变。
 * 临时 DATA_DIR；不访问外网/生产，不写仓库 data/。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { auditRows, closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';

type BaseContext = Awaited<ReturnType<typeof createB3bApp>>;
type HttpResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  ifMatch?: string | string[];
};
type Context = Omit<BaseContext, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};

const EMPTY_OPML = '';
const VALID_OPML = JSON.stringify({
  version: 1,
  title: '订阅清单',
  feeds: [{ title: 'Feed A', xmlUrl: 'https://feed.example.test/a.xml' }],
});
const ZERO_MODEL_AI = {
  name: '零模型集群',
  kind: 'ai_model',
  ai: { baseUrl: 'https://api.example.test/v1', auth: 'none', models: [] },
};
const MULTI_MODEL_AI = {
  name: '多模型集群',
  kind: 'ai_model',
  ai: {
    baseUrl: 'https://api.example.test/v1',
    auth: 'none',
    models: [
      {
        model: 'model-a',
        mappings: ['model-a'],
        enabled: true,
        type: 'chat',
        endpoints: [{ type: 'chat', path: '/v1/chat/completions', method: 'POST' }],
        pricing: { configured: true, input: 1, output: 2 },
        budget: { enabled: true, dailyTokens: 100 },
      },
      { model: 'model-b', mappings: ['model-b'], enabled: false, type: 'chat' },
    ],
  },
};

async function setup(t: TestContext): Promise<Context> {
  const ctx = (await createB3bApp()) as Context;
  t.after(() => closeB3b(ctx));
  return ctx;
}

function togglePayload(resource: Record<string, unknown>, enabled: boolean) {
  const payload: Record<string, unknown> = {
    name: resource.name,
    kind: resource.kind,
    slug: resource.slug,
    enabled,
    description: resource.description ?? '',
    sourceUrl: resource.sourceUrl ?? '',
    sourceAutoUpdate: resource.sourceAutoUpdate ?? true,
    sourceInterval: resource.sourceInterval ?? 21600,
  };
  if (resource.kind === 'rules') payload.ruleType = resource.ruleType || 'proxy';
  if (typeof resource.behavior === 'string') payload.behavior = resource.behavior;
  if (typeof resource.format === 'string') payload.format = resource.format;
  return payload;
}

test('AC-01 空 OPML：启停/局部改名成功且保持空；非空 OPML 局部更新保留 feeds', async (t) => {
  const ctx = await setup(t);
  const created = await ctx.request('POST', '/api/v1/resources', {
    body: { name: '空 OPML', kind: 'opml', content: EMPTY_OPML },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const empty = json(created).data.resource;
  assert.equal(empty.content, EMPTY_OPML);

  let revision = empty.revision;
  for (const enabled of [false, true]) {
    const res = await ctx.request('PUT', `/api/v1/resources/${empty.id}`, {
      body: togglePayload(empty, enabled),
      ifMatch: `"rev-${revision}"`,
    });
    assert.equal(res.statusCode, 200, res.payload);
    assert.equal(json(res).data.resource.enabled, enabled);
    assert.equal(json(res).data.resource.content, EMPTY_OPML, '启停不得改动空 OPML 内容');
    revision = json(res).data.resource.revision;
  }
  const renamed = await ctx.request('PUT', `/api/v1/resources/${empty.id}`, {
    body: { name: '空 OPML 改名' },
    ifMatch: `"rev-${revision}"`,
  });
  assert.equal(renamed.statusCode, 200, renamed.payload);
  assert.equal(json(renamed).data.resource.name, '空 OPML 改名');
  assert.equal(json(renamed).data.resource.content, EMPTY_OPML);

  const nonEmpty = await ctx.request('POST', '/api/v1/resources', {
    body: { name: '非空 OPML', kind: 'opml', content: VALID_OPML },
  });
  assert.equal(nonEmpty.statusCode, 201, nonEmpty.payload);
  const opml = json(nonEmpty).data.resource;
  const kept = await ctx.request('PUT', `/api/v1/resources/${opml.id}`, {
    body: { name: '非空 OPML 改名', enabled: false },
    ifMatch: `"rev-${opml.revision}"`,
  });
  assert.equal(kept.statusCode, 200, kept.payload);
  assert.equal(json(kept).data.resource.enabled, false);
  assert.match(json(kept).data.resource.content, /feed\.example\.test\/a\.xml/);

  const detail = await ctx.request('GET', `/api/v1/resources/${opml.id}`);
  const cleared = await ctx.request('PUT', `/api/v1/resources/${opml.id}`, {
    body: { name: '非空 OPML 改名', content: '' },
    ifMatch: detail.headers.etag,
  });
  assert.equal(cleared.statusCode, 422, cleared.payload);
  assert.equal(json(cleared).error.code, 'validation_failed');
  assert.ok(
    json(cleared).error.fieldErrors.some(
      (item: { path: string; message: string }) =>
        item.path === 'body.content' && item.message.includes('至少需要 1 个 feed'),
    ),
    cleared.payload,
  );
  const after = await ctx.request('GET', `/api/v1/resources/${opml.id}`);
  assert.equal(json(after).data.revision, json(detail).data.revision);
  assert.match(json(after).data.content, /feed\.example\.test\/a\.xml/);
});

test('AC-01 OPML 校验仍拒绝坏 JSON 与 0 feed 创建', async (t) => {
  const ctx = await setup(t);
  const invalid = await ctx.request('POST', '/api/v1/resources', {
    body: { name: '非法 OPML', kind: 'opml', content: '{bad json' },
  });
  assert.equal(invalid.statusCode, 422, invalid.payload);
  const zeroFeed = await ctx.request('POST', '/api/v1/resources', {
    body: {
      name: '0 feed OPML',
      kind: 'opml',
      content: JSON.stringify({ version: 1, title: '零 Feed', feeds: [] }),
    },
  });
  assert.equal(zeroFeed.statusCode, 422, zeroFeed.payload);
});

test('AC-01 0 模型 AI：启停/仅改基础连接/显式空模型均保留空态，多模型局部更新不丢字段', async (t) => {
  const ctx = await setup(t);
  const created = await ctx.request('POST', '/api/v1/resources', { body: ZERO_MODEL_AI });
  assert.equal(created.statusCode, 201, created.payload);
  const zero = json(created).data.resource;
  assert.deepEqual(zero.ai.models, []);

  const off = await ctx.request('PUT', `/api/v1/resources/${zero.id}`, {
    body: togglePayload(zero, false),
    ifMatch: `"rev-${zero.revision}"`,
  });
  assert.equal(off.statusCode, 200, off.payload);
  assert.equal(json(off).data.resource.enabled, false);
  assert.deepEqual(json(off).data.resource.ai.models, []);
  const on = await ctx.request('PUT', `/api/v1/resources/${zero.id}`, {
    body: togglePayload(zero, true),
    ifMatch: off.headers.etag,
  });
  assert.equal(on.statusCode, 200, on.payload);
  assert.deepEqual(json(on).data.resource.ai.models, []);

  const partial = await ctx.request('PUT', `/api/v1/resources/${zero.id}`, {
    body: { name: '零模型改名', ai: { baseUrl: 'https://api2.example.test/v1' } },
    ifMatch: on.headers.etag,
  });
  assert.equal(partial.statusCode, 200, partial.payload);
  assert.equal(json(partial).data.resource.ai.baseUrl, 'https://api2.example.test/v1');
  assert.deepEqual(json(partial).data.resource.ai.models, []);
  assert.equal(json(partial).data.resource.name, '零模型改名');

  const explicitEmpty = await ctx.request('PUT', `/api/v1/resources/${zero.id}`, {
    body: { name: '零模型改名', ai: { models: [] } },
    ifMatch: partial.headers.etag,
  });
  assert.equal(explicitEmpty.statusCode, 200, explicitEmpty.payload);
  assert.deepEqual(json(explicitEmpty).data.resource.ai.models, []);

  const invalidRow = await ctx.request('POST', '/api/v1/resources', {
    body: {
      name: '非法模型行',
      kind: 'ai_model',
      ai: { baseUrl: 'https://api.example.test/v1', auth: 'none', models: [{ model: '' }] },
    },
  });
  assert.equal(invalidRow.statusCode, 422, invalidRow.payload);
  assert.equal(json(invalidRow).error.code, 'validation_failed');

  const invalidShape = await ctx.request('POST', '/api/v1/resources', {
    body: { name: '非法 AI 结构', kind: 'ai_model', ai: 'bad' },
  });
  assert.equal(invalidShape.statusCode, 422, invalidShape.payload);
});

test('AC-01 多模型 AI 局部更新保留既有模型/端点/价格/预算', async (t) => {
  const ctx = await setup(t);
  const multiCreated = await ctx.request('POST', '/api/v1/resources', { body: MULTI_MODEL_AI });
  assert.equal(multiCreated.statusCode, 201, multiCreated.payload);
  const multi = json(multiCreated).data.resource;
  const updated = await ctx.request('PUT', `/api/v1/resources/${multi.id}`, {
    body: { name: '多模型改名' },
    ifMatch: `"rev-${multi.revision}"`,
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const models = json(updated).data.resource.ai.models;
  assert.equal(models.length, 2);
  assert.equal(models[0].model, 'model-a');
  assert.deepEqual(models[0].mappings, ['model-a']);
  assert.equal(models[0].endpoints[0].type, 'chat');
  assert.equal(models[0].pricing.input, 1);
  assert.equal(models[0].budget.dailyTokens, 100);
  assert.equal(models[1].enabled, false);

  const onlyBase = await ctx.request('PUT', `/api/v1/resources/${multi.id}`, {
    body: { name: '多模型改名', ai: { baseUrl: 'https://api3.example.test/v1' } },
    ifMatch: updated.headers.etag,
  });
  assert.equal(onlyBase.statusCode, 200, onlyBase.payload);
  assert.equal(json(onlyBase).data.resource.ai.models.length, 2);

  const cleared = await ctx.request('PUT', `/api/v1/resources/${multi.id}`, {
    body: { name: '多模型改名', ai: { models: [] } },
    ifMatch: onlyBase.headers.etag,
  });
  assert.equal(cleared.statusCode, 200, cleared.payload);
  assert.deepEqual(json(cleared).data.resource.ai.models, []);
});

test('AC-11 资源 slug 创建后固定：不同 slug 原子 422，相同/省略正常，创建仍支持显式 slug', async (t) => {
  const ctx = await setup(t);
  const created = await ctx.request('POST', '/api/v1/resources', {
    body: { name: '固定标识', kind: 'raw', content: 'hello', slug: 'fixed-raw-slug' },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const resource = json(created).data.resource;
  assert.equal(resource.slug, 'fixed-raw-slug');
  const auditsBefore = auditRows(ctx.db, 'resource.update').length;
  const detail = await ctx.request('GET', `/api/v1/resources/${resource.id}`);
  const changed = await ctx.request('PUT', `/api/v1/resources/${resource.id}`, {
    body: { name: '改名但不该生效', slug: 'renamed-raw-slug', content: 'changed' },
    ifMatch: detail.headers.etag,
  });
  assert.equal(changed.statusCode, 422, changed.payload);
  assert.equal(json(changed).error.code, 'validation_failed');
  assert.ok(
    json(changed).error.fieldErrors.some(
      (item: { path: string; message: string }) =>
        item.path === 'body.slug' && item.message.includes('不可修改'),
    ),
    changed.payload,
  );
  const after = await ctx.request('GET', `/api/v1/resources/${resource.id}`);
  assert.equal(json(after).data.slug, 'fixed-raw-slug');
  assert.equal(json(after).data.name, '固定标识');
  assert.equal(json(after).data.content, 'hello');
  assert.equal(json(after).data.revision, json(detail).data.revision);
  assert.equal(auditRows(ctx.db, 'resource.update').length, auditsBefore);

  const omitted = await ctx.request('PUT', `/api/v1/resources/${resource.id}`, {
    body: { name: '省略 slug' },
    ifMatch: after.headers.etag,
  });
  assert.equal(omitted.statusCode, 200, omitted.payload);
  assert.equal(json(omitted).data.resource.slug, 'fixed-raw-slug');

  const same = await ctx.request('PUT', `/api/v1/resources/${resource.id}`, {
    body: { name: '相同 slug', slug: 'fixed-raw-slug' },
    ifMatch: omitted.headers.etag,
  });
  assert.equal(same.statusCode, 200, same.payload);

  const createdExplicit = await ctx.request('POST', '/api/v1/resources', {
    body: { name: '新显式', kind: 'raw', content: 'x', slug: 'new-explicit-slug' },
  });
  assert.equal(createdExplicit.statusCode, 201, createdExplicit.payload);
  assert.equal(json(createdExplicit).data.resource.slug, 'new-explicit-slug');
  const conflict = await ctx.request('POST', '/api/v1/resources', {
    body: { name: '冲突', kind: 'raw', content: 'x', slug: 'new-explicit-slug' },
  });
  assert.equal(conflict.statusCode, 409, conflict.payload);
});

test('AC-11 空 OPML 口径：空内容保存 200，直接提交空 feeds JSON 仍 422', async (t) => {
  const ctx = await setup(t);
  const created = await ctx.request('POST', '/api/v1/resources', {
    body: { name: '空 OPML 保存', kind: 'opml', content: '' },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const resource = json(created).data.resource;
  assert.equal(resource.content, '');
  const saved = await ctx.request('PUT', `/api/v1/resources/${resource.id}`, {
    body: { name: '空 OPML 保存', content: '' },
    ifMatch: `"rev-${resource.revision}"`,
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  assert.equal(json(saved).data.resource.content, '');
  const detail = await ctx.request('GET', `/api/v1/resources/${resource.id}`);
  const rejected = await ctx.request('PUT', `/api/v1/resources/${resource.id}`, {
    body: { name: '空 OPML 保存', content: JSON.stringify({ version: 1, title: '', feeds: [] }) },
    ifMatch: detail.headers.etag,
  });
  assert.equal(rejected.statusCode, 422, rejected.payload);
  assert.equal(json(rejected).error.code, 'validation_failed');
  assert.ok(
    json(rejected).error.fieldErrors.some(
      (item: { path: string; message: string }) =>
        item.path === 'body.feeds' && item.message.includes('至少需要 1 个 feed'),
    ),
    rejected.payload,
  );
  const after = await ctx.request('GET', `/api/v1/resources/${resource.id}`);
  assert.equal(json(after).data.revision, json(detail).data.revision);
  assert.equal(json(after).data.content, '');
});

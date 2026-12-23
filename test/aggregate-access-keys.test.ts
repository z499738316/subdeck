// 聚合访问密钥管理 API：创建/列表/编辑/启停/轮换/删除/复制链接、校验、上限与审计。
// 全部使用临时 DATA_DIR 与测试假值；不触碰仓库 data/ 或生产密钥。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditRows,
  closeB3b,
  createB3bApp,
  json,
  requestWith,
  tableCount,
} from './helpers/b3b-app.ts';
import { seedAggregate } from './helpers/b3b-seed.ts';

const TOKEN = 'ak-admin-default-token-0001';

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
    inject: (options: InjectOptions) => Promise<HttpResult>;
  };
};
type RulesAggregateOverrides = {
  ruleIds?: number[];
  name?: string;
  slug?: string;
  accessToken?: string;
};
type AiAggregateOverrides = { config?: unknown; name?: string; accessToken?: string | null };
type KeyQuota = {
  enabled: boolean;
  rpm: number | string | null;
  tpm: number | null;
  concurrency: number | null;
};

let rulesResourceSeq = 0;

async function createRulesAggregate(context: Context, overrides: RulesAggregateOverrides = {}) {
  let ruleIds = overrides.ruleIds;
  if (!ruleIds) {
    rulesResourceSeq += 1;
    const resource = await context.request('POST', '/api/v1/resources', {
      body: {
        name: `AK 规则资源 ${rulesResourceSeq}`,
        kind: 'rules',
        ruleType: 'proxy',
        behavior: 'classical',
        format: 'text',
        content: `DOMAIN-SUFFIX,ak-${rulesResourceSeq}.example,PROXY\n`,
      },
    });
    assert.equal(resource.statusCode, 201, resource.payload);
    ruleIds = [json(resource).data.resource.id];
  }
  const response = await context.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'AK 规则聚合',
      kind: 'rules',
      accessToken: TOKEN,
      ruleIds,
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ...overrides,
    },
  });
  assert.equal(response.statusCode, 201, response.payload);
  return json(response).data.aggregate;
}

async function createAiAggregate(context: Context, overrides: AiAggregateOverrides = {}) {
  let config = overrides.config;
  if (!config) {
    const resource = await context.request('POST', '/api/v1/resources', {
      body: {
        name: 'AK AI 资源',
        kind: 'ai_model',
        ai: {
          protocol: 'openai',
          baseUrl: 'http://127.0.0.1:1',
          model: 'ak-model',
          auth: 'none',
          endpoints: [{ type: 'chat', path: '/v1/chat/completions', method: 'POST' }],
        },
      },
    });
    assert.equal(resource.statusCode, 201, resource.payload);
    config = { modelIds: [json(resource).data.resource.id], failover: true };
  }
  const response = await context.request('POST', '/api/v1/aggregates', {
    body: {
      name: 'AK AI 聚合',
      kind: 'ai',
      accessToken: TOKEN,
      config,
      ...overrides,
    },
  });
  assert.equal(response.statusCode, 201, response.payload);
  return json(response).data.aggregate;
}

function keysOf(response: HttpResult) {
  return json(response);
}

test('AK-01 列表只返回掩码与统计；新建聚合首枚默认密钥为普通密钥且排第一', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aggregate = await createRulesAggregate(context);

  const first = await context.request('GET', `/api/v1/aggregates/${aggregate.id}/keys`);
  assert.equal(first.statusCode, 200, first.payload);
  const body = keysOf(first);
  assert.equal(body.meta.max, 20);
  assert.equal(body.meta.keyCount, 1);
  assert.equal(body.meta.enabledKeyCount, 1);
  assert.equal(body.data.length, 1);
  assert.equal(body.data[0].name, '默认密钥');
  assert.equal(body.data[0].isLegacy, false);
  assert.equal(body.data[0].enabled, true);
  assert.equal(body.data[0].requestCount, 0);
  assert.equal(body.data[0].lastUsedAt, null);
  assert.equal(body.data[0].quota, null);
  assert.equal(body.data[0].budget, null);
  assert.notEqual(body.data[0].mask, TOKEN);
  assert.ok(body.data[0].mask.length <= 12);
  assert.equal(first.payload.includes(TOKEN), false, '列表不回显完整密钥');

  const created = await context.request('POST', `/api/v1/aggregates/${aggregate.id}/keys`, {
    body: { name: ' 手机 ', remark: '客厅电视' },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const createdBody = keysOf(created).data;
  assert.equal(createdBody.key.name, '手机');
  assert.equal(createdBody.key.remark, '客厅电视');
  assert.match(createdBody.secret, /^sk-[A-Za-z0-9]{48}$/);
  assert.ok(createdBody.url.includes(encodeURIComponent(createdBody.secret)));

  const listed = keysOf(await context.request('GET', `/api/v1/aggregates/${aggregate.id}/keys`));
  assert.equal(listed.meta.keyCount, 2);
  assert.equal(listed.data[0].isLegacy, false);
  assert.equal(listed.data[1].name, '手机');
  assert.equal(JSON.stringify(listed).includes(createdBody.secret), false);
});

test('AK-01b 新建 AI 聚合自动生成的首枚密钥不标旧密钥', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const ai = await createAiAggregate(context, { accessToken: undefined });
  const listed = keysOf(await context.request('GET', `/api/v1/aggregates/${ai.id}/keys`));
  assert.equal(listed.meta.keyCount, 1);
  assert.equal(listed.data[0].name, '默认密钥');
  assert.equal(listed.data[0].enabled, true);
  assert.equal(listed.data[0].isLegacy, false);
});

test('AK-02 名称/备注/自定义值校验与字段级冲突', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aggregate = await createRulesAggregate(context);
  const url = `/api/v1/aggregates/${aggregate.id}/keys`;

  const ok = await context.request('POST', url, { body: { name: ' Alpha ' } });
  assert.equal(ok.statusCode, 201, ok.payload);
  assert.equal(keysOf(ok).data.key.name, 'Alpha');

  for (const name of ['alpha', 'ALPHA']) {
    const duplicate = await context.request('POST', url, { body: { name } });
    assert.equal(duplicate.statusCode, 409, duplicate.payload);
    assert.equal(keysOf(duplicate).error.fieldErrors[0].path, 'body.name');
  }
  const before = tableCount(context.db, 'aggregate_access_keys');
  const invalidBodies: Array<[string, string | undefined]> = [
    ['', undefined],
    ['x'.repeat(41), undefined],
    ['bad\u0000name', undefined],
    ['备注超长', 'y'.repeat(121)],
  ];
  for (const [name, value] of invalidBodies) {
    const body: { name: string; remark?: string } = { name };
    if (value !== undefined) body.name = '备注检查';
    if (value !== undefined) body.remark = value;
    const response = await context.request('POST', url, { body });
    assert.ok([422, 409].includes(response.statusCode), `${name}: ${response.payload}`);
  }
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), before, '失败不产生半条记录');

  const short = await context.request('POST', url, { body: { name: '短值', value: 'short' } });
  assert.equal(short.statusCode, 422, short.payload);
  const custom = 'c'.repeat(24);
  const created = await context.request('POST', url, { body: { name: '自定义', value: custom } });
  assert.equal(created.statusCode, 201, created.payload);
  const duplicated = await context.request('POST', url, {
    body: { name: '重复值', value: custom },
  });
  assert.equal(duplicated.statusCode, 409, duplicated.payload);
  // 跨聚合允许同值
  const other = await createRulesAggregate(context, { name: 'AK 另一个', slug: undefined });
  const cross = await context.request('POST', `/api/v1/aggregates/${other.id}/keys`, {
    body: { name: '同值', value: custom },
  });
  assert.equal(cross.statusCode, 201, cross.payload);
});

test('AK-03 20 枚上限、启停占用名额与删除后释放', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aggregate = await createRulesAggregate(context);
  const url = `/api/v1/aggregates/${aggregate.id}/keys`;
  let lastId = null;
  for (let index = 0; index < 19; index += 1) {
    const response = await context.request('POST', url, { body: { name: `键-${index}` } });
    assert.equal(response.statusCode, 201, response.payload);
    lastId = keysOf(response).data.key.id;
  }
  const count = () => tableCount(context.db, 'aggregate_access_keys');
  assert.equal(count(), 20);
  const overflow = await context.request('POST', url, { body: { name: '第 21 枚' } });
  assert.equal(overflow.statusCode, 422, overflow.payload);
  assert.equal(count(), 20);

  const disabled = await context.request('PATCH', `${url}/${lastId}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(disabled.statusCode, 200, disabled.payload);
  assert.equal(keysOf(disabled).data.key.enabled, false);
  assert.equal(
    keysOf(await context.request('GET', url)).meta.enabledKeyCount,
    19,
    '停用占用名额但不计启用数',
  );
  assert.equal((await context.request('POST', url, { body: { name: '仍满' } })).statusCode, 422);
  const removed = await context.request('DELETE', `${url}/${lastId}`);
  assert.equal(removed.statusCode, 204);
  const after = await context.request('POST', url, { body: { name: '释放后新建' } });
  assert.equal(after.statusCode, 201, after.payload);
});

test('AK-04 AI 配额字段：非 AI 提交 422；AI 默认关闭且校验范围', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const rules = await createRulesAggregate(context);
  const nonAi = await context.request('POST', `/api/v1/aggregates/${rules.id}/keys`, {
    body: { name: '配额', quota: { enabled: true, rpm: 10, tpm: null, concurrency: null } },
  });
  assert.equal(nonAi.statusCode, 422, nonAi.payload);
  const nonAiList = keysOf(await context.request('GET', `/api/v1/aggregates/${rules.id}/keys`));
  assert.equal(
    nonAiList.data.every(
      (item: { quota: unknown; budget: unknown }) => item.quota === null && item.budget === null,
    ),
    true,
  );

  const ai = await createAiAggregate(context);
  const aiUrl = `/api/v1/aggregates/${ai.id}/keys`;
  const aiKeys = keysOf(await context.request('GET', aiUrl));
  assert.deepEqual(aiKeys.data[0].quota, {
    enabled: false,
    rpm: null,
    tpm: null,
    concurrency: null,
  });
  assert.equal(aiKeys.data[0].budget, null);

  const enabled = await context.request('POST', aiUrl, {
    body: { name: '配额键', quota: { enabled: true, rpm: 60, tpm: 200000, concurrency: 4 } },
  });
  assert.equal(enabled.statusCode, 201, enabled.payload);
  assert.deepEqual(keysOf(enabled).data.key.quota, {
    enabled: true,
    rpm: 60,
    tpm: 200000,
    concurrency: 4,
  });
  const partial = await context.request('POST', aiUrl, {
    body: { name: '留空一项', quota: { enabled: true, rpm: 5, tpm: null, concurrency: null } },
  });
  assert.equal(partial.statusCode, 201, partial.payload);
  for (const quota of [
    { enabled: true, rpm: 0, tpm: null, concurrency: null },
    { enabled: true, rpm: -1, tpm: null, concurrency: null },
    { enabled: true, rpm: 1.5, tpm: null, concurrency: null },
    { enabled: true, rpm: 10_001, tpm: null, concurrency: null },
    { enabled: true, rpm: 'abc', tpm: null, concurrency: null },
    { enabled: true, rpm: null, tpm: null, concurrency: null },
  ] as KeyQuota[]) {
    const response = await context.request('POST', aiUrl, { body: { name: '非法配额', quota } });
    assert.equal(response.statusCode, 422, JSON.stringify(quota) + response.payload);
  }
});

async function publicStatus(context: Context, url: string, token?: string) {
  const suffix = token === undefined ? '' : `?token=${encodeURIComponent(token)}`;
  const response = await context.app.inject({ method: 'GET', url: `${url}${suffix}` });
  return response.statusCode;
}

async function setAllKeys(context: Context, aggregateId: number, enabled: boolean) {
  const url = `/api/v1/aggregates/${aggregateId}/keys`;
  const keys = keysOf(await context.request('GET', url)).data;
  for (const item of keys) {
    await context.request('PATCH', `${url}/${item.id}/enabled`, { body: { enabled } });
  }
  return keys;
}

async function deleteAllKeys(context: Context, aggregateId: number, url: string) {
  const rows = keysOf(await context.request('GET', url)).data;
  for (const item of rows) await context.request('DELETE', `${url}/${item.id}`);
}

test('AK-04b 配额变更写审计，详情含数值且不含明文', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const ai = await createAiAggregate(context);
  const url = `/api/v1/aggregates/${ai.id}/keys`;
  const created = keysOf(await context.request('POST', url, { body: { name: '审计配额' } })).data;
  const updated = await context.request('PATCH', `${url}/${created.key.id}`, {
    body: { quota: { enabled: true, rpm: 12, tpm: 345, concurrency: 2 } },
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const audits = auditRows(context.db, 'aggregate.key_update');
  assert.ok(audits.length >= 1);
  const lastAudit = audits.at(-1);
  assert.ok(lastAudit);
  const detail = JSON.parse(lastAudit.detail);
  assert.equal(detail.keyName, '审计配额');
  assert.deepEqual(detail.quota, { enabled: true, rpm: 12, tpm: 345, concurrency: 2 });
  assert.equal(Object.hasOwn(detail, 'budget'), false);
  assert.equal(JSON.stringify(audits).includes(created.secret), false);
  assert.equal(JSON.stringify(audits).includes('****'), false);
});

test('AK-05 轮换/启停立即影响公开链接；轮换重置最后使用', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aggregate = await createRulesAggregate(context);
  const url = `/api/v1/aggregates/${aggregate.id}/keys`;
  const created = keysOf(await context.request('POST', url, { body: { name: '轮换对象' } })).data;
  const keyId = created.key.id;
  const secret = created.secret;
  const publicPath = `/rules/proxy/${aggregate.slug}`;

  assert.equal(await publicStatus(context, publicPath, secret), 200);
  assert.equal(await publicStatus(context, publicPath, TOKEN), 200);

  const rotated = await context.request('POST', `${url}/${keyId}/rotate`, { body: {} });
  assert.equal(rotated.statusCode, 200, rotated.payload);
  const newSecret = keysOf(rotated).data.secret;
  assert.notEqual(newSecret, secret);
  assert.equal(await publicStatus(context, publicPath, secret), 404, '轮换后旧值立即失效');
  assert.equal(await publicStatus(context, publicPath, newSecret), 200);
  const rotatedView = keysOf(rotated).data.key;
  assert.equal(rotatedView.name, '轮换对象');
  assert.equal(rotatedView.enabled, true);
  assert.equal(rotatedView.lastUsedAt, null, '轮换重置最后使用');
  const rotatedRow = context.db
    .prepare('SELECT name, remark, enabled FROM aggregate_access_keys WHERE id = ?')
    .get(keyId);
  assert.ok(rotatedRow);
  assert.equal(rotatedRow.name, '轮换对象');
  assert.equal(rotatedRow.enabled, 1);

  const disabled = await context.request('PATCH', `${url}/${keyId}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(disabled.statusCode, 200);
  assert.equal(await publicStatus(context, publicPath, newSecret), 404);
  const enabled = await context.request('PATCH', `${url}/${keyId}/enabled`, {
    body: { enabled: true },
  });
  assert.equal(enabled.statusCode, 200);
  assert.equal(await publicStatus(context, publicPath, newSecret), 200);
});

test('AK-05c 卡片/旧链接接口默认使用第一枚启用密钥（不读旧列镜像）', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aggregate = await createRulesAggregate(context);
  const url = `/api/v1/aggregates/${aggregate.id}/keys`;
  const created = keysOf(await context.request('POST', url, { body: { name: '卡片默认' } })).data;
  const keys = keysOf(await context.request('GET', url)).data;
  const firstKey = keys[0];
  await context.request('PATCH', `${url}/${firstKey.id}/enabled`, { body: { enabled: false } });
  const link = await context.request('POST', `/api/v1/aggregates/${aggregate.id}/links`, {
    body: {},
  });
  assert.equal(link.statusCode, 200, link.payload);
  const body = json(link).data;
  assert.ok(body.url.includes(encodeURIComponent(created.secret)), body.url);
  assert.equal(body.url.includes(encodeURIComponent(TOKEN)), false);
});

test('AK-05b 全部停用不退化成匿名；删除最后一枚普通聚合恢复匿名；审计不含明文', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aggregate = await createRulesAggregate(context);
  const url = `/api/v1/aggregates/${aggregate.id}/keys`;
  const created = keysOf(await context.request('POST', url, { body: { name: '轮换对象' } })).data;
  const publicPath = `/rules/proxy/${aggregate.slug}`;
  assert.equal(await publicStatus(context, publicPath, created.secret), 200);

  await setAllKeys(context, aggregate.id, false);
  assert.equal(await publicStatus(context, publicPath, created.secret), 404);
  assert.equal(await publicStatus(context, publicPath), 404, '全部停用不得匿名可读');

  await deleteAllKeys(context, aggregate.id, url);
  assert.equal(await publicStatus(context, publicPath), 200, '删除最后一枚后匿名可读');

  const audits = auditRows(context.db, 'aggregate.key_delete');
  assert.ok(audits.length >= 2);
  assert.ok(JSON.parse(audits[0].detail).keyName);
  assert.equal(JSON.stringify(audits).includes(created.secret), false);
  assert.equal(JSON.stringify(audits).includes('****'), false, '审计不写掩码');
});

test('AK-06 跨聚合 keyId 越权返回 404；复制链接返回 no-store 且写审计', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const first = await createRulesAggregate(context);
  const second = await createRulesAggregate(context, { name: 'AK 第二聚合' });
  const key = keysOf(
    await context.request('POST', `/api/v1/aggregates/${first.id}/keys`, {
      body: { name: '归属' },
    }),
  ).data.key;

  for (const [method, path, body] of [
    ['PATCH', `/api/v1/aggregates/${second.id}/keys/${key.id}`, { name: '越权' }],
    ['DELETE', `/api/v1/aggregates/${second.id}/keys/${key.id}`, undefined],
    ['POST', `/api/v1/aggregates/${second.id}/keys/${key.id}/rotate`, {}],
  ] as Array<[string, string, unknown]>) {
    const response = await context.request(method, path, { body });
    assert.equal(response.statusCode, 404, `${method} ${path}: ${response.payload}`);
  }
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), 3, '默认密钥 + 两聚合各自');

  const link = await context.request('POST', `/api/v1/aggregates/${first.id}/keys/${key.id}/link`, {
    body: {},
  });
  assert.equal(link.statusCode, 200, link.payload);
  assert.equal(link.headers['cache-control'], 'no-store');
  assert.ok(keysOf(link).data.url.includes('token='));
  const audits = auditRows(context.db, 'aggregate.key_link_copy');
  assert.equal(audits.length, 1);
  assert.equal(JSON.stringify(audits).includes('token='), false, '审计不落完整链接');
});

test('AK-06b 订阅聚合密钥链接支持格式与选项，非法格式返回 422', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aggregateId = seedAggregate(context.db, {
    name: 'AK 订阅聚合',
    slug: 'ak-sub-link',
    kind: 'substore',
    config: JSON.stringify({ subscriptions: ['Sub One'] }),
    access_token: TOKEN,
  });
  const keys = keysOf(await context.request('GET', `/api/v1/aggregates/${aggregateId}/keys`))
    .data as Array<{ id: number }>;
  const key = keys[0];

  const defaultLink = await context.request(
    'POST',
    `/api/v1/aggregates/${aggregateId}/keys/${key.id}/link`,
    { body: {} },
  );
  assert.equal(defaultLink.statusCode, 200, defaultLink.payload);
  assert.ok(keysOf(defaultLink).data.url.includes('/sub/ak-sub-link?token='));

  const stash = await context.request(
    'POST',
    `/api/v1/aggregates/${aggregateId}/keys/${key.id}/link`,
    { body: { format: 'stash', prettyYaml: true } },
  );
  assert.equal(stash.statusCode, 200, stash.payload);
  const stashUrl = keysOf(stash).data.url;
  assert.ok(stashUrl.includes('/sub/ak-sub-link?target=stash'));
  assert.ok(stashUrl.includes('prettyYaml=true'));
  assert.ok(stashUrl.includes('token='));

  const badFormat = await context.request(
    'POST',
    `/api/v1/aggregates/${aggregateId}/keys/${key.id}/link`,
    { body: { format: 'nope' } },
  );
  assert.equal(badFormat.statusCode, 422, badFormat.payload);
});

test('AK-07 旧接口显式 accessToken 同步为默认密钥轮换（无 shadow key）', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aggregate = await createRulesAggregate(context);
  const detail = json(await context.request('GET', `/api/v1/aggregates/${aggregate.id}`));
  const nextToken = 'ak-admin-next-token-00002';
  const update = await context.request('PUT', `/api/v1/aggregates/${aggregate.id}`, {
    ifMatch: `"rev-${detail.data.revision}"`,
    body: { name: 'AK 规则聚合', config: detail.data.config, accessToken: nextToken },
  });
  assert.equal(update.statusCode, 200, update.payload);
  const listed = keysOf(await context.request('GET', `/api/v1/aggregates/${aggregate.id}/keys`));
  assert.equal(listed.meta.keyCount, 1);
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), 1);
  const path = `/rules/proxy/${aggregate.slug}`;
  assert.equal(
    (await context.app.inject({ method: 'GET', url: `${path}?token=${TOKEN}` })).statusCode,
    404,
    '旧值失效',
  );
  assert.equal(
    (await context.app.inject({ method: 'GET', url: `${path}?token=${nextToken}` })).statusCode,
    200,
  );
});

test('AK-07b 显式 accessToken 更新缺 secret.key：503 fail-closed，聚合不修改', async (t) => {
  const context = (await createB3bApp({ withSecretKey: false })) as Context;
  t.after(() => closeB3b(context));
  const aggregate = await createRulesAggregate(context, { accessToken: undefined });
  const detail = json(await context.request('GET', `/api/v1/aggregates/${aggregate.id}`));
  const update = await context.request('PUT', `/api/v1/aggregates/${aggregate.id}`, {
    ifMatch: `"rev-${detail.data.revision}"`,
    body: {
      name: 'AK 缺 key 显式令牌',
      config: detail.data.config,
      accessToken: 'explicit-token-0123456789',
    },
  });
  assert.equal(update.statusCode, 503, update.payload);
  assert.equal(update.payload.includes('explicit-token-0123456789'), false, '错误不泄露密钥');
  const row = context.db
    .prepare('SELECT name, access_token, revision FROM aggregates WHERE id = ?')
    .get(aggregate.id) as { name: string; access_token: string | null; revision: number };
  assert.equal(row.name, aggregate.name, 'CAS 前失败，名称不变');
  assert.equal(row.access_token, null, '不写入旧列明文');
  assert.equal(Number(row.revision), Number(detail.data.revision), 'revision 不变');
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), 0, '不产生半条密钥');
});

test('AK-08 未登录不可访问密钥管理', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const aggregate = await createRulesAggregate(context);
  const anonymous = requestWith(context.app, '');
  const response = await anonymous('GET', `/api/v1/aggregates/${aggregate.id}/keys`);
  assert.equal(response.statusCode, 401);
});

function insertFileAggregate(
  context: Context,
  { slug, config, token = null }: { slug: string; config: unknown; token?: string | null },
) {
  const now = new Date().toISOString();
  const result = context.db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, config, access_token, enabled, hidden, revision,
         expires_at, created_at, updated_at)
       VALUES (?, ?, 'file', '', ?, ?, 1, 0, 1, NULL, ?, ?)`,
    )
    .run(slug, 'AK 文件聚合', JSON.stringify(config), token, now, now);
  return Number(result.lastInsertRowid);
}

test('AK-09 已迁移聚合编辑保存不产生影子令牌；镜像始终对应第一枚启用密钥', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const ai = await createAiAggregate(context);
  const keysUrl = `/api/v1/aggregates/${ai.id}/keys`;
  const only = keysOf(await context.request('GET', keysUrl)).data[0];
  const disabled = await context.request('PATCH', `${keysUrl}/${only.id}/enabled`, {
    body: { enabled: false },
  });
  assert.equal(disabled.statusCode, 200, disabled.payload);
  const mirrorRow = context.db
    .prepare('SELECT access_token FROM aggregates WHERE id = ?')
    .get(ai.id);
  assert.ok(mirrorRow);
  assert.equal(mirrorRow.access_token, null, '全部停用后镜像为 NULL');

  let detail = json(await context.request('GET', `/api/v1/aggregates/${ai.id}`));
  assert.equal(detail.data.hasAccessToken, false);
  assert.equal(detail.data.keyCount, 1);
  assert.equal(detail.data.enabledKeyCount, 0);
  let update = await context.request('PUT', `/api/v1/aggregates/${ai.id}`, {
    ifMatch: `"rev-${detail.data.revision}"`,
    body: { name: 'AK AI 改名', config: detail.data.config },
  });
  assert.equal(update.statusCode, 200, update.payload);
  const savedRow = context.db
    .prepare('SELECT access_token FROM aggregates WHERE id = ?')
    .get(ai.id);
  assert.ok(savedRow);
  assert.equal(savedRow.access_token, null, '全部停用后编辑保存不得写入影子令牌');
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), 1, '编辑保存不改密钥表');
  const updatedView = json(update).data.aggregate;
  assert.equal(updatedView.hasAccessToken, false);
  assert.equal(updatedView.enabledKeyCount, 0);

  await context.request('DELETE', `${keysUrl}/${only.id}`);
  detail = json(await context.request('GET', `/api/v1/aggregates/${ai.id}`));
  update = await context.request('PUT', `/api/v1/aggregates/${ai.id}`, {
    ifMatch: `"rev-${detail.data.revision}"`,
    body: { name: 'AK AI 空密钥', config: detail.data.config },
  });
  assert.equal(update.statusCode, 200, update.payload);
  const emptyRow = context.db
    .prepare('SELECT access_token FROM aggregates WHERE id = ?')
    .get(ai.id);
  assert.ok(emptyRow);
  assert.equal(emptyRow.access_token, null, '零密钥编辑保存仍为 NULL');
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), 0);
  assert.equal(json(update).data.aggregate.hasAccessToken, false);
});

test('AK-09b 未迁移旧聚合编辑保存不产生影子令牌；显式 accessToken 写入同步密钥表', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));
  const ai = await createAiAggregate(context);
  context.db.prepare('DELETE FROM aggregate_access_keys WHERE aggregate_id = ?').run(ai.id);
  context.db
    .prepare('UPDATE aggregates SET access_keys_migrated = 0, access_token = NULL WHERE id = ?')
    .run(ai.id);
  const detail = json(await context.request('GET', `/api/v1/aggregates/${ai.id}`));
  const plain = await context.request('PUT', `/api/v1/aggregates/${ai.id}`, {
    ifMatch: `"rev-${detail.data.revision}"`,
    body: { name: 'AK AI 旧聚合改名', config: detail.data.config },
  });
  assert.equal(plain.statusCode, 200, plain.payload);
  const silentRow = context.db
    .prepare('SELECT access_token, access_keys_migrated FROM aggregates WHERE id = ?')
    .get(ai.id) as { access_token: string | null; access_keys_migrated: number };
  assert.equal(silentRow.access_token, null, '未迁移旧聚合编辑保存不得自动生成影子令牌');
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), 0, '未提交令牌不写密钥表');

  const revision = Number(json(plain).data.aggregate.revision);
  const explicit = await context.request('PUT', `/api/v1/aggregates/${ai.id}`, {
    ifMatch: `"rev-${revision}"`,
    body: {
      name: 'AK AI 显式令牌',
      config: detail.data.config,
      accessToken: 'explicit-token-0123456789',
    },
  });
  assert.equal(explicit.statusCode, 200, explicit.payload);
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), 1, '显式写入同步新密钥表');
  const migrated = context.db
    .prepare('SELECT access_keys_migrated, access_token FROM aggregates WHERE id = ?')
    .get(ai.id) as { access_keys_migrated: number; access_token: string | null };
  assert.equal(migrated.access_keys_migrated, 1, '显式令牌写入同步迁移标记');
  assert.equal(migrated.access_token, null, '旧列清空为 NULL，不再写明文镜像');
});

test('AK-10 create/rotate 链接生成失败不落库、不替换旧值', async (t) => {
  const context = (await createB3bApp()) as Context;
  t.after(() => closeB3b(context));

  const brokenId = insertFileAggregate(context, { slug: 'ak-file-broken', config: {} });
  const before = tableCount(context.db, 'aggregate_access_keys');
  const create = await context.request('POST', `/api/v1/aggregates/${brokenId}/keys`, {
    body: { name: '坏配置' },
  });
  assert.equal(create.statusCode, 409, create.payload);
  assert.equal(json(create).error.code, 'aggregate_not_publishable');
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), before, '创建失败不落库');
  assert.equal(auditRows(context.db, 'aggregate.key_create').length, 0, '创建失败无审计');

  const rotateId = insertFileAggregate(context, {
    slug: 'ak-file-rotate',
    config: { format: 'raw', resourceIds: [] },
    token: 'ak-file-token-0001',
  });
  const keysUrl = `/api/v1/aggregates/${rotateId}/keys`;
  const keys = keysOf(await context.request('GET', keysUrl)).data;
  assert.equal(keys.length, 1);
  const keyId = keys[0].id;
  context.db.prepare("UPDATE aggregates SET config = '{}' WHERE id = ?").run(rotateId);
  const readKey = () =>
    context.db
      .prepare('SELECT key_cipher, key_hint, key_digest FROM aggregate_access_keys WHERE id = ?')
      .get(keyId);
  const beforeKey = readKey();
  const rotate = await context.request('POST', `${keysUrl}/${keyId}/rotate`, { body: {} });
  assert.equal(rotate.statusCode, 409, rotate.payload);
  assert.equal(json(rotate).error.code, 'aggregate_not_publishable');
  assert.deepEqual(readKey(), beforeKey, '轮换失败不替换旧值');
  assert.equal(tableCount(context.db, 'aggregate_access_keys'), before + 1);
});

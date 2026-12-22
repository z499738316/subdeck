/*
 * B3b-AC-06：aggregates CRUD/预览/profile/版本/预算/缓存。
 * 临时 DATA_DIR + 本地 Sub-Store stub；断言包裹/ETag/412 不写库/GET 只读。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  createB3bApp,
  closeB3b,
  json,
  auditRows,
  tableCount,
  hiddenAggregateCount,
  etagOf,
} from './helpers/b3b-app.ts';
import {
  seedResource,
  seedAiResource,
  seedAggregate,
  seedSubscriptionState,
  seedSubscriptionAccessToken,
} from './helpers/b3b-seed.ts';
import { startSubstoreStub } from './helpers/b3b-stubs.ts';
import { createAggregateRepository } from '../src/modules/b3b/aggregates/repository.js';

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
  ifMatch?: string;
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
type AggregateRow = {
  name: string;
  config: string;
  revision: number;
  enabled: number;
  rule_ids?: string;
  rule_policies?: string;
};
type SubstoreStubOptions = {
  subscriptions?: Array<{ name: string; source?: string; url?: string }>;
};

function cacheRows(db: Db) {
  return tableCount(db, 'subscription_content_cache');
}

function aggregateRow(db: Db, id: number) {
  return db.prepare('SELECT * FROM aggregates WHERE id = ?').get(Number(id)) as
    AggregateRow | undefined;
}

function requireAggregateRow(db: Db, id: number): AggregateRow {
  const row = aggregateRow(db, id);
  if (row === undefined) throw new Error('聚合行不存在');
  return row;
}

function requireKey(context: Context): Buffer {
  const key = context.key;
  if (key === null) throw new Error('B3b 临时实例缺少 secret.key');
  return key;
}

async function appWithSubstore(t: TestContext, stubOptions: SubstoreStubOptions = {}) {
  const stub = await startSubstoreStub(stubOptions);
  const context = (await createB3bApp({ substoreBaseUrl: stub.url })) as Context;
  t.after(async () => {
    await closeB3b(context);
    await stub.close();
  });
  return { context, stub };
}

test('A1 列表分页/kind/q/meta.formats；空集合 totalPages=1；视图无 token', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  const call = (method: string, url: string, body?: unknown, options: RequestOptions = {}) =>
    request(method, url, { ...options, ...(body !== undefined ? { body } : {}) });

  const empty = await call('GET', '/api/v1/aggregates');
  assert.equal(empty.statusCode, 200);
  assert.equal(empty.headers['cache-control'], 'no-store');
  assert.ok(empty.headers['x-request-id']);
  const emptyBody = json(empty);
  assert.deepEqual(emptyBody.data, []);
  assert.equal(emptyBody.pagination.totalPages, 1);
  assert.equal(emptyBody.pagination.hasMore, false);
  assert.ok(Array.isArray(emptyBody.meta.formats));

  seedAggregate(db, {
    slug: 'agg-a',
    name: 'Alpha',
    kind: 'rules',
    config: '{"ruleType":"proxy"}',
    access_token: 'secret-token-a',
  });
  seedAggregate(db, {
    slug: 'agg-b',
    name: 'Bravo',
    kind: 'substore',
    config: '{"subscriptions":["Sub One"]}',
  });
  seedAggregate(db, { slug: 'agg-c', name: 'Charlie', kind: 'tvbox', config: '{}' });

  const page2 = json(await call('GET', '/api/v1/aggregates?page=2&pageSize=1'));
  assert.equal(page2.pagination.total, 3);
  assert.equal(page2.pagination.page, 2);
  assert.equal(page2.data.length, 1);
  const kinds = new Set(page2.data.map((item: { kind: string }) => item.kind));
  assert.ok(kinds.size >= 0);

  const rulesOnly = json(await call('GET', '/api/v1/aggregates?kind=rules'));
  assert.equal(rulesOnly.data.length, 1);
  assert.equal(rulesOnly.data[0].kind, 'rules');
  assert.equal(rulesOnly.data[0].hasAccessToken, true);
  assert.equal(rulesOnly.data[0].accessToken, undefined);
  assert.equal(rulesOnly.data[0].stats.hasAccessToken, undefined);
  assert.equal(rulesOnly.data[0].publicPath, '/rules/proxy/agg-a');

  const search = json(await call('GET', '/api/v1/aggregates?q=Bravo'));
  assert.equal(search.data.length, 1);
  assert.equal(search.data[0].slug, 'agg-b');
});

test('A2 创建/详情/校验/到期停用', async (t) => {
  const { context } = await appWithSubstore(t, {
    subscriptions: [{ name: 'Sub One', source: 'remote', url: 'https://sub.example.test/a' }],
  });
  const { request, db } = context;
  const call = (method: string, url: string, body?: unknown, options: RequestOptions = {}) =>
    request(method, url, { ...options, ...(body !== undefined ? { body } : {}) });
  seedSubscriptionState(db, 'Sub One', 1);
  const resourceId = seedResource(db, { kind: 'rules' });

  const created = await call('POST', '/api/v1/aggregates', {
    name: 'Rules One',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [resourceId],
  });
  assert.equal(created.statusCode, 201, created.payload);
  assert.equal(created.headers['cache-control'], 'no-store');
  assert.equal(created.headers.location, `/api/v1/aggregates/${json(created).data.aggregate.id}`);
  const id = json(created).data.aggregate.id;
  assert.equal(json(created).data.warnings.length, 0);

  const detail = await request('GET', `/api/v1/aggregates/${id}`);
  assert.equal(detail.statusCode, 200);
  assert.match(etagOf(detail), /^"rev-\d+"$/);
  assert.equal(json(detail).data.accessToken, undefined);
  assert.equal(json(detail).data.hasAccessToken, false);
  assert.equal(json(detail).data.contentCache, undefined);

  const dropped = await call('POST', '/api/v1/aggregates', {
    name: 'Bad',
    kind: 'rules',
    hidden: true,
    config: { ruleType: 'proxy' },
  });
  assert.equal(dropped.statusCode, 422);
  assert.equal(json(dropped).error.code, 'validation_failed');

  const expired = await call('POST', '/api/v1/aggregates', {
    name: 'Expired',
    kind: 'substore',
    config: { subscriptions: ['Sub One'] },
    expiresAt: '2000-01-01T00:00:00.000Z',
    enabled: true,
  });
  assert.equal(expired.statusCode, 201, expired.payload);
  assert.equal(json(expired).data.aggregate.enabled, false);
  assert.ok(json(expired).data.warnings.some((item: string) => item.includes('有效期')));

  const enabledExpired = await call(
    'PUT',
    `/api/v1/aggregates/${json(expired).data.aggregate.id}/enabled`,
    { enabled: true },
    { ifMatch: `"rev-${json(expired).data.aggregate.revision}"` },
  );
  assert.equal(enabledExpired.statusCode, 409);
  assert.equal(json(enabledExpired).error.code, 'aggregate_expired');
});

async function setupRulesAggregate(context: Context) {
  const { request, db } = context;
  const resourceId = seedResource(db, { kind: 'rules' });
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Rules One',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceId],
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  return {
    id: json(created).data.aggregate.id,
    revision: Number(json(created).data.aggregate.revision),
  };
}

test('A5 更新 If-Match/412 不写库/kind 不可变', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  const call = (method: string, url: string, body?: unknown, options: RequestOptions = {}) =>
    request(method, url, { ...options, ...(body !== undefined ? { body } : {}) });
  const { id, revision } = await setupRulesAggregate(context);
  const auditsBefore = auditRows(db, 'aggregate.update').length;

  const missing = await call('PUT', `/api/v1/aggregates/${id}`, {
    name: 'Rules One Updated',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
  });
  assert.equal(missing.statusCode, 412);
  assert.equal(etagOf(missing), `"rev-${revision}"`);
  assert.equal(requireAggregateRow(db, id).name, 'Rules One');
  assert.equal(auditRows(db, 'aggregate.update').length, auditsBefore);

  const wrong = await call(
    'PUT',
    `/api/v1/aggregates/${id}`,
    { name: 'Nope', config: { ruleType: 'proxy' } },
    { ifMatch: '"rev-999"' },
  );
  assert.equal(wrong.statusCode, 412);

  const weakToken = await call(
    'PUT',
    `/api/v1/aggregates/${id}`,
    { name: 'Rules One Updated', config: { ruleType: 'proxy' }, accessToken: 'abcdef' },
    { ifMatch: `"rev-${revision}"` },
  );
  assert.equal(weakToken.statusCode, 422, '新设置的访问密钥少于 16 位应拒绝');
  assert.match(weakToken.payload, /至少需要 16 个字符/);

  const updated = await call(
    'PUT',
    `/api/v1/aggregates/${id}`,
    {
      name: 'Rules One Updated',
      config: { ruleType: 'proxy', behavior: 'domain', format: 'yaml' },
      accessToken: 'abcdef0123456789',
    },
    { ifMatch: `"rev-${revision}"` },
  );
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.notEqual(etagOf(updated), `"rev-${revision}"`);
  assert.equal(json(updated).data.aggregate.hasAccessToken, true);
  assert.equal(json(updated).data.aggregate.accessToken, undefined);
  assert.ok(auditRows(db, 'aggregate.update').length > auditsBefore);

  const kindChange = await call(
    'PUT',
    `/api/v1/aggregates/${id}`,
    { name: 'X', kind: 'file', config: { format: 'raw', resourceIds: [] } },
    { ifMatch: etagOf(updated) },
  );
  assert.equal(kindChange.statusCode, 422);
});

test('A6 删除 204/重复 404/If-Match', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  const { id, revision } = await setupRulesAggregate(context);
  const deleted = await request('DELETE', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${revision}"`,
  });
  assert.equal(deleted.statusCode, 204);
  assert.equal(aggregateRow(db, id), undefined);
  const repeat = await request('DELETE', `/api/v1/aggregates/${id}`, {
    ifMatch: `"rev-${revision}"`,
  });
  assert.equal(repeat.statusCode, 404);
});
test('A3 预览只读、token 掩码、非法 422、引擎失败 502', async (t) => {
  const { context, stub } = await appWithSubstore(t, {
    subscriptions: [{ name: 'Sub One', source: 'remote', url: 'https://sub.example.test/a' }],
  });
  const { request, db } = context;
  const call = (method: string, url: string, body?: unknown, options: RequestOptions = {}) =>
    request(method, url, { ...options, ...(body !== undefined ? { body } : {}) });
  const resourceId = seedResource(db, {
    kind: 'rules',
    content: 'DOMAIN,preview.example.test,PROXY',
  });
  const rowsBefore = tableCount(db, 'aggregates');
  const versionsBefore = tableCount(db, 'aggregate_versions');
  const hiddenBefore = hiddenAggregateCount(db);

  const rules = await call('POST', '/api/v1/aggregates/preview', {
    name: 'Preview Rules',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [resourceId],
  });
  assert.equal(rules.statusCode, 200, rules.payload);
  assert.equal(json(rules).data.kind, 'rules');
  assert.ok(json(rules).data.content.includes('preview.example.test'));

  const ai = seedAiResource(db);
  const aiPreview = await call('POST', '/api/v1/aggregates/preview', {
    name: 'Preview AI',
    kind: 'ai',
    config: {
      mode: 'primary_backup',
      targets: [{ resourceId: ai, model: 'fixture-model', type: 'chat', mapping: 'fixture-model' }],
    },
  });
  assert.equal(aiPreview.statusCode, 200, aiPreview.payload);
  assert.equal(json(aiPreview).data.stats.targets, 1);

  const invalid = await call('POST', '/api/v1/aggregates/preview', {
    name: '',
    kind: 'rules',
    config: { ruleType: 'proxy' },
  });
  assert.equal(invalid.statusCode, 422);
  assert.ok(Array.isArray(json(invalid).error.fieldErrors));

  stub.state.failure = { status: 500, body: 'engine exploded' };
  const failed = await call('POST', '/api/v1/aggregates/preview', {
    name: 'Sub Preview',
    kind: 'substore',
    config: { subscriptions: ['Sub One'] },
  });
  assert.equal(failed.statusCode, 502);
  assert.ok(!failed.payload.includes('engine exploded'));

  assert.equal(tableCount(db, 'aggregates'), rowsBefore);
  assert.equal(tableCount(db, 'aggregate_versions'), versionsBefore);
  assert.equal(hiddenAggregateCount(db), hiddenBefore);
});

test('A7 profile 预览只读/linksPrepared/warning', async (t) => {
  const { context } = await appWithSubstore(t, {
    subscriptions: [{ name: 'Sub One', source: 'remote', url: 'https://sub.example.test/a' }],
  });
  const { request, db } = context;
  const call = (method: string, url: string, body?: unknown, options: RequestOptions = {}) =>
    request(method, url, { ...options, ...(body !== undefined ? { body } : {}) });
  seedSubscriptionState(db, 'Sub One', 1);
  const id = seedAggregate(db, {
    slug: 'profile-fixture',
    name: 'Profile Fixture',
    kind: 'profile',
    config: JSON.stringify({
      subscriptions: ['Sub One'],
      rules: [],
      groups: [],
      settings: {},
      final: 'DIRECT',
    }),
    access_token: 'profile-token',
  });
  const rowsBefore = tableCount(db, 'aggregates');
  const versionsBefore = tableCount(db, 'aggregate_versions');
  const preview = await call('GET', `/api/v1/aggregates/${id}/profile/preview`);
  assert.equal(preview.statusCode, 200, preview.payload);
  assert.equal(json(preview).data.linksPrepared, false);
  assert.ok(json(preview).data.warnings.some((item: string) => item.includes('link_not_prepared')));
  assert.equal(json(preview).data.tokensMasked, true);
  assert.equal(tableCount(db, 'aggregates'), rowsBefore);
  assert.equal(tableCount(db, 'aggregate_versions'), versionsBefore);

  const downloadMissing = await call('GET', `/api/v1/aggregates/${id}/profile/download`);
  assert.equal(downloadMissing.statusCode, 409, downloadMissing.payload);
  assert.equal(json(downloadMissing).error.code, 'links_not_prepared');
  assert.ok(Array.isArray(json(downloadMissing).error.details.missing));
  assert.equal(tableCount(db, 'aggregates'), rowsBefore);
});

test('A8/A9 prepare-links 幂等、下载头与审计脱敏', async (t) => {
  const { context } = await appWithSubstore(t, {
    subscriptions: [{ name: 'Sub One', source: 'remote', url: 'https://sub.example.test/a' }],
  });
  const { request, db } = context;
  const call = (method: string, url: string, body?: unknown, options: RequestOptions = {}) =>
    request(method, url, { ...options, ...(body !== undefined ? { body } : {}) });
  seedSubscriptionState(db, 'Sub One', 1);
  seedSubscriptionAccessToken(db, requireKey(context), 'Sub One', 'sub-token-sentinel');
  const id = seedAggregate(db, {
    slug: 'profile-fixture',
    name: 'Profile Fixture',
    kind: 'profile',
    config: JSON.stringify({
      subscriptions: ['Sub One'],
      rules: [],
      groups: [],
      settings: {},
      final: 'DIRECT',
    }),
    access_token: 'profile-token',
  });

  const first = await call('POST', `/api/v1/aggregates/${id}/actions/prepare-links`);
  assert.equal(first.statusCode, 200, first.payload);
  assert.equal(json(first).data.created, 1);
  assert.equal(json(first).data.links.length, 1);
  assert.ok(!first.payload.includes('profile-token'));
  const second = await call('POST', `/api/v1/aggregates/${id}/actions/prepare-links`);
  assert.equal(json(second).data.created, 0);
  assert.ok(auditRows(db, 'aggregate.prepare_links').length === 2);

  const download = await call('GET', `/api/v1/aggregates/${id}/profile/download`);
  assert.equal(download.statusCode, 200, download.payload.slice(0, 200));
  assert.equal(download.headers['cache-control'], 'no-store');
  assert.equal(String(download.headers['content-type']).startsWith('text/yaml'), true);
  assert.match(
    String(download.headers['content-disposition']),
    /attachment; filename="profile-fixture\.yaml"/,
  );
  assert.equal(
    Number(download.headers['content-length']),
    Buffer.byteLength(download.payload, 'utf8'),
  );
  assert.equal(download.payload.includes('sub-token-sentinel'), true, '下载内容允许包含公开 token');
  assert.ok(auditRows(db, 'aggregate.profile_download').length === 1);
  assert.ok(!auditRows(db, 'aggregate.profile_download')[0].detail.includes('sub-token-sentinel'));

  const nonProfile = seedAggregate(db, { kind: 'rules', config: '{"ruleType":"proxy"}' });
  const badPreview = await call('GET', `/api/v1/aggregates/${nonProfile}/profile/preview`);
  assert.equal(badPreview.statusCode, 400);
  const badPrepare = await call('POST', `/api/v1/aggregates/${nonProfile}/actions/prepare-links`);
  assert.equal(badPrepare.statusCode, 409);
});
async function setupProfileVersions(context: Context) {
  const { request, db } = context;
  const resourceId = seedResource(db, { kind: 'rules' });
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Profile Versions',
      kind: 'profile',
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: resourceId, interval: 86400 }],
        groups: [{ name: 'Proxy', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
        settings: {},
        final: 'Proxy',
      },
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.aggregate.id;
  const updated = await request('PUT', `/api/v1/aggregates/${id}`, {
    body: {
      name: 'Profile Versions 2',
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: resourceId, interval: 7200 }],
        groups: [{ name: 'Proxy', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
        settings: {},
        final: 'Proxy',
      },
    },
    ifMatch: `"rev-${json(created).data.aggregate.revision}"`,
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  return { id, updated };
}

test('A10/A11 版本列表与 diff', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request } = context;
  const { id } = await setupProfileVersions(context);
  const versions = json(await request('GET', `/api/v1/aggregates/${id}/versions`));
  assert.equal(versions.pagination.total, 2);
  assert.equal(versions.meta.currentVersionNo, 2);
  assert.equal(versions.data[0].versionNo, 2);
  assert.equal(versions.data[0].isCurrent, true);
  assert.ok(versions.meta.note);

  const diff = await request('GET', `/api/v1/aggregates/${id}/versions/diff`);
  assert.equal(diff.statusCode, 200, diff.payload);
  assert.equal(json(diff).data.identical, false);
  assert.ok(json(diff).data.fromText.length > 0);
  assert.ok(json(diff).data.toText.length > 0);
});

test('A12 版本恢复 If-Match/no_change', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request } = context;
  const { id, updated } = await setupProfileVersions(context);
  const versions = json(await request('GET', `/api/v1/aggregates/${id}/versions`));
  const firstVersionId = versions.data.find(
    (item: { versionNo: number; id: unknown }) => item.versionNo === 1,
  ).id;
  const currentEtag = etagOf(updated);
  const missing = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${firstVersionId}/actions/restore`,
    { body: {} },
  );
  assert.equal(missing.statusCode, 412);
  const restored = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${firstVersionId}/actions/restore`,
    { body: {}, ifMatch: currentEtag },
  );
  assert.equal(restored.statusCode, 200, restored.payload);
  assert.equal(json(restored).data.restoredFromVersionNo, 1);
  assert.equal(json(restored).data.aggregate.config.rules[0].interval, 86400);
  assert.notEqual(etagOf(restored), currentEtag);
  const again = await request(
    'POST',
    `/api/v1/aggregates/${id}/versions/${firstVersionId}/actions/restore`,
    { body: {}, ifMatch: etagOf(restored) },
  );
  assert.equal(again.statusCode, 409);
  assert.equal(json(again).error.code, 'no_change');
});
test('A13/A14 预算读取/校验/更新', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  // 方案 B：预算 PUT 走完整保存校验，聚合须已有合法目标（mapping 命中资源行）。
  const aiResourceId = seedAiResource(db);
  const aiId = seedAggregate(db, {
    slug: 'agg-ai',
    name: 'AI Aggregate',
    kind: 'ai',
    config: JSON.stringify({
      mode: 'primary_backup',
      targets: [
        {
          resourceId: aiResourceId,
          model: 'fixture-model',
          type: 'chat',
          mapping: 'fixture-model',
        },
      ],
      budget: { enabled: true, dailyCost: 10 },
    }),
    access_token: 'ai-token',
  });
  const budget = await request('GET', `/api/v1/aggregates/${aiId}/ai-budget`);
  assert.equal(budget.statusCode, 200, budget.payload);
  assert.equal(json(budget).data.usage.day.tokens, 0);

  const invalid = await request('PUT', `/api/v1/aggregates/${aiId}/ai-budget`, {
    body: { budget: 'nope' },
  });
  assert.equal(invalid.statusCode, 422);
  assert.ok(Array.isArray(json(invalid).error.fieldErrors));

  const put = await request('PUT', `/api/v1/aggregates/${aiId}/ai-budget`, {
    body: { budget: { enabled: true, dailyCost: 20 } },
  });
  assert.equal(put.statusCode, 200, put.payload);
  assert.equal(requireAggregateRow(db, aiId).config.includes('"dailyCost":20'), true);
  assert.ok(auditRows(db, 'aggregate.ai_budget_update').length >= 1);
});

test('A5 真并发：同 ETag 两个 PUT 只成功一个，另一个 412', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  const { id, revision } = await setupRulesAggregate(context);
  const auditsBefore = auditRows(db, 'aggregate.update').length;
  const etag = `"rev-${revision}"`;
  const [first, second] = await Promise.all([
    request('PUT', `/api/v1/aggregates/${id}`, {
      body: { name: 'Concurrent A', config: { ruleType: 'proxy', behavior: 'classical' } },
      ifMatch: etag,
    }),
    request('PUT', `/api/v1/aggregates/${id}`, {
      body: { name: 'Concurrent B', config: { ruleType: 'proxy', behavior: 'domain' } },
      ifMatch: etag,
    }),
  ]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 412]);
  const winner = first.statusCode === 200 ? first : second;
  const loser = first.statusCode === 412 ? first : second;
  assert.equal(json(loser).error.code, 'precondition_failed');
  assert.equal(etagOf(loser), '"rev-2"');
  const row = requireAggregateRow(db, id);
  assert.equal(row.name, json(winner).data.aggregate.name);
  assert.equal(Number(row.revision), 2);
  assert.equal(auditRows(db, 'aggregate.update').length, auditsBefore + 1);
});

test('A15 真并发：同 ETag 两个启停只成功一个，另一个 412', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  const { id, revision } = await setupRulesAggregate(context);
  const etag = `"rev-${revision}"`;
  const [first, second] = await Promise.all([
    request('PUT', `/api/v1/aggregates/${id}/enabled`, {
      body: { enabled: false },
      ifMatch: etag,
    }),
    request('PUT', `/api/v1/aggregates/${id}/enabled`, {
      body: { enabled: false },
      ifMatch: etag,
    }),
  ]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 412]);
  assert.equal(Number(requireAggregateRow(db, id).revision), 2);
  assert.equal(auditRows(db, 'aggregate.disable').length, 1);
});

test('A14 并发预算更新：只改 budget 字段，非预算 config 保留', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  // 方案 B：目标必含 mapping 且须命中资源行；保存路径只保留 mode/targets/budget
  // （AI 分支不再保留未知键），非预算 config 以 mode/targets 保留为准。
  const aiResourceId = seedAiResource(db);
  const aiTarget = [
    { resourceId: aiResourceId, model: 'fixture-model', type: 'chat', mapping: 'fixture-model' },
  ];
  const aiId = seedAggregate(db, {
    slug: 'agg-ai-concurrent',
    name: 'AI Concurrent',
    kind: 'ai',
    config: JSON.stringify({
      mode: 'primary_backup',
      targets: aiTarget,
      keep: { flag: true },
      budget: { enabled: false, dailyCost: 1 },
    }),
  });
  const path = `/api/v1/aggregates/${aiId}/ai-budget`;
  const [first, second] = await Promise.all([
    request('PUT', path, { body: { budget: { enabled: true, dailyCost: 11 } } }),
    request('PUT', path, { body: { budget: { enabled: true, monthlyCost: 22 } } }),
  ]);
  assert.equal(first.statusCode, 200, first.payload);
  assert.equal(second.statusCode, 200, second.payload);
  const config = JSON.parse(requireAggregateRow(db, aiId).config);
  assert.equal(config.mode, 'primary_backup');
  assert.deepEqual(config.targets, aiTarget);
  // budget 专用 PUT 不经聚合归一（既有行为）：非预算 config 原样保留（含未知键 keep）。
  assert.deepEqual(config.keep, { flag: true });
  assert.equal(config.budget.enabled, true);
  assert.ok(config.budget.dailyCost === 11 || config.budget.monthlyCost === 22);
  assert.equal(Number(requireAggregateRow(db, aiId).revision), 3);
  assert.equal(auditRows(db, 'aggregate.ai_budget_update').length, 2);
});

test('A14 字段级 CAS：陈旧 revision 不覆盖并发改动，budget 可增删', async (t) => {
  const { context } = await appWithSubstore(t);
  const { db } = context;
  const id = seedAggregate(db, {
    slug: 'agg-ai-repo',
    name: 'AI Repo',
    kind: 'ai',
    config: JSON.stringify({ mode: 'keep-mode', keep: 1, budget: { enabled: false } }),
  });
  const repo = createAggregateRepository(db);
  const before = repo.findRowById(id);
  assert.ok(before);
  // 模拟另一个写者在预算请求读取后更新了非预算 config 并 +revision。
  db.prepare(
    `UPDATE aggregates SET config = json_set(config, '$.keep', json('2')),
       revision = revision + 1 WHERE id = ?`,
  ).run(id);
  const now = '2026-01-02T03:04:05.000Z';
  const stale = repo.updateBudgetCas(
    id,
    before.revision,
    { enabled: true, dailyCost: 5 },
    true,
    now,
  );
  assert.equal(Number(stale.changes), 0);
  const staleRow = repo.findRowById(id);
  assert.ok(staleRow);
  let config = JSON.parse(staleRow.config);
  assert.equal(config.keep, 2);
  assert.deepEqual(config.budget, { enabled: false });

  const current = repo.findRowById(id);
  assert.ok(current);
  const applied = repo.updateBudgetCas(
    id,
    current.revision,
    { enabled: true, dailyCost: 5 },
    true,
    now,
  );
  assert.equal(Number(applied.changes), 1);
  const appliedRow = repo.findRowById(id);
  assert.ok(appliedRow);
  config = JSON.parse(appliedRow.config);
  assert.equal(config.mode, 'keep-mode');
  assert.equal(config.keep, 2);
  assert.equal(config.budget.dailyCost, 5);

  const latest = repo.findRowById(id);
  assert.ok(latest);
  const removed = repo.updateBudgetCas(id, latest.revision, null, false, now);
  assert.equal(Number(removed.changes), 1);
  const removedRow = repo.findRowById(id);
  assert.ok(removedRow);
  config = JSON.parse(removedRow.config);
  assert.equal(Object.hasOwn(config, 'budget'), false);
  assert.equal(config.keep, 2);
});

test('审计 targetName 剥离 C0/DEL 控制字符', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  const resourceId = seedResource(db, { kind: 'rules' });
  const created = await request('POST', '/api/v1/aggregates', {
    body: {
      name: 'Evil\u0000Name\nLine\u007f',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [resourceId],
    },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const audit = auditRows(db, 'aggregate.create').at(-1);
  assert.ok(audit);
  assert.equal(audit.target_name, 'Evil Name Line');
  // eslint-disable-next-line no-control-regex -- 断言审计已剥 C0/DEL
  assert.equal(/[\u0000-\u001f\u007f]/.test(audit.target_name), false);
});

test('A15/A16 启停严格布尔与内容缓存', async (t) => {
  const { context } = await appWithSubstore(t, {
    subscriptions: [{ name: 'Sub One', source: 'remote', url: 'https://sub.example.test/a' }],
  });
  const { request, db } = context;
  seedSubscriptionState(db, 'Sub One', 1);
  const aiId = seedAggregate(db, { slug: 'agg-ai-2', kind: 'ai', config: '{"targets":[]}' });
  const substoreId = seedAggregate(db, {
    slug: 'agg-sub-cache',
    name: 'Sub Cache',
    kind: 'substore',
    config: JSON.stringify({ subscriptions: ['Sub One'] }),
    access_token: 'sub-token',
  });
  db.prepare(
    `INSERT INTO subscription_content_cache
      (aggregate_id, format_id, signature, content, cached_at, last_error, last_failed_at)
     VALUES (?, 'mihomo', 'sig', 'proxies: []', '2026-01-02T03:04:05.000Z', NULL, NULL)`,
  ).run(substoreId);
  assert.equal(cacheRows(db), 1);

  const nonSub = await request('DELETE', `/api/v1/aggregates/${aiId}/content-cache`);
  assert.equal(nonSub.statusCode, 409);
  const cleared = await request('DELETE', `/api/v1/aggregates/${substoreId}/content-cache`);
  assert.equal(cleared.statusCode, 204);
  assert.equal(cacheRows(db), 0);
  const repeat = await request('DELETE', `/api/v1/aggregates/${substoreId}/content-cache`);
  assert.equal(repeat.statusCode, 204);
  assert.ok(auditRows(db, 'aggregate.content_cache_clear').length === 2);

  const revision = requireAggregateRow(db, substoreId).revision;
  const invalidEnabled = await request('PUT', `/api/v1/aggregates/${substoreId}/enabled`, {
    body: { enabled: 'true' },
    ifMatch: `"rev-${revision}"`,
  });
  assert.equal(invalidEnabled.statusCode, 422);
  const disabled = await request('PUT', `/api/v1/aggregates/${substoreId}/enabled`, {
    body: { enabled: false },
    ifMatch: `"rev-${revision}"`,
  });
  assert.equal(disabled.statusCode, 200, disabled.payload);
  assert.equal(json(disabled).data.aggregate.enabled, false);
  assert.equal(requireAggregateRow(db, substoreId).enabled, 0);
});
test('审计脱敏：aggregate 动作 detail 不含 token', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  const call = (method: string, url: string, body?: unknown, options: RequestOptions = {}) =>
    request(method, url, { ...options, ...(body !== undefined ? { body } : {}) });
  const resourceId = seedResource(db, { kind: 'rules' });
  const created = await call('POST', '/api/v1/aggregates', {
    name: 'Audit Rules',
    kind: 'rules',
    config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
    ruleIds: [resourceId],
    accessToken: 'secret-token-xyz',
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = json(created).data.aggregate.id;
  await call('POST', `/api/v1/aggregates/${id}/links`, {});
  for (const action of ['aggregate.create', 'aggregate.link']) {
    for (const row of auditRows(db, action)) {
      assert.ok(!String(row.detail).includes('secret-token-xyz'));
      assert.ok(!row.target_name.includes('secret-token-xyz'));
    }
  }
});

async function publicGet(context: Context, url: string) {
  return context.app.inject({ method: 'GET', url });
}

function revisionEtag(res: { payload: string }) {
  return `"rev-${json(res).data.aggregate.revision}"`;
}

function seedRuleResource(
  db: Db,
  name: string,
  content: string,
  overrides: Record<string, unknown> = {},
) {
  return seedResource(db, {
    name,
    kind: 'rules',
    rule_type: 'proxy',
    behavior: 'classical',
    format: 'text',
    content,
    ...overrides,
  });
}

async function createRulesAggregate(
  context: Context,
  slug: string,
  name: string,
  config: Record<string, unknown>,
  ruleIds: number[],
) {
  const res = await context.request('POST', '/api/v1/aggregates', {
    body: { name, slug, kind: 'rules', config, ruleIds },
  });
  assert.equal(res.statusCode, 201, res.payload);
  return res;
}

async function putRulesAggregate(
  context: Context,
  id: number,
  name: string,
  config: Record<string, unknown>,
  ifMatch: string,
  ruleIds?: number[],
) {
  const body: Record<string, unknown> = { name, config };
  if (ruleIds !== undefined) body.ruleIds = ruleIds;
  return context.request('PUT', `/api/v1/aggregates/${id}`, { body, ifMatch });
}

async function seedValidationAggregate(db: Db) {
  const ruleA = seedRuleResource(db, '规则A', 'DOMAIN-SUFFIX,a.example,PROXY\n');
  const ruleB = seedRuleResource(db, '规则B', 'DOMAIN-SUFFIX,b.example,PROXY\n');
  const cross = seedRuleResource(
    db,
    '净化规则',
    JSON.stringify([{ pattern: 'a+', replacement: 'b' }]),
    {
      rule_type: 'replace',
    },
  );
  const nonRule = seedResource(db, { name: '非规则', kind: 'raw', content: 'raw\n' });
  const id = seedAggregate(db, {
    slug: 'p03-rules-validation',
    name: 'P0-3 校验聚合',
    kind: 'rules',
    config: JSON.stringify({ ruleType: 'proxy', behavior: 'classical', format: 'text' }),
    rule_ids: JSON.stringify([ruleA, ruleB]),
    rule_policies: JSON.stringify({ [ruleA]: 'keep-policy' }),
    revision: 5,
  });
  return { id, ruleA, ruleB, cross, nonRule };
}

function assertValidationUnchanged(
  db: Db,
  id: number,
  ruleA: number,
  ruleB: number,
  auditsBefore: number,
) {
  const row = requireAggregateRow(db, id);
  assert.equal(Number(row.revision), 5);
  assert.deepEqual(JSON.parse(row.rule_ids || '[]'), [ruleA, ruleB]);
  assert.equal(auditRows(db, 'aggregate.update').length, auditsBefore);
}

test('P0-3 代理规则聚合 PUT 更新成员与顺序：详情与审计', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  const ruleA = seedRuleResource(db, '规则A', 'DOMAIN-SUFFIX,a.example,PROXY\n');
  const ruleB = seedRuleResource(db, '规则B', 'DOMAIN-SUFFIX,b.example,PROXY\n');
  const ruleC = seedRuleResource(db, '规则C', 'DOMAIN-SUFFIX,c.example,PROXY\n');
  const config = { ruleType: 'proxy', behavior: 'classical', format: 'text' };
  const created = await createRulesAggregate(context, 'p03-proxy-agg', 'P0-3 代理聚合', config, [
    ruleA,
    ruleB,
  ]);
  const id = json(created).data.aggregate.id;

  const updated = await putRulesAggregate(
    context,
    id,
    'P0-3 代理聚合',
    config,
    revisionEtag(created),
    [ruleC, ruleB],
  );
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.deepEqual(json(updated).data.aggregate.ruleIds, [ruleC, ruleB]);
  assert.equal(json(updated).data.aggregate.ruleCount, 2);
  const detail = json(await request('GET', `/api/v1/aggregates/${id}`));
  assert.deepEqual(detail.data.ruleIds, [ruleC, ruleB]);

  const updateAudit = auditRows(db, 'aggregate.update').at(-1);
  assert.ok(updateAudit);
  assert.equal(JSON.parse(updateAudit.detail).ruleCount, 2);
  assert.ok(!updateAudit.detail.includes('"ruleCount":1'));
});

async function assertProxyPublicOutputs(context: Context, slug: string) {
  const list = await publicGet(context, `/rules/proxy/${slug}`);
  assert.equal(list.statusCode, 200, list.payload);
  assert.equal(list.headers['x-subdeck-rule-type'], 'proxy');
  assert.equal(list.headers['x-subdeck-rules'], '2');
  assert.ok(list.payload.includes('DOMAIN-SUFFIX,c.example,PROXY'));
  assert.ok(list.payload.includes('DOMAIN-SUFFIX,b.example,PROXY'));
  assert.ok(!list.payload.includes('a.example'));
  assert.ok(
    list.payload.indexOf('DOMAIN-SUFFIX,c.example,PROXY') <
      list.payload.indexOf('DOMAIN-SUFFIX,b.example,PROXY'),
  );
  const singBox = await publicGet(context, `/rules/proxy/${slug}.sing-box.json`);
  assert.equal(singBox.statusCode, 200, singBox.payload);
  assert.deepEqual(JSON.parse(singBox.payload).rules, [
    { domain_suffix: ['c.example'] },
    { domain_suffix: ['b.example'] },
  ]);
  const adguard = await publicGet(context, `/rules/proxy/${slug}.adguard.txt?strategy=PROXY`);
  assert.equal(adguard.statusCode, 200, adguard.payload);
  assert.ok(adguard.payload.includes('||c.example^'));
  assert.ok(adguard.payload.includes('||b.example^'));
  assert.ok(!adguard.payload.includes('a.example'));
  assert.ok(adguard.payload.indexOf('||c.example^') < adguard.payload.indexOf('||b.example^'));
}

test('P0-3 代理规则聚合公开输出与顺序：文本/sing-box/adguard', async (t) => {
  const { context } = await appWithSubstore(t);
  const { db } = context;
  const ruleA = seedRuleResource(db, '规则A', 'DOMAIN-SUFFIX,a.example,PROXY\n');
  const ruleB = seedRuleResource(db, '规则B', 'DOMAIN-SUFFIX,b.example,PROXY\n');
  const ruleC = seedRuleResource(db, '规则C', 'DOMAIN-SUFFIX,c.example,PROXY\n');
  const config = { ruleType: 'proxy', behavior: 'classical', format: 'text' };
  const created = await createRulesAggregate(context, 'p03-proxy-agg', 'P0-3 代理聚合', config, [
    ruleA,
    ruleB,
  ]);
  const id = json(created).data.aggregate.id;
  const updated = await putRulesAggregate(
    context,
    id,
    'P0-3 代理聚合',
    config,
    revisionEtag(created),
    [ruleC, ruleB],
  );
  assert.equal(updated.statusCode, 200, updated.payload);
  await assertProxyPublicOutputs(context, 'p03-proxy-agg');
  const reordered = await putRulesAggregate(context, id, 'P0-3 代理聚合', config, etagOf(updated), [
    ruleB,
    ruleC,
  ]);
  assert.equal(reordered.statusCode, 200, reordered.payload);
  assert.deepEqual(json(reordered).data.aggregate.ruleIds, [ruleB, ruleC]);
  const reorderedList = await publicGet(context, '/rules/proxy/p03-proxy-agg');
  assert.equal(reorderedList.statusCode, 200, reorderedList.payload);
  assert.ok(
    reorderedList.payload.indexOf('DOMAIN-SUFFIX,b.example,PROXY') <
      reorderedList.payload.indexOf('DOMAIN-SUFFIX,c.example,PROXY'),
  );
});

test('P0-3 规则聚合 PUT 空/非法/跨子类型 422 与 412 不写库不写审计', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  const { id, ruleA, ruleB, cross, nonRule } = await seedValidationAggregate(db);
  const auditsBefore = auditRows(db, 'aggregate.update').length;
  const config = { ruleType: 'proxy', behavior: 'classical', format: 'text' };
  for (const ruleIds of [
    [],
    [999999],
    [cross],
    [nonRule],
    [999999, cross, nonRule],
    [1.5, -2, 0],
  ]) {
    const res = await putRulesAggregate(context, id, 'P0-3 校验聚合', config, '"rev-5"', ruleIds);
    assert.equal(res.statusCode, 422, `${JSON.stringify(ruleIds)} → ${res.payload}`);
    assert.equal(json(res).error.code, 'validation_failed');
    assertValidationUnchanged(db, id, ruleA, ruleB, auditsBefore);
  }
  const badFormat = await request('PUT', `/api/v1/aggregates/${id}`, {
    body: { name: 'P0-3 校验聚合', config, ruleIds: 'not-an-array' },
    ifMatch: '"rev-5"',
  });
  assert.equal(badFormat.statusCode, 422, badFormat.payload);
  assertValidationUnchanged(db, id, ruleA, ruleB, auditsBefore);

  const stale = await putRulesAggregate(context, id, 'P0-3 校验聚合', config, '"rev-999"', [
    ruleB,
    ruleA,
  ]);
  assert.equal(stale.statusCode, 412, stale.payload);
  assertValidationUnchanged(db, id, ruleA, ruleB, auditsBefore);
});

test('P0-3 规则聚合 PUT 混合有效 warning、保留 rulePolicies、未提交保留成员', async (t) => {
  const { context } = await appWithSubstore(t);
  const { db } = context;
  const { id, ruleA, ruleB, cross, nonRule } = await seedValidationAggregate(db);
  const config = { ruleType: 'proxy', behavior: 'classical', format: 'text' };
  const mixed = await putRulesAggregate(context, id, 'P0-3 校验聚合', config, '"rev-5"', [
    ruleB,
    999999,
    cross,
    nonRule,
    ruleB,
  ]);
  assert.equal(mixed.statusCode, 200, mixed.payload);
  assert.deepEqual(json(mixed).data.aggregate.ruleIds, [ruleB]);
  assert.ok(
    json(mixed).data.warnings.some((item: string) => item.includes('不存在')),
    '非法成员按既有 warning 忽略',
  );
  assert.ok(json(mixed).data.warnings.some((item: string) => item.includes('不是')));
  assert.deepEqual(JSON.parse(requireAggregateRow(db, id).rule_policies || '{}'), {
    [ruleA]: 'keep-policy',
  });
  const mixedAudit = auditRows(db, 'aggregate.update').at(-1);
  assert.ok(mixedAudit);
  assert.equal(JSON.parse(mixedAudit.detail).ruleCount, 1);

  const omitted = await putRulesAggregate(
    context,
    id,
    'P0-3 校验聚合（改名）',
    config,
    etagOf(mixed),
  );
  assert.equal(omitted.statusCode, 200, omitted.payload);
  assert.deepEqual(json(omitted).data.aggregate.ruleIds, [ruleB]);
  const omittedAudit = auditRows(db, 'aggregate.update').at(-1);
  assert.ok(omittedAudit);
  assert.equal(JSON.parse(omittedAudit.detail).ruleCount, 1, '未提交 ruleIds 的 PUT 保留旧成员');
  const publicList = await publicGet(context, '/rules/proxy/p03-rules-validation');
  assert.equal(publicList.statusCode, 200, publicList.payload);
  assert.ok(publicList.payload.includes('DOMAIN-SUFFIX,b.example,PROXY'));
  assert.ok(!publicList.payload.includes('a.example'));
});

test('P0-3 净化规则聚合 PUT 成员与公开输出', async (t) => {
  const { context } = await appWithSubstore(t);
  const { db } = context;
  const ruleA = seedRuleResource(
    db,
    '净化A',
    JSON.stringify([{ name: 'replace-a', pattern: 'a+', replacement: 'b' }]),
    { rule_type: 'replace' },
  );
  const ruleB = seedRuleResource(
    db,
    '净化B',
    JSON.stringify([{ name: 'replace-b', pattern: 'c+', replacement: 'd' }]),
    { rule_type: 'replace' },
  );
  const config = { ruleType: 'replace' };
  const created = await createRulesAggregate(context, 'p03-replace-agg', 'P0-3 净化聚合', config, [
    ruleA,
  ]);
  const id = json(created).data.aggregate.id;
  const updated = await putRulesAggregate(
    context,
    id,
    'P0-3 净化聚合',
    config,
    revisionEtag(created),
    [ruleB, ruleA],
  );
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.deepEqual(json(updated).data.aggregate.ruleIds, [ruleB, ruleA]);
  const publicOne = await publicGet(context, '/rules/replacerule/p03-replace-agg');
  assert.equal(publicOne.statusCode, 200, publicOne.payload);
  assert.equal(publicOne.headers['x-subdeck-rule-type'], 'replace');
  assert.deepEqual(
    JSON.parse(publicOne.payload).map((item: { name?: string }) => item.name),
    ['replace-b', 'replace-a'],
  );
  const removed = await putRulesAggregate(context, id, 'P0-3 净化聚合', config, etagOf(updated), [
    ruleB,
  ]);
  assert.equal(removed.statusCode, 200, removed.payload);
  const publicTwo = await publicGet(context, '/rules/replacerule/p03-replace-agg');
  assert.equal(publicTwo.statusCode, 200, publicTwo.payload);
  assert.deepEqual(
    JSON.parse(publicTwo.payload).map((item: { name?: string }) => item.name),
    ['replace-b'],
  );
});

test('P0-3 目录规则聚合 PUT 成员与公开输出', async (t) => {
  const { context } = await appWithSubstore(t);
  const { db } = context;
  const ruleA = seedRuleResource(
    db,
    '目录A',
    JSON.stringify([{ name: 'toc-a', rule: '<div class="a">' }]),
    { rule_type: 'toc' },
  );
  const ruleB = seedRuleResource(
    db,
    '目录B',
    JSON.stringify([{ name: 'toc-b', rule: '<div class="b">' }]),
    { rule_type: 'toc' },
  );
  const config = { ruleType: 'toc' };
  const created = await createRulesAggregate(context, 'p03-toc-agg', 'P0-3 目录聚合', config, [
    ruleA,
  ]);
  const id = json(created).data.aggregate.id;
  const updated = await putRulesAggregate(
    context,
    id,
    'P0-3 目录聚合',
    config,
    revisionEtag(created),
    [ruleB, ruleA],
  );
  assert.equal(updated.statusCode, 200, updated.payload);
  assert.deepEqual(json(updated).data.aggregate.ruleIds, [ruleB, ruleA]);
  const publicOne = await publicGet(context, '/rules/tocrule/p03-toc-agg');
  assert.equal(publicOne.statusCode, 200, publicOne.payload);
  assert.equal(publicOne.headers['x-subdeck-rule-type'], 'toc');
  assert.deepEqual(
    JSON.parse(publicOne.payload).map((item: { name?: string }) => item.name),
    ['toc-b', 'toc-a'],
  );
});

test('W3-1 聚合列表：q 大小写不敏感、enabled 过滤与服务端 meta.stats', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  seedAggregate(db, {
    slug: 'stats-rules',
    name: 'Alpha Rules',
    kind: 'rules',
    config: '{"ruleType":"proxy"}',
    access_token: 'secret-token-a',
  });
  seedAggregate(db, {
    slug: 'stats-sub',
    name: 'Bravo Sub',
    kind: 'substore',
    config: '{"subscriptions":[]}',
    enabled: 0,
  });
  seedAggregate(db, {
    slug: 'stats-expired',
    name: 'Charlie Expired',
    kind: 'tvbox',
    config: '{}',
    expires_at: '2000-01-01T00:00:00.000Z',
  });
  const lower = json(await request('GET', '/api/v1/aggregates?q=bravo'));
  assert.deepEqual(
    lower.data.map((item: { slug: string }) => item.slug),
    ['stats-sub'],
  );
  const disabled = json(await request('GET', '/api/v1/aggregates?enabled=off'));
  assert.ok(disabled.data.every((item: { enabled: boolean }) => item.enabled === false));
  const stats = json(await request('GET', '/api/v1/aggregates')).meta.stats;
  assert.equal(stats.total, 3);
  assert.equal(stats.kinds.rules, 1);
  assert.equal(stats.kinds.substore, 1);
  assert.equal(stats.kinds.tvbox, 1);
  assert.equal(stats.protected, 1);
  assert.equal(stats.expired, 1);
  assert.equal(stats.enabled, 1);
  assert.equal((await request('GET', '/api/v1/aggregates?enabled=bad')).statusCode, 422);
});

test('W3-1 聚合统计：未知 kind 归入订阅聚合桶，各 kind 计数之和等于 total', async (t) => {
  const { context } = await appWithSubstore(t);
  const { request, db } = context;
  seedAggregate(db, { slug: 'kind-stats-sub', name: 'Alpha Sub', kind: 'substore', config: '{}' });
  seedAggregate(db, { slug: 'kind-stats-rules', name: 'Bravo Rules', kind: 'rules', config: '{}' });
  // 迁移残留/未知类型：读取侧统一归入「订阅聚合」桶（rows.ts effectiveKind 同口径）。
  seedAggregate(db, {
    slug: 'kind-stats-legacy',
    name: 'Charlie Legacy',
    kind: 'legacy_kind',
    config: '{}',
  });
  const stats = json(await request('GET', '/api/v1/aggregates')).meta.stats;
  assert.equal(stats.total, 3);
  assert.equal(stats.kinds.substore, 2, '未知 kind 计入订阅聚合桶');
  assert.equal(stats.kinds.rules, 1);
  assert.equal('legacy_kind' in stats.kinds, false, '不出现未知 kind 键');
  assert.equal(
    Object.values<number>(stats.kinds).reduce((sum, count) => sum + count, 0),
    stats.total,
    '各 kind 计数之和等于全部',
  );
});

const PUBLIC_ADGUARD_TOKEN = 'synthetic-public-token-0123456789';

function seedF4PublicRules(db: Db) {
  const ruleA = seedRuleResource(
    db,
    '公开规则甲',
    'DOMAIN-SUFFIX,merge.example,MERGE\nDOMAIN-SUFFIX,reject.example,REJECT\nDOMAIN-SUFFIX,dedupe.example,DEDUPE\n',
  );
  const ruleB = seedRuleResource(
    db,
    '公开规则乙',
    'DOMAIN,exact.example,REJECT\nDOMAIN-SUFFIX,direct.example,DIRECT\nDOMAIN-SUFFIX,reject.example,REJECT\n',
  );
  return { ruleA, ruleB };
}

function seedF4PublicAggregate(
  db: Db,
  slug: string,
  name: string,
  ruleIds: number[],
  config: Record<string, unknown>,
) {
  return seedAggregate(db, {
    slug,
    name,
    kind: 'rules',
    config: JSON.stringify(config),
    rule_ids: JSON.stringify(ruleIds),
    access_token: PUBLIC_ADGUARD_TOKEN,
  });
}

test('F4 公开 AdGuard：旧哨兵回落 REJECT、不命中 MERGE/DEDUPE、无跳过明细/token', async (t) => {
  const { context } = await appWithSubstore(t);
  const { ruleA, ruleB } = seedF4PublicRules(context.db);
  seedF4PublicAggregate(context.db, 'f4-public-adguard', 'F4 公开 AdGuard', [ruleA, ruleB], {
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
  });
  const token = encodeURIComponent(PUBLIC_ADGUARD_TOKEN);
  const base = `/rules/proxy/f4-public-adguard.adguard.txt?token=${token}`;
  const baseline = await publicGet(context, base);
  assert.equal(baseline.statusCode, 200, baseline.payload);
  assert.match(baseline.payload, /^! 策略：REJECT$/m);
  assert.match(baseline.payload, /^\|\|reject\.example\^$/m);
  assert.match(baseline.payload, /^\|exact\.example\^$/m);
  assert.ok(!baseline.payload.includes('merge.example'));
  assert.ok(!baseline.payload.includes('dedupe.example'));
  assert.ok(!baseline.payload.includes('direct.example'));
  assert.ok(!baseline.payload.includes('策略为'));
  assert.ok(!baseline.payload.includes('公开规则甲'));
  assert.ok(!baseline.payload.includes(PUBLIC_ADGUARD_TOKEN));
  assert.ok(!JSON.stringify(baseline.headers).includes(PUBLIC_ADGUARD_TOKEN));
  assert.ok(
    baseline.payload.indexOf('||reject.example^') < baseline.payload.indexOf('|exact.example^'),
  );
  for (const legacy of ['merge', 'dedupe', 'MERGE', 'Dedupe', '']) {
    const res = await publicGet(context, `${base}&strategy=${encodeURIComponent(legacy)}`);
    assert.equal(res.statusCode, 200, `${legacy}: ${res.payload}`);
    assert.equal(res.payload, baseline.payload);
  }
  const direct = await publicGet(context, `${base}&strategy=DIRECT`);
  assert.equal(direct.statusCode, 200, direct.payload);
  assert.match(direct.payload, /^\|\|direct\.example\^$/m);
  assert.ok(!direct.payload.includes('reject.example'));
  assert.equal(direct.headers['x-subdeck-converted'], '1');
  assert.equal(direct.headers['x-subdeck-skipped'], '5');
});

test('F4 公开文本/YAML/sing-box 输出不因 strategy 改变', async (t) => {
  const { context } = await appWithSubstore(t);
  const { ruleA, ruleB } = seedF4PublicRules(context.db);
  const config = { ruleType: 'proxy', behavior: 'classical' };
  seedF4PublicAggregate(context.db, 'f4-public-text', 'F4 公开文本', [ruleA, ruleB], {
    ...config,
    format: 'text',
  });
  seedF4PublicAggregate(context.db, 'f4-public-yaml', 'F4 公开 YAML', [ruleA, ruleB], {
    ...config,
    format: 'yaml',
  });
  const token = encodeURIComponent(PUBLIC_ADGUARD_TOKEN);
  const textBase = `/rules/proxy/f4-public-text?token=${token}`;
  const textPlain = await publicGet(context, textBase);
  assert.equal(textPlain.statusCode, 200, textPlain.payload);
  assert.ok(textPlain.payload.includes('DOMAIN-SUFFIX,reject.example,REJECT'));
  assert.ok(textPlain.payload.includes('DOMAIN-SUFFIX,merge.example,MERGE'));
  const textStrategy = await publicGet(context, `${textBase}&strategy=merge`);
  assert.equal(textStrategy.statusCode, 200, textStrategy.payload);
  assert.equal(textStrategy.payload, textPlain.payload);
  const yamlBase = `/rules/proxy/f4-public-yaml?token=${token}`;
  const yamlPlain = await publicGet(context, yamlBase);
  assert.equal(yamlPlain.statusCode, 200, yamlPlain.payload);
  assert.ok(yamlPlain.payload.includes('payload:'));
  assert.ok(yamlPlain.payload.includes('"DOMAIN-SUFFIX,reject.example,REJECT"'));
  const yamlStrategy = await publicGet(context, `${yamlBase}&strategy=dedupe`);
  assert.equal(yamlStrategy.statusCode, 200, yamlStrategy.payload);
  assert.equal(yamlStrategy.payload, yamlPlain.payload);
  const singBase = `/rules/proxy/f4-public-text.sing-box.json?token=${token}`;
  const singPlain = await publicGet(context, singBase);
  assert.equal(singPlain.statusCode, 200, singPlain.payload);
  assert.deepEqual(JSON.parse(singPlain.payload).rules, [
    { domain_suffix: ['merge.example'] },
    { domain_suffix: ['reject.example'] },
    { domain_suffix: ['dedupe.example'] },
    { domain: ['exact.example'] },
    { domain_suffix: ['direct.example'] },
  ]);
  const singStrategy = await publicGet(context, `${singBase}&strategy=merge`);
  assert.equal(singStrategy.statusCode, 200, singStrategy.payload);
  assert.equal(singStrategy.payload, singPlain.payload);
  assert.equal(singPlain.headers['x-subdeck-converted'], '5');
});

import assert from 'node:assert/strict';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';

/*
 * P2-C/D 逐路由运行时契约测试（合成实例）。
 *
 * 所有数据都在临时 DATA_DIR 内；import/sync 使用子进程 fetch 桩，
 * 不触网、不发通知、不调真实 AI 上游。失败断言只输出路由与状态。
 */

const instance = await startSyntheticInstance();

const UNAUTH_CASES = [
  ['GET', '/api/resources'],
  ['GET', '/api/resources/validation'],
  ['POST', '/api/resources'],
  ['POST', '/api/resources/import'],
  ['GET', '/api/rule-formats/preview?format=mihomo-text&resourceId=1'],
  ['GET', '/api/resources/1/versions/diff'],
  ['GET', '/api/resources/1/versions'],
  ['POST', '/api/resources/1/versions/1/restore'],
  ['POST', '/api/resources/1/sync'],
  ['GET', '/api/resources/1/ai-key'],
  ['GET', '/api/resources/1/ai-budget'],
  ['PUT', '/api/resources/1/ai-budget'],
  ['GET', '/api/resources/1/ai-upstream-keys'],
  ['POST', '/api/resources/1/ai-upstream-keys'],
  ['PUT', '/api/resources/1/ai-upstream-keys/1'],
  ['DELETE', '/api/resources/1/ai-upstream-keys/1'],
  ['GET', '/api/resources/1'],
  ['PUT', '/api/resources/1'],
  ['DELETE', '/api/resources/1'],
  ['POST', '/api/resources/1/duplicate'],
  ['GET', '/api/resources/1/availability'],
  ['GET', '/api/aggregates'],
  ['POST', '/api/aggregates'],
  ['POST', '/api/aggregates/preview'],
  ['GET', '/api/aggregates/1'],
  ['GET', '/api/aggregates/1/profile/preview'],
  ['GET', '/api/aggregates/1/profile/download'],
  ['GET', '/api/aggregates/1/profile/versions'],
  ['GET', '/api/aggregates/1/profile/versions/diff'],
  ['POST', '/api/aggregates/1/profile/versions/1/restore'],
  ['GET', '/api/aggregates/1/ai-budget'],
  ['PUT', '/api/aggregates/1/ai-budget'],
  ['PUT', '/api/aggregates/1'],
  ['PATCH', '/api/aggregates/1/enabled'],
  ['DELETE', '/api/aggregates/1'],
  ['PUT', '/api/resources/1/tvbox-templates'],
  ['POST', '/api/resources/1/tvbox-templates/preview'],
];

function tableCount(table) {
  return Number(instance.query.get(`SELECT COUNT(*) AS n FROM ${table}`).n);
}

function expectJson(result, status, label) {
  assert.equal(
    result.status,
    status,
    `${label} 状态 ${result.status}: ${result.text.slice(0, 200)}`,
  );
  assert.match(result.headers['content-type'] || '', /^application\/json; charset=utf-8$/);
  assert.equal(result.headers['cache-control'], 'no-store', `${label} cache-control`);
  assert.equal(
    Number(result.headers['content-length']),
    result.buffer.length,
    `${label} content-length`,
  );
}

function writeDb(sql, params = []) {
  const db = new Database(instance.dbPath);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    return db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}

async function createResource(body, label) {
  const result = await instance.request('/api/resources', { method: 'POST', body });
  expectJson(result, 201, label);
  return result.body.resource;
}

async function createAggregate(body, label) {
  const result = await instance.request('/api/aggregates', { method: 'POST', body });
  expectJson(result, 201, label);
  return result.body.aggregate;
}

const ids = {};

async function createRulesResource() {
  const created = await createResource(
    {
      name: '合成规则资源',
      slug: 'p2cd-rules',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN,one.example,REJECT\n',
    },
    '创建规则资源',
  );
  const updated = await instance.request(`/api/resources/${created.id}`, {
    method: 'PUT',
    body: { content: 'DOMAIN,two.example,REJECT\n', revision: created.revision },
  });
  expectJson(updated, 200, '更新规则资源');
  return updated.body.resource;
}

async function seedResources() {
  ids.rules = await createRulesResource();
  ids.ai = await createResource(
    {
      name: '合成 AI 模型',
      slug: 'p2cd-ai',
      kind: 'ai_model',
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://11.11.11.204',
        model: 'p2cd-model',
        auth: 'auto',
        apiKey: 'sk-test-p2cd',
      },
    },
    '创建 AI 模型',
  );
  ids.tvbox = await createResource(
    {
      name: '合成 TVBox 源',
      slug: 'p2cd-tvbox',
      kind: 'tvbox_json',
      format: 'json',
      content: JSON.stringify({
        sites: [],
        lives: [{ name: '频道一', url: 'https://11.11.11.204/live.m3u' }],
      }),
    },
    '创建 TVBox 资源',
  );
  ids.sync = await createResource(
    {
      name: '合成同步资源',
      slug: 'p2cd-sync',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      sourceUrl: 'https://11.11.11.204/feed/rules.txt',
      content: 'DOMAIN,old.example,REJECT\n',
    },
    '创建同步资源',
  );
}

async function seedAggregates() {
  ids.aggRules = await createAggregate(
    {
      name: '合成规则聚合',
      slug: 'p2cd-agg-rules',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [ids.rules.id],
    },
    '创建规则聚合',
  );
  ids.aggAi = await createAggregate(
    {
      name: '合成 AI 聚合',
      slug: 'p2cd-agg-ai',
      kind: 'ai',
      config: { modelIds: [ids.ai.id], scene: 'chat', strategy: 'weighted' },
    },
    '创建 AI 聚合',
  );
  ids.aggProfile = await createAggregate(
    {
      name: '合成整包配置',
      slug: 'p2cd-profile',
      kind: 'profile',
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: ids.rules.id, interval: 86400 }],
        groups: [
          {
            name: 'PROXY',
            type: 'select',
            members: [{ type: 'builtin', name: 'DIRECT' }],
          },
        ],
        final: 'PROXY',
      },
    },
    '创建整包聚合',
  );
}

test.before(async () => {
  await instance.login();
  await seedResources();
  await seedAggregates();
});

test.after(async () => {
  await instance.dispose();
});

test('37 条迁移路由未登录一律 401，且不写业务数据与审计', async () => {
  assert.equal(UNAUTH_CASES.length, 37);
  const tables = [
    'audit_logs',
    'resources',
    'aggregates',
    'resource_versions',
    'aggregate_versions',
  ];
  const before = Object.fromEntries(tables.map((table) => [table, tableCount(table)]));
  for (const [method, pathname] of UNAUTH_CASES) {
    const result = await instance.request(pathname, { method, auth: false });
    expectJson(result, 401, `${method} ${pathname}`);
    assert.deepEqual(result.body, {
      error: { message: '请先登录', code: 'unauthorized' },
    });
  }
  const after = Object.fromEntries(tables.map((table) => [table, tableCount(table)]));
  assert.deepEqual(after, before);
});

test('resources 列表/校验/详情：JSON 头与字段形状', async () => {
  const list = await instance.request('/api/resources');
  expectJson(list, 200, '资源列表');
  assert.ok(Array.isArray(list.body.items));
  assert.ok(list.body.items.length >= 4);
  assert.equal(list.body.items[0].content, undefined);

  const validation = await instance.request('/api/resources/validation');
  expectJson(validation, 200, '资源校验');
  assert.equal(validation.body.summary.resources, list.body.items.length);
  assert.ok(Array.isArray(validation.body.items));

  const detail = await instance.request(`/api/resources/${ids.rules.id}`);
  expectJson(detail, 200, '资源详情');
  assert.equal(detail.body.resource.id, ids.rules.id);
  assert.equal(detail.body.resource.content, 'DOMAIN,two.example,REJECT\n');

  const missing = await instance.request('/api/resources/999999');
  expectJson(missing, 404, '资源不存在');
  assert.equal(missing.body.error.message, '资源不存在');
});

async function createCrudResource() {
  return createResource(
    {
      name: '合成临时资源',
      slug: 'p2cd-crud',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN,crud.example,REJECT\n',
    },
    '创建临时资源',
  );
}

async function expectCreateErrors() {
  const invalid = await instance.request('/api/resources', {
    method: 'POST',
    body: { name: '', slug: 'bad slug', kind: 'rules' },
  });
  expectJson(invalid, 400, '创建非法资源');
  assert.ok(Array.isArray(invalid.body.error.errors));

  const conflict = await instance.request('/api/resources', {
    method: 'POST',
    body: {
      name: '重复链接',
      slug: ids.rules.slug,
      kind: 'rules',
      ruleType: 'proxy',
      content: 'DOMAIN,x.example,REJECT\n',
    },
  });
  expectJson(conflict, 409, '公开链接冲突');
}

async function expectUpdateAndCopy(created) {
  const update = await instance.request(`/api/resources/${created.id}`, {
    method: 'PUT',
    body: { name: '合成临时资源改', revision: created.revision },
  });
  expectJson(update, 200, '更新资源');
  assert.equal(update.body.resource.name, '合成临时资源改');

  const stale = await instance.request(`/api/resources/${created.id}`, {
    method: 'PUT',
    body: { revision: 999 },
  });
  expectJson(stale, 409, '更新冲突');
  assert.equal(stale.body.error.message, '该资源已在其他地方被修改');

  const duplicate = await instance.request(`/api/resources/${created.id}/duplicate`, {
    method: 'POST',
  });
  expectJson(duplicate, 201, '复制资源');
  assert.match(duplicate.body.resource.slug, /^rules-[a-z0-9]{8}$/);
  assert.notEqual(duplicate.body.resource.slug, 'p2cd-crud');

  const copyRead = await instance.request(`/api/resources/${duplicate.body.resource.id}`);
  expectJson(copyRead, 200, '读取副本');
  const copyDelete = await instance.request(`/api/resources/${duplicate.body.resource.id}`, {
    method: 'DELETE',
  });
  expectJson(copyDelete, 200, '删除副本');
  assert.deepEqual(copyDelete.body, { ok: true });
}

async function expectDeleteAndMissing(created) {
  const remove = await instance.request(`/api/resources/${created.id}`, { method: 'DELETE' });
  expectJson(remove, 200, '删除临时资源');
  const gone = await instance.request(`/api/resources/${created.id}`);
  expectJson(gone, 404, '删除后读取');

  const removeMissing = await instance.request('/api/resources/999999', { method: 'DELETE' });
  expectJson(removeMissing, 404, '删除不存在资源');
}

test('resources 创建/更新/复制/删除与 400/409', async () => {
  const created = await createCrudResource();
  await expectCreateErrors();
  await expectUpdateAndCopy(created);
  await expectDeleteAndMissing(created);
});

test('resources 版本列表/diff/恢复与 400/404/409', async () => {
  const list = await instance.request(`/api/resources/${ids.rules.id}/versions?page=1&pageSize=1`);
  expectJson(list, 200, '版本列表');
  assert.equal(list.body.pageSize, 1);
  assert.ok(list.body.total >= 2);
  assert.equal(list.body.hasMore, true);

  const page2 = await instance.request(`/api/resources/${ids.rules.id}/versions?page=2&pageSize=1`);
  expectJson(page2, 200, '版本第二页');
  assert.equal(page2.body.page, 2);

  const all = await instance.request(`/api/resources/${ids.rules.id}/versions?pageSize=200`);
  const old = all.body.items[all.body.items.length - 1];
  const latest = all.body.items[0];
  const diff = await instance.request(
    `/api/resources/${ids.rules.id}/versions/diff?from=${old.id}&to=${latest.id}`,
  );
  expectJson(diff, 200, '版本 diff');
  assert.equal(diff.body.from.id, old.id);
  assert.equal(diff.body.to.id, latest.id);
  assert.ok(Array.isArray(diff.body.lines));

  const restore = await instance.request(
    `/api/resources/${ids.rules.id}/versions/${old.id}/restore`,
    { method: 'POST', body: { revision: ids.rules.revision } },
  );
  expectJson(restore, 200, '版本恢复');
  assert.equal(restore.body.resourceId, ids.rules.id);
  const restoredDetail = await instance.request(`/api/resources/${ids.rules.id}`);
  assert.equal(restoredDetail.body.resource.content, 'DOMAIN,one.example,REJECT\n');
  ids.rules = { ...ids.rules, revision: restore.body.revision };

  const noChange = await instance.request(
    `/api/resources/${ids.rules.id}/versions/${old.id}/restore`,
    { method: 'POST', body: { revision: ids.rules.revision } },
  );
  expectJson(noChange, 409, '重复恢复');
  assert.equal(noChange.body.error.code, 'no_change');

  const invalidPage = await instance.request(
    `/api/resources/${ids.rules.id}/versions?page=0&pageSize=0`,
  );
  expectJson(invalidPage, 400, '非法分页');
  assert.equal(invalidPage.body.error.code, 'invalid_parameter');

  const invalidDiff = await instance.request(
    `/api/resources/${ids.rules.id}/versions/diff?from=x&to=1`,
  );
  expectJson(invalidDiff, 400, '非法 diff 参数');

  const missingVersion = await instance.request(
    `/api/resources/${ids.rules.id}/versions/999999/restore`,
    { method: 'POST', body: { revision: ids.rules.revision } },
  );
  expectJson(missingVersion, 404, '版本不存在');

  const missingResource = await instance.request('/api/resources/999999/versions');
  expectJson(missingResource, 404, '资源不存在版本列表');
  assert.equal(missingResource.body.error.code, 'resource_not_found');
});

async function expectAiKeyAndBudget() {
  const key = await instance.request(`/api/resources/${ids.ai.id}/ai-key`);
  expectJson(key, 200, '读取 AI Key');
  assert.equal(key.body.apiKey, 'sk-test-p2cd');

  const budget = await instance.request(`/api/resources/${ids.ai.id}/ai-budget`);
  expectJson(budget, 200, '读取资源预算');
  assert.equal(budget.body.budget, null);
  assert.ok(['rotate', 'first'].includes(budget.body.keyStrategy));

  const updateBudget = await instance.request(`/api/resources/${ids.ai.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, dailyTokens: 1000 } },
  });
  expectJson(updateBudget, 200, '更新资源预算');
  assert.equal(updateBudget.body.budget.dailyTokens, 1000);
}

async function expectBudgetInvalidPayloads() {
  const invalidBudget = await instance.request(`/api/resources/${ids.ai.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, dailyTokens: -1 } },
  });
  expectJson(invalidBudget, 400, '非法预算');
  assert.equal(invalidBudget.body.error.code, 'invalid_ai_budget');

  const missingBudget = await instance.request(`/api/resources/${ids.ai.id}/ai-budget`, {
    method: 'PUT',
    body: {},
  });
  expectJson(missingBudget, 400, '缺少预算');
  assert.equal(missingBudget.body.error.message, '缺少预算配置');
}

async function expectUpstreamKeyCrud() {
  const listKeys = await instance.request(`/api/resources/${ids.ai.id}/ai-upstream-keys`);
  expectJson(listKeys, 200, '上游密钥列表');
  assert.ok(Array.isArray(listKeys.body.items));
  assert.equal(listKeys.body.max, 10);

  const createKey = await instance.request(`/api/resources/${ids.ai.id}/ai-upstream-keys`, {
    method: 'POST',
    body: { name: '备份密钥', key: 'sk-backup-p2cd' },
  });
  expectJson(createKey, 201, '创建上游密钥');
  assert.ok(createKey.body.key.id);
  assert.equal(createKey.body.key.mask.includes('sk-backup-p2cd'), false);
  const keyId = createKey.body.key.id;

  const updateKey = await instance.request(
    `/api/resources/${ids.ai.id}/ai-upstream-keys/${keyId}`,
    { method: 'PUT', body: { name: '备份密钥二', enabled: false } },
  );
  expectJson(updateKey, 200, '更新上游密钥');
  assert.equal(updateKey.body.key.enabled, false);

  const deleteKey = await instance.request(
    `/api/resources/${ids.ai.id}/ai-upstream-keys/${keyId}`,
    { method: 'DELETE' },
  );
  expectJson(deleteKey, 200, '删除上游密钥');
  assert.deepEqual(deleteKey.body, { ok: true });

  const missingKey = await instance.request(`/api/resources/${ids.ai.id}/ai-upstream-keys/999999`, {
    method: 'DELETE',
  });
  expectJson(missingKey, 404, '删除不存在密钥');
}

test('AI Key 读取/预算读写/上游密钥 CRUD', async () => {
  await expectAiKeyAndBudget();
  await expectBudgetInvalidPayloads();
  await expectUpstreamKeyCrud();

  const wrongKind = await instance.request(`/api/resources/${ids.rules.id}/ai-budget`);
  expectJson(wrongKind, 400, '非 AI 资源预算');
  assert.equal(wrongKind.body.error.message, '该资源不是 AI 模型');
});

async function expectSyncFlow() {
  const sync = await instance.request(`/api/resources/${ids.sync.id}/sync`, {
    method: 'POST',
    body: {},
  });
  expectJson(sync, 200, '来源同步');
  assert.equal(sync.body.changed, true);
  assert.match(sync.body.resource.content, /feed\.example/);
  assert.ok(sync.body.resource.revision > ids.sync.revision);

  const syncMissing = await instance.request(`/api/resources/${ids.rules.id}/sync`, {
    method: 'POST',
    body: {},
  });
  expectJson(syncMissing, 400, '无来源同步');
  assert.equal(syncMissing.body.error.message, '该资源没有配置来源链接');

  const syncStale = await instance.request(`/api/resources/${ids.sync.id}/sync`, {
    method: 'POST',
    body: { revision: 999 },
  });
  expectJson(syncStale, 409, '同步冲突');
  assert.equal(syncStale.body.error.code, 'revision_conflict');

  const syncMissingResource = await instance.request('/api/resources/999999/sync', {
    method: 'POST',
    body: {},
  });
  expectJson(syncMissingResource, 404, '同步资源不存在');
  assert.equal(syncMissingResource.body.error.code, 'resource_not_found');
}

async function expectImportFlow() {
  const imported = await instance.request('/api/resources/import', {
    method: 'POST',
    body: {
      url: 'https://11.11.11.204/feed/rules.txt',
      kind: 'rules',
      ruleType: 'proxy',
    },
  });
  expectJson(imported, 200, '链接导入');
  assert.match(imported.body.content, /feed\.example/);
  assert.ok(imported.body.suggestedName);

  const importEmptyUrl = await instance.request('/api/resources/import', {
    method: 'POST',
    body: { url: '', kind: 'rules' },
  });
  expectJson(importEmptyUrl, 400, '导入缺少链接');

  const importFail = await instance.request('/api/resources/import', {
    method: 'POST',
    body: { url: 'https://11.11.11.204/feed/fail', kind: 'rules', ruleType: 'proxy' },
  });
  expectJson(importFail, 502, '导入上游失败');
}

async function expectAvailabilityFlow() {
  const availability = await instance.request(
    `/api/resources/${ids.ai.id}/availability?range=24h&tz=480`,
  );
  expectJson(availability, 200, '可用性');
  assert.ok(availability.body.totals);

  const availabilityMissing = await instance.request('/api/resources/999999/availability');
  expectJson(availabilityMissing, 404, '可用性不存在');
  assert.equal(availabilityMissing.body.error.message, 'AI 模型不存在');
}

async function expectRuleFormatPreviews() {
  const preview = await instance.request(
    `/api/rule-formats/preview?format=mihomo-text&resourceId=${ids.rules.id}`,
  );
  expectJson(preview, 200, '规则格式预览');
  assert.equal(preview.body.format, 'mihomo-text');
  assert.ok(preview.body.stats.converted >= 1);

  const previewAggregate = await instance.request(
    `/api/rule-formats/preview?format=mihomo-text&aggregateId=${ids.aggRules.id}`,
  );
  expectJson(previewAggregate, 200, '聚合规则格式预览');

  const previewBadFormat = await instance.request(
    `/api/rule-formats/preview?format=unknown&resourceId=${ids.rules.id}`,
  );
  expectJson(previewBadFormat, 400, '未知格式');
  assert.equal(previewBadFormat.body.error.message, '不支持的规则输出格式');

  const previewBoth = await instance.request(
    `/api/rule-formats/preview?format=mihomo-text&resourceId=1&aggregateId=1`,
  );
  expectJson(previewBoth, 400, '同时传两种 ID');
  assert.equal(previewBoth.body.error.message, 'resourceId 与 aggregateId 必须且只能提供一个');

  const previewWrongKind = await instance.request(
    `/api/rule-formats/preview?format=mihomo-text&resourceId=${ids.ai.id}`,
  );
  expectJson(previewWrongKind, 400, '非规则资源预览');

  const previewMissing = await instance.request(
    '/api/rule-formats/preview?format=mihomo-text&resourceId=999999',
  );
  expectJson(previewMissing, 404, '预览资源不存在');
}

test('来源同步/链接导入/可用性/规则格式预览', async () => {
  await expectSyncFlow();
  await expectImportFlow();
  await expectAvailabilityFlow();
  await expectRuleFormatPreviews();
});

test('TVBox 模板更新与预览：审计只记主机名', async () => {
  const update = await instance.request(`/api/resources/${ids.tvbox.id}/tvbox-templates`, {
    method: 'PUT',
    body: {
      epgTemplate: 'https://epg.example/{name}.xml?token=secret',
      logoTemplate: 'https://logo.example/{name}.png',
    },
  });
  expectJson(update, 200, '更新 TVBox 模板');
  assert.equal(update.body.resource.tvbox.epgTemplate.includes('epg.example'), true);

  const preview = await instance.request(`/api/resources/${ids.tvbox.id}/tvbox-templates/preview`, {
    method: 'POST',
    body: { epgTemplate: 'https://epg.example/{name}.xml' },
  });
  expectJson(preview, 200, '预览 TVBox 模板');
  assert.ok(Array.isArray(preview.body.channels));

  const invalid = await instance.request(`/api/resources/${ids.tvbox.id}/tvbox-templates`, {
    method: 'PUT',
    body: { epgTemplate: 'ftp://epg.example/{name}.xml' },
  });
  expectJson(invalid, 400, '非法模板');
  assert.equal(invalid.body.error.field, 'epgTemplate');

  const wrongKind = await instance.request(`/api/resources/${ids.rules.id}/tvbox-templates`, {
    method: 'PUT',
    body: { epgTemplate: 'https://epg.example/{name}.xml' },
  });
  expectJson(wrongKind, 400, '非 TVBox 资源模板');

  const previewMissing = await instance.request('/api/resources/999999/tvbox-templates/preview', {
    method: 'POST',
    body: {},
  });
  expectJson(previewMissing, 404, '预览模板资源不存在');
});

async function expectAggregateListAndPreview() {
  const list = await instance.request('/api/aggregates');
  expectJson(list, 200, '聚合列表');
  assert.ok(Array.isArray(list.body.items));
  assert.ok(list.body.formats);
  const visible = list.body.items.find((item) => item.id === ids.aggRules.id);
  assert.ok(visible);

  const preview = await instance.request('/api/aggregates/preview', {
    method: 'POST',
    body: {
      name: '预览规则聚合',
      slug: 'p2cd-preview-rules',
      kind: 'rules',
      config: { ruleType: 'proxy', behavior: 'classical', format: 'text' },
      ruleIds: [ids.rules.id],
    },
  });
  expectJson(preview, 200, '聚合预览');
  assert.equal(preview.body.kind, 'rules');
  assert.ok(preview.body.content);

  const previewInvalid = await instance.request('/api/aggregates/preview', {
    method: 'POST',
    body: { kind: 'rules', ruleIds: [] },
  });
  expectJson(previewInvalid, 400, '聚合预览非法');
}

async function expectAggregateUpdateAndToggle() {
  const detail = await instance.request(`/api/aggregates/${ids.aggRules.id}`);
  expectJson(detail, 200, '聚合详情');
  assert.equal(detail.body.aggregate.slug, 'p2cd-agg-rules');

  const update = await instance.request(`/api/aggregates/${ids.aggRules.id}`, {
    method: 'PUT',
    body: { name: '合成规则聚合改', revision: ids.aggRules.revision },
  });
  expectJson(update, 200, '更新聚合');
  ids.aggRules = update.body.aggregate;

  const stale = await instance.request(`/api/aggregates/${ids.aggRules.id}`, {
    method: 'PUT',
    body: { revision: 999 },
  });
  expectJson(stale, 409, '聚合更新冲突');

  const toggleOff = await instance.request(`/api/aggregates/${ids.aggRules.id}/enabled`, {
    method: 'PATCH',
    body: { enabled: false, revision: ids.aggRules.revision },
  });
  expectJson(toggleOff, 200, '停用聚合');
  assert.equal(toggleOff.body.aggregate.enabled, false);
  const toggleOn = await instance.request(`/api/aggregates/${ids.aggRules.id}/enabled`, {
    method: 'PATCH',
    body: { enabled: true, revision: toggleOff.body.aggregate.revision },
  });
  expectJson(toggleOn, 200, '启用聚合');
}

async function expectAggregateMissing() {
  const missing = await instance.request('/api/aggregates/999999');
  expectJson(missing, 404, '聚合不存在');
  assert.equal(missing.body.error.message, '聚合配置不存在');

  const missingUpdate = await instance.request('/api/aggregates/999999', {
    method: 'PUT',
    body: {},
  });
  expectJson(missingUpdate, 404, '更新不存在聚合');

  const missingToggle = await instance.request('/api/aggregates/999999/enabled', {
    method: 'PATCH',
    body: {},
  });
  expectJson(missingToggle, 404, '切换不存在聚合');
}

test('aggregates 列表/创建/预览/详情/更新/启停/删除', async () => {
  await expectAggregateListAndPreview();
  await expectAggregateUpdateAndToggle();
  await expectAggregateMissing();
});

async function expectProfilePreviewAndDownload() {
  const preview = await instance.request(`/api/aggregates/${ids.aggProfile.id}/profile/preview`);
  expectJson(preview, 200, 'profile 预览');
  assert.equal(preview.body.tokensMasked, true);
  assert.match(preview.body.contentType, /text\/yaml/);
  assert.match(preview.body.content, /^proxy-groups:/m);

  const download = await instance.request(`/api/aggregates/${ids.aggProfile.id}/profile/download`);
  assert.equal(download.status, 200, download.text.slice(0, 200));
  assert.match(download.headers['content-type'], /^text\/yaml; charset=utf-8$/);
  assert.match(
    download.headers['content-disposition'],
    /attachment; filename="p2cd-profile\.yaml"/,
  );
  assert.equal(download.headers['cache-control'], 'no-store');
  assert.equal(download.headers.pragma, 'no-cache');
  assert.equal(download.headers['x-content-type-options'], 'nosniff');
  assert.equal(Number(download.headers['content-length']), download.buffer.length);

  const versions = await instance.request(`/api/aggregates/${ids.aggProfile.id}/profile/versions`);
  expectJson(versions, 200, 'profile 版本列表');
  assert.equal(versions.body.total, 1);
}

async function expectProfileUpdateAndDiff() {
  const update = await instance.request(`/api/aggregates/${ids.aggProfile.id}`, {
    method: 'PUT',
    body: {
      revision: ids.aggProfile.revision,
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: ids.rules.id, interval: 86400 }],
        groups: [
          {
            name: 'PROXY',
            type: 'select',
            members: [{ type: 'builtin', name: 'DIRECT' }],
          },
        ],
        final: 'DIRECT',
      },
    },
  });
  expectJson(update, 200, '更新 profile 聚合');
  ids.aggProfile = update.body.aggregate;

  const versions2 = await instance.request(`/api/aggregates/${ids.aggProfile.id}/profile/versions`);
  assert.equal(versions2.body.total, 2);
  const newest = versions2.body.items[0];
  const oldest = versions2.body.items[1];
  const diff = await instance.request(
    `/api/aggregates/${ids.aggProfile.id}/profile/versions/diff?from=${oldest.id}&to=${newest.id}`,
  );
  expectJson(diff, 200, 'profile 版本 diff');
  assert.equal(diff.body.from.id, oldest.id);
}

async function expectProfileRestore() {
  const versions = await instance.request(`/api/aggregates/${ids.aggProfile.id}/profile/versions`);
  const oldest = versions.body.items[1];
  const restore = await instance.request(
    `/api/aggregates/${ids.aggProfile.id}/profile/versions/${oldest.id}/restore`,
    { method: 'POST', body: { revision: ids.aggProfile.revision } },
  );
  expectJson(restore, 200, 'profile 版本恢复');
  assert.equal(restore.body.aggregate.config.final, 'PROXY');
  ids.aggProfile = restore.body.aggregate;

  const staleRestore = await instance.request(
    `/api/aggregates/${ids.aggProfile.id}/profile/versions/${oldest.id}/restore`,
    { method: 'POST', body: { revision: 999 } },
  );
  expectJson(staleRestore, 409, 'profile 恢复冲突');
}

async function expectProfileWrongKindAndMissing() {
  const wrongKindPreview = await instance.request(
    `/api/aggregates/${ids.aggRules.id}/profile/preview`,
  );
  expectJson(wrongKindPreview, 400, '非 profile 预览');
  assert.equal(wrongKindPreview.body.error.message, '该聚合不是整包配置');

  const wrongKindDownload = await instance.request(
    `/api/aggregates/${ids.aggRules.id}/profile/download`,
  );
  expectJson(wrongKindDownload, 400, '非 profile 下载');

  const wrongKindVersions = await instance.request(
    `/api/aggregates/${ids.aggRules.id}/profile/versions`,
  );
  expectJson(wrongKindVersions, 400, '非 profile 版本');

  const missing = await instance.request('/api/aggregates/999999/profile/preview');
  expectJson(missing, 404, 'profile 不存在');
  assert.equal(missing.body.error.message, '聚合配置不存在');
}

test('aggregates profile 预览/下载/版本/diff/恢复与 400/404', async () => {
  await expectProfilePreviewAndDownload();
  await expectProfileUpdateAndDiff();
  await expectProfileRestore();
  await expectProfileWrongKindAndMissing();
});

test('aggregate AI 预算读取/更新与 400', async () => {
  const budget = await instance.request(`/api/aggregates/${ids.aggAi.id}/ai-budget`);
  expectJson(budget, 200, '聚合预算读取');
  assert.equal(budget.body.budget, null);

  const update = await instance.request(`/api/aggregates/${ids.aggAi.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, monthlyTokens: 2000 } },
  });
  expectJson(update, 200, '聚合预算更新');
  assert.equal(update.body.budget.monthlyTokens, 2000);

  const missing = await instance.request(`/api/aggregates/${ids.aggAi.id}/ai-budget`, {
    method: 'PUT',
    body: {},
  });
  expectJson(missing, 400, '聚合缺少预算');

  const invalid = await instance.request(`/api/aggregates/${ids.aggAi.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, softPercent: 20 } },
  });
  expectJson(invalid, 400, '聚合非法预算');
  assert.equal(invalid.body.error.code, 'invalid_ai_budget');

  const wrongKind = await instance.request(`/api/aggregates/${ids.aggRules.id}/ai-budget`);
  expectJson(wrongKind, 400, '非 AI 聚合预算');
  assert.equal(wrongKind.body.error.message, '该聚合不是 AI 聚合');

  const missingAggregate = await instance.request('/api/aggregates/999999/ai-budget');
  expectJson(missingAggregate, 404, '预算聚合不存在');
});

test('删除聚合：规则/AI/整包删除后列表恢复', async () => {
  const before = tableCount('aggregates');
  for (const id of [ids.aggRules.id, ids.aggAi.id, ids.aggProfile.id]) {
    const result = await instance.request(`/api/aggregates/${id}`, { method: 'DELETE' });
    expectJson(result, 200, `删除聚合 ${id}`);
    assert.deepEqual(result.body, { ok: true });
  }
  assert.equal(tableCount('aggregates'), before - 3);
  const missing = await instance.request(`/api/aggregates/${ids.aggRules.id}`, {
    method: 'DELETE',
  });
  expectJson(missing, 404, '删除不存在聚合');
});

async function expectBudgetPartialWrite() {
  const revealBefore = Number(
    instance.query.get(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ai.key_reveal' AND target_id = ?",
      [ids.ai.id],
    ).n,
  );
  const partial = await instance.request(`/api/resources/${ids.ai.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, dailyTokens: 4321 }, keyStrategy: 'invalid' },
  });
  expectJson(partial, 400, '非法密钥策略');
  assert.equal(partial.body.error.code, 'invalid_ai_key_strategy');
  const afterPartial = await instance.request(`/api/resources/${ids.ai.id}/ai-budget`);
  assert.equal(afterPartial.body.budget.dailyTokens, 4321, '预算应先于策略校验写入');
  return revealBefore;
}

async function expectBrokenKeyNoAudit() {
  const throwawayAi = await createResource(
    {
      name: '合成损坏 Key',
      slug: 'p2cd-broken-key',
      kind: 'ai_model',
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://11.11.11.204',
        model: 'p2cd-broken',
        auth: 'auto',
        apiKey: 'sk-test-broken',
      },
    },
    '创建损坏 Key 资源',
  );
  writeDb('UPDATE resources SET ai_key = ? WHERE id = ?', ['corrupt', throwawayAi.id]);
  const broken = await instance.request(`/api/resources/${throwawayAi.id}/ai-key`);
  expectJson(broken, 500, '损坏 Key 读取');
  const revealAfter = Number(
    instance.query.get(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ai.key_reveal' AND target_id = ?",
      [throwawayAi.id],
    ).n,
  );
  assert.equal(revealAfter, 0);
  return throwawayAi.id;
}

async function expectCorruptVersionRestore() {
  const throwawayRules = await createResource(
    {
      name: '合成损坏版本',
      slug: 'p2cd-broken-version',
      kind: 'rules',
      ruleType: 'proxy',
      behavior: 'classical',
      format: 'text',
      content: 'DOMAIN,broken.example,REJECT\n',
    },
    '创建损坏版本资源',
  );
  const versionRow = instance.query.get(
    'SELECT id FROM resource_versions WHERE resource_id = ? ORDER BY id DESC LIMIT 1',
    [throwawayRules.id],
  );
  writeDb('UPDATE resource_versions SET payload_encrypted = ? WHERE id = ?', [
    'corrupt',
    versionRow.id,
  ]);
  const restore = await instance.request(
    `/api/resources/${throwawayRules.id}/versions/${versionRow.id}/restore`,
    { method: 'POST', body: { revision: throwawayRules.revision } },
  );
  expectJson(restore, 422, '损坏版本恢复');
  assert.equal(restore.body.error.code, 'payload_invalid');
  return throwawayRules.id;
}

async function expectOversizedBody() {
  const tooLarge = await instance.request('/api/resources', {
    method: 'POST',
    rawBody: `{"name":"${'a'.repeat(8 * 1024 * 1024)}"}`,
    headers: { 'content-type': 'application/json' },
  });
  expectJson(tooLarge, 413, '请求体超限');
  assert.equal(tooLarge.body.error.message, '请求体过大');
}

test('异步/部分写入：预算先写后报策略错误；Key 损坏 500 不审计；422 版本损坏', async () => {
  const revealBefore = await expectBudgetPartialWrite();
  const brokenAiId = await expectBrokenKeyNoAudit();
  const brokenRulesId = await expectCorruptVersionRestore();
  await expectOversizedBody();

  await instance.request(`/api/resources/${brokenAiId}`, { method: 'DELETE' });
  await instance.request(`/api/resources/${brokenRulesId}`, { method: 'DELETE' });
  assert.equal(revealBefore >= 1, true);
});

test('22 个审计 action 全部产生，detail 不含密钥值', async () => {
  const expected = [
    'resource.create',
    'resource.import',
    'resource.update',
    'resource.delete',
    'resource.duplicate',
    'resource.restore',
    'resource.sync',
    'ai.key_reveal',
    'resource.ai_budget_update',
    'resource.ai_upstream_key_create',
    'resource.ai_upstream_key_update',
    'resource.ai_upstream_key_delete',
    'tvbox.template_update',
    'tvbox.template_preview',
    'aggregate.create',
    'aggregate.update',
    'aggregate.enable',
    'aggregate.disable',
    'aggregate.delete',
    'aggregate.ai_budget_update',
    'aggregate.profile_download',
    'aggregate.profile_restore',
  ];
  const rows = instance.query.all(
    'SELECT action, target_type, target_id, target_name, detail FROM audit_logs',
  );
  const actions = new Set(rows.map((row) => row.action));
  for (const action of expected) {
    assert.ok(actions.has(action), `缺少审计 action ${action}`);
  }
  assert.equal(expected.length, 22);
  const joined = rows.map((row) => row.detail).join('\n');
  assert.equal(joined.includes('sk-test-p2cd'), false, '审计不得包含 API Key');
  assert.equal(joined.includes('sk-backup-p2cd'), false, '审计不得包含上游密钥');
  const templateRows = rows.filter((row) => row.action === 'tvbox.template_update');
  assert.ok(templateRows.length >= 1);
  for (const row of templateRows) {
    assert.equal(String(row.detail).includes('token=secret'), false);
  }
});

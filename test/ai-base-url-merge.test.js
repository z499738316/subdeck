// 2.6.0 方案 2：同 base URL 的 AI 资源一次性合并为集群（模型去重、密钥有序池、
// 聚合 targets 重映射、旧资源归档、列表/计数隐藏、二次运行幂等）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-base-merge-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_MCP_SCHEDULER = '0';
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const { db, findResourceById, listResourceRows, listResourcesByKind } =
  await import('../src/db.js');
const { AI_BASE_URL_MERGE_MARKER, normalizeAiBaseUrl, runAiBaseUrlMergeMigration } =
  await import('../src/db/migrations/ai-base-url-merge.js');
const { AI_UPSTREAM_KEY_NAME_MAX } =
  await import('../src/modules/ai-gateway/internal/upstream-key-utils.js');

const at = new Date().toISOString();

function insertResource({
  slug,
  name,
  kind = 'ai_model',
  baseUrl = '',
  models = '[]',
  model = '',
  modelType = 'chat',
  protocol = 'openai',
  auth = '',
  endpoints = '[]',
  capabilities = '[]',
  typeConfig = '{}',
  limits = '{}',
  pricingConfigured = 0,
  priceInput = 0,
  priceOutput = 0,
  allowPrivate = 0,
  enabled = 1,
}) {
  return Number(
    db
      .prepare(
        `INSERT INTO resources
          (slug, name, kind, rule_type, behavior, format, interval, description, content,
           enabled, revision, created_at, updated_at, ai_base_url, ai_model, ai_models,
           ai_model_type, ai_protocol, ai_auth, ai_endpoints, ai_capabilities, ai_type_config,
           ai_limits, ai_pricing_configured, ai_price_input, ai_price_output,
           ai_allow_private)
         VALUES (?, ?, ?, '', 'classical', 'text', 86400, '', '', ?, 1, ?, ?,
                 ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        slug,
        name,
        kind,
        enabled,
        at,
        at,
        baseUrl,
        model,
        models,
        modelType,
        protocol,
        auth,
        endpoints,
        capabilities,
        typeConfig,
        limits,
        pricingConfigured,
        priceInput,
        priceOutput,
        allowPrivate,
      ).lastInsertRowid,
  );
}

function insertKey({ resourceId, name, cipher, sort, enabled = 1, weight = 10 }) {
  return Number(
    db
      .prepare(
        `INSERT INTO ai_upstream_keys
          (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
         VALUES (?, ?, ?, '', ?, ?, ?, ?)`,
      )
      .run(resourceId, name, cipher, enabled, weight, sort, at).lastInsertRowid,
  );
}

function insertAggregate({ slug, name, kind = 'ai', config }) {
  return Number(
    db
      .prepare(
        `INSERT INTO aggregates
          (slug, name, kind, collection, config, rule_ids, rule_policies, options,
           access_token, enabled, hidden, revision, created_at, updated_at)
         VALUES (?, ?, ?, '', ?, '[]', '{}', '{}', NULL, 1, 0, 1, ?, ?)`,
      )
      .run(slug, name, kind, JSON.stringify(config), at, at).lastInsertRowid,
  );
}

function count(sql, ...params) {
  return db.prepare(sql).get(...params).n;
}

function resourceRow(id) {
  return db.prepare('SELECT * FROM resources WHERE id = ?').get(Number(id));
}

function configOf(id) {
  return JSON.parse(
    db.prepare('SELECT config FROM aggregates WHERE id = ?').get(Number(id)).config,
  );
}

function keyRows(resourceId) {
  return db
    .prepare(
      `SELECT name, key_cipher, enabled, weight, sort
         FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort ASC, id ASC`,
    )
    .all(Number(resourceId));
}

const firstModels = JSON.stringify([
  {
    model: 'model-shared',
    mappings: ['alias-a', 'shared'],
    enabled: true,
    type: 'chat',
    endpoints: [{ name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    pricing: { configured: true, mode: 'usage', input: 1, output: 2 },
  },
]);
const secondModels = JSON.stringify([
  {
    model: 'model-shared',
    mappings: ['alias-b', 'shared'],
    enabled: false,
    type: 'chat',
    endpoints: [],
    pricing: { configured: false, input: 99 },
  },
  {
    model: 'model-embed',
    mappings: ['embed'],
    enabled: true,
    type: 'embedding',
    endpoints: [{ name: 'embed', type: 'openai', path: '/v1/embeddings', method: 'POST' }],
    pricing: { configured: true, mode: 'usage', input: 3, output: 0 },
  },
]);

// 占用目标 slug，验证集群 slug 冲突后加后缀。
const slugGuard = insertResource({
  slug: 'api-example-com-ai',
  name: '占位规则',
  kind: 'rules',
  modelType: '',
});
const first = insertResource({
  slug: 'merge-first',
  name: '合并第一',
  baseUrl: 'https://api.example.com/',
  models: firstModels,
  modelType: 'chat',
  protocol: 'openai',
  auth: '',
  endpoints: '[]',
  capabilities: '["text"]',
  typeConfig: '{}',
  limits: '{}',
  pricingConfigured: 1,
  priceInput: 1,
  priceOutput: 2,
  allowPrivate: 0,
  enabled: 1,
});
insertKey({ resourceId: first, name: '密钥 1', cipher: 'cipher-b', sort: 1, weight: 10 });
insertKey({
  resourceId: first,
  name: '密钥 2',
  cipher: 'cipher-a',
  sort: 0,
  enabled: 0,
  weight: 30,
});
insertKey({ resourceId: first, name: '密钥 2 重复', cipher: 'cipher-b', sort: 2 });
const second = insertResource({
  slug: 'merge-second',
  name: '合并第二',
  baseUrl: 'https://API.Example.com',
  models: secondModels,
  modelType: 'chat',
  protocol: 'anthropic',
  auth: 'auto',
  endpoints: '[]',
  capabilities: '["text","vision"]',
  typeConfig: '{"provider":"x"}',
  limits: '{"rpm":10}',
  allowPrivate: 1,
  enabled: 0,
});
insertKey({ resourceId: second, name: '密钥 1 重复', cipher: 'cipher-b', sort: 0 });
insertKey({ resourceId: second, name: '密钥 3', cipher: 'cipher-c', sort: 1 });

// 单资源组不合并。
const single = insertResource({
  slug: 'merge-single',
  name: '单资源',
  baseUrl: 'https://other.example.com/',
  models: JSON.stringify([{ model: 'single-model', mappings: ['single-model'], type: 'chat' }]),
  modelType: 'chat',
});
// 无效 URL 不合并（即使两个资源相同）。
const invalidA = insertResource({
  slug: 'merge-invalid-a',
  name: '无效 A',
  baseUrl: 'not a url',
  models: JSON.stringify([{ model: 'invalid-a', mappings: ['invalid-a'] }]),
});
const invalidB = insertResource({
  slug: 'merge-invalid-b',
  name: '无效 B',
  baseUrl: 'not a url',
  models: JSON.stringify([{ model: 'invalid-b', mappings: ['invalid-b'] }]),
});

// mapping 冲突：不同上游模型同名 mapping（含跨类型）保留第一处，不改名。
const conflictChatA = insertResource({
  slug: 'merge-conflict-a',
  name: '冲突 A',
  baseUrl: 'https://conflict.example.com',
  models: JSON.stringify([
    {
      model: 'model-x',
      mappings: ['conflict-name', 'only-x'],
      type: 'chat',
      endpoints: [{ name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    },
  ]),
  modelType: 'chat',
});
const conflictChatB = insertResource({
  slug: 'merge-conflict-b',
  name: '冲突 B',
  baseUrl: 'https://conflict.example.com/',
  models: JSON.stringify([
    {
      model: 'model-y',
      mappings: ['conflict-name', 'only-y'],
      type: 'chat',
      endpoints: [{ name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    },
  ]),
  modelType: 'chat',
});
const conflictEmbed = insertResource({
  slug: 'merge-conflict-c',
  name: '冲突 C',
  baseUrl: 'https://conflict.example.com',
  models: JSON.stringify([
    {
      model: 'model-z',
      mappings: ['conflict-name', 'only-z'],
      type: 'embedding',
      endpoints: [{ name: 'embed', type: 'openai', path: '/v1/embeddings', method: 'POST' }],
    },
  ]),
  modelType: 'embedding',
});

const multiConfig = {
  mode: 'regular',
  targets: [
    { resourceId: first, model: 'model-shared', type: 'chat', priority: 20, weight: 5 },
    { resourceId: second, model: 'model-shared', type: 'chat', priority: 30, weight: 8 },
    { resourceId: second, model: 'model-embed', type: 'embedding', priority: 10, weight: 20 },
    { resourceId: single, model: 'single-model', type: 'chat', priority: 5, weight: 5 },
  ],
  budget: { dailyCost: 5 },
  modelIds: [first, second, single],
  strategy: 'normal',
  failover: false,
  modelWeights: { [first]: 3 },
};
const multiAggregate = insertAggregate({
  slug: 'merge-ai-agg',
  name: 'AI 聚合',
  config: multiConfig,
});
const legacyConfig = { modelIds: [first], strategy: 'first', failover: false };
const legacyAggregate = insertAggregate({
  slug: 'merge-ai-legacy',
  name: '旧 AI 聚合',
  config: legacyConfig,
});
const rulesAggregate = insertAggregate({
  slug: 'merge-rules-agg',
  name: '规则聚合',
  kind: 'rules',
  config: { ruleType: 'proxy', resourceIds: [first] },
});

db.prepare('DELETE FROM settings WHERE key = ?').run(AI_BASE_URL_MERGE_MARKER);

test.after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('base URL 规范化：trim/尾斜杠/host 小写；无效不参与', () => {
  assert.equal(normalizeAiBaseUrl(' https://API.Example.com/ '), 'https://api.example.com');
  assert.equal(normalizeAiBaseUrl('https://api.example.com'), 'https://api.example.com');
  assert.equal(normalizeAiBaseUrl('https://api.example.com:443/v1/'), 'https://api.example.com/v1');
  assert.equal(normalizeAiBaseUrl('not a url'), null);
  assert.equal(normalizeAiBaseUrl(''), null);
  assert.equal(normalizeAiBaseUrl('ftp://example.com'), null);
  assert.equal(normalizeAiBaseUrl('https://user:pass@example.com'), null);
});

let clusterId = 0;
let conflictClusterId = 0;

function assertMergeSummary(result) {
  assert.equal(result.failed, undefined, JSON.stringify(result));
  assert.equal(result.skipped, false);
  assert.equal(result.groups, 2);
  assert.equal(result.mergedResources, 5);
  assert.equal(result.clusters, 2);
  assert.equal(result.models, 5);
  assert.equal(result.keysBefore, 5);
  assert.equal(result.keys, 3);
  assert.equal(result.conflicts, 2);
  assert.equal(result.unresolvedConflicts, 0);
  assert.equal(result.aggregatesUpdated, 1);
  assert.equal(result.targetsRemapped, 3);
  assert.equal(result.targetsDeduped, 1);
  assert.equal(
    count('SELECT COUNT(*) AS n FROM settings WHERE key = ?', AI_BASE_URL_MERGE_MARKER),
    1,
  );
}

function mainClusterRow() {
  const cluster = db
    .prepare("SELECT * FROM resources WHERE name = 'AI 集群 · api.example.com'")
    .get();
  assert.ok(cluster, '缺少 api.example.com 集群');
  clusterId = Number(cluster.id);
  return cluster;
}

function assertMainCluster(cluster) {
  assert.equal(cluster.slug, 'api-example-com-ai-2', '集群 slug 冲突后应加后缀');
  assert.equal(cluster.ai_base_url, 'https://api.example.com');
  assert.equal(cluster.kind, 'ai_model');
  assert.equal(cluster.enabled, 1, 'enabled = 组内任一');
  assert.equal(cluster.revision, 1);
  assert.match(cluster.description, /2 个旧 AI 资源/);
  assert.equal(cluster.ai_model_type, 'chat');
  assert.equal(cluster.ai_protocol, 'openai', '镜像取第一条非空');
  assert.equal(cluster.ai_auth, 'auto', '镜像取第一条非空');
  assert.deepEqual(JSON.parse(cluster.ai_capabilities), ['text', 'vision'], 'capabilities union');
  assert.deepEqual(JSON.parse(cluster.ai_type_config), { provider: 'x' });
  assert.deepEqual(JSON.parse(cluster.ai_limits), { rpm: 10 });
  assert.equal(cluster.ai_allow_private, 1, 'allow_private OR');
  assert.equal(cluster.ai_pricing_configured, 1);
  assert.equal(cluster.ai_price_input, 1);
  assert.equal(cluster.ai_price_output, 2);
  assert.equal(cluster.ai_model, 'alias-a', '镜像 = 首启用行首映射');
  assert.deepEqual(JSON.parse(cluster.ai_endpoints), [
    { name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
  assert.equal(cluster.ai_key, 'cipher-a', 'ai_key 镜像第一把密文');
}

function assertKeyNames(keys, label = '') {
  const names = keys.map((row) => row.name);
  assert.equal(new Set(names).size, names.length, `${label}密钥名称应唯一`);
  for (const name of names) {
    assert.ok(name && name.trim(), `${label}密钥名称不得为空`);
    assert.ok(
      name.length <= AI_UPSTREAM_KEY_NAME_MAX,
      `${label}密钥名称不得超过服务端上限 ${AI_UPSTREAM_KEY_NAME_MAX}`,
    );
  }
  assert.ok(!names.includes('密钥 1'), `${label}泛化名称「密钥 1」应被替换`);
}

function assertModelsAndKeys(cluster) {
  const models = JSON.parse(cluster.ai_models);
  assert.equal(models.length, 2);
  const chatRow = models.find((row) => row.model === 'model-shared');
  assert.equal(chatRow.type, 'chat', '合并行必须写显式 type');
  assert.deepEqual(chatRow.mappings, ['alias-a', 'shared', 'alias-b'], 'mappings union 保序');
  assert.equal(chatRow.enabled, true, 'enabled = 任一行');
  assert.deepEqual(chatRow.endpoints, [
    { name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);
  assert.equal(chatRow.pricing.configured, true, 'pricing 优先第一条已配置');
  assert.equal(chatRow.pricing.input, 1);
  const embedRow = models.find((row) => row.model === 'model-embed');
  assert.equal(embedRow.type, 'embedding');
  assert.deepEqual(embedRow.mappings, ['embed']);

  const keys = keyRows(clusterId);
  assert.deepEqual(
    keys.map((row) => [row.name, row.key_cipher, row.sort]),
    [
      ['合并第一', 'cipher-a', 1],
      ['合并第一 · 2', 'cipher-b', 2],
      ['合并第二', 'cipher-c', 3],
    ],
    '泛化名称改用来源资源名，同来源多把加序号；顺序/密文不变',
  );
  assertKeyNames(keys);
  assert.equal(keys[0].enabled, 0, '保留 enabled 语义');
  assert.equal(keys[0].weight, 30, '保留 weight 语义');
}

function assertArchivedResources() {
  assert.equal(resourceRow(first).merged_into, clusterId);
  assert.equal(resourceRow(second).merged_into, clusterId);
  assert.equal(resourceRow(single).merged_into, null, '单资源不动');
  assert.equal(resourceRow(invalidA).merged_into, null, '无效 URL 不合并');
  assert.equal(resourceRow(invalidB).merged_into, null);
  assert.equal(rowCount(first), 1, '旧资源不物理删除');
  assert.ok(findResourceById(first), 'findResourceById 仍可读归档资源');
  assert.equal(resourceRow(first).ai_models, firstModels, '旧资源内容不改写');
}

function assertConflictCluster() {
  const conflictCluster = db
    .prepare("SELECT * FROM resources WHERE name = 'AI 集群 · conflict.example.com'")
    .get();
  conflictClusterId = Number(conflictCluster.id);
  const conflictModels = JSON.parse(conflictCluster.ai_models);
  assert.equal(conflictModels.length, 3);
  assert.deepEqual(conflictModels.find((row) => row.model === 'model-x').mappings, [
    'conflict-name',
    'only-x',
  ]);
  assert.deepEqual(
    conflictModels.find((row) => row.model === 'model-y').mappings,
    ['only-y'],
    '同类型同 mapping 冲突只保留第一处，不改名',
  );
  assert.deepEqual(
    conflictModels.find((row) => row.model === 'model-z').mappings,
    ['only-z'],
    '跨类型同名 mapping 同样保留第一处，不改名',
  );
}

function assertAggregateRemap() {
  const config = configOf(multiAggregate);
  assert.equal(config.mode, 'regular', 'mode 不动');
  assert.deepEqual(config.budget, { dailyCost: 5 }, 'budget 不动');
  assert.deepEqual(config.modelIds, [first, second, single], '旧键保留');
  assert.equal(config.strategy, 'normal');
  assert.equal(config.failover, false);
  assert.deepEqual(config.modelWeights, { [first]: 3 });
  assert.equal(config.targets.length, 3, '同 (resourceId, model, type) 去重');
  assert.deepEqual(config.targets[0], {
    resourceId: clusterId,
    model: 'model-shared',
    type: 'chat',
    priority: 30,
    weight: 8,
  });
  assert.deepEqual(config.targets[1], {
    resourceId: clusterId,
    model: 'model-embed',
    type: 'embedding',
    priority: 10,
    weight: 20,
  });
  assert.deepEqual(config.targets[2], {
    resourceId: single,
    model: 'single-model',
    type: 'chat',
    priority: 5,
    weight: 5,
  });
  assert.deepEqual(configOf(legacyAggregate), legacyConfig, '无 targets 的旧配置不动');
  assert.deepEqual(
    configOf(rulesAggregate),
    { ruleType: 'proxy', resourceIds: [first] },
    '非 AI 聚合不动',
  );
}

function assertListVisibility() {
  const visibleIds = listResourceRows({ withContent: false }).map((row) => Number(row.id));
  for (const id of [first, second, conflictChatA, conflictChatB, conflictEmbed]) {
    assert.ok(!visibleIds.includes(id), `归档资源 ${id} 不应出现在列表`);
  }
  for (const id of [single, invalidA, invalidB, slugGuard, clusterId, conflictClusterId]) {
    assert.ok(visibleIds.includes(id), `可见资源 ${id} 应出现在列表`);
  }
  const aiIds = listResourcesByKind('ai_model').map((row) => Number(row.id));
  assert.ok(!aiIds.includes(first));
  assert.ok(aiIds.includes(clusterId));
  assert.equal(rowCount(clusterId), 1);
}

test('首次合并：1 集群、模型去重、密钥有序池、归档与 targets 重映射', () => {
  const result = runAiBaseUrlMergeMigration({});
  assertMergeSummary(result);
  assertMainCluster(mainClusterRow());
  assertModelsAndKeys(mainClusterRow());
  assertArchivedResources();
  assertConflictCluster();
  assertAggregateRemap();
  assertListVisibility();
});

function rowCount(id) {
  return count('SELECT COUNT(*) AS n FROM resources WHERE id = ?', id);
}

test('二次运行：marker 生效，零变化', () => {
  const snapshot = {
    resources: db
      .prepare('SELECT id, merged_into, ai_models, ai_key, updated_at FROM resources ORDER BY id')
      .all(),
    keys: db
      .prepare('SELECT id, resource_id, name, key_cipher, sort FROM ai_upstream_keys ORDER BY id')
      .all(),
    aggregates: db
      .prepare('SELECT id, revision, config, updated_at FROM aggregates ORDER BY id')
      .all(),
    marker: db.prepare('SELECT value FROM settings WHERE key = ?').get(AI_BASE_URL_MERGE_MARKER)
      .value,
  };
  const second = runAiBaseUrlMergeMigration({});
  assert.deepEqual(second, { skipped: true });
  assert.deepEqual(
    db
      .prepare('SELECT id, merged_into, ai_models, ai_key, updated_at FROM resources ORDER BY id')
      .all(),
    snapshot.resources,
  );
  assert.deepEqual(
    db
      .prepare('SELECT id, resource_id, name, key_cipher, sort FROM ai_upstream_keys ORDER BY id')
      .all(),
    snapshot.keys,
  );
  assert.deepEqual(
    db.prepare('SELECT id, revision, config, updated_at FROM aggregates ORDER BY id').all(),
    snapshot.aggregates,
  );
  assert.equal(
    db.prepare('SELECT value FROM settings WHERE key = ?').get(AI_BASE_URL_MERGE_MARKER).value,
    snapshot.marker,
  );
  assert.equal(count('SELECT COUNT(*) AS n FROM resources'), snapshot.resources.length);
});

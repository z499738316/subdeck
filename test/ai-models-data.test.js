/*
 * AI 多模型 P1a（2026-11-26 契约）：ai_models 的数据层、迁移、版本、审计与统计。
 * 模型=上游名、映射=对外名；行端点/行价格属模型行。
 * 全部使用临时 DATA_DIR 与合成模型名，不联网、不触碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-models-data-'));
process.env.DATA_DIR = dataDir;

const { db, findResourceById, insertResource, listResourceRows, updateResource } =
  await import('../src/db.js');
const { migrateAiModels } = await import('../src/db/migrations/ai-models.js');
const { buildResourceContext, computeStats, normalizeResourceInput } =
  await import('../src/resources.js');
const { decryptSecret, encryptSecret } = await import('../src/infra/crypto.js');
const { resourceCreateAudit, resourceUpdateAudit } = await import('../src/audit-detail.js');
const { diffResourceVersions, recordResourceVersion, restoreResourceVersion, versionPayloadHash } =
  await import('../src/versions.js');
const { previewAggregateConfig } = await import('../src/aggregates.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const CHAT_ENDPOINT = {
  name: 'Chat',
  type: 'openai',
  path: '/v1/chat/completions',
  method: 'POST',
};
const EMBEDDING_ENDPOINT = {
  name: 'Embeddings',
  type: 'embeddings',
  path: '/v1/embeddings',
  method: 'POST',
};
const ANTHROPIC_ENDPOINT = {
  name: 'Anthropic',
  type: 'anthropic',
  path: '/v1/messages',
  method: 'POST',
};
/* 旧数据列里的端点可能没有 name；读取/迁移时按内置短名补齐。 */
const LEGACY_CHAT_ENDPOINT = { type: 'openai', path: '/v1/chat/completions', method: 'POST' };

let seq = 0;

function nextSlug() {
  seq += 1;
  return `ai-models-data-${seq}-${Date.now().toString(36)}`;
}

function normalizedCreate(aiInput = {}) {
  const result = normalizeResourceInput(
    {
      kind: 'ai_model',
      name: `多模型测试 ${seq + 1}`,
      slug: nextSlug(),
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://api.example.test',
        apiKey: 'sk-test',
        ...aiInput,
      },
    },
    null,
  );
  assert.deepEqual(result.errors, [], `创建归一化失败：${result.errors.join('；')}`);
  return result.value;
}

function createAi(aiInput = {}) {
  return insertResource({
    ...normalizedCreate(aiInput),
    aiKeyCipher: encryptSecret('sk-test'),
  });
}

/* 绕过归一化直接插旧式单模型行，再改写 ai_models 模拟升级前数据库。 */
function insertLegacyResource(model, aiModels = null) {
  const resource = insertResource({
    slug: nextSlug(),
    name: `旧资源 ${model || 'empty'}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    enabled: true,
    aiKeyCipher: '',
    ai: {
      protocol: 'anthropic',
      endpoints: [LEGACY_CHAT_ENDPOINT],
      baseUrl: 'https://api.example.test',
      model,
      modelType: 'chat',
      capabilities: [],
      typeConfig: {},
      limits: {},
      auth: 'auto',
      thinkingPolicy: 'auto',
      pricing: { mode: 'usage' },
    },
  });
  if (aiModels !== null) setAiModelsColumn(resource.id, aiModels);
  return resource;
}

function setAiModelsColumn(id, value) {
  db.prepare('UPDATE resources SET ai_models = ? WHERE id = ?').run(value, Number(id));
}

function aiModelsColumn(id) {
  return db.prepare('SELECT ai_models FROM resources WHERE id = ?').get(Number(id)).ai_models;
}

function aiEndpointsColumn(id) {
  return db.prepare('SELECT ai_endpoints FROM resources WHERE id = ?').get(Number(id)).ai_endpoints;
}

function setAiEndpointsColumn(id, value) {
  db.prepare('UPDATE resources SET ai_endpoints = ? WHERE id = ?').run(value, Number(id));
}

function dumpAiModels() {
  return db
    .prepare('SELECT id, ai_models FROM resources ORDER BY id ASC')
    .all()
    .map((row) => ({ id: Number(row.id), ai_models: row.ai_models }));
}

/* 旧行：model=旧对外名、upstream=上游名，带旧 capabilities/typeConfig。 */
function legacyRow(overrides = {}) {
  return {
    model: 'legacy-logical',
    upstream: 'upstream-real',
    enabled: true,
    type: '',
    capabilities: ['text'],
    typeConfig: { provider: 'openai' },
    ...overrides,
  };
}

test('迁移：旧单模型回填 model/mappings，复制端点补 name，重算镜像且幂等', () => {
  const legacy = insertLegacyResource('legacy-m1');
  setAiModelsColumn(legacy.id, '[]');

  const ownEndpoints = [{ type: 'openai', path: '/v1/own-chat', method: 'GET' }];
  const existing = insertLegacyResource('existing-m2');
  setAiModelsColumn(
    existing.id,
    JSON.stringify([
      {
        model: 'keep-model',
        upstream: 'keep-up',
        enabled: false,
        type: 'embedding',
        capabilities: ['text'],
        typeConfig: { dimensions: 8 },
        endpoints: ownEndpoints,
      },
    ]),
  );

  migrateAiModels();

  assert.deepEqual(JSON.parse(aiModelsColumn(legacy.id)), [
    {
      model: 'legacy-m1',
      mappings: ['legacy-m1'],
      enabled: true,
      type: '',
      endpoints: [CHAT_ENDPOINT],
    },
  ]);
  assert.equal(
    aiEndpointsColumn(legacy.id),
    JSON.stringify([CHAT_ENDPOINT]),
    '镜像按首启用行端点重算并补 name',
  );
  const existingRows = JSON.parse(aiModelsColumn(existing.id));
  assert.deepEqual(existingRows, [
    {
      model: 'keep-up',
      mappings: ['keep-model'],
      enabled: false,
      type: 'embedding',
      endpoints: [{ name: 'Chat', type: 'openai', path: '/v1/own-chat', method: 'GET' }],
    },
  ]);
  assert.equal(Object.hasOwn(existingRows[0], 'upstream'), false);
  assert.equal(Object.hasOwn(existingRows[0], 'capabilities'), false);
  assert.equal(Object.hasOwn(existingRows[0], 'typeConfig'), false);

  const afterFirst = dumpAiModels();
  migrateAiModels();
  assert.deepEqual(dumpAiModels(), afterFirst, '重复启动幂等');
});

test('迁移：资源级 configured=true 价格复制到被转换行，行内覆盖保留', () => {
  const resource = insertLegacyResource('pricing-legacy');
  setAiModelsColumn(
    resource.id,
    JSON.stringify([
      legacyRow({ model: 'row-a' }),
      legacyRow({
        model: 'row-b',
        upstream: 'row-b-up',
        pricing: { configured: true, mode: 'per_request', request: 9 },
      }),
      { model: 'row-c', mappings: ['row-c'], enabled: true, type: '', endpoints: [] },
    ]),
  );
  db.prepare(
    `UPDATE resources SET ai_pricing_configured = 1, ai_billing_mode = 'usage',
       ai_price_input = 1.5, ai_price_output = 6, ai_multiplier = 2 WHERE id = ?`,
  ).run(resource.id);

  migrateAiModels();

  const rows = JSON.parse(aiModelsColumn(resource.id));
  assert.equal(rows[0].pricing.configured, true);
  assert.equal(rows[0].pricing.input, 1.5);
  assert.equal(rows[0].pricing.output, 6);
  assert.equal(rows[0].pricing.multiplier, 2);
  assert.equal(rows[1].pricing.configured, true);
  assert.equal(rows[1].pricing.request, 9, '行内覆盖保留');
  assert.equal(Object.hasOwn(rows[2], 'pricing'), false, '新格式行不复制资源级价格');
  assert.equal(rows[0].model, 'upstream-real');
  assert.deepEqual(rows[0].mappings, ['row-a']);
});

test('迁移：损坏 ai_models/ai_endpoints 不动、不阻塞，ai_model 为空保持原值', () => {
  const corruptEndpoints = insertLegacyResource('corrupt-ep-m3');
  setAiModelsColumn(corruptEndpoints.id, '[]');
  setAiEndpointsColumn(corruptEndpoints.id, '{broken');

  const corrupt = insertLegacyResource('corrupt-m4');
  setAiModelsColumn(corrupt.id, '{broken');

  const emptyModel = insertLegacyResource('');
  const emptyBefore = aiModelsColumn(emptyModel.id);

  migrateAiModels();

  assert.deepEqual(JSON.parse(aiModelsColumn(corruptEndpoints.id)), [
    { model: 'corrupt-ep-m3', mappings: ['corrupt-ep-m3'], enabled: true, type: '', endpoints: [] },
  ]);
  assert.equal(aiModelsColumn(corrupt.id), '{broken', '损坏 ai_models 不动，读取层回退');
  assert.equal(aiModelsColumn(emptyModel.id), emptyBefore, 'ai_model 为空的行保持原值');
});

test('迁移：旧库只有 ai_model + ai_endpoints，迁移两次后首行端点含 name', () => {
  const customEndpoints = [
    { type: 'openai', path: '/custom/chat', method: 'POST' },
    { type: 'openai-response', path: '/custom/responses', method: 'POST' },
  ];
  const legacy = insertLegacyResource('legacy-twice');
  setAiModelsColumn(legacy.id, '[]');
  setAiEndpointsColumn(legacy.id, JSON.stringify(customEndpoints));

  migrateAiModels();
  const expectedEndpoints = [
    { name: 'Chat', type: 'openai', path: '/custom/chat', method: 'POST' },
    { name: 'Responses', type: 'openai-response', path: '/custom/responses', method: 'POST' },
  ];
  const firstRun = JSON.parse(aiModelsColumn(legacy.id));
  assert.deepEqual(firstRun, [
    {
      model: 'legacy-twice',
      mappings: ['legacy-twice'],
      enabled: true,
      type: '',
      endpoints: expectedEndpoints,
    },
  ]);
  assert.deepEqual(JSON.parse(aiEndpointsColumn(legacy.id)), expectedEndpoints);

  migrateAiModels();
  assert.deepEqual(JSON.parse(aiModelsColumn(legacy.id)), firstRun, '二次启动不重复/不丢失');
  assert.deepEqual(JSON.parse(aiEndpointsColumn(legacy.id)), expectedEndpoints);
});

test('读取：ai_models 原始值优先（上游名/映射/行端点/行价），镜像取首启用首映射', () => {
  const created = createAi({
    models: [
      {
        model: 'up-a',
        mappings: ['alias-a1', 'alias-a2'],
        enabled: false,
        type: 'embedding',
        endpoints: [EMBEDDING_ENDPOINT],
        pricing: { mode: 'usage', configured: true, input: 0.1 },
      },
      { model: 'up-b', mappings: ['alias-b'], enabled: true },
    ],
  });
  const read = findResourceById(created.id);
  assert.deepEqual(read.ai.models, [
    {
      model: 'up-a',
      mappings: ['alias-a1', 'alias-a2'],
      enabled: false,
      type: 'embedding',
      endpoints: [EMBEDDING_ENDPOINT],
      pricing: {
        mode: 'usage',
        unit: 'tokens',
        unitSize: 1000000,
        unitPrice: 0,
        input: 0.1,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
        request: 0,
        multiplier: 1,
        configured: true,
        expression: '',
      },
    },
    {
      model: 'up-b',
      mappings: ['alias-b'],
      enabled: true,
      type: '',
      endpoints: [ANTHROPIC_ENDPOINT],
    },
  ]);
  assert.equal(read.ai.model, 'alias-b', 'ai_model 镜像首个启用条目的首个映射');
  assert.equal(read.ai.modelType, 'chat', '资源级类型读取口径不变');
  assert.equal(read.ai.mappings, undefined, '不新增资源级联字段');
});

test('读取：空/损坏 ai_models 回退 ai_model 单条；两者皆空为空数组', () => {
  const created = createAi({
    model: 'legacy-model',
    models: [{ model: 'up-b', mappings: ['alias-b'], enabled: true }],
    endpoints: [CHAT_ENDPOINT],
  });

  setAiModelsColumn(created.id, '[]');
  const fallback = findResourceById(created.id);
  assert.deepEqual(
    fallback.ai.models.map((entry) => entry.model),
    ['alias-b'],
    '空列表回退 ai_model 单条（镜像值是映射名）',
  );
  assert.deepEqual(fallback.ai.models[0], {
    model: 'alias-b',
    mappings: ['alias-b'],
    enabled: true,
    type: '',
    endpoints: [],
  });

  setAiModelsColumn(created.id, '{broken');
  assert.deepEqual(
    findResourceById(created.id).ai.models.map((entry) => entry.model),
    ['alias-b'],
  );

  db.prepare('UPDATE resources SET ai_model = ?, ai_models = ? WHERE id = ?').run(
    '',
    '[]',
    created.id,
  );
  assert.deepEqual(findResourceById(created.id).ai.models, []);
});

test('写入：insert/update 落 ai_models 并同步 ai_model 镜像；toggle 保留旧列', () => {
  const created = createAi({
    models: [
      { model: 'first-up', mappings: ['first-alias'], enabled: false },
      { model: 'second-up', mappings: ['second-alias-a', 'second-alias-b'], enabled: true },
    ],
  });
  assert.equal(created.ai.model, 'second-alias-a');
  assert.deepEqual(
    created.ai.models.map((entry) => entry.model),
    ['first-up', 'second-up'],
  );
  assert.ok(aiModelsColumn(created.id).includes('"second-alias-b"'));

  const updatedInput = normalizeResourceInput(
    {
      name: created.name,
      ai: {
        models: [
          { model: 'first-up', mappings: ['first-alias'], enabled: true },
          { model: 'second-up', mappings: ['second-alias-a', 'second-alias-b'], enabled: true },
          { model: 'third-up', mappings: ['third-alias'], type: 'embedding' },
        ],
      },
    },
    created,
  );
  assert.deepEqual(updatedInput.errors, []);
  const updated = updateResource(created.id, updatedInput.value);
  assert.deepEqual(
    updated.ai.models.map((entry) => entry.model),
    ['first-up', 'second-up', 'third-up'],
  );
  assert.equal(updated.ai.model, 'first-alias', 'ai_model 同步首个启用条目的首个映射');
  assert.equal(aiModelsColumn(created.id).includes('"third-up"'), true);

  const toggleInput = normalizeResourceInput({ enabled: false }, updated);
  assert.deepEqual(toggleInput.errors, []);
  const toggled = updateResource(created.id, toggleInput.value);
  assert.deepEqual(
    toggled.ai.models.map((entry) => entry.model),
    ['first-up', 'second-up', 'third-up'],
    'toggle 不提交 models 时保留旧列',
  );
  assert.equal(toggled.enabled, false);
});

test('保存：行端点写入 ai_models，ai_endpoints 镜像首个启用行；toggle 保留行端点', () => {
  const firstEndpoint = {
    name: 'Anthropic',
    type: 'anthropic',
    path: '/custom/first',
    method: 'POST',
  };
  const secondEndpoint = { name: 'Chat', type: 'openai', path: '/custom/second', method: 'GET' };
  const created = createAi({
    models: [
      { model: 'mirror-a', mappings: ['mirror-a'], enabled: false, endpoints: [firstEndpoint] },
      { model: 'mirror-b', mappings: ['mirror-b'], enabled: true, endpoints: [secondEndpoint] },
    ],
  });
  const rows = JSON.parse(aiModelsColumn(created.id));
  assert.deepEqual(rows[0].endpoints, [firstEndpoint]);
  assert.deepEqual(rows[1].endpoints, [secondEndpoint]);
  assert.deepEqual(JSON.parse(aiEndpointsColumn(created.id)), [secondEndpoint], '镜像取首个启用行');
  assert.equal(created.ai.model, 'mirror-b');
  assert.equal(created.ai.protocol, 'openai', 'ai_protocol 由镜像端点派生');

  const toggleInput = normalizeResourceInput({ enabled: false }, created);
  assert.deepEqual(toggleInput.errors, []);
  const toggled = updateResource(created.id, toggleInput.value);
  assert.deepEqual(
    JSON.parse(aiModelsColumn(toggled.id)).map((row) => row.endpoints),
    [[firstEndpoint], [secondEndpoint]],
    '未提交 models 的 toggle 保留原行端点',
  );
  assert.deepEqual(JSON.parse(aiEndpointsColumn(toggled.id)), [secondEndpoint]);
});

test('单模型资源保存与读取等价：旧 ai.model 字段口径不变', () => {
  const created = createAi({
    model: 'solo-model',
    modelType: 'embedding',
    endpoints: [EMBEDDING_ENDPOINT],
    capabilities: ['text'],
    typeConfig: { dimensions: 8 },
    pricing: { mode: 'per_unit', unit: 'tokens', unitSize: 1000, unitPrice: 0.5, configured: true },
  });
  const read = findResourceById(created.id);
  assert.equal(read.ai.model, 'solo-model');
  assert.equal(read.ai.modelType, 'embedding');
  // 新保存不写资源级能力/typeConfig（旧值只在编辑既有资源时保留）。
  assert.deepEqual(read.ai.capabilities, []);
  assert.deepEqual(read.ai.typeConfig, {});
  assert.equal(read.ai.pricing.unit, 'tokens');
  assert.equal(read.ai.pricing.unitSize, 1000);
  assert.equal(read.ai.pricing.unitPrice, 0.5);
  assert.deepEqual(read.ai.models, [
    {
      model: 'solo-model',
      mappings: ['solo-model'],
      enabled: true,
      type: '',
      endpoints: [EMBEDDING_ENDPOINT],
    },
  ]);
});

test('统计/上下文/列表列：模型数与映射名，端点类型取所有行并集', () => {
  const created = createAi({
    models: [
      { model: 'up-a', mappings: ['alias-a'] },
      { model: 'up-b', mappings: ['alias-b1', 'alias-b2'] },
    ],
  });
  const stats = computeStats(created);
  assert.equal(stats.entries, 2, 'entries = 模型数（含停用）');
  assert.equal(stats.model, 'alias-a');
  assert.deepEqual(stats.endpointTypes, ['anthropic'], '同类型多行并集去重');

  const context = buildResourceContext(created);
  assert.ok(context.includes('模型：up-a → alias-a、up-b → alias-b1/alias-b2（共 2 个）'), context);

  const multiType = createAi({
    models: [
      {
        model: 'union-chat',
        mappings: ['union-chat'],
        endpoints: [{ type: 'openai', path: '/union/chat', method: 'POST' }],
      },
      {
        model: 'union-embedding',
        mappings: ['union-embedding'],
        type: 'embedding',
        endpoints: [EMBEDDING_ENDPOINT],
      },
    ],
  });
  const multiStats = computeStats(multiType);
  assert.deepEqual(multiStats.endpointTypes, ['openai', 'embeddings'], '多类型资源不丢类型');
  const multiContext = buildResourceContext(multiType);
  assert.ok(multiContext.includes('OpenAI Chat Completions'), multiContext);
  assert.ok(multiContext.includes('OpenAI Embeddings'), multiContext);

  const empty = insertLegacyResource('');
  setAiModelsColumn(empty.id, '[]');
  assert.equal(computeStats(findResourceById(empty.id)).entries, 0);

  const single = createAi({ model: 'solo' });
  assert.ok(buildResourceContext(single).includes('模型：solo'));
  const row = listResourceRows({ withContent: false }).find((item) => item.id === created.id);
  assert.ok(String(row.ai_models).includes('"up-a"'), '列表接口必须带 ai_models');
});

test('复制：沿用 ai.models 与首个启用镜像', () => {
  const created = createAi({
    models: [
      { model: 'copy-a', mappings: ['copy-alias-a'] },
      { model: 'copy-b', mappings: ['copy-alias-b'], enabled: false },
    ],
  });
  const duplicated = insertResource({
    ...created,
    slug: nextSlug(),
    name: `${created.name} 副本`,
    aiKeyCipher: '',
  });
  assert.deepEqual(
    duplicated.ai.models.map((entry) => entry.model),
    ['copy-a', 'copy-b'],
  );
  assert.deepEqual(
    duplicated.ai.models.map((entry) => entry.mappings),
    [['copy-alias-a'], ['copy-alias-b']],
  );
  assert.equal(duplicated.ai.model, 'copy-alias-a');
});

function assertVersionPayloadModels(v1) {
  const row = db
    .prepare('SELECT payload_encrypted FROM resource_versions WHERE id = ?')
    .get(Number(v1.version.id));
  const payload = JSON.parse(decryptSecret(row.payload_encrypted));
  assert.deepEqual(payload.ai.models, [
    {
      model: 'up-v-a',
      mappings: ['v-a'],
      enabled: true,
      type: '',
      endpoints: [ANTHROPIC_ENDPOINT],
    },
    {
      model: 'up-v-b',
      mappings: ['v-b'],
      enabled: false,
      type: '',
      endpoints: [ANTHROPIC_ENDPOINT],
    },
  ]);
  assert.equal(payload.ai.model, 'v-a');
}

test('版本：快照含 models，多模型 diff 展示映射摘要，恢复写回列表', () => {
  const created = createAi({
    models: [
      { model: 'up-v-a', mappings: ['v-a'] },
      { model: 'up-v-b', mappings: ['v-b'], enabled: false },
    ],
  });
  const v1 = recordResourceVersion(created, { source: 'manual', actor: 'tester' });
  assert.equal(v1.created, true);
  assertVersionPayloadModels(v1);

  const changeInput = normalizeResourceInput(
    {
      name: created.name,
      ai: {
        models: [
          { model: 'up-v-a', mappings: ['v-a'] },
          { model: 'up-v-b', mappings: ['v-b'], enabled: false },
          { model: 'up-v-c', mappings: ['v-c'] },
        ],
      },
    },
    created,
  );
  assert.deepEqual(changeInput.errors, []);
  const changed = updateResource(created.id, changeInput.value);
  const v2 = recordResourceVersion(changed, {
    source: 'manual',
    actor: 'tester',
    previousResource: created,
  });
  assert.equal(v2.created, true);
  const diff = diffResourceVersions(created.id, v1.version.id, v2.version.id);
  const modelsField = diff.fields.find((field) => field.key === 'models');
  assert.ok(modelsField, '多模型变化必须出现在版本 diff');
  assert.equal(modelsField.label, '模型列表');
  assert.ok(String(modelsField.oldValue).includes('2 个'));
  assert.ok(String(modelsField.newValue).includes('3 个'));
  assert.ok(String(modelsField.newValue).includes('up-v-c → v-c'));

  const beforeRestore = findResourceById(created.id);
  const restored = restoreResourceVersion(created.id, v1.version.id, {
    revision: beforeRestore.revision,
    actor: 'tester',
  });
  assert.equal(restored.version.restoredFromVersionNo, 1);
  const afterRestore = findResourceById(created.id);
  assert.deepEqual(
    afterRestore.ai.models.map((entry) => entry.model),
    ['up-v-a', 'up-v-b'],
  );
  assert.equal(afterRestore.ai.model, 'v-a');
});

test('版本：快照保存原始行端点，恢复新快照行端点不丢、镜像按首启用行重算', () => {
  const endpointA = { name: 'Anthropic', type: 'anthropic', path: '/replay/a', method: 'POST' };
  const endpointB = { name: 'Chat', type: 'openai', path: '/replay/b', method: 'GET' };
  const created = createAi({
    models: [
      { model: 'replay-a', mappings: ['replay-a'], enabled: true, endpoints: [endpointA] },
      { model: 'replay-b', mappings: ['replay-b'], enabled: false, endpoints: [endpointB] },
    ],
  });
  const v1 = recordResourceVersion(created, { source: 'manual', actor: 'tester' });
  const payloadRow = db
    .prepare('SELECT payload_encrypted FROM resource_versions WHERE id = ?')
    .get(Number(v1.version.id));
  const payload = JSON.parse(decryptSecret(payloadRow.payload_encrypted));
  assert.deepEqual(
    payload.ai.models.map((entry) => entry.endpoints),
    [[endpointA], [endpointB]],
    '快照保存原始行端点',
  );
  assert.deepEqual(JSON.parse(aiEndpointsColumn(created.id)), [endpointA]);

  const changeInput = normalizeResourceInput(
    {
      name: created.name,
      ai: {
        models: [
          { model: 'replay-a', mappings: ['replay-a'], enabled: false, endpoints: [endpointA] },
          { model: 'replay-b', mappings: ['replay-b'], enabled: true, endpoints: [endpointB] },
        ],
      },
    },
    created,
  );
  assert.deepEqual(changeInput.errors, []);
  const changed = updateResource(created.id, changeInput.value);
  assert.deepEqual(JSON.parse(aiEndpointsColumn(changed.id)), [endpointB], '镜像跟随首启用行');
  recordResourceVersion(changed, {
    source: 'manual',
    actor: 'tester',
    previousResource: created,
  });

  const beforeRestore = findResourceById(created.id);
  restoreResourceVersion(created.id, v1.version.id, {
    revision: beforeRestore.revision,
    actor: 'tester',
  });
  const afterRestore = findResourceById(created.id);
  assert.deepEqual(
    afterRestore.ai.models.map((entry) => entry.endpoints),
    [[endpointA], [endpointB]],
    '恢复新快照行端点不丢',
  );
  assert.deepEqual(
    JSON.parse(aiEndpointsColumn(created.id)),
    [endpointA],
    '镜像按恢复后的首启用行重算',
  );
  assert.equal(afterRestore.ai.protocol, 'anthropic');
});

/* 构造 AI 多模型上线前的版本快照：ai 里没有 models，只有单模型 model。 */
function legacySnapshotPayload(model = 'legacy-snap', overrides = {}) {
  return {
    v: 1,
    kind: 'ai_model',
    ai: {
      protocol: 'anthropic',
      endpoints: [LEGACY_CHAT_ENDPOINT],
      modelType: 'chat',
      capabilities: [],
      typeConfig: {},
      limits: {},
      baseUrl: 'https://api.example.test',
      model,
      auth: 'auto',
      thinkingPolicy: 'auto',
      allowPrivate: false,
      pricing: {
        mode: 'usage',
        expression: '',
        input: 0,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
        request: 0,
        multiplier: 1,
        configured: false,
      },
      ...overrides,
    },
  };
}

function insertLegacyVersion(resourceId, payload) {
  return Number(
    db
      .prepare(
        `INSERT INTO resource_versions
        (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        resourceId,
        99,
        new Date().toISOString(),
        'tester',
        'manual',
        1,
        versionPayloadHash(payload),
        '{}',
        null,
        1,
        null,
        encryptSecret(JSON.stringify(payload)),
      ).lastInsertRowid,
  );
}

test('版本恢复：旧快照（无 models）生成单条单映射并物化端点，不残留当前多模型', () => {
  const created = createAi({
    models: [
      { model: 'current-a', mappings: ['current-a'] },
      { model: 'current-b', mappings: ['current-b'] },
    ],
  });
  const current = findResourceById(created.id);
  const versionId = insertLegacyVersion(created.id, legacySnapshotPayload());
  const result = restoreResourceVersion(created.id, versionId, {
    revision: current.revision,
    actor: 'tester',
  });
  assert.equal(result.version.restoredFromVersionNo, 99);
  const after = findResourceById(created.id);
  assert.deepEqual(
    after.ai.models.map((entry) => entry.model),
    ['legacy-snap'],
    '旧快照恢复为快照 model 单条',
  );
  assert.deepEqual(after.ai.models[0].mappings, ['legacy-snap']);
  assert.equal(after.ai.model, 'legacy-snap');
  assert.equal(after.ai.models[0].type, '');
  assert.deepEqual(
    after.ai.models[0].endpoints.map((item) => [item.type, item.path, item.method]),
    [['openai', '/v1/chat/completions', 'POST']],
    '行端点按资源级兼容子集回退',
  );
  assert.equal(after.ai.protocol, 'openai', 'ai_protocol 由镜像端点派生');

  const aiModels = JSON.parse(aiModelsColumn(created.id));
  assert.equal(
    aiModels.some((entry) => entry.model.startsWith('current-')),
    false,
    '不残留当前多模型',
  );
  assert.deepEqual(
    JSON.parse(aiEndpointsColumn(created.id)).map((item) => item.type),
    ['openai'],
    '镜像=首启用行端点',
  );

  const typed = createAi({ models: [{ model: 'typed-current', mappings: ['typed-current'] }] });
  const typedCurrent = findResourceById(typed.id);
  const typedVersion = insertLegacyVersion(
    typed.id,
    legacySnapshotPayload('legacy-tts', { modelType: 'tts', protocol: 'anthropic' }),
  );
  restoreResourceVersion(typed.id, typedVersion, {
    revision: typedCurrent.revision,
    actor: 'tester',
  });
  const typedAfter = findResourceById(typed.id);
  assert.deepEqual(typedAfter.ai.models[0].endpoints, [
    { name: 'Speech', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
  ]);
});

test('版本恢复：旧快照含 upstream/capabilities/typeConfig 时按迁移规则转换', () => {
  const created = createAi({
    models: [{ model: 'current-up', mappings: ['current-alias'] }],
  });
  const current = findResourceById(created.id);
  const payload = legacySnapshotPayload('legacy-snap', {
    models: [
      {
        model: 'legacy-logical',
        upstream: 'legacy-upstream',
        enabled: true,
        type: 'chat',
        capabilities: ['text'],
        typeConfig: { provider: 'openai' },
        endpoints: [LEGACY_CHAT_ENDPOINT],
      },
    ],
    pricing: {
      mode: 'per_request',
      expression: '',
      input: 0,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0.02,
      multiplier: 1,
      configured: true,
    },
  });
  const versionId = insertLegacyVersion(created.id, payload);
  restoreResourceVersion(created.id, versionId, {
    revision: current.revision,
    actor: 'tester',
  });
  const after = findResourceById(created.id);
  assert.equal(after.ai.models.length, 1);
  assert.equal(after.ai.models[0].model, 'legacy-upstream');
  assert.deepEqual(after.ai.models[0].mappings, ['legacy-logical']);
  assert.equal(Object.hasOwn(after.ai.models[0], 'upstream'), false);
  assert.equal(Object.hasOwn(after.ai.models[0], 'capabilities'), false);
  assert.equal(Object.hasOwn(after.ai.models[0], 'typeConfig'), false);
  assert.equal(after.ai.models[0].pricing.configured, true);
  assert.equal(after.ai.models[0].pricing.request, 0.02);
  assert.equal(after.ai.model, 'legacy-logical', '镜像取首映射');
});

test('版本恢复：旧快照资源级配置价复制到无行价的行', () => {
  const created = createAi({ models: [{ model: 'price-current', mappings: ['price-current'] }] });
  const current = findResourceById(created.id);
  const payload = legacySnapshotPayload('priced-legacy', {
    pricing: {
      mode: 'usage',
      expression: '',
      input: 3,
      output: 4,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0,
      multiplier: 1,
      configured: true,
    },
  });
  const versionId = insertLegacyVersion(created.id, payload);
  restoreResourceVersion(created.id, versionId, { revision: current.revision, actor: 'tester' });
  const after = findResourceById(created.id);
  assert.equal(after.ai.models[0].pricing.configured, true);
  assert.equal(after.ai.models[0].pricing.input, 3);
  assert.equal(after.ai.models[0].pricing.output, 4);
});

test('审计：多模型展示上游名→映射摘要；单行多映射也展示；不含密钥', () => {
  const created = createAi({
    models: [
      { model: 'up-audit-a', mappings: ['audit-a'], endpoints: [ANTHROPIC_ENDPOINT] },
      { model: 'up-audit-b', mappings: ['audit-b1', 'audit-b2'] },
    ],
  });
  const createDetail = resourceCreateAudit(created);
  const createText = JSON.stringify(createDetail);
  assert.ok(createText.includes('模型列表'), createText);
  assert.ok(createText.includes('up-audit-a → audit-a'), createText);
  assert.ok(createText.includes('up-audit-b → audit-b1/audit-b2'), createText);
  assert.equal(createText.includes('sk-test'), false);

  const before = findResourceById(created.id);
  const after = {
    ...before,
    ai: {
      ...before.ai,
      models: [
        ...before.ai.models,
        { model: 'up-audit-c', mappings: ['audit-c'], enabled: true, type: '', endpoints: [] },
      ],
      model: 'audit-a',
    },
  };
  const updateDetail = resourceUpdateAudit(before, after);
  const modelsChange = updateDetail.changes.find((change) => change.field === 'ai.models');
  assert.ok(modelsChange, '多模型变化出现在审计');
  assert.equal(modelsChange.label, '模型列表');
  assert.ok(String(modelsChange.to).includes('3 个'));

  // 单行多映射变化也必须展示模型列表（不再按“只有一行”抑制）。
  const singleBefore = createAi({ models: [{ model: 'solo-up', mappings: ['solo-a'] }] });
  const singleAfter = {
    ...singleBefore,
    ai: {
      ...singleBefore.ai,
      models: [{ ...singleBefore.ai.models[0], mappings: ['solo-a', 'solo-b'] }],
      model: 'solo-a',
    },
  };
  const singleDetail = resourceUpdateAudit(singleBefore, singleAfter);
  const singleModels = singleDetail.changes.find((change) => change.field === 'ai.models');
  assert.ok(singleModels, '单行多映射变化也展示模型列表');
  assert.ok(String(singleModels.to).includes('solo-a/solo-b'));
});

test('版本：单模型上游名/映射变化展示模型列表，改名不再被抑制', () => {
  const created = createAi({
    model: 'solo-v',
    models: [{ model: 'solo-v', mappings: ['solo-v'] }],
  });
  const v1 = recordResourceVersion(created, { source: 'manual', actor: 'tester' });
  const upstreamInput = normalizeResourceInput(
    {
      name: created.name,
      ai: { models: [{ model: 'solo-up', mappings: ['solo-v'] }] },
    },
    created,
  );
  assert.deepEqual(upstreamInput.errors, []);
  const withUpstream = updateResource(created.id, upstreamInput.value);
  const v2 = recordResourceVersion(withUpstream, {
    source: 'manual',
    actor: 'tester',
    previousResource: created,
  });
  const diff = diffResourceVersions(created.id, v1.version.id, v2.version.id);
  const modelsField = diff.fields.find((field) => field.key === 'models');
  assert.ok(modelsField, '单模型上游名变化必须出现在版本 diff');
  assert.ok(String(modelsField.newValue).includes('solo-up → solo-v'));

  const renameInput = normalizeResourceInput(
    {
      name: created.name,
      ai: { models: [{ model: 'solo-v2', mappings: ['solo-v2'], enabled: true }] },
    },
    withUpstream,
  );
  assert.deepEqual(renameInput.errors, []);
  const renamed = updateResource(created.id, renameInput.value);
  const v3 = recordResourceVersion(renamed, {
    source: 'manual',
    actor: 'tester',
    previousResource: withUpstream,
  });
  const renameDiff = diffResourceVersions(created.id, v2.version.id, v3.version.id);
  assert.ok(
    renameDiff.fields.some((field) => field.key === 'models'),
    'model 已是上游名，改名必须展示模型列表 diff',
  );
  assert.ok(renameDiff.fields.some((field) => field.key === 'model'));
});

test('审计：端点类型为所有行并集，不出现 [object Object]；模型摘要附端点类型', () => {
  const created = createAi({
    models: [
      {
        model: 'audit-union-chat',
        mappings: ['audit-union-chat'],
        endpoints: [{ type: 'openai', path: '/union/chat', method: 'POST' }],
      },
      {
        model: 'audit-union-emb',
        mappings: ['audit-union-emb'],
        type: 'embedding',
        endpoints: [EMBEDDING_ENDPOINT],
      },
    ],
  });
  const detail = resourceCreateAudit(created);
  const endpointsChange = detail.changes.find((change) => change.field === 'ai.endpoints');
  assert.deepEqual(endpointsChange.to, ['openai', 'embeddings'], '顶层端点类型为所有行并集');
  assert.equal(JSON.stringify(detail).includes('[object Object]'), false);
  const modelsChange = detail.changes.find((change) => change.field === 'ai.models');
  assert.ok(modelsChange, '多模型摘要');
  assert.ok(
    String(modelsChange.to).includes('audit-union-chat → audit-union-chat（Chat）'),
    String(modelsChange.to),
  );
  assert.ok(String(modelsChange.to).includes('audit-union-emb → audit-union-emb（Embeddings）'));

  const singleBefore = createAi({
    models: [
      {
        model: 'single-ep',
        mappings: ['single-ep'],
        endpoints: [{ type: 'anthropic', path: '/single/a', method: 'POST' }],
      },
    ],
  });
  const singleAfter = {
    ...singleBefore,
    ai: {
      ...singleBefore.ai,
      models: [
        {
          ...singleBefore.ai.models[0],
          endpoints: [{ type: 'openai', path: '/single/b', method: 'POST' }],
        },
      ],
    },
  };
  const singleDetail = resourceUpdateAudit(singleBefore, singleAfter);
  const singleEndpoints = singleDetail.changes.find((change) => change.field === 'ai.endpoints');
  assert.deepEqual(singleEndpoints.from, ['anthropic']);
  assert.deepEqual(singleEndpoints.to, ['openai']);
  const singleModels = singleDetail.changes.find((change) => change.field === 'ai.models');
  assert.ok(singleModels, '单行端点类型变化通过模型列表摘要展示');
});

test('聚合预览：endpointTypes 从所有行端点并集派生，模型名取映射', async () => {
  const created = createAi({
    models: [
      {
        model: 'up-preview-chat',
        mappings: ['preview-chat'],
        endpoints: [{ type: 'openai', path: '/preview/chat', method: 'POST' }],
      },
      {
        model: 'up-preview-emb',
        mappings: ['preview-emb'],
        type: 'embedding',
        endpoints: [EMBEDDING_ENDPOINT],
      },
    ],
  });
  const preview = await previewAggregateConfig(
    {
      name: '预览目标端点',
      slug: `preview-union-${Date.now().toString(36)}`,
      kind: 'ai',
      accessToken: 'preview-token-123456',
      config: {
        mode: 'primary_backup',
        targets: [
          {
            resourceId: created.id,
            model: 'up-preview-chat',
            type: 'chat',
            priority: 10,
            weight: 10,
          },
          {
            resourceId: created.id,
            model: 'up-preview-emb',
            type: 'embedding',
            priority: 10,
            weight: 10,
          },
        ],
        scene: 'all',
      },
    },
    'https://deck.example',
  );
  assert.equal(preview.kind, 'ai');
  const content = JSON.parse(preview.content);
  assert.equal(content.targets.length, 2);
  const chatTarget = content.targets.find((item) => item.type === 'chat');
  const embedTarget = content.targets.find((item) => item.type === 'embedding');
  assert.deepEqual(chatTarget.endpointTypes, ['openai']);
  assert.deepEqual(embedTarget.endpointTypes, ['embeddings']);
  assert.deepEqual(chatTarget.mappings, ['preview-chat']);
  assert.deepEqual(embedTarget.mappings, ['preview-emb']);
  assert.equal(Object.hasOwn(content, 'models'), false);
});

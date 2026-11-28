import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-audit-detail-test-'));
process.env.DATA_DIR = dataDir;

const {
  AUDIT_DETAIL_MAX,
  aggregateCreateAudit,
  aggregateDeleteAudit,
  aggregateToggleAudit,
  aggregateUpdateAudit,
  buildAuditDetail,
  credentialsUpdateAudit,
  maskHostList,
  maskUrl,
  notificationCreateAudit,
  notificationDeleteAudit,
  notificationToggleAudit,
  notificationUpdateAudit,
  resourceCreateAudit,
  resourceDeleteAudit,
  resourceDuplicateAudit,
  resourceImportAudit,
  resourceRestoreAudit,
  resourceSyncAudit,
  resourceUpdateAudit,
  settingsUpdateAudit,
  subscriptionCreateAudit,
  subscriptionDeleteAudit,
  subscriptionToggleAudit,
  subscriptionUpdateAudit,
} = await import('../src/audit-detail.js');
const { db, insertResource } = await import('../src/db.js');
const { listAuditLogs, recordAuditLog } = await import('../src/logs.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function resource(overrides = {}) {
  return {
    id: 1,
    name: '旧名称',
    slug: 'old-slug',
    kind: 'rules',
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
    enabled: true,
    description: '说明',
    interval: 86400,
    sourceUrl: '',
    sourceAutoUpdate: true,
    sourceInterval: 21600,
    accessToken: '',
    content: 'DOMAIN-SUFFIX,old.example,PROXY\n',
    ai: null,
    ...overrides,
  };
}

function versionFor(content, versionNo = 2) {
  return {
    versionNo,
    contentBytes: Buffer.byteLength(content, 'utf8'),
    contentHash: 'abcdef0123456789abcdef0123456789',
    summary: {
      changedFields: ['content'],
      bytesDelta: 3,
      added: 1,
      removed: 0,
      modified: 0,
    },
  };
}

function changeOf(detail, field) {
  return (detail.changes || []).find((entry) => entry.field === field);
}

function changesOf(detail, field) {
  return (detail.changes || []).filter((entry) => entry.field === field);
}

function assertValidDetail(detail) {
  assert.equal(detail.v, 1);
  assert.ok(Array.isArray(detail.changes));
  assert.equal(typeof detail.summary, 'string');
  assert.equal(typeof detail.truncated, 'boolean');
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(detail)));
}

test('统一结构：无变化时 changes 为空、摘要为无字段变化', () => {
  const detail = buildAuditDetail({});
  assertValidDetail(detail);
  assert.deepEqual(detail.changes, []);
  assert.equal(detail.summary, '无字段变化');
  assert.equal(detail.truncated, false);

  const noChange = resourceUpdateAudit(resource(), resource());
  assertValidDetail(noChange);
  assert.deepEqual(noChange.changes, []);
  assert.equal(noChange.summary, '无字段变化');
});

test('URL 与订阅来源掩码：去掉账号、查询、片段，疑似 token 路径段替换', () => {
  assert.equal(
    maskUrl('https://user:pass@example.com:8443/path/to/list?token=abc#frag'),
    'https://example.com:8443/path/to/list',
  );
  const tokenPath = 'a'.repeat(32);
  assert.equal(
    maskUrl(`https://example.com/rules/${tokenPath}/list`),
    'https://example.com/rules/***/list',
  );
  assert.equal(maskUrl('file:///etc/passwd'), '');
  assert.equal(
    maskHostList('https://a.example/sub?token=one\nhttps://b.example:8443/x\nhttps://a.example/y'),
    'a.example、b.example:8443',
  );
  assert.equal(maskHostList('not-a-url'), '');
});

test('资源更新记录字段级 old→new 与内容版本，不泄漏正文', () => {
  const before = resource({
    name: '旧名称',
    enabled: true,
    sourceUrl: 'https://source.example/list?token=SOURCE_TOKEN_SECRET',
    content: 'old-content-SECRET_BODY',
  });
  const after = {
    ...before,
    name: '新名称',
    slug: 'new-slug',
    description: '新说明更长',
    enabled: false,
    sourceUrl: 'https://source.example/new?token=SOURCE_TOKEN_SECRET',
    content: 'new-content-SECRET_BODY',
  };
  const detail = resourceUpdateAudit(before, after, {
    version: versionFor(after.content),
    aiKeyChanged: true,
  });
  assertValidDetail(detail);
  assert.equal(changeOf(detail, 'name').from, '旧名称');
  assert.equal(changeOf(detail, 'name').to, '新名称');
  assert.equal(changeOf(detail, 'slug').from, 'old-slug');
  assert.equal(changeOf(detail, 'slug').to, 'new-slug');
  assert.equal(changeOf(detail, 'description').from, 2);
  assert.equal(changeOf(detail, 'description').to, 5);
  assert.equal(changeOf(detail, 'enabled').from, true);
  assert.equal(changeOf(detail, 'enabled').to, false);
  assert.equal(changeOf(detail, 'sourceUrl').to, 'https://source.example/new');
  assert.equal(detail.content.versionNo, 2);
  assert.equal(detail.content.previousVersionNo, 1);
  assert.equal(detail.aiKeyChanged, true);
  const serialized = JSON.stringify(detail);
  assert.ok(!serialized.includes('SECRET_BODY'));
  assert.ok(!serialized.includes('SOURCE_TOKEN_SECRET'));
});

function assertAiKeyUnchangedAudit() {
  const before = resource({
    kind: 'ai_model',
    content: '',
    ai: {
      protocol: 'openai',
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      auth: 'bearer',
      thinkingPolicy: 'auto',
      allowPrivate: false,
      endpoints: ['openai'],
      pricing: {
        input: 0,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
        request: 0,
        multiplier: 1,
        configured: false,
      },
      hasKey: true,
    },
  });
  const detail = resourceUpdateAudit(
    before,
    { ...before },
    {
      aiKeyStatus: '',
      aiKeyChanged: true,
    },
  );
  assert.equal(changeOf(detail, 'ai.apiKey'), undefined);
  assert.deepEqual(detail.changes, []);
  assert.equal(detail.aiKeyChanged, true, '旧版 aiKeyChanged 保留请求语义');
  return before;
}

function assertAiPricingAuditChanges(before) {
  const aiChanged = resourceUpdateAudit(
    before,
    {
      ...before,
      ai: {
        ...before.ai,
        baseUrl: 'https://api2.example.com/v1',
        model: 'new-model',
        pricing: { ...before.ai.pricing, input: 2.5, request: 0.75 },
      },
    },
    { aiKeyStatus: 'updated', aiKeyChanged: true },
  );
  assert.equal(changeOf(aiChanged, 'ai.model').from, 'm');
  assert.equal(changeOf(aiChanged, 'ai.model').to, 'new-model');
  assert.equal(changeOf(aiChanged, 'ai.baseUrl').to, 'https://api2.example.com/v1');
  assert.equal(changeOf(aiChanged, 'ai.pricing.input').from, 0);
  assert.equal(changeOf(aiChanged, 'ai.pricing.input').to, 2.5);
  const requestChange = changeOf(aiChanged, 'ai.pricing.request');
  assert.equal(requestChange.label, '每次请求价格');
  assert.equal(requestChange.from, 0);
  assert.equal(requestChange.to, 0.75);
  assert.equal(changeOf(aiChanged, 'ai.apiKey').change, 'updated');
  assert.equal(changeOf(aiChanged, 'content'), undefined);

  const aiSnapshot = resourceCreateAudit(
    resource({
      kind: 'ai_model',
      content: '',
      ai: { ...before.ai, pricing: { ...before.ai.pricing, request: 0.75 } },
    }),
  );
  assert.equal(changeOf(aiSnapshot, 'ai.pricing.request').label, '每次请求价格');
  assert.equal(changeOf(aiSnapshot, 'ai.pricing.request').to, 0.75);
}

function assertSettingsNoChangeAudit() {
  const settings = settingsUpdateAudit(
    { publicBaseUrl: 'https://same.example.com' },
    { publicBaseUrl: 'https://same.example.com' },
    { input: { publicBaseUrl: 'https://same.example.com' } },
  );
  assert.deepEqual(settings.changes, []);
}

test('AI Key 相同不记录变更；无权展示的 URL 只记状态', () => {
  const before = assertAiKeyUnchangedAudit();
  assertAiPricingAuditChanges(before);
  assertSettingsNoChangeAudit();
});

function buildPricingAuditFixture() {
  const aiPricing = (pricing = {}) => ({
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    model: 'gpt-4o',
    auth: 'none',
    thinkingPolicy: 'auto',
    allowPrivate: false,
    endpoints: ['openai'],
    pricing: {
      mode: 'usage',
      expression: '',
      input: 1,
      output: 2,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0.5,
      multiplier: 1,
      configured: true,
      ...pricing,
    },
    hasKey: false,
  });
  const before = resource({ kind: 'ai_model', content: '', ai: aiPricing() });
  const after = resource({
    kind: 'ai_model',
    content: '',
    ai: aiPricing({
      mode: 'expression',
      expression: 'tier("peak", fixed(0.01))',
    }),
  });
  return { before, after, aiPricing };
}

function assertPricingModeAudit(before, after) {
  const detail = resourceUpdateAudit(before, after);
  const mode = changeOf(detail, 'ai.pricing.mode');
  assert.equal(mode.label, '计费方式');
  assert.equal(mode.type, 'enum');
  assert.equal(mode.from, '按量');
  assert.equal(mode.to, '表达式');
  const expression = changeOf(detail, 'ai.pricing.expression');
  assert.equal(expression.label, '计费表达式');
  assert.equal(expression.type, 'code');
  assert.equal(expression.from, '');
  assert.equal(expression.to, 'tier("peak", fixed(0.01))');

  const snapshot = resourceCreateAudit(after);
  assert.equal(changeOf(snapshot, 'ai.pricing.mode').to, '表达式');
  assert.equal(changeOf(snapshot, 'ai.pricing.expression').to, 'tier("peak", fixed(0.01))');

  const duplicate = resourceDuplicateAudit({ ...after, id: 2, name: '副本' }, after);
  assert.equal(changeOf(duplicate, 'ai.pricing.mode').to, '表达式');
  assert.equal(changeOf(duplicate, 'ai.pricing.expression').to, 'tier("peak", fixed(0.01))');
  assert.equal(changeOf(duplicate, 'copiedFrom').to, '#1 旧名称');
}

function assertLongExpressionAudit(aiPricing) {
  // 超长表达式：整体仍为合法 JSON 且不超过 8KB；模式条目优先级最高，不能被裁掉。
  const longExpression = `fixed(0.01)${'+0'.repeat(900)}`;
  const longDetail = resourceCreateAudit(
    resource({
      kind: 'ai_model',
      content: '',
      ai: aiPricing({ mode: 'expression', expression: longExpression }),
    }),
  );
  assert.ok(Buffer.byteLength(JSON.stringify(longDetail), 'utf8') <= AUDIT_DETAIL_MAX);
  assert.equal(changeOf(longDetail, 'ai.pricing.mode').to, '表达式');
}

test('计费方式/表达式写入审计：变更、快照、复制与 8KB 裁剪优先级', () => {
  const { before, after, aiPricing } = buildPricingAuditFixture();
  assertPricingModeAudit(before, after);
  assertLongExpressionAudit(aiPricing);
});

function assertLegacyAuthSnapshot() {
  const aiBase = {
    protocol: 'anthropic',
    baseUrl: 'https://api.example.com',
    model: 'm',
    thinkingPolicy: 'auto',
    allowPrivate: false,
    endpoints: ['anthropic'],
    pricing: {
      input: 0,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0,
      multiplier: 1,
      configured: false,
    },
    hasKey: true,
  };
  const legacy = resource({
    kind: 'ai_model',
    content: '',
    ai: { ...aiBase, auth: 'bearer' },
  });

  // 历史审计快照按原值记录，不归一成 auto。
  const legacyCreate = resourceCreateAudit(legacy);
  assert.equal(changeOf(legacyCreate, 'ai.auth').to, 'bearer');
  assert.ok(JSON.stringify(legacyCreate).includes('"bearer"'));

  // 旧记录落库后读取仍返回原始值，不被读取路径改写。
  recordAuditLog({
    action: 'resource.create',
    targetType: 'resource',
    targetId: 9101,
    targetName: '历史鉴权记录',
    detail: legacyCreate,
  });
  const rows = listAuditLogs({ pageSize: 10, range: 'all' });
  const stored = rows.items.find((row) => row.targetName === '历史鉴权记录');
  assert.ok(stored, '历史审计记录应可读取');
  assert.equal(stored.detail.changes.find((entry) => entry.field === 'ai.auth').to, 'bearer');
  return legacy;
}

function assertModernAuthAudit(legacy) {
  // 新记录只出现 auto / none；从旧值变更到 auto 时旧值仍可追溯。
  const modern = resource({
    ...legacy,
    ai: { ...legacy.ai, auth: 'auto' },
  });
  const updated = resourceUpdateAudit(legacy, modern);
  assert.equal(changeOf(updated, 'ai.auth').from, 'bearer');
  assert.equal(changeOf(updated, 'ai.auth').to, 'auto');

  // 新审计详情只写 auto / none。
  const modernCreate = resourceCreateAudit(modern);
  assert.equal(changeOf(modernCreate, 'ai.auth').to, 'auto');

  const none = resource({
    ...legacy,
    ai: { ...legacy.ai, auth: 'none', hasKey: false },
  });
  const noneUpdate = resourceUpdateAudit(modern, none);
  assert.equal(changeOf(noneUpdate, 'ai.auth').to, 'none');
}

test('历史鉴权方式在审计快照与已落库记录中原样保留', () => {
  const legacy = assertLegacyAuthSnapshot();
  assertModernAuthAudit(legacy);
});

test('书源请求头只记录键名/状态，绝不记录 header 值', () => {
  const before = resource({
    kind: 'legado_book_source',
    content: JSON.stringify([
      { name: '源', header: JSON.stringify({ Authorization: 'Bearer HEADER_SECRET_ONE' }) },
    ]),
  });
  const after = resource({
    kind: 'legado_book_source',
    content: JSON.stringify([
      { name: '源', header: JSON.stringify({ Authorization: 'Bearer HEADER_SECRET_TWO' }) },
    ]),
  });
  const detail = resourceUpdateAudit(before, after, { version: versionFor(after.content) });
  const change = changeOf(detail, 'bookSourceHeaders');
  assert.equal(change.type, 'secret');
  assert.equal(change.change, 'updated');
  const serialized = JSON.stringify(detail);
  assert.ok(!serialized.includes('HEADER_SECRET_ONE'));
  assert.ok(!serialized.includes('HEADER_SECRET_TWO'));

  const renamed = resourceUpdateAudit(
    before,
    resource({
      kind: 'legado_book_source',
      content: JSON.stringify([{ name: '源', header: JSON.stringify({ 'X-New': 'v' }) }]),
    }),
    { version: versionFor('x') },
  );
  const keys = changeOf(renamed, 'bookSourceHeaders');
  assert.equal(keys.type, 'headers');
  assert.deepEqual(keys.from, ['Authorization']);
  assert.deepEqual(keys.to, ['X-New']);
  assert.ok(!JSON.stringify(renamed).includes('Bearer HEADER_SECRET_ONE'));
});

test('资源创建/删除/复制/导入/恢复/同步生成快照与安全摘要', () => {
  const item = resource({ accessToken: 'RESOURCE_TOKEN_SECRET' });
  const created = resourceCreateAudit(item, { version: versionFor(item.content, 1) });
  assertValidDetail(created);
  assert.equal(created.snapshot, true);
  assert.equal(created.kind, 'rules');
  assert.equal(created.source, 'manual');
  assert.equal(changeOf(created, 'name').to, '旧名称');
  assert.equal(changeOf(created, 'accessToken').change, 'set');
  assert.equal(created.content.versionNo, 1);

  const deleted = resourceDeleteAudit(item, {
    versionMeta: { versionNo: 3, contentBytes: 120, contentHash: 'deadbeefdeadbeef' },
  });
  assert.equal(deleted.snapshot, true);
  assert.equal(deleted.content.versionNo, 3);
  assert.equal(changeOf(deleted, 'enabled').from, true);

  const copy = resourceDuplicateAudit(
    resource({ id: 9, name: '旧名称 副本', slug: 'old-slug-copy' }),
    item,
    { version: versionFor(item.content, 1) },
  );
  assert.equal(copy.snapshot, true);
  assert.equal(copy.copiedFrom, 1);
  assert.equal(changeOf(copy, 'copiedFrom').to, '#1 旧名称');

  const imported = resourceImportAudit(
    { kind: 'rules', ruleType: 'proxy', bytes: 1234 },
    { sourceUrl: 'https://import.example.com/list?token=IMPORT_SECRET' },
  );
  assert.equal(imported.kind, 'rules');
  assert.equal(imported.rule_type, 'proxy');
  assert.equal(imported.bytes, 1234);
  assert.equal(changeOf(imported, 'sourceHost').to, 'import.example.com');
  assert.ok(!JSON.stringify(imported).includes('IMPORT_SECRET'));

  const restored = resourceRestoreAudit(
    resource({ content: 'before' }),
    resource({ content: 'after', enabled: false }),
    { version: { ...versionFor('after', 3), restoredFromVersionNo: 1 } },
  );
  assert.equal(restored.targetVersionNo, 1);
  assert.equal(restored.newVersionNo, 3);
  assert.equal(restored.content.versionNo, 3);

  const synced = resourceSyncAudit(
    resource({ sourceUrl: 'https://sync.example.com/a?token=SYNC_SECRET' }),
    resource({ content: 'synced', sourceUrl: 'https://sync.example.com/a?token=SYNC_SECRET' }),
    { version: versionFor('synced', 4) },
  );
  assert.equal(synced.changed, true);
  assert.equal(synced.content.sourceHost, 'sync.example.com');
  assert.equal(synced.content.versionNo, 4);
  assert.ok(!JSON.stringify(synced).includes('SYNC_SECRET'));
});

test('聚合只记录白名单配置、成员名称与密钥状态', () => {
  const aggregate = {
    id: 5,
    name: '订阅聚合',
    slug: 'sub-agg',
    kind: 'substore',
    collection: '内部集合',
    enabled: true,
    accessToken: 'AGG_TOKEN_SECRET_VALUE',
    config: {
      subscriptions: ['订阅一', '订阅二'],
      privateValue: 'CONFIG_SECRET_VALUE',
      url: 'https://config.example.com/?token=CONFIG_TOKEN_SECRET',
    },
    options: { mixedPort: 7890, allowLan: false, dns: 'system' },
    ruleIds: [],
  };
  const created = aggregateCreateAudit(aggregate);
  assertValidDetail(created);
  assert.equal(created.snapshot, true);
  assert.equal(created.subscriptions, 2);
  assert.equal(changeOf(created, 'accessToken').change, 'set');
  assert.equal(changeOf(created, 'config.subscriptions').to, 2);
  assert.deepEqual(changeOf(created, 'config.subscriptions').added, ['订阅一', '订阅二']);
  assert.equal(changeOf(created, 'options.mixedPort').to, 7890);
  const serialized = JSON.stringify(created);
  assert.ok(!serialized.includes('AGG_TOKEN_SECRET_VALUE'));
  assert.ok(!serialized.includes('CONFIG_SECRET_VALUE'));
  assert.ok(!serialized.includes('CONFIG_TOKEN_SECRET'));

  const before = aggregate;
  const after = {
    ...aggregate,
    enabled: false,
    config: { subscriptions: ['订阅二', '订阅三'] },
  };
  const updated = aggregateUpdateAudit(before, after);
  assert.equal(changeOf(updated, 'enabled').to, false);
  const members = changeOf(updated, 'config.subscriptions');
  assert.deepEqual(members.added, ['订阅三']);
  assert.deepEqual(members.removed, ['订阅一']);
  assert.equal(updated.enabled, false);

  const toggled = aggregateToggleAudit(before, after);
  assert.equal(changeOf(toggled, 'enabled').from, true);
  assert.equal(changeOf(toggled, 'enabled').to, false);

  const deleted = aggregateDeleteAudit(before);
  assert.equal(deleted.snapshot, true);
  assert.equal(changeOf(deleted, 'config.subscriptions').from, 2);
  assert.ok(!JSON.stringify(deleted).includes('AGG_TOKEN_SECRET_VALUE'));
});

function seedAuditAiModelsAB() {
  const modelA = insertResource({
    slug: 'audit-ai-model-a',
    name: '审计模型 A',
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://audit-upstream.example',
      model: 'audit-model-a',
      auth: 'x-api-key',
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    },
  });
  const modelB = insertResource({
    slug: 'audit-ai-model-b',
    name: '审计模型 B',
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    ai: {
      protocol: 'openai',
      baseUrl: 'https://audit-upstream.example',
      model: 'audit-model-b',
      auth: 'bearer',
      endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    },
  });
  return { modelA, modelB };
}

function seedAuditAiModelC() {
  const modelC = insertResource({
    slug: 'audit-ai-model-c',
    name: '审计模型 C',
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://audit-upstream.example',
      model: 'audit-model-c',
      auth: 'x-api-key',
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    },
  });
  return modelC;
}

function aiTarget(resource, model, priority, weight) {
  return {
    resourceId: resource.id,
    model,
    type: 'chat',
    priority,
    weight,
  };
}

function aiTargetLabel(resource, model, priority, weight) {
  return `${resource.name} · ${model} · 对话 · 优先级 ${priority} / 权重 ${weight}`;
}

function buildAiAggregateAuditBefore(modelA, modelB) {
  const before = {
    id: 21,
    name: 'AI 审计聚合',
    slug: 'audit-ai-agg',
    kind: 'ai',
    enabled: true,
    accessToken: 'AI_AGG_TOKEN_SECRET',
    config: {
      mode: 'primary_backup',
      targets: [
        aiTarget(modelA, 'audit-model-a', 100, 30),
        aiTarget(modelB, 'audit-model-b', 99, 10),
      ],
      scene: 'all',
      apiKey: 'CONFIG_API_KEY_SECRET',
      baseUrl: 'https://secret-upstream.example/v1?token=SECRET',
    },
  };
  return before;
}

function assertAiAggregateCreateAudit(before) {
  const created = aggregateCreateAudit(before);
  assertValidDetail(created);
  const mode = changeOf(created, 'config.mode');
  assert.equal(mode.to, '主备');
  assert.equal(changesOf(created, 'config.scene').length, 0, '旧 scene 不输出审计字段');
  const targets = changeOf(created, 'config.targets');
  assert.ok(targets, '新 config 必须记录目标快照');
  assert.equal(targets.label, 'AI 目标');
  assert.equal(targets.to, 2);
  assert.deepEqual(targets.added, [
    aiTargetLabel(assertAiModelName(before, 0), 'audit-model-a', 100, 30),
    aiTargetLabel(assertAiModelName(before, 1), 'audit-model-b', 99, 10),
  ]);
  // 新 config 不输出旧键字段。
  for (const field of [
    'config.modelIds',
    'config.strategy',
    'config.failover',
    'config.modelWeights',
  ]) {
    assert.equal(changesOf(created, field).length, 0, field);
  }
  const createdText = JSON.stringify(created);
  assert.ok(!createdText.includes('CONFIG_API_KEY_SECRET'));
  assert.ok(!createdText.includes('AI_AGG_TOKEN_SECRET'));
  assert.ok(!createdText.includes('secret-upstream.example'));
  assert.ok(!createdText.includes('SECRET'));
}

function assertAiModelName(before, index) {
  const resourceId = before.config.targets[index].resourceId;
  return { id: resourceId, name: index === 0 ? '审计模型 A' : '审计模型 B' };
}

function assertAiAggregateUpdateAudit(before, modelA, modelC) {
  const after = {
    ...before,
    config: {
      mode: 'regular',
      targets: [
        aiTarget(modelA, 'audit-model-a', 10, 50),
        aiTarget(modelC, 'audit-model-c', 10, 10),
      ],
      scene: 'embedding',
    },
  };
  const updated = aggregateUpdateAudit(before, after);
  assertValidDetail(updated);
  assert.deepEqual(
    { from: changeOf(updated, 'config.mode').from, to: changeOf(updated, 'config.mode').to },
    { from: '主备', to: '常规' },
  );
  assert.equal(changesOf(updated, 'config.scene').length, 0, '旧 scene 不输出审计字段');
  const targets = changeOf(updated, 'config.targets');
  assert.equal(targets.from, 2);
  assert.equal(targets.to, 2);
  assert.deepEqual(targets.added, [
    aiTargetLabel({ id: modelA.id, name: '审计模型 A' }, 'audit-model-a', 10, 50),
    aiTargetLabel({ id: modelC.id, name: '审计模型 C' }, 'audit-model-c', 10, 10),
  ]);
  assert.deepEqual(targets.removed, [
    aiTargetLabel({ id: modelA.id, name: '审计模型 A' }, 'audit-model-a', 100, 30),
    aiTargetLabel(
      { id: before.config.targets[1].resourceId, name: '审计模型 B' },
      'audit-model-b',
      99,
      10,
    ),
  ]);
  // 新 config 不输出旧键字段。
  for (const field of [
    'config.modelIds',
    'config.strategy',
    'config.failover',
    'config.modelWeights',
  ]) {
    assert.equal(changesOf(updated, field).length, 0, field);
  }
  assert.ok(!JSON.stringify(updated).includes('CONFIG_API_KEY_SECRET'));
}

function assertAiAggregateDeleteAndLegacyAudit(before, modelA) {
  const deleted = aggregateDeleteAudit(before);
  assert.equal(changeOf(deleted, 'config.mode').from, '主备');
  const deletedTargets = changeOf(deleted, 'config.targets');
  assert.equal(deletedTargets.from, 2);
  assert.ok(deletedTargets.removed.some((label) => label.includes('audit-model-a')));

  // 旧数据只有 modelIds/strategy：仍输出旧键（带“旧配置”后缀）与默认权重 10。
  const legacy = {
    ...before,
    config: { modelIds: [modelA.id], strategy: 'random', failover: true },
  };
  const legacyCreated = aggregateCreateAudit(legacy);
  assert.equal(changesOf(legacyCreated, 'config.targets').length, 0);
  assert.equal(changeOf(legacyCreated, 'config.mode').to, '主备');
  assert.equal(changeOf(legacyCreated, 'config.strategy').to, 'random');
  assert.equal(changeOf(legacyCreated, 'config.strategy').label, '切换策略（旧配置）');
  const legacyWeights = changesOf(legacyCreated, 'config.modelWeights');
  assert.equal(legacyWeights.length, 1);
  assert.equal(legacyWeights[0].label, '模型权重（旧配置） · 审计模型 A');
  assert.equal(legacyWeights[0].to, 10);
}

function assertAiAggregateWeightBudget(before) {
  // 旧键权重条目很多时仍按现有 8KB 预算裁剪，结构合法且不报错。
  const manyIds = Array.from({ length: 400 }, (_, index) => 10000 + index);
  const many = aggregateCreateAudit({
    ...before,
    config: {
      modelIds: manyIds,
      strategy: 'weighted',
      failover: true,
      modelWeights: Object.fromEntries(manyIds.map((id) => [id, 10])),
    },
  });
  assertValidDetail(many);
  assert.ok(JSON.stringify(many).length <= AUDIT_DETAIL_MAX);
  assert.equal(many.truncated, true);
  assert.ok(many.omitted > 0);
}

test('AI 聚合审计按模型名记录权重快照与变化', () => {
  const { modelA, modelB } = seedAuditAiModelsAB();
  const modelC = seedAuditAiModelC();
  const before = buildAiAggregateAuditBefore(modelA, modelB);
  assertAiAggregateCreateAudit(before);
  assertAiAggregateUpdateAudit(before, modelA, modelC);
  assertAiAggregateDeleteAndLegacyAudit(before, modelA);
  assertAiAggregateWeightBudget(before);
});

function buildSubscriptionUpdatePair() {
  const before = {
    name: '订阅旧名',
    displayName: '旧显示名',
    remark: '旧备注',
    source: 'remote',
    url: 'https://sub.example.com/path?token=SUB_URL_SECRET_ONE',
    ua: 'UA_SECRET_ONE',
    subUserinfo: 'SUBINFO_SECRET_ONE',
    noCache: false,
    noFlow: false,
    mergeSources: '',
    tag: ['旧标签'],
    process: [],
    content: '',
  };
  const after = {
    ...before,
    name: '订阅新名',
    displayName: '新显示名',
    remark: '新备注更长',
    url: 'https://other.example.com/path?token=SUB_URL_SECRET_TWO',
    ua: 'UA_SECRET_TWO',
    subUserinfo: 'SUBINFO_SECRET_TWO',
    noFlow: true,
    tag: ['旧标签', '新标签'],
    process: [{ type: 'script' }],
    content: 'x'.repeat(120),
  };
  return { before, after };
}

function assertSubscriptionUpdateAudit(before, after) {
  const detail = subscriptionUpdateAudit(before, after, {
    accessTokenChange: 'cleared',
    accessTokenRequested: true,
  });
  assertValidDetail(detail);
  assert.equal(changeOf(detail, 'name').from, '订阅旧名');
  assert.equal(changeOf(detail, 'displayName').to, '新显示名');
  assert.equal(changeOf(detail, 'remark').from, 3);
  assert.equal(changeOf(detail, 'remark').to, 5);
  assert.equal(changeOf(detail, 'sourceHost').from, 'sub.example.com');
  assert.equal(changeOf(detail, 'sourceHost').to, 'other.example.com');
  assert.equal(changeOf(detail, 'ua').change, 'updated');
  assert.equal(changeOf(detail, 'subUserinfo').change, 'updated');
  assert.equal(changeOf(detail, 'noFlow').to, true);
  assert.deepEqual(changeOf(detail, 'tag').to, ['旧标签', '新标签']);
  assert.equal(changeOf(detail, 'process').to, 1);
  assert.equal(changeOf(detail, 'accessToken').change, 'cleared');
  assert.equal(detail.content.bytes, 120);
  assert.equal(detail.content.bytesDelta, 120);
  assert.equal(detail.renamed, true);
  assert.equal(detail.accessTokenChanged, true);
  const serialized = JSON.stringify(detail);
  for (const marker of [
    'SUB_URL_SECRET_ONE',
    'SUB_URL_SECRET_TWO',
    'UA_SECRET_ONE',
    'SUBINFO_SECRET_ONE',
  ]) {
    assert.ok(!serialized.includes(marker));
  }
}

function assertSubscriptionCreateToggleDeleteAudit() {
  const created = subscriptionCreateAudit(
    {
      name: '新订阅',
      displayName: '',
      source: 'remote',
      url: 'https://create.example.com/sub?token=CREATE_SECRET',
      ua: 'CREATE_UA_SECRET',
      tag: ['a'],
      content: 'abc',
    },
    { enabled: true, hasAccessToken: true },
  );
  assert.equal(created.snapshot, true);
  assert.equal(changeOf(created, 'sourceHost').to, 'create.example.com');
  assert.equal(changeOf(created, 'accessToken').change, 'set');
  assert.equal(created.content.bytes, 3);
  assert.ok(!JSON.stringify(created).includes('CREATE_SECRET'));
  assert.ok(!JSON.stringify(created).includes('CREATE_UA_SECRET'));

  const disabled = subscriptionToggleAudit('新订阅', true, false);
  assert.equal(changeOf(disabled, 'enabled').to, false);

  const deleted = subscriptionDeleteAudit(
    { name: '新订阅', source: 'remote', url: 'https://create.example.com/sub?token=DELETE_SECRET' },
    { enabled: true, hasAccessToken: true },
  );
  assert.equal(deleted.snapshot, true);
  assert.equal(changeOf(deleted, 'accessToken').change, 'set');
  assert.ok(!JSON.stringify(deleted).includes('DELETE_SECRET'));
}

test('代理订阅只记录 host、密钥状态与内容字节', () => {
  const { before, after } = buildSubscriptionUpdatePair();
  assertSubscriptionUpdateAudit(before, after);
  assertSubscriptionCreateToggleDeleteAudit();
});

test('通知渠道只记录掩码目标与密钥状态', () => {
  const before = {
    name: 'Webhook 渠道',
    type: 'webhook',
    enabled: true,
    events: ['source_sync_failed'],
    allowPrivate: true,
    configAvailable: true,
    targetMask: 'https://hooks.example.com/****',
    targetRaw: 'https://hooks.example.com/hook?token=NOTIF_TARGET_SECRET_ONE',
    headerName: 'X-Token',
    headerValueRaw: 'NOTIF_HEADER_SECRET_ONE',
    tokenRaw: '',
    signingSecretRaw: 'NOTIF_SIGN_SECRET_ONE',
  };
  const after = {
    ...before,
    name: 'Webhook 渠道 2',
    events: ['source_sync_failed', 'subscription_threshold'],
    targetRaw: 'https://hooks.example.com/other?token=NOTIF_TARGET_SECRET_TWO',
    headerValueRaw: 'NOTIF_HEADER_SECRET_TWO',
  };
  const detail = notificationUpdateAudit(before, after);
  assertValidDetail(detail);
  assert.equal(changeOf(detail, 'name').to, 'Webhook 渠道 2');
  assert.deepEqual(changeOf(detail, 'events').to, ['source_sync_failed', 'subscription_threshold']);
  assert.equal(changeOf(detail, 'target').change, 'updated');
  assert.equal(changeOf(detail, 'headerValue').change, 'updated');
  assert.equal(changeOf(detail, 'signingSecret'), undefined, '相同签名密钥不记录');
  assert.equal(detail.type, 'webhook');
  assert.equal(detail.configAvailable, true);
  const serialized = JSON.stringify(detail);
  for (const marker of [
    'NOTIF_TARGET_SECRET_ONE',
    'NOTIF_TARGET_SECRET_TWO',
    'NOTIF_HEADER_SECRET_ONE',
    'NOTIF_HEADER_SECRET_TWO',
    'NOTIF_SIGN_SECRET_ONE',
  ]) {
    assert.ok(!serialized.includes(marker), marker);
  }

  const created = notificationCreateAudit(before);
  assert.equal(created.snapshot, true);
  assert.equal(changeOf(created, 'target').to, 'https://hooks.example.com/****');
  assert.equal(changeOf(created, 'headerValue').change, 'set');
  assert.equal(changeOf(created, 'signingSecret').change, 'set');
  assert.ok(!JSON.stringify(created).includes('NOTIF_HEADER_SECRET_ONE'));

  const toggled = notificationToggleAudit(before, { ...before, enabled: false });
  assert.equal(changeOf(toggled, 'enabled').to, false);
  assert.equal(toggled.type, 'webhook');

  const deleted = notificationDeleteAudit(before);
  assert.equal(deleted.snapshot, true);
  assert.ok(!JSON.stringify(deleted).includes('NOTIF_HEADER_SECRET_ONE'));
});

test('系统设置旧值→新值、AI Key 仅状态、URL 掩码', () => {
  const before = {
    aiBaseUrl: 'https://api.example.com/v1',
    aiModel: 'old-model',
    publicBaseUrl: 'https://old.example.com',
    logRetentionDays: 90,
  };
  const after = {
    ...before,
    aiModel: 'new-model',
    publicBaseUrl: 'https://new.example.com/base',
    logRetentionDays: 30,
    aiApiKeySet: true,
  };
  const detail = settingsUpdateAudit(before, after, {
    input: {
      aiModel: 'new-model',
      publicBaseUrl: 'https://new.example.com/base?token=SETTINGS_URL_SECRET',
      logRetentionDays: '30',
      aiApiKey: 'sk-SETTINGS_KEY_SECRET',
    },
    beforeApiKey: '',
    afterApiKey: 'sk-SETTINGS_KEY_SECRET',
  });
  assertValidDetail(detail);
  assert.equal(changeOf(detail, 'aiModel').from, 'old-model');
  assert.equal(changeOf(detail, 'aiModel').to, 'new-model');
  assert.equal(changeOf(detail, 'publicBaseUrl').to, 'https://new.example.com/base');
  assert.equal(changeOf(detail, 'logRetentionDays').from, 90);
  assert.equal(changeOf(detail, 'logRetentionDays').to, 30);
  assert.equal(changeOf(detail, 'aiApiKey').change, 'set');
  assert.deepEqual(detail.fields, ['aiModel', 'publicBaseUrl', 'logRetentionDays', 'aiApiKey']);
  assert.equal(detail.aiKeyChanged, true);
  const serialized = JSON.stringify(detail);
  assert.ok(!serialized.includes('SETTINGS_KEY_SECRET'));
  assert.ok(!serialized.includes('SETTINGS_URL_SECRET'));

  const cleared = settingsUpdateAudit(
    { ...after, aiApiKeySet: true },
    { ...after, aiApiKeySet: false },
    { input: { aiApiKey: '' }, beforeApiKey: 'sk-OLD', afterApiKey: '' },
  );
  assert.equal(changeOf(cleared, 'aiApiKey').change, 'cleared');
  assert.equal(cleared.aiKeyChanged, true);

  const unchanged = settingsUpdateAudit(before, before, {
    input: { aiApiKey: 'sk-SAME' },
    beforeApiKey: 'sk-SAME',
    afterApiKey: 'sk-SAME',
  });
  assert.equal(changeOf(unchanged, 'aiApiKey'), undefined);
  assert.equal(unchanged.aiKeyChanged, true, '旧版 aiKeyChanged 保留请求语义');
});

function assertCheckKeyNormalization() {
  // getSettingsForClient() 为兼容旧前端返回 autoEnabled/intervalHours/
  // flowThreshold/expireDays，审计字段矩阵要求 check* 键名。
  const before = {
    autoEnabled: true,
    intervalHours: 6,
    flowThreshold: 80,
    expireDays: 7,
  };
  const detail = settingsUpdateAudit(
    before,
    { autoEnabled: false, intervalHours: 12, flowThreshold: 90, expireDays: 5 },
    {
      input: {
        checkAutoEnabled: false,
        checkIntervalHours: 12,
        checkFlowThreshold: 90,
        checkExpireDays: 5,
      },
    },
  );
  assertValidDetail(detail);
  const auto = changeOf(detail, 'checkAutoEnabled');
  assert.equal(auto.type, 'bool');
  assert.equal(auto.label, '订阅自动体检');
  assert.equal(auto.from, true);
  assert.equal(auto.to, false);
  const interval = changeOf(detail, 'checkIntervalHours');
  assert.equal(interval.type, 'number');
  assert.equal(interval.from, 6);
  assert.equal(interval.to, 12);
  const flow = changeOf(detail, 'checkFlowThreshold');
  assert.equal(flow.type, 'number');
  assert.equal(flow.from, 80);
  assert.equal(flow.to, 90);
  const expire = changeOf(detail, 'checkExpireDays');
  assert.equal(expire.type, 'number');
  assert.equal(expire.from, 7);
  assert.equal(expire.to, 5);
  for (const label of ['订阅自动体检', '订阅体检间隔', '订阅流量阈值', '订阅到期提醒天数']) {
    assert.ok(detail.summary.includes(label), `摘要缺少标签：${label}`);
  }
  return before;
}

function assertCanonicalAndPartialCheckKeys(before) {
  // 已经是规范键的调用方保持可用，规范键优先于短键。
  const canonical = settingsUpdateAudit(
    { checkAutoEnabled: true, checkIntervalHours: 6, checkFlowThreshold: 80, checkExpireDays: 7 },
    { checkAutoEnabled: false, checkIntervalHours: 24, checkFlowThreshold: 85, checkExpireDays: 3 },
    { input: {} },
  );
  assert.equal(changeOf(canonical, 'checkIntervalHours').to, 24);

  // 四项都未变化时不写条目。
  const unchanged = settingsUpdateAudit(before, { ...before }, { input: {} });
  assert.deepEqual(unchanged.changes, []);
  assert.equal(unchanged.summary, '无字段变化');

  // 只有到期提醒天数变化时只写这一条。
  const partial = settingsUpdateAudit(
    before,
    { ...before, expireDays: 3 },
    {
      input: { checkExpireDays: 3 },
    },
  );
  assert.deepEqual(
    partial.changes.map((entry) => entry.field),
    ['checkExpireDays'],
  );
}

test('订阅体检短键名在审计侧归一化为 check*，未变化不写条目', () => {
  const before = assertCheckKeyNormalization();
  assertCanonicalAndPartialCheckKeys(before);
});

test('账号凭据只记录用户名变化与密码已更新', () => {
  const detail = credentialsUpdateAudit({
    oldUsername: 'admin-old',
    newUsername: 'admin-new',
    passwordChanged: true,
  });
  assertValidDetail(detail);
  assert.equal(changeOf(detail, 'username').from, 'admin-old');
  assert.equal(changeOf(detail, 'username').to, 'admin-new');
  assert.equal(changeOf(detail, 'password').change, 'updated');
  assert.equal(detail.usernameChanged, true);
  assert.equal(detail.passwordChanged, true);
  const serialized = JSON.stringify(detail);
  assert.ok(!serialized.includes('password-value'));
  assert.equal(detail.summary, '账号、密码已更新');
});

test('8KB 语义裁剪：合法 JSON、P0 保留、truncated/omitted 正确', () => {
  const changes = [
    {
      field: 'name',
      label: '名称',
      type: 'text',
      from: '旧'.repeat(300),
      to: '新'.repeat(300),
    },
    ...Array.from({ length: 199 }, (_, index) => ({
      field: 'tag',
      label: '标签',
      type: 'text',
      from: `${index}-旧值`.repeat(20),
      to: `${index}-新值`.repeat(20),
    })),
  ];
  const detail = buildAuditDetail({ changes });
  const json = JSON.stringify(detail);
  assert.ok(json.length <= AUDIT_DETAIL_MAX, `detail length ${json.length}`);
  assert.equal(detail.truncated, true);
  assert.ok(detail.omitted > 0);
  assert.match(detail.summary, /等 \d+ 项/);
  assert.equal(detail.changes[0].field, 'name');
  assert.ok(Array.from(detail.changes[0].from).length <= 200);
  assert.ok(json.includes('"field":"name"'));

  const pathological = buildAuditDetail({
    changes: Array.from({ length: 20 }, (_, index) => ({
      field: 'accessToken',
      label: '访问密钥',
      type: 'text',
      from: `旧${index}`.repeat(250),
      to: `新${index}`.repeat(250),
    })),
  });
  const pathologicalJson = JSON.stringify(pathological);
  assert.ok(pathologicalJson.length <= AUDIT_DETAIL_MAX);
  assert.equal(pathological.truncated, true);
  assert.ok(pathological.omitted > 0);
  assert.doesNotThrow(() => JSON.parse(pathologicalJson));
});

test('旧式超大 detail 在落库时降级为合法 JSON，不再截断字符串', () => {
  recordAuditLog({
    action: 'legacy.oversize',
    targetType: 'settings',
    targetName: '旧日志',
    detail: { blob: 'x'.repeat(9000), fields: ['aiApiKey'] },
  });
  const result = listAuditLogs({ range: '24h', pageSize: 100 });
  const row = result.items.find((item) => item.action === 'legacy.oversize');
  assert.ok(row);
  assert.equal(row.detail.v, 1);
  assert.equal(row.detail.truncated, true);
  assert.deepEqual(row.detail.changes, []);
});

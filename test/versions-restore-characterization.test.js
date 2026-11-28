/*
 * S4-14 C1：restore CAS/no_change/解密/事务特征测试。
 * 全部错误仅快照固定文案；DB 快照保留短哈希、布尔和必要元数据，不保留密文。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aiConfig,
  assertHttpError,
  assertSnapshotsComplete,
  captureVersionLogs,
  changeResource,
  closeVersionsWorld,
  createResource,
  db,
  decryptSecret,
  dropTrigger,
  encryptSecret,
  expectSnapshot,
  failOn,
  failOnReadAfterInsert,
  findResourceById,
  historyState,
  recordPair,
  resetVersionsWorld,
  resourceAiRow,
  resourceState,
  safeLogSnapshot,
  seedPayload,
  shortHash,
  versions,
  versionRows,
} from './helpers/s414-versions.js';

const NOW = '2026-11-21T00:00:00.000Z';
const MESSAGES = {
  invalid: '请求参数无效',
  resource: '资源不存在或已删除',
  version: '该版本不存在或已被保留策略清理',
  payload: '版本内容校验失败，当前内容未改变',
  conflict: '资源已在其他地方被修改，请刷新后重新操作',
  noChange: '该版本与当前内容一致，无需恢复',
  failed: '恢复失败，当前内容未改变，请稍后重试',
};

function withCleanWorld(t) {
  resetVersionsWorld();
  t.after(resetVersionsWorld);
}

function restore(resource, versionId, options = {}) {
  return versions.restoreResourceVersion(resource.id, versionId, {
    revision: findResourceById(resource.id).revision,
    actor: 's414-restorer',
    now: NOW,
    ...options,
  });
}

function state(resource) {
  return { resource: resourceState(resource.id), history: historyState(resource.id) };
}

function safeRestore(result) {
  return {
    resourceId: result.resourceId,
    revision: result.revision,
    updatedAt: result.updatedAt,
    version: {
      versionNo: result.version.versionNo,
      createdAt: result.version.createdAt,
      source: result.version.source,
      actor: result.version.actor,
      contentBytes: result.version.contentBytes,
      restoredFromVersionNo: result.version.restoredFromVersionNo,
      payloadVersion: result.version.payloadVersion,
      isCurrent: result.version.isCurrent,
      aiFlags: result.version.aiFlags,
      contentHashPresent: Boolean(result.version.contentHash),
      keys: Object.keys(result.version).sort(),
    },
    warnings: result.warnings,
    keys: Object.keys(result).sort(),
  };
}

function safeSuccess(resource, result, beforeRows) {
  const afterRows = versionRows(resource.id);
  const oldRowsUnchanged = beforeRows.every((before) => {
    const after = afterRows.find((row) => Number(row.id) === Number(before.id));
    return JSON.stringify(before) === JSON.stringify(after);
  });
  return {
    result: safeRestore(result),
    oldRowsUnchanged,
    stateFingerprint: shortHash(JSON.stringify(state(resource))),
    history: historyState(resource.id),
  };
}

function storedPayload(resource, versionId) {
  const row = versionRows(resource.id).find((entry) => Number(entry.id) === Number(versionId));
  return JSON.parse(decryptSecret(row.payload_encrypted));
}

function expectFailedRestore(id, resource, versionId, status, code, message, options = {}) {
  const before = state(resource);
  assertHttpError(() => restore(resource, versionId, options), status, code, message);
  expectSnapshot(id, { unchanged: JSON.stringify(before) === JSON.stringify(state(resource)) });
}

function makeHistoryPair(kind = 'raw', from = 's414-A01\n', to = 's414-B01\n', options = {}) {
  const pair = recordPair(kind, from, to, options);
  assert.equal(pair.first.created, true);
  assert.equal(pair.second.created, true);
  return pair;
}

test.after(() => {
  assertSnapshotsComplete(['t']);
  closeVersionsWorld();
});

test('T1 raw 成功：仅正文更新，revision+1、来源/actor/返回形状与旧行不变', (t) => {
  withCleanWorld(t);
  const pair = makeHistoryPair();
  const beforeRows = versionRows(pair.resource.id);
  const result = restore(pair.changed, pair.first.version.id);
  assert.equal(pair.changed.revision + 1, result.revision);
  assert.equal(findResourceById(pair.resource.id).content, 's414-A01\n');
  expectSnapshot('t1/raw', safeSuccess(pair.resource, result, beforeRows));
});

test('T2 rules 恢复三个版本化字段，名称/启停/访问密钥/来源均保持当前', (t) => {
  withCleanWorld(t);
  const pair = makeHistoryPair(
    'rules',
    { content: 's414-A01', behavior: 'classical', format: 'text' },
    { content: 's414-B01', behavior: 'ipcidr', format: 'yaml' },
  );
  const current = changeResource(pair.changed, {
    name: 's414-current-name',
    enabled: false,
    accessToken: 's414-secret-access',
    sourceUrl: 'https://s414.example.test/current',
    sourceAutoUpdate: true,
    sourceInterval: 60,
    aiKeyCipher: encryptSecret('s414-secret-current-key'),
  });
  const beforeRows = versionRows(pair.resource.id);
  const beforeKey = resourceAiRow(pair.resource.id).ai_key;
  const result = restore(current, pair.first.version.id);
  const after = findResourceById(pair.resource.id);
  assert.equal(resourceAiRow(pair.resource.id).ai_key, beforeKey);
  assert.deepEqual(
    [after.content, after.behavior, after.format],
    ['s414-A01', 'classical', 'text'],
  );
  assert.deepEqual(
    [after.name, after.enabled, after.accessToken, after.sourceAutoUpdate, after.sourceInterval],
    ['s414-current-name', false, 's414-secret-access', true, 60],
  );
  expectSnapshot('t2/rules', safeSuccess(pair.resource, result, beforeRows));
});

test('T3 AI 全字段成功，旧鉴权归一只影响资源和新快照，当前 Key 保留', (t) => {
  withCleanWorld(t);
  const resource = createResource('ai_model', { ai: aiConfig('s414-A01') });
  const target = legacyAiPayload('bearer', {
    model: 's414-A02',
    protocol: 'anthropic',
    endpoints: [{ type: 'anthropic', path: '/s414/A02', method: 'POST' }],
    modelType: 'tts',
    capabilities: ['speech'],
    typeConfig: { voice: 's414-A02' },
    limits: { maxTokens: 200 },
    baseUrl: 'https://s414.example.test/A02',
    thinkingPolicy: 'manual',
    allowPrivate: true,
    pricing: {
      mode: 'per_unit',
      expression: '',
      input: 10,
      output: 20,
      cacheWrite: 30,
      cacheRead: 40,
      request: 50,
      multiplier: 2,
      configured: true,
      unit: 'characters',
      unitSize: 1000,
      unitPrice: 0.25,
    },
  });
  const targetId = seedPayload(resource, target);
  const current = changeResource(resource, {
    ai: aiConfig('s414-B01', { auth: 'none', allowPrivate: false }),
    aiKeyCipher: encryptSecret('s414-secret-current-key'),
  });
  const beforeRows = versionRows(resource.id);
  const beforeKey = resourceAiRow(resource.id).ai_key;
  const result = restore(current, targetId);
  const after = findResourceById(resource.id);
  assert.equal(resourceAiRow(resource.id).ai_key, beforeKey);
  assertRestoredLegacyAiState(after);
  assert.equal(storedPayload(resource, result.version.id).ai.auth, 'auto');
  assert.equal(storedPayload(resource, targetId).ai.auth, 'bearer');
  assert.equal(
    result.version.contentHash,
    versions.versionPayloadHash(storedPayload(resource, result.version.id)),
  );
  expectSnapshot('t3/ai-all-fields', safeSuccess(resource, result, beforeRows));
});

/* 旧快照（无 models）恢复后的模型/镜像/行价状态：单行单映射 + 旧价复制 + 行端点物化。 */
function assertRestoredLegacyAiState(after) {
  // 行端点按命中行类型物化（tts → audio-speech），ai_protocol 由镜像端点派生。
  assert.deepEqual(
    [after.ai.model, after.ai.protocol, after.ai.auth, after.ai.allowPrivate],
    ['s414-A02', 'openai', 'auto', true],
  );
  assert.deepEqual(
    [after.ai.modelType, after.ai.thinkingPolicy, after.ai.pricing.unit, after.ai.pricing.unitSize],
    ['tts', 'manual', 'characters', 1000],
  );
  assert.deepEqual(after.ai.typeConfig, { voice: 's414-A02' });
  assert.deepEqual(after.ai.limits, { maxTokens: 200 });
  assert.deepEqual(after.ai.models[0].mappings, ['s414-A02']);
  assert.equal(after.ai.models[0].pricing.configured, true);
  assert.equal(after.ai.models[0].pricing.input, 10);
  assert.equal(after.ai.models[0].pricing.unitPrice, 0.25);
  assert.equal(after.ai.models[0].endpoints[0].type, 'audio-speech');
  assert.ok(after.ai.models[0].endpoints[0].name);
}

function legacyAiPayload(auth, overrides = {}) {
  const config = aiConfig('s414-A01', overrides);
  if (auth !== undefined) config.auth = auth;
  else delete config.auth;
  return { v: 1, kind: 'ai_model', ai: config };
}

test('T4 历史 AI 缺省与三类 warnings 的顺序/组合', (t) => {
  withCleanWorld(t);
  for (const [id, auth, mode] of [
    ['missing', undefined, 'none'],
    ['legacy', 'x-api-key', 'expression'],
  ]) {
    const resource = createResource('ai_model', { ai: aiConfig('s414-B01', { auth: 'none' }) });
    const target = legacyAiPayload(auth);
    for (const key of ['modelType', 'capabilities', 'typeConfig', 'limits']) delete target.ai[key];
    if (mode === 'none') delete target.ai.pricing;
    else {
      delete target.ai.pricing.mode;
      delete target.ai.pricing.expression;
    }
    target.ai.allowPrivate = true;
    const targetId = seedPayload(resource, target);
    const beforeRows = versionRows(resource.id);
    const result = restore(resource, targetId);
    const after = findResourceById(resource.id);
    assert.deepEqual(
      [after.ai.modelType, after.ai.capabilities, after.ai.typeConfig, after.ai.limits],
      ['chat', [], {}, {}],
    );
    const restoredPayload = storedPayload(resource, result.version.id).ai;
    for (const key of ['modelType', 'capabilities', 'typeConfig', 'limits']) {
      assert.equal(Object.hasOwn(restoredPayload, key), false);
    }
    assert.equal(Object.hasOwn(restoredPayload.pricing || {}, 'mode'), false);
    expectSnapshot(`t4/${id}`, safeSuccess(resource, result, beforeRows));
  }
});

test('T5 参数、缺失资源/版本及跨资源版本精确错误且无写入', (t) => {
  withCleanWorld(t);
  const pair = makeHistoryPair();
  for (const [index, value] of [0, -1, 1.5, 'x', ''].entries()) {
    expectFailedRestore(
      `t5/version-${index}`,
      pair.resource,
      value,
      400,
      'invalid_parameter',
      MESSAGES.invalid,
    );
    expectFailedRestore(
      `t5/revision-${index}`,
      pair.resource,
      pair.first.version.id,
      400,
      'invalid_parameter',
      MESSAGES.invalid,
      { revision: value },
    );
  }
  assertHttpError(
    () => versions.restoreResourceVersion(0, pair.first.version.id, { revision: 1 }),
    400,
    'invalid_parameter',
    MESSAGES.invalid,
  );
  assertHttpError(
    () => versions.restoreResourceVersion(99999, pair.first.version.id, { revision: 1 }),
    404,
    'resource_not_found',
    MESSAGES.resource,
  );
  expectFailedRestore(
    't5/version-missing',
    pair.resource,
    99999,
    404,
    'version_not_found',
    MESSAGES.version,
  );
  const other = makeHistoryPair();
  expectFailedRestore(
    't5/cross-resource',
    pair.resource,
    other.first.version.id,
    404,
    'version_not_found',
    MESSAGES.version,
  );
});

test('T6 CAS 前后边界、no_change 和旧 auth 原值不同仍恢复', (t) => {
  withCleanWorld(t);
  const pair = makeHistoryPair();
  expectFailedRestore(
    't6/revision-behind',
    pair.resource,
    pair.first.version.id,
    409,
    'revision_conflict',
    MESSAGES.conflict,
    { revision: 1 },
  );
  expectFailedRestore(
    't6/revision-ahead',
    pair.resource,
    pair.first.version.id,
    409,
    'revision_conflict',
    MESSAGES.conflict,
    { revision: 99 },
  );
  const current = versions.buildVersionPayload(pair.changed);
  const sameId = seedPayload(pair.resource, current, { versionNo: 3 });
  expectFailedRestore('t6/no-change', pair.resource, sameId, 409, 'no_change', MESSAGES.noChange);
  const ai = createResource('ai_model');
  const legacyId = seedPayload(ai, legacyAiPayload('bearer'));
  const beforeRows = versionRows(ai.id);
  const result = restore(ai, legacyId);
  const restoredAi = findResourceById(ai.id).ai;
  assert.equal(restoredAi.models[0].pricing.configured, true, '旧资源级配置价复制到迁移行');
  assert.equal(restoredAi.models[0].pricing.input, 1);
  expectSnapshot('t6/legacy-auth-valid-restore', safeSuccess(ai, result, beforeRows));
});

test('T7 BEGIN 后资源缺失分支无法用同步公共 API 无侵入制造，只锁入口删除语义', (t) => {
  withCleanWorld(t);
  const pair = makeHistoryPair();
  db.prepare('DELETE FROM resources WHERE id = ?').run(pair.resource.id);
  const before = historyState(pair.resource.id);
  assertHttpError(
    () => versions.restoreResourceVersion(pair.resource.id, pair.first.version.id, { revision: 2 }),
    404,
    'resource_not_found',
    MESSAGES.resource,
  );
  expectSnapshot('t7/entry-delete-only', {
    unchanged: JSON.stringify(before) === JSON.stringify(historyState(pair.resource.id)),
    raceWindowCovered: false,
  });
});

test('T8 损坏密文/JSON/形状/版本/hash/kind/AI 缺 ai 均 422 且不写库', (t) => {
  withCleanWorld(t);
  const cases = [
    ['cipher', { v: 1, kind: 'raw', content: 's414-A01' }, { corrupted: true }],
    ['json', { raw: 's414-not-json' }],
    ['array', []],
    ['string', 's414-A01'],
    ['v', { v: 2, kind: 'raw', content: 's414-A01' }],
    ['hash', { v: 1, kind: 'raw', content: 's414-A01' }, { hash: 's414-wrong-hash' }],
    ['kind', { v: 1, kind: 'rules', content: 's414-A01' }],
    ['unsupported', { v: 1, kind: 'unknown', content: 's414-A01' }],
  ];
  for (const [id, payload, options] of cases) seedInvalidCase(id, payload, options);
  const ai = createResource('ai_model', { ai: aiConfig('s414-B01') });
  const id = seedPayload(ai, { v: 1, kind: 'ai_model' });
  expectFailedRestore('t8/ai-missing', ai, id, 422, 'payload_invalid', MESSAGES.payload);
  const unsupported = createResource('raw');
  const unsupportedId = seedPayload(unsupported, { v: 1, kind: 'raw', content: 's414-A01' });
  db.prepare('UPDATE resource_versions SET payload_version = 2 WHERE id = ?').run(unsupportedId);
  expectFailedRestore(
    't8/payload-version',
    unsupported,
    unsupportedId,
    422,
    'payload_invalid',
    MESSAGES.payload,
  );
});

function seedInvalidCase(id, payload, options = {}) {
  const resource = createResource('raw', { content: 's414-B01' });
  let versionId;
  if (payload.raw) {
    versionId = seedPayload(resource, { v: 1, kind: 'raw', content: 's414-A01' });
    db.prepare('UPDATE resource_versions SET payload_encrypted = ? WHERE id = ?').run(
      encryptSecret(payload.raw),
      versionId,
    );
  } else {
    versionId = seedPayload(resource, payload, options);
    if (options?.hash)
      db.prepare('UPDATE resource_versions SET content_hash = ? WHERE id = ?').run(
        options.hash,
        versionId,
      );
  }
  expectFailedRestore(`t8/${id}`, resource, versionId, 422, 'payload_invalid', MESSAGES.payload);
}

test('T9 UPDATE/INSERT/提交后读取失败整体回滚；日志固定脱敏', (t) => {
  withCleanWorld(t);
  for (const [id, table, operation, trigger] of [
    ['update', 'resources', 'UPDATE', 's414_fail_update'],
    ['insert-after-update', 'resource_versions', 'INSERT', 's414_fail_insert'],
    ['select-after-insert', null, null, null],
  ]) {
    const pair = makeHistoryPair();
    captureVersionLogs(t);
    const restorePrepare = id === 'select-after-insert' ? failOnReadAfterInsert() : null;
    if (trigger) failOn(table, operation, trigger);
    try {
      expectFailedRestore(
        `t9/${id}`,
        pair.resource,
        pair.first.version.id,
        500,
        'restore_failed',
        MESSAGES.failed,
      );
      expectSnapshot(`t9/${id}-logs`, safeLogSnapshot().map(safeFailureLog));
    } finally {
      if (restorePrepare) restorePrepare();
      else dropTrigger(trigger);
    }
  }
});

function safeFailureLog(entry) {
  return { level: entry.level, module: entry.module, context: entry.context, leaked: entry.leaked };
}

test('T9 COMMIT 后 cleanup 失败不撤回恢复，只记录一条清理 warn', (t) => {
  withCleanWorld(t);
  const pair = makeHistoryPair();
  seedPayload(pair.resource, { v: 1, kind: 'raw', content: 's414-C01' }, { versionNo: 3 });
  db.prepare(
    "UPDATE resource_versions SET created_at = '2000-01-01T00:00:00.000Z' WHERE resource_id = ?",
  ).run(pair.resource.id);
  const beforeRows = versionRows(pair.resource.id);
  captureVersionLogs(t);
  failOn('resource_versions', 'DELETE', 's414_fail_cleanup');
  let result;
  try {
    result = restore(pair.changed, pair.first.version.id);
  } finally {
    dropTrigger('s414_fail_cleanup');
  }
  expectSnapshot('t9/cleanup-after-commit', {
    ...safeSuccess(pair.resource, result, beforeRows),
    logs: safeLogSnapshot().map(safeFailureLog),
  });
});

test('T10 A→B→restore A→restore B，连续 revision/版本链与保留清理', (t) => {
  withCleanWorld(t);
  const pair = makeHistoryPair();
  const firstRestore = restore(pair.changed, pair.first.version.id);
  const secondRestore = restore(pair.resource, pair.second.version.id);
  expectSnapshot('t10/repeated-chain', {
    first: safeRestore(firstRestore),
    second: safeRestore(secondRestore),
    numbers: versionRows(pair.resource.id).map((row) => Number(row.version_no)),
  });
  const missingTarget = pair.first.version.id;
  expectSnapshot('t10/cleanup-count-one', {
    removed: versions.cleanupResourceVersions(pair.resource.id, { count: 1, days: 365 }),
    kept: versionRows(pair.resource.id).map((row) => Number(row.version_no)),
  });
  expectFailedRestore(
    't10/cleaned-target',
    pair.resource,
    missingTarget,
    404,
    'version_not_found',
    MESSAGES.version,
  );
});
